import { compileFunctionSource } from '../../src/core/expression/function';
import { describe, it, expect } from 'vitest';
import { evaluate } from '../../src/core/objects/evaluate';
import { ObjType } from '../../src/core/objects/types';
import type { Params } from '../../src/core/objects/params';
import type { Geometry } from '../../src/core/geometry/geometry';
import type { Vec2 } from '../../src/core/geometry/vec2';
import {
  circle,
  expectErr,
  expectNear,
  expectOk,
  expectVec,
  line,
  measure,
  P,
  point,
  ray,
  seg,
  whyOf
} from './helpers';

const noP = (type: ObjType): Params => ({ type, value: {} } as Params);
const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const onPath = (t: number): Params => ({ type: ObjType.POINT_ON_PATH, value: { t } });
const branch = (b: number): Params => ({ type: ObjType.INTERSECTION, value: { branch: b } });
const bisector = (b = 0): Params => ({ type: ObjType.ANGLE_BISECTOR, value: { branch: b } });
const arcT = (t0: number, t1: number): Params => ({ type: ObjType.ARC_ON_CIRCLE, value: { t0, t1 } });

const asVec = (g: Geometry): Vec2 => {
  if (g.kind !== 'point') throw new Error(`期望 point，实际 ${g.kind}`);
  return g.p;
};

const asCircle = (g: Geometry): { center: Vec2; r: number } => {
  if (g.kind !== 'circle') throw new Error(`期望 circle，实际 ${g.kind}`);
  return { center: g.center, r: g.r };
};

const asLine = (g: Geometry): { kind: string; a: Vec2; b: Vec2 } => {
  if (g.kind !== 'line' && g.kind !== 'segment' && g.kind !== 'ray' && g.kind !== 'vector') {
    throw new Error(`期望线类，实际 ${g.kind}`);
  }
  return g;
};

describe('FREE_POINT', () => {
  it('直接给出世界坐标', () => {
    expectVec(asVec(expectOk(evaluate(ObjType.FREE_POINT, [], free(3, 4)))), P(3, 4));
  });

  it('非有限坐标 → numeric（绝不把 NaN 交给渲染层）', () => {
    expectErr(evaluate(ObjType.FREE_POINT, [], free(Number.NaN, 1)), 'numeric');
    expectErr(evaluate(ObjType.FREE_POINT, [], free(0, Number.POSITIVE_INFINITY)), 'numeric');
  });
});

describe('POINT_ON_PATH', () => {
  it('线段上的点按 t 定位', () => {
    expectVec(asVec(expectOk(evaluate(ObjType.POINT_ON_PATH, [seg(P(0, 0), P(4, 2))], onPath(0.5)))), P(2, 1));
  });

  it('圆上的点按 t→角度定位', () => {
    const g = expectOk(evaluate(ObjType.POINT_ON_PATH, [circle(1, 1, 3)], onPath(0.25)));
    expectVec(asVec(g), P(1, 4), 1e-12);
  });

  it('超出线段定义域的 t → out_of_domain', () => {
    const e = expectErr(evaluate(ObjType.POINT_ON_PATH, [seg(P(0, 0), P(1, 0))], onPath(1.5)), 'out_of_domain');
    expect(e.detail?.['kind']).toBe('segment');
  });

  it('射线与直线允许无界 t', () => {
    expectVec(asVec(expectOk(evaluate(ObjType.POINT_ON_PATH, [ray(P(0, 0), P(1, 0))], onPath(7)))), P(7, 0));
    expectVec(asVec(expectOk(evaluate(ObjType.POINT_ON_PATH, [line(P(0, 0), P(1, 0))], onPath(-7)))), P(-7, 0));
  });

  it('宿主不是路径 → unsupported', () => {
    expectErr(evaluate(ObjType.POINT_ON_PATH, [point(P(0, 0))], onPath(0.5)), 'unsupported');
  });

  it('params 与 type 不一致（损坏数据）→ unsupported 而非崩溃', () => {
    const e = expectErr(evaluate(ObjType.POINT_ON_PATH, [seg(P(0, 0), P(1, 0))], branch(0)), 'invalid_input');
    expect(whyOf(e)).toBe('params_type_mismatch');
  });

  it('缺少宿主父对象 → missing_parent', () => {
    expectErr(evaluate(ObjType.POINT_ON_PATH, [], onPath(0.5)), 'missing_parent');
  });
});

describe('INTERSECTION', () => {
  const c1 = circle(0, 0, 1);
  const c2 = circle(1, 0, 1);

  it('两个解由 branch 选择', () => {
    const b0 = asVec(expectOk(evaluate(ObjType.INTERSECTION, [c1, c2], branch(0))));
    const b1 = asVec(expectOk(evaluate(ObjType.INTERSECTION, [c1, c2], branch(1))));
    expectNear(b0.y, -Math.sqrt(3) / 2);
    expectNear(b1.y, Math.sqrt(3) / 2);
    expectNear(b0.x, 0.5);
    expectNear(b1.x, 0.5);
  });

  it('解消失后 branch 越界 → 退化而不是抓取另一个解', () => {
    const e = expectErr(evaluate(ObjType.INTERSECTION, [c1, circle(3, 0, 1)], branch(0)), 'no_intersection');
    expect(whyOf(e)).toBe('separate_or_contained');
    const e2 = expectErr(evaluate(ObjType.INTERSECTION, [c1, circle(2, 0, 1)], branch(1)), 'no_intersection');
    expect(whyOf(e2)).toBe('branch_vanished');
  });

  it('不支持的对象对 → unsupported', () => {
    expectErr(evaluate(ObjType.INTERSECTION, [point(P(0, 0)), c1], branch(0)), 'unsupported');
  });

  it('父对象不足两个 → missing_parent', () => {
    expectErr(evaluate(ObjType.INTERSECTION, [c1], branch(0)), 'missing_parent');
  });
});

