import { describe, it, expect } from 'vitest';
import { clampParam, domainOf, inDomain, paramOf, pathScale, pointAt } from '../../src/core/geometry/path';
import { arc, circle, expectErr, expectNear, expectOk, expectVec, line, measure, P, point, ray, seg } from './helpers';
import type { Geometry } from '../../src/core/geometry/geometry';
import type { Vec2 } from '../../src/core/geometry/vec2';

const T = (g: Geometry, t: number): number => expectOk(paramOf(g, pointAt(g, t)));

describe('pointAt / paramOf 往返', () => {
  it('线段 t ∈ [0,1] 给出端点与中点', () => {
    const s = seg(P(1, 2), P(5, 6));
    expectVec(pointAt(s, 0), P(1, 2));
    expectVec(pointAt(s, 1), P(5, 6));
    expectVec(pointAt(s, 0.5), P(3, 4));
    expectNear(T(s, 0.5), 0.5);
  });

  it('往返覆盖定义域内外的参数', () => {
    const paths = [seg(P(-3, 4), P(7, -2)), line(P(0, 0), P(2, 1)), ray(P(1, 1), P(1, 9))];
    for (const g of paths) {
      const d = domainOf(g)!;
      for (const t of [-2.5, -0.3, 0, 0.125, 0.75, 1, 3.5]) {
        const back = T(g, t);
        if (t >= d.min && t <= d.max) expectNear(back, t, 1e-9);
      }
    }
  });

  it('圆：t 映射到 0..2π 且环绕', () => {
    const c = circle(2, 3, 5);
    expectVec(pointAt(c, 0), P(7, 3));
    expectVec(pointAt(c, 0.25), P(2, 8), 1e-9);
    expectVec(pointAt(c, 0.5), P(-3, 3), 1e-9);
    expectNear(T(c, 0.25), 0.25);
    expectNear(clampParam(c, 1.3), 0.3);
    expectNear(clampParam(c, -0.2), 0.8);
  });

  it('直线与射线的参数是无界的（放宽记录在 ARCHITECTURE.md）', () => {
    expect(domainOf(line(P(0, 0), P(1, 0)))!.min).toBe(Number.NEGATIVE_INFINITY);
    const r = ray(P(0, 0), P(1, 0));
    expect(domainOf(r)!.min).toBe(0);
    expect(domainOf(r)!.max).toBe(Number.POSITIVE_INFINITY);
    expectNear(clampParam(r, -7), 0);
    // 射线反方向的点夹回端点
    expectNear(T(r, -3), 0);
  });

  it('弧：t=0 为起点、t=1 为终点、t=0.5 为扫角中点', () => {
    const a = arc(0, 0, 1, Math.PI / 4, Math.PI / 4 + Math.PI / 2);
    expectVec(pointAt(a, 0), P(Math.SQRT1_2, Math.SQRT1_2), 1e-12);
    expectVec(pointAt(a, 1), P(-Math.SQRT1_2, Math.SQRT1_2), 1e-12);
    expectNear(T(a, 0.5), 0.5, 1e-12);
  });

  it('整圆弧（首尾同角）按圆承载路径点', () => {
    const a = arc(0, 0, 1, 0, 0);
    expect(domainOf(a)!.wrap, '整圆弧的参数域应环绕').toBe(true);
    expectVec(pointAt(a, 0.25), P(0, 1), 1e-12);
    expectVec(pointAt(a, 0.75), P(0, -1), 1e-12);
    expectNear(T(a, 0.4), 0.4, 1e-12);
    expectNear(expectOk(paramOf(a, P(0, -1))), 0.75, 1e-12);
    expectNear(clampParam(a, 1.3), 0.3);
  });

  it('投影落在弧的补角区时夹到较近的端点', () => {
    const a = arc(0, 0, 1, 0, Math.PI / 2);
    const unitP = (deg: number): Vec2 => ({ x: Math.cos(deg), y: Math.sin(deg) });
    // 100°：越过终点 90° 共 10°，应停在 t=1
    expectNear(expectOk(paramOf(a, unitP((100 * Math.PI) / 180))), 1, 1e-12);
    // 350°：距起点 10°，应停在 t=0
    expectNear(expectOk(paramOf(a, unitP((350 * Math.PI) / 180))), 0, 1e-12);
  });

  it('退化线段无法承载路径点', () => {
    expectErr(paramOf(seg(P(1, 1), P(1, 1)), P(2, 2)), 'coincident');
  });

  it('非路径几何 → unsupported / domainOf null', () => {
    expectErr(paramOf(point(P(0, 0)), P(1, 1)), 'unsupported');
    expect(domainOf(point(P(0, 0)))).toBeNull();
    expect(domainOf(measure(1))).toBeNull();
  });

  it('inDomain 使用传入容差', () => {
    expect(inDomain(seg(P(0, 0), P(1, 0)), 0.5, 0)).toBe(true);
    expect(inDomain(seg(P(0, 0), P(1, 0)), 1.5, 0)).toBe(false);
    expect(inDomain(seg(P(0, 0), P(1, 0)), 1.5, 1)).toBe(true);
    expect(inDomain(circle(0, 0, 1), 99, 0)).toBe(true);
    expect(inDomain(point(P(0, 0)), 0, 0)).toBe(false);
  });

  it('pathScale 给出特征尺度供命中容差换算', () => {
    expect(pathScale(seg(P(0, 0), P(3, 4)))).toBe(5);
    expect(pathScale(circle(1, 2, 3))).toBe(3);
  });
});

