/**
 * 最小状态快照（agents.md 第 6 章第 463 条：「撤销栈需存储**受影响对象的最小状态快照**，而非整文档快照」）。
 *
 * 为什么不是「反向操作」而是「装回状态」——这是整层最要紧的一个决定：
 *
 * - 反向操作（`undo` 就是把 params 写回旧值再求值一次）看着省内存，代价是要赌求值器可逆。
 *   3.3 只保证「参数回到原值 ⇒ 几何逐位相同」，而撤销一条拖动时**别的对象也可能已经变过**，
 *   于是那个前提根本不成立；赌输的结果是撤销之后画面上有一个对象悄悄换了位置。
 * - 装回状态则把「撤销后长什么样」变成一次赋值，与求值器无关。快照里存的是 `Geometry` 的引用
 *   （内核各处都把它当不可变值），所以既不复制、也就不可能复制错。
 *
 * 「最小」靠闭包成立：一次改动只可能顺依赖边往下传，所以 `roots` 自身 + 全部后代就是全部影响面，
 * 其余对象连快照都不进。拖动一个点只花两格快照（那个点与它的孩子），而不是整页。
 */

import type { ObjectState, Page, PageState } from '../document/page';

/** 一次改动前后的同一批格子 */
export interface Snapshot {
  readonly page: PageState;
  /** 键集合 = 这次改动可能碰到的每一格。缺键 = 那一格当时没有对象（新建与删除因此在同一套机制里） */
  readonly objects: ReadonlyMap<number, ObjectState>;
}

/** 这次改动可能碰到的格子：根 + 各自的全部后代，按拓扑序 */
export function affectedIds(page: Page, roots: readonly number[]): number[] {
  return page.scene.subtreeOf(roots);
}

export function capture(page: Page, ids: readonly number[]): Snapshot {
  const objects = new Map<number, ObjectState>();
  for (const id of ids) {
    const s = page.objectState(id);
    if (s !== null) objects.set(id, s);
  }
  return { page: page.pageState(), objects };
}

/** 两个方向都要走一遍的格子：一边有另一边没有的那些，正是被建出来或被删掉的那些 */
export function touchedIds(a: Snapshot, b: Snapshot): number[] {
  const out = new Set<number>(a.objects.keys());
  for (const id of b.objects.keys()) out.add(id);
  return [...out];
}

/**
 * 装回一个快照。
 *
 * 顺序有两段，都是 `DepGraph` 的边维护决定的：
 * - **删除按逆拓扑序**：`detachNode` 只清父那一侧的 child 列表，不动孩子自己的 parent 列表，
 *   所以孩子必须先走，否则留在图里的那个孩子就指着一条没了的边（拓扑序从此算不出来）。
 * - **装回按拓扑序**：`addNode` 要求父已在图里。
 *
 * 闭包性质保证这两段永远不会撞到对方：快照里没有的对象，它的所有依赖者也必须在快照里
 * （删除是级联的），而快照里对象记录的父序就是目标状态的父序。
 */
export function install(page: Page, target: Snapshot, counterpart: Snapshot): void {
  const ids = touchedIds(target, counterpart);
  const removals = new Set(ids.filter((id) => !target.objects.has(id) && page.scene.has(id)));
  for (const id of orderFor(page, removals).reverse()) page.restoreObject(id, null);

  const inserts = ids.filter((id) => target.objects.has(id));
  for (const id of topoBySnapshot(target, inserts)) {
    const s = target.objects.get(id);
    if (s !== undefined) page.restoreObject(id, s);
  }
  page.setPageState(target.page);
}

/** 快照之间的格子顺序：与 `install` 用同一个算法，因此两段顺序一致 */
function orderFor(page: Page, ids: ReadonlySet<number>): number[] {
  return page.scene.subtreeOf([...ids]).filter((id) => ids.has(id));
}