describe('MIDPOINT', () => {
  it('两点中点', () => {
    expectVec(asVec(expectOk(evaluate(ObjType.MIDPOINT, [point(P(1, 1)), point(P(5, 3))], noP(ObjType.MIDPOINT)))), P(3, 2));
  });

  it('线段中点（父对象直接给线段）', () => {
    expectVec(asVec(expectOk(evaluate(ObjType.MIDPOINT, [seg(P(0, 0), P(6, -4))], noP(ObjType.MIDPOINT)))), P(3, -2));
  });

  it('两点重合时中点仍是该点（有定义，不是退化）', () => {
    expectVec(
      asVec(expectOk(evaluate(ObjType.MIDPOINT, [point(P(2, 2)), point(P(2, 2))], noP(ObjType.MIDPOINT)))),
      P(2, 2)
    );
  });

  it('父对象不是点也不是线类 → unsupported', () => {
    expectErr(evaluate(ObjType.MIDPOINT, [circle(0, 0, 1), point(P(1, 1))], noP(ObjType.MIDPOINT)), 'unsupported');
  });
});

describe('PERP_FOOT', () => {
  it('到无限直线的垂足总在定义域内', () => {
    expectVec(asVec(expectOk(evaluate(ObjType.PERP_FOOT, [point(P(2, 3)), line(P(0, 0), P(9, 0))], noP(ObjType.PERP_FOOT)))), P(2, 0));
  });

  it('竖直线段的垂足不使用斜率', () => {
    expectVec(
      asVec(expectOk(evaluate(ObjType.PERP_FOOT, [point(P(2, 3)), seg(P(1, -5), P(1, 5))], noP(ObjType.PERP_FOOT)))),
      P(1, 3)
    );
  });

  it('垂足落在线段外 → out_of_domain（内部规范 3.3 举例的情形）', () => {
    const e = expectErr(
      evaluate(ObjType.PERP_FOOT, [point(P(9, 3)), seg(P(0, 0), P(1, 0))], noP(ObjType.PERP_FOOT)),
      'out_of_domain'
    );
    expect(e.detail?.['kind']).toBe('segment');
  });

  it('退化宿主（两端重合线段）→ coincident', () => {
    expectErr(evaluate(ObjType.PERP_FOOT, [point(P(1, 1)), seg(P(2, 2), P(2, 2))], noP(ObjType.PERP_FOOT)), 'coincident');
  });

  it('宿主是圆 → unsupported', () => {
    expectErr(evaluate(ObjType.PERP_FOOT, [point(P(1, 1)), circle(0, 0, 1)], noP(ObjType.PERP_FOOT)), 'unsupported');
  });
});

describe('CUT_POINT 截取长度', () => {
  const cut = (): Params => ({ type: ObjType.CUT_POINT, value: {} } as Params);

  it('在射线上从端点量出与已知线段等长的一段（AD = BC）', () => {
    expectVec(asVec(expectOk(evaluate(ObjType.CUT_POINT, [ray(P(0, 0), P(0, 5)), seg(P(1, 1), P(4, 5))], cut()))), P(0, 5));
  });

  it('来源是单值长度度量时按数值截取', () => {
    expectVec(asVec(expectOk(evaluate(ObjType.CUT_POINT, [seg(P(0, 0), P(10, 0)), measure(3.5)], cut()))), P(3.5, 0));
  });

  it('来源是两个点时按两点距离截取', () => {
    const g = evaluate(ObjType.CUT_POINT, [line(P(2, 2), P(2, 3)), point(P(0, 0)), point(P(3, 4))], cut());
    expectVec(asVec(expectOk(g)), P(2, 7));
  });

  it('宿主退化（起点 = 方向点）→ coincident', () => {
    expectErr(evaluate(ObjType.CUT_POINT, [seg(P(1, 1), P(1, 1)), measure(2)], cut()), 'coincident');
  });

  it('两点来源只给了一个点 → missing_parent', () => {
    expectErr(evaluate(ObjType.CUT_POINT, [seg(P(0, 0), P(1, 0)), point(P(3, 4))], cut()), 'missing_parent');
  });
});

