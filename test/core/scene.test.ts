import { describe, it, expect } from 'vitest';
import { Scene } from '../../src/core/objects/scene';
import { ObjType } from '../../src/core/objects/types';
import { geometryEquals } from '../../src/core/geometry/geometry';
import type { Geometry } from '../../src/core/geometry/geometry';
import type { Vec2 } from '../../src/core/geometry/vec2';
import { expectErr, expectNear, expectOk, expectVec, P, whyOf } from './helpers';
import type { Params, TransformKind, TransformParams } from '../../src/core/objects/params';
import { compile } from '../../src/core/expression/compile';
import { parse } from '../../src/core/expression/parse';
import type { ExprToken } from '../../src/core/expression/rpn';

const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const noP = (type: ObjType): Params => ({ type, value: {} } as Params);
const onPath = (t: number): Params => ({ type: ObjType.POINT_ON_PATH, value: { t } });
const branch = (b: number): Params => ({ type: ObjType.INTERSECTION, value: { branch: b } });

/** 中缀源文本 → 8.7 的 RPN token 序列（CALCULATION 的 payload 存的就是这个） */
const rpn = (src: string): readonly ExprToken[] => expectOk(compile(expectOk(parse(src))));

const addPoint = (s: Scene, x: number, y: number): number => expectOk(s.add(free(x, y))).id;
const geomOf = (s: Scene, id: number): Geometry => {
  const g = s.geometryOf(id);
  if (g === null) throw new Error(`对象 ${id} 没有几何`);
  return g;
};
const ptOf = (s: Scene, id: number): Vec2 => {
  const g = geomOf(s, id);
  if (g.kind !== 'point') throw new Error(`对象 ${id} 不是点：${g.kind}`);
  return g.p;
};

describe('验收 1：基础联动', () => {
  it('拖动顶点后中点仍精确等于两端点中点', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const C = addPoint(s, 1, 3);
    const D = expectOk(s.add(noP(ObjType.MIDPOINT), [A, B])).id;
    const E = expectOk(s.add(noP(ObjType.MIDPOINT), [B, C])).id;
    const F = expectOk(s.add(noP(ObjType.MIDPOINT), [C, A])).id;
    const DE = expectOk(s.add(noP(ObjType.SEGMENT), [D, E])).id;
    const EF = expectOk(s.add(noP(ObjType.SEGMENT), [E, F])).id;
    const FD = expectOk(s.add(noP(ObjType.SEGMENT), [F, D])).id;

    for (const [wx, wy] of [[2, -2], [-5, 7], [0.001, 0.002], [1e6, -3e6]] as const) {
      expectOk(s.movePoint(A, P(wx, wy)));
      expectVec(ptOf(s, D), P((wx + 4) / 2, wy / 2), 1e-9 * Math.max(1, Math.abs(wx), Math.abs(wy)));
      expectVec(ptOf(s, E), P((4 + 1) / 2, (0 + 3) / 2));
      expectVec(ptOf(s, F), P((1 + wx) / 2, (3 + wy) / 2), 1e-9 * Math.max(1, Math.abs(wx), Math.abs(wy)));
      const seg = geomOf(s, DE);
      const seg2 = geomOf(s, EF);
      const seg3 = geomOf(s, FD);
      if (seg.kind !== 'segment' || seg2.kind !== 'segment' || seg3.kind !== 'segment') throw new Error('应为线段');
      expectVec(seg.b, ptOf(s, E));
      expectVec(seg2.a, ptOf(s, E));
      expectVec(seg3.b, ptOf(s, D));
    }
  });

  it('脏集合就是被拖动对象的子树（未受影响的对象不被重算）', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const C = addPoint(s, 1, 3);
    const mAB = expectOk(s.add(noP(ObjType.MIDPOINT), [A, B])).id;
    const mBC = expectOk(s.add(noP(ObjType.MIDPOINT), [B, C])).id;
    expect(s.descendantsOf(A)).toEqual([mAB]);
    expect(s.descendantsOf(B)).toEqual([mAB, mBC].sort((x, y) => x - y));
    expect(s.descendantsOf(C)).toEqual([mBC]);
  });
});

