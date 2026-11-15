import { describe, it, expect } from 'vitest';
import { evaluate, NO_ENV, type ParentEnv } from '../../src/core/objects/evaluate';
import { ObjType } from '../../src/core/objects/types';
import type { CalculationParams, ParameterParams, Params } from '../../src/core/objects/params';
import { geometryEquals, type Geometry } from '../../src/core/geometry/geometry';
import { compile } from '../../src/core/expression/compile';
import { parse } from '../../src/core/expression/parse';
import { RpnOp, type ExprToken } from '../../src/core/expression/rpn';
import { MAX_EXPR_TOKENS } from '../../src/core/limits';
import type { Result } from '../../src/core/result';
import { expectErr, expectNear, expectOk, measure, measurePair, P, point, whyOf } from './helpers';

/**
 * CALCULATION 与 PARAMETER 的求值器（agents.md 2.5「计算器」/「参数」，M2-C）。
 * 表达式层自身的规则在 expression.test.ts，这里只测「对象图 ↔ 表达式」的接缝：
 * 引用解析、角度口径换算、payload 校验、文本格式化。
 */

const rpn = (src: string): readonly ExprToken[] => expectOk(compile(expectOk(parse(src))));

const calc = (src: string, over: Partial<CalculationParams> = {}): Params => ({
  type: ObjType.CALCULATION,
  value: { decimals: 2, anchor: P(0, 0), angleUnit: 'rad', expr: rpn(src), ...over }
});

const calcTokens = (tokens: readonly ExprToken[], over: Partial<CalculationParams> = {}): Params => ({
  type: ObjType.CALCULATION,
  value: { decimals: 2, anchor: P(0, 0), angleUnit: 'rad', expr: tokens, ...over }
});

const parameter = (over: Partial<ParameterParams> = {}): Params => ({
  type: ObjType.PARAMETER,
  value: { value: 5, min: 0, max: 10, step: 0, decimals: 2, anchor: P(0, 0), ...over }
});

/** 一个引用父对象：id 由位置决定（第 1 个是 #1 / $1），与 Scene 里 env 的构造口径相同 */
interface Ref {
  readonly type: ObjType;
  readonly g: Geometry;
}

function evalCalc(src: string, refs: readonly Ref[] = [], over: Partial<CalculationParams> = {}): Result<Geometry> {
  const env: ParentEnv = { ids: refs.map((_, i) => i + 1), types: refs.map((r) => r.type) };
  return evaluate(ObjType.CALCULATION, refs.map((r) => r.g), calc(src, over), env);
}

const numOf = (r: Result<Geometry>): number => {
  const g = expectOk(r);
  if (g.kind !== 'measure') throw new Error(`期望 measure，实际 ${g.kind}`);
  const v = g.values[0];
  if (v === undefined) throw new Error('measure 没有值');
  return v;
};

const textOf = (r: Result<Geometry>): string => {
  const g = expectOk(r);
  if (g.kind !== 'measure') throw new Error(`期望 measure，实际 ${g.kind}`);
  return g.text;
};

const len = (v: number): Ref => ({ type: ObjType.MEASURE_LENGTH, g: measure(v) });
const ang = (rad: number): Ref => ({ type: ObjType.MEASURE_ANGLE, g: measure(rad) });
const prm = (v: number): Ref => ({ type: ObjType.PARAMETER, g: measure(v) });

