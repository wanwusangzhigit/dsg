import { describe, expect, it } from 'vitest';
import type { AngleUnit } from '../../src/core/geometry/measure';
import { err, ok, type Result } from '../../src/core/result';
import { parse } from '../../src/core/expression/parse';
import { compile } from '../../src/core/expression/compile';
import { evalRpn, type RefResolver } from '../../src/core/expression/eval';
import { lex } from '../../src/core/expression/lex';
import { BinOpId, ConstId, FuncId, RpnOp, UnOpId, type ExprToken } from '../../src/core/expression/rpn';
import { MAX_EXPR_DEPTH, MAX_EXPR_SOURCE, MAX_EXPR_TOKENS } from '../../src/core/limits';
import { expectErr, expectNear, expectOk } from './helpers';

/**
 * 表达式引擎（M2-C）：源文本 → AST → RPN（8.7）→ 栈机求值。
 * 这一层完全不认识几何，所以测试不需要 Scene —— 引用解析用一个桩函数解决。
 */

const UNDEF_REF: RefResolver = (id) => err('missing_parent', { id });

/** 把 token 流渲染成一行可读文本，这样 8.7 的编码顺序能在断言里直接读出来 */
function show(tokens: readonly ExprToken[]): string {
  return tokens
    .map((t) => {
      switch (t.op) {
        case RpnOp.PUSH_NUMBER:
          return `N${t.value}`;
        case RpnOp.PUSH_MEASURE:
          return `M#${t.id}`;
        case RpnOp.PUSH_PARAM:
          return `P$${t.id}`;
        case RpnOp.PUSH_CONST:
          return t.c === ConstId.PI ? 'pi' : 'e';
        case RpnOp.BINOP:
          return ['+', '-', '*', '/', '^', 'mod'][t.id] ?? `bin?${t.id}`;
        case RpnOp.UNOP:
          return `(${UnOpId[t.id].toLowerCase()})`;
        case RpnOp.FUNC:
          return `${FuncId[t.id].toLowerCase()}/${t.arity}`;
      }
    })
    .join(' ');
}

function toTokens(source: string): readonly ExprToken[] {
  return expectOk(compile(expectOk(parse(source))));
}

function rpnOf(source: string): string {
  return show(toTokens(source));
}

function evalOf(source: string, unit: AngleUnit = 'rad', resolve: RefResolver = UNDEF_REF): Result<number> {
  return evalRpn(toTokens(source), unit, resolve);
}

function valueOf(source: string, unit: AngleUnit = 'rad', resolve: RefResolver = UNDEF_REF): number {
  return expectOk(evalOf(source, unit, resolve));
}

function detail(r: Result<unknown>, key: string): unknown {
  return r.ok ? undefined : r.error.detail?.[key];
}

describe('词法', () => {
  it('整数、小数、省略整数位的小数、科学计数法', () => {
    const t = expectOk(lex('12 3.5 .25 1e3 2E-4 6.02e23'));
    expect(t.map((x) => (x.kind === 'num' ? x.value : x.kind))).toEqual([12, 3.5, 0.25, 1000, 0.0002, 6.02e23]);
  });

  it('指数只在后面确实有数字时才吃掉，所以 `2e` 里的 e 仍是常量', () => {
    expect(expectOk(lex('2e')).map((x) => x.kind)).toEqual(['num', 'name']);
  });

  it('标识符做小写折叠，π 可直接书写', () => {
    const names = expectOk(lex('SIN(X) π Pi')).filter((x) => x.kind === 'name');
    expect(names.map((x) => (x.kind === 'name' ? x.name : ''))).toEqual(['sin', 'x', 'π', 'pi']);
  });

  it('#id 与 $id 分别标记度量引用与参数引用', () => {
    const refs = expectOk(lex('#7 + $9')).filter((x) => x.kind === 'ref');
    expect(refs.map((x) => (x.kind === 'ref' ? [x.id, x.role] : null))).toEqual([
      [7, 'measure'],
      [9, 'param']
    ]);
  });

  it('拒绝：# 后无数字、#0、非法字符、溢出成 Inf 的字面量', () => {
    expectErr(lex('#'), 'invalid_input');
    expectErr(lex('#0'), 'invalid_input');
    expectErr(lex('1 § 2'), 'invalid_input');
    expectErr(lex('1e400'), 'invalid_input');
  });

  it('错误位置就是出错那个字符的下标', () => {
    const r = lex('1 + 2 & 3');
    expect(detail(r, 'index')).toBe(6);
  });
});

