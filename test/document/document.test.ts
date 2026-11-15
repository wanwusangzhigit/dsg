/**
 * 多页面容器（agents.md 2.11 + 8.3 + 裁决 #102 / #103 / #106 / #107）。
 *
 * 这一层只有一件事可测：**谁记得有几页**。所以断言全落在三处最容易分叉的地方——
 * 页号、共享的口径、焦点。撤销栈怎么在这些页之间走是 `test/command/pages.test.ts` 的事，
 * 这里只保证容器本身给得出一份自洽的清单。
 *
 * 特别钉住的两条：
 * - **口径是同一个对象**（#102）。判据用引用相等（`toBe`）而不是「改一处另一处读得到」：
 *   后者在「保存时挑一份写回」那种实现下也能通过，而丢数据的正是那条路。
 * - **删掉一页之后焦点落在哪**（#106 的另一半）。规范没写，但用户一眼就看得出来。
 */

import { describe, expect, it } from 'vitest';
import { ObjType } from '../../src/core/objects/types';
import type { Params } from '../../src/core/objects/params';
import { Document } from '../../src/document/document';
import { defaultCaliber, type Caliber } from '../../src/document/page';
import { read, write } from '../../src/io/gsb/doc';
import {
  defaultDocs,
  defaultExtras,
  defaultHead,
  defaultMeta,
  defaultView,
  type DecodedObject,
  type ForeignObject,
  type GsbDocument,
  type PageRecord
} from '../../src/io/gsb/model';
import { expectFOk } from '../io/helpers';

const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });

const idsOf = (doc: Document): number[] => [...doc.order()];
const namesOf = (doc: Document): string[] => doc.pages().map((p) => p.name);

function decoded(id: number, params: Params): DecodedObject {
  return { ...defaultHead(id), kind: 'decoded', id, type: params.type, params, extras: defaultExtras(), parents: [], label: '' };
}

/** 内核装不来的对象（8.5 的 foreign）。#107 要证明复制一页不把这些字节洗掉 */
function foreign(id: number, rawType: number): ForeignObject {
  return { ...defaultHead(id), kind: 'foreign', id, rawType, payload: new Uint8Array([rawType, 1, 2, 3]), why: 'unknown_type', parents: [], label: '' };
}

function pageRecord(pageId: number, name: string, objects: (DecodedObject | ForeignObject)[]): PageRecord {
  return { pageId, name, flags: 1, view: defaultView(), objects };
}

function gsb(pages: PageRecord[], docs = defaultDocs(pages.length || 1)): GsbDocument {
  return { meta: defaultMeta(0), docs, pages, opaque: [] };
}

describe('新建文档', () => {
  it('空白文档恰好一页：页号 1、就是当前页、名字带编号', () => {
    const doc = Document.blank();
    expect(doc.pageCount).toBe(1);
    expect(idsOf(doc)).toEqual([1]);
    expect(doc.current.pageId).toBe(1);
    expect(doc.index).toBe(0);
    expect(doc.current.name).toBe('页面 1');
  });

  it('点名首页名字的只有 `blank({ name })` 这一条路（外壳按文档标题起名时用）', () => {
    const doc = Document.blank({ name: '演示' });
    expect(doc.current.name).toBe('演示');
    expect(doc.current.pageId).toBe(1);
  });
});

describe('新建页与页号', () => {
  it('新页接在当前页右边并成为当前页', () => {
    const doc = Document.blank();
    const second = doc.newPage();
    expect(idsOf(doc)).toEqual([1, 2]);
    expect(doc.currentId).toBe(2);
    expect(second.pageId).toBe(2);
    // 焦点回到最左，新页就落在第 1 格：落点是「当前页之后」，不是「清单末尾」
    doc.gotoIndex(0);
    expect(doc.newPage().pageId).toBe(3);
    expect(idsOf(doc)).toEqual([1, 3, 2]);
    expect(doc.currentId).toBe(3);
  });

  it('页号单调递增、永不复用（3.2 搬到页上，#103）', () => {
    const doc = Document.blank();
    const a = doc.newPage();
    const b = doc.newPage();
    expect([a.pageId, b.pageId]).toEqual([2, 3]);
    expect(doc.remove(b.pageId)).toBe(true);
    // 删掉第 3 页之后再新建，拿到的是 4 而不是 3：撤销栈里那条「第 3 页的构造」还指望着 3 只属于那一页
    expect(doc.newPage().pageId).toBe(4);
  });

  it('新页与副本的名字不撞车：标签栏要能认出哪一格是哪页', () => {
    const doc = Document.blank({ name: '页面 2' });
    expect(doc.newPage().name).toBe('页面 2 2');
    expect(doc.duplicate(1)!.name).toBe('页面 2 副本');
    expect(doc.duplicate(1)!.name).toBe('页面 2 副本 2');
  });

  it('给 `at` 就插在那一格', () => {
    const doc = Document.blank();
    doc.newPage();
    doc.gotoIndex(0);
    const inserted = doc.newPage(2);
    expect(inserted.pageId).toBe(3);
    expect(idsOf(doc)).toEqual([1, 2, 3]);
    expect(doc.currentId).toBe(3);
  });
});