describe('验收 2：退化与恢复', () => {
  /**
   * 两个圆都由「圆心 + 半径手柄」定义，所以制造分离要拖半径手柄；
   * 拖圆心会同时改变半径（r = 圆心到圆上点距离），退化条件不好控制。
   */
  function twoCircleScene(): { s: Scene; Ra: number; i0: number; i1: number } {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const Ra = addPoint(s, 2, 0);
    const B = addPoint(s, 1.5, 0);
    const Rb = addPoint(s, 1.5, 2);
    const c1 = expectOk(s.add(noP(ObjType.CIRCLE_CP), [A, Ra])).id;
    const c2 = expectOk(s.add(noP(ObjType.CIRCLE_CP), [B, Rb])).id;
    const i0 = expectOk(s.add(branch(0), [c1, c2])).id;
    const i1 = expectOk(s.add(branch(1), [c1, c2])).id;
    return { s, Ra, i0, i1 };
  }

  it('两圆内含时交点标记 invalid 但保留上一次几何，不崩溃', () => {
    const { s, Ra, i0, i1 } = twoCircleScene();
    const before0 = ptOf(s, i0);
    const before1 = ptOf(s, i1);
    expectOk(s.movePoint(Ra, P(0.1, 0))); // r1=0.1 < d=1.5 且 |r1-r2|=1.9 > d → 内含
    expect(s.node(i0)?.state).toBe('invalid');
    expect(s.node(i1)?.state).toBe('invalid');
    expect(s.node(i0)?.degenerate?.reason).toBe('no_intersection');
    // 冻结：渲染仍用上一次有效位置
    expectVec(ptOf(s, i0), before0);
    expectVec(ptOf(s, i1), before1);
    // 3.3：无效对象不能作为后续构造的输入
    expect(s.isUsableInput(i0)).toBe(false);
    expect(s.invalidIds()).toEqual([i0, i1]);
  });

  it('重新相交后，增量重算结果与从零重算逐字段相等', () => {
    const { s, Ra, i0, i1 } = twoCircleScene();
    expectOk(s.movePoint(Ra, P(0.1, 0)));
    expectOk(s.movePoint(Ra, P(2, 0)));
    expect(s.node(i0)?.state).toBe('valid');
    const incremental = s.snapshot();
    s.recomputeFromScratch();
    const fresh = s.snapshot();
    for (const [id, g] of incremental) {
      expect(geometryEquals(g, fresh.get(id) ?? null)).toBe(true);
    }
    // 解析解：r1=r2=2、d=1.5 → a = d/2 = 0.75，h = sqrt((2-0.75)(2+0.75))
    const h = Math.sqrt(1.25 * 2.75);
    expectNear(ptOf(s, i0).x, 0.75, 1e-12);
    expectNear(ptOf(s, i0).y, -h, 1e-12);
    expectNear(ptOf(s, i1).y, h, 1e-12);
  });

  it('下游对象在父对象退化时进入 stale 并冻结', () => {
    const { s, Ra, i0 } = twoCircleScene();
    const C = addPoint(s, 0, 5);
    const seg = expectOk(s.add(noP(ObjType.SEGMENT), [i0, C])).id;
    const mid = expectOk(s.add(noP(ObjType.MIDPOINT), [seg])).id;
    const segBefore = geomOf(s, seg);
    const midBefore = ptOf(s, mid);
    expectOk(s.movePoint(Ra, P(0.1, 0)));
    expect(s.node(seg)?.state).toBe('stale');
    expect(s.node(mid)?.state).toBe('stale');
    expect(s.node(seg)?.degenerate?.reason).toBe('upstream_invalid');
    expect(geometryEquals(geomOf(s, seg), segBefore)).toBe(true);
    expectVec(ptOf(s, mid), midBefore);
    expectOk(s.movePoint(Ra, P(2, 0)));
    expect(s.node(mid)?.state).toBe('valid');
    // 恢复后线段端点重新跟随恢复的交点
    const g = geomOf(s, seg);
    if (g.kind !== 'segment') throw new Error('应为线段');
    expectVec(g.a, ptOf(s, i0));
  });

  it('相切瞬间只剩一个解：另一个 branch 退化，绝不悄悄换成存在的解', () => {
    const { s, Ra, i0, i1 } = twoCircleScene();
    expectOk(s.movePoint(Ra, P(0.5, 0))); // r1=0.5, r2=2, d=1.5 → 内切
    expect(s.node(i0)?.state).toBe('valid');
    expectVec(ptOf(s, i0), P(-0.5, 0), 1e-12);
    expect(s.node(i1)?.state).toBe('invalid');
    expect(s.node(i1)?.degenerate?.reason).toBe('no_intersection');
    expect(whyOf(s.node(i1)!.degenerate!)).toBe('branch_vanished');
  });
});

