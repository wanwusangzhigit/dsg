import type { Geometry } from '../geometry/geometry';
import { clampParam, paramOf } from '../geometry/path';
import type { Vec2 } from '../geometry/vec2';
import { err, ok, type Degenerate, type Result } from '../result';
import { DepGraph, type GraphFailKind, type GraphResult } from '../graph/depGraph';
import { evaluate, NO_ENV } from './evaluate';
import type { Params, ParamsValue } from './params';
import { ObjType } from './types';

/**
 * 场景 = 对象表 + 依赖图 + 求值引擎（agents.md 3.1 的「几何内核」层）。
 * 零 UI 依赖，可被单元测试直接驱动。
 *
 * 状态机（agents.md 3.3）：
 *   valid   —— 本次求值成功，geometry 为本帧结果
 *   invalid —— 本对象求值失败，geometry **冻结为上一次有效结果**供渲染，degenerate 记录原因
 *   stale   —— 某个父对象不是 valid，本对象跳过求值并同样冻结
 * 参数重新有效时子树自动重算；因为求值是纯函数，恢复结果与从零重算逐位相等。
 */
export type ObjState = 'valid' | 'invalid' | 'stale';

export interface ObjNode {
  readonly id: number;
  /** 只能经 Scene.setParams / setParents 修改（它们负责脏标记与重算） */
  params: Params;
  parents: readonly number[];
  geometry: Geometry | null;
  state: ObjState;
  degenerate: Degenerate | null;
}

export interface AddResult {
  readonly id: number;
  readonly node: ObjNode;
}

/** 一个待装回的对象：id 与 parents 原样取自文件 */
export interface LoadEntry {
  readonly id: number;
  readonly params: Params;
  readonly parents: readonly number[];
}

/** 装不进去的对象。`why` 分开列，是因为序列化层要据此决定「丢弃并连带丢依赖者」还是「整页作废」 */
export type LoadRejectWhy = GraphFailKind | 'bad_id';

export interface LoadReject {
  readonly id: number;
  readonly why: LoadRejectWhy;
}

export interface LoadOutcome {
  /** 实际入库的 id，按依赖先后（父在前） */
  readonly loaded: readonly number[];
  readonly rejected: readonly LoadReject[];
}

/**
 * 装不进的残留对象的归因：自环 > 祖先链上有「本页没有的 id」> 纯页内成环。
 * 第三类必须与前两类分开，否则报告里的「循环引用」会盖在一个只是父对象损坏的普通对象头上；
 * 代价是要沿残留集合上溯一次，而这条链最长就是本页对象数，不会失控。
 */
function classifyLeftover(e: LoadEntry, byId: ReadonlyMap<number, LoadEntry>, graph: DepGraph): LoadRejectWhy {
  if (e.parents.includes(e.id)) return 'self_parent';
  const stack = [...e.parents];
  const walked = new Set<number>();
  while (stack.length > 0) {
    const p = stack.pop()!;
    if (walked.has(p)) continue;
    walked.add(p);
    if (graph.has(p)) continue;
    const parent = byId.get(p);
    // 没有条目 = 这个 id 因 bad_id 被拒过，或压根不在本页里：两种都是「父永远等不到」
    if (parent === undefined) return 'unknown_parent';
    if (parent.parents.includes(p)) return 'self_parent';
    stack.push(...parent.parents);
  }
  return 'cycle';
}

/**
 * 一个对象在某一时刻的**完整内核状态**（agents.md 第 6 章「受影响对象的最小状态快照」里的一格）。
 *
 * `geometry` 按引用存而不是深拷贝：求值是纯函数、`Geometry` 各处都当不可变值用（渲染层只读、
 * 命中测试只读），复制一份只会让撤销栈吃掉三倍内存而没有任何额外保证。
 * 「装回」因此逐位相等——这也正是 3.3 那条「恢复后逐位相同」在撤销路径上的同一件事。
 */
export interface NodeState {
  params: Params;
  parents: number[];
  geometry: Geometry | null;
  state: ObjState;
  degenerate: Degenerate | null;
}

/** 一次虚拟求值的覆写内容：直接给 params，或给世界坐标（路径上的点由宿主反算 t） */
export type Override = { readonly kind: 'params'; readonly params: Params } | { readonly kind: 'pos'; readonly p: Vec2 };

