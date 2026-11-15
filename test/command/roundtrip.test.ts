/**
 * 验收 9（agents.md 第 10 章）：连续 100 次各类操作 → 撤销 100 次回到初始 → 重做 100 次回到最终。
 *
 * 这一条要证明的是**栈的往返保真**，不是某一格的语义（那些各自有文件），所以刻意做三件事：
 * 1. **操作要杂**：构造（点、线段、中点）、移动、样式、标签、显隐、页级设置、删除，十种一轮、跑十轮；
 *    每一步都断言「栈上正好长了一格」。少一格的不是断言失败那么简单——它意味着有一类修改悄悄逃过了记账，
 *    而那一笔修改在用户那里是撤销不到的。
 * 2. **比对用整页指纹而不是抽查**：一百格走到底之后，每个 id 的 params / geometry / 退化 / 父序 / 全部 meta
 *    加上页级字段，必须与开局那份一字不差。
 * 3. **顺带钉住「撤销不重算」**（#100 与 3.3 的交点）：往返之后拿回来的 `Geometry` 必须还是**同一个对象**，
 *    而不是求值器重新算出来的等价值。值等价而引用换了，说明这一格是在别的父格已经变了之后重算的——
 *    那正是「撤销之后画面上有个东西悄悄换了位置」的来源。
 *
 * id 水位不往回退（3.2 的「永不复用」）也算这条验收的一部分：撤销一百步之后水位还得停在工作结束时的位置，
 * 否则新建的对象会踩进刚被删掉的那一格的依赖边里。
 *
 * 事件序列那一段（`liveMove` 中途不入栈、松手才算一格）归 `intents.test.ts`，那里跑的是真状态机；
 * 这里直接喂意图批次，因为要测的是「一百格走得回去」，不是鼠标怎么发。
 */

import { describe, expect, it } from 'vitest';
import { ObjType } from '../../src/core/objects/types';
import type { Params } from '../../src/core/objects/params';
import type { Geometry } from '../../src/core/geometry/geometry';
import { Page } from '../../src/document/page';
import type { ApplyOutcome } from '../../src/interaction/apply';
import type { ToolIntent } from '../../src/interaction/intents';
import { commit, type EditPlan } from '../../src/command/edit';
import { commitIntents } from '../../src/command/intents';
import { DragAnchor } from '../../src/command/drag_anchor';
import { setOf } from './page_set';
import { History } from '../../src/command/history';

const OPS = 100;
const CYCLES = 10;
const PER_CYCLE = 10;

const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const noParams = (type: ObjType): Params => ({ type, value: {} } as Params);

/** 整页指纹：行序按 id 升序固定下来，差别只要落在文档里就迟早会被读出来 */
function fingerprint(page: Page): string {
  const rows: string[] = [];
  for (const id of [...page.scene.idsInDepOrder()].sort((a, b) => a - b)) {
    const s = page.objectState(id);
    if (s === null) continue;
    rows.push(
      [
        id,
        JSON.stringify(s.node.params),
        JSON.stringify(s.node.geometry),
        s.node.state,
        s.node.degenerate?.reason ?? '-',
        s.node.parents.join(','),
        s.meta.label,
        s.meta.flags,
        JSON.stringify(s.meta.style),
        s.meta.unitOverride ?? '-',
        s.meta.animated ? 1 : 0,
        s.meta.animSpeed
      ].join('|')
    );
  }
  return `${JSON.stringify(page.pageState())}\n${rows.join('\n')}`;
}

/** 每一格当前的 `Geometry` 引用。往返之后比的就是「还是不是同一个对象」 */
function geometryRefs(page: Page): Map<number, Geometry> {
  const m = new Map<number, Geometry>();
  for (const id of page.scene.idsInDepOrder()) {
    const g = page.scene.node(id)?.geometry;
    if (g !== undefined && g !== null) m.set(id, g);
  }
  return m;
}

/** 一台装了撤销栈的文档：`step` 是唯一的记账入口，它顺手检查「这一笔确实长了」 */
function stage(): {
  page: Page;
  history: History;
  step: <R>(label: string, run: () => R) => R;
  labels: string[];
} {
  const page = Page.blank({ size: { width: 800, height: 600 }, scale: 40 });
  const history = new History();
  const done: string[] = [];

  const step = <R>(label: string, run: () => R): R => {
    const depth = history.depth;
    const value = run();
    if (history.depth !== depth + 1) throw new Error(`「${label}」之后栈深 ${history.depth}，期望 ${depth + 1}（空操作？还是没记账？）`);
    done.push(label);
    return value;
  };

  return { page, history, step, labels: done };
}