describe('语法与优先级', () => {
  it('先乘除后加减，^ 右结合', () => {
    expect(rpnOf('2 + 3 * 4')).toBe('N2 N3 N4 * +');
    expect(rpnOf('2 ^ 3 ^ 2')).toBe('N2 N3 N2 ^ ^');
    expect(valueOf('2 + 3 * 4')).toBe(14);
    expect(valueOf('2 ^ 3 ^ 2')).toBe(512);
  });

  it('一元负号的结合力低于 ^：-2^2 = -4，而 (-2)^2 = 4', () => {
    expect(valueOf('-2 ^ 2')).toBe(-4);
    expect(valueOf('(-2) ^ 2')).toBe(4);
    expect(valueOf('-2 * 3')).toBe(-6);
    expect(rpnOf('-2 * 3')).toBe('N2 (neg) N3 *');
  });

  it('连续负号折叠成多层 neg，2^-3 合法', () => {
    expect(rpnOf('--3')).toBe('N3 (neg) (neg)');
    expect(valueOf('--3')).toBe(3);
    expect(valueOf('-2 ^ -3')).toBe(-0.125);
  });

  it('括号只是分组，不改变编码', () => {
    expect(rpnOf('(1+2)*(3+4)')).toBe('N1 N2 + N3 N4 + *');
    expect(valueOf('((((5))))')).toBe(5);
  });

  it('mod 关键字与 % 等价（8.7 只有一个 mod）', () => {
    expect(rpnOf('7 mod 4')).toBe('N7 N4 mod');
    expect(rpnOf('7 % 4')).toBe('N7 N4 mod');
    expect(valueOf('7 mod 4')).toBe(3);
    expect(valueOf('-7 mod 4')).toBe(-3);
  });

  it('函数调用：一元走 UNOP，多元走 FUNC 并带参数个数', () => {
    expect(rpnOf('sqrt(9)')).toBe('N9 (sqrt)');
    expect(rpnOf('log(8)')).toBe('N8 (log)');
    expect(rpnOf('log(2, 8)')).toBe('N2 N8 log/2');
    expect(rpnOf('min(3, 1, 2)')).toBe('N3 N1 N2 min/3');
    expect(rpnOf('atan(1)')).toBe('N1 (atan)');
    expect(rpnOf('atan(0, 1)')).toBe('N0 N1 atan2/2');
    expect(rpnOf('#12 + $3')).toBe('M#12 P$3 +');
  });

  it('1 参的 log 是 log₁₀ 而非「以…为底」，pow 只能走多元形式', () => {
    expectNear(valueOf('log(1000)'), 3, 1e-12);
    expectNear(valueOf('ln(e)'), 1, 1e-12);
    expectNear(valueOf('pow(2, 10)'), 1024, 1e-12);
  });

  it('常量 π 与 e，π 的 Unicode 写法等价', () => {
    expect(rpnOf('pi')).toBe('pi');
    expect(rpnOf('π')).toBe('pi');
    expectNear(valueOf('e ^ 2'), Math.E * Math.E, 1e-12);
    expectNear(valueOf('pi'), Math.PI, 0);
  });

  it('大小写不敏感', () => {
    expect(valueOf('Sin(pi / 2)')).toBe(1);
    expect(valueOf('MIN(3, 1)')).toBe(1);
  });

  it('嵌套函数', () => {
    expectNear(valueOf('sqrt(sqrt(16))'), 2, 1e-12);
    expectNear(valueOf('abs(min(-3, 2) + max(-1, 4))'), 1, 1e-12);
  });

  it('拒绝：空串、多余 token、缺右括号、非法算子位置', () => {
    for (const src of ['', '   ', '2 3', '(1 + 2', '1 + ) 2', '1 +', '*3', 'sin(1,)', ')', '#']) {
      expectErr(parse(src), 'invalid_input');
    }
    expect(detail(parse('2 3'), 'why')).toBe('trailing_token');
    expect(detail(parse('(1 + 2'), 'why')).toBe('missing_rparen');
    expect(detail(parse('1 +'), 'why')).toBe('unexpected_end');
  });

  it('拒绝：未知名字、把常量当函数、函数少了括号', () => {
    expectErr(parse('foo(1)'), 'invalid_input');
    expectErr(parse('e(2)'), 'invalid_input');
    expectErr(parse('pi(1)'), 'invalid_input');
    expectErr(parse('sin'), 'invalid_input');
    expectErr(parse('x + 1'), 'invalid_input');
    expect(detail(parse('foo(1)'), 'why')).toBe('unknown_name');
    expect(detail(parse('sin'), 'why')).toBe('func_needs_paren');
    expect(detail(parse('e(2)'), 'why')).toBe('not_a_function');
  });

  it('拒绝：参数个数不符', () => {
    expectErr(parse('sin(1, 2)'), 'invalid_input');
    expectErr(parse('pow(2)'), 'invalid_input');
    expectErr(parse('atan(1, 2, 3)'), 'invalid_input');
    expect(detail(parse('pow(2)'), 'why')).toBe('func_arity');
  });

  it('错误带 index/line/col，供 UI 定位', () => {
    const r = parse('1 +\n  foo(2)');
    expect(r.ok).toBe(false);
    expect(detail(r, 'line')).toBe(2);
    expect(detail(r, 'col')).toBe(3);
    expect(typeof detail(r, 'index')).toBe('number');
  });

  it('嵌套过深返回 limit_exceeded 而不是让 JS 爆栈（第 12 章不许抛异常）', () => {
    const n = MAX_EXPR_DEPTH + 10;
    expectErr(parse('('.repeat(n) + '1' + ')'.repeat(n)), 'limit_exceeded');
    const ok20 = 20;
    expectOk(parse('('.repeat(ok20) + '1' + ')'.repeat(ok20)));
  });

  it('右结合的 ^ 链同样受深度上限保护', () => {
    expectErr(parse(`1${' ^ 1'.repeat(MAX_EXPR_DEPTH + 20)}`), 'limit_exceeded');
  });

  it('左结合的长链不计深度，因此不报错', () => {
    expect(valueOf(Array.from({ length: 200 }, () => '1').join(' + '))).toBe(200);
  });

  it('源文本长度上限', () => {
    expectErr(parse('1 + '.repeat(MAX_EXPR_SOURCE)), 'limit_exceeded');
  });
});

