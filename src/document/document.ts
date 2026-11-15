/**
 * 多页面容器（agents.md 2.11「多页面」+ 第 6 章「页面操作也要可撤销」的那一半）。
 *
 * **这一层存在的理由**：`Page` 已经装下一整页该装的东西，但 2.11 要的「一页 = 一个独立画布 + 独立对象表 +
 * 独立视图状态」还差一件事——**谁记得有几页、按什么次序、现在看的是哪一页**。没有这一层，
 * 标签栏就得自己攒一份页序、外壳得自己攒一份当前页、而撤销栈根本没法表达「删掉的那一页又被撤回来了」。
 *
 * 三条不收口就会分叉的账，都在这里收一次：
 * 1. **页号**：与对象 id 同一条纪律（3.2），文档生命周期内单调递增、**永不复用**。
 *    撤销「删除页面」装回的是**同一个 `Page` 实例**（命令扣着它），而不是照着快照新造一页，
 *    于是页号与页内对象 id 都不必倒退（#103）。
 * 2. **口径**：8.3 的 DOCS 是一个文件一份，`PageRecord` 里根本没有 docs 字段，
 *    所以这里把**同一个 `Caliber` 对象**发给每一页（#102）。
 * 3. **画布尺寸**：`size`/`dpr` 是画布的几何而不是文档内容（#98），但几页共用同一块画布，
 *    所以 `setCanvasSize` 对**每一页**都调一次，而不是只调当前页——只调当前页会让别的页带着旧的裁剪框，
 *    切回去时显示列表少画一片（7.1 的裁剪按视口算）。
 *
 * 这里**不碰撤销栈**：每个页面操作都只是「改一次清单」，命令由 `src/command/pages.ts` 记账。
 * 与 `Page` 的分工同理（第 3 节）：容器不知道鼠标，命令层不知道几何。
 */

import type { ViewSize } from '../render/viewport';
import type { RawChunk } from '../io/gsb/frame';
import type { DroppedObject } from '../io/gsb/link';
import type { GsbDocument, PageRecord } from '../io/gsb/model';
import { Page, defaultCaliber, type Caliber } from './page';

/** 命令层眼里的容器：只有「清单」这一件事，没有造页与删页的策略（`src/command/pages.ts` 依赖这个形状而不是本类） */
export interface PageSet {
  /** 按页号找页。不在清单里就给 null——`History` 据此跳过那一格而不是卡住（#98） */
  page(pageId: number): Page | null;
  /** 当前清单的页号，从左到右 */
  order(): readonly number[];
  /**
   * 把一页装进清单。已在清单里 = 挪到 `at`；不在 = 插在 `at`。`at` 越界夹取而不是报错：
   * 装回快照时对面那份的次序本来就可能少一页。
   */
  attach(page: Page, at: number): void;
  /** 从清单摘下一整页（对象与依赖图都原样留着，命令扣着它等撤销）。不在清单里给 null */
  detach(pageId: number): Page | null;
  /** 当前看的是哪一页 */
  readonly currentId: number;
  /** 把当前页指到某个页号；那一页不在清单里就不动并返回 false（撤销一步之后「跳回那一页」经常撞到这种情形） */
  setCurrent(pageId: number): boolean;
}

/** 容器的来路：新页的默认尺寸与 dpr，外加可选的口径（不给就自己起一份） */
export interface DocInit {
  readonly size?: ViewSize;
  readonly dpr?: number;
  readonly caliber?: Caliber;
  /** 首页名字。不给就是「页面 1」 */
  readonly name?: string;
}

/** 装配结果：文档 + 各页里本版本读不了的对象清单（外壳据此提示「这页有 N 个对象读不了」） */
export interface Assembled {
  readonly doc: Document;
  readonly dropped: readonly DroppedObject[];
}

/** 新页的默认名。标签栏那句「第 N 页」数的是清单里的第几格，与页号无关（#103） */
function pageName(at: number): string {
  return `页面 ${at + 1}`;
}

export class Document implements PageSet {
  private readonly list: Page[] = [];
  private readonly box: Caliber;
  private size: ViewSize;
  private dpr: number;
  /** 页号水位。与 `Scene.lastId` 同一条纪律：只增不减、永不复用（3.2 / #103） */
  private lastPageId = 0;
  private focused = 0;
  /** 本实现还不解释的 chunk（IMGS / TOLS / THMB / HIST）。打开时留着，写回时原样还回去 */
  private opaque: RawChunk[] = [];

  private constructor(init: DocInit) {
    this.box = init.caliber ?? defaultCaliber(1);
    this.size = init.size ?? { width: 800, height: 600 };
    this.dpr = init.dpr ?? 1;
  }

