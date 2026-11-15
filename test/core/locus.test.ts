import { describe, it, expect } from 'vitest';
import { Scene } from '../../src/core/objects/scene';
import { ObjType } from '../../src/core/objects/types';
import { geometryEquals } from '../../src/core/geometry/geometry';
import type { Geometry, LocusGeom } from '../../src/core/geometry/geometry';
import type { Params } from '../../src/core/objects/params';
import type { Vec2 } from '../../src/core/geometry/vec2';
import { dist } from '../../src/core/geometry/vec2';
import type { Degenerate, DegenerateReason } from '../../src/core/result';
import { LOCUS_CIRCLE_POINTS, MAX_LOCUS_POINTS, MAX_LOCUS_SAMPLES } from '../../src/core/limits';
import { evaluate } from '../../src/core/objects/evaluate';
import { circleFamilyCurves, circlePolyline, type CircleSample } from '../../src/core/geometry/locus';
import { cloudScale, rdp, simplifyTo } from '../../src/core/geometry/downsample';
import { expectErr, expectNear, expectOk, expectVec, P, whyOf } from './helpers';

const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const noP = (type: ObjType): Params => ({ type, value: {} } as Params);
const onPath = (t: number): Params => ({ type: ObjType.POINT_ON_PATH, value: { t } });
const locus = (sampleCount: number, tMin: number | null = null, tMax: number | null = null): Params => ({
  type: ObjType.LOCUS,
  value: { sampleCount, tMin, tMax }
});
const transform = (kind: 'translate', dx: number, dy: number): Params => ({
  type: ObjType.TRANSFORM_IMAGE,
  value: { kind, dx, dy, value: 0, center: P(0, 0) }
});

const addPoint = (s: Scene, x: number, y: number): number => expectOk(s.add(free(x, y))).id;

/** 脱离场景单独求值时的父对象几何（只用来验证「没有图就拒答」这一条） */
const P_GEO: Geometry = { kind: 'point', p: P(1, 1) };
const C_GEO: Geometry = { kind: 'circle', center: P(0, 0), r: 1 };

const locusOf = (s: Scene, id: number): LocusGeom => {
  const g = s.geometryOf(id);
  if (g === null || g.kind !== 'locus') {
    throw new Error(`对象 ${id} 不是轨迹：${g === null ? 'null（从未有效）' : g.kind}`);
  }
  return g;
};

/**
 * Scene.add 对「求值失败」返回的是 ok({id, node})：对象建成了，只是没有几何（3.3）。
 * 所以退化断言读节点的 degenerate，而不是 expectErr(add(...))。
 */
const degOf = (s: Scene, id: number): Degenerate => {
  const node = s.node(id);
  const d = node?.degenerate ?? null;
  if (d === null) throw new Error(`对象 ${id} 期望失败，实际 state=${node?.state}`);
  return d;
};

function expectLocusFail(s: Scene, p: Params, driver: number, traced: number, reason: DegenerateReason): Degenerate {
  const id = expectOk(s.add(p, [driver, traced])).id;
  const e = degOf(s, id);
  expect(e.reason).toBe(reason);
  expect(s.node(id)?.geometry).toBeNull();
  return e;
}

/** 曲线里离 c 最远 / 最近的点的距离 */
function maxDistanceFrom(pts: readonly Vec2[], c: Vec2): number {
  let m = 0;
  for (const p of pts) m = Math.max(m, dist(p, c));
  return m;
}

function minDistanceFrom(pts: readonly Vec2[], c: Vec2): number {
  let m = Number.POSITIVE_INFINITY;
  for (const p of pts) m = Math.min(m, dist(p, c));
  return m;
}

