/**
 * 高级几何原语的单测：直角三角形给出闭式已知值，再用几何性质（等幂、共线、交比、反演对合）
 * 交叉核对，避免「只是把公式抄进测试」。退化一律断言到具体的 DegenerateReason。
 */
import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../src/core/geometry/vec2';
import { cross, dist, dot, lenSq, sub } from '../../src/core/geometry/vec2';
import type { CircleGeom } from '../../src/core/geometry/geometry';
import {
  brocardFirst,
  brocardSecond,
  centroid,
  circumcircle,
  commonTangentLines,
  eulerLine,
  excenter,
  excircle,
  gergonnePoint,
  harmonicConjugate,
  incircle,
  inversePoint,
  nagelPoint,
  ninePointCircle,
  polarLine,
  radicalAxis,
  simsonLine,
  spiralCenter,
  tangentLinesFromPoint
} from '../../src/core/geometry/advanced';
import { circumcenter, isogonalConjugate, symmedianPoint } from '../../src/core/geometry/triangle';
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

/** 直角 △：A(0,0) 直角，|BC|=5、|CA|=3、|AB|=4，半周长 s=6 */
const T: readonly Vec2[] = [
  { x: 0, y: 0 },
  { x: 4, y: 0 },
  { x: 0, y: 3 }
];
const EQUIL: readonly Vec2[] = [
  { x: 0, y: 0 },
  { x: 2, y: 0 },
  { x: 1, y: Math.sqrt(3) }
];
const circ = (center: Vec2, r: number): CircleGeom => ({ kind: 'circle', center, r });

describe('三角形心族', () => {
  it('重心 G = (A+B+C)/3', () => near(value(centroid(T)), { x: 4 / 3, y: 1 }));

  it('A 对旁心 (6,6)：到三边所在直线的距离相等（都是 6）', () => {
    const I = value(excenter(T));
    near(I, { x: 6, y: 6 });
    const distance = (p: Vec2, q: Vec2, x: Vec2): number => {
      const e = sub(q, p);
      return Math.abs(e.x * (x.y - p.y) - e.y * (x.x - p.x)) / Math.sqrt(lenSq(e));
    };
    const [A, B, C] = T;
    const ds = [distance(A!, B!, I), distance(B!, C!, I), distance(C!, A!, I)];
    expect(Math.abs(ds[0]! - ds[1]!)).toBeLessThan(1e-9);
    expect(Math.abs(ds[1]! - ds[2]!)).toBeLessThan(1e-9);
  });

  it('Gergonne 点 (8/11, 9/11) 与 Nagel 点 (2,1)', () => {
    near(value(gergonnePoint(T)), { x: 8 / 11, y: 9 / 11 });
    near(value(nagelPoint(T)), { x: 2, y: 1 });
  });

  it('三点共线时各心明确退化', () => {
    const flat = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }];
    for (const f of [centroid, excenter, gergonnePoint, nagelPoint]) {
      expect(reason(f(flat))).toBe('collinear');
    }
  });
});