describe('EQUAL_ANGLE_RAY 作一个角等于已知角', () => {
  const eq = (branch: number): Params => ({ type: ObjType.EQUAL_ANGLE_RAY, value: { branch } });
  // 已知 ∠BCD = 90°：B(1,0)、顶点 C(0,0)、D(0,1)；目标射线从 (2,2) 指向 +x
  const parents = [point(P(1, 0)), point(P(0, 0)), point(P(0, 1)), ray(P(2, 2), P(3, 2))];

  it('以目标射线为一边、按 branch 落在两侧', () => {
    const plus = asLine(expectOk(evaluate(ObjType.EQUAL_ANGLE_RAY, parents, eq(0))));
    const minus = asLine(expectOk(evaluate(ObjType.EQUAL_ANGLE_RAY, parents, eq(1))));
    expectVec(plus.a, P(2, 2));
    expectVec(plus.b, P(2, 3));
    expectVec(minus.b, P(2, 1));
  });

  it('已知角退化（顶点与边上点重合）→ coincident', () => {
    const flat = [point(P(0, 0)), point(P(0, 0)), point(P(0, 1)), ray(P(2, 2), P(3, 2))];
    expectErr(evaluate(ObjType.EQUAL_ANGLE_RAY, flat, eq(0)), 'coincident');
  });

  it('目标方向退化 → coincident', () => {
    const still = [point(P(1, 0)), point(P(0, 0)), point(P(0, 1)), ray(P(2, 2), P(2, 2))];
    expectErr(evaluate(ObjType.EQUAL_ANGLE_RAY, still, eq(0)), 'coincident');
  });
});

describe('DIVIDE_POINT / DIVIDE_RAY n 等分', () => {
  const dp = (n: number, k: number): Params => ({ type: ObjType.DIVIDE_POINT, value: { n, k } });
  const dr = (n: number, k: number, branch = 0): Params => ({ type: ObjType.DIVIDE_RAY, value: { n, k, branch } });

  it('线段三等分点落在 1/3、2/3', () => {
    const host = seg(P(0, 0), P(6, 3));
    expectVec(asVec(expectOk(evaluate(ObjType.DIVIDE_POINT, [host], dp(3, 1)))), P(2, 1));
    expectVec(asVec(expectOk(evaluate(ObjType.DIVIDE_POINT, [host], dp(3, 2)))), P(4, 2));
  });

  it('n 或 k 越界 → invalid_input；宿主不是线段 → unsupported', () => {
    const host = seg(P(0, 0), P(6, 3));
    expectErr(evaluate(ObjType.DIVIDE_POINT, [host], dp(1, 1)), 'invalid_input');
    expectErr(evaluate(ObjType.DIVIDE_POINT, [host], dp(3, 0)), 'invalid_input');
    expectErr(evaluate(ObjType.DIVIDE_POINT, [host], dp(3, 3)), 'invalid_input');
    expectErr(evaluate(ObjType.DIVIDE_POINT, [ray(P(0, 0), P(6, 3))], dp(3, 1)), 'unsupported');
  });

  it('角的 n 等分射线按 k/n 扫过已知角，branch 换一侧', () => {
    const parents = [point(P(1, 0)), point(P(0, 0)), point(P(0, 1))];
    const r1 = asLine(expectOk(evaluate(ObjType.DIVIDE_RAY, parents, dr(3, 1))));
    const r2 = asLine(expectOk(evaluate(ObjType.DIVIDE_RAY, parents, dr(3, 2))));
    const mirror = asLine(expectOk(evaluate(ObjType.DIVIDE_RAY, parents, dr(3, 1, 1))));
    expectVec(r1.a, P(0, 0));
    expectVec(r1.b, P(Math.sqrt(3) / 2, 0.5));
    expectVec(r2.b, P(0.5, Math.sqrt(3) / 2));
    expectVec(mirror.b, P(Math.sqrt(3) / 2, -0.5));
  });

  it('顶点与边上点重合 → coincident', () => {
    const flat = [point(P(0, 0)), point(P(0, 0)), point(P(0, 1))];
    expectErr(evaluate(ObjType.DIVIDE_RAY, flat, dr(3, 1)), 'coincident');
  });
});

describe('线类对象', () => {
  for (const type of [ObjType.SEGMENT, ObjType.RAY, ObjType.LINE, ObjType.VECTOR] as const) {
    it(`${type.toString(16)} 保留两端点与类型`, () => {
      const g = asLine(expectOk(evaluate(type, [point(P(0, 0)), point(P(2, 1))], noP(type))));
      expect(g.kind).toBe(type === ObjType.SEGMENT ? 'segment' : type === ObjType.RAY ? 'ray' : type === ObjType.LINE ? 'line' : 'vector');
      expectVec(g.b, P(2, 1));
    });

    it(`${type.toString(16)} 两端点重合 → coincident`, () => {
      expectErr(evaluate(type, [point(P(3, 3)), point(P(3, 3))], noP(type)), 'coincident');
    });
  }
});

