import { describe, expect, it } from 'vitest';
import type { Geometry, PointGeom } from '../../src/core/geometry/geometry';
import { ObjType } from '../../src/core/objects/types';
import { expectNear, expectOk, P, residual } from '../core/helpers';
import { addParam, atScreen, freePointParams, Harness, midY, noParams, NO_SNAP, numOf, param, SNAP_GRID, SNAP_OBJECT, trackOf, W } from './helpers';
import { SLIDER_TRACK_PX } from '../../src/render/theme';
import { typeLabel } from '../../src/interaction/machine';
import { toolOrThrow } from '../../src/interaction/tools';
import type { ToolIntent } from '../../src/interaction/intents';

/**
 * 状态机用例（内部规范 5）。全部跑在真实 `Scene` 上、零 DOM：
 * 这正是把 DOM 事件折成中立结构（`events.ts`）换来的东西——5 章的交互规则可以在 Node 里逐条钉死。
 *
 * 坐标一律写成世界坐标 `W(x, y)`，点位尽量取整数：这些用例要钉的是「构造出了什么」，
 * 像素级的容差与吸附另有 `render/snap.test.ts` 和本文件里那几个显式开了吸附的用例负责。
 */

const addFree = (h: Harness, x: number, y: number): number => expectOk(h.scene.add(freePointParams(x, y))).id;

const addSeg = (h: Harness, a: number, b: number): number =>
  expectOk(h.scene.add(noParams(ObjType.SEGMENT), [a, b])).id;

const addCircle = (h: Harness, c: number, r: number): number =>
  expectOk(h.scene.add(noParams(ObjType.CIRCLE_CP), [c, r])).id;

const at = (h: Harness, id: number): { x: number; y: number } => {
  const g = h.geomOf(id);
  if (g.kind !== 'point') throw new Error(`#${id} 不是点：${g.kind}`);
  return g.p;
};

const constructOf = (r: { intents: readonly ToolIntent[] }): Extract<ToolIntent, { kind: 'construct' }>[] =>
  r.intents.filter((i): i is Extract<ToolIntent, { kind: 'construct' }> => i.kind === 'construct');

const measureOf = (h: Harness, id: number): { values: number[]; text: string; anchor: { x: number; y: number } } => {
  const g = h.geomOf(id);
  if (g.kind !== 'measure') throw new Error(`#${id} 不是度量：${g.kind}`);
  return { values: [...g.values], text: g.text, anchor: g.anchor };
};

/* ---------------------------------------------------------------- 点工具 */

describe('点工具：behavior freePoint 的两形态（2.1）', () => {
  it('空白处按下即落点，坐标就是吸附后的世界点', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    const r = h.tap(W(2.37, 1.62));
    expect(constructOf(r)).toHaveLength(1);
    expect(constructOf(r)[0]!.type).toBe(ObjType.FREE_POINT);
    expectNear(h.pointOf(h.lastConstructed()).x, 2.37);
    expectNear(h.pointOf(h.lastConstructed()).y, 1.62);
  });

  it('吸附开着时落在格点上，并且给出吸附指示（4.3）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = SNAP_GRID;
    const r = h.tap(W(2.4, 1.6));
    expect(at(h, h.lastConstructed())).toEqual({ x: 2, y: 2 });
    expect(r.snapMark).not.toBeNull();
  });

  it('没吸上时不给吸附指示（不能画一个假的十字）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = SNAP_OBJECT;
    const r = h.tap(W(7.31, 6.77));
    expect(r.snapMark).toBeNull();
  });

  it('点在线段上 → POINT_ON_PATH，父对象是那条线段，参数 t 让点落在原地', () => {
    const h = new Harness(toolOrThrow('point'));
    const A = addFree(h, 0, 0);
    const B = addFree(h, 4, 0);
    const S = addSeg(h, A, B);
    h.snap = SNAP_OBJECT;
    h.tap(W(2, 0));
    const id = h.lastConstructed();
    const node = h.scene.node(id)!;
    expect(node.params.type).toBe(ObjType.POINT_ON_PATH);
    expect(node.parents).toEqual([S]);
    expect(node.state).toBe('valid');
    expectNear(h.pointOf(id).x, 2);
    expectNear(h.pointOf(id).y, 0);
  });

  it('点在圆上 → t 是 [0,1) 的归一化参数（8.4 的口径），位置仍精确落在圆上', () => {
    const h = new Harness(toolOrThrow('point'));
    const C = addFree(h, 0, 0);
    const R = addFree(h, 3, 0);
    const circle = addCircle(h, C, R);
    h.snap = SNAP_OBJECT;
    h.tap(W(0, 3));
    const id = h.lastConstructed();
    expect((h.scene.node(id)!.params.value as { t: number }).t).toBeCloseTo(0.25, 10);
    expectNear(h.scene.node(id)!.parents[0]!, circle);
    expect(residual(h.geomOf(circle), h.pointOf(id))).toBeLessThan(1e-9);
  });

  it('连点三次得到三个点，id 递增不复用（3.2）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(1, 1));
    h.tap(W(2, 1));
    h.tap(W(3, 1));
    // 依赖序只保证「父在子前」：三个互不依赖的点之间什么顺序都合法，所以按 id 排完再比
    expect([...h.scene.idsInDepOrder()].sort((p, q) => p - q)).toEqual([1, 2, 3]);
  });

  it('锁定的路径不能当宿主：落点退化成自由点，而不是偷偷挂上去（2.12）', () => {
    const h = new Harness(toolOrThrow('point'));
    const A = addFree(h, 0, 0);
    const B = addFree(h, 4, 0);
    const S = addSeg(h, A, B);
    h.snap = SNAP_OBJECT;
    h.lock(S);
    h.tap(W(2, 0));
    const detached = h.scene.node(h.lastConstructed())!;
    expect(detached.params.type).toBe(ObjType.FREE_POINT);
    expect(detached.parents).toEqual([]);
    h.unlock(S);
    h.tap(W(3, 0));
    expect(h.scene.node(h.lastConstructed())!.params.type).toBe(ObjType.POINT_ON_PATH);
  });
});

/* ------------------------------------------------------- 交叉处（点工具） */

describe('点工具在两条线段的交叉处：作出交点，而不是一条线上的点', () => {
  /** 横竖两条线段在原点相交；四个端点是已有的自由点 */
  function crossingSetup(): { h: Harness; s1: number; s2: number } {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    const A = addFree(h, -2, 0);
    const B = addFree(h, 2, 0);
    const C = addFree(h, 0, -2);
    const D = addFree(h, 0, 2);
    return { h, s1: addSeg(h, A, B), s2: addSeg(h, C, D) };
  }

  it('悬停预览画的是交点，状态栏说的是「交点」', () => {
    const { h } = crossingSetup();
    const hover = h.moveTo(W(0, 0));
    expect(hover.preview).toHaveLength(1);
    const g = hover.preview[0]!;
    expect(g.kind).toBe('point');
    if (g.kind !== 'point') throw new Error('预览不是点');
    expectNear(g.p.x, 0);
    expectNear(g.p.y, 0);
    expect(hover.status).toContain('交点');
  });

  it('一击构造 INTERSECTION，父对象是两条线段，位置就是交叉点', () => {
    const { h, s1, s2 } = crossingSetup();
    const r = h.tap(W(0, 0));
    const made = constructOf(r);
    expect(made).toHaveLength(1);
    expect(made[0]!.type).toBe(ObjType.INTERSECTION);
    expect([...made[0]!.parents].sort()).toEqual([s1, s2].sort());

    const id = h.lastConstructed();
    const node = h.scene.node(id)!;
    expect(node.params.type).toBe(ObjType.INTERSECTION);
    expect([...node.parents].sort()).toEqual([s1, s2].sort());
    expectNear(h.pointOf(id).x, 0);
    expectNear(h.pointOf(id).y, 0);
    // 这一次点击没有顺手造出「对象上的点」——那正是要避免的结果
    const onPath = h.scene
      .idsInDepOrder()
      .filter((i) => h.scene.node(i)!.params.type === ObjType.POINT_ON_PATH);
    expect(onPath).toEqual([]);
  });

  it('不在交叉处的线上点击仍是 POINT_ON_PATH（新行为只接管交叉处）', () => {
    const { h, s1 } = crossingSetup();
    h.tap(W(1, 0));
    const node = h.scene.node(h.lastConstructed())!;
    expect(node.params.type).toBe(ObjType.POINT_ON_PATH);
    expect(node.parents).toEqual([s1]);
  });

  it('交叉处已经有点时不再叠一个交点（点优先于曲线）', () => {
    const { h } = crossingSetup();
    addFree(h, 0, 0);
    h.tap(W(0, 0));
    // 没有多出 INTERSECTION；这一击退回到点工具原有的「点在已有点上」行为（自由点）
    const intersections = h.scene
      .idsInDepOrder()
      .filter((i) => h.scene.node(i)!.params.type === ObjType.INTERSECTION);
    expect(intersections).toEqual([]);
    expect(h.scene.node(h.lastConstructed())!.params.type).toBe(ObjType.FREE_POINT);
  });
});