describe('圆与线族', () => {
  it('外接圆 (2,1.5) r=2.5；内切圆 (1,1) r=1；九点圆 (1,0.75) r=1.25', () => {
    const cc = value(circumcircle(T));
    near(cc.center, { x: 2, y: 1.5 });
    expect(cc.r).toBeCloseTo(2.5, 12);
    const ic = value(incircle(T));
    near(ic.center, { x: 1, y: 1 });
    expect(ic.r).toBeCloseTo(1, 12);
    const np = value(ninePointCircle(T));
    near(np.center, { x: 1, y: 0.75 });
    expect(np.r).toBeCloseTo(1.25, 12);
  });

  it('九点圆过三边中点', () => {
    const np = value(ninePointCircle(T));
    const [A, B, C] = T;
    for (const [p, q] of [[A!, B!], [B!, C!], [C!, A!]] as const) {
      const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      expect(Math.abs(dist(np.center, m) - np.r)).toBeLessThan(1e-9);
    }
  });

  it('欧拉线过 O、G、H 三点', () => {
    const l = value(eulerLine(T));
    const O = { x: 2, y: 1.5 };
    const G = { x: 4 / 3, y: 1 };
    const H = { x: 0, y: 0 };
    const e = sub(l.b, l.a);
    for (const p of [O, G, H]) expect(Math.abs(cross(e, sub(p, l.a)))).toBeLessThan(1e-9);
  });

  it('等边三角形 O=G=H，欧拉线不唯一 → collinear', () => {
    expect(reason(eulerLine(EQUIL))).toBe('collinear');
  });

  it('根轴：等半径两圆的根轴是连心线的垂直平分线 x=2', () => {
    const l = value(radicalAxis(circ({ x: 0, y: 0 }, 2), circ({ x: 4, y: 0 }, 2)));
    expect(l.a.x).toBeCloseTo(2, 12);
    expect(l.b.x).toBeCloseTo(2, 12);
    expect(Math.abs(l.b.y - l.a.y)).toBeGreaterThan(0);
  });

  it('根轴上的点两圆幂相等（不等半径情形）', () => {
    const c1 = circ({ x: 0, y: 0 }, 2);
    const c2 = circ({ x: 4, y: 0 }, 1);
    const l = value(radicalAxis(c1, c2));
    const power = (c: CircleGeom, x: Vec2): number => lenSq(sub(x, c.center)) - c.r * c.r;
    expect(Math.abs(power(c1, l.a) - power(c2, l.a))).toBeLessThan(1e-9);
    expect(Math.abs(power(c1, l.b) - power(c2, l.b))).toBeLessThan(1e-9);
  });

  it('同心圆没有根轴 → coincident', () => {
    expect(reason(radicalAxis(circ({ x: 1, y: 1 }, 2), circ({ x: 1, y: 1 }, 3)))).toBe('coincident');
  });

  it('极线：P=(4,0) 关于单位放大圆 (0,0,r=2) 的极线是 x=1', () => {
    const l = value(polarLine(circ({ x: 0, y: 0 }, 2), { x: 4, y: 0 }));
    expect(l.a.x).toBeCloseTo(1, 12);
    expect(l.b.x).toBeCloseTo(1, 12);
    // 极线方程 (P−O)·(X−O) = r²
    expect(dot(sub({ x: 4, y: 0 }, { x: 0, y: 0 }), sub(l.a, { x: 0, y: 0 }))).toBeCloseTo(4, 12);
  });

  it('极点在圆心 → out_of_domain', () => {
    expect(reason(polarLine(circ({ x: 0, y: 0 }, 2), { x: 0, y: 0 }))).toBe('out_of_domain');
  });
});

describe('圆的切线', () => {
  const P = { x: 5, y: 0 };
  const c = circ({ x: 0, y: 0 }, 2);
  const distance = (p: Vec2, q: Vec2, x: Vec2): number => {
    const e = sub(q, p);
    return Math.abs(e.x * (x.y - p.y) - e.y * (x.x - p.x)) / Math.sqrt(lenSq(e));
  };

  it('外点两条切线：都过 P，且圆心到切线距离都等于半径', () => {
    const lines = value(tangentLinesFromPoint(c, P));
    expect(lines).toHaveLength(2);
    for (const l of lines) {
      expect(distance(l.a, l.b, P)).toBeLessThan(1e-9);
      expect(Math.abs(distance(l.a, l.b, c.center) - c.r)).toBeLessThan(1e-9);
    }
    // 两条解不能重合
    expect(Math.abs(cross(sub(lines[0]!.b, lines[0]!.a), sub(lines[1]!.b, lines[1]!.a)))).toBeGreaterThan(1e-6);
  });

  it('点在圆上只有一条切线，且垂直于半径', () => {
    const lines = value(tangentLinesFromPoint(c, { x: 2, y: 0 }));
    expect(lines).toHaveLength(1);
    const l = lines[0]!;
    expect(Math.abs(l.a.x - 2)).toBeLessThan(1e-9);
    expect(Math.abs(l.b.x - 2)).toBeLessThan(1e-9);
  });

  it('点在圆内 → no_intersection；点在圆心 → out_of_domain', () => {
    expect(reason(tangentLinesFromPoint(c, { x: 1, y: 0 }))).toBe('no_intersection');
    expect(reason(tangentLinesFromPoint(c, { x: 0, y: 0 }))).toBe('out_of_domain');
  });
});

describe('两圆公切线', () => {
  const distance = (p: Vec2, q: Vec2, x: Vec2): number => {
    const e = sub(q, p);
    return Math.abs(e.x * (x.y - p.y) - e.y * (x.x - p.x)) / Math.sqrt(lenSq(e));
  };
  const c1 = circ({ x: 0, y: 0 }, 2);
  const c2 = circ({ x: 5, y: 0 }, 1);

  it('相离两圆 4 条：外公切线同侧、内公切线异侧', () => {
    const lines = value(commonTangentLines(c1, c2));
    expect(lines).toHaveLength(4);
    for (const l of lines) {
      expect(Math.abs(distance(l.a, l.b, c1.center) - c1.r)).toBeLessThan(1e-9);
      expect(Math.abs(distance(l.a, l.b, c2.center) - c2.r)).toBeLessThan(1e-9);
    }
    // branch 0/1 是外公切线（圆心在直线同侧），2/3 是内公切线（异侧）
    const side = (l: { a: Vec2; b: Vec2 }, p: Vec2): number => {
      const e = sub(l.b, l.a);
      return e.x * (p.y - l.a.y) - e.y * (p.x - l.a.x);
    };
    expect(side(lines[0]!, c1.center) * side(lines[0]!, c2.center)).toBeGreaterThan(0);
    expect(side(lines[2]!, c1.center) * side(lines[2]!, c2.center)).toBeLessThan(0);
  });

  it('相交两圆只有 2 条外公切线', () => {
    const lines = value(commonTangentLines(c1, circ({ x: 3, y: 0 }, 1.5)));
    expect(lines).toHaveLength(2);
  });

  it('内含两圆没有公切线 → no_intersection；同心等半径 → coincident', () => {
    expect(reason(commonTangentLines(c1, circ({ x: 0.5, y: 0 }, 0.5)))).toBe('no_intersection');
    expect(reason(commonTangentLines(c1, circ({ x: 0, y: 0 }, 2)))).toBe('coincident');
  });
});

