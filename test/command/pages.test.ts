/**
 * 清单命令（M5-B：第 207 行「页面操作也必须可撤销」与 2.16「撤销栈在多页面间正确工作」的接缝）。
 *
 * 分两种容器写：
 * - `installList` / `sameList` 的机械部分跑在 `FakeSet` 上。那几条断言要的是「attach 对已在的页是挪、
 *   对不在的页是装回」这种纯粹的下标算术，扯上口径与 `.gsb` 只会让失败原因变得难读。
 * - 凡是涉及**页号与实例**的（#103）都跑在真 `Document` 上：假容器不会分配页号，也就说不出
 *   「撤掉删除之后拿回来的还是那一页，页号没有倒退」这句话。
 *
 * 另一条贯穿全篇的判据：**没真的改变就不许在栈上占一格**（与 `sameSnapshots` 同一条，第 6 章）。
 */

import { describe, expect, it } from 'vitest';
import { commit } from '../../src/command/edit';
import { History } from '../../src/command/history';
import {
  captureList,
  commitList,
  installList,
  ListCommand,
  NO_PAGE,
  sameList,
  type ListState
} from '../../src/command/pages';
import { ObjType } from '../../src/core/objects/types';
import type { Params } from '../../src/core/objects/params';
import { Document } from '../../src/document/document';
import { Page } from '../../src/document/page';
import { setOf } from './page_set';

const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });

const lone = (pageId: number): Page => Page.blank({ pageId, size: { width: 400, height: 300 } });
const newDoc = (): Document => Document.blank({ size: { width: 400, height: 300 } });

/** 手搓一格清单（`installList` 的输入形状，不必经过 `captureList`） */
const cell = (order: readonly number[], current: number, pages: readonly Page[]): ListState => ({
  order,
  current,
  pages: new Map(pages.map((p) => [p.pageId, p]))
});

describe('captureList / sameList', () => {
  it('拍的正是「有哪几页、什么次序、看着哪一页」，而 pages 扣的是实例本身', () => {
    const doc = newDoc();
    const second = doc.newPage();
    const snap = captureList(doc);
    expect(snap.order).toEqual([1, 2]);
    expect(snap.current).toBe(2);
    expect([...snap.pages.keys()]).toEqual([1, 2]);
    // 这一条是 #103 的全部依赖：快照里若存的是记录而不是实例，撤销删除就得重造一页
    expect(snap.pages.get(2)).toBe(second);
  });

  it('次序与当前页之外都不算变化：同序同焦点就是同一格', () => {
    const a = lone(1);
    const b = lone(2);
    expect(sameList(cell([1, 2], 1, [a, b]), cell([1, 2], 1, [a, b]))).toBe(true);
    expect(sameList(cell([1, 2], 1, [a, b]), cell([2, 1], 1, [a, b]))).toBe(false);
    expect(sameList(cell([1, 2], 1, [a, b]), cell([1, 2], 2, [a, b]))).toBe(false);
    expect(sameList(cell([1], 1, [a]), cell([1, 2], 1, [a, b]))).toBe(false);
  });

  it('NO_PAGE 是合法的哨兵：0 不是页号，容器据此拒绝把焦点搬走（3.2）', () => {
    const doc = newDoc();
    doc.newPage();
    expect(doc.setCurrent(NO_PAGE)).toBe(false);
    expect(doc.currentId).toBe(2);
  });
});