/* ------------------------------------------------------------- slots 通路 */

describe('slots 通路：凑齐即构造（5 的参数槽位机制）', () => {
  it('线段：两次点击出一个 SEGMENT，parents 顺序 = 点击顺序', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    const A = h.lastConstructed();
    h.tap(W(3, 0));
    const B = h.lastConstructed();
    h.useTool(toolOrThrow('segment'));
    const first = h.tap(W(0, 0));
    expect(first.intents).toHaveLength(0);
    expect(first.slots).toEqual([A]);
    const c = constructOf(h.tap(W(3, 0)));
    expect(c).toHaveLength(1);
    expect(c[0]!.type).toBe(ObjType.SEGMENT);
    expect(c[0]!.parents).toEqual([A, B]);
    expect(h.geomOf(h.lastConstructed()).kind).toBe('segment');
  });

  it('只装一个槽时给预览，且预览就是「再点一下会画出的那条线」（4.3）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    h.useTool(toolOrThrow('segment'));
    h.tap(W(0, 0));
    const move = h.moveTo(W(5, 0));
    expect(move.preview).toHaveLength(1);
    const g = move.preview[0] as Geometry & { kind: string; a: { x: number; y: number }; b: { x: number; y: number } };
    expect(g.kind).toBe('segment');
    expectNear(g.a.x, 0);
    expectNear(g.b.x, 5);
  });

  it('点空白 = 落一个隐式自由点：预览画得出来的那条线，点下去就真的画出来（4.3）', () => {
    const h = new Harness(toolOrThrow('segment'));
    h.snap = NO_SNAP;
    const hover = h.moveTo(W(4, 4));
    expect(hover.status).toContain('此处可落端点');
    expect(hover.cursor).toBe('crosshair');
    const first = h.tap(W(4, 4));
    // 一个端点还凑不出线段：intent 照旧为空，但槽位确实装上了（expected 标志翻到第二格）
    expect(first.intents).toHaveLength(0);
    expect(first.status).toContain('已选 1 个');
    expect(h.machine.expectedParams().map((s) => s.expected)).toEqual([false, true]);
    // 隐式点此刻还不在文档里：它只有在构造成功的那一瞬间才成为对象
    expect(h.scene.idsInDepOrder()).toHaveLength(0);
    expect(first.slots).toHaveLength(0);

    const r = h.tap(W(9, 4));
    expect(constructOf(r)[0]!.parents).toEqual([{ x: 4, y: 4 }, { x: 9, y: 4 }]);
    const seg = h.scene.node(h.lastConstructed())!;
    expect(seg.params.type).toBe(ObjType.SEGMENT);
    // 两个隐式点进了文档，成为可拖动的自由点（和用户自己用点工具点的完全一样）
    expect(seg.parents).toEqual([1, 2]);
    expect(h.scene.node(1)!.params.type).toBe(ObjType.FREE_POINT);
    expect(h.scene.isDraggable(1)).toBe(true);
    expect(at(h, 1)).toEqual({ x: 4, y: 4 });
    expect(at(h, 2)).toEqual({ x: 9, y: 4 });
  });

  it('画歪了（两次空白落点重合）→ 隐式点一起回滚，文档不被这次落点污染', () => {
    const h = new Harness(toolOrThrow('segment'));
    h.snap = SNAP_GRID;
    h.tap(W(2.2, 3.1));
    const r = h.tap(W(2.4, 3.4));
    expect(r.intents).toHaveLength(1); // 状态机不知道会不会退化，intent 照发
    expect(h.lastError).not.toBeNull();
    expect(h.scene.idsInDepOrder()).toHaveLength(0);
    expect(h.selection).toHaveLength(0);
  });

  it('收不到点的槽在空白处仍然只给提示：画布上凭空变不出一个区域（裁决 #73）', () => {
    const h = new Harness(toolOrThrow('measure-area'));
    h.snap = NO_SNAP;
    const r = h.tap(W(3, 3));
    expect(r.intents).toHaveLength(0);
    expect(r.slots).toHaveLength(0);
    expect(r.status).toContain('空白处放不下区域');
    expect(h.scene.idsInDepOrder()).toHaveLength(0);
  });

  it('垂线的槽序是 [点, 直线]：先点线会被拒，按内核的 parents 口径（不是随手写的顺序）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    const A = h.lastConstructed();
    h.tap(W(6, 0));
    const B = h.lastConstructed();
    h.tap(W(3, 4));
    const Pt = h.lastConstructed();
    const S = addSeg(h, A, B);
    h.useTool(toolOrThrow('perpendicular'));
    const wrong = h.tap(W(3, 0));
    expect(wrong.slots).toHaveLength(0);
    expect(wrong.cursor).toBe('not-allowed');
    const right = h.tap(W(3, 4));
    expect(right.slots).toEqual([Pt]);
    const done = h.tap(W(3, 0));
    expect(constructOf(done)[0]!.parents).toEqual([Pt, S]);
    expect(h.lastError).toBeNull();
    expect(h.geomOf(h.lastConstructed()).kind).toBe('line');
  });

  it('中点：一条线段就够（arity 短路），两个点也行', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    const A = h.lastConstructed();
    h.tap(W(4, 0));
    const B = h.lastConstructed();
    const S = addSeg(h, A, B);

    h.useTool(toolOrThrow('midpoint'));
    const one = h.tap(W(2, 0));
    expect(constructOf(one)).toHaveLength(1);
    expect(constructOf(one)[0]!.parents).toEqual([S]);
    expectNear(at(h, h.lastConstructed()).x, 2);

    h.useTool(toolOrThrow('midpoint'));
    const half = h.tap(W(0, 0));
    expect(half.intents).toHaveLength(0);
    expect(half.slots).toEqual([A]);
    expect(constructOf(h.tap(W(4, 0)))[0]!.parents).toEqual([A, B]);
    expectNear(at(h, h.lastConstructed()).x, 2);
  });

  it('多边形：凑满 3 个不自动提交，Enter 才画（onFull stop 的全部意义）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    const A = h.lastConstructed();
    h.tap(W(4, 0));
    const B = h.lastConstructed();
    h.tap(W(2, 3));
    const C = h.lastConstructed();

    h.useTool(toolOrThrow('polygon'));
    expect(h.tap(W(0, 0)).intents).toHaveLength(0);
    expect(h.tap(W(4, 0)).intents).toHaveLength(0);
    const three = h.tap(W(2, 3));
    expect(three.intents).toHaveLength(0);
    expect(three.slots).toEqual([A, B, C]);
    expect(h.machine.currentPhase).toBe('ready');
    const made = constructOf(h.press('Enter'));
    expect(made).toHaveLength(1);
    expect(made[0]!.type).toBe(ObjType.POLYGON);
    expect(made[0]!.parents).toEqual([A, B, C]);
    const g = h.geomOf(h.lastConstructed());
    expect(g.kind === 'polygon' && g.pts.length).toBe(3);
  });

  it('多边形可以继续加点：Enter 之前点到第 4 个就得到四边形', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    for (const w of [W(0, 0), W(4, 0), W(4, 3), W(0, 3)]) h.tap(w);
    h.useTool(toolOrThrow('polygon'));
    for (const w of [W(0, 0), W(4, 0), W(4, 3), W(0, 3)]) h.tap(w);
    expect(constructOf(h.press('Enter'))[0]!.parents).toEqual([1, 2, 3, 4]);
    const g = h.geomOf(h.lastConstructed());
    expect(g.kind === 'polygon' && g.pts.length).toBe(4);
  });

  it('Esc 取消本次构造：已攒的槽清空，下一个工具不受影响（4.6）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    const A = h.lastConstructed();
    h.useTool(toolOrThrow('segment'));
    h.tap(W(0, 0));
    expect(h.machine.slotIds).toEqual([A]);
    const esc = h.press('Escape');
    expect(esc.slots).toHaveLength(0);
    expect(esc.status).toContain('已取消');
    expect(h.press('Enter').intents).toHaveLength(0);
  });

  it('交点按落点选分支：离哪支近就构造哪支（2.1「多解时选一个」）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    // 两个「圆上一点」各归各的圆：同一个点当两圆的半径点时它自己就是交点，断言说不清
    h.tap(W(0, 0));
    const c1 = h.lastConstructed();
    h.tap(W(8, 0));
    const c2 = h.lastConstructed();
    h.tap(W(0, 5));
    const rp1 = h.lastConstructed();
    h.tap(W(8, 5));
    const rp2 = h.lastConstructed();
    const C1 = addCircle(h, c1, rp1);
    const C2 = addCircle(h, c2, rp2);
    // 等半径 → 两支交点对称地落在 x=4 上：(4,3) 与 (4,-3)
    const branchOf = (id: number): number => (h.scene.node(id)!.params.value as { branch: number }).branch;

    h.useTool(toolOrThrow('intersection'));
    h.tap(W(0, -5));
    const lower = constructOf(h.tap(W(3.669873, -2.5)))[0]!;
    expect(lower.parents).toEqual([C1, C2]);
    const lowerId = h.lastConstructed();
    expectNear(at(h, lowerId).x, 4, 1e-6);
    expectNear(at(h, lowerId).y, -3, 1e-6);

    h.tap(W(0, -5));
    const upper = constructOf(h.tap(W(3.669873, 2.5)))[0]!;
    expect(upper.parents).toEqual([C1, C2]);
    const upperId = h.lastConstructed();
    expectNear(at(h, upperId).x, 4, 1e-6);
    expectNear(at(h, upperId).y, 3, 1e-6);

    // 两支的序列号必须不同；再点同一处得到的序列号与第一次一致（分支选择是纯函数）
    expect(branchOf(lowerId)).not.toBe(branchOf(upperId));
    h.tap(W(0, -5));
    h.tap(W(3.669873, -2.5));
    expect(branchOf(h.lastConstructed())).toBe(branchOf(lowerId));
  });

  it('交点工具在交叉处一击成点：一次点击装满两个曲线槽（不必点两次）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    const A = addFree(h, -2, 0);
    const B = addFree(h, 2, 0);
    const C = addFree(h, 0, -2);
    const D = addFree(h, 0, 2);
    const s1 = addSeg(h, A, B);
    const s2 = addSeg(h, C, D);

    h.useTool(toolOrThrow('intersection'));
    const hover = h.moveTo(W(0, 0));
    expect(hover.status).toContain('交点');
    expect(hover.preview).toHaveLength(1);

    const made = constructOf(h.tap(W(0, 0)));
    expect(made).toHaveLength(1);
    expect(made[0]!.type).toBe(ObjType.INTERSECTION);
    const id = h.lastConstructed();
    expect([...h.scene.node(id)!.parents].sort()).toEqual([s1, s2].sort());
    expectNear(h.pointOf(id).x, 0);
    expectNear(h.pointOf(id).y, 0);
    // 一击提交后槽位清空，下一击从零开始（onFull:'restart'）
    expect(h.machine.slotIds).toEqual([]);
  });

  it('两圆相离时 paramsFactory 给 null：不构造，状态栏说明参数凑不出对象', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    for (const w of [W(0, 0), W(20, 0), W(0, 2), W(20, 2)]) h.tap(w);
    const C1 = addCircle(h, 1, 3);
    const C2 = addCircle(h, 2, 4);
    h.useTool(toolOrThrow('intersection'));
    h.tap(W(0, -2));
    const r = h.tap(W(20, -2));
    expect(r.intents).toHaveLength(0);
    expect(r.status).toContain('凑不出');
    expectNear(C1, 5);
    expectNear(C2, 6);
    expect(h.scene.idsInDepOrder()).toHaveLength(6);
  });
});