describe('口径共享（#102）', () => {
  it('每一页拿到的是同一个 `Caliber` 对象', () => {
    const doc = Document.blank();
    const second = doc.newPage();
    expect(second.caliber).toBe(doc.current.caliber);
    expect(second.docs).toBe(doc.current.docs);
    // `page.docs` 只是那个共享对象的读出口：两次取用也得是同一个对象，否则 `setCaliber` 写的不是全局那一份
    expect(doc.pages()[1]!.docs).toBe(doc.pages()[0]!.docs);
  });

  it('在一页改网格间距与小数位，另一页立刻读到；`setPageState` 也不换引用', () => {
    const doc = Document.blank();
    const second = doc.newPage();
    doc.current.setCaliber({ gridSpacing: 7 });
    expect(second.docs.gridSpacing).toBe(7);
    second.setCaliber({ decimals: 5 });
    expect(doc.current.defaultDecimals).toBe(5);

    // 撤销一条命令会走 `setPageState`。它若是 `this.caliber = s.caliber` 就把共享打破了——引用必须还是那一个
    const state = second.pageState();
    second.setCaliber({ gridSpacing: 9, decimals: 1 });
    second.setPageState(state);
    expect(second.docs).toBe(doc.current.docs);
    expect(second.docs.gridSpacing).toBe(7);
    expect(doc.current.defaultDecimals).toBe(5);
  });

  it('从文件装配时口径来自那一份 DOCS，而不是各页各起一份', () => {
    const docs = defaultDocs(2);
    docs.gridSpacing = 3;
    docs.angleUnit = 1;
    const { doc } = Document.fromGsb(gsb([pageRecord(1, '甲', []), pageRecord(2, '乙', [])], docs));
    expect(doc.pages()[1]!.docs.gridSpacing).toBe(3);
    expect(doc.pages()[1]!.docs).toBe(doc.pages()[0]!.docs);
    expect(doc.toGsb(defaultMeta(0)).docs).toBe(docs);
  });

  it('defaultDecimals 走完字节往返仍在：改过一次之后 toGsb 带走，fromGsb 装回同一个数（M5-E2）', () => {
    const src = Document.blank();
    src.current.setCaliber({ decimals: 6 });
    expect(src.current.docs.defaultDecimals).toBe(6);
    const bytes = write(src.toGsb(defaultMeta(0)));
    const back = expectFOk(read(bytes));
    const rebuilt = Document.fromGsb(back.doc);
    expect(rebuilt.doc.current.defaultDecimals).toBe(6);
    expect(rebuilt.doc.toGsb(defaultMeta(0)).docs.defaultDecimals).toBe(6);
    // 撤销装回的那一格也在这份 docs 里：pageState 不再需要单独记一份
    const state = rebuilt.doc.current.pageState();
    rebuilt.doc.current.setCaliber({ decimals: 2 });
    rebuilt.doc.current.setPageState(state);
    expect(rebuilt.doc.current.defaultDecimals).toBe(6);
  });

  it('`setCanvasSize` 改每一页，不是只改当前页（几页共用一块画布）', () => {
    const doc = Document.blank({ size: { width: 100, height: 80 } });
    const second = doc.newPage();
    expect(second.viewport.size.width).toBe(100);
    doc.setCanvasSize({ width: 640, height: 480 }, 2);
    expect(doc.pages().every((p) => p.viewport.size.width === 640 && p.viewport.dpr === 2)).toBe(true);
    // 新页也拿得到当前画布尺寸，否则刚建的那一页带着一个已经不存在的大小
    expect(doc.newPage().viewport.dpr).toBe(2);
  });
});

