/**
 * 依赖图（agents.md 3.2）。
 * - id 由调用方分配（文档内自增、不复用），图只负责关系与排序。
 * - 拓扑序缓存 + 增量维护：新增对象只在缓存中局部插入；改父/删除使缓存失效并惰性重建。
 * - 结构错误返回 Result 而非抛异常，便于命令层原子回滚（第 6 章）。
 */

export type GraphFailKind = 'duplicate_id' | 'unknown_parent' | 'self_parent' | 'cycle';

export interface GraphFail {
  kind: GraphFailKind;
  id: number;
  detail?: Record<string, unknown>;
}

export type GraphResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: GraphFail };

function gok<T>(value: T): GraphResult<T> {
  return { ok: true, value };
}

function gerr<T>(kind: GraphFailKind, id: number, detail?: Record<string, unknown>): GraphResult<T> {
  return { ok: false, error: detail === undefined ? { kind, id } : { kind, id, detail } };
}

export class DepGraph {
  private readonly parentMap = new Map<number, number[]>();
  private readonly childMap = new Map<number, number[]>();
  /** null 表示缓存失效，需要按父子关系重建 */
  private order: number[] | null = null;

  get size(): number {
    return this.parentMap.size;
  }

  has(id: number): boolean {
    return this.parentMap.has(id);
  }

  ids(): number[] {
    return [...this.parentMap.keys()];
  }

  parentsOf(id: number): number[] {
    const p = this.parentMap.get(id);
    return p === undefined ? [] : [...p];
  }

  childrenOf(id: number): number[] {
    const c = this.childMap.get(id);
    return c === undefined ? [] : [...c];
  }

  /** 升序拓扑序；确定性由「同层取最小 id」保证 */
  topo(): number[] {
    if (this.order !== null) return [...this.order];
    const indeg = new Map<number, number>();
    for (const [id, parents] of this.parentMap) indeg.set(id, parents.length);
    const ready: number[] = [];
    for (const [id, n] of indeg) if (n === 0) ready.push(id);
    ready.sort((a, b) => a - b);
    const out: number[] = [];
    while (ready.length > 0) {
      const id = ready.shift()!;
      out.push(id);
      for (const child of this.childMap.get(id) ?? []) {
        const left = (indeg.get(child) ?? 0) - 1;
        indeg.set(child, left);
        if (left === 0) {
          ready.push(child);
          ready.sort((a, b) => a - b);
        }
      }
    }
    // 存在环时 out 少于全部节点；结构完整性由 addNode/setParents 保证，这里兜底
    this.order = out.length === this.parentMap.size ? out : [...this.parentMap.keys()].sort((a, b) => a - b);
    return [...this.order];
  }

  /** 后代集合（不含自身），按广度序 */
  descendantsOf(id: number): number[] {
    const seen = new Set<number>();
    const queue: number[] = [...(this.childMap.get(id) ?? [])];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const child of this.childMap.get(cur) ?? []) if (!seen.has(child)) queue.push(child);
    }
    return [...seen];
  }

  /** 自身 + 全部后代，即需要重算的脏集合 */
  subtreeOf(id: number): number[] {
    return [id, ...this.descendantsOf(id)];
  }

  /**
   * 一批对象的**祖先闭包**（含自身），按拓扑序返回。
   * 轨迹采样与迭代需要「只重算目标的来路」，这张表就是要走的那条路。
   */
  ancestorsOf(ids: readonly number[]): number[] {
    const seen = new Set<number>();
    const queue: number[] = [];
    for (const id of ids) {
      if (!seen.has(id)) {
        seen.add(id);
        queue.push(id);
      }
    }
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const p of this.parentMap.get(cur) ?? []) {
        if (!seen.has(p)) {
          seen.add(p);
          queue.push(p);
        }
      }
    }
    return this.topo().filter((id) => seen.has(id));
  }

  isDescendant(candidate: number, ancestor: number): boolean {
    return this.descendantsOf(ancestor).includes(candidate);
  }

  addNode(id: number, parents: readonly number[]): GraphResult<number> {
    if (this.parentMap.has(id)) return gerr('duplicate_id', id);
    if (parents.includes(id)) return gerr('self_parent', id);
    for (const p of parents) {
      if (!this.parentMap.has(p)) return gerr('unknown_parent', id, { missing: p });
    }
    this.parentMap.set(id, [...parents]);
    this.childMap.set(id, []);
    for (const p of parents) {
      const list = this.childMap.get(p);
      if (list === undefined) this.childMap.set(p, [id]);
      else if (!list.includes(id)) list.push(id);
    }
    // 增量：新节点尚无依赖者，插到其父节点中最靠后的位置之后即保持拓扑有效。
    // 没有父对象时排到**末尾**而不是开头：`topo()` 从头算那一趟承诺「同层按 id 升序」
    // （`test/core/graph.test.ts` 第 44 行），而 id 单调递增，于是追加就是那一条在增量路径上的样子。
    // 停在开头的话，缓存一建立之后每画一个新独立点都跳到显示列表最前面——画布叠放按 id 排（`display.ts`），
    // 面板列表按依赖序排，两边因此会给出两套次序。
    if (this.order !== null) {
      let at = -1;
      for (const p of parents) {
        const i = this.order.indexOf(p);
        if (i > at) at = i;
      }
      if (at < 0) at = this.order.length - 1;
      this.order.splice(at + 1, 0, id);
    }
    return gok(id);
  }

  /** 从父关系中摘除该节点；不处理依赖它的子节点（由调用方决定级联） */
  detachNode(id: number): GraphResult<number> {
    if (!this.parentMap.has(id)) return gerr('unknown_parent', id, { why: 'not_in_graph' });
    for (const p of this.parentMap.get(id) ?? []) {
      const list = this.childMap.get(p);
      if (list !== undefined) {
        const i = list.indexOf(id);
        if (i >= 0) list.splice(i, 1);
      }
    }
    this.parentMap.delete(id);
    this.childMap.delete(id);
    if (this.order !== null) {
      const i = this.order.indexOf(id);
      if (i >= 0) this.order.splice(i, 1);
    }
    return gok(id);
  }

  setParents(id: number, parents: readonly number[]): GraphResult<number> {
    if (!this.parentMap.has(id)) return gerr('unknown_parent', id, { why: 'not_in_graph' });
    if (parents.includes(id)) return gerr('self_parent', id);
    for (const p of parents) {
      if (!this.parentMap.has(p)) return gerr('unknown_parent', id, { missing: p });
      if (p === id || this.isDescendant(p, id)) return gerr('cycle', id, { wouldCycleThrough: p });
    }
    const old = this.parentMap.get(id) ?? [];
    for (const p of old) {
      const list = this.childMap.get(p);
      if (list !== undefined) {
        const i = list.indexOf(id);
        if (i >= 0) list.splice(i, 1);
      }
    }
    this.parentMap.set(id, [...parents]);
    for (const p of parents) {
      const list = this.childMap.get(p);
      if (list === undefined) this.childMap.set(p, [id]);
      else if (!list.includes(id)) list.push(id);
    }
    // 改父可能使既有排序失效，惰性重建
    this.order = null;
    return gok(id);
  }
}