describe('RPN 编码与 8.7 对齐', () => {
  it('opcode 值就是文件里的字节', () => {
    expect([RpnOp.PUSH_NUMBER, RpnOp.PUSH_MEASURE, RpnOp.PUSH_PARAM, RpnOp.PUSH_CONST, RpnOp.BINOP, RpnOp.UNOP, RpnOp.FUNC]).toEqual([
      0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07
    ]);
  });

  it('算子编号按 8.7 的列表顺序', () => {
    expect([BinOpId.ADD, BinOpId.SUB, BinOpId.MUL, BinOpId.DIV, BinOpId.POW, BinOpId.MOD]).toEqual([0, 1, 2, 3, 4, 5]);
    expect([UnOpId.NEG, UnOpId.ABS, UnOpId.SQRT, UnOpId.SIN, UnOpId.SGN]).toEqual([0, 1, 2, 3, 15]);
    expect([FuncId.MIN, FuncId.MAX, FuncId.POW, FuncId.ATAN2, FuncId.LOG]).toEqual([0, 1, 2, 3, 4]);
    expect([ConstId.PI, ConstId.E]).toEqual([0, 1]);
  });

  it('引用带对象 id，负号走 UNOP NEG', () => {
    expect(toTokens('#12')[0]).toEqual({ op: RpnOp.PUSH_MEASURE, id: 12 });
    expect(toTokens('$3')[0]).toEqual({ op: RpnOp.PUSH_PARAM, id: 3 });
    expect(toTokens('-1')[1]).toEqual({ op: RpnOp.UNOP, id: UnOpId.NEG });
  });
});

