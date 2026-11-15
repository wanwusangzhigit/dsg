/**
 * 撤销栈本身（agents.md 2.16）。
 *
 * 这里的命令是**只记账的假命令**：栈那一层的职责与文档内容无关，它只管
 * 「谁在顶」「走一格动哪一页」「新的一步之后未来就没了」「装满之后丢最早的」。
 * 用真 `EditCommand` 反而看不清——那些行为要建对象才能触发，而对象对不对归 `edit.test.ts` 管。
 * 交出去的「清单」是 `page_set.ts` 那个最小实现：栈要的是 `PageSet` 那六个方法，
 * 而这一层的断言只用到「按页号找页」那一个（页面的增删归 `pages.test.ts`）。
 *
 * 钉住的一条不那么显然的决定：**落不下去的那一格是直接丢弃，不是留着重试**（#98/#104）。
 * 留着会让每次撤销都在同一个坑里空转，而用户按的是「撤销」，不是「解释为什么没反应」。
 */

import { describe, expect, it } from 'vitest';
import { Page } from '../../src/document/page';
import type { PageSet } from '../../src/document/document';
import type { Command } from '../../src/command/edit';
import { History, type HistoryStep } from '../../src/command/history';
import { setOf } from './page_set';

/** `MAX_ENTRIES` 没有导出：它是这一层的容量纪律，测试按题面钉住数字本身 */
const MAX_ENTRIES = 512;

/** 一页纸。`pageId` 由调用方点名，因为「一条跨页的时间线」那几条要的是能指着第 2 页说话 */
function pageNamed(name: string, pageId = 1): Page {
  const page = Page.blank({ size: { width: 800, height: 600 }, scale: 40, pageId });
  page.name = name;
  return page;
}

/** 命令报的是「我动的是清单里那一页」，所以它得从清单里取页名（#104：两个方向收的是清单） */
function note(calls: string[], label: string, pageId: number): (verb: string) => (set: PageSet) => void {
  return (verb: string) => (set: PageSet): void => {
    void calls.push(`${verb} ${label} @ ${set.page(pageId)?.name ?? '不在清单'}`);
  };
}

/** 只往 `calls` 里写一格的命令；`History` 不看内容，所以它不需要 `coalesceWith` */
function mark(label: string, pageId: number, calls: string[]): Command {
  const run = note(calls, label, pageId);
  return { label, pageId, resolves: (set) => set.page(pageId) !== null, do: run('do'), undo: run('undo') };
}

/** 合并用的命令：键相同、页相同才合，合出来的标签取栈顶那条（与 `EditCommand.coalesceWith` 同一口径） */
function mergeable(label: string, pageId: number, key: string, calls: string[]): Command & { readonly key: string } {
  const run = note(calls, label, pageId);
  const cmd = {
    label,
    pageId,
    key,
    resolves: (set: PageSet) => set.page(pageId) !== null,
    do: run('do'),
    undo: run('undo'),
    coalesceWith: (other: Command) => {
      const o = other as { key?: string; label?: string };
      return o.key === key && other.pageId === pageId ? mergeable(`${label}+${o.label}`, pageId, key, calls) : null;
    }
  };
  return cmd;
}

describe('空栈', () => {
  it('什么都不能撤销，也不报标签', () => {
    const h = new History();
    expect(h.canUndo).toBe(false);
    expect(h.canRedo).toBe(false);
    expect(h.undoLabel()).toBeNull();
    expect(h.redoLabel()).toBeNull();
    expect(h.depth).toBe(0);
    expect(h.undo(setOf())).toBeNull();
    expect(h.redo(setOf())).toBeNull();
  });
});

describe('走一格', () => {
  it('push → undo → redo：动的是登记时那一页，报回来的也是那一页', () => {
    const page = pageNamed('甲');
    const calls: string[] = [];
    const h = new History();
    h.push(mark('构造点', 1, calls));

    expect(h.canUndo).toBe(true);
    expect(h.undoLabel()).toBe('构造点');
    const step: HistoryStep | null = h.undo(setOf(page));
    expect(step).toEqual({ label: '构造点', pageId: 1 });
    expect(calls).toEqual(['undo 构造点 @ 甲']);

    expect(h.canRedo).toBe(true);
    expect(h.redoLabel()).toBe('构造点');
    expect(h.redo(setOf(page))?.label).toBe('构造点');
    expect(calls).toEqual(['undo 构造点 @ 甲', 'do 构造点 @ 甲']);
    expect(h.depth).toBe(1);
  });

  it('撤销到底就是 null，不会把已经走完的栈再倒一遍', () => {
    const page = pageNamed('甲');
    const h = new History();
    h.push(mark('一', 1, []));
    h.push(mark('二', 1, []));
    expect(h.undo(setOf(page))?.label).toBe('二');
    expect(h.undo(setOf(page))?.label).toBe('一');
    expect(h.undo(setOf(page))).toBeNull();
    expect(h.undoLabel()).toBeNull();
    expect(h.depth).toBe(0);
  });

  it('新的一步让「重做到未来」失效：时间线在这一格分叉', () => {
    const page = pageNamed('甲');
    const h = new History();
    h.push(mark('一', 1, []));
    h.undo(setOf(page));
    expect(h.canRedo).toBe(true);
    h.push(mark('二', 1, []));
    expect(h.canRedo).toBe(false);
    expect(h.redoLabel()).toBeNull();
  });

  it('清空 = 两头都没有（载入另一份文档、换一页纸都算分叉）', () => {
    const page = pageNamed('甲');
    const h = new History();
    h.push(mark('一', 1, []));
    h.push(mark('二', 1, []));
    h.undo(setOf(page));
    h.clear();
    expect(h.canUndo).toBe(false);
    expect(h.canRedo).toBe(false);
    expect(h.depth).toBe(0);
  });
});