/* ---------------------------------------------------------------- 参数有效性 */

describe('3.3 的口径：无效对象不能作后续构造的输入', () => {
  /** 两圆不相交 → 交点 invalid、几何冻结在老位置；把圆心拉回来它又复效 */
  function brokenIntersection(): { h: Harness; x: number; frozen: { x: number; y: number }; c2: number } {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    const c1 = addFree(h, 0, 0);
    const c2 = addFree(h, 8, 0);
    const C1 = addCircle(h, c1, addFree(h, 0, 5));
    const C2 = addCircle(h, c2, addFree(h, 8, 4));
    const x = expectOk(h.scene.add({ type: ObjType.INTERSECTION, value: { branch: 0 } }, [C1, C2])).id;
    expect(h.scene.node(x)!.state).toBe('valid');
    const before = h.geomOf(x) as PointGeom;
    expectOk(h.scene.movePoint(c2, W(40, 0)));
    expect(h.scene.node(x)!.state).toBe('invalid');
    // 冻结：状态无效，几何仍是上一次的值（3.3）
    expectNear(((h.geomOf(x) as PointGeom).p.x + before.p.x) / 2, before.p.x);
    return { h, x, frozen: before.p, c2 };
  }

  it('几何冻结的交点：槽位不收，并说明是 3.3 而不是「种类不对」', () => {
    const { h, x, frozen } = brokenIntersection();
    h.useTool(toolOrThrow('segment'));
    const bad = h.tap(frozen);
    expect(bad.slots).toHaveLength(0);
    expect(bad.cursor).toBe('not-allowed');
    expect(bad.status).toContain('3.3');
    expect(bad.status).toContain('无效');
    expect(h.machine.slotIds).toHaveLength(0);
    expect(h.scene.node(x)!.geometry).not.toBeNull();
  });

  it('上游恢复后同一个点立刻能装进槽（3.3 的复效路径与增量求值同源）', () => {
    const { h, x, frozen, c2 } = brokenIntersection();
    h.useTool(toolOrThrow('segment'));
    expect(h.tap(frozen).slots).toHaveLength(0);
    expectOk(h.scene.movePoint(c2, W(8, 0)));
    expect(h.scene.node(x)!.state).toBe('valid');
    expect(h.tap(frozen).slots).toEqual([x]);
  });

  it('参数凑不出合法对象时：intent 照发，退化原因报给外壳，画不出错圆', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    for (const w of [W(0, 0), W(1, 0), W(2, 0)]) h.tap(w);
    h.useTool(toolOrThrow('circle-3p'));
    h.tap(W(0, 0));
    h.tap(W(1, 0));
    const third = h.tap(W(2, 0));
    // 状态机不该自己判「三点是否共线」——那是内核的活儿，它只负责把参数交出去
    expect(constructOf(third)).toHaveLength(1);
    expect(constructOf(third)[0]!.type).toBe(ObjType.CIRCLE_3P);
    expect(h.lastError).toContain('collinear');
    // 退化的圆按 3.3 入库为 invalid，但没有几何，所以不会冒充成一条画好的圆
    expect(h.scene.node(4)!.state).toBe('invalid');
    expect(h.scene.node(4)!.geometry).toBeNull();
    expect(h.selection).toEqual([3]);
  });
});

/* ------------------------------------------------------------------ 度量 */