describe('installList', () => {
  it('第一步的 attach 一鱼两吃：已在清单里是「挪到那格」，不在的是「装回那个实例」', () => {
    const a = lone(1);
    const b = lone(2);
    const set = setOf(a, b);
    installList(set, cell([2, 1], 1, [a, b]));
    expect(set.order()).toEqual([2, 1]);
    // 挪动不换手：清单里住的还是原来那两个对象
    expect(set.page(1)).toBe(a);
    expect(set.page(2)).toBe(b);
  });

  it('目标里没有的那几页被摘掉，留下的那些仍按目标的次序（撤销新建、重做删除都走这条）', () => {
    const a = lone(1);
    const b = lone(2);
    const c = lone(3);
    const set = setOf(a, b, c);
    const target = captureList(set);
    set.detach(2);
    set.detach(3);
    expect(set.order()).toEqual([1]);
    installList(set, target);
    expect(set.order()).toEqual([1, 2, 3]);
    expect(set.page(2)).toBe(b);
    expect(set.page(3)).toBe(c);
  });

  it('当前页是三步里最后写的：前两步动过的焦点都被它盖掉', () => {
    const a = lone(1);
    const b = lone(2);
    const c = lone(3);
    const set = setOf(a, b, c);
    set.setCurrent(3);
    // 摘掉 c 会把焦点推回第 2 格，attach 又可能挪走它——最后必须由 target.current 说了算
    installList(set, cell([1, 2], 2, [a, b]));
    expect(set.order()).toEqual([1, 2]);
    expect(set.currentId).toBe(2);
    installList(set, cell([1, 2], 1, [a, b]));
    expect(set.currentId).toBe(1);
  });

  it('快照里扣着而清单上没有的那一页，装回来用的还是那个实例（#103 的机械半边）', () => {
    const a = lone(1);
    const b = lone(2);
    const set = setOf(a);
    installList(set, cell([1, 2], 2, [a, b]));
    expect(set.page(2)).toBe(b);
    expect(set.currentId).toBe(2);
  });
});

describe('commitList', () => {
  it('没真的改变就不登记；登记的那一格带的是 run 报上来的页号', () => {
    const doc = newDoc();
    const history = new History();
    commitList(doc, history, { label: '跳到第 1 页', run: () => (doc.gotoIndex(0) ? doc.currentId : NO_PAGE) });
    expect(history.canUndo).toBe(false);

    commitList(doc, history, { label: '新建页面', run: () => doc.newPage().pageId });
    expect(history.undoLabel()).toBe('新建页面');
    expect(history.depth).toBe(1);
    expect(history.undo(doc)).toEqual({ label: '新建页面', pageId: 2 });
    expect(doc.order()).toEqual([1]);
    history.redo(doc);
    expect(doc.order()).toEqual([1, 2]);
  });

  it('撤销「删除页面」装回的是同一个实例：页号、页里的对象都不必重来（#103）', () => {
    const doc = newDoc();
    const history = new History();
    commitList(doc, history, { label: '新建页面', run: () => doc.newPage().pageId });
    const second = doc.page(2)!;
    const pointId = second.add(free(1, 1)).id;
    commitList(doc, history, { label: '删除页面 2', run: () => (doc.remove(2) ? 2 : NO_PAGE) });
    expect(doc.order()).toEqual([1]);

    expect(history.undo(doc)?.label).toBe('删除页面 2');
    expect(doc.page(2)).toBe(second);
    expect(doc.page(2)?.items().map((i) => i.id)).toEqual([pointId]);
    // 撤回来之后新建的第三页拿到的是 3：那个 2 从来没有被退还给分配器
    expect(doc.newPage().pageId).toBe(3);
  });

  it('两条相邻的新建不合并：撤一步只回来一页', () => {
    const doc = newDoc();
    const history = new History();
    commitList(doc, history, { label: '新建页面 2', run: () => doc.newPage().pageId });
    commitList(doc, history, { label: '新建页面 3', run: () => doc.newPage().pageId });
    expect(history.depth).toBe(2);
    expect(history.undo(doc)?.label).toBe('新建页面 3');
    expect(doc.order()).toEqual([1, 2]);
    expect(history.undo(doc)?.label).toBe('新建页面 2');
    expect(doc.order()).toEqual([1]);
  });

  it('清单命令与内容命令挤在同一处也不合并：改一页的内容不该把整页的存亡撤掉', () => {
    const doc = newDoc();
    const history = new History();
    commitList(doc, history, { label: '新建页面', run: () => doc.newPage().pageId });
    commit(doc.page(2)!, history, { label: '新建点', run: () => doc.page(2)!.add(free(1, 1)) });
    expect(history.depth).toBe(2);
    expect(history.undo(doc)?.label).toBe('新建点');
    expect(doc.order()).toEqual([1, 2]);
    expect(doc.page(2)?.items()).toHaveLength(0);
  });

  it('ListCommand 永远落得下去，哪怕清单里一页都没有——它落的正是「哪几页存在」', () => {
    const doc = newDoc();
    const history = new History();
    commitList(doc, history, { label: '新建页面', run: () => doc.newPage().pageId });
    const cmd = new ListCommand({
      label: '一页都没有',
      pageId: 2,
      before: captureList(doc),
      after: captureList(Document.blank())
    });
    // 两个方法都声明成不收参数：清单命令既不需要「那一页还在不在」的判断，也没有可合并的对象
    expect(cmd.resolves()).toBe(true);
    expect(cmd.coalesceWith()).toBeNull();
    const empty = setOf();
    cmd.do(empty);
    expect(empty.order()).toEqual([1]);
    cmd.undo(empty);
    expect(empty.order()).toEqual([1, 2]);
    expect(empty.currentId).toBe(2);
    expect(empty.page(2)).toBe(doc.page(2));
  });
});