describe('垂线 / 平行线 / 角平分线', () => {
  it('垂线方向是宿主方向旋转 90°', () => {
    const g = asLine(expectOk(evaluate(ObjType.PERPENDICULAR, [point(P(1, 1)), line(P(0, 0), P(5, 0))], noP(ObjType.PERPENDICULAR))));
    expectVec(g.a, P(1, 1));
    expectVec(g.b, P(1, 2));
  });

  it('平行线保持方向且平移不变', () => {
    const g = asLine(expectOk(evaluate(ObjType.PARALLEL, [point(P(1, 1)), seg(P(0, 0), P(3, 3))], noP(ObjType.PARALLEL))));
    // 约定：用单位方向构造直线两端点，世界坐标不因宿主长度而缩放
    expectVec(g.b, P(1 + Math.SQRT1_2, 1 + Math.SQRT1_2), 1e-12);
  });

  it('宿主退化时两者都判 coincident', () => {
    expectErr(evaluate(ObjType.PERPENDICULAR, [point(P(0, 0)), seg(P(1, 1), P(1, 1))], noP(ObjType.PERPENDICULAR)), 'coincident');
    expectErr(evaluate(ObjType.PARALLEL, [point(P(0, 0)), seg(P(1, 1), P(1, 1))], noP(ObjType.PARALLEL)), 'coincident');
  });

  it('直角平分线在 45° 方向', () => {
    const g = asLine(
      expectOk(evaluate(ObjType.ANGLE_BISECTOR, [point(P(1, 0)), point(P(0, 0)), point(P(0, 1))], bisector()))
    );
    expectVec(g.a, P(0, 0));
    expectVec(g.b, P(Math.SQRT1_2, Math.SQRT1_2), 1e-12);
  });

  it('平角时平分线方向病态 → collinear', () => {
    const e = expectErr(
      evaluate(ObjType.ANGLE_BISECTOR, [point(P(1, 0)), point(P(0, 0)), point(P(-1, 0))], bisector()),
      'collinear'
    );
    expect(whyOf(e)).toBe('straight_angle');
  });

  it('边点与顶点重合 → coincident', () => {
    expectErr(
      evaluate(ObjType.ANGLE_BISECTOR, [point(P(0, 0)), point(P(0, 0)), point(P(0, 1))], bisector()),
      'coincident'
    );
  });

  it('两线定义的角：branch 0/1 给出两条互相垂直的平分线，都过同一个交点', () => {
    const g1 = line(P(0, 0), P(2, 0));
    const g2 = line(P(0, 0), P(0, 2));
    const a = asLine(expectOk(evaluate(ObjType.ANGLE_BISECTOR, [g1, g2], bisector(0))));
    const b = asLine(expectOk(evaluate(ObjType.ANGLE_BISECTOR, [g1, g2], bisector(1))));
    expectVec(a.a, P(0, 0), 1e-12);
    expectVec(b.a, P(0, 0), 1e-12);
    const da = { x: a.b.x - a.a.x, y: a.b.y - a.a.y };
    const db = { x: b.b.x - b.a.x, y: b.b.y - b.a.y };
    // d1+d2 = (1,1) 归一到 45°；d1−d2 = (1,−1) 归一到 −45°，两者点积为 0
    expectVec(da, P(Math.SQRT1_2, Math.SQRT1_2), 1e-12);
    expectVec(db, P(Math.SQRT1_2, -Math.SQRT1_2), 1e-12);
    expect(da.x * db.x + da.y * db.y).toBeCloseTo(0, 12);
  });

  it('两线形式：挪动交点但方向不变，branch 选中的那一支不跳变', () => {
    const a = asLine(expectOk(evaluate(ObjType.ANGLE_BISECTOR, [line(P(0, 0), P(1, 0)), line(P(0, 0), P(0, 1))], bisector(0))));
    const b = asLine(expectOk(evaluate(ObjType.ANGLE_BISECTOR, [line(P(3, 2), P(4, 2)), line(P(3, 2), P(3, 3))], bisector(0))));
    expectVec(b.a, P(3, 2), 1e-12);
    expectVec({ x: b.b.x - b.a.x, y: b.b.y - b.a.y }, { x: a.b.x - a.a.x, y: a.b.y - a.a.y }, 1e-12);
  });

  it('branch 越界即拒，不夹取；三点形式不读 branch', () => {
    const e = expectErr(
      evaluate(ObjType.ANGLE_BISECTOR, [line(P(0, 0), P(1, 0)), line(P(0, 0), P(0, 1))], bisector(2)),
      'invalid_input'
    );
    expect(whyOf(e)).toBe('bisector_branch');
    // 三点定义的角只有一条内角平分线，branch=1 不改变 M1 以来的结果
    const three = asLine(expectOk(evaluate(ObjType.ANGLE_BISECTOR, [point(P(1, 0)), point(P(0, 0)), point(P(0, 1))], bisector(1))));
    expectVec(three.b, P(Math.SQRT1_2, Math.SQRT1_2), 1e-12);
  });

  it('两条平行线没有交点，平分线随之退化', () => {
    expectErr(
      evaluate(ObjType.ANGLE_BISECTOR, [line(P(0, 0), P(1, 0)), line(P(0, 1), P(1, 1))], bisector(0)),
      'no_intersection'
    );
  });
});