describe('LOCUS 前提', () => {
  it('脱离场景单独求值 → sample_graph_required（轨迹必须按 id 重走来路）', () => {
    const r = evaluate(ObjType.LOCUS, [P_GEO, C_GEO], locus(8));
    const e = expectErr(r, 'invalid_input');
    expect(whyOf(e)).toBe('sample_graph_required');
  });

  it('驱动点不是路径上的点 → locus_driver_not_on_path', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const C = addPoint(s, 1, 0);
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const e = expectLocusFail(s, locus(8), C, ab, 'invalid_input');
    expect(whyOf(e)).toBe('locus_driver_not_on_path');
  });

  it('被追踪对象不依赖驱动点 → locus_traced_independent', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const C = expectOk(s.add(onPath(0.5), [ab])).id;
    const other = addPoint(s, 1, 2);
    const bc = expectOk(s.add(noP(ObjType.SEGMENT), [B, other])).id;
    const e = expectLocusFail(s, locus(8), C, bc, 'invalid_input');
    expect(whyOf(e)).toBe('locus_traced_independent');
  });

  it('被追踪的是线段 → unsupported（内核当前只出点轨迹与圆族边界）', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const C = expectOk(s.add(onPath(0.5), [ab])).id;
    const d = expectOk(s.add(noP(ObjType.MIDPOINT), [A, C])).id;
    const cd = expectOk(s.add(noP(ObjType.SEGMENT), [C, d])).id;
    const e = expectLocusFail(s, locus(8), C, cd, 'unsupported');
    expect(whyOf(e)).toBe('locus_traced_kind');
  });
});

describe('点的轨迹', () => {
  it('AB 上的 C，轨迹取 AC 中点 ⇒ 沿 AB 前半段的一条直线', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const C = expectOk(s.add(onPath(0.5), [ab])).id;
    const d = expectOk(s.add(noP(ObjType.MIDPOINT), [A, C])).id;
    const id = expectOk(s.add(locus(64), [C, d])).id;
    const l = locusOf(s, id);
    expect(l.curves.length).toBe(1);
    const curve = l.curves[0]!;
    // 64 段 ⇒ 65 点。没超点预算时不降采样：降采样是「超预算才压缩」的兜底（7.3），
    // 不是默认的整形步骤，否则轨迹的密度由容差决定而不是用户的 sampleCount
    expect(curve.length).toBe(65);
    expectVec(curve[0]!, P(0, 0));
    expectVec(curve[32]!, P(1, 0));
    expectVec(curve[64]!, P(2, 0));
  });

  it('顶满采样数时曲线压回点预算内，形状与闭合性不变', () => {
    const s = new Scene();
    const O = addPoint(s, 0, 0);
    const R = addPoint(s, 3, 0);
    const circle = expectOk(s.add(noP(ObjType.CIRCLE_CP), [O, R])).id;
    const C = expectOk(s.add(onPath(0.1), [circle])).id;
    const d = expectOk(s.add(noP(ObjType.MIDPOINT), [O, C])).id;
    const id = expectOk(s.add(locus(MAX_LOCUS_SAMPLES), [C, d])).id;
    const curve = locusOf(s, id).curves[0]!;
    // 2048 段 = 2049 点 > MAX_LOCUS_POINTS，必须压
    expect(curve.length).toBeLessThanOrEqual(MAX_LOCUS_POINTS);
    expect(curve.length).toBeGreaterThan(2);
    // 中点轨迹仍是半径 1.5 的圆，首尾重合
    expectVec(curve[0]!, curve[curve.length - 1]!, 1e-9);
    expectNear(maxDistanceFrom(curve, P(0, 0)), 1.5, 1e-6);
    expectNear(minDistanceFrom(curve, P(0, 0)), 1.5, 1e-6);
  });

  it('驱动点在圆上时轨迹是闭合曲线，首尾同点', () => {
    const s = new Scene();
    const O = addPoint(s, 0, 0);
    const R = addPoint(s, 3, 0);
    const circle = expectOk(s.add(noP(ObjType.CIRCLE_CP), [O, R])).id;
    const C = expectOk(s.add(onPath(0.1), [circle])).id;
    const d = expectOk(s.add(noP(ObjType.MIDPOINT), [O, C])).id;
    const id = expectOk(s.add(locus(120), [C, d])).id;
    const l = locusOf(s, id);
    expect(l.curves.length).toBe(1);
    const curve = l.curves[0]!;
    expectVec(curve[0]!, curve[curve.length - 1]!, 1e-9);
    // 中点轨迹是半径 1.5 的圆
    expectNear(maxDistanceFrom(curve, P(0, 0)), 1.5, 1e-6);
    expectNear(minDistanceFrom(curve, P(0, 0)), 1.5, 1e-3);
  });

  it('拖动改变宿主路径，轨迹随之更新且与从零重算逐位一致（验收 3 的内核口径）', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const C = expectOk(s.add(onPath(0.5), [ab])).id;
    const d = expectOk(s.add(noP(ObjType.MIDPOINT), [A, C])).id;
    const id = expectOk(s.add(locus(32), [C, d])).id;
    const before = locusOf(s, id).curves[0]!;
    expectVec(before[before.length - 1]!, P(2, 0));

    expectOk(s.movePoint(B, P(10, 2)));
    const after = locusOf(s, id);
    const curve = after.curves[0]!;
    expectVec(curve[0]!, P(0, 0));
    expectVec(curve[curve.length - 1]!, { x: 5, y: 1 }, 1e-9);
    s.recomputeFromScratch();
    expect(geometryEquals(s.geometryOf(id), after)).toBe(true);
  });
});