describe('多边形边界参数化（2.1「附着在多边形边界上」）', () => {
  const square: Geometry = { kind: 'polygon', pts: [P(0, 0), P(2, 0), P(2, 2), P(0, 2)], closed: true };

  it('t ∈ [0, n] 沿边推进，末边回到首顶点', () => {
    expectVec(pointAt(square, 0), P(0, 0));
    expectVec(pointAt(square, 0.5), P(1, 0));
    expectVec(pointAt(square, 1), P(2, 0));
    expectVec(pointAt(square, 2.5), P(1, 2));
    expectVec(pointAt(square, 3), P(0, 2));
    expectVec(pointAt(square, 4), P(0, 0));
    expect(domainOf(square)).toEqual({ min: 0, max: 4, wrap: true });
  });

  it('闭合处环绕：越过 t=0 从末边出去，而不是卡在首顶点', () => {
    expectNear(clampParam(square, 4.5), 0.5);
    expectNear(clampParam(square, -0.5), 3.5);
    expectNear(clampParam(square, 9), 1);
  });

  it('往返：定义域内的参数投影回自身', () => {
    for (const t of [0.2, 0.9, 1.4, 2.5, 3.7]) {
      expectNear(expectOk(paramOf(square, pointAt(square, t))), t, 1e-12);
    }
  });

  it('投影取最近的边（内部点不会被映到远处的边）', () => {
    expectNear(expectOk(paramOf(square, P(2, 1))), 1.5, 1e-12);
    expectNear(expectOk(paramOf(square, P(1, 2))), 2.5, 1e-12);
    expectNear(expectOk(paramOf(square, P(0, 1))), 3.5, 1e-12);
    // 顶点处按「最近的边」取较早的那条即可，两者几何位置相同
    expectVec(pointAt(square, expectOk(paramOf(square, P(2, 2)))), P(2, 2), 1e-12);
  });

  it('相邻顶点重合的零长度边不产生 NaN', () => {
    const dup: Geometry = { kind: 'polygon', pts: [P(0, 0), P(4, 0), P(4, 0), P(0, 3)], closed: true };
    const t = expectOk(paramOf(dup, P(4, -1)));
    expectVec(pointAt(dup, clampParam(dup, t)), P(4, 0), 1e-12);
    expect(Number.isFinite(pointAt(dup, 2).x)).toBe(true);
  });
});
