import { describe, expect, it } from 'vitest';
import { geometryEquals } from '../../src/core/geometry/geometry';
import type { Params } from '../../src/core/objects/params';
import { ObjType } from '../../src/core/objects/types';
import { Scene, type LoadEntry } from '../../src/core/objects/scene';

/**
 * `Scene.loadObjects`（序列化层唯一的入库通道，ARCHITECTURE 第 3 节 M3）。
 * 这里只测「对象表与依赖图的装回规则」，几何本身的正确性由 objects.test.ts 那批用例负责。
 */

const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const seg = (): Params => ({ type: ObjType.SEGMENT, value: {} });
const mid = (): Params => ({ type: ObjType.MIDPOINT, value: {} });
const circle = (): Params => ({ type: ObjType.CIRCLE_CP, value: {} });

function build(...entries: LoadEntry[]): Scene {
  const scene = new Scene();
  scene.loadObjects(entries);
  return scene;
}

const stateOf = (scene: Scene, id: number): unknown => scene.node(id)?.state;

describe('loadObjects：id 与顺序', () => {
  it('id 原样装回，parents 关系与几何都与逐 add() 一致', () => {
    const manual = new Scene();
    const a = manual.add(free(1, 2));
    const b = manual.add(free(5, 6));
    const s = manual.add(seg(), [a.ok ? a.value.id : -1, b.ok ? b.value.id : -1]);
    expect([a.ok && a.value.id, b.ok && b.value.id, s.ok && s.value.id]).toEqual([1, 2, 3]);

    const loaded = build(
      { id: 1, params: free(1, 2), parents: [] },
      { id: 2, params: free(5, 6), parents: [] },
      { id: 3, params: seg(), parents: [1, 2] }
    );
    // 只比「拓扑有效」与几何，不比两条序列的逐位相等：
    // DepGraph 的缓存序是增量插入的（无父对象插在最前），add() 与整批装回会得到两种合法序
    const order = loaded.idsInDepOrder();
    expect([...order].sort((a, b) => a - b)).toEqual([1, 2, 3]);
    for (const id of order) {
      for (const p of loaded.parentsOf(id)) expect(order.indexOf(p)).toBeLessThan(order.indexOf(id));
    }
    expect(loaded.parentsOf(3)).toEqual([1, 2]);
    expect(geometryEquals(loaded.geometryOf(3), manual.geometryOf(3))).toBe(true);
  });

  it('父对象排在后面也装得回：8.4 没规定对象必须按依赖序存放', () => {
    const scene = build(
      { id: 3, params: mid(), parents: [1, 2] },
      { id: 2, params: free(4, 0), parents: [] },
      { id: 1, params: free(0, 0), parents: [] }
    );
    expect(scene.objectCount).toBe(3);
    expect(stateOf(scene, 3)).toBe('valid');
    expect(scene.geometryOf(3)).toMatchObject({ p: { x: 2, y: 0 } });
  });

  it('nextId 抬过文件里的最大 id：此后交互构造不会撞进已占用编号段（3.2 不复用）', () => {
    const scene = build({ id: 100, params: free(0, 0), parents: [] }, { id: 7, params: free(1, 1), parents: [] });
    const added = scene.add(free(2, 2));
    expect(added.ok && added.value.id).toBe(101);
    expect(scene.lastId).toBe(101);
  });
});