describe('度量工具：anchor 与口径来自落点与文档（2.5 / #54）', () => {
  it('长度：一条线段一个槽，文本落在点击处', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    const A = h.lastConstructed();
    h.tap(W(3, 4));
    const B = h.lastConstructed();
    const S = addSeg(h, A, B);
    h.useTool(toolOrThrow('measure-length'));
    const r = h.tap(W(1.5, 2));
    expect(constructOf(r)[0]!.parents).toEqual([S]);
    const m = measureOf(h, h.lastConstructed());
    expectNear(m.values[0]!, 5, 10);
    expect(m.anchor).toEqual({ x: 1.5, y: 2 });
  });

  it('度量文本只能靠文本框命中：贴着线段时命中的是线段，槽位不收（5 的命中优先级）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    const A = h.lastConstructed();
    h.tap(W(3, 0));
    const B = h.lastConstructed();
    const S = addSeg(h, A, B);
    expectOk(h.scene.add({ type: ObjType.MEASURE_LENGTH, value: { decimals: 2, anchor: P(1.5, 0) } }, [S]));
    h.useTool(toolOrThrow('measure-ratio'));
    // 文本框中心恰好落在线段上：线段档位优先，所以这里命中的不是度量
    expect(h.tap(W(1.5, 0)).slots).toHaveLength(0);
    expect(h.tap(W(1.5, 2)).slots).toHaveLength(0);
  });

  it('角度：三点表单的顶点在 parents[1]（内核按下标取顶点，工具不能自己排序）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(1, 0));
    const A = h.lastConstructed();
    h.tap(W(0, 0));
    const V = h.lastConstructed();
    h.tap(W(0, 1));
    const B = h.lastConstructed();
    h.useTool(toolOrThrow('measure-angle'));
    h.tap(W(1, 0));
    h.tap(W(0, 0));
    const c = constructOf(h.tap(W(0, 1)))[0]!;
    expect(c.parents).toEqual([A, V, B]);
    expect(h.geomOf(h.lastConstructed()).kind).toBe('measure');
  });

  it('角度制与小数位取自 docs，不是工具里的字面量（4.4 的显示口径属文档层）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    for (const w of [W(1, 0), W(0, 0), W(0, 1)]) h.tap(w);
    h.docs = { angleUnit: 'deg', decimals: 1 };
    h.useTool(toolOrThrow('measure-angle'));
    for (const w of [W(1, 0), W(0, 0), W(0, 1)]) h.tap(w);
    expect(measureOf(h, h.lastConstructed()).text).toBe('90.0°');
    h.docs = { angleUnit: 'rad', decimals: 3 };
    h.useTool(toolOrThrow('measure-angle'));
    for (const w of [W(1, 0), W(0, 0), W(0, 1)]) h.tap(w);
    expect(measureOf(h, h.lastConstructed()).text).toBe('1.571');
  });

  it('比值：分子在前、分母在后，反了就是倒数（槽位顺序即语义）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    const A = h.lastConstructed();
    h.tap(W(3, 0));
    const B = h.lastConstructed();
    h.tap(W(0, 4));
    const C = h.lastConstructed();
    const S1 = addSeg(h, A, B);
    const S2 = addSeg(h, A, C);
    // 两个文本锚点相距 3 个单位（大于文本框半径），免得一次点击命中两个度量
    const m1 = expectOk(
      h.scene.add({ type: ObjType.MEASURE_LENGTH, value: { decimals: 2, anchor: P(1, 2) } }, [S1])
    ).id;
    const m2 = expectOk(
      h.scene.add({ type: ObjType.MEASURE_LENGTH, value: { decimals: 2, anchor: P(4, 2) } }, [S2])
    ).id;

    h.useTool(toolOrThrow('measure-ratio'));
    h.tap(W(1, 2));
    expect(constructOf(h.tap(W(4, 2)))[0]!.parents).toEqual([m1, m2]);
    expectNear(measureOf(h, h.lastConstructed()).values[0]!, 3 / 4, 10);

    h.useTool(toolOrThrow('measure-ratio'));
    h.tap(W(4, 2));
    expect(constructOf(h.tap(W(1, 2)))[0]!.parents).toEqual([m2, m1]);
    expectNear(measureOf(h, h.lastConstructed()).values[0]!, 4 / 3, 10);
  });
});

/* ------------------------------------------------------------------ 变换 */

describe('变换工具：parents 布局 [源, ...操作数]（ARCHITECTURE 7.5）', () => {
  it('平移需要一个向量对象：线段同形但不能当位移', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    const A = h.lastConstructed();
    h.tap(W(2, 1));
    const B = h.lastConstructed();
    h.tap(W(5, 0));
    const C = h.lastConstructed();
    h.tap(W(8, 1));
    const D = h.lastConstructed();
    addSeg(h, A, B);
    const vec = expectOk(h.scene.add(noParams(ObjType.VECTOR), [C, D])).id;

    h.useTool(toolOrThrow('translate'));
    h.tap(W(0, 0));
    expect(h.machine.slotIds).toEqual([A]);
    const refused = h.tap(W(1, 0.5));
    expect(refused.slots).toEqual([A]);
    expect(refused.status).toContain('向量');
    const r = constructOf(h.tap(W(6, 1 / 3)))[0]!;
    expect(r.parents).toEqual([A, vec]);
    expect(r.type).toBe(ObjType.TRANSFORM_IMAGE);
    // 位移 = 向量的 b−a = (3,1)，不是终点的世界坐标
    expectNear(at(h, h.lastConstructed()).x, 3);
    expectNear(at(h, h.lastConstructed()).y, 1);
  });

  it('反射：中心对称取点、轴对称取线类，两种都进同一个 mirror 槽', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(2, 3));
    const A = h.lastConstructed();
    h.tap(W(0, 0));
    const O = h.lastConstructed();
    h.useTool(toolOrThrow('reflect'));
    h.tap(W(2, 3));
    expect(constructOf(h.tap(W(0, 0)))[0]!.parents).toEqual([A, O]);
    expectNear(at(h, h.lastConstructed()).x, -2);
    expectNear(at(h, h.lastConstructed()).y, -3);

    const E = addFree(h, 4, 0);
    const axis = expectOk(h.scene.add(noParams(ObjType.LINE), [O, E])).id;
    h.useTool(toolOrThrow('reflect'));
    h.tap(W(2, 3));
    expect(constructOf(h.tap(W(2, 0)))[0]!.parents).toEqual([A, axis]);
    expectNear(at(h, h.lastConstructed()).x, 2);
    expectNear(at(h, h.lastConstructed()).y, -3);
  });

  it('旋转要三个槽：源、角度、中心，少一个都不提交', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    const A = addFree(h, 1, 1);
    const O = addFree(h, 0, 0);
    const side1 = addFree(h, 2, 0);
    const side2 = addFree(h, 0, 2);
    const ang = expectOk(
      h.scene.add(
        { type: ObjType.MEASURE_ANGLE, value: { decimals: 2, anchor: P(8, 8), angleUnit: 'deg', fullCircle: false } },
        [side1, O, side2]
      )
    ).id;
    h.useTool(toolOrThrow('rotate'));
    h.tap(W(1, 1));
    expect(h.machine.slotIds).toEqual([A]);
    h.tap(W(8, 8));
    expect(h.machine.slotIds).toEqual([A, ang]);
    const r = constructOf(h.tap(W(0, 0)))[0]!;
    expect(r.parents).toEqual([A, ang, O]);
    expect(h.lastError).toBeNull();
    // 90° 逆时针：(1,1) → (−1,1)
    expectNear(at(h, h.lastConstructed()).x, -1, 1e-9);
    expectNear(at(h, h.lastConstructed()).y, 1, 1e-9);
  });
});

/* ------------------------------------------------------------------ 轨迹 */