describe('CALCULATION：引用解析', () => {
  it('父对象就是被引用的对象，#id 取其标量值', () => {
    expectNear(numOf(evalCalc('#1 * 2 + #2', [len(3), len(4)])), 10, 1e-12);
    expect(textOf(evalCalc('#1 * 2', [len(3)]))).toBe('6.00');
  });

  it('id 不在 parents 里 → missing_parent（表达式引用不能越过依赖边界）', () => {
    const e = expectErr(evalCalc('#1 + #7', [len(3)]), 'missing_parent');
    expect(whyOf(e)).toBe('expr_ref_not_parent');
  });

  it('没有 env（默认调用）时任何引用都失败，纯字面量不受影响', () => {
    expectErr(evaluate(ObjType.CALCULATION, [], calc('#1')), 'missing_parent');
    expect(numOf(evaluate(ObjType.CALCULATION, [], calc('2 + 3 * 4')))).toBe(14);
    expect(textOf(evaluate(ObjType.CALCULATION, [], calc('2 + 3 * 4')))).toBe('14.00');
  });

  it('角色与父对象类型不符是结构错误：# 只能指度量，$ 只能指参数', () => {
    expect(whyOf(expectErr(evalCalc('$1', [len(3)]), 'invalid_input'))).toBe('expr_ref_role');
    expectErr(evalCalc('#1', [prm(3)]), 'invalid_input');
    expectNear(numOf(evalCalc('$1 / 2', [prm(9)])), 4.5, 1e-12);
  });

  it('引用的父对象不是数值（点）或不是标量（坐标）时显式拒绝', () => {
    expectErr(evalCalc('#1', [{ type: ObjType.FREE_POINT, g: point(P(1, 2)) }]), 'invalid_input');
    expect(whyOf(expectErr(evalCalc('#1', [{ type: ObjType.MEASURE_COORD, g: measurePair(1, 2) }]), 'unsupported'))).toBe(
      'expr_ref_not_scalar'
    );
  });

  it('角度度量按本表达式的口径上桌：度制拿到 90，弧度制拿到 π/2', () => {
    expectNear(numOf(evalCalc('#1', [ang(Math.PI / 2)], { angleUnit: 'deg' })), 90, 1e-9);
    expectNear(numOf(evalCalc('#1', [ang(Math.PI / 2)], { angleUnit: 'rad' })), Math.PI / 2, 1e-12);
    // 口径自洽的判据：sin(角度度量) 在两种口径下都等于 1
    expectNear(numOf(evalCalc('sin(#1)', [ang(Math.PI / 2)], { angleUnit: 'deg' })), 1, 1e-12);
    expectNear(numOf(evalCalc('sin(#1)', [ang(Math.PI / 2)], { angleUnit: 'rad' })), 1, 1e-12);
  });

  it('求值失败原样上报（除零、定义域、溢出、超限）', () => {
    expectErr(evalCalc('#1 / 0', [len(3)]), 'undefined_expression');
    expectErr(evalCalc('sqrt(#1)', [len(-1)]), 'undefined_expression');
    expectErr(evalCalc('exp(#1)', [len(1000)]), 'numeric');
    const huge: ExprToken[] = Array.from({ length: MAX_EXPR_TOKENS + 1 }, () => ({ op: RpnOp.PUSH_NUMBER, value: 1 }));
    expectErr(evaluate(ObjType.CALCULATION, [], calcTokens(huge)), 'limit_exceeded');
    expectErr(
      evaluate(ObjType.CALCULATION, [], calcTokens([{ op: RpnOp.PUSH_NUMBER, value: Number.NaN }])),
      'invalid_input'
    );
  });

  it('文本口径：小数位夹到 MAX_DECIMALS，锚点原样带出', () => {
    expect(textOf(evalCalc('1 / 3', [], { decimals: 4 }))).toBe('0.3333');
    expect(textOf(evalCalc('1 / 3', [], { decimals: 0 }))).toBe('0');
    expect(textOf(evalCalc('1 / 3', [], { decimals: 200 }))).toBe('0.333333333333333');
    // 表达式结果不带量纲：° 由渲染层按 DOCS.angle_unit 追加（ARCHITECTURE.md 第 9 节 #27）
    expect(textOf(evalCalc('90', [], { angleUnit: 'deg' }))).toBe('90.00');
    const g = expectOk(evalCalc('1', [], { anchor: P(7, 9) }));
    expect(g.kind === 'measure' ? g.anchor : null).toEqual(P(7, 9));
  });

  it('payload 的 type 与请求类型不符 → invalid_input', () => {
    expectErr(evaluate(ObjType.CALCULATION, [], parameter()), 'invalid_input');
  });
});

/**
 * 参数把区间随求值结果一起交出去（2.5）。画布上的轨道、命中框、指针→数值的换算都读这一个数：
 * 渲染层若自己去 params 再读一遍 min/max，「谁负责这个区间」就有两个答案（#30）。
 */
