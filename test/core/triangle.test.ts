/**
 * 三角形专业几何原语的单测。
 *
 * 两套独立口径互相核对：分点公式（BP:PC = AB²:AC²）算出的陪位中线方向，
 * 必须与「中线关于内角平分线反射」算出的方向一致；等角共轭必须是对合（P** = P），
 * 且重心 ↔ 陪位点、垂心 ↔ 外心这两对经典关系要成立。这样测的不是「公式抄对了」，
 * 而是「几何定义真的满足」。
 */
import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../src/core/geometry/vec2';
import { dot, lenSq, sub, unit } from '../../src/core/geometry/vec2';
import { circumcenter, incenter, isogonalConjugate, orthocenter, symmedianDir, symmedianPoint } from '../../src/core/geometry/triangle';
import type { Result } from '../../src/core/result';

function value<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`期望成功，得到 ${r.error.reason} ${JSON.stringify(r.error.detail ?? {})}`);
  return r.value;
}

function reason<T>(r: Result<T>): string {
  return r.ok ? '<ok>' : r.error.reason;
}

function near(a: Vec2, b: Vec2, tol = 1e-9): void {
  expect(Math.abs(a.x - b.x)).toBeLessThan(tol);
  expect(Math.abs(a.y - b.y)).toBeLessThan(tol);
}

/** 直角 △：A 是直角顶点，|AB|=4、|AC|=3、|BC|=5 */
const RIGHT: readonly [Vec2, Vec2, Vec2] = [
  { x: 0, y: 0 },
  { x: 4, y: 0 },
  { x: 0, y: 3 }
];
/** 锐角 △：三边平方 18 / 10 / 16，均满足锐角条件 */
const ACUTE: readonly [Vec2, Vec2, Vec2] = [
  { x: 0, y: 0 },
  { x: 4, y: 0 },
  { x: 1, y: 3 }
];
/** 等边 △：边长 2 */
const EQUIL: readonly [Vec2, Vec2, Vec2] = [
  { x: 0, y: 0 },
  { x: 2, y: 0 },
  { x: 1, y: Math.sqrt(3) }
];

const centroid = (A: Vec2, B: Vec2, C: Vec2): Vec2 => ({
  x: (A.x + B.x + C.x) / 3,
  y: (A.y + B.y + C.y) / 3
});

/** 独立口径：把中线方向关于内角平分线反射（陪位中线的定义），与分点公式的结果对照 */
function reflectedMedianDir(A: Vec2, B: Vec2, C: Vec2): Vec2 {
  const m = unit({ x: (B.x + C.x) / 2 - A.x, y: (B.y + C.y) / 2 - A.y });
  const u = unit(sub(B, A));
  const v = unit(sub(C, A));
  const b = unit({ x: u.x + v.x, y: u.y + v.y });
  const k = 2 * dot(m, b);
  return unit({ x: k * b.x - m.x, y: k * b.y - m.y });
}

describe('三角形专业构造：直角三角形的已知值', () => {
  const [A, B, C] = RIGHT;

  it('外心落在斜边中点 (2, 1.5)', () => near(value(circumcenter(A, B, C)), { x: 2, y: 1.5 }));
  it('垂心落在直角顶点 A', () => near(value(orthocenter(A, B, C)), A));
  it('内心是 (1, 1)（内切圆半径 1）', () => near(value(incenter(A, B, C)), { x: 1, y: 1 }));

  it('陪位点 K 的重心坐标 (a²:b²:c²) = (25:9:16) → (0.72, 0.96)', () => {
    near(value(symmedianPoint(A, B, C)), { x: 36 / 50, y: 48 / 50 });
  });

  it('陪位中线方向 = 中线关于内角平分线的反射（两套独立口径互证）', () => {
    near(value(symmedianDir(A, B, C)), reflectedMedianDir(A, B, C));
  });
});