describe('轨迹工具：驱动者必须是路径上的点，被追踪者必须依赖它（2.7）', () => {
  it('自由点不能当驱动者，槽位直接拒', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    h.useTool(toolOrThrow('locus'));
    const r = h.tap(W(0, 0));
    expect(r.slots).toHaveLength(0);
    expect(r.cursor).toBe('not-allowed');
    // 拒收理由要说清「要去路径上作点」，而不是含糊的「点不能作驱动点」
    expect(r.status).toContain('路径');
  });

  it('合法的一对参数构造出 LOCUS，采样由内核在依赖图上完成', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    const A = h.lastConstructed();
    h.tap(W(4, 0));
    const B = h.lastConstructed();
    addSeg(h, A, B);
    h.tap(W(2, 0));
    const driver = h.lastConstructed();
    expect(h.scene.node(driver)!.params.type).toBe(ObjType.POINT_ON_PATH);
    const traced = expectOk(h.scene.add(noParams(ObjType.MIDPOINT), [driver, A])).id;

    h.useTool(toolOrThrow('locus'));
    h.tap(W(2, 0));
    expect(h.machine.slotIds).toEqual([driver]);
    const r = constructOf(h.tap(W(1, 0)))[0]!;
    expect(r.parents).toEqual([driver, traced]);
    expect(h.lastError).toBeNull();
    expect(h.geomOf(h.lastConstructed()).kind).toBe('locus');
  });

  it('被追踪者不依赖驱动者时：intent 照发，内核报 locus_traced_independent', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    h.tap(W(4, 0));
    addSeg(h, 1, 2);
    h.tap(W(2, 0));
    const independent = addFree(h, 6, 6);
    h.useTool(toolOrThrow('locus'));
    h.tap(W(2, 0));
    constructOf(h.tap(W(6, 6)));
    expect(h.lastError).toContain('invalid_input');
    expect(h.lastError).toContain('locus_traced_independent');
    expect(h.scene.node(independent)!.state).toBe('valid');
  });

  it('轨迹不做画布预览：采样要走依赖图，宁可不画也不画近似曲线（2.7 的代价）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    h.tap(W(4, 0));
    addSeg(h, 1, 2);
    h.tap(W(2, 0));
    const driver = h.lastConstructed();
    expectOk(h.scene.add(noParams(ObjType.MIDPOINT), [driver, 1]));
    h.useTool(toolOrThrow('locus'));
    h.tap(W(2, 0));
    expect(h.moveTo(W(1, 0)).preview).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ 拖动 */

describe('拖动：live 与 end 两种 intent（禁止事项 3）', () => {
  it('每帧一条 liveMove，松手一条 endMove，from 是按下那一刻的位置', () => {
    const h = new Harness(toolOrThrow('select'));
    h.snap = NO_SNAP;
    const A = addFree(h, 0, 0);
    const B = addFree(h, 4, 0);
    const S = addSeg(h, A, B);
    h.drag(W(0, 0), W(1, 2));
    expect(h.sentIntents.filter((i) => i.kind === 'liveMove')).toHaveLength(1);
    const ends = h.sentIntents.filter((i) => i.kind === 'endMove');
    expect(ends).toHaveLength(1);
    const end = ends[0] as Extract<ToolIntent, { kind: 'endMove' }>;
    expect(end.id).toBe(A);
    expect(end.from).toEqual({ x: 0, y: 0 });
    expect(end.to).toEqual({ x: 1, y: 2 });
    // 线段没有被直接拖动，只是跟着它的父点走：A 端到了新位置，B 端留在原处
    const g = h.geomOf(S);
    if (g.kind !== 'segment') throw new Error('线段不再是线段');
    expectNear(g.a.x, 1);
    expectNear(g.a.y, 2);
    expectNear(g.b.x, 4);
  });

  it('拖动自由点时子树跟着走（验收 1 的交互形式）', () => {
    const h = new Harness(toolOrThrow('select'));
    h.snap = NO_SNAP;
    const A = addFree(h, 0, 0);
    const B = addFree(h, 4, 0);
    const M = expectOk(h.scene.add(noParams(ObjType.MIDPOINT), [A, B])).id;
    h.drag(W(0, 0), W(2, 0));
    expectNear(h.pointOf(M).x, 3);
    expectNear(h.pointOf(M).y, 0);
  });

  it('Shift 加选后整组拖动：两个点一起平移，彼此距离不变（2.12）', () => {
    const h = new Harness(toolOrThrow('select'));
    h.snap = NO_SNAP;
    const O = addFree(h, 4, 0);
    const R = addFree(h, 7, 0);
    const C = addCircle(h, O, R);
    h.tap(W(4, 0));
    h.tap(W(7, 0), { shift: true });
    // 「加选」的 intent 只带被点的那一个 id：把整个当前选择集交给 `toggle` 会把先选中的抹掉，
    // 组拖于是退化成单点拖动。圆的半径被改成 5 —— 浏览器验收 2 第一次就撞在这上面
    expect(h.selection).toEqual([O, R]);
    h.drag(W(4, 0), W(12, 0));
    // 按下整组里的一个点不许把选择塌成那一个：塌了之后「拖的组」与「选着的组」就是两套账，
    // 第二次拖动（接着拖同一个圆心）只会拖走圆心，圆的半径当场被改坏
    expect(h.selection).toEqual([O, R]);
    expectNear(at(h, O).x, 12);
    expectNear(at(h, R).x, 15);
    const g = h.geomOf(C);
    if (g.kind !== 'circle') throw new Error('圆不再是圆');
    expectNear(g.r, 3);
  });

  it('按下即松开（没有 move）不产生拖动条目', () => {
    const h = new Harness(toolOrThrow('select'));
    h.snap = NO_SNAP;
    addFree(h, 0, 0);
    h.tap(W(0, 0));
    expect(h.sentIntents.filter((i) => i.kind === 'endMove' || i.kind === 'liveMove')).toHaveLength(0);
    expect(h.selection).toEqual([1]);
  });

  it('构造对象不可拖动：只选中，并提示去拖它的父点（2.12「拖动自由对象」）', () => {
    const h = new Harness(toolOrThrow('select'));
    h.snap = NO_SNAP;
    const A = addFree(h, 0, 0);
    const B = addFree(h, 4, 0);
    const S = addSeg(h, A, B);
    const down = h.down(W(2, 0));
    expect(down.status).toContain('父点');
    expect(h.selection).toEqual([S]);
    h.moveTo(W(2, 3));
    const r = h.up(W(2, 3));
    expect(h.sentIntents.filter((i) => i.kind === 'liveMove' || i.kind === 'endMove')).toHaveLength(0);
    expect(r.intents).toHaveLength(0);
    expectNear(h.pointOf(A).x, 0);
  });

  it('锁定的对象点不到：按下等于点在空白处起框，选不上更拖不动（2.12）', () => {
    const h = new Harness(toolOrThrow('select'));
    h.snap = NO_SNAP;
    const A = addFree(h, 0, 0);
    h.lock(A);
    const down = h.down(W(0, 0));
    // 「不可选中」只住在命中测试一处（`hit.ts` 把锁定对象剔出命中表），
    // 所以状态机里没有第二条锁定分支，落到「空白处起框」这条路上
    expect(h.machine.currentPhase).toBe('boxSelect');
    expect(down.intents).toHaveLength(0);
    h.moveTo(W(2, 0));
    const up = h.up(W(2, 0));
    expect((up.intents[0] as Extract<ToolIntent, { kind: 'select' }>).ids).toEqual([]);
    expect(h.selection).toEqual([]);
    expect(h.sentIntents.filter((i) => i.kind === 'liveMove' || i.kind === 'endMove')).toHaveLength(0);
  });

  it('路径上的点沿路径滑动，不会跑出宿主（2.1）', () => {
    const h = new Harness(toolOrThrow('select'));
    h.snap = NO_SNAP;
    const A = addFree(h, 0, 0);
    const B = addFree(h, 4, 0);
    const S = addSeg(h, A, B);
    const Pt = expectOk(h.scene.add({ type: ObjType.POINT_ON_PATH, value: { t: 0.5 } }, [S])).id;
    h.drag(W(2, 0), W(9, 5));
    const slides = h.sentIntents.filter((i) => i.kind === 'liveSlide' || i.kind === 'endSlide');
    expect(slides.length).toBeGreaterThan(0);
    expect(h.sentIntents.some((i) => i.kind === 'liveMove' || i.kind === 'endMove')).toBe(false);
    expectNear(h.pointOf(Pt).x, 4);
    expectNear(h.pointOf(Pt).y, 0);
    expect(residual(h.geomOf(S), h.pointOf(Pt))).toBeLessThan(1e-9);
  });

  it('整组拖动：选中两个点时拖一个，另一个跟着同位移（2.12）', () => {
    const h = new Harness(toolOrThrow('select'));
    h.snap = NO_SNAP;
    const A = addFree(h, 0, 0);
    const B = addFree(h, 2, 1);
    h.selection = [A, B];
    h.drag(W(0, 0), W(1, -1));
    expectNear(h.pointOf(A).x, 1);
    expectNear(h.pointOf(A).y, -1);
    expectNear(h.pointOf(B).x, 3);
    expectNear(h.pointOf(B).y, 0);
    expect(h.sentIntents.filter((i) => i.kind === 'endMove')).toHaveLength(2);
  });

  it('组里混入构造对象时只拖能拖的点，线段跟着父点走（2.12）', () => {
    const h = new Harness(toolOrThrow('select'));
    h.snap = NO_SNAP;
    const A = addFree(h, 0, 0);
    const B = addFree(h, 2, 1);
    const S = addSeg(h, A, B);
    h.selection = [A, S];
    h.drag(W(0, 0), W(1, 1));
    expectNear(h.pointOf(A).x, 1);
    expectNear(h.pointOf(A).y, 1);
    expectNear(h.pointOf(B).x, 2);
    expect(h.sentIntents.filter((i) => i.kind === 'endMove')).toHaveLength(1);
  });

  it('拖动中的吸附让点正好落到另一个点上（4.3 的吸附指示在拖动中有效）', () => {
    const h = new Harness(toolOrThrow('select'));
    h.snap = SNAP_OBJECT;
    const A = addFree(h, 0, 0);
    addFree(h, 5, 2);
    h.drag(W(0, 0), W(5.03, 2.02));
    expectNear(h.pointOf(A).x, 5, 1e-9);
    expectNear(h.pointOf(A).y, 2, 1e-9);
  });

  it('被拖的点自己不作吸附候选：否则一动就被吸回原位（4.3）', () => {
    const h = new Harness(toolOrThrow('select'));
    h.snap = SNAP_OBJECT;
    const A = addFree(h, 0, 0);
    addFree(h, 4, 0);
    h.drag(W(0, 0), W(0.05, 0));
    expectNear(h.pointOf(A).x, 0.05, 1e-9);
  });
});

/* ------------------------------------------------------------------ 框选 */

describe('框选：方向决定含入与相交（2.12，裁决 #71）', () => {
  /** small 整个进框；big 横跨框的左边界——两种框的答案必须不同 */
  function seed(): { h: Harness; a1: number; b1: number; small: number; a2: number; b2: number; big: number } {
    const h = new Harness(toolOrThrow('select'));
    h.snap = NO_SNAP;
    const a1 = addFree(h, 1, 1);
    const b1 = addFree(h, 2, 1);
    const small = addSeg(h, a1, b1);
    const a2 = addFree(h, -3, 2);
    const b2 = addFree(h, 8, 2);
    const big = addSeg(h, a2, b2);
    return { h, a1, b1, small, a2, b2, big };
  }

  it('从左往右 = 含入框：只有整个进框的对象被选中', () => {
    const { h, a1, b1, small, big, a2, b2 } = seed();
    h.drag(W(-1, 0), W(4, 3));
    expect(h.selection).toEqual([a1, b1, small]);
    expect(h.selection).not.toEqual(expect.arrayContaining([big, a2, b2]));
  });

  it('从右往左 = 交叉框：碰到即选中', () => {
    const { h, a1, b1, small, a2, b2, big } = seed();
    h.drag(W(4, 3), W(-1, 0));
    expect(h.selection).toEqual([a1, b1, small, big]);
    expect(h.selection).not.toEqual(expect.arrayContaining([a2, b2]));
  });

  it('Shift 框选是往当前选择里加，不是替换', () => {
    const { h, small, a2, b2, big } = seed();
    h.selection = [small];
    h.drag(W(9, 2.5), W(-4, 1.5), { shift: true });
    expect(h.selection).toEqual([small, a2, b2, big].sort((p, q) => p - q));
  });

  it('锁定的对象进不了选择集（2.12）', () => {
    const { h, a1, b1, small } = seed();
    h.lock(small);
    h.drag(W(-1, 0), W(4, 3));
    expect(h.selection).toEqual([a1, b1]);
  });

  it('空白处单击（框没面积）不误选任何东西', () => {
    const { h } = seed();
    h.tap(W(-5, -5));
    expect(h.selection).toEqual([]);
  });

  it('无界的直线与射线：含入框装不下它们，交叉框碰到就选', () => {
    const h = new Harness(toolOrThrow('select'));
    h.snap = NO_SNAP;
    const a = addFree(h, 0, 0);
    const b = addFree(h, 1, 0);
    const L = expectOk(h.scene.add(noParams(ObjType.LINE), [a, b])).id;
    h.drag(W(-1, -1), W(2, 1));
    expect(h.selection).toEqual([a, b]);
    h.drag(W(2, 1), W(-1, -1));
    expect(h.selection).toEqual([a, b, L]);
  });

  it('框选过程中每帧都给出橡皮筋带，方向翻转时 crossing 跟着翻（4.3 的实时反馈）', () => {
    const h = new Harness(toolOrThrow('select'));
    h.snap = NO_SNAP;
    addFree(h, 0, 0);
    const down = h.down(W(-1, -1));
    expect(down.box).not.toBeNull();
    expect(down.box!.crossing).toBe(false);
    expect(down.box!.aPx).toEqual(h.px(W(-1, -1)));
    const wide = h.moveTo(W(-3, 2));
    expect(wide.box!.crossing).toBe(true);
    expect(wide.box!.aPx).toEqual(down.box!.aPx);
    h.up(W(-3, 2));
    expect(h.machine.currentPhase).toBe('idle');
  });
});

/* -------------------------------------------------------------- 视图与平移 */

describe('平移、缩放与临时抓手（4.6 / 4.3）', () => {
  it('Space 按住时任何工具都先平移，且不构造任何东西', () => {
    const h = new Harness(toolOrThrow('segment'));
    h.snap = NO_SNAP;
    h.spaceDown = true;
    const down = h.down(W(0, 0));
    expect(down.intents).toHaveLength(0);
    expect(down.cursor).toBe('grabbing');
    expect(h.machine.currentPhase).toBe('pan');
    h.up(W(0, 0));
    expect(h.scene.idsInDepOrder()).toHaveLength(0);
    expect(h.machine.currentPhase).toBe('idle');
  });

  it('抓手工具：左键按下即进入平移，松手结束，不构造任何对象', () => {
    const h = new Harness(toolOrThrow('hand'));
    const before = h.vp.origin;
    const startPx = h.px(W(4, 4));
    const down = h.down(W(4, 4), { button: 'left' });
    expect(down.cursor).toBe('grabbing');
    expect(h.machine.currentPhase).toBe('pan');
    h.movePx({ x: startPx.x + 40, y: startPx.y - 40 }, { button: 'none' });
    expectNear(h.vp.origin.x, before.x - 1);
    expectNear(h.vp.origin.y, before.y - 1);
    h.up(W(5, 5), { button: 'left' });
    expect(h.machine.currentPhase).toBe('idle');
    expect(h.scene.idsInDepOrder()).toHaveLength(0);
  });

  it('中键拖动改视口，origin 按屏幕位移的反方向走（7.1 的平移语义）', () => {
    const h = new Harness(toolOrThrow('point'));
    const before = h.vp.origin;
    h.middleDrag(W(4, 4), W(5, 5));
    // 指针在屏幕上走了 (+40, −40)px：内容跟指针走，origin 反向走 1 个单位
    expectNear(h.vp.origin.x, before.x - 1);
    expectNear(h.vp.origin.y, before.y - 1);
    expect(h.sentIntents).toHaveLength(0);
    expect(h.machine.currentPhase).toBe('idle');
  });

  it('平移以按下那一刻的视口为锚：外壳中途改缩放也不漂（锚点式，不是逐帧累加）', () => {
    const h = new Harness(toolOrThrow('point'));
    const before = h.vp.origin;
    const startPx = h.px(W(4, 4));
    h.down(W(4, 4), { button: 'middle' });
    h.vp = { ...h.vp, scale: 80 };
    // 指针只走了 40 屏幕像素：按**锚点视口**的 40px/单位换算成 1 个世界单位，与中途改成的 80 无关
    h.movePx({ x: startPx.x + 40, y: startPx.y - 40 }, { button: 'none' });
    expectNear(h.vp.origin.x, before.x - 1);
    expectNear(h.vp.origin.y, before.y - 1);
    // 同一个屏幕位置的重复 move 不再推第二次：视口是锚点 + 总位移的函数，不是增量累加
    const again = h.movePx({ x: startPx.x + 40, y: startPx.y - 40 }, { button: 'none' });
    expect(again.changed).toBe(false);
    expectNear(h.vp.origin.x, before.x - 1);
  });

  it('滚轮缩放保持锚点下的世界点不动（4.6 的 Ctrl+= 同理）', () => {
    const h = new Harness(toolOrThrow('select'));
    const anchor = W(2, 1);
    const px = h.px(anchor);
    h.wheel(anchor, 2);
    expectNear(h.vp.scale, 80);
    expectNear(h.px(anchor).x, px.x, 1e-6);
    expectNear(h.px(anchor).y, px.y, 1e-6);
  });

  it('滚轮的平移分量直接改 origin，不动缩放（触控板双指平移）', () => {
    const h = new Harness(toolOrThrow('select'));
    const before = h.vp;
    expect(h.wheelPx({ x: 0, y: 0 }, 1, { x: 20, y: -20 }).changed).toBe(true);
    expectNear(h.vp.scale, before.scale);
    expectNear(h.vp.origin.x, before.origin.x - 0.5);
    expectNear(h.vp.origin.y, before.origin.y - 0.5);
  });

  it('缩放撞到边界时 changed 为 false（不因为「滚了一下」就重绘整帧）', () => {
    const h = new Harness(toolOrThrow('select'));
    for (let i = 0; i < 40; i++) h.wheel(W(0, 0), 2);
    expect(h.wheel(W(0, 0), 2).changed).toBe(false);
    expectNear(h.vp.scale, 1e5, 1);
  });
});

/* ---------------------------------------------------------------- 生命周期 */

describe('工具切换与面板要读的字段', () => {
  it('切工具丢掉没画完的构造（4.1 允许随时切换的代价就在这）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    const A = h.lastConstructed();
    h.useTool(toolOrThrow('segment'));
    h.tap(W(0, 0));
    expect(h.machine.slotIds).toEqual([A]);
    h.useTool(toolOrThrow('circle-3p'));
    expect(h.machine.slotIds).toHaveLength(0);
    expect(h.machine.currentPhase).toBe('idle');
  });

  it('expectedParams 标出「现在缺哪个槽」，构造菜单的高亮与灰化靠它（4.3）', () => {
    const h = new Harness(toolOrThrow('perpendicular'));
    expect(h.machine.expectedParams().map((s) => s.expected)).toEqual([true, false]);
    expect(h.machine.expectedParams().map((s) => s.kind)).toEqual(['point', 'line']);
  });

  it('光标随悬停目标变化：空处 crosshair、合法目标 pointer、看得见但不能用的目标 not-allowed（4.3）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    const A = h.lastConstructed();
    h.tap(W(4, 0));
    addSeg(h, A, h.lastConstructed());
    h.useTool(toolOrThrow('segment'));
    expect(h.moveTo(W(6, 6)).cursor).toBe('crosshair');
    expect(h.moveTo(W(0, 0)).cursor).toBe('pointer');
    expect(h.moveTo(W(2, 0)).cursor).toBe('not-allowed');
  });

  it('changed 只在真的有视觉变化时为 true（7.3 的每帧预算从这里省）', () => {
    const h = new Harness(toolOrThrow('select'));
    h.snap = NO_SNAP;
    addFree(h, 0, 0);
    expect(h.moveTo(W(0, 0)).changed).toBe(true);
    expect(h.moveTo(W(0, 0)).changed).toBe(false);
  });

  it('PENDING 假 id 只活在预览里：进文档的 parents 全是真实 id，隐式点以坐标过一道关', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    const A = h.lastConstructed();
    h.useTool(toolOrThrow('segment'));
    h.tap(W(0, 0));
    h.moveTo(W(4, 0));
    // 混合现场：第一格是真对象（id），第二格是空白落点（坐标）
    expect(constructOf(h.tap(W(4, 0)))[0]!.parents).toEqual([A, { x: 4, y: 0 }]);
    for (const id of h.scene.idsInDepOrder()) {
      expect(h.scene.parentsOf(id).every((p) => p >= 1), `#${id} 的父项必须是真实 id`).toBe(true);
    }
    expect(h.scene.node(h.lastConstructed())!.parents).toEqual([A, 2]);
  });

  it('预览与实际结果同源：hover 处的预览与构造出的几何同一个公式（4.3 不许两套）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    h.useTool(toolOrThrow('circle'));
    h.tap(W(0, 0));
    const preview = h.moveTo(W(3, 4)).preview;
    expect(preview).toHaveLength(1);
    const p = preview[0]!;
    h.tap(W(3, 4));
    const built = h.geomOf(h.lastConstructed());
    if (p.kind !== 'circle' || built.kind !== 'circle') throw new Error('预览与结果形态不一致');
    expectNear(built.r, p.r, 1e-9);
    expectNear(built.center.x, p.center.x);
    expectNear(built.center.y, p.center.y);
  });

  it('松手不再产生任何东西：构造发生在按下那一刻（4.3 的反应速度）', () => {
    const h = new Harness(toolOrThrow('point'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    h.useTool(toolOrThrow('segment'));
    const up = h.up(W(0, 0));
    expect(up.intents).toHaveLength(0);
    expect(up.changed).toBe(false);
  });
});

