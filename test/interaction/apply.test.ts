import { describe, expect, it } from 'vitest';
import { Scene } from '../../src/core/objects/scene';
import { ObjType } from '../../src/core/objects/types';
import type { Params } from '../../src/core/objects/params';
import { applyIntent, applyIntents, type ApplyOutcome } from '../../src/interaction/apply';
import type { ConstructionParent, ToolIntent } from '../../src/interaction/intents';
import { expectOk } from '../core/helpers';
import { freePointParams, noParams } from './helpers';

/**
 * `applyIntent` 的用例（内部规范 3.1 的分界线，也是 M5 撤销栈要包住的那一处）。
 *
 * 这里不经过状态机：intent 是状态机的**输出**，本层只负责「把它落到 `Scene` 上，或者拒掉」。
 * 单独测它是因为隐式自由点（4.3 的空处落点，裁决 #73）把「一次点击 = 多个对象」变成了常态，
 * 而建点、命名、失败回滚这三件事全都在这一层，状态机里一行都没有。
 */

const construct = (type: ObjType, parents: readonly ConstructionParent[], params?: Params): ToolIntent => ({
  kind: 'construct',
  type,
  parents,
  params: params ?? noParams(type)
});

const mustFail = (r: ApplyOutcome): { reason: string } => {
  if (r.ok) throw new Error(`期望失败，实际成功（ids=${r.ids.join(',')}）`);
  return r.error;
};

const mustIds = (r: ApplyOutcome): readonly number[] => {
  if (!r.ok) throw new Error(`期望成功，实际失败（${r.error.reason}）`);
  return r.ids;
};

describe('construct：父项落进文档', () => {
  it('全是已有对象时只加一个对象，父序就是签名的顺序', () => {
    const s = new Scene();
    const a = expectOk(s.add(freePointParams(0, 0))).id;
    const b = expectOk(s.add(freePointParams(3, 0))).id;
    expect(mustIds(applyIntent(s, construct(ObjType.SEGMENT, [a, b])))).toEqual([3]);
    expect(s.parentsOf(3)).toEqual([a, b]);
    expect(s.idsInDepOrder()).toHaveLength(3);
  });

  it('坐标父项 = 先建自由点再构造：ids 连续、点可拖动、位置分毫不差', () => {
    const s = new Scene();
    expect(mustIds(applyIntent(s, construct(ObjType.SEGMENT, [{ x: 1, y: 2 }, { x: 4, y: 2 }])))).toEqual([1, 2, 3]);
    expect(s.parentsOf(3)).toEqual([1, 2]);
    const g = s.geometryOf(3);
    if (g === null || g.kind !== 'segment') throw new Error('线段没建出来');
    expect(g.a).toEqual({ x: 1, y: 2 });
    expect(g.b).toEqual({ x: 4, y: 2 });
    // 建出来的点与用户用点工具点的完全一样（2.1 的自由点）
    expect(s.node(1)!.params.type).toBe(ObjType.FREE_POINT);
    expect(s.isDraggable(1)).toBe(true);
    expect(s.isDraggable(2)).toBe(true);
  });

  it('混合现场：真对象在前、隐式点在后，父序仍按签名而不是按创建顺序', () => {
    const s = new Scene();
    const a = expectOk(s.add(freePointParams(0, 0))).id;
    expect(mustIds(applyIntent(s, construct(ObjType.SEGMENT, [a, { x: 2, y: 0 }])))).toEqual([2, 3]);
    expect(s.parentsOf(3)).toEqual([a, 2]);
  });
});

describe('construct 的失败：不留半成品', () => {
  it('两次落点重合 → 隐式点与那条退化线段一起回滚，文档回到点击之前', () => {
    const s = new Scene();
    const e = mustFail(applyIntent(s, construct(ObjType.SEGMENT, [{ x: 1, y: 1 }, { x: 1, y: 1 }])));
    expect(e.reason).toBe('coincident');
    expect(s.idsInDepOrder()).toHaveLength(0);
  });

  it('父项全是已有对象时没有可回滚的东西：invalid 节点按 3.3 留下，原因照样报出去', () => {
    const s = new Scene();
    const a = expectOk(s.add(freePointParams(1, 1))).id;
    const b = expectOk(s.add(freePointParams(1, 1))).id;
    const e = mustFail(applyIntent(s, construct(ObjType.SEGMENT, [a, b])));
    expect(e.reason).toBe('coincident');
    // 与上一条的区别是刻意的：这两个点是用户原本就有的，退化对象留着（看得见、能恢复、后代冻结）
    expect(s.idsInDepOrder()).toHaveLength(3);
    expect(s.node(3)!.state).toBe('invalid');
    expect(s.invalidIds()).toEqual([3]);
  });

  it('求值不失败但参数取不出对象（半径为 0 的圆）也走同一条回滚路径', () => {
    const s = new Scene();
    const e = mustFail(applyIntent(s, construct(ObjType.CIRCLE_CP, [{ x: 0, y: 0 }, { x: 0, y: 0 }])));
    expect(e.reason).toBe('zero_radius');
    expect(s.idsInDepOrder()).toHaveLength(0);
  });

  it('失败时不抛异常（第 12 章：求值期禁止用异常表达退化）', () => {
    const s = new Scene();
    expect(() => applyIntent(s, construct(ObjType.SEGMENT, [{ x: 0, y: 0 }, { x: 0, y: 0 }]))).not.toThrow();
  });
});

