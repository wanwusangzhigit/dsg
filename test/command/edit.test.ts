/**
 * `commit()` 与 `EditCommand`（agents.md 第 6 章、裁决 #98 与 #100）。
 *
 * 这里测的是「一次修改怎么变成撤销栈里的那一格」，不涉及鼠标事件（那是 `intents.test.ts`）
 * 也不涉及栈的走法（那是 `history.test.ts`）。钉住的四件事：
 * 1. **做完才登记**，所以 `do` 与 `undo` 都是赋值；返回值原样交回，命令层不参与成败判断；
 * 2. **新对象靠 id 水位认领**而不是靠调用方汇报——画歪那一笔没汇报任何东西，但它必须可撤销；
 * 3. **空操作不进栈**，代价是一句「按了没反应」的台阶也不会多；
 * 4. **游标与标签的纪律**：撤销不回退 id 与配色游标（#98），重做才收拾标签撞车（#99）。
 *
 * 标签那两条直接调用 `cmd.undo` / `cmd.do`，没走 `History`：`push` 会清掉重做栈，
 * 于是「撤销 → 由别的写者（载入、将来的粘贴）补上同一个字母 → 重做」这条序列在栈上走不出来，
 * 而 #99 要保的正是那条序列里的行为，所以这里测的是 `EditCommand` 的契约本身。
 */

import { describe, expect, it } from 'vitest';
import { ObjType } from '../../src/core/objects/types';
import type { Params } from '../../src/core/objects/params';
import { Page } from '../../src/document/page';
import type { ToolIntent } from '../../src/interaction/intents';
import { commit, EditCommand, type Command } from '../../src/command/edit';
import { History } from '../../src/command/history';
import { setOf } from './page_set';

const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const noParams = (type: ObjType): Params => ({ type, value: {} } as Params);
const newPage = (pageId = 1) => Page.blank({ size: { width: 800, height: 600 }, scale: 40, pageId });

/** 只收不改：`commit` 要的只是「有人接住这条命令」 */
function sink(): { cmds: Command[]; push(c: Command): void } {
  const cmds: Command[] = [];
  return { cmds, push: (c) => void cmds.push(c) };
}

const construct = (type: ObjType, parents: readonly (number | { x: number; y: number })[]): ToolIntent => ({
  kind: 'construct',
  type,
  parents,
  params: noParams(type)
});