/**
 * 状态栏与撤销条目上的类型中文名（4.1「看不出这是干什么」的一种具体形态）。
 * 这条之所以要扫全枚举而不是逐个点名：漏掉一个的 symptoms 是「对象 0x81」这种十六进制编号，
 * 而编号是**只有开发者看得懂**的那种界面。加一个 `ObjType` 就必须同时给它一个名字。
 */
describe('typeLabel：全枚举都有中文名', () => {
  it('没有一个类型落到「对象 0x……」那条兜底文案上', () => {
    const names = Object.keys(ObjType).filter((k) => !/^\d+$/.test(k)) as (keyof typeof ObjType)[];
    const missing = names.filter((k) => /0x/.test(typeLabel(ObjType[k])));
    expect(missing).toEqual([]);
    expect(names.length).toBeGreaterThanOrEqual(40);
    expect(typeLabel(ObjType.PARAMETER)).toBe('参数');
  });
});

/* ------------------------------------------------------- 新建参数与滑块（2.5） */

describe('新建参数：一次点击即构造（2.5，#70 的 freePoint 通路）', () => {
  it('零签名工具在落点造出 PARAMETER，四格取默认值', () => {
    const h = new Harness(toolOrThrow('parameter'));
    h.snap = NO_SNAP;
    const r = h.tap(W(2.37, 1.62));
    const built = constructOf(r);
    expect(built).toHaveLength(1);
    expect(built[0]!.type).toBe(ObjType.PARAMETER);
    expect(built[0]!.parents).toEqual([]);
    const p = h.scene.node(h.lastConstructed())!.params;
    if (p.type !== ObjType.PARAMETER) throw new Error('构造出来的不是参数');
    expect({ ...p.value, anchor: undefined }).toEqual({ value: 1, min: -10, max: 10, step: 0.5, decimals: 2, anchor: undefined });
    expectNear(p.value.anchor.x, 2.37);
    expectNear(p.value.anchor.y, 1.62);
  });

  it('状态栏说清下一步去哪儿改这个数，而不是沿用点工具那句「已作自由点」', () => {
    const h = new Harness(toolOrThrow('parameter'));
    h.snap = NO_SNAP;
    expect(h.tap(W(1, 1)).status).toContain('已新建参数');
  });

  it('开着吸附时锚点落在格点上：摆滑块也该跟别的对象同一套落点规则（4.3）', () => {
    const h = new Harness(toolOrThrow('parameter'));
    h.snap = SNAP_GRID;
    h.tap(W(2.4, 1.6));
    const p = h.scene.node(h.lastConstructed())!.params;
    if (p.type !== ObjType.PARAMETER) throw new Error('构造出来的不是参数');
    expect(p.value.anchor).toEqual({ x: 2, y: 2 });
  });

  it('工具表里的默认值与内核的夹取口径不冲突：默认区间是 ordered 的、默认步长非负', () => {
    const h = new Harness(toolOrThrow('parameter'));
    h.snap = NO_SNAP;
    h.tap(W(0, 0));
    expect(h.geomOf(h.lastConstructed()).kind).toBe('measure');
  });
});