describe('验收 3：以 C 为圆心过 A 作圆，对 C 生成该圆的轨迹', () => {
  it('半径与圆心同速增长 ⇒ 族没有包络，并集边界就是最大的那个成员圆', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const C = expectOk(s.add(onPath(0.5), [ab])).id;
    const cir = expectOk(s.add(noP(ObjType.CIRCLE_CP), [C, A])).id;
    const id = expectOk(s.add(locus(64), [C, cir])).id;

    const l = locusOf(s, id);
    expect(l.curves.length).toBe(1);
    const curve = l.curves[0]!;
    // 并集 = 以 B 为圆心、|AB| 为半径的圆盘；边界即该圆
    expectNear(maxDistanceFrom(curve, P(4, 0)), 4, 1e-6);
    expectNear(minDistanceFrom(curve, P(4, 0)), 4, 1e-6);
    expect(curve.length).toBe(LOCUS_CIRCLE_POINTS + 1);
    expectVec(curve[0]!, curve[curve.length - 1]!, 1e-9);
  });

  it('拖动 A、B 后轨迹形状实时正确', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const C = expectOk(s.add(onPath(0.5), [ab])).id;
    const cir = expectOk(s.add(noP(ObjType.CIRCLE_CP), [C, A])).id;
    const id = expectOk(s.add(locus(48), [C, cir])).id;

    expectOk(s.movePoint(A, P(-1, 2)));
    expectOk(s.movePoint(B, P(5, 6)));
    // 最大成员圆＝最后一个采样：t=1 处 C 与 B 重合，半径 = |BA|
    const curve = locusOf(s, id).curves[0]!;
    const radius = Math.hypot(5 - -1, 6 - 2);
    expectNear(maxDistanceFrom(curve, P(5, 6)), radius, 1e-6);
    expectNear(minDistanceFrom(curve, P(5, 6)), radius, 1e-6);
  });

  it('等半径平移 ⇒ 包络存在，轨迹是两支偏移线加两端的成员圆（胶囊形）', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 6, 0);
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const C = expectOk(s.add(onPath(0.5), [ab])).id;
    // 半径取自随 C 平移的单位点，因此整族圆半径恒为 2
    const up = expectOk(s.add(transform('translate', 0, 2), [C])).id;
    const cir = expectOk(s.add(noP(ObjType.CIRCLE_CP), [C, up])).id;
    const id = expectOk(s.add(locus(64), [C, cir])).id;

    const l = locusOf(s, id);
    expect(l.curves.length).toBe(4);
    const caps = l.curves.filter((c) => c.length === LOCUS_CIRCLE_POINTS + 1);
    const branches = l.curves.filter((c) => c.length !== LOCUS_CIRCLE_POINTS + 1);
    expect(caps.length).toBe(2);
    expect(branches.length).toBe(2);
    // 包络两支 = 圆心路径两侧各偏移 r
    for (const [i, sign] of [
      [0, 1],
      [1, -1]
    ] as const) {
      for (const p of branches[i]!) expectNear(p.y, sign * 2, 1e-9);
    }
    // 两顶帽子 = 采样区间两端的成员圆
    for (const c of caps) {
      const off0 = Math.abs(maxDistanceFrom(c, P(0, 0)) - 2);
      const off1 = Math.abs(maxDistanceFrom(c, P(6, 0)) - 2);
      expect(Math.min(off0, off1)).toBeLessThan(1e-9);
    }
  });
});