describe('loadObjects：装不进去的对象', () => {
  it('重复 id：后到的被拒，先到的保留', () => {
    const scene = new Scene();
    const out = scene.loadObjects([
      { id: 5, params: free(0, 0), parents: [] },
      { id: 5, params: free(9, 9), parents: [] }
    ]);
    expect(out.rejected).toEqual([{ id: 5, why: 'duplicate_id' }]);
    expect(scene.geometryOf(5)).toMatchObject({ p: { x: 0, y: 0 } });
  });

  it('非正或带小数的 id 直接拒（3.2：页内 id 从 1 起）', () => {
    const scene = new Scene();
    const out = scene.loadObjects([
      { id: 0, params: free(0, 0), parents: [] },
      { id: 1.5, params: free(0, 0), parents: [] },
      { id: -3, params: free(0, 0), parents: [] }
    ]);
    expect(out.rejected).toEqual([
      { id: 0, why: 'bad_id' },
      { id: 1.5, why: 'bad_id' },
      { id: -3, why: 'bad_id' }
    ]);
    expect(out.loaded).toEqual([]);
  });

  it('缺父的对象被拒，且依赖它的对象级联被丢（这就是「保留 foreign 字节、丢其依赖者」成立的前提）', () => {
    const scene = new Scene();
    const out = scene.loadObjects([
      { id: 1, params: free(0, 0), parents: [] },
      { id: 2, params: seg(), parents: [1, 999] },
      { id: 3, params: mid(), parents: [2] },
      { id: 4, params: free(1, 1), parents: [] }
    ]);
    expect(out.loaded).toEqual([1, 4]);
    expect(out.rejected).toEqual([
      { id: 2, why: 'unknown_parent' },
      { id: 3, why: 'unknown_parent' }
    ]);
    expect(scene.objectCount).toBe(2);
  });

  it('自环与互环各自归因，且都不入库', () => {
    const scene = new Scene();
    const out = scene.loadObjects([
      { id: 1, params: seg(), parents: [1] },
      { id: 2, params: seg(), parents: [3] },
      { id: 3, params: seg(), parents: [2] }
    ]);
    expect(out.rejected).toEqual([
      { id: 1, why: 'self_parent' },
      { id: 2, why: 'cycle' },
      { id: 3, why: 'cycle' }
    ]);
    expect(scene.objectCount).toBe(0);
  });

  it('环里混进一个正常对象：正常的那个照常入库', () => {
    const scene = new Scene();
    const out = scene.loadObjects([
      { id: 1, params: free(0, 0), parents: [] },
      { id: 2, params: seg(), parents: [3] },
      { id: 3, params: seg(), parents: [2] },
      { id: 4, params: { type: ObjType.POINT_ON_PATH, value: { t: 0.5 } }, parents: [1] }
    ]);
    expect(out.loaded).toEqual([1, 4]);
    expect(stateOf(scene, 4)).toBe('invalid');
    expect(out.rejected).toEqual([
      { id: 2, why: 'cycle' },
      { id: 3, why: 'cycle' }
    ]);
  });
});

describe('loadObjects：与「从零重算」逐位一致（3.3）', () => {
  it('载入一页混合对象，再 recomputeFromScratch：几何一字不差', () => {
    const entries: LoadEntry[] = [
      { id: 1, params: free(0, 0), parents: [] },
      { id: 2, params: free(4, 0), parents: [] },
      { id: 3, params: free(0, 3), parents: [] },
      { id: 4, params: seg(), parents: [1, 2] },
      { id: 5, params: mid(), parents: [1, 2] },
      { id: 6, params: circle(), parents: [3, 5] },
      { id: 7, params: { type: ObjType.POINT_ON_PATH, value: { t: 0.25 } }, parents: [6] },
      { id: 8, params: { type: ObjType.MEASURE_LENGTH, value: { decimals: 3, anchor: { x: 0, y: 0 } } }, parents: [4] }
    ];
    const scene = build(...entries);
    expect(scene.invalidIds()).toEqual([]);
    const before = scene.snapshot();
    scene.recomputeFromScratch();
    const after = scene.snapshot();
    for (const id of before.keys()) {
      expect(geometryEquals(before.get(id) ?? null, after.get(id) ?? null)).toBe(true);
    }
  });

  it('退化构造照样入库：求值失败是状态，不是装载失败', () => {
    const scene = build(
      { id: 1, params: free(2, 2), parents: [] },
      { id: 2, params: free(2, 2), parents: [] },
      { id: 3, params: circle(), parents: [1, 2] }
    );
    expect(scene.objectCount).toBe(3);
    expect(stateOf(scene, 3)).toBe('invalid');
    expect(scene.geometryOf(3)).toBeNull();
  });
});