describe('圆', () => {
  it('圆心 + 圆上点', () => {
    const c = asCircle(expectOk(evaluate(ObjType.CIRCLE_CP, [point(P(0, 0)), point(P(3, 4))], noP(ObjType.CIRCLE_CP))));
    expectNear(c.r, 5);
  });

  it('半径为 0 → zero_radius', () => {
    expectErr(evaluate(ObjType.CIRCLE_CP, [point(P(1, 1)), point(P(1, 1))], noP(ObjType.CIRCLE_CP)), 'zero_radius');
  });

  it('圆心 + 度量值', () => {
    const m = measure(7, '7.00');
    const c = asCircle(expectOk(evaluate(ObjType.CIRCLE_CR, [point(P(1, 1)), m], noP(ObjType.CIRCLE_CR))));
    expectNear(c.r, 7);
    expectVec(c.center, P(1, 1));
  });

  it('度量值为 0 或 NaN → 退化', () => {
    expectErr(
      evaluate(ObjType.CIRCLE_CR, [point(P(0, 0)), measure(0, '0')], noP(ObjType.CIRCLE_CR)),
      'zero_radius'
    );
    expectErr(
      evaluate(ObjType.CIRCLE_CR, [point(P(0, 0)), measure(Number.NaN, 'NaN')], noP(ObjType.CIRCLE_CR)),
      'numeric'
    );
  });

  it('半径也可以来自另一个点', () => {
    const c = asCircle(expectOk(evaluate(ObjType.CIRCLE_CR, [point(P(0, 0)), point(P(0, 2))], noP(ObjType.CIRCLE_CR))));
    expectNear(c.r, 2);
  });

  it('三点定圆：直角三角形的外接圆半径是斜边一半', () => {
    const g = expectOk(
      evaluate(ObjType.CIRCLE_3P, [point(P(0, 0)), point(P(3, 0)), point(P(0, 4))], noP(ObjType.CIRCLE_3P))
    );
    const c = asCircle(g);
    expectNear(c.r, 2.5);
    expectVec(c.center, P(1.5, 2));
  });

  it('三点共线 → collinear', () => {
    expectErr(evaluate(ObjType.CIRCLE_3P, [point(P(0, 0)), point(P(1, 1)), point(P(2, 2))], noP(ObjType.CIRCLE_3P)), 'collinear');
  });

  it('三点重合 → collinear', () => {
    expectErr(evaluate(ObjType.CIRCLE_3P, [point(P(1, 1)), point(P(1, 1)), point(P(1, 1))], noP(ObjType.CIRCLE_3P)), 'collinear');
  });
});

describe('弧', () => {
  it('圆上弧把 t 映射为角度', () => {
    const g = expectOk(evaluate(ObjType.ARC_ON_CIRCLE, [circle(0, 0, 2)], arcT(0, 0.25)));
    if (g.kind !== 'arc') throw new Error('应为 arc');
    expectNear(g.a0, 0);
    expectNear(g.a1, Math.PI / 2);
    expectNear(g.r, 2);
  });

  it('t 环绕后仍归一到 [0,2π)', () => {
    const g = expectOk(evaluate(ObjType.ARC_ON_CIRCLE, [circle(0, 0, 1)], arcT(1.25, 2.5)));
    if (g.kind !== 'arc') throw new Error('应为 arc');
    expectNear(g.a0, Math.PI / 2, 1e-12);
    expectNear(g.a1, Math.PI, 1e-12);
  });

  it('宿主不是圆 → unsupported', () => {
    expectErr(evaluate(ObjType.ARC_ON_CIRCLE, [line(P(0, 0), P(1, 1))], arcT(0, 0.5)), 'unsupported');
  });

  it('三点弧：逆时针顺序给出上半圆', () => {
    const g = expectOk(
      evaluate(ObjType.ARC_3P, [point(P(1, 0)), point(P(0, 1)), point(P(-1, 0))], noP(ObjType.ARC_3P))
    );
    if (g.kind !== 'arc') throw new Error('应为 arc');
    expectNear(g.a0, 0, 1e-12);
    expectNear(g.a1, Math.PI, 1e-12);
    expectNear(g.r, 1, 1e-12);
  });

  it('三点弧：顺时针顺序仍表示同一个点集（下半圆）', () => {
    const g = expectOk(
      evaluate(ObjType.ARC_3P, [point(P(1, 0)), point(P(0, -1)), point(P(-1, 0))], noP(ObjType.ARC_3P))
    );
    if (g.kind !== 'arc') throw new Error('应为 arc');
    // 用「弧上的点」验证点集，而不是纠缠首尾标签
    const midAngle = g.a0 + Math.PI / 2;
    expectNear(Math.cos(midAngle), 0, 1e-12);
    expectNear(Math.sin(midAngle), -1, 1e-12);
  });

  it('三点共线 → collinear', () => {
    expectErr(evaluate(ObjType.ARC_3P, [point(P(0, 0)), point(P(1, 0)), point(P(2, 0))], noP(ObjType.ARC_3P)), 'collinear');
  });
});

describe('未实现与损坏输入', () => {
  it('内核尚未实现的类型明确报 unsupported，而不是静默产出错误几何', () => {
    // TEXT / INK 已有求值器；LABEL 仍是「类型认识但没有求值器」的样本
    const e = expectErr(evaluate(ObjType.LABEL, [], noP(ObjType.LABEL)), 'unsupported');
    expect(whyOf(e)).toBe('evaluator_not_implemented');
  });

  it('两线夹角需要 branch 字段，未落地前不猜测分支', () => {
    const e = expectErr(
      evaluate(ObjType.MEASURE_ANGLE, [line(P(0, 0), P(1, 0)), line(P(0, 0), P(0, 1))], noP(ObjType.MEASURE_ANGLE)),
      'unsupported'
    );
    expect(whyOf(e)).toBe('two_line_angle_needs_branch');
  });

  it('父几何类型不符预期时拒绝求值', () => {
    expectErr(evaluate(ObjType.CIRCLE_CP, [circle(0, 0, 1), point(P(1, 0))], noP(ObjType.CIRCLE_CP)), 'unsupported');
  });
});