/**
 * 「按覆写重算子图」的通道（ARCHITECTURE.md 第 2.7 节）。
 * 轨迹与迭代都要在**不改动场景**的前提下，把某个（些）对象的位置换成采样值，
 * 再读出下游对象的几何。两者共用这一条通道，纯函数性质保持不变：
 * 结果只依赖当前依赖图与 params，因此与「从零重算」逐位一致的判据依旧成立。
 */
export interface SampleGraph {
  /** 按拓扑序返回 target 的虚拟几何；某个 target 失败不影响其他 target */
  evalVirtual(targets: readonly number[], overrides: ReadonlyMap<number, Override>): Map<number, Result<Geometry>>;
  /** 节点的构造定义与当前几何（采样要知道驱动点的宿主路径、被追踪对象的类型） */
  node(id: number): ObjNode | undefined;
  /** candidate 是否真的依赖 on（2.7 要求轨迹的被追踪者依赖驱动点、迭代的初象参与映象构造） */
  dependsOn(candidate: number, on: number): boolean;
}

/** 一次采样的走法：要遍历哪些节点、其中哪些必须重算 */
interface SamplePlan {
  readonly key: string;
  readonly order: readonly number[];
  readonly recompute: ReadonlySet<number>;
}

/** 求值时需要父对象 id/类型的类型：表达式按 id 引用（8.7），聚合对象按 id 采样（2.7） */
const NEEDS_PARENT_ENV: ReadonlySet<ObjType> = new Set([ObjType.CALCULATION, ObjType.LOCUS, ObjType.ITERATION]);

export class Scene {
  private readonly nodes = new Map<number, ObjNode>();
  private readonly graph = new DepGraph();
  private readonly dirty = new Set<number>();
  private nextId = 1;
  /** 单槽计划缓存：轨迹/迭代对同一组 target 反复采样，只有覆写的**值**在变，走的路不变 */
  private plan: SamplePlan | null = null;
  /** 采样进行中的标记，用来拒绝嵌套采样 */
  private sampling = false;

  get objectCount(): number {
    return this.nodes.size;
  }

  get lastId(): number {
    return this.nextId - 1;
  }

  has(id: number): boolean {
    return this.nodes.has(id);
  }

  node(id: number): ObjNode | undefined {
    return this.nodes.get(id);
  }

  geometryOf(id: number): Geometry | null {
    return this.nodes.get(id)?.geometry ?? null;
  }

  /** 拓扑序的对象 id，渲染层可据此按依赖顺序遍历 */
  idsInDepOrder(): number[] {
    return this.graph.topo();
  }

  parentsOf(id: number): number[] {
    return this.graph.parentsOf(id);
  }

  childrenOf(id: number): number[] {
    return this.graph.childrenOf(id);
  }

  descendantsOf(id: number): number[] {
    return this.graph.descendantsOf(id);
  }

  dependsOn(candidate: number, on: number): boolean {
    return this.graph.isDescendant(candidate, on);
  }

  /**
   * 铁律 2：没有构造记录的对象才允许被直接拖动。
   * 路径上的点有父对象，但它的拖动是「沿路径滑动」（2.12），走 slideOnPath 而非 movePoint。
   */
  isDraggable(id: number): boolean {
    const n = this.nodes.get(id);
    if (n === undefined) return false;
    if (n.params.type === ObjType.FREE_POINT) return n.parents.length === 0;
    return n.params.type === ObjType.POINT_ON_PATH && n.parents.length === 1;
  }

  add(params: Params, parents: readonly number[] = []): Result<AddResult> {
    // id 文档内自增且不复用（agents.md 3.2）
    const id = this.nextId++;
    const link = this.graph.addNode(id, parents);
    if (!link.ok) return err('invalid_input', { graph: link.error });
    this.plan = null;
    const node: ObjNode = { id, params, parents: [...parents], geometry: null, state: 'invalid', degenerate: null };
    this.nodes.set(id, node);
    this.dirty.add(id);
    this.recompute();
    return ok({ id, node: this.nodes.get(id)! });
  }