describe('合并发生在 push 这一头', () => {
  it('同页同键的相邻两条折成一格，栈顶换成新那条', () => {
    const calls: string[] = [];
    const page = pageNamed('甲');
    const h = new History();
    h.push(mergeable('移动 A', 1, 'move:1', calls));
    h.push(mergeable('移动 A', 1, 'move:1', calls));
    expect(h.depth).toBe(1);
    expect(h.undoLabel()).toBe('移动 A+移动 A');
    h.undo(setOf(page));
    expect(calls).toEqual(['undo 移动 A+移动 A @ 甲']);
  });

  it('键不同就不折：相邻两笔是两个动作，折不成一条', () => {
    const h = new History();
    h.push(mergeable('移动 A', 1, 'move:1', []));
    h.push(mergeable('移动 B', 1, 'move:2', []));
    expect(h.depth).toBe(2);
  });

  it('隔了一格不合并：只有栈顶那一条有资格', () => {
    const h = new History();
    h.push(mergeable('移动 A', 1, 'move:1', []));
    h.push(mark('构造点', 1, []));
    h.push(mergeable('移动 A', 1, 'move:1', []));
    expect(h.depth).toBe(3);
  });
});

describe('无限步数受内存上限约束（2.16：超出时丢弃最早的）', () => {
  it('压 600 条只留 512 条，而且丢的是最早的那 88 条', () => {
    const page = pageNamed('甲');
    const h = new History();
    for (let i = 1; i <= 600; i++) h.push(mark(`第 ${i} 步`, 1, []));

    expect(h.depth).toBe(MAX_ENTRIES);
    let last: HistoryStep | null = null;
    for (let i = 0; i < MAX_ENTRIES; i++) last = h.undo(setOf(page));
    expect(last?.label).toBe('第 89 步');
    expect(h.canUndo).toBe(false);
  });

  it('上限之下的栈一格都不丢', () => {
    const h = new History();
    for (let i = 0; i < MAX_ENTRIES; i++) h.push(mark(`第 ${i} 步`, 1, []));
    expect(h.depth).toBe(MAX_ENTRIES);
  });
});

describe('一条跨页的时间线（2.16 的最后一条）', () => {
  it('在第 2 页画的东西，切回第 1 页也撤销得动，并且报回第 2 页让外壳跳过去', () => {
    const p1 = pageNamed('第一页');
    const p2 = pageNamed('第二页', 2);
    const calls: string[] = [];
    const h = new History();
    h.push(mark('构造点', 2, calls));

    expect(h.undo(setOf(p1, p2))).toEqual({ label: '构造点', pageId: 2 });
    expect(calls).toEqual(['undo 构造点 @ 第二页']);
  });

  it('交替动两页时按时间倒序走，而不是按页分组', () => {
    const p1 = pageNamed('第一页');
    const p2 = pageNamed('第二页', 2);
    const calls: string[] = [];
    const h = new History();
    h.push(mark('甲一', 1, calls));
    h.push(mark('乙一', 2, calls));
    h.push(mark('甲二', 1, calls));

    expect(h.undo(setOf(p1, p2))?.pageId).toBe(1);
    expect(h.undo(setOf(p1, p2))?.pageId).toBe(2);
    expect(h.undo(setOf(p1, p2))?.pageId).toBe(1);
    expect(calls).toEqual(['undo 甲二 @ 第一页', 'undo 乙一 @ 第二页', 'undo 甲一 @ 第一页']);
  });

  it('找不到页的那一格跳过并丢掉，时间线不会卡在一个用户看不见的原因上', () => {
    const p1 = pageNamed('第一页');
    const calls: string[] = [];
    const h = new History();
    h.push(mark('还在', 1, calls));
    h.push(mark('没了', 2, calls));

    expect(h.undo(setOf(p1))).toEqual({ label: '还在', pageId: 1 });
    // 第 2 页那一格被跳过（也就丢掉了），下一次撤销走到栈底
    expect(h.undo(setOf(p1))).toBeNull();
    expect(calls).toEqual(['undo 还在 @ 第一页']);
    expect(h.canRedo).toBe(true);
  });

  it('重做那一头同理：走得动的才走', () => {
    const p1 = pageNamed('第一页');
    const calls: string[] = [];
    const h = new History();
    h.push(mark('还在', 1, calls));
    h.push(mark('没了', 2, calls));
    h.undo(setOf(p1)); // 走一格、顺带丢掉「没了」
    h.undo(setOf(p1)); // 到底
    expect(h.canRedo).toBe(true);
    expect(h.redo(setOf(p1))).toEqual({ label: '还在', pageId: 1 });
    expect(calls).toEqual(['undo 还在 @ 第一页', 'do 还在 @ 第一页']);
  });
});