describe('构造与编辑操作的内核侧支撑', () => {
  it('切换 branch 得到另一个交点', () => {
    const s = new Scene();
    const c1 = addPoint(s, 0, 0);
    const p1 = addPoint(s, 1, 0);
    const c2 = addPoint(s, 1, 0);
    const p2 = addPoint(s, 0, 0);
    const circle1 = expectOk(s.add(noP(ObjType.CIRCLE_CP), [c1, p1])).id;
    const circle2 = expectOk(s.add(noP(ObjType.CIRCLE_CP), [c2, p2])).id;
    const i0 = expectOk(s.add(branch(0), [circle1, circle2])).id;
    const y0 = ptOf(s, i0).y;
    expectOk(s.setParams(i0, ObjType.INTERSECTION, { branch: 1 }));
    expect(ptOf(s, i0).y).not.toBeCloseTo(y0, 6);
    expectNear(ptOf(s, i0).y, Math.sqrt(3) / 2, 1e-12);
  });

  it('删除级联移除全部依赖者', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 2, 0);
    const m = expectOk(s.add(noP(ObjType.MIDPOINT), [A, B])).id;
    const seg = expectOk(s.add(noP(ObjType.SEGMENT), [m, B])).id;
    const removed = expectOk(s.remove(A));
    expect(removed.sort((x, y) => x - y)).toEqual([A, m, seg].sort((x, y) => x - y));
    expect(s.objectCount).toBe(1);
    expect(s.has(m)).toBe(false);
  });

  it('id 自增且不复用', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 1, 1);
    expectOk(s.remove(A));
    const C = addPoint(s, 2, 2);
    expect(C).toBeGreaterThan(B);
    expect(s.lastId).toBe(C);
  });

  it('铁律 2：只有自由对象可拖动', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 2, 0);
    const m = expectOk(s.add(noP(ObjType.MIDPOINT), [A, B])).id;
    expect(s.isDraggable(A)).toBe(true);
    expect(s.isDraggable(m)).toBe(false);
    expectErr(s.movePoint(m, P(1, 1)), 'invalid_input');
    // 拖动结果未被污染
    expectVec(ptOf(s, m), P(1, 0));
  });

  it('路径上的点沿路径滑动并夹在定义域内', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const seg = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const q = expectOk(s.add(onPath(0.25), [seg])).id;
    expectVec(ptOf(s, q), P(1, 0));
    expectOk(s.slideOnPath(q, P(3, 9)));
    expectNear(ptOf(s, q).x, 3);
    expectNear(ptOf(s, q).y, 0);
    // 拖出线段外夹到端点
    expectOk(s.slideOnPath(q, P(99, 0)));
    expectNear(ptOf(s, q).x, 4);
    expectOk(s.slideOnPath(q, P(-99, 0)));
    expectNear(ptOf(s, q).x, 0);
  });

  it('宿主变形时路径上的点被夹回定义域（out_of_domain 而非 NaN）', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const seg = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const q = expectOk(s.add(onPath(0.5), [seg])).id;
    expectOk(s.movePoint(B, P(-4, 0)));
    // 线段本身合法，t=0.5 仍在 [0,1] 内，只是位置翻转
    expectNear(ptOf(s, q).x, -2);
    expect(s.node(q)?.state).toBe('valid');
    // 编辑本身成功（命令层要入撤销栈），但对象进入退化态而不是产出 NaN
    expectOk(s.setParams(q, ObjType.POINT_ON_PATH, { t: 1.5 }));
    expect(s.node(q)?.state).toBe('invalid');
    expect(s.node(q)?.degenerate?.reason).toBe('out_of_domain');
  });

  it('setParents 重建依赖并立刻反映到新父对象的变化', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 2, 0);
    const C = addPoint(s, 0, 6);
    const m = expectOk(s.add(noP(ObjType.MIDPOINT), [A, B])).id;
    expectOk(s.setParents(m, [A, C]));
    expectVec(ptOf(s, m), P(0, 3));
    expectOk(s.movePoint(C, P(0, 8)));
    expectVec(ptOf(s, m), P(0, 4));
  });

  it('拒绝会造成依赖环的改父操作', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 2, 0);
    const m = expectOk(s.add(noP(ObjType.MIDPOINT), [A, B])).id;
    const seg = expectOk(s.add(noP(ObjType.SEGMENT), [m, B])).id;
    expectErr(s.setParents(A, [seg]), 'invalid_input');
    expect(s.parentsOf(A)).toEqual([]);
  });

  it('多边形边界上的点沿边界滑动，宿主变形后仍留在边界上', () => {
    // 点到闭合折线的最近距离（路径点不得脱离宿主边界，也不得被拖出 NaN 位置）
    const boundaryGap = (poly: Geometry, p: Vec2): number => {
      if (poly.kind !== 'polygon') throw new Error('应为多边形');
      const n = poly.pts.length;
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < n; i++) {
        const a = poly.pts[i]!;
        const b = poly.pts[(i + 1) % n]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dd = dx * dx + dy * dy;
        const f = dd === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / dd));
        best = Math.min(best, Math.hypot(a.x + f * dx - p.x, a.y + f * dy - p.y));
      }
      return best;
    };

    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const C = addPoint(s, 4, 2);
    const poly = expectOk(s.add(noP(ObjType.POLYGON), [A, B, C])).id;
    const q = expectOk(s.add(onPath(1.5), [poly])).id;
    // t 以「边序号」为单位：t=1.5 是第二条边 B→C 的中点
    expectVec(ptOf(s, q), P(4, 1));

    expectOk(s.slideOnPath(q, P(2, 0)));
    expectVec(ptOf(s, q), P(2, 0), 1e-12); // 落在第一条边中点

    expectOk(s.slideOnPath(q, P(3.9, 1.8)));
    expectNear(boundaryGap(geomOf(s, poly), ptOf(s, q)), 0, 1e-12);

    // 顶点被拖动后，边界上的点跟着重算（脏传播覆盖多边形宿主）且仍贴在新边界上
    expectOk(s.movePoint(C, P(4, 6)));
    expect(s.node(q)?.state).toBe('valid');
    expectNear(boundaryGap(geomOf(s, poly), ptOf(s, q)), 0, 1e-12);
  });

  it('拓扑序保证父对象先于子对象求值', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 3, 0);
    const m = expectOk(s.add(noP(ObjType.MIDPOINT), [A, B])).id;
    const order = s.idsInDepOrder();
    expect(order.indexOf(A)).toBeLessThan(order.indexOf(m));
    expect(order.indexOf(B)).toBeLessThan(order.indexOf(m));
  });

  it('空场景中删除未知对象被拒绝', () => {
    const s = new Scene();
    expectErr(s.remove(42), 'invalid_input');
  });

  it('缺少半径源的 CIRCLE_CR 进入退化而不是崩溃', () => {
    const s = new Scene();
    const c = addPoint(s, 1, 1);
    const cr = expectOk(s.add(noP(ObjType.CIRCLE_CR), [c])).id;
    expect(s.node(cr)?.state).toBe('invalid');
    expect(s.node(cr)?.degenerate?.reason).toBe('missing_parent');
    expect(s.geometryOf(cr)).toBeNull();
  });
});