describe('PARAMETER 的 range：区间是求值结果的一部分', () => {
  const geomOf = (over: Partial<ParameterParams> = {}): Geometry =>
    expectOk(evaluate(ObjType.PARAMETER, [], parameter(over)));
  const asMeasure = (g: Geometry) => {
    if (g.kind !== 'measure') throw new Error(`期望 measure，实际 ${g.kind}`);
    return g;
  };

  it('range 就是 payload 的 min/max；普通计算没有这一项', () => {
    expect(asMeasure(geomOf({ min: -3, max: 7 })).range).toEqual({ min: -3, max: 7 });
    expect(asMeasure(expectOk(evalCalc('#1 * 2', [len(3)]))).range).toBeUndefined();
  });

  it('只有区间不同的两个度量不相等：换一个驱动参数不是「什么都没变」', () => {
    // 撤销栈与重算都靠 `geometryEquals` 判「这一格值不值得记账」，
    // 区间不在比较里的话，把参数从 0..2 换成 0..10 就悄悄不留痕迹，画布上的轨道长短却已经不同
    expect(geometryEquals(geomOf({ min: 0, max: 2 }), geomOf({ min: 0, max: 10 }))).toBe(false);
    expect(geometryEquals(geomOf({ min: 0, max: 2 }), geomOf({ min: 0, max: 2 }))).toBe(true);
  });

  it('一侧有区间、一侧没有，也算不同；两边都没有则照旧相等', () => {
    const withRange = geomOf({ value: 5 });
    const plain = measure(5);
    expect(asMeasure(withRange).range).toEqual({ min: 0, max: 10 });
    expect(geometryEquals(withRange, plain)).toBe(false);
    expect(geometryEquals(plain, measure(5))).toBe(true);
  });
});

describe('PARAMETER', () => {
  const valueOf = (over: Partial<ParameterParams>): number => numOf(evaluate(ObjType.PARAMETER, [], parameter(over)));

  it('无级（step=0）只把值夹进区间', () => {
    expect(valueOf({ value: 5 })).toBe(5);
    expect(valueOf({ value: -3 })).toBe(0);
    expect(valueOf({ value: 99 })).toBe(10);
  });

  it('有级时吸附到 min + k·step 的格点，UI 滑块因此可以只管给原始数', () => {
    expect(valueOf({ value: 3.9, step: 2, min: 1, max: 5 })).toBe(3);
    expect(valueOf({ value: 0.2, step: 0.5 })).toBe(0);
    expect(valueOf({ value: 0.3, step: 0.5 })).toBe(0.5);
    expectNear(valueOf({ value: 7, step: 1 / 3 }), 7, 1e-12);
  });

  it('step 不整除区间时，最靠近 max 的格点才是上界', () => {
    expect(valueOf({ value: 10, min: 0, max: 10, step: 3 })).toBe(9);
  });

  it('极端 step（0 与区间之比小于浮点精度）不炸，值仍落在区间内', () => {
    const v = valueOf({ value: 1e-320, min: 0, max: 1, step: 1e-320 });
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeLessThanOrEqual(1);
    expect(Number.isFinite(v)).toBe(true);
  });

  it('非法 payload 分别按 numeric / invalid_input 归类', () => {
    expectErr(evaluate(ObjType.PARAMETER, [], parameter({ value: Number.NaN })), 'numeric');
    expectErr(evaluate(ObjType.PARAMETER, [], parameter({ min: Number.POSITIVE_INFINITY })), 'numeric');
    expectErr(evaluate(ObjType.PARAMETER, [], parameter({ min: 5, max: 5 })), 'invalid_input');
    expectErr(evaluate(ObjType.PARAMETER, [], parameter({ min: 6, max: 5 })), 'invalid_input');
    expectErr(evaluate(ObjType.PARAMETER, [], parameter({ step: -1 })), 'invalid_input');
    expectErr(evaluate(ObjType.PARAMETER, [], parameter({ step: Number.NaN })), 'invalid_input');
  });

  it('它是 $ 引用与动画/滑块共同的数据源，文本按自己的小数位', () => {
    expect(textOf(evaluate(ObjType.PARAMETER, [], parameter({ value: 2 / 3, decimals: 3 })))).toBe('0.667');
    expectNear(numOf(evalCalc('$1 ^ 2', [prm(3)])), 9, 1e-12);
    // 参数值本身就是「吸附后的值」，所以表达式引用它时拿到的和画布上显示的是同一个数
    const snapped = numOf(evaluate(ObjType.PARAMETER, [], parameter({ value: 3.9, step: 2, min: 1, max: 5 })));
    expectNear(numOf(evalCalc('$1 + 1', [prm(snapped)])), 4, 1e-12);
  });

  it('NO_ENV 下不需要任何父对象即可求值（参数是自足源）', () => {
    expectNear(numOf(evaluate(ObjType.PARAMETER, [], parameter({ value: 1.5 }), NO_ENV)), 1.5, 0);
  });
});