describe('删除页', () => {
  it('最后一页删不掉：返回 false 而不是抛错，清单原样（8.3「至少一个」，#106）', () => {
    const doc = Document.blank();
    expect(doc.remove(1)).toBe(false);
    expect(doc.pageCount).toBe(1);
    expect(doc.currentId).toBe(1);
  });

  it('删掉当前页之后焦点落在它右边那页；删最右那页时落在它左边', () => {
    const doc = Document.blank();
    doc.newPage();
    doc.newPage();
    expect(idsOf(doc)).toEqual([1, 2, 3]);

    doc.gotoIndex(1);
    expect(doc.remove(2)).toBe(true);
    expect(idsOf(doc)).toEqual([1, 3]);
    expect(doc.currentId).toBe(3);

    expect(doc.remove(3)).toBe(true);
    expect(doc.currentId).toBe(1);
  });

  it('删掉左边的页不动当前页，焦点跟着那一格左移', () => {
    const doc = Document.blank();
    doc.newPage();
    doc.newPage();
    expect(doc.remove(1)).toBe(true);
    // 焦点从第 2 格挪到第 1 格，看见的还是同一页：删别人不该改变我在看谁
    expect(doc.currentId).toBe(3);
    expect(doc.index).toBe(1);
  });

  it('删一个不在清单里的页号返回 false', () => {
    const doc = Document.blank();
    doc.newPage();
    expect(doc.remove(99)).toBe(false);
    expect(doc.pageCount).toBe(2);
  });
});

describe('复制页（#107）', () => {
  it('副本接在原页右边、成为当前页、对象 id 与标签原样', () => {
    const doc = Document.blank({ name: '甲' });
    const page = doc.current;
    const a = page.add(free(1, 2)).id;
    const b = page.add(free(3, 4)).id;
    page.setLabel(a, '起点');

    const copy = doc.duplicate(page.pageId);
    expect(copy).not.toBeNull();
    expect(copy!.pageId).toBe(2);
    expect(copy!.name).toBe('甲 副本');
    expect(idsOf(doc)).toEqual([1, 2]);
    expect(doc.currentId).toBe(2);
    // 复制一页不是「重画一遍」：id 与标签都是原来那两个（3.2 与 #99 在跨页时也成立）
    expect(copy!.items().map((it) => it.id)).toEqual([a, b]);
    expect(copy!.labelOf(a)).toBe('起点');
    expect(copy!.labelOf(b)).toBe('B');
  });

  it('副本的记录与原件逐字段相同，只有页号与名字不同', () => {
    const doc = Document.blank({ name: '甲' });
    const src = doc.current;
    src.add(free(1, 2));
    src.setCaliber({ gridSpacing: 4 });
    const before = src.toRecord();
    const copy = doc.duplicate(1)!;
    // `duplicate` 把焦点交给副本，所以这里得点名取原件的记录，不能用 `doc.current`
    expect(copy.toRecord()).toEqual({ ...before, pageId: copy.pageId, name: '甲 副本' });
    expect(copy.pageId).not.toBe(before.pageId);
  });

  it('foreign 字节跟着复制走：复制一页不是把未来的数据洗掉（#107 选这条路的理由）', () => {
    const { doc, dropped } = Document.fromGsb(gsb([pageRecord(5, '甲', [decoded(1, free(1, 1)), foreign(2, 250)])]));
    expect(dropped.map((d) => d.id)).toEqual([2]);
    const objs = doc.duplicate(5)!.toRecord().objects;
    expect(objs.filter((o) => o.kind === 'foreign').map((o) => o.id)).toEqual([2]);
    expect(objs.map((o) => o.id)).toEqual([1, 2]);
  });

  it('复制不存在的页返回 null', () => {
    const doc = Document.blank({ name: '甲' });
    expect(doc.duplicate(42)).toBeNull();
    expect(doc.pageCount).toBe(1);
  });
});

describe('排序（2.11 的「排序」）', () => {
  it('把当前页挪到别处之后，看到的还是那一页（焦点跟着格子走）', () => {
    const doc = Document.blank();
    doc.newPage();
    doc.newPage();
    doc.gotoIndex(0);
    expect(doc.move(1, 2)).toBe(true);
    expect(idsOf(doc)).toEqual([2, 3, 1]);
    expect(doc.currentId).toBe(1);
    expect(doc.index).toBe(2);
  });

  it('挪到同一格返回 false：一次没挪动的排序不该在撤销栈上占一格', () => {
    const doc = Document.blank();
    doc.newPage();
    expect(doc.move(1, 0)).toBe(false);
    expect(doc.move(9, 1)).toBe(false);
    expect(idsOf(doc)).toEqual([1, 2]);
  });

  it('`moveCurrent` 到头返回 false，越界夹取而不是抛错', () => {
    const doc = Document.blank();
    doc.newPage();
    doc.newPage();
    expect(doc.currentId).toBe(3);
    expect(doc.moveCurrent(1)).toBe(false); // 最后一格，往后没有地方
    expect(doc.moveCurrent(-1)).toBe(true);
    expect(idsOf(doc)).toEqual([1, 3, 2]);
    expect(doc.currentId).toBe(3);
    expect(doc.moveCurrent(-99)).toBe(true);
    expect(idsOf(doc)).toEqual([3, 1, 2]);
    expect(doc.currentId).toBe(3);
  });

  it('切换页：`gotoIndex` 越界夹取、同格返回 false，`next` / `prev` 在两端停住', () => {
    const doc = Document.blank();
    doc.newPage();
    doc.newPage();
    doc.gotoIndex(0);
    expect(doc.gotoIndex(9)).toBe(true);
    expect(doc.currentId).toBe(3);
    expect(doc.gotoIndex(1)).toBe(true);
    expect(doc.gotoIndex(1)).toBe(false);
    expect(doc.prev()).toBe(true);
    expect(doc.prev()).toBe(false);
    expect(doc.currentId).toBe(1);
    expect(doc.next()).toBe(true);
  });
});

