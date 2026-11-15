import { describe, it, expect } from 'vitest';
import { DepGraph } from '../../src/core/graph/depGraph';

function isTopoValid(g: DepGraph, order: number[]): boolean {
  const pos = new Map(order.map((id, i) => [id, i]));
  return order.every((id) => g.parentsOf(id).every((p) => (pos.get(p) ?? Infinity) < pos.get(id)!));
}

function build(): DepGraph {
  //   1       2      （自由对象）
//    \      /
//     3(中点)
//    /   \
//   4     5
//    \   /
//     6(交点)
  const g = new DepGraph();
  g.addNode(1, []);
  g.addNode(2, []);
  g.addNode(3, [1, 2]);
  g.addNode(4, [3]);
  g.addNode(5, [3]);
  g.addNode(6, [4, 5]);
  return g;
}

describe('拓扑序', () => {
  it('链式依赖按顺序排列', () => {
    const g = new DepGraph();
    g.addNode(1, []);
    g.addNode(2, [1]);
    g.addNode(3, [2]);
    expect(g.topo()).toEqual([1, 2, 3]);
  });

  it('菱形依赖是有效拓扑序且结果确定', () => {
    const g = build();
    const order = g.topo();
    expect(order).toHaveLength(6);
    expect(isTopoValid(g, order)).toBe(true);
    expect(g.topo()).toEqual(order);
  });

  it('同层按 id 升序，保证两次运行结果一致', () => {
    const g = new DepGraph();
    g.addNode(10, []);
    g.addNode(20, []);
    g.addNode(30, [10, 20]);
    expect(g.topo()).toEqual([10, 20, 30]);
  });

  /**
   * 上面那条承诺管的是从头算那一趟；这一条管增量那一趟。
   * 差别在真实画布上是看得见的：渲染每画一笔就取一次拓扑序，于是缓存早就建立了，
   * 此后新增的无父节点走的是 `addNode` 里的局部插入。插在开头会让「对象列表」把最新那个点排在最前，
   * 而它是按依赖序出的（`panel_input.ts`），画布却按 id 叠放（`display.ts`）——两边给出的次序会反。
   */
  it('缓存建立之后新增的无父节点排在末尾，与从头算那一趟给出同一个次序', () => {
    const eager = new DepGraph();
    eager.addNode(10, []);
    eager.topo();
    eager.addNode(20, []);
    eager.topo();
    eager.addNode(30, []);
    const lazy = new DepGraph();
    lazy.addNode(10, []);
    lazy.addNode(20, []);
    lazy.addNode(30, []);
    expect(eager.topo()).toEqual(lazy.topo());
    expect(eager.topo()).toEqual([10, 20, 30]);
  });

  it('新对象在已缓存的拓扑序中局部插入，不触发整体重建', () => {
    const g = build();
    const before = g.topo();
    g.addNode(7, [2]);
    const after = g.topo();
    // 除新插入的 7 之外，既有相对次序完全不变
    expect(after.filter((id) => id !== 7)).toEqual(before);
    expect(isTopoValid(g, after)).toBe(true);
    expect(after.indexOf(7)).toBeGreaterThan(after.indexOf(2));
  });

  it('改父使缓存失效并重建为合法顺序', () => {
    const g = build();
    g.topo();
    g.setParents(4, [5]);
    const order = g.topo();
    expect(isTopoValid(g, order)).toBe(true);
    expect(order.indexOf(5)).toBeLessThan(order.indexOf(4));
  });

  it('删除叶子节点后就地修补缓存顺序', () => {
    const g = build();
    g.topo();
    g.detachNode(6);
    const order = g.topo();
    expect(order).not.toContain(6);
    expect(isTopoValid(g, order)).toBe(true);
  });

  it('detachNode 是图原语：清理自身两侧记录，下游由 Scene 级联处理', () => {
    const g = build();
    g.detachNode(3);
    expect(g.childrenOf(1)).not.toContain(3);
    expect(g.childrenOf(2)).not.toContain(3);
    // 图本身不动 4/5 的父记录，因此它们成为悬空引用——Scene.remove 保证不会走到这一步
    expect(g.parentsOf(4)).toEqual([3]);
    expect(g.has(3)).toBe(false);
  });
});

describe('结构完整性', () => {
  it('拒绝未知父对象', () => {
    const g = new DepGraph();
    const r = g.addNode(1, [99]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('unknown_parent');
    expect(g.has(1)).toBe(false);
  });

  it('拒绝重复 id', () => {
    const g = new DepGraph();
    g.addNode(1, []);
    expect(g.addNode(1, []).ok).toBe(false);
  });

  it('拒绝自依赖', () => {
    const g = new DepGraph();
    g.addNode(1, []);
    const r = g.addNode(2, [2]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('self_parent');
  });

  it('改父造成环时拒绝并保持原关系', () => {
    const g = build();
    expect(g.has(4)).toBe(true);
    const r = g.setParents(3, [6]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('cycle');
    expect(g.parentsOf(3)).toEqual([1, 2]);
    expect(isTopoValid(g, g.topo())).toBe(true);
  });

  it('改父到合法目标后 children 反向索引同步', () => {
    const g = build();
    g.setParents(4, [1]);
    expect(g.childrenOf(1)).toContain(4);
    expect(g.childrenOf(3)).not.toContain(4);
    expect(g.parentsOf(4)).toEqual([1]);
  });

  it('detachNode 清理父子两侧记录', () => {
    const g = build();
    g.detachNode(3);
    expect(g.childrenOf(1)).not.toContain(3);
    expect(g.childrenOf(2)).not.toContain(3);
    expect(g.has(3)).toBe(false);
  });
});

describe('脏子树', () => {
  it('descendantsOf 覆盖整棵下游（菱形不重复不遗漏）', () => {
    const g = build();
    expect(g.descendantsOf(1).sort((a, b) => a - b)).toEqual([3, 4, 5, 6]);
    expect(g.subtreeOf(1)).toEqual([1, 3, 4, 5, 6]);
    expect(g.descendantsOf(6)).toEqual([]);
    expect(g.subtreeOf(6)).toEqual([6]);
  });

  it('isDescendant 用于环检测', () => {
    const g = build();
    expect(g.isDescendant(6, 1)).toBe(true);
    expect(g.isDescendant(1, 6)).toBe(false);
  });

  it('ids 与 size 一致', () => {
    const g = build();
    expect(g.size).toBe(6);
    expect(g.ids().sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('parentsOf/childrenOf 返回副本，外部改动不影响图', () => {
    const g = build();
    g.parentsOf(6).push(999);
    g.childrenOf(3).push(999);
    expect(g.parentsOf(6)).toEqual([4, 5]);
    expect(g.childrenOf(3)).toEqual([4, 5]);
  });
});
