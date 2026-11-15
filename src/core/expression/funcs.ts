import { err, ok, type Result } from '../result';
import { isZero } from '../geometry/tolerance';
import { angleFromUnit, angleToUnit, type AngleUnit } from '../geometry/measure';
import { BinOpId, ConstId, FuncId, UnOpId } from './rpn';

/**
 * 表达式引擎的函数表与数值实现（ARCHITECTURE.md 第 2.3 节：
 * 「角度/弧度制切换在求值层注入，函数表带 unit 参数」，RPN 编码本身不含口径）。
 *
 * 口径约定：**栈上的数就是用户在画布上看到的那个数**。
 * 因此度制下 `sin(30) = 0.5`、`asin(0.5) = 30`；引用的角度度量先按内核真值（弧度）
 * 换算到本表达式的口径再入栈。三角函数是唯一的口径敏感点，其余算子无量纲。
 *
 * 定义域错误统一返回 `undefined_expression`，溢出返回 `numeric`（第 12 章：不许抛异常、不许产出 NaN）。
 */

/** 8.7 的 FUNC 参数个数是 u8，所以多元函数的参数上限天然取 255，不必另设魔数 */
const MAX_ARGS = 255;

interface Entry {
  /** 单目形式；null 表示该名字没有一元写法 */
  readonly unop: UnOpId | null;
  /** 多元形式 */
  readonly func: FuncId | null;
  readonly min: number;
  readonly max: number;
}

/** 名字表。键一律小写，查找前对标识符做大小写折叠 */
const TABLE: Record<string, Entry> = {
  abs: { unop: UnOpId.ABS, func: null, min: 1, max: 1 },
  sqrt: { unop: UnOpId.SQRT, func: null, min: 1, max: 1 },
  sin: { unop: UnOpId.SIN, func: null, min: 1, max: 1 },
  cos: { unop: UnOpId.COS, func: null, min: 1, max: 1 },
  tan: { unop: UnOpId.TAN, func: null, min: 1, max: 1 },
  asin: { unop: UnOpId.ASIN, func: null, min: 1, max: 1 },
  acos: { unop: UnOpId.ACOS, func: null, min: 1, max: 1 },
  atan: { unop: UnOpId.ATAN, func: FuncId.ATAN2, min: 1, max: 2 },
  ln: { unop: UnOpId.LN, func: null, min: 1, max: 1 },
  log: { unop: UnOpId.LOG, func: FuncId.LOG, min: 1, max: 2 },
  exp: { unop: UnOpId.EXP, func: null, min: 1, max: 1 },
  round: { unop: UnOpId.ROUND, func: null, min: 1, max: 1 },
  floor: { unop: UnOpId.FLOOR, func: null, min: 1, max: 1 },
  ceil: { unop: UnOpId.CEIL, func: null, min: 1, max: 1 },
  sgn: { unop: UnOpId.SGN, func: null, min: 1, max: 1 },
  pow: { unop: null, func: FuncId.POW, min: 2, max: 2 },
  min: { unop: null, func: FuncId.MIN, min: 1, max: MAX_ARGS },
  max: { unop: null, func: FuncId.MAX, min: 1, max: MAX_ARGS }
};

/** 内置常量名（2.5 的「内置常量（π、e）」），π 的 Unicode 写法与 `pi` 等价 */
export const CONST_NAMES: Record<string, ConstId> = {
  pi: ConstId.PI,
  'π': ConstId.PI,
  e: ConstId.E
};

export type CallTarget = { readonly form: 'unop'; readonly id: UnOpId } | { readonly form: 'func'; readonly id: FuncId };

/**
 * 把一个函数调用解析成 8.7 的算子形式：1 参优先用单目形式（`log(8)` 是 log₁₀8，不是 `log(底,真数)`），
 * 多参用多元形式。解析器与编译器都走这一条，参数个数的合法区间只在这里定义一次。
 */
export function resolveCall(rawName: string, argCount: number): Result<CallTarget> {
  const name = rawName.toLowerCase();
  const entry = TABLE[name];
  if (entry === undefined) return err('invalid_input', { why: 'unknown_func', name });
  if (argCount < entry.min || argCount > entry.max) {
    return err('invalid_input', { why: 'func_arity', name, argCount, min: entry.min, max: entry.max });
  }
  if (argCount === 1 && entry.unop !== null) return ok({ form: 'unop', id: entry.unop });
  if (entry.func === null) return err('invalid_input', { why: 'func_arity', name, argCount });
  return ok({ form: 'func', id: entry.func });
}

/** 名字是否可用作标识符（常量或函数）；解析器据此区分 `e` 常量与 `e5` 这类非法标识符 */
export function isKnownName(rawName: string): boolean {
  const name = rawName.toLowerCase();
  return TABLE[name] !== undefined || CONST_NAMES[name] !== undefined;
}

/** 常量值。id 越界只可能来自未校验的 `.gsb` 字节（8.7 只定义了 0 与 1） */
export function constValue(c: ConstId): Result<number> {
  if (c === ConstId.PI) return ok(Math.PI);
  if (c === ConstId.E) return ok(Math.E);
  return err('invalid_input', { why: 'unknown_const', c });
}

/** 除零判据与 MEASURE_RATIO 同一口径：以 |a|、|b| 的较大者为特征尺度（第 9 节 #18） */
function zeroDivisor(a: number, b: number): boolean {
  return isZero(b, Math.max(Math.abs(a), Math.abs(b)));
}