  /** 新建一份文档：只有一页，页号 1。空文档不允许存在（8.3 的 PAGE「可重复，至少一个」，#106） */
  static blank(init: DocInit = {}): Document {
    const doc = new Document(init);
    doc.list.push(doc.build(1, init.name ?? pageName(0)));
    return doc;
  }

  /**
   * 从 `.gsb` 装配整份文档（验收 7 的 UI 侧那一半）。
   *
   * 页序照文件的次序；`PageRecord.pageId` 是文件里的真值，因此这里**不重新分配**，
   * 只把水位推到最大页号之后——否则「打开一份有 3 页的文件、再新建一页」会造出一个与文件里某页同号的页。
   */
  static fromGsb(gsb: GsbDocument, init: DocInit = {}): Assembled {
    const doc = new Document({ ...init, caliber: { docs: gsb.docs } });
    doc.opaque = gsb.opaque;
    const dropped: DroppedObject[] = [];
    for (const rec of gsb.pages) {
      const one = doc.buildFrom(rec);
      dropped.push(...one.dropped);
      doc.list.push(one.page);
    }
    // 文件里一页都没有（损坏到这种程度也要能打开）：补一页空的，否则画布无处可画
    if (doc.list.length === 0) doc.list.push(doc.build(1, pageName(0)));
    return { doc, dropped };
  }

  /**
   * 写回文件模型。`docs.pageCount` 是推导值，这里不维护第二份真值（`write()` 按实际页数写，
   * `FORMAT.md` 第 2 节）；`opaque` 原样带出，`Page.toRecord()` 带着各页的 foreign 字节。
   */
  toGsb(meta: GsbDocument['meta']): GsbDocument {
    return { meta, docs: this.box.docs, pages: this.list.map((p) => p.toRecord()), opaque: this.opaque };
  }

  get pageCount(): number {
    return this.list.length;
  }

  /** 当前页。容器保证非空（#106），所以这里不给 null，调用方不必每次判空 */
  get current(): Page {
    return this.list[this.focused] ?? this.list[0] as Page;
  }

  get currentId(): number {
    return this.current.pageId;
  }

  get index(): number {
    return this.focused;
  }

  /** 清单的只读视图，给 UI 与测试；命令层动清单走 `attach` / `detach` */
  pages(): readonly Page[] {
    return this.list;
  }

  indexOf(pageId: number): number {
    return this.list.findIndex((p) => p.pageId === pageId);
  }

  /* ------------------------------------------------------------ PageSet 的那六条 */

  page(pageId: number): Page | null {
    return this.list.find((p) => p.pageId === pageId) ?? null;
  }

  order(): readonly number[] {
    return this.list.map((p) => p.pageId);
  }

  attach(page: Page, at: number): void {
    if (this.indexOf(page.pageId) < 0) this.list.splice(clampIndex(at, this.list.length), 0, page);
    else this.moveTo(page.pageId, at);
  }

  detach(pageId: number): Page | null {
    const at = this.indexOf(pageId);
    if (at < 0) return null;
    const [gone] = this.list.splice(at, 1);
    // 焦点留在原地：它现在指的是「第 at 格」，删一页之后那一格住着下一页——
    // 与界面侧的「删掉当前页之后看见的是它右边那页」同一条直觉
    if (this.focused > at) this.focused -= 1;
    else if (this.focused >= this.list.length) this.focused = this.list.length - 1;
    return gone ?? null;
  }

  setCurrent(pageId: number): boolean {
    const at = this.indexOf(pageId);
    if (at < 0) return false;
    this.focused = at;
    return true;
  }

  /* ---------------------------------------------------------------- 页面操作 */

  /** 新建一页并设为当前。`at` 不给就接在当前页后面（「页面 ‹ 新建」落点就在那一格右边） */
  newPage(at?: number, name?: string): Page {
    const page = this.build(this.nextPageId(), name ?? this.uniqueName(pageName(this.list.length)));
    this.attach(page, at ?? this.focused + 1);
    this.setCurrent(page.pageId);
    return page;
  }

  /**
   * 复制一页 = 把这页写成记录、再从记录装配一页（#107）。
   *
   * 为什么不直接拷 `Scene` 的内部结构：`toRecord()` / `fromRecord()` 这一对已经有逐字节的往返测试
   * （`test/io/gsb_roundtrip.test.ts` 48 例），它连 foreign 字节、缓存字段、依赖边次序、meta 与选择位一起搬。
   * 自己攒一份拷贝只会得到第二套「看着一样、重存时不一样」的实现。
   *
   * 代价是这页的对象要重新求值一次——而 3.3 保证「参数相同 ⇒ 几何逐位相同」，所以代价只是时间。
   */
  duplicate(pageId: number): Page | null {
    const src = this.page(pageId);
    if (src === null) return null;
    const rec = src.toRecord();
    const copy = this.buildFrom({ ...rec, pageId: this.nextPageId(), name: this.uniqueName(`${src.name} 副本`) }).page;
    this.attach(copy, this.indexOf(pageId) + 1);
    this.setCurrent(copy.pageId);
    return copy;
  }

