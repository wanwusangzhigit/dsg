import { describe, it, expect } from 'vitest';
import { intersect } from '../../src/core/geometry/intersect';
import {
  arc,
  circle,
  expectErr,
  expectNear,
  expectOk,
  expectOnCurve,
  expectVec,
  point,
  line,
  P,
  ray,
  seg,
  whyOf
} from './helpers';

const SQ3_2 = Math.sqrt(3) / 2;

describe('直线类 × 直线类', () => {
  it('线段相交给出交点', () => {
    const hits = expectOk(intersect(seg(P(0, 0), P(2, 0)), seg(P(1, -1), P(1, 1))));
    expect(hits).toHaveLength(1);
    expectVec(hits[0]!.p, P(1, 0));
    expect(hits[0]!.tangent).toBe(false);
  });

  it('竖直直线不使用斜率，因此无奇点', () => {
    const hits = expectOk(intersect(line(P(1, 0), P(1, 5)), line(P(0, 2), P(3, 2))));
    expectVec(hits[0]!.p, P(1, 2));
  });

  it('两条竖直直线也能求交', () => {
    const hits = expectOk(intersect(line(P(2, -100), P(2, 100)), line(P(-50, 7), P(50, 7))));
    expectVec(hits[0]!.p, P(2, 7));
  });

  it('平行不重合 → no_intersection', () => {
    const e = expectErr(intersect(seg(P(0, 0), P(1, 0)), seg(P(0, 1), P(1, 1))), 'no_intersection');
    expect(whyOf(e)).toBe('parallel');
  });

  it('支撑线重合 → coincident（有无穷多交点，判退化）', () => {
    const e = expectErr(intersect(line(P(0, 0), P(1, 0)), line(P(2, 0), P(3, 0))), 'coincident');
    expect(whyOf(e)).toBe('overlapping_support_lines');
  });

  it('交点落在线段定义域外 → no_intersection', () => {
    const e = expectErr(intersect(seg(P(0, 0), P(1, 0)), seg(P(2, -1), P(2, 1))), 'no_intersection');
    expect(whyOf(e)).toBe('out_of_domain');
  });

  it('射线向后延长不算交点', () => {
    expectErr(intersect(ray(P(0, 0), P(-1, 0)), line(P(2, -1), P(2, 1))), 'no_intersection');
  });

  it('射线向前延长算交点', () => {
    const hits = expectOk(intersect(ray(P(0, 0), P(1, 0)), seg(P(2, -1), P(2, 1))));
    expectVec(hits[0]!.p, P(2, 0));
  });

  it('退化直线（两端点重合）→ coincident', () => {
    const e = expectErr(intersect(seg(P(1, 1), P(1, 1)), line(P(0, 0), P(1, 0))), 'coincident');
    expect(whyOf(e)).toBe('degenerate_endpoints');
  });

  it('近平行线在弱条件下仍有解（叉积判据是相对容差）', () => {
    // d1=(1e6,1)、d2=(1e6,1.001)：叉积仅 1000，而 |d1||d2| ~ 1e12（sinθ ≈ 1e-9），
    // 绝对容差会把它误判成平行
    const l1 = line(P(0, 0), P(1e6, 1));
    const l2 = line(P(0, 1), P(1e6, 2.001));
    const hits = expectOk(intersect(l1, l2));
    expectVec(hits[0]!.p, P(-1e9, -1000), 1e-3);
    expectOnCurve(l1, hits[0]!.p, 1e-3);
    expectOnCurve(l2, hits[0]!.p, 1e-3);
  });
});