describe('专业构造模块：三角形的心与陪位中线', () => {
  // 直角 △：A(0,0) 为直角顶点，|AB|=4、|AC|=3、|BC|=5
  const tri: readonly Geometry[] = [point(P(0, 0)), point(P(4, 0)), point(P(0, 3))];
  const evalTri = (type: ObjType, parents: readonly Geometry[] = tri): Geometry =>
    expectOk(evaluate(type, parents, noP(type)));

  it('陪位中线是过顶点 A 的无限直线，方向 ∝ 分点 P=(b²B+c²C)/(b²+c²)', () => {
    const l = asLine(evalTri(ObjType.SYMMEDIAN));
    expect(l.kind).toBe('line');
    expectVec(l.a, P(0, 0), 0);
    // b²=9、c²=16 → P=(1.44,1.92)，单位方向 (0.6, 0.8)
    expectNear(l.b.x - l.a.x, 0.6, 1e-12);
    expectNear(l.b.y - l.a.y, 0.8, 1e-12);
  });

  it('陪位点 K 的重心坐标 (a²:b²:c²) = (25:9:16)', () => {
    expectVec(asVec(evalTri(ObjType.SYMMEDIAN_POINT)), P(36 / 50, 48 / 50), 1e-12);
  });

  it('垂心落在直角顶点 A', () => {
    expectVec(asVec(evalTri(ObjType.ORTHOCENTER)), P(0, 0), 1e-12);
  });

  it('内心是 (1, 1)', () => {
    expectVec(asVec(evalTri(ObjType.INCENTER)), P(1, 1), 1e-12);
  });

  it('外心落在斜边中点 (2, 1.5)', () => {
    expectVec(asVec(evalTri(ObjType.CIRCUMCENTER)), P(2, 1.5), 1e-12);
  });

  it('等角共轭：重心的像是陪位点 K（四个父点，缺一不可）', () => {
    const G = point(P(4 / 3, 1));
    expectVec(asVec(evalTri(ObjType.ISOGONAL_CONJUGATE, [...tri, G])), P(36 / 50, 48 / 50), 1e-9);
    expectErr(evaluate(ObjType.ISOGONAL_CONJUGATE, tri, noP(ObjType.ISOGONAL_CONJUGATE)), 'missing_parent');
  });

  it('共线三点对所有新类型都明确退化（不产出 NaN 几何）', () => {
    const flat: readonly Geometry[] = [point(P(0, 0)), point(P(1, 0)), point(P(2, 0))];
    for (const t of [
      ObjType.SYMMEDIAN,
      ObjType.SYMMEDIAN_POINT,
      ObjType.ORTHOCENTER,
      ObjType.INCENTER,
      ObjType.CIRCUMCENTER
    ]) {
      expectErr(evaluate(t, flat, noP(t)), 'collinear');
    }
  });

  it('父对象不是点时按 unsupported 拒绝，而不是拿线类几何硬算', () => {
    expectErr(
      evaluate(ObjType.SYMMEDIAN_POINT, [line(P(0, 0), P(1, 0)), point(P(4, 0)), point(P(0, 3))], noP(ObjType.SYMMEDIAN_POINT)),
      'unsupported'
    );
  });
});

