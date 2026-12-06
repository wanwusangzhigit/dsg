import { describe, expect, it } from 'vitest';
import { Page } from '../../src/document/page';
import { ObjType } from '../../src/core/objects/types';
import { dist } from '../../src/core/geometry/vec2';
import { angleAtVertex } from '../../src/core/geometry/measure';
import { circumcenter } from '../../src/core/geometry/triangle';
import { generateProblem, parseConditions, type ProblemCondition } from '../../src/shell/problem';

function blank(): Page {
  return Page.blank({ size: { width: 1200, height: 900 }, scale: 80 });
}

function pointByName(page: Page, name: string): { id: number; x: number; y: number } {
  for (const item of page.items()) {
    if (!item.style.visible || item.label !== name || item.geometry === null || item.geometry.kind !== 'point') continue;
    return { id: item.id, x: item.geometry.p.x, y: item.geometry.p.y };
  }
  throw new Error(`找不到点 ${name}`);
}

function circleByName(page: Page, name: string): { center: { x: number; y: number }; r: number } {
  for (const item of page.items()) {
    if (!item.style.visible || item.label !== name || item.geometry === null || item.geometry.kind !== 'circle') continue;
    return { center: item.geometry.center, r: item.geometry.r };
  }
  throw new Error(`找不到圆 ${name}`);
}

function move(page: Page, name: string, dx: number, dy: number): void {
  const p = pointByName(page, name);
  const node = page.scene.node(p.id);
  if (node === undefined) throw new Error(`找不到 ${name} 的对象`);
  page.scene.replaceParams(p.id, { type: ObjType.FREE_POINT, value: { x: p.x + dx, y: p.y + dy } } as never);
}

describe('新建作图题目：条件解析', () => {
  it('拒绝不合法名字与重复端点', () => {
    const bad = parseConditions([{ kind: 'equalLength', slots: ['A1', 'CD'] }]);
    expect(bad.ok).toBe(false);
    const same = parseConditions([{ kind: 'midpoint', slots: ['C', 'A', 'A'] }]);
    expect(same.ok).toBe(false);
  });

  it('规范化大小写与空白', () => {
    const r = parseConditions([{ kind: 'equalLength', slots: [' a b ', 'cd'] }]);
    expect(r.ok).toBe(true);
    expect(r.conditions[0]?.slots).toEqual(['AB', 'CD']);
  });
});