/** 一百步「各类操作」：十种一轮，每轮的对象与取值都不同（同值重复会被 `sameSnapshots` 判成空操作） */
function hundredOps(): {
  page: Page;
  history: History;
  labels: string[];
  start: string;
  final: string;
  refs: Map<number, Geometry>;
  lastId: number;
} {
  const { page, history, step, labels } = stage();
  const feed = (intents: readonly ToolIntent[]): ApplyOutcome => commitIntents(page, history, intents, new DragAnchor());
  const edit = <R>(plan: EditPlan<R>, mutate: () => R): R => commit(page, history, { ...plan, run: mutate });
  const make = (type: ObjType, params: Params, parents: readonly number[]): number => {
    const out = feed([{ kind: 'construct', type, parents, params }]);
    if (!out.ok) throw new Error(`构造失败：${out.error.reason}`);
    return out.ids.at(-1) as number;
  };

  const start = fingerprint(page);
  for (let i = 0; i < CYCLES; i++) {
    const A = step(`构造自由点 ${i}`, () => make(ObjType.FREE_POINT, free(i * 2, 0), []));
    const B = step(`构造自由点 ${i} 之二`, () => make(ObjType.FREE_POINT, free(i * 2 + 1, 3), []));
    const S = step(`构造线段 ${i}`, () => make(ObjType.SEGMENT, noParams(ObjType.SEGMENT), [A, B]));
    const M = step(`构造中点 ${i}`, () => make(ObjType.MIDPOINT, noParams(ObjType.MIDPOINT), [A, B]));

    step(`移动 ${i}`, () => feed([{ kind: 'endMove', id: A, from: { x: i * 2, y: 0 }, to: { x: i * 2 + 0.5, y: 0.5 } }]));
    step(`改线宽 ${i}`, () => edit({ label: `改线宽 ${i}`, ids: [S] }, () => page.setStyle(S, { lineWidth: (i % 5) + 2 })));
    step(`改标签 ${i}`, () => edit({ label: `改标签 ${i}`, ids: [M] }, () => page.setLabel(M, `M${i}`)));
    step(`隐藏 ${i}`, () => edit({ label: `隐藏 ${i}`, ids: [M] }, () => page.setVisible([M], false)));
    // 从 1 起：`Page.blank` 的 `grid_mode` 是 0（none），拿 0 当第一轮的值就是一次空操作
    step(`网格图案 ${i}`, () => edit({ label: `网格图案 ${i}` }, () => page.setGridMode((i % 3) + 1)));
    step(`删除线段 ${i}`, () => edit({ label: `删除线段 ${i}`, ids: [S] }, () => page.remove([S])));
  }

  return { page, history, labels, start, final: fingerprint(page), refs: geometryRefs(page), lastId: page.scene.lastId };
}

const undoOnce = (page: Page, history: History) => history.undo(setOf(page));
const redoOnce = (page: Page, history: History) => history.redo(setOf(page));

describe('验收 9：100 次操作 → 撤销 100 次 → 重做 100 次', () => {
  it('十种操作各来十轮，栈上正好一百格', () => {
    const { labels } = hundredOps();
    expect(labels.length).toBe(OPS);
    expect(new Set(labels.map((s) => s.replace(/\d+/g, ''))).size).toBe(PER_CYCLE);
  });

  it('一百步杂操作：撤销到底回到开局，重做到底回到收场', () => {
    const { page, history, start, final, refs, lastId } = hundredOps();
    expect(history.depth).toBe(OPS);
    expect(refs.size).toBeGreaterThan(0);

    for (let i = 0; i < OPS; i++) {
      const back = undoOnce(page, history);
      if (back === null) throw new Error(`第 ${i + 1} 次撤销就没有了`);
      expect(back.pageId).toBe(page.pageId);
    }
    expect(history.canUndo).toBe(false);
    expect(fingerprint(page)).toBe(start);
    // 3.2：撤销不回收 id，水位停在工作结束时的位置
    expect(page.scene.lastId).toBe(lastId);

    for (let i = 0; i < OPS; i++) {
      if (redoOnce(page, history) === null) throw new Error(`第 ${i + 1} 次重做就没有了`);
    }
    expect(history.canRedo).toBe(false);
    expect(history.depth).toBe(OPS);
    expect(fingerprint(page)).toBe(final);

    // 「装回状态」而不是「反向执行」：往返之后每一格的几何还是同一个对象
    const drifted = [...refs].filter(([id, g]) => page.scene.node(id)?.geometry !== g).map(([id]) => id);
    expect(drifted).toEqual([]);
  });

  it('撤销一半停下：报的是那一步的名字，往下仍走得回最终', () => {
    const { page, history, final } = hundredOps();
    for (let i = 0; i < OPS / 2; i++) undoOnce(page, history);

    expect(history.depth).toBe(OPS / 2);
    // 每轮十步，第 50 步（下标 49）是第 5 轮的「删除线段 4」，第 51 步是第 6 轮的第一个构造。
    // 构造那一步报的是命令层自己拼的那句「构造自由点」（`describe`），不是用例里带序号的步骤名
    expect(history.undoLabel()).toBe('删除线段 4');
    expect(history.redoLabel()).toBe('构造自由点');

    for (let i = 0; i < OPS / 2; i++) expect(redoOnce(page, history)?.label).toBeTruthy();
    expect(fingerprint(page)).toBe(final);
  });

  it('走完一百格往返之后栈照样能用：新的一步撤销得回去，回去的正是重做出来的那一份', () => {
    const { page, history, start, final } = hundredOps();
    for (let i = 0; i < OPS; i++) undoOnce(page, history);
    for (let i = 0; i < OPS; i++) redoOnce(page, history);
    expect(fingerprint(page)).toBe(final);

    const depth = history.depth;
    commit(page, history, { label: '新建一个点', run: () => page.add(free(9, 9)) });
    expect(history.depth).toBe(depth + 1);
    expect(history.undoLabel()).toBe('新建一个点');
    expect(history.canRedo).toBe(false);

    expect(undoOnce(page, history)?.label).toBe('新建一个点');
    expect(fingerprint(page)).toBe(final);
    // 一直撤到底仍然是开局那一份：一百格之外新加的这一格没有把时间线弄乱
    for (let i = 0; i < OPS; i++) undoOnce(page, history);
    expect(fingerprint(page)).toBe(start);
  });
});