describe('其余 intent', () => {
  it('select 不动文档：选择集是外壳的账（4.2 的偏好与数据分离）', () => {
    const s = new Scene();
    const a = expectOk(s.add(freePointParams(0, 0))).id;
    const r = applyIntent(s, { kind: 'select', ids: [a], mode: 'replace' });
    expect(mustIds(r)).toEqual([]);
    expect(s.idsInDepOrder()).toEqual([a]);
  });

  it('liveMove 与 endMove 落到同一个位置是幂等的：松手再落一次不会挪两次', () => {
    const s = new Scene();
    const a = expectOk(s.add(freePointParams(0, 0))).id;
    applyIntent(s, { kind: 'liveMove', id: a, to: { x: 2, y: 1 } });
    applyIntent(s, { kind: 'endMove', id: a, from: { x: 0, y: 0 }, to: { x: 2, y: 1 } });
    expect(s.node(a)!.params).toEqual(freePointParams(2, 1));
  });

  /**
   * 滑块改的是 params 里那一格，不是几何：`liveParam` 与 `endParam` 落的是同一个 `withParamField`，
   * 于是属性面板与画布拖动天然共用一条写入口（#29——这一层不许先夹一遍，夹取与吸附住在求值里）。
   */
  it('liveParam 写的是原样的那个数：越界与步长都留给求值', () => {
    const s = new Scene();
    const id = expectOk(s.add({ type: ObjType.PARAMETER, value: { value: 1, min: 0, max: 10, step: 0.5, decimals: 1, anchor: { x: 1, y: 1 } } } as Params)).id;
    // 3.4 不在这里：落到文档里的就是 3.4，屏幕上显示的才是 3.5。两处各算一遍就有两个真值
    applyIntent(s, { kind: 'liveParam', id, value: 3.4 });
    expect((s.node(id)!.params.value as { value: number }).value).toBe(3.4);
    const g = s.geometryOf(id);
    if (g === null || g.kind !== 'measure') throw new Error('参数求值结果不是度量');
    expect(g.values[0]).toBeCloseTo(3.5, 10);
  });

  it('liveParam 与 endParam 落到同一个值是幂等的：松手再落一次不会写两遍', () => {
    const s = new Scene();
    const id = expectOk(s.add({ type: ObjType.PARAMETER, value: { value: 1, min: 0, max: 10, step: 0, decimals: 2, anchor: { x: 1, y: 1 } } } as Params)).id;
    applyIntent(s, { kind: 'liveParam', id, value: 7 });
    const after = applyIntent(s, { kind: 'endParam', id, from: 1, value: 7 });
    expect(mustIds(after)).toEqual([id]);
    expect((s.node(id)!.params.value as { value: number }).value).toBe(7);
  });

  it('滑块意图的目标不在了（撤销掉了那一格、或换了页）：这一条什么都不做，而不是让整批失败', () => {
    const s = new Scene();
    const a = expectOk(s.add(freePointParams(0, 0))).id;
    // 命中的是一个点而不是参数 ⇒ 不是「一条要报错的坏意图」，是「这条意图与这个对象无关」。
    // 报错会让 `applyIntents` 在同一批的后续意图前停下，而同一批里可能还有真正该落的那一条
    expect(mustIds(applyIntent(s, { kind: 'liveParam', id: a, value: 2 }))).toEqual([]);
    expect(mustIds(applyIntent(s, { kind: 'liveParam', id: 99, value: 2 }))).toEqual([]);
    expect(s.node(a)!.params).toEqual(freePointParams(0, 0));
  });

  it('拖动一个不存在的对象：报 invalid_input，不抛', () => {
    const s = new Scene();
    expect(mustFail(applyIntent(s, { kind: 'liveMove', id: 99, to: { x: 0, y: 0 } })).reason).toBe('invalid_input');
    expect(() => applyIntent(s, { kind: 'endSlide', id: 99, from: { x: 0, y: 0 }, to: { x: 1, y: 1 } })).not.toThrow();
  });
});

describe('applyIntents', () => {
  it('按顺序应用并汇总 id', () => {
    const s = new Scene();
    const r = applyIntents(s, [
      { kind: 'construct', type: ObjType.FREE_POINT, parents: [], params: freePointParams(0, 0) },
      { kind: 'construct', type: ObjType.FREE_POINT, parents: [], params: freePointParams(3, 0) },
      construct(ObjType.SEGMENT, [{ x: 1, y: 2 }, { x: 4, y: 2 }])
    ]);
    expect(mustIds(r)).toEqual([1, 2, 3, 4, 5]);
  });

  it('同一批共享隐式父点：n 等分不会为每个对象各造一份重复的点', () => {
    const s = new Scene();
    const a = { x: 0, y: 0 };
    const b = { x: 4, y: 0 };
    const r = applyIntents(s, [construct(ObjType.SEGMENT, [a, b]), construct(ObjType.SEGMENT, [a, b])]);
    expect(mustIds(r)).toEqual([1, 2, 3, 4]);
    expect(s.parentsOf(3)).toEqual([1, 2]);
    expect(s.parentsOf(4)).toEqual([1, 2]);
  });

  it('中途失败就停下并报第一个错误；已经落进文档的部分留给 M5 的命令层整批回滚', () => {
    const s = new Scene();
    const r = applyIntents(s, [
      { kind: 'construct', type: ObjType.FREE_POINT, parents: [], params: freePointParams(0, 0) },
      construct(ObjType.SEGMENT, [{ x: 1, y: 1 }, { x: 1, y: 1 }])
    ]);
    expect(mustFail(r).reason).toBe('coincident');
    // 单条 construct 自己的隐式点已经回滚干净了；这里留下的是**前一条** intent 的成果
    expect(s.idsInDepOrder()).toEqual([1]);
  });
});