describe('新建作图题目：自动作图', () => {
  it('两圆相切 + 线段等长，等长条件保持动态', () => {
    const page = blank();
    const conds: ProblemCondition[] = [
      { kind: 'circleTangent', slots: ['a', 'b'], tangent: 'external' },
      { kind: 'equalLength', slots: ['AB', 'CD'] }
    ];
    const out = generateProblem(page, conds);
    expect(out.ok).toBe(true);
    expect(out.dynamic).toBeGreaterThanOrEqual(1);

    const a = circleByName(page, 'a');
    const b = circleByName(page, 'b');
    expect(Math.abs(dist(a.center, b.center) - (a.r + b.r))).toBeLessThan(0.02);

    const A = pointByName(page, 'A');
    const B = pointByName(page, 'B');
    const C = pointByName(page, 'C');
    const D = pointByName(page, 'D');
    expect(Math.abs(dist(A, B) - dist(C, D))).toBeLessThan(0.02);

    // 拖动 A：等长是构造出来的，应该继续成立
    move(page, 'A', 0.8, 0.4);
    const A2 = pointByName(page, 'A');
    const B2 = pointByName(page, 'B');
    const C2 = pointByName(page, 'C');
    const D2 = pointByName(page, 'D');
    expect(Math.abs(dist(A2, B2) - dist(C2, D2))).toBeLessThan(0.02);
  });

  it('中点 + 点在圆上，保持构造关系', () => {
    const page = blank();
    const out = generateProblem(page, [
      { kind: 'midpoint', slots: ['C', 'A', 'B'] },
      { kind: 'pointOnCircle', slots: ['P', 'a'] }
    ]);
    expect(out.ok).toBe(true);
    expect(out.dynamic).toBe(2);

    const A = pointByName(page, 'A');
    const B = pointByName(page, 'B');
    const C = pointByName(page, 'C');
    expect(Math.abs(C.x - (A.x + B.x) / 2)).toBeLessThan(1e-6);
    expect(Math.abs(C.y - (A.y + B.y) / 2)).toBeLessThan(1e-6);

    const circle = circleByName(page, 'a');
    const P = pointByName(page, 'P');
    expect(Math.abs(dist(P, circle.center) - circle.r)).toBeLessThan(1e-6);

    move(page, 'B', -0.7, 0.6);
    const A2 = pointByName(page, 'A');
    const B2 = pointByName(page, 'B');
    const C2 = pointByName(page, 'C');
    expect(Math.abs(C2.x - (A2.x + B2.x) / 2)).toBeLessThan(1e-6);
    expect(Math.abs(C2.y - (A2.y + B2.y) / 2)).toBeLessThan(1e-6);
  });

  it('四点共圆 + 两角相等', () => {
    const page = blank();
    const out = generateProblem(page, [
      { kind: 'concyclic', slots: ['A', 'B', 'C', 'D'] },
      { kind: 'equalAngle', slots: ['ABC', 'DEF'] }
    ]);
    expect(out.ok).toBe(true);

    const A = pointByName(page, 'A');
    const B = pointByName(page, 'B');
    const C = pointByName(page, 'C');
    const D = pointByName(page, 'D');
    // 共圆：以 A、B、C 的外心为圆心，D 到它的距离应该与 A 相同（动态或数值方案都成立）
    const o = circumcenter(A, B, C);
    expect(o.ok).toBe(true);
    if (o.ok) expect(Math.abs(dist(A, o.value) - dist(D, o.value))).toBeLessThan(0.02);

    const angle1 = angleAtVertex(pointByName(page, 'A'), pointByName(page, 'B'), pointByName(page, 'C'));
    const angle2 = angleAtVertex(pointByName(page, 'D'), pointByName(page, 'E'), pointByName(page, 'F'));
    expect(angle1.ok && angle2.ok).toBe(true);
    if (angle1.ok && angle2.ok) expect(Math.abs(angle1.value - angle2.value)).toBeLessThan(0.02);
  });

  it('多条条件混合时，能同时满足动态与数值条件', () => {
    const page = blank();
    const out = generateProblem(page, [
      { kind: 'circleTangent', slots: ['a', 'b'], tangent: 'external' },
      { kind: 'equalLength', slots: ['AB', 'CD'] },
      { kind: 'parallel', slots: ['AB', 'EF'] },
      { kind: 'pointOnCircle', slots: ['G', 'a'] }
    ]);
    expect(out.ok).toBe(true);
    const A = pointByName(page, 'A');
    const B = pointByName(page, 'B');
    const C = pointByName(page, 'C');
    const D = pointByName(page, 'D');
    const E = pointByName(page, 'E');
    const F = pointByName(page, 'F');
    const G = pointByName(page, 'G');
    const ca = circleByName(page, 'a');
    const cb = circleByName(page, 'b');
    expect(Math.abs(dist(A, B) - dist(C, D))).toBeLessThan(0.02);
    const ab = { x: B.x - A.x, y: B.y - A.y };
    const ef = { x: F.x - E.x, y: F.y - E.y };
    expect(Math.abs(ab.x * ef.y - ab.y * ef.x) / (Math.hypot(ab.x, ab.y) * Math.hypot(ef.x, ef.y))).toBeLessThan(0.01);
    expect(Math.abs(dist(G, ca.center) - ca.r)).toBeLessThan(0.01);
    expect(Math.abs(dist(ca.center, cb.center) - (ca.r + cb.r))).toBeLessThan(0.02);
  });

  it('正三角形内一点：PA=3、PB=4、PC=5', () => {
    const page = blank();
    const out = generateProblem(page, [
      { kind: 'equilateral', slots: ['A', 'B', 'C'] },
      { kind: 'fixedLength', slots: ['PA', '3'] },
      { kind: 'fixedLength', slots: ['PB', '4'] },
      { kind: 'fixedLength', slots: ['PC', '5'] },
      { kind: 'pointInside', slots: ['P', 'A', 'B', 'C'] }
    ]);
    expect(out.ok, out.message).toBe(true);

    const A = pointByName(page, 'A');
    const B = pointByName(page, 'B');
    const C = pointByName(page, 'C');
    const P = pointByName(page, 'P');
    expect(Math.abs(dist(P, A) - 3)).toBeLessThan(0.02);
    expect(Math.abs(dist(P, B) - 4)).toBeLessThan(0.02);
    expect(Math.abs(dist(P, C) - 5)).toBeLessThan(0.02);
    expect(Math.abs(dist(A, B) - dist(B, C))).toBeLessThan(0.02);
    expect(Math.abs(dist(B, C) - dist(C, A))).toBeLessThan(0.02);

    // 正三角形 + 3/4/5 的经典结论：∠APB = 150°
    const angle = angleAtVertex(A, P, B);
    expect(angle.ok).toBe(true);
    if (angle.ok) expect(Math.abs((angle.value * 180) / Math.PI - 150)).toBeLessThan(0.5);

    // P 在三角形内部
    const cross = (u: { x: number; y: number }, v: { x: number; y: number }) => u.x * v.y - u.y * v.x;
    const sub = (u: { x: number; y: number }, v: { x: number; y: number }) => ({ x: u.x - v.x, y: u.y - v.y });
    const denom = cross(sub(B, A), sub(C, A));
    const la = cross(sub(B, P), sub(C, P)) / denom;
    const lb = cross(sub(C, P), sub(A, P)) / denom;
    const lc = cross(sub(A, P), sub(B, P)) / denom;
    expect(Math.min(la, lb, lc)).toBeGreaterThan(0);
  });

  it('圆与直线 / 线段 / 射线相切，切点落在对应范围内', () => {
    for (const lineKind of ['line', 'segment', 'ray'] as const) {
      const page = blank();
      const out = generateProblem(page, [{ kind: 'circleLineTangent', slots: ['a', 'AB'], lineKind }]);
      expect(out.ok, `${lineKind} 生成失败：${out.message}`).toBe(true);

      const circle = circleByName(page, 'a');
      const A = pointByName(page, 'A');
      const B = pointByName(page, 'B');
      const d = { x: B.x - A.x, y: B.y - A.y };
      const n = Math.hypot(d.x, d.y);
      const rel = { x: circle.center.x - A.x, y: circle.center.y - A.y };
      const distance = Math.abs(d.x * rel.y - d.y * rel.x) / n;
      const t = (rel.x * d.x + rel.y * d.y) / (n * n);

      expect(Math.abs(distance - circle.r)).toBeLessThan(0.02);
      if (lineKind === 'segment') {
        expect(t).toBeGreaterThanOrEqual(0);
        expect(t).toBeLessThanOrEqual(1);
      }
      if (lineKind === 'ray') expect(t).toBeGreaterThanOrEqual(0);

      const kinds = page
        .items()
        .filter((item) => item.style.visible && item.geometry !== null)
        .map((item) => item.geometry!.kind);
      expect(kinds).toContain(lineKind);
    }
  });

  it('每一种条件单独出现都能画出来', () => {
    const cases: ProblemCondition[] = [
      { kind: 'circleTangent', slots: ['a', 'b'], tangent: 'external' },
      { kind: 'circleTangent', slots: ['a', 'b'], tangent: 'internal' },
      { kind: 'circleLineTangent', slots: ['a', 'AB'], lineKind: 'line' },
      { kind: 'circleLineTangent', slots: ['a', 'AB'], lineKind: 'segment' },
      { kind: 'circleLineTangent', slots: ['a', 'AB'], lineKind: 'ray' },
      { kind: 'circleIntersect', slots: ['a', 'b'] },
      { kind: 'circleSeparate', slots: ['a', 'b'] },
      { kind: 'equalLength', slots: ['AB', 'CD'] },
      { kind: 'fixedLength', slots: ['AB', '3'] },
      { kind: 'parallel', slots: ['AB', 'CD'] },
      { kind: 'perpendicular', slots: ['AB', 'CD'] },
      { kind: 'midpoint', slots: ['C', 'A', 'B'] },
      { kind: 'collinear', slots: ['A', 'B', 'C'] },
      { kind: 'pointOnSegment', slots: ['P', 'A', 'B'] },
      { kind: 'pointOnLine', slots: ['P', 'A', 'B'] },
      { kind: 'pointOnCircle', slots: ['P', 'a'] },
      { kind: 'pointInside', slots: ['P', 'A', 'B', 'C'] },
      { kind: 'concyclic', slots: ['A', 'B', 'C', 'D'] },
      { kind: 'equilateral', slots: ['A', 'B', 'C'] },
      { kind: 'equalAngle', slots: ['ABC', 'DEF'] },
      { kind: 'fixedAngle', slots: ['ABC', '60'], degrees: 60 }
    ];
    for (const condition of cases) {
      const page = blank();
      const out = generateProblem(page, [condition]);
      expect(out.ok, `${condition.kind} 生成失败：${out.message}`).toBe(true);
      expect(page.items().length).toBeGreaterThan(0);
    }
  });

  it('矛盾条件会失败且不留下半成品', () => {
    const page = blank();
    const out = generateProblem(page, [
      { kind: 'circleTangent', slots: ['a', 'b'] },
      { kind: 'circleSeparate', slots: ['a', 'b'] }
    ]);
    expect(out.ok).toBe(false);
    expect(page.items()).toHaveLength(0);
  });
});
