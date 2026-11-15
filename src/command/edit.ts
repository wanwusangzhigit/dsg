/**
 * 命令层（agents.md 第 6 章）。所有修改文档的操作都从这里过一遍：拿到一条 `Command`，
 * 而 `Command` 的两个方向都是「装回一格快照」，不是「反向执行」。
 *
 * 与交互层的关系（第 9 节 #72）：状态机发的是**意图**，意图不是命令。
 * `commit()` 把「一次意图 / 一次面板修改」包成命令的唯一要求是**说清影响了哪些格子**，
 * 于是禁止事项 3（拖动中途不入栈）在这层不需要任何特判：
 * 拖动过程中发的是 `liveMove`，`intents.ts` 看见它就直接应用、根本不叫 `commit`。
 */

import type { PageSet } from '../document/document';
import type { Page } from '../document/page';
import { affectedIds, capture, install, sameSnapshots, type Snapshot } from './state';

/**
 * 第 6 章那个接口的原样形状（`label` 供「编辑 → 撤销 X」显示，`coalesceWith` 供连续修改合并）。
 *
 * **两个方向收的是清单（`PageSet`）而不是某一页**——规范写的是 `do(doc)` / `undo(doc)`，
 * M5-A 时只有一页，收 `Page` 看着等价；M5-B 要把「删除页面」也记进栈（2.16 明写「页面操作」属修改型操作），
 * 那一格的两个方向动的是**页的清单**，装到哪一页去就无从谈起了。于是这里改收清单，
 * 内容命令自己在里面找出那一页（`resolves`），清单命令直接用清单本身（`pages.ts`，#104）。
 */
export interface Command {
  readonly label: string;
  /** 这条命令动的是哪一页（2.16 最后一条：撤销栈要能在多页面间正确工作）。清单命令填「这次涉及的那一页」 */
  readonly pageId: number;
  /**
   * 这一格现在还落得下去吗。`History` 据此决定跳过哪一格而不是卡住（#98）：
   * 内容命令要看那一页还在不在，清单命令总是能落——它要的页实例在自己手里。
   */
  resolves(set: PageSet): boolean;
  /** 重做。首次应用发生在 `commit()` 里，因此这里的 `do` 只会由重做路径调用 */
  do(set: PageSet): void;
  undo(set: PageSet): void;
  coalesceWith?(other: Command): Command | null;
}

export interface EditSpec<R> {
  /** 显示在撤销菜单上的那一句，如「构造中点」「移动 A」 */
  readonly label: string;
  /** 只有这几格受影响（改样式、改标签这类不碰几何的修改用它，避免连子孙一起进快照） */
  readonly ids?: readonly number[];
  /** 这几格**及其全部依赖者**受影响（改 params 的那批：脏传播只会顺依赖边往下走） */
  readonly roots?: readonly number[];
  /** 合并键。同一个键的相邻两条会折成一条（2.16 的「连续滑块拖动合并」与 ch.6 的连续拖拽） */
  readonly coalesceKey?: string;
  /**
   * 调用方已经知道的事前状态。只有一个用户：**拖动**。
   * `liveMove` 那一帧必须立刻改文档，所以松手时再拍快照已经晚了（拍到的正是拖到一半的样子），
   * 事前那一格得在拖动刚开始时拍下并交进来（`drag_anchor.ts`）。
   */
  readonly before?: Snapshot;
  /** 真正的修改。返回值原样交回调用方，命令层不参与成败判断 */
  readonly run: () => R;
}

/**
 * 一次修改的登记单：`commit` 的参数去掉 `run`，给外壳那层当接口用（`ShellHost.commit`）。
 * `before` 也一并去掉——外壳的每一次修改都发生在「点了才改」的那一刻，没有谁是拖动起点，
 * 留着这个口子只会让人以为传快照是常规做法（拖动那条路在 `intents.ts`，它自己拿着 `DragAnchor`）。
 */
export type EditPlan<R> = Omit<EditSpec<R>, 'run' | 'before'>;