  /**
   * 序列化层专用（M3）：按文件给的 id 把整页对象装回场景。与 `add()` 有三处不同，都是「读文件」这件事要求的：
   *
   * 1. **id 由文件给出**。表达式按 id 引用（8.7）、轨迹与迭代按 id 采样（2.7），
   *    换 id 等于改了定义；3.2 的「不复用」在这里由调用方保证——本方法只做 `nextId` 抬升，
   *    使此后交互构造的新对象不会撞进文件已占用的编号段。
   * 2. **不假定入图顺序**。8.4 没规定对象必须按依赖序存放，因此反复扫描直到没有进展：
   *    父还没进来的对象下一轮再试，一轮下来毫无进展就停手，剩下的即环或缺父。
   * 3. **不逐对象全图重算**。全部装完后统一按拓扑序求值一次，代价 O(n) 而不是 O(n²)。
   *
   * 装不进去的对象**不入库**，其依赖者也随之装不进（父不在图里），因此
   * 「丢弃一个坏对象 → 连带丢弃全部后代」这条级联不需要额外的图遍历就能成立。
   */
  loadObjects(entries: readonly LoadEntry[]): LoadOutcome {
    const rejected: LoadReject[] = [];
    const byId = new Map<number, LoadEntry>();
    const pending: LoadEntry[] = [];
    for (const e of entries) {
      if (!Number.isInteger(e.id) || e.id < 1) {
        rejected.push({ id: e.id, why: 'bad_id' });
        continue;
      }
      if (byId.has(e.id) || this.nodes.has(e.id)) {
        rejected.push({ id: e.id, why: 'duplicate_id' });
        continue;
      }
      byId.set(e.id, e);
      pending.push(e);
    }

    const loaded: number[] = [];
    let rest = pending;
    while (rest.length > 0) {
      const next: LoadEntry[] = [];
      let inserted = 0;
      for (const e of rest) {
        if (!e.parents.every((p) => this.graph.has(p))) {
          next.push(e);
          continue;
        }
        const link = this.graph.addNode(e.id, e.parents);
        if (!link.ok) {
          rejected.push({ id: e.id, why: link.error.kind });
          continue;
        }
        this.nodes.set(e.id, {
          id: e.id,
          params: e.params,
          parents: [...e.parents],
          geometry: null,
          state: 'invalid',
          degenerate: null
        });
        this.dirty.add(e.id);
        this.nextId = Math.max(this.nextId, e.id + 1);
        loaded.push(e.id);
        inserted++;
      }
      // 毫无进展即剩余的都等不到自己的父：再扫多少轮都一样，直接收尾
      if (inserted === 0) break;
      rest = next;
    }
    for (const e of rest) rejected.push({ id: e.id, why: classifyLeftover(e, byId, this.graph) });

    if (loaded.length > 0) {
      this.plan = null;
      // 脏集合覆盖全部新对象，拓扑序保证每个对象求值时父已定稿——与 recomputeFromScratch() 逐位一致（3.3）
      this.recompute();
    }
    return { loaded, rejected };
  }

  /** 删除并级联删除全部依赖者（返回被删 id 列表，供撤销快照恢复） */
  remove(id: number): Result<number[]> {
    if (!this.nodes.has(id)) return err('invalid_input', { why: 'unknown_id', id });
    const doomed = this.graph.subtreeOf(id);
    this.plan = null;
    for (const d of doomed) {
      this.nodes.delete(d);
      this.dirty.delete(d);
      const r: GraphResult<number> = this.graph.detachNode(d);
      if (!r.ok) return err('invalid_input', { graph: r.error });
    }
    this.recompute();
    return ok(doomed);
  }

  setParents(id: number, parents: readonly number[]): Result<number> {
    const node = this.nodes.get(id);
    if (node === undefined) return err('invalid_input', { why: 'unknown_id', id });
    const r = this.graph.setParents(id, parents);
    if (!r.ok) return err('invalid_input', { graph: r.error });
    this.plan = null;
    node.parents = [...parents];
    this.markSubtreeDirty(id);
    this.recompute();
    return ok(id);
  }

  setParams<K extends Params['type']>(id: number, type: K, value: ParamsValue<K>): Result<number> {
    return this.replaceParams(id, { type, value } as Params);
  }

  /**
   * 换掉一个对象的 params，类型不许变（换类型 = 换对象，那是 `remove` + `add`）。
   * 与 `setParams` 同一条脏传播；分开两个名字是因为调用方常常手上只有一个已经拼好的 `Params`
   * （属性面板改小数位就是：读出整份 value、改一格、写回），不想再把它拆成 type + value。
   */
  replaceParams(id: number, params: Params): Result<number> {
    const node = this.nodes.get(id);
    if (node === undefined) return err('invalid_input', { why: 'unknown_id', id });
    if (node.params.type !== params.type) {
      return err('invalid_input', { why: 'params_type_mismatch', got: node.params.type, want: params.type });
    }
    node.params = params;
    this.markSubtreeDirty(id);
    this.recompute();
    return ok(id);
  }