describe('直线类 × 圆', () => {
  it('割线给出两个交点并按 (x,y) 规范化排序', () => {
    const hits = expectOk(intersect(circle(0, 0, 1), line(P(-2, 0), P(2, 0))));
    expect(hits).toHaveLength(2);
    expect(hits[0]!.p.x).toBeLessThan(hits[1]!.p.x);
    expectVec(hits[0]!.p, P(-1, 0));
    expectVec(hits[1]!.p, P(1, 0));
  });

  it('同 x 的两个交点按 y 排序，branch 索引在拖动中不会乱跳', () => {
    const hits = expectOk(intersect(circle(0, 0, 5), line(P(3, -10), P(3, 10))));
    expectVec(hits[0]!.p, P(3, -4));
    expectVec(hits[1]!.p, P(3, 4));
  });

  it('相切 → 单解且 tangent=true', () => {
    const hits = expectOk(intersect(circle(0, 0, 1), line(P(0, 1), P(2, 1))));
    expect(hits).toHaveLength(1);
    expect(hits[0]!.tangent).toBe(true);
    expectVec(hits[0]!.p, P(0, 1));
  });

  it('相离 → no_intersection', () => {
    expectErr(intersect(circle(0, 0, 1), line(P(0, 2), P(2, 2))), 'no_intersection');
  });

  it('线段够不到圆 → no_intersection', () => {
    expectErr(intersect(seg(P(0, 3), P(0, 4)), circle(0, 0, 1)), 'no_intersection');
  });

  it('射线起点在圆内 → 只保留正向解', () => {
    const hits = expectOk(intersect(ray(P(0, 0), P(1, 0)), circle(0, 0, 1)));
    expect(hits).toHaveLength(1);
    expectVec(hits[0]!.p, P(1, 0));
  });

  it('大坐标下的割线，交点残差极小', () => {
    const c = circle(1e8, 1e8, 1);
    const hits = expectOk(intersect(c, line(P(1e8 + 0.6, 1e8 - 10), P(1e8 + 0.6, 1e8 + 10))));
    expect(hits).toHaveLength(2);
    for (const h of hits) {
      expectNear(h.p.x, 1e8 + 0.6, 1e-6);
      expectNear(Math.abs(h.p.y - 1e8), 0.8, 1e-6);
      expectOnCurve(c, h.p, 1e-6);
    }
  });
});

describe('圆 × 圆', () => {
  it('标准相交', () => {
    const hits = expectOk(intersect(circle(0, 0, 1), circle(1, 0, 1)));
    expect(hits).toHaveLength(2);
    expectVec(hits[0]!.p, P(0.5, -SQ3_2));
    expectVec(hits[1]!.p, P(0.5, SQ3_2));
  });

  it('外切 → tangent', () => {
    const hits = expectOk(intersect(circle(0, 0, 1), circle(2, 0, 1)));
    expect(hits).toHaveLength(1);
    expect(hits[0]!.tangent).toBe(true);
    expectVec(hits[0]!.p, P(1, 0));
  });

  it('内切 → tangent', () => {
    const hits = expectOk(intersect(circle(0, 0, 3), circle(1, 0, 2)));
    expect(hits).toHaveLength(1);
    expect(hits[0]!.tangent).toBe(true);
    expectVec(hits[0]!.p, P(3, 0));
  });

  it('相离 → no_intersection', () => {
    const e = expectErr(intersect(circle(0, 0, 1), circle(3, 0, 1)), 'no_intersection');
    expect(whyOf(e)).toBe('separate_or_contained');
  });

  it('包含但不相交 → no_intersection', () => {
    expectErr(intersect(circle(0, 0, 5), circle(1, 0, 1)), 'no_intersection');
  });

  it('同心不等半径 → no_intersection', () => {
    const e = expectErr(intersect(circle(0, 0, 1), circle(0, 0, 2)), 'no_intersection');
    expect(whyOf(e)).toBe('concentric');
  });

  it('同心等半径 → coincident', () => {
    const e = expectErr(intersect(circle(2, 3, 1), circle(2, 3, 1)), 'coincident');
    expect(whyOf(e)).toBe('concentric_equal_radius');
  });

  it('零半径 → zero_radius', () => {
    expectErr(intersect(circle(0, 0, 0), circle(1, 0, 1)), 'zero_radius');
  });

  it('近相切 + 大坐标：h² 用 (r-a)(r+a) 计算，不发生相减抵消', () => {
    const R = 1e3;
    const cx = 1e7;
    const c1 = circle(cx, cx, R);
    // 用机器实际存下的圆心距推导期望值，避免把输入量化误差算到算法头上
    const c2x = cx + 2 * R - 1e-6;
    const d = c2x - cx;
    const c2 = circle(c2x, cx, R);
    const hits = expectOk(intersect(c1, c2));
    expect(hits).toHaveLength(2);
    const a = d / 2;
    const hAnalytic = Math.sqrt((R - a) * (R + a));
    expectNear(hits[0]!.p.x, cx + a, 1e-6);
    // 近相切本身是病态问题：R-a ≈ 5e-7 由两个 ~1e3 的数相减得到，条件数 ~1e9，
    // 因此这里能要求的最好精度是相对 1e-6 量级，残差校验（下）才是真正的不变量。
    expectNear(Math.abs(hits[0]!.p.y - cx), hAnalytic, 1e-6 * hAnalytic);
    for (const h of hits) {
      expectOnCurve(c1, h.p, 1e-6);
      expectOnCurve(c2, h.p, 1e-6);
    }
  });

  it('任意相交构型的残差校验（交点必须同时在两条曲线上）', () => {
    const cases: [number, number, number, number, number, number][] = [
      [0, 0, 5, 6, 0, 5],
      [-2, 3, 4, 5, -1, 2],
      [1000, -700, 333, 1000, -690, 120],
      [0.5, 0.5, 1, -0.5, -0.5, 1]
    ];
    for (const [x1, y1, r1, x2, y2, r2] of cases) {
      const c1 = circle(x1, y1, r1);
      const c2 = circle(x2, y2, r2);
      const hits = intersect(c1, c2);
      if (!hits.ok) continue;
      for (const h of hits.value) {
        expectOnCurve(c1, h.p, 1e-9 * Math.max(r1, r2));
        expectOnCurve(c2, h.p, 1e-9 * Math.max(r1, r2));
      }
    }
  });
});

