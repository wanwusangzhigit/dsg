/**
 * 表达式的机器码词汇表 —— 与 agents.md 8.7 的 RPN 序列化一一对应。
 * 枚举值就是文件里的字节，规则同 `objects/types.ts` 的 ObjType：
 * 编号只追加，不改变既有语义（8.9）。
 *
 * `PUSH_MEASURE` / `PUSH_PARAM` 携带**对象 id**（8.7 明确是 u32 id），
 * 因此求值时需要 parents 的 id 表才能解析（见 objects/evaluate.ts 的 ParentEnv）。
 */

export enum RpnOp {
  PUSH_NUMBER = 0x01,
  PUSH_MEASURE = 0x02,
  PUSH_PARAM = 0x03,
  PUSH_CONST = 0x04,
  BINOP = 0x05,
  UNOP = 0x06,
  FUNC = 0x07
}

/** 8.7 的算子列表顺序：+ - * / ^ mod */
export enum BinOpId {
  ADD = 0,
  SUB = 1,
  MUL = 2,
  DIV = 3,
  POW = 4,
  MOD = 5
}

/** 8.7 的单目算子列表顺序：neg abs sqrt sin cos tan asin acos atan ln log exp round floor ceil sgn */
export enum UnOpId {
  NEG = 0,
  ABS = 1,
  SQRT = 2,
  SIN = 3,
  COS = 4,
  TAN = 5,
  ASIN = 6,
  ACOS = 7,
  ATAN = 8,
  LN = 9,
  LOG = 10,
  EXP = 11,
  ROUND = 12,
  FLOOR = 13,
  CEIL = 14,
  SGN = 15
}

/** 8.7 的多元函数列表顺序：min max pow atan2 log */
export enum FuncId {
  MIN = 0,
  MAX = 1,
  POW = 2,
  ATAN2 = 3,
  LOG = 4
}

/** 8.7 的内置常量：0=π 1=e */
export enum ConstId {
  PI = 0,
  E = 1
}

export type ExprToken =
  | { readonly op: RpnOp.PUSH_NUMBER; readonly value: number }
  | { readonly op: RpnOp.PUSH_MEASURE; readonly id: number }
  | { readonly op: RpnOp.PUSH_PARAM; readonly id: number }
  | { readonly op: RpnOp.PUSH_CONST; readonly c: ConstId }
  | { readonly op: RpnOp.BINOP; readonly id: BinOpId }
  | { readonly op: RpnOp.UNOP; readonly id: UnOpId }
  | { readonly op: RpnOp.FUNC; readonly id: FuncId; readonly arity: number };