describe('变换与射影族', () => {
  it('调和共轭：A(0,0) B(4,0) P(1,0) → Q(−2,0)，交比 (A,B;P,Q)=−1', () => {
    const Q = value(harmonicConjugate([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 1, y: 0 }]));
    near(Q, { x: -2, y: 0 });
    const AP = 1, PB = 3, AQ = -2, QB = 6;
    expect((AP / PB) / (AQ / QB)).toBeCloseTo(-1, 12);
  });

  it('调和共轭是对合：Q 的调和共轭回到 P', () => {
    const A = { x: 0, y: 0 }, B = { x: 4, y: 0 }, P = { x: 1, y: 0 };
    const Q = value(harmonicConjugate([A, B, P]));
    near(value(harmonicConjugate([A, B, Q])), P);
  });

  it('P 不在 AB 上 → invalid_input；P 是中点 → numeric（Q 在无穷远）', () => {
    expect(reason(harmonicConjugate([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 1, y: 1 }]))).toBe('invalid_input');
    expect(reason(harmonicConjugate([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 2, y: 0 }]))).toBe('numeric');
  });

  it('反演：O(0,0) r=2、P(4,0) → (1,0)，且反演是对合', () => {
    const O = { x: 0, y: 0 }, A = { x: 2, y: 0 }, P = { x: 4, y: 0 };
    const Q = value(inversePoint([O, A, P]));
    near(Q, { x: 1, y: 0 });
    near(value(inversePoint([O, A, Q])), P);
  });

  it('P 落在反演中心 → coincident', () => {
    expect(reason(inversePoint([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 0, y: 0 }]))).toBe('coincident');
  });

  it('螺旋相似中心：把 (0,0)-(2,0) 送到 (0,2)-(4,2) 的中心是 (0,−2)', () => {
    const S = value(spiralCenter([
      { x: 0, y: 0 }, { x: 2, y: 0 },
      { x: 0, y: 2 }, { x: 4, y: 2 }
    ]));
    near(S, { x: 0, y: -2 });
  });

  it('纯平移（AB 与 CD 平行且等长）没有有限中心 → collinear', () => {
    expect(reason(spiralCenter([
      { x: 0, y: 0 }, { x: 1, y: 0 },
      { x: 0, y: 1 }, { x: 1, y: 1 }
    ]))).toBe('collinear');
  });

  it('西姆松线：外接圆上一点的三垂足共线，且 P 不在圆上时拒绝', () => {
    const [A, B, C] = T;
    const P = { x: 4.5, y: 1.5 }; // O=(2,1.5) + (2.5,0)，在圆上
    const l = value(simsonLine([A!, B!, C!, P]));
    // 直线方向垂直于三垂足连线，取线上任一点与两垂足的叉积为 0
    expect(Math.abs(cross(sub(l.b, l.a), sub({ x: 4.5, y: 0 }, l.a)))).toBeLessThan(1e-9);
    expect(reason(simsonLine([A!, B!, C!, { x: 1, y: 1 }]))).toBe('out_of_domain');
  });
});

