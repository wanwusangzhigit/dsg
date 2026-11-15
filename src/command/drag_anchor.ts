/**
 * 拖动的事前快照（第 12 章禁止事项 3 的另一半，配合 #72 与 #100）。
 *
 * 为什么需要专门一格内存放着「按下那一刻」的状态：`liveMove` 那一帧**是要立刻改文档的**
 * （画面得跟着手走），而撤销栈要的是「这段拖动之前长什么样」。等松手那一批再拍快照，
 * 拍到的已经是拖到一半的样子——撤销于是只回到上一帧，看上去像「按了没反应」。
 *
 * 所以这一格快照只能在拖动刚开始时拍，由**知道拖动开始了的那个人**交进来。
 * 判据用的是意图本身而不是外壳的事件：第一帧 `live*` 进来就是拖动的开始，
 * 而它之后的每一帧文档已经动过，再拍就晚了（`note` 因此只认第一次）。
 *
 * 不做的事：不排队、不记多段。同时只可能有一段拖动在进行；下一段拖动之前，
 * 上一段必然已经被 `take`（松手，或中途换了一件事）处理掉。
 *
 * 「中途换了一件事」不能只把这一格扔掉：中间帧已经把文档改了，扔掉起点就等于留下一次
 * 栈上没有记录的移动（2.16「所有修改型操作可撤销」在这一格就空了）。所以调用拿到它的人负责**装回去**，
 * 取消一段拖动 = 什么都没发生过。`clear` 只留给换页那一种情况——那一页整个都不在了，没有东西可装回。
 */

import type { Page } from '../document/page';
import { capture, type Snapshot } from './state';

export class DragAnchor {
  private snap: Snapshot | null = null;

  /** 拖动的第一帧：拍下这一批对象（含后代）此刻的状态。之后的每一帧都不再看 */
  note(page: Page, ids: readonly number[]): void {
    if (this.snap !== null) return;
    this.snap = capture(page, ids);
  }

  /** 取走并作废：一段拖动的起点只配用一次 */
  take(): Snapshot | null {
    const snap = this.snap;
    this.snap = null;
    return snap;
  }

  /** 换了一件别的事（点了别处、按了 Esc、动的是另一格对象）：这一段就没有「松手」了 */
  clear(): void {
    this.snap = null;
  }
}