describe('commit：跑完才登记', () => {
  it('返回值原样交回，栈上多一格，标签就是给定的那一句', () => {
    const page = newPage();
    const { cmds, push } = sink();
    const r = commit(page, { push }, { label: '构造点', run: () => page.add(free(1, 1)) });

    expect(r).toEqual({ id: 1, ok: true });
    expect(cmds.length).toBe(1);
    expect(cmds[0]!.label).toBe('构造点');
  });

  it('什么都不改就不进栈：把已经红色的改回红色、把 2 格线宽改成 2 格', () => {
    const page = newPage();
    const A = page.add(free(0, 0)).id;
    const { lineWidth, strokeColor } = page.styleOf(A);
    const { cmds, push } = sink();

    commit(page, { push }, { label: '线宽', ids: [A], run: () => page.setStyle(A, { lineWidth }) });
    commit(page, { push }, { label: '颜色', ids: [A], run: () => page.setStyle(A, { strokeColor }) });
    commit(page, { push }, { label: '网格', run: () => page.setGridMode(page.view.gridMode) });
    commit(page, { push }, { label: '没人动', run: () => 'x' as const });

    expect(cmds.length).toBe(0);
  });

  it('新对象靠 id 水位认领：`ids` 与 `roots` 都空着也照样记全（构造不汇报自己建了谁）', () => {
    const page = newPage();
    const { cmds, push } = sink();
    const id = commit(page, { push }, { label: '构造点', run: () => page.add(free(2, 3)).id });
    expect(id).toBe(1);

    const cmd = cmds[0]!;
    expect(page.scene.has(1)).toBe(true);
    cmd.undo(setOf(page));
    expect(page.scene.has(1)).toBe(false);
    cmd.do(setOf(page));
    // 3.2：id 永不复用，重做装回来的还是原来那个编号
    expect(page.scene.has(1)).toBe(true);
    expect(page.scene.lastId).toBe(1);
  });

  it('画歪那一笔：构造失败、退化对象留在文档里（3.3），于是它也留下一条命令', () => {
    const page = newPage();
    const A = page.add(free(0, 0)).id;
    const B = page.add(free(0, 0)).id;
    const h = new History();

    const out = commit(page, h, {
      label: '构造线段',
      roots: [A, B],
      run: () => page.apply([construct(ObjType.SEGMENT, [A, B])])
    });
    expect(out.ok).toBe(false);
    const seg = page.scene.lastId;
    expect(page.scene.node(seg)!.state).toBe('invalid');

    expect(h.depth).toBe(1);
    h.undo(setOf(page));
    expect(page.scene.has(seg)).toBe(false);
    expect(page.scene.has(A)).toBe(true);
  });

  it('失败即整批回滚的隐式点：文档回到点击之前，所以栈上不多那一格（#73 与撤销栈是同一句话）', () => {
    const page = newPage();
    const h = new History();

    const out = commit(page, h, {
      label: '构造线段',
      run: () => page.apply([construct(ObjType.SEGMENT, [{ x: 0, y: 0 }, { x: 0, y: 0 }])])
    });

    expect(out.ok).toBe(false);
    expect(h.depth).toBe(0);
    expect(page.scene.objectCount).toBe(0);
  });

  it('命令记住自己动的是哪一页（2.16 的最后一条：撤销栈要能在多页面间正确工作）', () => {
    const page = newPage(7);
    const { cmds, push } = sink();
    commit(page, { push }, { label: '构造点', run: () => page.add(free(0, 0)) });
    expect(cmds[0]!.pageId).toBe(7);
  });

  it('那一页不在清单里时这一格落不下去，两个方向都不动别的页（#104）', () => {
    const page = newPage(7);
    const other = newPage(8);
    const { cmds, push } = sink();
    commit(page, { push }, { label: '构造点', run: () => page.add(free(0, 0)) });
    const cmd = cmds[0]!;

    expect(cmd.resolves(setOf(page))).toBe(true);
    expect(cmd.resolves(setOf(other))).toBe(false);
    // `resolves` 为 false 时 `History` 会跳过这一格，但命令自己被直接调用时也得什么都不改
    cmd.do(setOf(other));
    cmd.undo(setOf(other));
    expect(page.scene.has(1)).toBe(true);
    expect(other.scene.objectCount).toBe(0);
  });
});

describe('游标与标签的纪律', () => {
  it('撤销不回退配色游标：撤销后新画的对象不会与重做回来的那个撞色（#98）', () => {
    const page = newPage();
    const h = new History();
    const p1 = commit(page, h, { label: '构造点', run: () => page.add(free(0, 0)).id });
    const c1 = page.styleOf(p1).strokeColor;

    h.undo(setOf(page));
    const p2 = commit(page, h, { label: '构造点', run: () => page.add(free(5, 5)).id });
    // 快照里没有游标，所以撤销不会把它拨回去；第二个点因此拿到下一个颜色而不是与第一个撞色
    expect(page.styleOf(p2).strokeColor).not.toBe(c1);
  });

  it('重做收拾标签撞车：装回来的那个改名，而不是把顶上来的那个挤掉（#99）', () => {
    const page = newPage();
    const { cmds, push } = sink();
    const p1 = commit(page, { push }, { label: '构造点', run: () => page.add(free(0, 0)).id });
    expect(page.labelOf(p1)).toBe('A');

    const cmd = cmds[0]!;
    cmd.undo(setOf(page));
    const p2 = page.add(free(5, 5)).id; // 空出来的 A 被后来的写者顶上了
    expect(page.labelOf(p2)).toBe('A');

    cmd.do(setOf(page));
    expect(page.labelOf(p2)).toBe('A');
    expect(page.labelOf(p1)).toBe('B');
    expect(page.labelOf(p1)).not.toBe(page.labelOf(p2));
  });

  it('用户手打的标签不会被重做改名：撞车时改的是自动标签那一个', () => {
    const page = newPage();
    const { cmds, push } = sink();
    const p1 = commit(page, { push }, {
      label: '构造点',
      run: () => {
        const id = page.add(free(0, 0)).id;
        page.setLabel(id, '焦点');
        return id;
      }
    });
    expect(page.labelOf(p1)).toBe('焦点');

    const cmd = cmds[0]!;
    cmd.undo(setOf(page));
    page.setLabel(page.add(free(5, 5)).id, '焦点'); // 手写的重名本来就允许（2.13 没有唯一性要求）
    cmd.do(setOf(page));
    expect(page.labelOf(p1)).toBe('焦点');
  });

  it('不撞车时重做一次也不许改标签：撤销/重做不是改名', () => {
    const page = newPage();
    const { cmds, push } = sink();
    const p1 = commit(page, { push }, { label: '构造点', run: () => page.add(free(0, 0)).id });
    const cmd = cmds[0]!;
    cmd.undo(setOf(page));
    cmd.do(setOf(page));
    cmd.do(setOf(page));
    expect(page.labelOf(p1)).toBe('A');
  });
});

