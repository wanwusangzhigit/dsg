/**
 * 页面操作的那几条命令（agents.md 第 207 行把「页面操作」明列进修改型操作，2.16 又要求撤销栈跨页工作）。
 *
 * **一格清单 = 页的次序 + 当前页 + 每一页的实例**。前两件是文档真值，第三件看着多余——
 * 快照里为什么要扣着 `Page` 对象本身？因为撤销「删除页面」必须装回**同一个实例**（#103）：
 * 新造一页会立刻换一个页号（3.2 的纪律是页号永不复用），而那一页里的对象 id、foreign 字节、
 * 视口、口径引用全都得跟着重来一遍。删掉的那一页在清单里查不到，所以只能由命令扣着它等撤销。
 * 代价写得很明白：被删的那一页在撤销栈消失之前不会回收。
 *
 * 与 `state.ts` 的分工（第 6 章的两半）：那一半管**一页之内**改了哪些格子，这一半管**页与页之间**。
 * 于是「重命名页面」不在这里——它改的是 `PageState.name`，归 `EditCommand`（`page.ts:rename`）。
 *
 * `installList` 只有赋值，没有任何「反向操作」：attach 对已在清单里的页就是「挪到那一格」，
 * 因此插入与排序共用同一段代码，删除则由「目标清单里没有」推出来。
 */

import type { PageSet } from '../document/document';
import type { Page } from '../document/page';
import type { Command } from './edit';

/** 页的清单的一格。`pages` 的键集合 = `order`，多出来的那些是「这一格之后才被建出来的页」 */
export interface ListState {
  readonly order: readonly number[];
  /** 当前看的是哪一页。2.11 把「独立的视图状态」算进一页的定义，所以它也是清单真值的一部分 */
  readonly current: number;
  readonly pages: ReadonlyMap<number, Page>;
}

export function captureList(set: PageSet): ListState {
  const order = [...set.order()];
  const pages = new Map<number, Page>();
  for (const pageId of order) {
    const page = set.page(pageId);
    if (page !== null) pages.set(pageId, page);
  }
  return { order, current: set.currentId, pages };
}

/**
 * 装回一格清单。三步的顺序不能换：
 * 1. 按目标次序逐格 `attach`——已在清单里的页会被挪到位，不在的（撤销删除时那正是被删的那页）
 *    从快照里扣着的实例装回来。于是一次排序与一次「撤销删除」是同一段代码。
 * 2. **倒着**摘掉目标清单里没有的页：正着摘会让后面那些页的下标错位。
 * 3. 最后写当前页。放在最后是因为前两步都可能动焦点（`detach` 会，`moveTo` 也会），
 *    提前写会被它们盖掉——撤销「换页」那一步时，唯一的变化就是这一行。
 */
export function installList(set: PageSet, target: ListState): void {
  target.order.forEach((pageId, at) => {
    const page = set.page(pageId) ?? target.pages.get(pageId);
    if (page !== undefined) set.attach(page, at);
  });
  for (const pageId of [...set.order()].reverse()) if (!target.pages.has(pageId)) set.detach(pageId);
  set.setCurrent(target.current);
}

/** 清单有没有真的变（没变就不该在撤销栈上占一格，与 `sameSnapshots` 同一条纪律） */
export function sameList(a: ListState, b: ListState): boolean {
  return a.current === b.current && a.order.length === b.order.length && a.order.every((id, i) => id === b.order[i]);
}

/** 一次页面操作：两个方向都是「装回一格清单」，所以它不需要知道做了什么操作（#104） */
export class ListCommand implements Command {
  readonly label: string;
  /** 这一步涉及的那一页。撤销之后外壳跳到它（#105）；那一页可能已不在清单里，跳到不存在的页是不动 */
  readonly pageId: number;
  private readonly before: ListState;
  private readonly after: ListState;

  constructor(init: { label: string; pageId: number; before: ListState; after: ListState }) {
    this.label = init.label;
    this.pageId = init.pageId;
    this.before = init.before;
    this.after = init.after;
  }

  /** 清单命令要的东西全在自己手里，永远落得下去——它落的正是「哪几页存在」这件事本身 */
  resolves(): boolean {
    return true;
  }

  do(set: PageSet): void {
    installList(set, this.after);
  }

  undo(set: PageSet): void {
    installList(set, this.before);
  }

  /**
   * 不与栈顶合并：「新建 3 个页面」折成一步，撤销时只回来一个，用户会以为剩下的两个是别处来的。
   * 页面操作是低频动作，合并省下的那点台阶不值得换来一个看不懂的栈。
   */
  coalesceWith(): Command | null {
    return null;
  }
}

/** 一次页面操作的登记单。`run` 返回「这一步涉及哪一页」，命令层拿它当 `pageId` */
export interface ListPlan {
  readonly label: string;
  /**
   * 做这一步并返回涉及的那一页：新建 = 新页、删除 = 被删的那页、排序 = 被挪的那页。
   * 撤销之后外壳跳到它（#105）。没有对应页（删掉了当前页又撤销回来那种）用 `NO_PAGE`，
   * 于是 `setCurrent` 失败、容器自己的焦点说了算。
   */
  readonly run: () => number;
}

/** 没有「涉及的那一页」。0 不是合法页号（3.2 从 1 起），所以它能当哨兵用 */
export const NO_PAGE = 0;

/**
 * 跑一次页面操作并记成一条命令。与 `commit()` 同一套「先拍、再改、再拍」，
 * 区别只在事前那一格必须连着**页的实例**一起拍：改完之后被删掉的那一页已经不在清单里，
 * 那时候再拍就拍不到它了（#103 的那半边）。
 */
export function commitList(set: PageSet, history: { push(command: Command): void }, plan: ListPlan): void {
  const before = captureList(set);
  const pageId = plan.run();
  const after = captureList(set);
  if (sameList(before, after)) return;
  history.push(new ListCommand({ label: plan.label, pageId, before, after }));
}