describe('采样落空的处理', () => {
  /**
   * 圆心沿 AB 从 (0,0) 走到 (10,0)、半径恒为 1 的圆与 y 轴求交：
   * 只有圆心横坐标 ≤ 1 的采样能相交，因此开头一小段有效、其余落空。
   */
  function partialScene(t: number): { s: Scene; C: number; hit: number } {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 10, 0);
    const axis = expectOk(s.add(noP(ObjType.LINE), [addPoint(s, 0, -5), addPoint(s, 0, 5)])).id;
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const C = expectOk(s.add(onPath(t), [ab])).id;
    const off = expectOk(s.add(transform('translate', 1, 0), [C])).id;
    const cir = expectOk(s.add(noP(ObjType.CIRCLE_CP), [C, off])).id;
    const hit = expectOk(s.add({ type: ObjType.INTERSECTION, value: { branch: 0 } }, [cir, axis])).id;
    return { s, C, hit };
  }

  it('部分采样落空只丢那一个点，轨迹其余部分照常输出', () => {
    // 驱动点当前位置必须相交：否则被追踪者 invalid，轨迹整体走 stale 而不是丢采样点
    const { s, C, hit } = partialScene(0.05);
    const id = expectOk(s.add(locus(64), [C, hit])).id;
    const curve = locusOf(s, id).curves[0]!;
    // 64 段本应 65 点，只剩相交的那几个采样点
    expect(curve.length).toBeGreaterThan(1);
    expect(curve.length).toBeLessThan(10);
    // 交点的轨迹正是 y 轴上 |y| ≤ 1 的一段；分支固定取 0，所以不会在正负两侧来回跳
    const sign = Math.sign(curve[0]!.y);
    expect(sign).not.toBe(0);
    for (const p of curve) {
      expectNear(p.x, 0, 1e-9);
      expect(p.y * sign).toBeGreaterThan(0);
      expect(Math.abs(p.y)).toBeLessThanOrEqual(1 + 1e-9);
    }
  });

  it('全部采样落空 → 报第一个失败原因，对象 invalid 且没有几何', () => {
    const { s, C, hit } = partialScene(0.05);
    // 采样区间挪到必然相离的一段：圆心 (10t,0) 距 y 轴 ≥ 5 > 半径 1
    const e = expectLocusFail(s, locus(16, 0.5, 1), C, hit, 'no_intersection');
    expect(whyOf(e)).toBe('miss');
  });
});

describe('上限与参数校验', () => {
  const scene = (): { s: Scene; C: number; d: number } => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const C = expectOk(s.add(onPath(0.5), [ab])).id;
    const d = expectOk(s.add(noP(ObjType.MIDPOINT), [A, C])).id;
    return { s, C, d };
  };

  it('采样数超过 MAX_LOCUS_SAMPLES → limit_exceeded（不是悄悄夹住）', () => {
    const { s, C, d } = scene();
    const e = expectLocusFail(s, locus(MAX_LOCUS_SAMPLES + 1), C, d, 'limit_exceeded');
    expect(whyOf(e)).toBe('locus_sample_count');
  });

  it('采样数非正、非整数或非有限 → invalid_input', () => {
    for (const bad of [0, -3, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const { s, C, d } = scene();
      const e = expectLocusFail(s, locus(bad), C, d, 'invalid_input');
      expect(whyOf(e)).toBe('locus_sample_count');
    }
  });

  it('满额采样时每条曲线的点数仍不超过 MAX_LOCUS_POINTS', () => {
    const s = new Scene();
    const O = addPoint(s, 0, 0);
    const R = addPoint(s, 3, 0);
    const circle = expectOk(s.add(noP(ObjType.CIRCLE_CP), [O, R])).id;
    const C = expectOk(s.add(onPath(0.1), [circle])).id;
    const d = expectOk(s.add(noP(ObjType.MIDPOINT), [O, C])).id;
    const id = expectOk(s.add(locus(MAX_LOCUS_SAMPLES), [C, d])).id;
    for (const curve of locusOf(s, id).curves) {
      expect(curve.length).toBeLessThanOrEqual(MAX_LOCUS_POINTS);
    }
  });

  it('无界宿主（直线）不给区间 → locus_domain_unbounded；给了就按给定区间采样', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const line = expectOk(s.add(noP(ObjType.LINE), [A, B])).id;
    const C = expectOk(s.add(onPath(0.5), [line])).id;
    const d = expectOk(s.add(noP(ObjType.MIDPOINT), [A, C])).id;
    const e = expectLocusFail(s, locus(8), C, d, 'invalid_input');
    expect(whyOf(e)).toBe('locus_domain_unbounded');

    const id = expectOk(s.add(locus(8, 0, 2), [C, d])).id;
    const curve = locusOf(s, id).curves[0]!;
    // 直线上的 t=2 处是 (8,0)，所以中点轨迹从 A 走到 (4,0)
    expectVec(curve[0]!, P(0, 0));
    expectVec(curve[curve.length - 1]!, P(4, 0));
  });

  it('区间越界时夹回宿主定义域；夹完塌成一个点 → out_of_domain', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const C = expectOk(s.add(onPath(0.5), [ab])).id;
    const d = expectOk(s.add(noP(ObjType.MIDPOINT), [A, C])).id;
    // 反填区间等价于正填
    const id = expectOk(s.add(locus(8, 1, 0), [C, d])).id;
    expectVec(locusOf(s, id).curves[0]![0]!, P(0, 0));
    // 完全落在定义域外 ⇒ 夹成一个点，成不了线
    expectLocusFail(s, locus(8, 2, 3), C, d, 'out_of_domain');
  });

  it('轨迹的轨迹 → 按被追踪者的几何类型拒绝，不进采样循环（不发生 N² 递归）', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const C = expectOk(s.add(onPath(0.5), [ab])).id;
    const d = expectOk(s.add(noP(ObjType.MIDPOINT), [A, C])).id;
    const l1 = expectOk(s.add(locus(16), [C, d])).id;
    const e = expectLocusFail(s, locus(16), C, l1, 'unsupported');
    expect(whyOf(e)).toBe('locus_traced_kind');
  });
});