  /**
   * 一次性换掉构造定义与父项（M5-E2 迭代表换深度来源）：两者必须同时变。
   * 分开调 `setParents` 与 `replaceParams` 会在两次 recompute 之间留下一个**必错**的中态——
   * 新 parents 带着深度参数而 params 还写着「常数深度」（或反过来），求值器会判
   * `iteration_sets_unbalanced` / `depth_source_not_parent`，那一帧的几何白算一遍还可能把错误码
   * 递到状态栏上。这里把两处赋值夹在同一次脏传播里，图结构校验失败则整批不动。
   */
  replaceDefinition(id: number, params: Params, parents: readonly number[]): Result<number> {
    const node = this.nodes.get(id);
    if (node === undefined) return err('invalid_input', { why: 'unknown_id', id });
    if (node.params.type !== params.type) {
      return err('invalid_input', { why: 'params_type_mismatch', got: node.params.type, want: params.type });
    }
    const r = this.graph.setParents(id, parents);
    if (!r.ok) return err('invalid_input', { graph: r.error });
    this.plan = null;
    node.parents = [...parents];
    node.params = params;
    this.markSubtreeDirty(id);
    this.recompute();
    return ok(id);
  }

  /** 拖动自由点：params 变更 → 子树脏 → 拓扑序重算 */
  movePoint(id: number, p: Vec2): Result<number> {
    return this.setParams(id, ObjType.FREE_POINT, { x: p.x, y: p.y });
  }

  /** 路径上的点：世界坐标投影到宿主路径并夹回定义域（2.1「拖动时沿路径滑动」） */
  slideOnPath(id: number, worldPos: Vec2): Result<number> {
    const node = this.nodes.get(id);
    if (node === undefined) return err('invalid_input', { why: 'unknown_id', id });
    const hostId = node.parents[0];
    const host = hostId === undefined ? null : this.nodes.get(hostId);
    const hostGeom = host?.geometry;
    if (hostGeom === undefined || hostGeom === null) return err('upstream_invalid', { id: hostId });
    const t = paramOf(hostGeom, worldPos);
    if (!t.ok) return t;
    return this.setParams(id, ObjType.POINT_ON_PATH, { t: clampParam(hostGeom, t.value) });
  }

  /** 标记自身与全部后代为脏（3.2 的脏传播） */
  private markSubtreeDirty(id: number): void {
    for (const d of this.graph.subtreeOf(id)) this.dirty.add(d);
  }

  /** 按缓存的拓扑序只重算脏对象；拖动时的工作量与子树大小成正比 */
  recompute(): void {
    if (this.dirty.size === 0) return;
    for (const id of this.graph.topo()) {
      if (!this.dirty.has(id)) continue;
      const node = this.nodes.get(id);
      if (node === undefined) continue;
      this.evaluateNode(node);
      this.dirty.delete(id);
    }
  }

  private evaluateNode(node: ObjNode): void {
    const parentGeoms: Geometry[] = [];
    // 只有表达式与两类聚合对象需要父对象的 id/类型（8.7 的引用以 id 表达、轨迹按 id 采样），
    // 别为其他类型白建数组
    const needEnv = NEEDS_PARENT_ENV.has(node.params.type);
    const parentTypes: ObjType[] = [];
    for (const pid of node.parents) {
      const parent = this.nodes.get(pid);
      if (parent === undefined) {
        node.state = 'stale';
        node.degenerate = { reason: 'missing_parent', detail: { id: pid } };
        return;
      }
      if (parent.state !== 'valid') {
        node.state = 'stale';
        node.degenerate = { reason: 'upstream_invalid', detail: { id: pid, state: parent.state } };
        return;
      }
      if (parent.geometry === null) {
        node.state = 'stale';
        node.degenerate = { reason: 'upstream_invalid', detail: { id: pid, why: 'no_geometry' } };
        return;
      }
      parentGeoms.push(parent.geometry);
      if (needEnv) parentTypes.push(parent.params.type);
    }
    const env = needEnv ? { ids: node.parents, types: parentTypes } : NO_ENV;
    const r = evaluate(node.params.type, parentGeoms, node.params, env, this);
    if (r.ok) {
      node.geometry = r.value;
      node.state = 'valid';
      node.degenerate = null;
      return;
    }
    // 求值失败：geometry 保留上一次有效值（可能为 null，即从未有效过）
    node.state = 'invalid';
    node.degenerate = r.error;
  }