describe('从文件装配（验收 7 的 UI 侧）', () => {
  it('页序与页号照文件，不重新分配', () => {
    const { doc } = Document.fromGsb(gsb([pageRecord(7, '甲', [decoded(1, free(0, 0))]), pageRecord(3, '乙', []), pageRecord(9, '丙', [])]));
    expect(idsOf(doc)).toEqual([7, 3, 9]);
    expect(namesOf(doc)).toEqual(['甲', '乙', '丙']);
    expect(doc.currentId).toBe(7);
    expect(doc.pageCount).toBe(3);
    // 水位推到最大页号之后：否则「打开一份有第 9 页的文件、再新建一页」会造出两个第 9 页
    expect(doc.newPage().pageId).toBe(10);
  });

  it('各页的丢失清单汇总成一个（外壳据此提示「这页有 N 个对象读不了」）', () => {
    const { doc, dropped } = Document.fromGsb(gsb([pageRecord(1, '甲', [foreign(2, 250)]), pageRecord(2, '乙', [foreign(3, 251)])]));
    expect(dropped.map((d) => [d.pageId, d.id])).toEqual([[1, 2], [2, 3]]);
    expect(doc.pageCount).toBe(2);
  });

  it('文件里一页都没有也开得开：补一页空的，否则画布无处可画', () => {
    const { doc, dropped } = Document.fromGsb(gsb([]));
    expect(doc.pageCount).toBe(1);
    expect(doc.current.scene.objectCount).toBe(0);
    expect(dropped).toEqual([]);
  });

  it('逐字节往返：三页文档写出再读回，页号、名字、对象、DOCS 全在', () => {
    const doc = Document.blank({ name: '甲' });
    doc.current.add(free(1, 2));
    const second = doc.newPage(undefined, '乙');
    second.add(free(3, 4));
    second.setCaliber({ gridSpacing: 6 });
    doc.newPage(undefined, '丙');
    doc.gotoIndex(0);

    const back = expectFOk(read(write(doc.toGsb(defaultMeta(0))))).doc;
    const again = Document.fromGsb(back);
    expect(idsOf(again.doc)).toEqual([1, 2, 3]);
    expect(namesOf(again.doc)).toEqual(['甲', '乙', '丙']);
    expect(again.doc.currentId).toBe(1);
    expect(again.doc.pages()[1]!.items().map((it) => it.id)).toEqual([1]);
    expect(again.dropped).toEqual([]);
    // DOCS 只有一份：三页读的还是同一个对象，写回去的也是那一个（#102 的往返面）
    expect(again.doc.pages()[2]!.docs).toBe(again.doc.pages()[0]!.docs);
    expect(again.doc.toGsb(defaultMeta(0)).docs.gridSpacing).toBe(6);
  });
});

describe('容器的其余读出口', () => {
  it('`indexOf` / `page` 认页号而不是次序，找不到给 null', () => {
    const doc = Document.blank();
    doc.newPage();
    doc.move(1, 1);
    expect(doc.indexOf(1)).toBe(1);
    expect(doc.indexOf(99)).toBe(-1);
    expect(doc.page(1)?.name).toBe('页面 1');
    expect(doc.page(99)).toBeNull();
  });

  it('`blank({ caliber })` 用给的那一份，之后每一页都共享它', () => {
    const box: Caliber = defaultCaliber(1);
    box.docs.snapEnabled = true;
    const doc = Document.blank({ caliber: box });
    expect(doc.newPage().caliber).toBe(box);
    expect(doc.current.docs.snapEnabled).toBe(true);
  });
});