  /**
   * 摘掉一页。**最后一页不许删**（8.3 的 PAGE「至少一个」，#106）：
   * 返回 false 而不是抛错——删除页面来自菜单与标签上的 ✕，用户要的是那句「文档至少要有一页」，不是一条异常。
   */
  remove(pageId: number): boolean {
    if (this.list.length <= 1) return false;
    return this.detach(pageId) !== null;
  }

  /** 把某一页挪到第 `to` 格（2.11 的「排序」）。同格返回 false：一次没挪动的排序不该在撤销栈上占一格 */
  move(pageId: number, to: number): boolean {
    const from = this.indexOf(pageId);
    if (from < 0) return false;
    const target = clampIndex(to, this.list.length - 1);
    if (target === from) return false;
    this.moveTo(pageId, target);
    return true;
  }

  /** 当前页前移 / 后移一格（菜单那两项）。已经到头返回 false */
  moveCurrent(delta: number): boolean {
    return this.move(this.currentId, this.focused + delta);
  }

  /** 跳到清单里第 `at` 页。越界夹取，返回是否真的换了页 */
  gotoIndex(at: number): boolean {
    const next = clampIndex(at, this.list.length - 1);
    if (next === this.focused) return false;
    this.focused = next;
    return true;
  }

  next(): boolean {
    return this.gotoIndex(this.focused + 1);
  }

  prev(): boolean {
    return this.gotoIndex(this.focused - 1);
  }

  /**
   * 画布的物理尺寸变了（DOM 侧唯一注入进来的两个数）。
   * **每一页**都同步：几页共用一块画布，留着旧尺寸的页在切回去时会按旧裁剪框少画一片。
   */
  setCanvasSize(size: ViewSize, dpr: number): void {
    this.size = size;
    this.dpr = dpr;
    for (const page of this.list) page.setViewportSize(size, dpr);
  }

  /* ------------------------------------------------------------------ 内部 */

  private nextPageId(): number {
    return ++this.lastPageId;
  }

  /** 造一页：口径共享（`this.box` 那一个对象）、尺寸取自容器 */
  private build(pageId: number, name: string): Page {
    if (pageId > this.lastPageId) this.lastPageId = pageId;
    return Page.blank({ pageId, name, caliber: this.box, size: this.size, dpr: this.dpr });
  }

  private buildFrom(rec: PageRecord): { page: Page; dropped: readonly DroppedObject[] } {
    const one = Page.fromRecord({ ...rec }, { caliber: this.box, size: this.size, dpr: this.dpr });
    if (rec.pageId > this.lastPageId) this.lastPageId = rec.pageId;
    return one;
  }

  /** 把已在清单里的那一页挪到第 `to` 格。`attach` 与 `move` 共用这一段，因此次序只有一处定义 */
  private moveTo(pageId: number, to: number): void {
    const from = this.indexOf(pageId);
    if (from < 0) return;
    const [page] = this.list.splice(from, 1);
    if (page === undefined) return;
    const at = clampIndex(to, this.list.length);
    this.list.splice(at, 0, page);
    // 焦点跟着这一格走：把当前页挪到别处之后还盯着原来那一格，看到的会是另一页。
    // 「我拖的是标签，怎么画面换了」正是那类只有真窗口才撞得出的错位
    if (from === this.focused) this.focused = at;
    else if (from < this.focused && at >= this.focused) this.focused -= 1;
    else if (from > this.focused && at <= this.focused) this.focused += 1;
  }

  /** 副本与新页的名字不撞车：`页面 3`、`页面 3 2`……撞了才加编号（页名唯一性不是格式要求，但标签栏读不出区别就是缺德） */
  private uniqueName(base: string): string {
    if (!this.hasName(base)) return base;
    for (let i = 2; ; i++) {
      const withIndex = `${base} ${i}`;
      if (!this.hasName(withIndex)) return withIndex;
    }
  }

  private hasName(name: string): boolean {
    return this.list.some((p) => p.name === name);
  }
}

function clampIndex(at: number, max: number): number {
  if (!Number.isFinite(at)) return 0;
  const whole = Math.trunc(at);
  return Math.max(0, Math.min(whole, Math.max(0, max)));
}