/** M8b：三个旁切圆 + 两个 Brocard 点。3-4-5 直角 △ 的闭式值全部可手算核对 */
describe('M8b：旁切圆与 Brocard 点', () => {
  const [A, B, C] = [T[0]!, T[1]!, T[2]!];
  /** 到 BC 所在直线 3x+4y−12=0 的有向距离（边长 5） */
  const distToBC = (p: Vec2): number => (3 * p.x + 4 * p.y - 12) / 5;

  it('A 对旁切圆：I_A=(6,6)、r=6，到三边所在直线距离都是 6', () => {
    const e = value(excircle([A, B, C]));
    near(e.center, { x: 6, y: 6 });
    expect(e.r).toBeCloseTo(6, 9);
    expect(Math.abs(e.center.y)).toBeCloseTo(e.r, 9); // AB: y=0
    expect(Math.abs(e.center.x)).toBeCloseTo(e.r, 9); // AC: x=0
    expect(Math.abs(distToBC(e.center))).toBeCloseTo(e.r, 9);
  });

  it('重排 parents 得 B 对 / C 对旁切圆：半径 2 与 3，圆心 (−2,2) 与 (3,−3)', () => {
    const b = value(excircle([B, C, A]));
    near(b.center, { x: -2, y: 2 });
    expect(b.r).toBeCloseTo(2, 9);
    expect(Math.abs(distToBC(b.center))).toBeCloseTo(b.r, 9);

    const c = value(excircle([C, A, B]));
    near(c.center, { x: 3, y: -3 });
    expect(c.r).toBeCloseTo(3, 9);
    expect(Math.abs(distToBC(c.center))).toBeCloseTo(c.r, 9);
  });

  it('旁切圆圆心与 excenter 逐位一致（同一个 (−a:b:c)，不猜第二套口径）', () => {
    near(value(excircle(T)).center, value(excenter(T)));
    near(value(excircle([B, C, A])).center, value(excenter([B, C, A])));
    near(value(excircle([C, A, B])).center, value(excenter([C, A, B])));
  });

  it('三个旁切圆半径与内切圆满足 1/r = 1/r_A + 1/r_B + 1/r_C（Descarte 型恒等式）', () => {
    const r = value(incircle(T)).r;
    const sum =
      1 / value(excircle(T)).r +
      1 / value(excircle([B, C, A])).r +
      1 / value(excircle([C, A, B])).r;
    expect(sum).toBeCloseTo(1 / r, 9);
  });

  it('共线三点：excircle 走 collinear，不产出 NaN 圆', () => {
    expect(reason(excircle([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }]))).toBe('collinear');
  });

  it('Ω₁ = (900/769, 432/769)、Ω₂ = (576/769, 1200/769)（重心坐标闭式值）', () => {
    near(value(brocardFirst(T)), { x: 900 / 769, y: 432 / 769 });
    near(value(brocardSecond(T)), { x: 576 / 769, y: 1200 / 769 });
  });

  it('Ω₁ 与 Ω₂ 互为等角共轭（两套独立公式交叉核对）', () => {
    const o1 = value(brocardFirst(T));
    const o2 = value(brocardSecond(T));
    near(value(isogonalConjugate(A, B, C, o1)), o2);
    near(value(isogonalConjugate(A, B, C, o2)), o1);
  });

  it('定义角相等：∠Ω₁AB = ∠Ω₁BC = ∠Ω₁CA，∠Ω₂BA = ∠Ω₂CB = ∠Ω₂AC', () => {
    const angle = (u: Vec2, v: Vec2, w: Vec2): number =>
      Math.atan2(Math.abs(cross(sub(u, v), sub(w, v))), dot(sub(u, v), sub(w, v)));
    const o1 = value(brocardFirst(T));
    const a1 = [angle(o1, A, B), angle(o1, B, C), angle(o1, C, A)];
    expect(Math.abs(a1[0]! - a1[1]!)).toBeLessThan(1e-9);
    expect(Math.abs(a1[1]! - a1[2]!)).toBeLessThan(1e-9);
    expect(a1[0]!).toBeCloseTo(Math.atan(12 / 25), 9); // cot ω = (a²+b²+c²)/4Δ = 50/24

    const o2 = value(brocardSecond(T));
    const a2 = [angle(o2, B, A), angle(o2, C, B), angle(o2, A, C)];
    expect(Math.abs(a2[0]! - a2[1]!)).toBeLessThan(1e-9);
    expect(Math.abs(a2[1]! - a2[2]!)).toBeLessThan(1e-9);
    expect(a2[0]!).toBeCloseTo(a1[0]!, 9); // 同一个 Brocard 角
  });

  it('Brocard 圆：∠OΩK = 90°（O 外心、K 陪位点），两点都落在以 OK 为直径的圆上', () => {
    const O = value(circumcenter(A, B, C));
    const K = value(symmedianPoint(A, B, C));
    for (const fn of [brocardFirst, brocardSecond]) {
      const p = value(fn(T));
      expect(Math.abs(dot(sub(p, O), sub(p, K)))).toBeLessThan(1e-9);
    }
  });

  it('等边三角形上 Ω₁ 与 Ω₂ 重合于中心（a=b=c → 权重全等）', () => {
    const o1 = value(brocardFirst(EQUIL));
    const o2 = value(brocardSecond(EQUIL));
    near(o1, o2);
    near(o1, value(centroid(EQUIL)));
  });

  it('共线三点：两个 Brocard 点都走 collinear', () => {
    const flat = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }];
    expect(reason(brocardFirst(flat))).toBe('collinear');
    expect(reason(brocardSecond(flat))).toBe('collinear');
  });
});