describe('参数滑块：拖动改的是这个数，不是这个对象（2.5）', () => {
  it('按在轨道上起拖：中间帧发 liveParam，松手发 endParam', () => {
    const h = new Harness(toolOrThrow('select'));
    const id = addParam(h, { value: 0, step: 0.5 });
    const track = trackOf(h, id);
    h.down(atScreen(h, track.x, midY(track)));
    h.moveTo(atScreen(h, track.x + SLIDER_TRACK_PX * 0.75, midY(track)));
    const live = h.sentIntents.filter((i) => i.kind === 'liveParam');
    expect(live.length).toBeGreaterThan(0);
    // 区间 [-10,10] 的 0.75 处 = 5。写进文档的是原始值，画出来的是吸附后的值，同一个数（#29）
    const last = live[live.length - 1];
    if (last?.kind !== 'liveParam') throw new Error('最后一帧不是 liveParam');
    expect(last.value).toBeCloseTo(5, 6);
    const up = h.up(atScreen(h, track.x + SLIDER_TRACK_PX * 0.75, midY(track)));
    const ended = up.intents.filter((i) => i.kind === 'endParam');
    expect(ended).toHaveLength(1);
    expect(numOf(h, id)).toBeCloseTo(5, 6);
  });

  it('拖到左端之外给的是 min，右端之外给的是 max：轨道两端就是区间两端', () => {
    const h = new Harness(toolOrThrow('select'));
    const id = addParam(h, { value: 0, min: -4, max: 6, step: 0 });
    const track = trackOf(h, id);
    h.down(atScreen(h, track.x + 10, midY(track)));
    h.moveTo(atScreen(h, track.x - 400, midY(track)));
    expect(numOf(h, id)).toBeCloseTo(-4, 6);
    h.moveTo(atScreen(h, track.x + SLIDER_TRACK_PX + 400, midY(track)));
    expect(numOf(h, id)).toBeCloseTo(6, 6);
  });

  it('按下即松开不留下拖动 intent：那是一次选中（禁止事项 3 的另一半）', () => {
    const h = new Harness(toolOrThrow('select'));
    const id = addParam(h, { value: 3 });
    const track = trackOf(h, id);
    h.down(atScreen(h, track.x + SLIDER_TRACK_PX / 2, midY(track)));
    const up = h.up(atScreen(h, track.x + SLIDER_TRACK_PX / 2, midY(track)));
    expect(up.intents.filter((i) => i.kind === 'endParam')).toHaveLength(0);
    expect(h.sentIntents.filter((i) => i.kind === 'liveParam' || i.kind === 'endParam')).toHaveLength(0);
    expect(numOf(h, id)).toBeCloseTo(3, 6);
    expect(h.selection).toEqual([id]);
  });

  it('改了 min/max，轨道与命中框都跟着变（区间是求值结果带出来的）', () => {
    const h = new Harness(toolOrThrow('select'));
    const id = addParam(h, { value: 0, min: 0, max: 1 });
    const before = trackOf(h, id);
    expectOk(h.scene.replaceParams(id, param({ value: 0, min: 0, max: 100, step: 0 })));
    const g = h.geomOf(id);
    if (g.kind !== 'measure') throw new Error('参数不是度量');
    expect(g.range).toEqual({ min: 0, max: 100 });
    // 轨道长度是屏幕定值（不随区间变），变的是机头在上面的位置：0 在 [0,1] 里是左端，在 [0,100] 里也是左端
    expect(before.width).toBe(SLIDER_TRACK_PX);
    h.down(atScreen(h, before.x, midY(before)));
    h.moveTo(atScreen(h, before.x + SLIDER_TRACK_PX / 2, midY(before)));
    expect(numOf(h, id)).toBeCloseTo(50, 4);
  });

  it('拖动中途不改这个对象的位置：anchor 与滑块轨道是两件事', () => {
    const h = new Harness(toolOrThrow('select'));
    const id = addParam(h, { value: 0, anchor: P(2, 3) });
    const track = trackOf(h, id);
    h.down(atScreen(h, track.x, midY(track)));
    h.moveTo(atScreen(h, track.x + SLIDER_TRACK_PX, midY(track) + 30));
    const p = h.scene.node(id)!.params;
    if (p.type !== ObjType.PARAMETER) throw new Error('参数不是参数');
    expect(p.value.anchor).toEqual({ x: 2, y: 3 });
  });

});