describe('跨页的撤销栈（2.16）', () => {
  it('栈顶那一步的页已经不在了：跳过它、丢掉它，撤掉下面那格，别的页一动不动（#104）', () => {
    const doc = newDoc();
    const history = new History();
    commitList(doc, history, { label: '新建页面 2', run: () => doc.newPage().pageId });
    const second = doc.page(2)!;
    commit(second, history, { label: '新建点', run: () => second.add(free(1, 1)) });
    commitList(doc, history, { label: '删除页面 2', run: () => (doc.remove(2) ? 2 : NO_PAGE) });
    const first = doc.page(1)!;
    commit(first, history, { label: '页 1 上建个点', run: () => first.add(free(7, 8)) });

    expect(history.undo(doc)?.label).toBe('页 1 上建个点');
    expect(history.undo(doc)?.label).toBe('删除页面 2');
    expect(doc.order()).toEqual([1, 2]);
    // 撤掉「删除」之后栈顶换成了页 2 上那条内容命令；此时别处把页 2 又摘了一次（不登记的账，
    // 容器侧完全可能：打开一份只有一页的文件、或撤销栈之外的清理）。那条落不下去，只能跳过
    doc.remove(2);
    expect(history.undo(doc)?.label).toBe('新建页面 2');
    expect(doc.order()).toEqual([1]);
    // 跳过不等于把下面那格也吞掉：页 1 上那一步该撤的照撤（这一格是刚撤掉的「页 1 上建个点」的结果）
    expect(first.items()).toHaveLength(0);
    // 而重做照常：清单命令扣着页 2 的实例，那一页连同它的点一起回来
    expect(history.redo(doc)?.label).toBe('新建页面 2');
    expect(doc.order()).toEqual([1, 2]);
    expect(doc.page(2)?.items()).toHaveLength(1);
  });

  it('跳页只认清单里有的页号：切得过去就切，切不过去就不动焦点（#105）', () => {
    const doc = newDoc();
    const history = new History();
    commitList(doc, history, { label: '新建页面', run: () => doc.newPage().pageId });
    commitList(doc, history, { label: '删除页面 1', run: () => (doc.remove(1) ? 1 : NO_PAGE) });
    expect(doc.order()).toEqual([2]);
    // 撤掉删除：页 1 回来，焦点写在快照里（事前看着的是页 2）
    const step = history.undo(doc);
    expect(step?.pageId).toBe(1);
    expect(doc.currentId).toBe(2);
    expect(doc.setCurrent(step!.pageId)).toBe(true);
    expect(doc.currentId).toBe(1);
    expect(doc.setCurrent(999)).toBe(false);
    expect(doc.currentId).toBe(1);
  });
});