describe('M8 预设工具扩展：近代欧式几何与竞赛构型', () => {
  const A = point(P(0, 0)), B = point(P(4, 0)), C = point(P(0, 3));
  const tri: readonly Geometry[] = [A, B, C];
  const evalT = (type: ObjType, parents: readonly Geometry[] = tri): Geometry =>
    expectOk(evaluate(type, parents, noP(type)));
  const onCircle = point(P(4.5, 1.5));
  const c1 = circle(0, 0, 2);
  const c2 = circle(4, 0, 2);

  it('七个点类构造输出 point，且几何值落在已知解上', () => {
    expectVec(asVec(evalT(ObjType.CENTROID)), P(4 / 3, 1), 1e-12);
    expectVec(asVec(evalT(ObjType.EXCENTER)), P(6, 6), 1e-12);
    expectVec(asVec(evalT(ObjType.GERGONNE_POINT)), P(8 / 11, 9 / 11), 1e-12);
    expectVec(asVec(evalT(ObjType.NAGEL_POINT)), P(2, 1), 1e-12);
    expectVec(asVec(expectOk(evaluate(ObjType.HARMONIC_CONJUGATE, [A, B, point(P(1, 0))], noP(ObjType.HARMONIC_CONJUGATE)))), P(-2, 0), 1e-12);
    expectVec(asVec(expectOk(evaluate(ObjType.INVERSE_POINT, [A, point(P(2, 0)), point(P(4, 0))], noP(ObjType.INVERSE_POINT)))), P(1, 0), 1e-12);
    expectVec(asVec(expectOk(evaluate(ObjType.SPIRAL_CENTER, [A, point(P(2, 0)), point(P(0, 2)), point(P(4, 2))], noP(ObjType.SPIRAL_CENTER)))), P(0, -2), 1e-12);
  });

  it('三个圆类构造输出 circle，且圆心/半径是已知解', () => {
    const cc = asCircle(evalT(ObjType.CIRCUMCIRCLE));
    expectVec(cc.center, P(2, 1.5), 1e-12);
    expect(cc.r).toBeCloseTo(2.5, 12);
    const ic = asCircle(evalT(ObjType.INCIRCLE));
    expectVec(ic.center, P(1, 1), 1e-12);
    expect(ic.r).toBeCloseTo(1, 12);
    const np = asCircle(evalT(ObjType.NINE_POINT_CIRCLE));
    expectVec(np.center, P(1, 0.75), 1e-12);
    expect(np.r).toBeCloseTo(1.25, 12);
  });

  it('欧拉线与西姆松线输出无限直线', () => {
    expect(asLine(evalT(ObjType.EULER_LINE)).kind).toBe('line');
    expect(asLine(expectOk(evaluate(ObjType.SIMSON_LINE, [...tri, onCircle], noP(ObjType.SIMSON_LINE)))).kind).toBe('line');
  });

  it('根轴（两圆父对象）与极线（圆 + 点）输出无限直线', () => {
    expect(asLine(expectOk(evaluate(ObjType.RADICAL_AXIS, [c1, c2], noP(ObjType.RADICAL_AXIS)))).kind).toBe('line');
    expect(asLine(expectOk(evaluate(ObjType.POLAR_LINE, [c1, point(P(4, 0))], noP(ObjType.POLAR_LINE)))).kind).toBe('line');
  });

  it('四点签名缺一个父点 → missing_parent；父对象类型不符 → unsupported', () => {
    expectErr(evaluate(ObjType.SPIRAL_CENTER, tri, noP(ObjType.SPIRAL_CENTER)), 'missing_parent');
    expectErr(evaluate(ObjType.SIMSON_LINE, tri, noP(ObjType.SIMSON_LINE)), 'missing_parent');
    expectErr(evaluate(ObjType.RADICAL_AXIS, [A, B], noP(ObjType.RADICAL_AXIS)), 'unsupported');
    expectErr(evaluate(ObjType.CENTROID, [line(P(0, 0), P(1, 0)), B, C], noP(ObjType.CENTROID)), 'unsupported');
  });

  it('退化输入明确归到公式的 Result，不产出 NaN 几何', () => {
    const flat: readonly Geometry[] = [point(P(0, 0)), point(P(1, 0)), point(P(2, 0))];
    expectErr(evaluate(ObjType.CIRCUMCIRCLE, flat, noP(ObjType.CIRCUMCIRCLE)), 'collinear');
    expectErr(evaluate(ObjType.RADICAL_AXIS, [c1, circle(0, 0, 3)], noP(ObjType.RADICAL_AXIS)), 'coincident');
    expectErr(evaluate(ObjType.SIMSON_LINE, [...tri, point(P(1, 1))], noP(ObjType.SIMSON_LINE)), 'out_of_domain');
  });
});

describe('M8b 预设工具：旁切圆与 Brocard 点的求值器接线', () => {
  const tri: readonly Geometry[] = [point(P(0, 0)), point(P(4, 0)), point(P(0, 3))];
  const ev = (type: ObjType, parents: readonly Geometry[] = tri): Geometry =>
    expectOk(evaluate(type, parents, noP(type)));

  it('EXCIRCLE 输出 circle，圆心与半径是 3-4-5 的 A 对旁切圆闭式值', () => {
    const c = asCircle(ev(ObjType.EXCIRCLE));
    expectVec(c.center, P(6, 6), 1e-12);
    expect(c.r).toBeCloseTo(6, 12);
  });

  it('重排 parents 得 B 对 / C 对旁切圆（同一类型，不靠三个编号）', () => {
    const [A, B, C] = tri;
    const cb = asCircle(ev(ObjType.EXCIRCLE, [B!, C!, A!]));
    expectVec(cb.center, P(-2, 2), 1e-12);
    expect(cb.r).toBeCloseTo(2, 12);
    const cc = asCircle(ev(ObjType.EXCIRCLE, [C!, A!, B!]));
    expectVec(cc.center, P(3, -3), 1e-12);
    expect(cc.r).toBeCloseTo(3, 12);
  });

  it('BROCARD_FIRST / SECOND 输出 point，且是 3-4-5 的闭式值', () => {
    expectVec(asVec(ev(ObjType.BROCARD_FIRST)), P(900 / 769, 432 / 769), 1e-12);
    expectVec(asVec(ev(ObjType.BROCARD_SECOND)), P(576 / 769, 1200 / 769), 1e-12);
  });

  it('父对象不是点时按 unsupported 拒绝，而不是拿线类几何硬算', () => {
    expectErr(
      evaluate(ObjType.EXCIRCLE, [line(P(0, 0), P(1, 0)), ...tri.slice(1)], noP(ObjType.EXCIRCLE)),
      'unsupported'
    );
    expectErr(
      evaluate(ObjType.BROCARD_FIRST, [line(P(0, 0), P(1, 0)), ...tri.slice(1)], noP(ObjType.BROCARD_FIRST)),
      'unsupported'
    );
  });

  it('缺父点 → missing_parent；共线三点 → collinear（不产出 NaN 几何）', () => {
    expectErr(evaluate(ObjType.EXCIRCLE, tri.slice(0, 2), noP(ObjType.EXCIRCLE)), 'missing_parent');
    const flat: readonly Geometry[] = [point(P(0, 0)), point(P(1, 0)), point(P(2, 0))];
    expectErr(evaluate(ObjType.EXCIRCLE, flat, noP(ObjType.EXCIRCLE)), 'collinear');
    expectErr(evaluate(ObjType.BROCARD_FIRST, flat, noP(ObjType.BROCARD_FIRST)), 'collinear');
    expectErr(evaluate(ObjType.BROCARD_SECOND, flat, noP(ObjType.BROCARD_SECOND)), 'collinear');
  });
});