describe('栈机求值', () => {
  it('四则与幂', () => {
    expect(valueOf('1 + 2 * 3 - 4 / 2')).toBe(5);
    expect(valueOf('2 * (3 + 4)')).toBe(14);
    expect(valueOf('0 - 5')).toBe(-5);
    expectNear(valueOf('1 / 8'), 0.125, 0);
  });

  it('三角函数按口径解释：度制 sin(30)=0.5，弧度制 sin(π/2)=1', () => {
    expectNear(valueOf('sin(30)', 'deg'), 0.5, 1e-12);
    expectNear(valueOf('cos(60)', 'deg'), 0.5, 1e-12);
    expectNear(valueOf('tan(45)', 'deg'), 1, 1e-12);
    expectNear(valueOf('sin(pi / 6)', 'rad'), 0.5, 1e-12);
  });

  it('反三角按同一口径返回：度制 asin(0.5)=30', () => {
    expectNear(valueOf('asin(0.5)', 'deg'), 30, 1e-9);
    expectNear(valueOf('acos(1)', 'deg'), 0, 1e-12);
    expectNear(valueOf('atan(1)', 'deg'), 45, 1e-9);
    expectNear(valueOf('atan(1, 1)', 'deg'), 45, 1e-9);
    expectNear(valueOf('asin(0.5)', 'rad'), Math.PI / 6, 1e-12);
  });

  it('度制下三角复合回到原值（口径注入是否自洽的判据）', () => {
    expectNear(valueOf('sin(asin(0.7))', 'deg'), 0.7, 1e-12);
    expectNear(valueOf('asin(sin(30))', 'deg'), 30, 1e-9);
    expectNear(valueOf('asin(sin(150))', 'deg'), 30, 1e-9);
  });

  it('asin/acos 的输入只因舍入略超 1 时钳位，而不是报定义域错误', () => {
    expectNear(valueOf('acos(cos(0))', 'deg'), 0, 1e-12);
    const tokens: readonly ExprToken[] = [
      { op: RpnOp.PUSH_NUMBER, value: 1.0000000000000002 },
      { op: RpnOp.UNOP, id: UnOpId.ASIN }
    ];
    expectNear(expectOk(evalRpn(tokens, 'rad', UNDEF_REF)), Math.PI / 2, 1e-12);
  });

  it('定义域错误统一 undefined_expression', () => {
    for (const src of ['sqrt(-1)', 'ln(0)', 'ln(-2)', 'log(0)', 'log(1, 5)', 'log(0, 5)', 'asin(2)', 'acos(-2)', 'atan(0, 0)']) {
      expectErr(evalOf(src), 'undefined_expression');
    }
  });

  it('除零与模零用相对判据（与第 9 节 #18 同一口径）', () => {
    expectErr(evalOf('1 / 0'), 'undefined_expression');
    expectErr(evalOf('1 mod 0'), 'undefined_expression');
    expectErr(evalOf('6 / 1e-13'), 'undefined_expression');
    expectNear(valueOf('1e-12 / 1e-12'), 1, 1e-12);
  });

  it('幂的定义域：0 的负数次幂、负底配非整数指数都无定义', () => {
    expectErr(evalOf('0 ^ -1'), 'undefined_expression');
    expectErr(evalOf('(-8) ^ (1/3)'), 'undefined_expression');
    expectNear(valueOf('(-8) ^ 2'), 64, 1e-12);
    expectNear(valueOf('8 ^ 0'), 1, 1e-12);
  });

  it('溢出返回 numeric，而不是把 Inf 交给文本层', () => {
    const big: readonly ExprToken[] = [
      { op: RpnOp.PUSH_NUMBER, value: 1e308 },
      { op: RpnOp.PUSH_NUMBER, value: 10 },
      { op: RpnOp.BINOP, id: BinOpId.MUL }
    ];
    expectErr(evalRpn(big, 'rad', UNDEF_REF), 'numeric');
    expectErr(evalOf('exp(1000)'), 'numeric');
  });

  it('取整与符号函数', () => {
    expect(valueOf('round(2.5)')).toBe(3);
    expect(valueOf('round(-2.5)')).toBe(-2);
    expect(valueOf('floor(-2.1)')).toBe(-3);
    expect(valueOf('ceil(2.1)')).toBe(3);
    expect(valueOf('sgn(-9)')).toBe(-1);
    expect(valueOf('sgn(0)')).toBe(0);
    expect(valueOf('abs(-4)')).toBe(4);
    expectNear(valueOf('exp(ln(7))'), 7, 1e-12);
    expectNear(valueOf('log(4, 64)'), 3, 1e-12);
  });

  it('min/max 接受 1 到多个参数', () => {
    expect(valueOf('min(5)')).toBe(5);
    expect(valueOf('max(1, 2, 3)')).toBe(3);
    expect(valueOf('min(1, 2, 3)')).toBe(1);
  });

  it('引用值由回调给出，表达式层不认识几何', () => {
    const resolve: RefResolver = (id, role) =>
      role === 'measure' && id === 7 ? ok(6) : role === 'param' && id === 9 ? ok(3) : err('missing_parent', { id });
    expect(valueOf('#7 / $9', 'rad', resolve)).toBe(2);
    expectErr(evalRpn([{ op: RpnOp.PUSH_MEASURE, id: 1 }], 'rad', resolve), 'missing_parent');
  });

  it('token 数上限对文件读回来的流生效', () => {
    const many: ExprToken[] = Array.from({ length: MAX_EXPR_TOKENS + 1 }, () => ({ op: RpnOp.PUSH_NUMBER, value: 1 }));
    expectErr(evalRpn(many, 'rad', UNDEF_REF), 'limit_exceeded');
  });
});

