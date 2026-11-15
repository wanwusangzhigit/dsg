import { expect } from 'vitest';
import type { ArcGeom, Geometry } from '../../src/core/geometry/geometry';
import type { Vec2 } from '../../src/core/geometry/vec2';
import { dist } from '../../src/core/geometry/vec2';
import { clampParam, domainOf, paramOf, pointAt } from '../../src/core/geometry/path';
import type { Degenerate, DegenerateReason, Result } from '../../src/core/result';

/**
 * 数值接近断言。失败时给出「期望/实际/容差」与调用方标签——
 * 循环里的 expectNear 不带标签就无法定位是哪个用例炸了（M2 的矩阵性质测试按 10 个构造式循环）。
 */
export function expectNear(a: number, b: number, tol = 1e-9, label?: string): void {
  const d = Math.abs(a - b);
  if (!(d <= tol)) {
    throw new Error(`${label ? label + '：' : ''}期望 ${a} ≈ ${b}（容差 ${tol}，实际差 ${d}）`);
  }
}

export function expectVec(p: Vec2, q: Vec2, tol = 1e-9): void {
  expectNear(p.x, q.x, tol);
  expectNear(p.y, q.y, tol);
}

export function expectOk<T>(r: Result<T>): T {
  if (!r.ok) {
    throw new Error(`期望 ok，实际退化：${r.error.reason} ${JSON.stringify(r.error.detail ?? {})}`);
  }
  return r.value;
}

export function expectErr<T>(r: Result<T>, reason: DegenerateReason): Degenerate {
  if (r.ok) throw new Error(`期望退化 ${reason}，实际 ok：${JSON.stringify(r.value)}`);
  expect(r.error.reason).toBe(reason);
  return r.error;
}

export function whyOf(e: Degenerate): unknown {
  return e.detail?.['why'];
}

/** 点到曲线的距离（用于「交点确实落在两条曲线上」的残差校验） */
export function residual(g: Geometry, p: Vec2): number {
  if (g.kind === 'point') return dist(g.p, p);
  if (domainOf(g) === null) return Number.NaN;
  const t = paramOf(g, p);
  if (!t.ok) return Number.NaN;
  return dist(pointAt(g, clampParam(g, t.value)), p);
}

export function expectOnCurve(g: Geometry, p: Vec2, tol = 1e-9): void {
  expect(residual(g, p)).toBeLessThanOrEqual(tol);
}

export const P = (x: number, y: number): Vec2 => ({ x, y });

export const seg = (a: Vec2, b: Vec2): Geometry => ({ kind: 'segment', a, b });
export const ray = (a: Vec2, b: Vec2): Geometry => ({ kind: 'ray', a, b });
export const line = (a: Vec2, b: Vec2): Geometry => ({ kind: 'line', a, b });
export const circle = (cx: number, cy: number, r: number): Geometry => ({ kind: 'circle', center: P(cx, cy), r });
export const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ArcGeom => ({
  kind: 'arc',
  center: P(cx, cy),
  r,
  a0,
  a1
});
export const point = (p: Vec2): Geometry => ({ kind: 'point', p });
export const vector = (a: Vec2, b: Vec2): Geometry => ({ kind: 'vector', a, b });
export const poly = (...pts: Vec2[]): Geometry => ({ kind: 'polygon', pts, closed: true });
export const txt = (anchor: Vec2, text: string): Geometry => ({ kind: 'text', anchor, text });

/** 单值度量（锚点固定 (0,0)：测试只关心数值与退化判定，位置由专门的用例覆盖） */
export const measure = (value: number, text = ''): Geometry => ({
  kind: 'measure',
  values: [value],
  text,
  anchor: P(0, 0)
});

/** 双值度量，对应 MEASURE_COORD 的 (x, y) */
export const measurePair = (x: number, y: number, text = ''): Geometry => ({
  kind: 'measure',
  values: [x, y],
  text,
  anchor: P(0, 0)
});