export function applyBinOp(op: BinOpId, a: number, b: number): Result<number> {
  switch (op) {
    case BinOpId.ADD:
      return ok(a + b);
    case BinOpId.SUB:
      return ok(a - b);
    case BinOpId.MUL:
      return ok(a * b);
    case BinOpId.DIV:
      if (zeroDivisor(a, b)) return err('undefined_expression', { why: 'div_zero', a, b });
      return ok(a / b);
    case BinOpId.MOD:
      if (zeroDivisor(a, b)) return err('undefined_expression', { why: 'mod_zero', a, b });
      return ok(a % b);
    case BinOpId.POW:
      return power(a, b);
  }
}

/**
 * 幂。负底配非整数指数在实数域无定义；0 的负数次幂是除零的另一副面孔。
 * `Number.isInteger` 对极大指数（超过安全整数）返回 true 也无妨：Math.pow 自己会给有限结果或 Inf。
 */
function power(base: number, exponent: number): Result<number> {
  if (base < 0 && !Number.isInteger(exponent)) {
    return err('undefined_expression', { why: 'pow_negative_base', base, exponent });
  }
  if (base === 0 && exponent < 0) return err('undefined_expression', { why: 'pow_zero_negative_exponent' });
  return ok(Math.pow(base, exponent));
}

export function applyUnOp(op: UnOpId, x: number, unit: AngleUnit): Result<number> {
  switch (op) {
    case UnOpId.NEG:
      return ok(-x);
    case UnOpId.ABS:
      return ok(Math.abs(x));
    case UnOpId.SQRT:
      if (x < 0) return err('undefined_expression', { why: 'sqrt_negative', x });
      return ok(Math.sqrt(x));
    case UnOpId.SIN:
      return ok(Math.sin(angleFromUnit(x, unit)));
    case UnOpId.COS:
      return ok(Math.cos(angleFromUnit(x, unit)));
    case UnOpId.TAN:
      return ok(Math.tan(angleFromUnit(x, unit)));
    case UnOpId.ASIN:
      return unitOfInverse(Math.asin, x, unit, 'asin');
    case UnOpId.ACOS:
      return unitOfInverse(Math.acos, x, unit, 'acos');
    case UnOpId.ATAN:
      return ok(angleToUnit(Math.atan(x), unit));
    case UnOpId.LN:
      if (x <= 0) return err('undefined_expression', { why: 'ln_nonpositive', x });
      return ok(Math.log(x));
    case UnOpId.LOG:
      if (x <= 0) return err('undefined_expression', { why: 'log_nonpositive', x });
      return ok(Math.log10(x));
    case UnOpId.EXP:
      return ok(Math.exp(x));
    case UnOpId.ROUND:
      return ok(Math.round(x));
    case UnOpId.FLOOR:
      return ok(Math.floor(x));
    case UnOpId.CEIL:
      return ok(Math.ceil(x));
    case UnOpId.SGN:
      return ok(x > 0 ? 1 : x < 0 ? -1 : 0);
  }
}

/**
 * 反三角的定义域检查。`|x|` 只比 1 大出相对误差量级时钳到 1：
 * `acos(sin(π/2))` 这类复合会因为 f64 给出 1.0000000000000002，判成定义域错误就是把计算器的嘴脸暴露给用户。
 */
function unitOfInverse(fn: (v: number) => number, x: number, unit: AngleUnit, name: string): Result<number> {
  const a = Math.abs(x);
  if (a > 1) {
    if (!isZero(a - 1, 1)) return err('undefined_expression', { why: `${name}_domain`, x });
    x = x > 0 ? 1 : -1;
  }
  return ok(angleToUnit(fn(x), unit));
}

/**
 * 多元算子的参数个数校验。求值器用它核对从 `.gsb` 读回的 FUNC token
 * （8.7 的 arity 是 u8，文件可以声称 `pow` 有 3 个参数），因此这是边界检查，不是内部约定。
 */
export function funcArityOk(id: FuncId, arity: number): boolean {
  if (id === FuncId.MIN || id === FuncId.MAX) return arity >= 1;
  return arity === 2;
}

export function applyFunc(id: FuncId, args: readonly number[], unit: AngleUnit): Result<number> {
  switch (id) {
    case FuncId.MIN:
    case FuncId.MAX: {
      const wantMin = id === FuncId.MIN;
      let best = args[0]!;
      for (let i = 1; i < args.length; i++) {
        const v = args[i]!;
        if (wantMin ? v < best : v > best) best = v;
      }
      return ok(best);
    }
    case FuncId.POW:
      return power(args[0]!, args[1]!);
    case FuncId.ATAN2: {
      const y = args[0]!;
      const x = args[1]!;
      // 原点的 atan2 是未定义而非零：JS 返回 0，那是库的约定，不能当成数学事实
      if (y === 0 && x === 0) return err('undefined_expression', { why: 'atan2_origin' });
      return ok(angleToUnit(Math.atan2(y, x), unit));
    }
    case FuncId.LOG: {
      const base = args[0]!;
      const v = args[1]!;
      if (v <= 0) return err('undefined_expression', { why: 'log_nonpositive', v });
      if (base <= 0) return err('undefined_expression', { why: 'log_base_nonpositive', base });
      if (isZero(base - 1, 1)) return err('undefined_expression', { why: 'log_base_one', base });
      return ok(Math.log(v) / Math.log(base));
    }
  }
}