describe('轨迹的状态机（3.3）', () => {
  it('宿主圆退化时轨迹转 stale 并冻结上一次曲线，拖回后与从零重算逐位一致', () => {
    const s = new Scene();
    const O = addPoint(s, 0, 0);
    const R = addPoint(s, 3, 0);
    const circle = expectOk(s.add(noP(ObjType.CIRCLE_CP), [O, R])).id;
    const C = expectOk(s.add(onPath(0.25), [circle])).id;
    const d = expectOk(s.add(noP(ObjType.MIDPOINT), [O, C])).id;
    const id = expectOk(s.add(locus(48), [C, d])).id;
    const before = locusOf(s, id);

    expectOk(s.movePoint(R, P(0, 0)));
    expect(s.node(id)?.state).toBe('stale');
    expect(s.node(id)?.degenerate?.reason).toBe('upstream_invalid');
    // 冻结：画布上仍是上一帧的曲线，不会闪没
    expect(geometryEquals(s.geometryOf(id), before)).toBe(true);

    expectOk(s.movePoint(R, P(3, 0)));
    const restored = locusOf(s, id);
    expect(s.node(id)?.state).toBe('valid');
    s.recomputeFromScratch();
    expect(geometryEquals(s.geometryOf(id), restored)).toBe(true);
  });

  it('两次求值结果一致（轨迹是依赖图 + params 的纯函数）', () => {
    const build = (): LocusGeom => {
      const s = new Scene();
      const A = addPoint(s, 0, 0);
      const B = addPoint(s, 4, 2);
      const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
      const C = expectOk(s.add(onPath(0.5), [ab])).id;
      const d = expectOk(s.add(noP(ObjType.MIDPOINT), [B, C])).id;
      const id = expectOk(s.add(locus(24), [C, d])).id;
      return locusOf(s, id);
    };
    expect(geometryEquals(build(), build())).toBe(true);
  });
});