/** 按快照里记录的父序做拓扑排序；不在本集合里的父对象早已在图里，不必等 */
function topoBySnapshot(snap: Snapshot, ids: readonly number[]): number[] {
  const pending = new Set(ids);
  const out: number[] = [];
  while (pending.size > 0) {
    const ready: number[] = [];
    for (const id of [...pending].sort((a, b) => a - b)) {
      const parents = snap.objects.get(id)?.node.parents ?? [];
      if (parents.every((p) => !pending.has(p))) ready.push(id);
    }
    // 没有任何一格就绪 = 这批快照自身有环（不该发生），按 id 序收尾而不死循环
    if (ready.length === 0) ready.push(...[...pending].sort((a, b) => a - b));
    for (const id of ready) {
      pending.delete(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * 两次快照是否等价（`commit` 用它决定「这一笔要不要进撤销栈」）。
 *
 * `params` / `geometry` / `degenerate` 比引用而不是比值：内核从不就地改这三个字段，
 * 引用相同就一定值相同（充分但不必要）——于是「把已经红色的对象再改回红色」这类空操作
 * 有可能被记成一条命令，代价是多一条按了没反应的撤销台阶，换来的是不必深比一条 2048 点的轨迹。
 * 反过来「值真变了」一定是新引用，绝不会漏。
 */
export function sameSnapshots(a: Snapshot, b: Snapshot): boolean {
  if (!samePage(a.page, b.page) || a.objects.size !== b.objects.size) return false;
  for (const [id, s] of a.objects) {
    const t = b.objects.get(id);
    if (t === undefined || !sameObject(s, t)) return false;
  }
  return true;
}

function samePage(a: PageState, b: PageState): boolean {
  return (
    a.name === b.name &&
    a.flags === b.flags &&
    a.gridMode === b.gridMode &&
    a.bgColor === b.bgColor &&
    sameDocs(a.docs, b.docs)
  );
}

function sameDocs(a: PageState['docs'], b: PageState['docs']): boolean {
  return (
    a.defaultUnit === b.defaultUnit &&
    a.angleUnit === b.angleUnit &&
    a.defaultFont === b.defaultFont &&
    a.defaultFontSize === b.defaultFontSize &&
    a.snapEnabled === b.snapEnabled &&
    a.snapToGrid === b.snapToGrid &&
    a.snapToObject === b.snapToObject &&
    a.gridSpacing === b.gridSpacing &&
    a.defaultDecimals === b.defaultDecimals
  );
}

function sameObject(a: ObjectState, b: ObjectState): boolean {
  const n1 = a.node;
  const n2 = b.node;
  return (
    n1.params === n2.params &&
    n1.geometry === n2.geometry &&
    n1.state === n2.state &&
    n1.degenerate === n2.degenerate &&
    sameIds(n1.parents, n2.parents) &&
    sameMeta(a.meta, b.meta)
  );
}

function sameMeta(a: ObjectState['meta'], b: ObjectState['meta']): boolean {
  const s1 = a.style;
  const s2 = b.style;
  return (
    a.label === b.label &&
    a.flags === b.flags &&
    a.unitOverride === b.unitOverride &&
    a.animated === b.animated &&
    a.animSpeed === b.animSpeed &&
    s1.strokeColor === s2.strokeColor &&
    s1.fillColor === s2.fillColor &&
    s1.lineWidth === s2.lineWidth &&
    s1.lineStyle === s2.lineStyle &&
    s1.pointStyle === s2.pointStyle &&
    s1.pointSize === s2.pointSize &&
    s1.fontName === s2.fontName &&
    s1.fontSize === s2.fontSize &&
    s1.fontFlags === s2.fontFlags &&
    s1.labelVisible === s2.labelVisible &&
    s1.labelOffset.x === s2.labelOffset.x &&
    s1.labelOffset.y === s2.labelOffset.y &&
    s1.zOrder === s2.zOrder
  );
}

function sameIds(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, i) => x === b[i]);
}