describe('验收 5：度量联动', () => {
  const mP = (type: ObjType, decimals = 2): Params =>
    ({ type, value: { decimals, anchor: P(0, 0) } } as Params);
  /** 角度度量固定 1 位小数、十进制度（0°–180° 口径；270° 的反角在 measure.test.ts 覆盖） */
  const angleP = (): Params =>
    ({ type: ObjType.MEASURE_ANGLE, value: { decimals: 1, anchor: P(0, 0), angleUnit: 'deg', fullCircle: false } } as Params);

  const textOf = (s: Scene, id: number): string => {
    const g = geomOf(s, id);
    if (g.kind !== 'measure') throw new Error(`对象 ${id} 不是度量：${g.kind}`);
    return g.text;
  };
  const valOf = (s: Scene, id: number): number => {
    const g = geomOf(s, id);
    if (g.kind !== 'measure') throw new Error(`对象 ${id} 不是度量：${g.kind}`);
    if (g.values.length !== 1) throw new Error(`度量 ${id} 有 ${g.values.length} 个值`);
    return g.values[0]!;
  };

  /** 直角三角形 A(0,0) B(4,0) C(0,3) + 一长度/一面积/一周长/一角度/一坐标度量 */
  function measureScene(): { s: Scene; A: number; B: number; C: number; len: number; area: number; per: number; ang: number; coord: number } {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const C = addPoint(s, 0, 3);
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const poly = expectOk(s.add(noP(ObjType.POLYGON), [A, B, C])).id;
    const len = expectOk(s.add(mP(ObjType.MEASURE_LENGTH), [ab])).id;
    const area = expectOk(s.add(mP(ObjType.MEASURE_AREA), [poly])).id;
    const per = expectOk(s.add(mP(ObjType.MEASURE_PERIMETER), [poly])).id;
    const ang = expectOk(s.add(angleP(), [B, A, C])).id;
    const coord = expectOk(s.add(mP(ObjType.MEASURE_COORD), [C])).id;
    return { s, A, B, C, len, area, per, ang, coord };
  }

  it('拖动顶点时所有度量文本与数值同步跟随', () => {
    const { s, B, len, area, per, ang, coord } = measureScene();
    expect(textOf(s, len)).toBe('4.00');
    expect(textOf(s, area)).toBe('6.00');
    expect(textOf(s, per)).toBe('12.00');
    expect(textOf(s, ang)).toBe('90.0°');
    expect(textOf(s, coord)).toBe('(0.00, 3.00)');

    expectOk(s.movePoint(B, P(9, 0)));
    expect(textOf(s, len)).toBe('9.00');
    expect(textOf(s, area)).toBe('13.50');
    expectNear(valOf(s, per), 9 + Math.sqrt(81 + 9) + 3, 1e-12);
    // 顶点 A 处的角仍是直角（B 留在 x 轴上）；坐标度量跟随被拖的点之外的 C，因此不变
    expect(textOf(s, ang)).toBe('90.0°');
    expect(textOf(s, coord)).toBe('(0.00, 3.00)');

    for (const id of [len, area, per, ang, coord]) expect(s.node(id)?.state).toBe('valid');
  });

  it('度量值与从零重算逐字段一致（含文本，3.3 的恢复一致性）', () => {
    const { s, A, len, area, per } = measureScene();
    expectOk(s.movePoint(A, P(-2.5, 1.25)));
    const incremental = s.snapshot();
    const states = s.states();
    s.recomputeFromScratch();
    const fresh = s.snapshot();
    for (const [id, g] of incremental) {
      expect(geometryEquals(g, fresh.get(id) ?? null)).toBe(true);
    }
    expect(s.states()).toEqual(states);
    // A(-2.5,1.25) B(4,0) C(0,3)：面积 = |x_A(y_B−y_C) + x_B(y_C−y_A) + x_C(y_A−y_B)| / 2
    expectNear(valOf(s, area), 7.25, 1e-12);
    expectNear(valOf(s, len), Math.hypot(6.5, -1.25), 1e-12);
    expectNear(valOf(s, per), Math.hypot(6.5, -1.25) + 5 + Math.hypot(2.5, -1.75), 1e-12);
  });

  it('多边形内部与宿主共享边界，拖动顶点后不滞后', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const C = addPoint(s, 0, 3);
    const poly = expectOk(s.add(noP(ObjType.POLYGON), [A, B, C])).id;
    const inner = expectOk(s.add(noP(ObjType.POLYGON_INTERIOR), [poly])).id;
    const area = expectOk(s.add(mP(ObjType.MEASURE_AREA), [inner])).id;
    expectOk(s.movePoint(C, P(0, 6)));
    const host = geomOf(s, poly);
    const fill = geomOf(s, inner);
    if (host.kind !== 'polygon' || fill.kind !== 'polygon') throw new Error('应为多边形');
    // 内部对象的边界与宿主逐点相同（同一帧重算，不存在滞后一帧的填充）
    expect(fill.pts).toEqual(host.pts);
    expectNear(valOf(s, area), 12, 1e-12);
  });

  it('比值度量：分母为 0 时进入 invalid，拖回后恢复原值', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 6, 0);
    const C = addPoint(s, 2, 0);
    const D = addPoint(s, 5, 0);
    const d1 = expectOk(s.add(mP(ObjType.MEASURE_DISTANCE), [A, B])).id;
    const d2 = expectOk(s.add(mP(ObjType.MEASURE_DISTANCE), [C, D])).id;
    const ratio = expectOk(s.add(mP(ObjType.MEASURE_RATIO, 4), [d1, d2])).id;
    expect(textOf(s, ratio)).toBe('2.0000');

    expectOk(s.movePoint(D, P(2, 0))); // C 与 D 重合 → 分母 0
    expect(s.node(d2)?.state).toBe('valid');
    expect(textOf(s, d2)).toBe('0.00');
    expect(s.node(ratio)?.state).toBe('invalid');
    expect(s.node(ratio)?.degenerate?.reason).toBe('undefined_expression');
    expect(whyOf(s.node(ratio)!.degenerate!)).toBe('zero_divisor');
    const frozen = textOf(s, ratio);

    expectOk(s.movePoint(D, P(5, 0)));
    expect(s.node(ratio)?.state).toBe('valid');
    // 3.3：恢复后的值与「从未退化过」完全一致（文本与数值都回到冻结前的值）
    expect(textOf(s, ratio)).toBe(frozen);
  });

  it('弧的圆心角与弧长/周长三个口径互不混淆', () => {
    const s = new Scene();
    const O = addPoint(s, 0, 0);
    const R = addPoint(s, 2, 0);
    const circle1 = expectOk(s.add(noP(ObjType.CIRCLE_CP), [O, R])).id;
    const arcId = expectOk(s.add({ type: ObjType.ARC_ON_CIRCLE, value: { t0: 0, t1: 0.25 } }, [circle1])).id;
    const ang = expectOk(s.add(angleP(), [arcId])).id;
    const len = expectOk(s.add(mP(ObjType.MEASURE_LENGTH), [arcId])).id;
    const per = expectOk(s.add(mP(ObjType.MEASURE_PERIMETER), [arcId])).id;
    expect(textOf(s, ang)).toBe('90.0°');
    expectNear(valOf(s, len), Math.PI, 1e-12);
    expectNear(valOf(s, per), Math.PI + 4, 1e-12);
    // 拖动半径手柄，三个口径一起按新半径重算
    expectOk(s.movePoint(R, P(4, 0)));
    expectNear(valOf(s, len), 2 * Math.PI, 1e-12);
    expectNear(valOf(s, per), 2 * Math.PI + 8, 1e-12);
    expect(textOf(s, ang)).toBe('90.0°');
  });

  /**
   * 验收 5 的正身：2.5 的「计算器」把三个内角加起来。
   * 三个 MEASURE_ANGLE 的 `values` 恒为弧度（第 4 节），表达式按 deg 口径拿到十进制度再相加，
   * 所以「180.00」是三次换算之后的和，而不是内核里存在第二种角度单位。
   */
  function angleSumScene(): { s: Scene; A: number; B: number; C: number; sum: number; angles: number[] } {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const C = addPoint(s, 0, 3);
    const aA = expectOk(s.add(angleP(), [B, A, C])).id;
    const aB = expectOk(s.add(angleP(), [A, B, C])).id;
    const aC = expectOk(s.add(angleP(), [B, C, A])).id;
    // 8.7 的引用是**页内对象 id**，所以源文本里的 #id 用的是真实 id（这里 A/B/C 占了 1~3）
    const sum = expectOk(
      s.add(
        {
          type: ObjType.CALCULATION,
          value: { decimals: 2, anchor: P(0, 0), angleUnit: 'deg' as const, expr: rpn(`#${aA} + #${aB} + #${aC}`) }
        },
        [aA, aB, aC]
      )
    ).id;
    return { s, A, B, C, sum, angles: [aA, aB, aC] };
  }

  it('三角形三内角求和：任意拖动顶点，和始终是 180.00', () => {
    const { s, A, B, C, sum } = angleSumScene();
    expect(textOf(s, sum)).toBe('180.00');
    for (const [x, y] of [[9, -2], [-3, 5], [0.5, 0.25], [1200, -700]] as const) {
      expectOk(s.movePoint(B, P(x, y)));
      expectNear(valOf(s, sum), 180, 1e-9);
      expect(textOf(s, sum)).toBe('180.00');
      expect(s.node(sum)?.state).toBe('valid');
    }
    expectOk(s.movePoint(C, P(-2, -2)));
    expectOk(s.movePoint(A, P(3.75, 1.5)));
    expect(textOf(s, sum)).toBe('180.00');
  });

  it('角度度量的父对象退化时求和转 stale 并冻结文本，拖回后与从零重算逐位一致（3.3）', () => {
    const { s, A, B, sum } = angleSumScene();
    // B 落到 A 上：以 A 为顶点的角缺少方向，求和对象的父链上有无效对象
    expectOk(s.movePoint(B, P(0, 0)));
    expect(s.node(A)?.state).toBe('valid');
    expect(s.node(sum)?.state).toBe('stale');
    expect(s.node(sum)?.degenerate?.reason).toBe('upstream_invalid');
    expect(textOf(s, sum)).toBe('180.00'); // 冻结的是上一次有效结果，不是 NaN

    expectOk(s.movePoint(B, P(4, 0)));
    expect(s.node(sum)?.state).toBe('valid');
    expect(textOf(s, sum)).toBe('180.00');
    const incremental = s.snapshot();
    const states = s.states();
    s.recomputeFromScratch();
    const fresh = s.snapshot();
    for (const [id, g] of incremental) expect(geometryEquals(g, fresh.get(id) ?? null)).toBe(true);
    expect(s.states()).toEqual(states);
  });

  it('参数与度量在同一个表达式里混合引用（$ 取参数、# 取度量）', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 5, 0);
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const len = expectOk(s.add(mP(ObjType.MEASURE_LENGTH), [ab])).id;
    const p = expectOk(
      s.add({ type: ObjType.PARAMETER, value: { value: 2, min: 0, max: 10, step: 0, decimals: 2, anchor: P(0, 0) } }, [])
    ).id;
    const prod = expectOk(
      s.add(
        {
          type: ObjType.CALCULATION,
          value: { decimals: 2, anchor: P(0, 0), angleUnit: 'rad' as const, expr: rpn(`#${len} * $${p}`) }
        },
        [len, p]
      )
    ).id;
    expect(textOf(s, prod)).toBe('10.00');

    expectOk(s.setParams(p, ObjType.PARAMETER, { value: 3.4, min: 0, max: 10, step: 0.2, decimals: 2, anchor: P(0, 0) }));
    expectNear(valOf(s, prod), 5 * 3.4, 1e-9);
    // 拖动端点只改变长度引用，参数保持不变
    expectOk(s.movePoint(B, P(6, 0)));
    expectNear(valOf(s, prod), 6 * 3.4, 1e-9);
  });

  it('表达式引用的对象被删除后，求和对象随子树一并被删（不留悬空 id）', () => {
    const { s, sum, angles } = angleSumScene();
    const first = angles[0]!;
    const doomed = expectOk(s.remove(first));
    expect(doomed).toContain(sum);
    expect(s.has(sum)).toBe(false);
    expect(s.has(first)).toBe(false);
  });
});