describe('弧参与求交时按角度定义域过滤', () => {
  const quarter = arc(0, 0, 1, 0, Math.PI / 2);

  it('y 轴与整圆有两个交点，与第一象限弧只有一个', () => {
    const hits = expectOk(intersect(line(P(0, -5), P(0, 5)), quarter));
    expect(hits).toHaveLength(1);
    expectVec(hits[0]!.p, P(0, 1));
  });

  it('45° 直线穿过弧内', () => {
    const hits = expectOk(intersect(line(P(-5, -5), P(5, 5)), quarter));
    expect(hits).toHaveLength(1);
    expectVec(hits[0]!.p, P(Math.SQRT1_2, Math.SQRT1_2), 1e-12);
  });

  it('135° 方向的直线只碰到弧的补集 → no_intersection', () => {
    expectErr(intersect(line(P(-5, 5), P(5, -5)), quarter), 'no_intersection');
  });

  it('弧 × 弧：定义域决定解的个数', () => {
    const full = arc(1, 0, 1, (2 * Math.PI) / 3, (4 * Math.PI) / 3);
    expect(expectOk(intersect(quarter, full))).toHaveLength(1);
    const wide = arc(1, 0, 1, 0, Math.PI);
    expect(expectOk(intersect(quarter, wide)).length).toBeGreaterThanOrEqual(1);
    const narrow = arc(1, 0, 1, Math.PI / 6, Math.PI / 3);
    expectErr(intersect(quarter, narrow), 'no_intersection');
  });

  it('整圆意义的弧（首尾同角）退化为整圆处理', () => {
    const whole = arc(0, 0, 1, 0, 0);
    const hits = expectOk(intersect(whole, line(P(0, -5), P(0, 5))));
    expect(hits).toHaveLength(2);
  });

  it('零半径弧不参与求交（半径为 0 的圆在对象层就已被判退化）', () => {
    expectErr(intersect(arc(0, 0, 0, 0, Math.PI), line(P(-1, 0), P(1, 0))), 'no_intersection');
  });
});

describe('不支持的对象对', () => {
  it('点与圆求交 → unsupported（点不是曲线）', () => {
    const e = expectErr(intersect(point(P(0, 0)), circle(0, 0, 1)), 'unsupported');
    expect(e.detail?.['pair']).toBeDefined();
  });
});