describe('栈机对畸形 token 流的自卫', () => {
  it('栈下溢', () => {
    expectErr(evalRpn([{ op: RpnOp.BINOP, id: BinOpId.ADD }], 'rad', UNDEF_REF), 'invalid_input');
    expectErr(
      evalRpn([{ op: RpnOp.PUSH_NUMBER, value: 1 }, { op: RpnOp.BINOP, id: BinOpId.ADD }], 'rad', UNDEF_REF),
      'invalid_input'
    );
  });

  it('没有约化成单个值', () => {
    expectErr(
      evalRpn([{ op: RpnOp.PUSH_NUMBER, value: 1 }, { op: RpnOp.PUSH_NUMBER, value: 2 }], 'rad', UNDEF_REF),
      'invalid_input'
    );
    expectErr(evalRpn([], 'rad', UNDEF_REF), 'invalid_input');
  });

  it('FUNC 谎报参数个数', () => {
    expectErr(
      evalRpn([{ op: RpnOp.PUSH_NUMBER, value: 2 }, { op: RpnOp.FUNC, id: FuncId.POW, arity: 3 }], 'rad', UNDEF_REF),
      'invalid_input'
    );
    expectErr(evalRpn([{ op: RpnOp.FUNC, id: FuncId.MIN, arity: 0 }], 'rad', UNDEF_REF), 'invalid_input');
  });

  it('非有限的字面量与越界的常量 id', () => {
    expectErr(evalRpn([{ op: RpnOp.PUSH_NUMBER, value: Number.NaN }], 'rad', UNDEF_REF), 'invalid_input');
    expectErr(evalRpn([{ op: RpnOp.PUSH_CONST, c: 7 as ConstId }], 'rad', UNDEF_REF), 'invalid_input');
  });

  it('良构的长流不误报栈溢出（栈深上限的判据是 token 数）', () => {
    const src = Array.from({ length: 300 }, () => '1').join(' + ');
    expect(valueOf(src)).toBe(300);
  });
});