describe('验收 6：变换联动', () => {
  const tP = (kind: TransformKind, over: Partial<TransformParams> = {}): Params =>
    ({ type: ObjType.TRANSFORM_IMAGE, value: { kind, dx: 0, dy: 0, value: 1, center: P(0, 0), ...over } } as Params);
  const mP = (type: ObjType, decimals = 3): Params =>
    ({ type, value: { decimals, anchor: P(0, 0) } } as Params);

  const vertsOf = (s: Scene, id: number): Vec2[] => {
    const g = geomOf(s, id);
    if (g.kind !== 'polygon') throw new Error(`对象 ${id} 不是多边形：${g.kind}`);
    return g.pts;
  };

  const scalarOf = (s: Scene, id: number): number => {
    const g = geomOf(s, id);
    if (g.kind !== 'measure' || g.values.length !== 1) throw new Error(`对象 ${id} 不是标量度量`);
    return g.values[0]!;
  };

  /** 三角形 P1P2P3 + 向量 AB + 「按向量平移」的像 */
  function translateScene(): { s: Scene; A: number; B: number; P1: number; image: number } {
    const s = new Scene();
    const A = addPoint(s, 1, 1);
    const B = addPoint(s, 3, 2);
    const P1 = addPoint(s, 0, 0);
    const P2 = addPoint(s, 2, 0);
    const P3 = addPoint(s, 0, 1);
    const vec = expectOk(s.add(noP(ObjType.VECTOR), [A, B])).id;
    const poly = expectOk(s.add(noP(ObjType.POLYGON), [P1, P2, P3])).id;
    const image = expectOk(s.add(tP('translate'), [poly, vec])).id;
    return { s, A, B, P1, image };
  }

  it('定义向量 → 平移多边形 → 改向量，像实时跟随（验收 6 原文）', () => {
    const { s, A, B, P1, image } = translateScene();
    expect(vertsOf(s, image)).toEqual([{ x: 2, y: 1 }, { x: 4, y: 1 }, { x: 2, y: 2 }]);
    // 拖动向量起点：位移改为 B − 新A
    expectOk(s.movePoint(A, P(0, 0)));
    expect(vertsOf(s, image)).toEqual([{ x: 3, y: 2 }, { x: 5, y: 2 }, { x: 3, y: 3 }]);
    expectOk(s.movePoint(B, P(1, 5)));
    expect(vertsOf(s, image)).toEqual([{ x: 1, y: 5 }, { x: 3, y: 5 }, { x: 1, y: 6 }]);
    // 原型没有被变换污染
    expect(ptOf(s, P1)).toEqual({ x: 0, y: 0 });
  });

  it('拖动原型时像同样跟随，且增量重算与从零重算逐字段一致', () => {
    const { s, P1, image } = translateScene();
    expectOk(s.movePoint(P1, P(-2, 4)));
    const inc = s.snapshot();
    const states = s.states();
    s.recomputeFromScratch();
    for (const [id, g] of inc) {
      if (states.get(id) !== 'valid') continue;
      expect(geometryEquals(g, s.geometryOf(id)), `对象 ${id}`).toBe(true);
    }
    expect(vertsOf(s, image)).toEqual([{ x: 0, y: 5 }, { x: 4, y: 1 }, { x: 2, y: 2 }]);
  });

  it('变换像可以作为路径宿主：像圆上的点沿像滑动', () => {
    const s = new Scene();
    const O = addPoint(s, 0, 0);
    const R = addPoint(s, 2, 0);
    const C = addPoint(s, 5, 0);
    const circle = expectOk(s.add(noP(ObjType.CIRCLE_CP), [O, R])).id;
    const vec = expectOk(s.add(noP(ObjType.VECTOR), [O, C])).id;
    const image = expectOk(s.add(tP('translate'), [circle, vec])).id;
    expect(geomOf(s, image).kind).toBe('circle');
    const onImage = expectOk(s.add(onPath(0.25), [image])).id;
    expectVec(ptOf(s, onImage), P(5, 2), 1e-12);
    expectOk(s.slideOnPath(onImage, P(5, -2)));
    expectVec(ptOf(s, onImage), P(5, -2), 1e-9);
    // 平移源走 1 个单位，宿主圆与像上的点一起走
    expectOk(s.movePoint(C, P(6, 0)));
    expectOk(s.slideOnPath(onImage, P(6, 2)));
    expectVec(ptOf(s, onImage), P(6, 2), 1e-9);
  });

  it('像的像：两次 π/4 旋转等于一次 π/2；反射像等于共轭点', () => {
    const s = new Scene();
    const X = addPoint(s, 1, 0);
    const m1 = addPoint(s, 0, 0);
    const m2 = addPoint(s, 1, 0);
    const axis = expectOk(s.add(noP(ObjType.LINE), [m1, m2])).id;
    const one = expectOk(s.add(tP('rotate', { value: Math.PI / 4 }), [X])).id;
    const two = expectOk(s.add(tP('rotate', { value: Math.PI / 4 }), [one])).id;
    const direct = expectOk(s.add(tP('rotate', { value: Math.PI / 2 }), [X])).id;
    expectVec(ptOf(s, two), ptOf(s, direct), 1e-12);
    const mir = expectOk(s.add(tP('reflect'), [one, axis])).id;
    expectVec(ptOf(s, mir), P(ptOf(s, one).x, -ptOf(s, one).y), 1e-12);
  });

  it('反射像随镜像直线实时变形，半径不变', () => {
    const s = new Scene();
    const m1 = addPoint(s, 0, 0);
    const m2 = addPoint(s, 1, 1);
    const O = addPoint(s, 2, 5);
    const R = addPoint(s, 5, 5);
    const mirror = expectOk(s.add(noP(ObjType.LINE), [m1, m2])).id;
    const circle = expectOk(s.add(noP(ObjType.CIRCLE_CP), [O, R])).id;
    const image = expectOk(s.add(tP('reflect'), [circle, mirror])).id;
    const g0 = geomOf(s, circle);
    const g1 = geomOf(s, image);
    if (g0.kind !== 'circle' || g1.kind !== 'circle') throw new Error('应为圆');
    expectNear(g1.r, 3, 1e-12);
    expectVec(g1.center, P(5, 2), 1e-12);
    // 镜像线转成水平轴：像圆心关于 y=0 对称
    expectOk(s.movePoint(m2, P(1, 0)));
    const g2 = geomOf(s, image);
    if (g2.kind !== 'circle') throw new Error('应为圆');
    expectNear(g2.r, 3, 1e-12);
    expectVec(g2.center, P(2, -5), 1e-12);
  });

  it('原型退化时像进入 stale 并冻结，恢复后与从零重算逐字段相等', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 3, 0);
    const seg = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const image = expectOk(s.add(tP('rotate', { value: 1 }), [seg])).id;
    const frozen = geomOf(s, image);
    expectOk(s.movePoint(B, P(0, 0)));
    expect(s.node(image)?.state).toBe('stale');
    expect(geometryEquals(geomOf(s, image), frozen)).toBe(true);
    expectOk(s.movePoint(B, P(3, 0)));
    expect(s.node(image)?.state).toBe('valid');

    const fresh = new Scene();
    const fA = addPoint(fresh, 0, 0);
    const fB = addPoint(fresh, 3, 0);
    const fSeg = expectOk(fresh.add(noP(ObjType.SEGMENT), [fA, fB])).id;
    const fImage = expectOk(fresh.add(tP('rotate', { value: 1 }), [fSeg])).id;
    expect(geometryEquals(geomOf(s, image), geomOf(fresh, fImage))).toBe(true);
  });

  it('比值取自度量：距离度量为 0 时像 invalid（不是 stale），拖回后精确恢复', () => {
    function dilateScene(): { s: Scene; B: number; image: number; ratio: number } {
      const s = new Scene();
      const A = addPoint(s, 1, 1);
      const B = addPoint(s, 2, 2);
      const X = addPoint(s, 1, 2);
      const ratio = expectOk(s.add(mP(ObjType.MEASURE_DISTANCE), [A, B])).id;
      const image = expectOk(s.add(tP('dilate'), [X, ratio])).id;
      return { s, B, image, ratio };
    }
    const { s, B, image, ratio } = dilateScene();
    const root2 = Math.SQRT2;
    expectNear(scalarOf(s, ratio), root2, 1e-12);
    const g = geomOf(s, image);
    if (g.kind !== 'point') throw new Error('像应为点');
    expectVec(g.p, P(root2, 2 * root2), 1e-12);
    // 两点重合：距离度量本身合法地为 0，比值 0 是构造非法 → invalid（父对象 valid，所以不是 stale）
    expectOk(s.movePoint(B, P(1, 1)));
    const deg = s.node(image)?.degenerate;
    if (deg === undefined || deg === null) throw new Error('失效的像必须给出退化原因');
    expect(s.node(image)?.state).toBe('invalid');
    expect(deg.reason).toBe('invalid_input');
    expect(whyOf(deg)).toBe('ratio_is_zero');
    expect(geometryEquals(geomOf(s, image), g)).toBe(true);
    expectOk(s.movePoint(B, P(2, 2)));
    expect(s.node(image)?.state).toBe('valid');
    const { s: fresh, image: fImage } = dilateScene();
    expect(geometryEquals(geomOf(s, image), geomOf(fresh, fImage))).toBe(true);
  });

  it('铁律 2：变换像不是自由对象，不能被直接拖动', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 1, 0);
    const X = addPoint(s, 5, 5);
    const vec = expectOk(s.add(noP(ObjType.VECTOR), [A, B])).id;
    const image = expectOk(s.add(tP('translate'), [X, vec])).id;
    expect(s.isDraggable(image)).toBe(false);
    expectErr(s.movePoint(image, P(9, 9)), 'invalid_input');
    expectVec(ptOf(s, image), P(6, 5), 0);
  });
});

