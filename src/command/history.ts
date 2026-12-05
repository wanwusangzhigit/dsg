/**
 * 撤销栈（内部规范 2.16）。
 *
 * 三条来自规范的话，逐条落在这里：
 * - **无限步数，受内存上限约束，超出时丢弃最早的** → `MAX_ENTRIES`，从栈底丢。
 * - **拖拽中间态不入栈** → 不在这里做，也不可能在这里做：`commit()` 只被调一次就是一条命令，
 *   而拖动过程中压根没人调它（见 `intents.ts` 与 #72）。
 * - **撤销栈要能在多页面间正确工作** → 栈是**一条跨页的时间线**，不是每页一条。
 *   每格记 `pageId`，而两个方向收的是**清单**（`PageSet`，#104）：内容命令自己在清单里找那一页，
 *   清单命令（页面的增删与排序）直接动清单。找到之后外壳把页面切过去——
 *   用户的直觉是「撤销刚才那一步」，而那一步发生在哪一页是他已经忘了的事。
 *   反面做法（每页一条栈）会让「在第 2 页画了个圆、切回第 1 页按 Ctrl+Z」变成一次毫无反应的按键。
 */

import type { PageSet } from '../document/document';
import type { Command } from './edit';

/** 撤销栈的容量上限。取 512 的理由：每格只存受影响对象的快照（第 6 章），一次拖动约 2 格对象状态 */
const MAX_ENTRIES = 512;

export interface HistoryStep {
  readonly label: string;
  /** 这一步动的是哪一页：外壳据此决定「跳到那一页」再重画 */
  readonly pageId: number;
}

export class History {
  private readonly undoStack: Command[] = [];
  private readonly redoStack: Command[] = [];

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** 给「编辑 → 撤销 构造中点」那一句：栈顶是什么就报什么，空栈报 null（菜单项随之禁用） */
  undoLabel(): string | null {
    return this.undoStack.length === 0 ? null : (this.undoStack[this.undoStack.length - 1]?.label ?? null);
  }

  redoLabel(): string | null {
    return this.redoStack.length === 0 ? null : (this.redoStack[this.redoStack.length - 1]?.label ?? null);
  }

  get depth(): number {
    return this.undoStack.length;
  }

  push(command: Command): void {
    const top = this.undoStack[this.undoStack.length - 1];
    const merged = top?.coalesceWith?.(command) ?? null;
    if (merged !== null) this.undoStack[this.undoStack.length - 1] = merged;
    else this.undoStack.push(command);
    // 新的一步之后，「重做到未来」不再有资格存在（2.16 未写但显然：时间线在这一格分叉）
    this.redoStack.length = 0;
    if (this.undoStack.length > MAX_ENTRIES) this.undoStack.splice(0, this.undoStack.length - MAX_ENTRIES);
  }

  /** 丢弃重做栈：退出演示选「不保存」时，回滚后的那几步不应还能被重做回来 */
  dropRedo(): void {
    this.redoStack.length = 0;
  }

  undo(set: PageSet): HistoryStep | null {
    return this.move(this.undoStack, this.redoStack, set, 'undo');
  }

  redo(set: PageSet): HistoryStep | null {
    return this.move(this.redoStack, this.undoStack, set, 'do');
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  /**
   * 走一格。落不下去的那一格**跳过而不是停下**：那一页大概是被删了又没撤销回来，
   * 停在原地等于把整条时间线卡在一个用户无法理解的原因上。跳过的代价只是少撤销一步。
   *
   * 「落不落得下去」由命令自己回答（`resolves`）而不是由这里查页号：内容命令查的是页在不在，
   * 清单命令查的是它自己扣着的那几页实例，两者不是同一次判断（#104）。
   */
  private move(from: Command[], to: Command[], set: PageSet, direction: 'do' | 'undo'): HistoryStep | null {
    while (from.length > 0) {
      const command = from.pop();
      if (command === undefined) break;
      if (!command.resolves(set)) continue;
      if (direction === 'undo') command.undo(set);
      else command.do(set);
      to.push(command);
      return { label: command.label, pageId: command.pageId };
    }
    return null;
  }
}