describe('三角形专业构造：锐角三角形的几何性质', () => {
  const [A, B, C] = ACUTE;

  it('外心到三顶点等距', () => {
    const O = value(circumcenter(A, B, C));
    const d2 = [A, B, C].map((p) => lenSq(sub(p, O)));
    expect(Math.abs(d2[0]! - d2[1]!)).toBeLessThan(1e-9);
    expect(Math.abs(d2[1]! - d2[2]!)).toBeLessThan(1e-9);
  });

  it('垂心满足 (H−A)⊥(C−B) 与 (H−B)⊥(C−A)', () => {
    const H = value(orthocenter(A, B, C));
    expect(Math.abs(dot(sub(H, A), sub(C, B)))).toBeLessThan(1e-9);
    expect(Math.abs(dot(sub(H, B), sub(C, A)))).toBeLessThan(1e-9);
  });

  it('内心到三条边所在直线的距离相等', () => {
    const I = value(incenter(A, B, C));
    const distance = (p: Vec2, q: Vec2, x: Vec2): number => {
      const e = sub(q, p);
      return Math.abs(e.x * (x.y - p.y) - e.y * (x.x - p.x)) / Math.sqrt(lenSq(e));
    };
    const ds = [distance(A, B, I), distance(B, C, I), distance(C, A, I)];
    expect(Math.abs(ds[0]! - ds[1]!)).toBeLessThan(1e-9);
    expect(Math.abs(ds[1]! - ds[2]!)).toBeLessThan(1e-9);
  });

  it('陪位中线方向 = 中线反射（锐角上同样成立）', () => {
    near(value(symmedianDir(A, B, C)), reflectedMedianDir(A, B, C));
  });
});

describe('三角形专业构造：等边三角形的心重合', () => {
  const [A, B, C] = EQUIL;
  const G = centroid(A, B, C);

  it('外心 / 垂心 / 内心 / 陪位点全部落在重心 (1, √3/3)', () => {
    near(value(circumcenter(A, B, C)), G);
    near(value(orthocenter(A, B, C)), G);
    near(value(incenter(A, B, C)), G);
    near(value(symmedianPoint(A, B, C)), G);
  });

  it('等边三角形上陪位中线与中线同向', () => {
    near(value(symmedianDir(A, B, C)), unit(sub({ x: (B.x + C.x) / 2, y: (B.y + C.y) / 2 }, A)));
  });
});

describe('等角共轭', () => {
  const [A, B, C] = ACUTE;
  const P: Vec2 = { x: 1.2, y: 1.0 };

  it('对合性：P** = P', () => {
    const once = value(isogonalConjugate(A, B, C, P));
    near(value(isogonalConjugate(A, B, C, once)), P, 1e-8);
  });

  it('重心 G 的等角共轭是陪位点 K（陪位中线交于 K 的同一条性质）', () => {
    near(value(isogonalConjugate(A, B, C, centroid(A, B, C))), value(symmedianPoint(A, B, C)), 1e-8);
  });

  it('锐角三角形的垂心 H 与外心 O 互为等角共轭', () => {
    const H = value(orthocenter(A, B, C));
    near(value(isogonalConjugate(A, B, C, H)), value(circumcenter(A, B, C)), 1e-8);
  });

  it('P 落在边上（重心坐标有 0）→ 等角共轭在无穷远，明确退化而不是产出 NaN', () => {
    expect(reason(isogonalConjugate(A, B, C, A))).toBe('numeric');
  });
});

describe('退化与数值自卫', () => {
  it('三点共线 → collinear', () => {
    const A = { x: 0, y: 0 }, B = { x: 1, y: 0 }, C = { x: 2, y: 0 };
    for (const f of [symmedianPoint, circumcenter, orthocenter, incenter, symmedianDir]) {
      expect(reason(f(A, B, C))).toBe('collinear');
    }
  });

  it('两点重合 → coincident', () => {
    const A = { x: 1, y: 1 }, B = { x: 1, y: 1 }, C = { x: 2, y: 3 };
    expect(reason(symmedianPoint(A, B, C))).toBe('coincident');
    expect(reason(circumcenter(A, B, C))).toBe('coincident');
  });

  it('三个点全重合 → coincident', () => {
    const A = { x: 1, y: 1 };
    expect(reason(incenter(A, A, A))).toBe('coincident');
  });

  it('大坐标下的细长三角不误判共线，且结果与整体平移一致', () => {
    const A = { x: 1e6, y: 1e6 }, B = { x: 1e6 + 4, y: 1e6 }, C = { x: 1e6, y: 1e6 + 3 };
    const [, b0, c0] = RIGHT;
    const K = value(symmedianPoint(A, B, C));
    const K0 = value(symmedianPoint(RIGHT[0], b0, c0));
    near(sub(K, A), sub(K0, RIGHT[0]), 1e-6);
  });
});