/* ------------------------------------------------- 对象列表（4.5 的清单入口） */

describe('对象列表点一行 = 在画布上点那个对象（4.5）', () => {
  it('中点工具：点两行点就得到中点，全程不碰画布', () => {
    const h = new Harness(toolOrThrow('midpoint'));
    const A = addFree(h, 0, 0);
    const B = addFree(h, 4, 2);
    const r1 = h.machine.useObjectFromList(h.ctx(), A);
    expect(r1).not.toBeNull();
    h.page.apply(r1!.intents);
    expect(r1!.slots).toEqual([A]);
    const r2 = h.machine.useObjectFromList(h.ctx(), B)!;
    const constructs = constructOf(r2);
    expect(constructs).toHaveLength(1);
    expect(constructs[0]!.type).toBe(ObjType.MIDPOINT);
    expect(constructs[0]!.parents).toEqual([A, B]);
    h.page.apply(r2.intents);
    const M = h.lastConstructed();
    expectNear(h.pointOf(M).x, 2);
    expectNear(h.pointOf(M).y, 1);
  });

  it('选择工具不吃这一行：返回 null，调用方照旧把这一行当选择', () => {
    const h = new Harness(toolOrThrow('select'));
    const A = addFree(h, 0, 0);
    expect(h.machine.useObjectFromList(h.ctx(), A)).toBeNull();
  });

  it('点工具也不吃：它是落点工具，没有「用某个对象」这回事', () => {
    const h = new Harness(toolOrThrow('point'));
    const A = addFree(h, 0, 0);
    expect(h.machine.useObjectFromList(h.ctx(), A)).toBeNull();
  });

  it('种类不对时拒收，文案与画布点击同源（圆工具遇到线段）', () => {
    const h = new Harness(toolOrThrow('circle'));
    const A = addFree(h, 0, 0);
    const B = addFree(h, 4, 0);
    const S = addSeg(h, A, B);
    const r = h.machine.useObjectFromList(h.ctx(), S)!;
    expect(r.slots).toEqual([]);
    expect(r.cursor).toBe('not-allowed');
    expect(r.status).toContain('不能作');
    // 同一次点击在画布上的裁决：把指针放到线段中点，两边说同一句话
    h.snap = SNAP_OBJECT;
    expect(h.down(W(2, 0)).status).toBe(r.status);
  });

  it('参数已齐时再点一行只提示按 Enter，不会偷偷多装一格', () => {
    const h = new Harness(toolOrThrow('polygon'));
    const A = addFree(h, 0, 0);
    const B = addFree(h, 4, 0);
    const C = addFree(h, 2, 3);
    const D = addFree(h, 6, 3);
    for (const id of [A, B, C]) h.page.apply(h.machine.useObjectFromList(h.ctx(), id)!.intents);
    const extra = h.machine.useObjectFromList(h.ctx(), D)!;
    expect(extra.status).toContain('按 Enter');
    expect(extra.intents).toHaveLength(0);
  });
});