describe('coalesceWith：连续同类修改折成一格', () => {
  /** 同一格的两次拖动：`before` 取最早、`after` 取最新，中间那一格应当消失 */
  const moveTo = (page: Page, id: number, to: { x: number; y: number }, push: (c: Command) => void) =>
    commit(page, { push }, {
      label: '移动',
      roots: [id],
      coalesceKey: `move:${id}`,
      run: () => page.apply([{ kind: 'endMove', id, from: { x: 0, y: 0 }, to }])
    });

  it('同页同键：最早的事前 → 最新的事后，撤销一次直接回到起点', () => {
    const page = newPage();
    const A = page.add(free(0, 0)).id;
    const h = new History();
    moveTo(page, A, { x: 1, y: 0 }, (c) => h.push(c));
    moveTo(page, A, { x: 2, y: 0 }, (c) => h.push(c));

    expect(h.depth).toBe(1);
    h.undo(setOf(page));
    expect(page.scene.node(A)!.params).toEqual(free(0, 0));
  });

  it('键不同不合并；没有键也不合并', () => {
    const page = newPage();
    const A = page.add(free(0, 0)).id;
    const { cmds, push } = sink();
    commit(page, { push }, { label: '一', roots: [A], coalesceKey: 'k1', run: () => page.setStyle(A, { lineWidth: 3 }) });
    commit(page, { push }, { label: '二', roots: [A], coalesceKey: 'k2', run: () => page.setStyle(A, { lineWidth: 5 }) });
    commit(page, { push }, { label: '三', roots: [A], run: () => page.setStyle(A, { lineWidth: 7 }) });

    expect(cmds.length).toBe(3);
    expect(cmds[0]!.coalesceWith!(cmds[1]!)).toBeNull();
    expect(cmds[1]!.coalesceWith!(cmds[2]!)).toBeNull();
  });

  it('跨页不合并：两条命令各属于一页，折在一起就不知道要装回哪一张纸', () => {
    const p1 = newPage(1);
    const p2 = newPage(2);
    const a = p1.add(free(0, 0)).id;
    const b = p2.add(free(0, 0)).id;
    const { cmds, push } = sink();
    commit(p1, { push }, { label: '一', roots: [a], coalesceKey: 'same', run: () => p1.setStyle(a, { lineWidth: 3 }) });
    commit(p2, { push }, { label: '二', roots: [b], coalesceKey: 'same', run: () => p2.setStyle(b, { lineWidth: 3 }) });

    expect(cmds.length).toBe(2);
    expect(cmds[0]!.coalesceWith!(cmds[1]!)).toBeNull();
  });

  it('合并出来的是新的 `EditCommand`，两条 originals 不被改写', () => {
    const page = newPage();
    const A = page.add(free(0, 0)).id;
    const origin = page.styleOf(A).lineWidth;
    const { cmds, push } = sink();
    commit(page, { push }, { label: '一', roots: [A], coalesceKey: 'k', run: () => page.setStyle(A, { lineWidth: 3 }) });
    commit(page, { push }, { label: '二', roots: [A], coalesceKey: 'k', run: () => page.setStyle(A, { lineWidth: 5 }) });

    const merged = cmds[0]!.coalesceWith!(cmds[1]!);
    expect(merged).toBeInstanceOf(EditCommand);
    expect(merged).not.toBe(cmds[0]);
    expect(merged!.label).toBe('一');
    expect(page.styleOf(A).lineWidth).toBe(5);

    merged!.undo(setOf(page));
    expect(page.styleOf(A).lineWidth).toBe(origin);
    merged!.do(setOf(page));
    expect(page.styleOf(A).lineWidth).toBe(5);
  });
});