describe('坐标系与函数图像（2.11）', () => {
  const coordParams = (over: Record<string, unknown> = {}): Params =>
    ({
      type: ObjType.COORD_SYSTEM,
      value: {
        origin: { x: 0, y: 0 },
        unit: 1,
        rotation: 0,
        bounded: false,
        xMin: -5,
        xMax: 5,
        yMin: -5,
        yMax: 5,
        showGrid: true,
        gridStep: 1,
        ...over
      }
    }) as Params;

  const fnParams = (xMin: number, xMax: number, source: string, sampleCount = 8): Params => {
    const built = compileFunctionSource(source);
    if (!built.ok) throw new Error(`表达式编译失败：${built.error.reason}`);
    return { type: ObjType.FUNCTION, value: { source, expr: built.value, xMin, xMax, sampleCount } };
  };

  it('坐标系求值原样返回几何，单位非正 / 范围倒置是 invalid_input', () => {
    const g = expectOk(evaluate(ObjType.COORD_SYSTEM, [], coordParams({ unit: 2, bounded: true })));
    if (g.kind !== 'coord') throw new Error(`期望 coord，实际 ${g.kind}`);
    expect(g.unit).toBe(2);
    expect(g.bounded).toBe(true);
    expectErr(evaluate(ObjType.COORD_SYSTEM, [], coordParams({ unit: 0 })), 'invalid_input');
    expectErr(evaluate(ObjType.COORD_SYSTEM, [], coordParams({ xMin: 3, xMax: -3 })), 'invalid_input');
  });

  it('y=x^2 在世界坐标里按 1:1 采样，端点数值正确', () => {
    const g = expectOk(evaluate(ObjType.FUNCTION, [], fnParams(-2, 2, 'x^2')));
    if (g.kind !== 'locus') throw new Error(`期望 locus，实际 ${g.kind}`);
    expect(g.curves.length).toBe(1);
    const pts = g.curves[0]!;
    expectVec(pts[0]!, P(-2, 4));
    expectVec(pts.at(-1)!, P(2, 4));
    expect(pts.some((p) => Math.abs(p.x) < 1e-9 && Math.abs(p.y) < 1e-9)).toBe(true);
  });

  it('父对象是坐标系时按它的原点与单位落图', () => {
    const host = expectOk(
      evaluate(ObjType.COORD_SYSTEM, [], coordParams({ origin: { x: 10, y: 5 }, unit: 2, bounded: true }))
    );
    const g = expectOk(evaluate(ObjType.FUNCTION, [host], fnParams(0, 1, 'x', 4)));
    if (g.kind !== 'locus') throw new Error(`期望 locus，实际 ${g.kind}`);
    const pts = g.curves[0]!;
    expectVec(pts[0]!, P(10, 5));
    expectVec(pts.at(-1)!, P(12, 7));
  });

  it('1/x 在 x=0 处断开成两段，而不是连出一条竖线', () => {
    const g = expectOk(evaluate(ObjType.FUNCTION, [], fnParams(-1, 1, '1/x', 8)));
    if (g.kind !== 'locus') throw new Error(`期望 locus，实际 ${g.kind}`);
    expect(g.curves.length).toBe(2);
  });

  it('横坐标区间倒置 / 采样数越界都拒绝', () => {
    expectErr(evaluate(ObjType.FUNCTION, [], fnParams(1, -1, 'x')), 'invalid_input');
    expectErr(evaluate(ObjType.FUNCTION, [], fnParams(0, 1, 'x', 0)), 'invalid_input');
    expectErr(evaluate(ObjType.FUNCTION, [], fnParams(0, 1, 'x', 999999)), 'limit_exceeded');
  });

  it('SVG 图片：中心与宽高变成四角，空源 / 非正尺寸拒绝', () => {
    const params = {
      type: ObjType.SVG_IMAGE,
      value: { svg: '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="1" cy="1" r="1"/></svg>', x: 2, y: 3, width: 4, height: 2 }
    } as const;
    const g = expectOk(evaluate(ObjType.SVG_IMAGE, [], params));
    if (g.kind !== 'image') throw new Error(`期望 image，实际 ${g.kind}`);
    expectVec(g.quad[0]!, P(0, 2));
    expectVec(g.quad[1]!, P(4, 2));
    expectVec(g.quad[2]!, P(4, 4));
    expectVec(g.quad[3]!, P(0, 4));
    expect(g.src?.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expectErr(evaluate(ObjType.SVG_IMAGE, [], { ...params, value: { ...params.value, svg: '  ' } }), 'invalid_input');
    expectErr(evaluate(ObjType.SVG_IMAGE, [], { ...params, value: { ...params.value, width: 0 } }), 'invalid_input');
  });
});