/**
 * 跑一次修改，并把它记成一条可撤销的命令。
 *
 * 顺序不能改：先拍事前快照（此时新对象还不存在，于是「事前没有这一格」被自然表达成快照里缺键），
 * 再跑，再拍事后快照。**「做完之后才登记」**是这套机制的代价，也是它的保证——
 * 命令的 `do` 与 `undo` 因此都是赋值，不必把修改逻辑再写一遍反向的。
 * 唯一的例外是 `spec.before`：拖动在松手之前就已经把文档改过了（画面得跟着手走），
 * 那一格必须由知道「按下那一刻」的人交进来，见 `drag_anchor.ts`。
 *
 * 新对象靠 **id 水位**认领而不是靠调用方汇报：id 单调递增且永不复用（3.2），
 * 所以「这次跑完多了哪些格子」等价于「水位之上冒出来的那几个 id」。
 * 之所以必须是认领而不是汇报，是因为有一类修改自己不说新增：画歪一笔时 `applyIntent` 报 `ok:false`，
 * 可那个退化对象照旧留在文档里（3.3 要求它有效过、要求后代冻结得住）。让它可撤销比让它闭嘴重要。
 */
export function commit<R>(page: Page, history: { push(command: Command): void }, spec: EditSpec<R>): R {
  const roots = spec.roots ?? [];
  const beforeIds = new Set<number>([...(spec.ids ?? []), ...affectedIds(page, roots)]);
  const before = spec.before ?? capture(page, [...beforeIds]);
  const floor = page.scene.lastId;

  const value = spec.run();

  const fresh: number[] = [];
  for (let id = floor + 1; id <= page.scene.lastId; id++) if (page.scene.has(id)) fresh.push(id);
  // 事后重数一遍影响面：新建的孩子此时已挂上依赖边，`roots` 的闭包会把它们算进来；
  // 被删掉的那些则从图里消失了，靠 `beforeIds` 留在集合里（`install` 正是据此知道要删谁）
  const ids = [...new Set<number>([...beforeIds, ...before.objects.keys(), ...affectedIds(page, roots), ...fresh])];
  const after = capture(page, ids);
  if (sameSnapshots(before, after)) return value;

  history.push(new EditCommand({ pageId: page.pageId, label: spec.label, key: spec.coalesceKey, before, after }));
  return value;
}

/** 一次修改的两个端点。`do`/`undo` 就是把其中一个装回去 */
export class EditCommand implements Command {
  readonly label: string;
  readonly pageId: number;
  private readonly key?: string;
  private readonly before: Snapshot;
  private readonly after: Snapshot;
  /** 事后才存在的格子。重做时只有这一批要检查标签撞车（见 `Page.relabelCollisions`） */
  private readonly added: readonly number[];

  constructor(init: { pageId: number; label: string; key?: string; before: Snapshot; after: Snapshot }) {
    this.pageId = init.pageId;
    this.label = init.label;
    this.key = init.key;
    this.before = init.before;
    this.after = init.after;
    this.added = [...init.after.objects.keys()].filter((id) => !init.before.objects.has(id));
  }

  /** 命令层自己从清单里找出那一页。`History` 已经先问过 `resolves`，这里的判空只是把类型收窄 */
  do(set: PageSet): void {
    const page = set.page(this.pageId);
    if (page === null) return;
    install(page, this.after, this.before);
    page.relabelCollisions(this.added);
  }

  undo(set: PageSet): void {
    const page = set.page(this.pageId);
    if (page === null) return;
    install(page, this.before, this.after);
  }

  /** 那一页还在清单里，这一格才落得下去（页被删掉时它的内容命令也一起作废，`History` 跳过而不是卡住） */
  resolves(set: PageSet): boolean {
    return set.page(this.pageId) !== null;
  }

  /**
   * 与栈顶那条合并：同一格、同一页、同一键才合。
   *
   * 合并出来的是「最早的事前」到「最新的事后」这一条区间，所以连续拖同一个点 200 帧
   * （或用户改主意前连按十次同一旋钮）在撤销栈上只占一格——这是 2.16 要的「合并连续同类命令」，
   * 也是内存上限不至于被拖动打穿的原因。
   */
  coalesceWith(other: Command): Command | null {
    if (!(other instanceof EditCommand) || other.pageId !== this.pageId) return null;
    if (this.key === undefined || other.key !== this.key) return null;
    return new EditCommand({ pageId: this.pageId, label: this.label, key: this.key, before: this.before, after: other.after });
  }
}