  /**
   * 按覆写重算 target 的祖先闭包（只读，不写回 nodes、不碰 state）。
   * 闭包里只有「覆写对象的后代」需要重新求值，其余直接用场景里已缓存的有效几何——
   * 这是一次采样只花 O(子树) 而不是 O(整图) 的原因（7.3 的 60fps 判据依赖它）。
   */
  evalVirtual(targets: readonly number[], overrides: ReadonlyMap<number, Override>): Map<number, Result<Geometry>> {
    // 采样通道不可重入：求值器在采样里再采样，代价会乘起来（2048 的平方），
    // 而今天没有任何构造式需要这么走——宁可拒绝，不要悄悄变成 N²。
    if (this.sampling) {
      const out = new Map<number, Result<Geometry>>();
      for (const id of targets) out.set(id, err('unsupported', { why: 'sample_not_reentrant', id }));
      return out;
    }
    this.sampling = true;
    try {
      return this.runVirtual(targets, overrides);
    } finally {
      this.sampling = false;
    }
  }

  private runVirtual(targets: readonly number[], overrides: ReadonlyMap<number, Override>): Map<number, Result<Geometry>> {
    const out = new Map<number, Result<Geometry>>();
    const ids: number[] = [];
    for (const t of targets) if (this.nodes.has(t) && !ids.includes(t)) ids.push(t);
    const ovr: number[] = [];
    for (const id of overrides.keys()) if (this.nodes.has(id) && !ovr.includes(id)) ovr.push(id);
    const key = ids.join(',') + '|' + ovr.slice().sort((a, b) => a - b).join(',');
    if (this.plan === null || this.plan.key !== key) {
      const closure = this.graph.ancestorsOf(ids);
      const inClosure = new Set(closure);
      const recompute = new Set<number>();
      for (const id of ovr) {
        for (const d of this.graph.subtreeOf(id)) if (inClosure.has(d)) recompute.add(d);
      }
      this.plan = { key, order: closure, recompute };
    }
    const plan = this.plan;

    for (const id of plan.order) {
      const node = this.nodes.get(id);
      if (node === undefined) {
        out.set(id, err('invalid_input', { why: 'unknown_id', id }));
        continue;
      }
      if (!plan.recompute.has(id)) {
        // 不在覆写的影响范围内：缓存几何即真值（父对象已 valid 才会走到这里）
        if (node.state !== 'valid' || node.geometry === null) {
          out.set(id, err('upstream_invalid', { id, state: node.state }));
        } else {
          out.set(id, ok(node.geometry));
        }
        continue;
      }
      const o = overrides.get(id);
      let params: Params = node.params;
      if (o !== undefined) {
        const converted = this.overrideParams(node, o, out);
        if (!converted.ok) {
          out.set(id, converted);
          continue;
        }
        params = converted.value;
      }
      out.set(id, this.evaluateVirtual(node, params, out));
    }
    return out;
  }

  /** 覆写值 → 该节点类型可接受的 params；只有「位置由 params 决定」的点能被覆写 */
  private overrideParams(node: ObjNode, o: Override, virtual: Map<number, Result<Geometry>>): Result<Params> {
    if (o.kind === 'params') return ok(o.params);
    if (node.params.type === ObjType.FREE_POINT) return ok({ type: ObjType.FREE_POINT, value: { x: o.p.x, y: o.p.y } });
    if (node.params.type === ObjType.POINT_ON_PATH) {
      const hostId = node.parents[0];
      const host = hostId === undefined ? undefined : virtual.get(hostId);
      if (host === undefined) return err('missing_parent', { index: 0 });
      if (!host.ok) return host;
      const t = paramOf(host.value, o.p);
      if (!t.ok) return t;
      return ok({ type: ObjType.POINT_ON_PATH, value: { t: clampParam(host.value, t.value) } });
    }
    return err('unsupported', { why: 'override_not_positionable', id: node.id, type: node.params.type });
  }

  /** 与 evaluateNode 同一套 stale/失败口径，但父对象几何取自虚拟结果表 */
  private evaluateVirtual(
    node: ObjNode,
    params: Params,
    virtual: Map<number, Result<Geometry>>
  ): Result<Geometry> {
    const parentGeoms: Geometry[] = [];
    const needEnv = NEEDS_PARENT_ENV.has(params.type);
    const parentTypes: ObjType[] = [];
    for (const pid of node.parents) {
      const parent = this.nodes.get(pid);
      if (parent === undefined) return err('missing_parent', { id: pid });
      const r = virtual.get(pid);
      if (r === undefined) return err('upstream_invalid', { id: pid, why: 'not_in_sample' });
      if (!r.ok) return err('upstream_invalid', { id: pid, cause: r.error.reason });
      parentGeoms.push(r.value);
      if (needEnv) parentTypes.push(parent.params.type);
    }
    const env = needEnv ? { ids: node.parents, types: parentTypes } : NO_ENV;
    return evaluate(params.type, parentGeoms, params, env, this);
  }