describe('降采样与圆族边界的纯函数', () => {
  const line7 = (): Vec2[] => [0, 1, 2, 3, 4, 5, 6].map((i) => P(i, 0));

  it('rdp：共线点整段塌成两端，拐点在容差外则保留', () => {
    expect(rdp(line7(), 0.1).length).toBe(2);
    // 同一条共线折线平移到原点之外：偏离量必须与平移无关
    const offset = [0, 1, 2, 3, 4, 5, 6].map((i) => P(i + 100, 50));
    expect(rdp(offset, 0.1).length).toBe(2);
    const bent = [P(0, 0), P(2, 1), P(4, 0)];
    const kept = rdp(bent, 0.1);
    expect(kept.length).toBe(3);
    expectVec(kept[1]!, P(2, 1));
    // 容差吃下拐高（1）就整段塌掉
    expect(rdp(bent, 2).length).toBe(2);
    // 两点及以下的折线原样返回
    expect(rdp([P(0, 0), P(1, 1)], 0.1)).toHaveLength(2);
    // 退化弦（首尾重合）不除零：中间点按到端点的距离量
    expect(rdp([P(0, 0), P(1, 0), P(0, 0)], 0.1).length).toBe(3);
  });

  it('simplifyTo：没超预算原样返回；超了先 RDP、再等间隔抽稀兜底', () => {
    const pts = line7();
    expect(simplifyTo(pts, 0.1, 8, 12)).toEqual(pts);
    expect(simplifyTo(pts, 0.1, 2, 12).length).toBe(2);
    // 容差为 0 时 RDP 合并不了任何点，但硬上限不能当摆设 ⇒ 抽稀，且保住首尾
    const thin = simplifyTo(pts, 0, 4, 12);
    expect(thin.length).toBe(4);
    expectVec(thin[0]!, pts[0]!);
    expectVec(thin[3]!, pts[6]!);
  });

  it('cloudScale：空集与单点为 0，两点为半距', () => {
    expect(cloudScale([])).toBe(0);
    expect(cloudScale([P(1, 1)])).toBe(0);
    expectNear(cloudScale([P(0, 0), P(2, 0)]), 1);
  });

  it('circlePolyline：segments+1 点、首尾重合、都在圆上', () => {
    const c = circlePolyline(P(1, -2), 3, 12);
    expect(c.length).toBe(13);
    expectVec(c[0]!, c[12]!, 1e-12);
    for (const p of c) expectNear(dist(p, P(1, -2)), 3, 1e-12);
    // 段数下限夹住：0 段画不出「圆」
    expect(circlePolyline(P(0, 0), 1, 0).length).toBe(4);
  });

  const fam = (...rs: [number, number, number][]): CircleSample[] =>
    rs.map(([x, y, r]) => ({ center: P(x, y), r }));

  it('circleFamilyCurves：空族、单成员、无包络的膨胀族都只出一条边界', () => {
    expect(circleFamilyCurves([], 24)).toEqual([]);
    const one = circleFamilyCurves(fam([1, 1, 2]), 24);
    expect(one.length).toBe(1);
    expectNear(maxDistanceFrom(one[0]!, P(1, 1)), 2, 1e-12);

    // |r′| ≥ |c′| ⇒ 无包络，边界 = 最大成员（验收 3 那一类）
    const grow = circleFamilyCurves(fam([0, 0, 1], [1, 0, 2], [2, 0, 3]), 24);
    expect(grow.length).toBe(1);
    expectNear(maxDistanceFrom(grow[0]!, P(2, 0)), 3, 1e-9);
    expectNear(minDistanceFrom(grow[0]!, P(2, 0)), 3, 1e-9);

    // 零半径成员（点圆）剔除后不参与差分
    const degenerate = circleFamilyCurves(fam([0, 0, 0], [1, 0, 2], [2, 0, 3]), 24);
    expect(degenerate.length).toBe(1);
    expectNear(maxDistanceFrom(degenerate[0]!, P(2, 0)), 3, 1e-9);
  });

  it('circleFamilyCurves：等半径平移 ⇒ 上下两支包络 + 两端成员圆', () => {
    const cs = circleFamilyCurves(fam([0, 0, 1], [1, 0, 1], [2, 0, 1], [3, 0, 1]), 24);
    expect(cs.length).toBe(4);
    const branches = cs.filter((c) => c.length === 4);
    expect(branches.length).toBe(2);
    for (const b of branches) {
      const sign = Math.sign(b[0]!.y);
      for (const p of b) expectNear(p.y, sign, 1e-12);
    }
    for (const cap of cs.filter((c) => c.length === 25)) {
      const near0 = Math.abs(maxDistanceFrom(cap, P(0, 0)) - 1);
      const near3 = Math.abs(maxDistanceFrom(cap, P(3, 0)) - 1);
      expect(Math.min(near0, near3)).toBeLessThan(1e-9);
    }
  });
});