/**
 * `replaceDefinition`（M5-E2 迭代表换深度来源）：parents 与 params 必须同时变。
 * 分开写会在两次 recompute 之间留下一个必错的中态，这里钉的是「一次赋值、一次重算」
 * 以及「图结构校验失败时整批不动」。
 */
describe('replaceDefinition：构造定义与父项同时换', () => {
  function fixture() {
    const s = new Scene();
    const a = addPoint(s, 0, 0);
    const b = addPoint(s, 4, 0);
    const c = addPoint(s, 0, 4);
    const seg1 = expectOk(s.add(noP(ObjType.SEGMENT), [a, b])).id;
    const seg2 = expectOk(s.add(noP(ObjType.SEGMENT), [a, c])).id;
    const p = expectOk(s.add(onPath(0.5), [seg1])).id;
    return { s, a, seg1, seg2, p };
  }

  it('换掉 t 与宿主路径：几何按新定义重算，父项与 params 一起落地', () => {
    const { s, seg1, seg2, p } = fixture();
    expectVec(ptOf(s, p), P(2, 0), 0); // 原来在 seg1 的中点
    expectOk(s.replaceDefinition(p, onPath(0.25), [seg2]));
    expect(s.parentsOf(p)).toEqual([seg2]);
    expect(s.node(p)?.params.value).toMatchObject({ t: 0.25 });
    expectVec(ptOf(s, p), P(0, 1), 0); // seg2 是 (0,0)→(0,4)，t=0.25
    expect(s.node(seg1)?.state).toBe('valid');
  });

  it('校验失败整批不动：未知 id、类型不符、父项不存在、成环都不留半个改动', () => {
    const { s, a, seg1, p } = fixture();
    const before = s.node(p)?.params;
    expectErr(s.replaceDefinition(999, onPath(0.75), [seg1]), 'invalid_input');
    expectErr(s.replaceDefinition(p, free(1, 1), [seg1]), 'invalid_input');
    expectErr(s.replaceDefinition(p, onPath(0.75), [999]), 'invalid_input');
    // seg1 若把依赖它的 p 当父项就成了环
    expectErr(s.replaceDefinition(seg1, noP(ObjType.SEGMENT), [a, p]), 'invalid_input');
    expect(s.node(p)?.params).toBe(before);
    expect(s.parentsOf(p)).toEqual([seg1]);
    expectVec(ptOf(s, p), P(2, 0), 0);
  });
});