  /** 丢弃全部结果、按拓扑序从零重算；用于载入文件与「恢复一致性」测试 */
  recomputeFromScratch(): void {
    for (const node of this.nodes.values()) {
      node.geometry = null;
      node.state = 'invalid';
      node.degenerate = null;
    }
    for (const id of this.graph.topo()) {
      const node = this.nodes.get(id);
      if (node !== undefined) this.evaluateNode(node);
    }
    this.dirty.clear();
  }

  /** 全量状态快照，供撤销栈比较与测试断言 */
  snapshot(): Map<number, Geometry | null> {
    const out = new Map<number, Geometry | null>();
    for (const [id, node] of this.nodes) out.set(id, node.geometry);
    return out;
  }

  /**
   * 自身 + 全部后代，按拓扑序（第 6 章的「受影响对象」就是这一批：改动只会顺依赖边往下传，
   * 新增与删除 likewise，所以闭包之外的对象不可能被这次改动碰到）。
   */
  subtreeOf(ids: readonly number[]): number[] {
    const seen = new Set<number>();
    for (const id of ids) {
      if (!this.graph.has(id)) continue;
      for (const d of this.graph.subtreeOf(id)) seen.add(d);
    }
    return this.graph.topo().filter((id) => seen.has(id));
  }

  /** 读一格的完整内核状态；不在场景里就是 `null`（撤销栈用同一个函数表达「这一格本来没有」） */
  nodeState(id: number): NodeState | null {
    const n = this.nodes.get(id);
    if (n === undefined) return null;
    return { params: n.params, parents: [...n.parents], geometry: n.geometry, state: n.state, degenerate: n.degenerate };
  }

  /**
   * 装回一格（第 6 章的撤销 / 重做原语，`null` = 这一格应当不存在）。
   *
   * 三条纪律，都是「撤销不能靠把命令再跑一遍反面来重放」这件事的要求：
   *
   * 1. **不重新求值**。几何、状态、退化原因逐字装回——撤销一次拖动后，那些「曾经有效如今无效」的
   *    对象拿到的还是它最后一次有效时的同一份 `Geometry`，不必赌求值器在别的对象也变过之后还能算回同一点。
   * 2. **不改 id、也不回退 id 游标**（3.2）。被撤销掉的新对象，其编号就此作废：重做走的是装回，
   *    拿到的还是原来那个 id，所以表达式对它的引用（8.7）跟着一起回来；而撤销后新画的对象会拿到一个更大的
   *    新编号，绝不会顶替被撤销者空出来的位置。
   * 3. **调用方负责顺序**：删除按逆拓扑序（孩子在父之前走）、装回按拓扑序（父在孩子之前到）。
   *    命令层的键集合是依赖闭包（`subtreeOf` 的像），两个方向都自动满足这个顺序，因此这里没有失败分支。
   */
  restoreNode(id: number, s: NodeState | null): void {
    this.plan = null;
    this.dirty.delete(id);
    if (s === null) {
      this.nodes.delete(id);
      this.graph.detachNode(id);
      return;
    }
    const parents = [...s.parents];
    if (this.graph.has(id)) {
      // 先断旧边再建新边：`setParents` 的环检查用的是当前图，而调用方给的顺序保证此时父对象的边已是目标状态
      this.graph.setParents(id, parents);
    } else {
      this.graph.addNode(id, parents);
    }
    this.nodes.set(id, { id, params: s.params, parents, geometry: s.geometry, state: s.state, degenerate: s.degenerate });
  }

  states(): Map<number, ObjState> {
    const out = new Map<number, ObjState>();
    for (const [id, node] of this.nodes) out.set(id, node.state);
    return out;
  }

  /** 属性面板/构造工具需要判断「能否作为输入」（3.3：无效对象不能作为后续构造的输入） */
  isUsableInput(id: number): boolean {
    return this.nodes.get(id)?.state === 'valid';
  }

  invalidIds(): number[] {
    const out: number[] = [];
    for (const [id, node] of this.nodes) if (node.state !== 'valid') out.push(id);
    return out.sort((a, b) => a - b);
  }
}
