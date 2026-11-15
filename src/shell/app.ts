/**
 * 浏览器外壳（M4-G-2）：DOM 事件 → `ToolMachine` / `UiAction` → `Page` → 显示列表 → Canvas2D。
 *
 * 这一层的存在理由只有三条，而前两条都要求它**薄**：
 * 1. 把 DOM 的脏活（坐标换算、dpr、指针捕获、手势折算、键串规范化）折成交互层认识的几个数；
 * 2. 每帧把文档重新画一遍；
 * 3. 充当 `ShellHost`——菜单栏、工具栏、面板、右键浮层、快捷键、对话框几路输入的共同落点（#84）。
 *
 * 因此这里不许出现任何几何判断、任何「什么时候该构造」的决策、任何业务规则（3.1 的同一道界线，
 * 延伸到 DOM 侧）。判据全在状态机与 `Page` 里；界面条目的内容全在 `src/ui/` 的数据模型里，
 * 外壳只是它们的调用者。于是 `test/interaction/helpers.ts` 里那套「点一下会发生什么」的断言，
 * 对浏览器里的同一个调用链同样成立（第 9 节 #75）。
 *
 * 一条从测试里带出来的规则（`helpers.ts` 的 `consume`）：**空 intent 批次不改写失败原因**。
 * 一次点击常常是「按下就发完了、松手什么都不发」，若松手那帧把原因抹掉，
 * 状态栏会在用户还没抬起手指时改口说「没有错误」。
 *
 * 界面同步的时机（`accept` 的那个 `ui` 参数）是这一层唯一一处「性能换正确性」的取舍：
 * 拖动中每一帧都有 intent，逐帧重表面板会在 200 个对象的页面上白烧掉一半帧时间，
 * 而面板上没有任何一格是拖动中要读的。拖动必然以 `up` 收场，所以 `move` 之后总会再补一次全量同步。
 */

import { commit, type EditPlan } from '../command/edit';
import { DragAnchor } from '../command/drag_anchor';
import { History, type HistoryStep } from '../command/history';
import { commitIntents } from '../command/intents';
import { commitList } from '../command/pages';
import type { Geometry } from '../core/geometry/geometry';
import type { Vec2 } from '../core/geometry/vec2';
import { sub } from '../core/geometry/vec2';
import type { DegenerateReason } from '../core/result';
import { ObjType } from '../core/objects/types';
import { read } from '../io/gsb/doc';
import { Animator, MAX_FRAME_SECONDS } from '../document/animation';
import { Document } from '../document/document';
import type { Fragment } from '../document/fragment';
import type { Page } from '../document/page';
import { executeDrawOps, makeCanvasMeasurer, type CanvasTarget } from '../render/canvas2d';
import {
  buildDisplayList,
  previewItem,
  sameDisplayFrame,
  type DrawItem,
  type DrawOp,
  type PreviewState,
  type SelectionState
} from '../render/display';
import type { Hit, HitPriority } from '../render/hit';
import { hitTest } from '../render/hit';
import { TextCache } from '../render/text';
import type { Viewport, ViewSize } from '../render/viewport';
import { screenToWorld, worldToScreen } from '../render/viewport';
import { key as keyInput, type KeyInput, type PointerButton, type PointerInput, type WheelInput } from '../interaction/events';
import { ToolMachine } from '../interaction/machine';
import { PENDING_ID, TOOL_BY_ID, toolOrThrow } from '../interaction/tools';
import type { Tool, ToolContext, ToolResult } from '../interaction/tool';
import type { UiAction } from '../ui/action';
import { actionForKey, type ContextClass } from '../ui/menu';
import type { PanelInput } from '../ui/panel';
import { defaultPrefs, type UiPrefs } from '../ui/prefs';
import { normalizeKeys } from '../ui/shortcuts';
import { applyAction } from './actions';
import { Chrome, type ChromeDom } from './chrome';
import { Dialogs } from './dialogs';
import { gsbBytesOf, lastDownload, pngBytesOf, svgTextOf, type ExportFrame } from './exports';
import type { ExportData, OpenResult, ShellHost } from './host';
import { panelInputOf } from './panel_input';

/**
 * 外壳挂上的全部节点。`ChromeDom` 那七个由 `chrome.ts` 填内容，剩下的归这里。
 * id 在 `web/index.html`，取齐由 `main.ts` 做——于是换布局只碰 html/css/main，状态机与文档不跟着改
 */
export interface ShellDom extends ChromeDom {
  readonly canvas: HTMLCanvasElement;
  readonly status: HTMLElement;
  readonly error: HTMLElement;
  /** 提示行（「这一步要到 M5」这类）。与 `error` 分开：两者共用一格就会互相覆盖 */
  readonly notice: HTMLElement;
  /** 对话框的遮罩层：卡片本体由 `dialogs.ts` 往里放 */
  readonly dialogs: HTMLElement;
}

export interface ShellOptions {
  readonly tool?: Tool;
  readonly prefs?: UiPrefs;
  /** 偏好的落盘（`prefs_store.ts`）。不传就是纯内存偏好：在 node 里驱动外壳时用的正是这条 */
  readonly persistPrefs?: (prefs: UiPrefs) => void;
}

/** 长按（4.3 的「长按等价于右键菜单」）的判定门限：毫秒与允许的手指抖动 */
const LONG_PRESS_MS = 500;
const LONG_PRESS_JITTER_PX = 10;

export class App implements ShellHost {
  /**
   * 这一份文档（M5-B）。`page` 是它的读出口：外壳内部一切「当前页」的说法都指 `doc.current`，
   * 这里不留第二份真值——否则切页时得记住「页在哪、还有没有那一页」，那些账本来就在容器里。
   */
  private docRef: Document;
  prefs: UiPrefs;
  /** 演示模式是界面状态：不进 `.gsb`，也不进偏好（4.2 的那条分离） */
  presentation = false;

  /** 界面区的 DOM 归它（`main.ts` 拖分隔条时要拿得到） */
  readonly chrome: Chrome;
  private readonly dialogs: Dialogs;
  private readonly persist: (prefs: UiPrefs) => void;
  private machine: ToolMachine;
  /** 一条跨页的时间线（2.16）。命令对象由 `commit()` / `commitIntents()` 生成，这一层不直接造 */
  private readonly history = new History();
  /** 拖动起点那一格快照：`liveMove` 第一帧拍、松手那一批用（禁止事项 3 的另一半） */
  private readonly dragAnchor = new DragAnchor();
  private readonly ctx2d: CanvasTarget;
  private readonly text: TextCache;
  private frame: readonly DrawOp[] = [];
  /** 最近一次事件的结果：显示列表的预览、光标、状态栏文案全从这里读 */
  private view: ToolResult;
  /** 最后一次 intent 应用的失败原因。null = 最近一次尝试成功了 */
  private lastError: string | null = null;
  private noticeText = '';
  private spaceDown = false;
  /** 会话内剪贴板（M5-C，#110）。它跟着应用走而不是跟着文档走，所以新建与切页都不清它 */
  private clipRef: Fragment | null = null;
  /**
   * 动画播放器（2.15，M5-D）。它与 `history` 同档：都是「跟着这一份文档走」的会话装置，
   * 而不是文档内容——`Animator` 自己不认 rAF，墙钟差由下面的 `pumpAnim` 递进去
   * （`document/animation.ts` 头第 1 条），于是 node 里的测试可以逐帧喂它想要的任意秒数。
   */
  readonly anim: Animator;
  /** 播放中的那条 rAF 与上一帧的墙钟时刻（毫秒）。`animRaf === 0` = 没在放 */
  private animRaf = 0;
  private animAt = 0;
  /** 画布上最后一次指针位置（CSS 像素）。粘贴的落点读它；null = 指针从没进过画布 */
  private lastPointer: Vec2 | null = null;
  private raf = 0;
  /** 活动触摸点（`pointerId` → 屏幕点）：两个点就是双指手势（4.3 的双指缩放/平移） */
  private readonly touches = new Map<number, Vec2>();
  private pinch: { dist: number; mid: Vec2 } | null = null;
  private longPress: { timer: number; at: Vec2 } | null = null;

  constructor(private readonly dom: ShellDom, options: ShellOptions = {}) {
    const { canvas } = dom;
    const g = canvas.getContext('2d');
    if (g === null) throw new Error('拿不到 2D 上下文，这台浏览器的 canvas 不可用');
    this.ctx2d = g;
    this.text = new TextCache(makeCanvasMeasurer(g), window.devicePixelRatio || 1);
    // 偏好必须在 Chrome 之前就位：菜单右侧的提示文字、面板的宽度都读它
    this.prefs = options.prefs ?? defaultPrefs();
    this.persist = options.persistPrefs ?? (() => undefined);
    this.docRef = Document.blank({ size: cssSize(canvas), dpr: window.devicePixelRatio || 1 });
    this.machine = new ToolMachine(options.tool ?? toolOrThrow('select'));
    this.view = this.machine.reset(this.toolContext());
    this.syncToolId();
    // 播放器在 Chrome 之前就位：面板与列表的每一本账都要从它那里取「这一格动画的当前配置」
    this.anim = new Animator({
      page: () => this.page,
      repaint: () => this.invalidate(),
      onPlay: (playing) => this.pumpAnim(playing)
    });
    this.chrome = new Chrome(dom, this);
    this.dialogs = new Dialogs(this, dom.dialogs);
    this.wire();
    this.fitCanvas();
    this.sync();
  }

  /* ------------------------------------------------------------ ShellHost */

  /** 当前页。写它只有 `gotoIndex` / `nextPage` 那几条容器路径，外壳不留第二份「这是第几页」的账 */
  get page(): Page {
    return this.docRef.current;
  }

  /** 清单本身给界面用：标签栏要页序与页数，而那些东西只有容器知道（写它仍须走 `commitPage`） */
  get doc(): Document {
    return this.docRef;
  }

  /**
   * M6 写出侧的数据出口（#126）：只读当前状态，编码交给 `exports.ts` 的纯函数 / 平台动作。
   * `svg()` 与 `png()` 吃的是**画布上同一帧** `this.frame`，于是导出与屏幕不可能画出两份不同的东西。
   */
  private readonly exportData: ExportData = {
    name: () => this.fileName,
    gsb: () => gsbBytesOf(this.docRef),
    svg: () => svgTextOf(this.exportFrame()),
    png: (scale) => pngBytesOf(this.exportFrame(), scale)
  };

  /** 浏览器里没有「当前路径」，下载名用这个默认值；Electron 落地时由主进程改它（#86 的同一条边界） */
  private fileName = '未命名';
  /** 最近一次「打开」的结果。验收从 `report()` 读它，不必去解析状态栏那句文案（文案可以写错，数字不会） */
  private lastOpen: OpenResult | null = null;

  get exports(): ExportData {
    return this.exportData;
  }

  private exportFrame(): ExportFrame {
    const vp = this.page.viewport;
    return { ops: this.frame, widthPx: vp.size.width, heightPx: vp.size.height };
  }

  /**
   * M6 读入侧：`read()` → `Document.fromGsb()` → 换掉整份文档。
   *
   * 清理清单与 `resetPage()` 逐条同形（顺序尤其不能反）：动画账必须在替换 `docRef` **之前**装回，
   * 时间线 / 拖动锚点 / 手势在之后清；会话剪贴板 `clipRef` 刻意**不清**（#110：换纸不清它）。
   * 与写出侧共用同一个 `read()` / `write()`，浏览器与 Electron 只差「字节从哪儿来」。
   */
  openGsb(bytes: Uint8Array, name?: string): OpenResult {
    const parsed = read(bytes);
    if (!parsed.ok) {
      return this.finishOpen({ ok: false, pages: 0, objects: 0, dropped: 0, faults: 0, warnings: [], message: `打不开：${parsed.error.reason}` });
    }
    const assembled = Document.fromGsb(parsed.value.doc, {
      size: cssSize(this.dom.canvas),
      dpr: window.devicePixelRatio || 1
    });
    this.anim.halt();
    this.docRef = assembled.doc;
    this.history.clear();
    this.dragAnchor.clear();
    this.touches.clear();
    this.pinch = null;
    this.frame = [];
    this.lastError = null;
    this.setNotice('');
    if (name !== undefined) this.fileName = name.replace(/\.gsb$/i, '');
    this.fitCanvas();
    this.pickTool(this.machine.currentTool);

    const report = parsed.value.report;
    const faults = report.faults.length;
    const dropped = assembled.dropped.length;
    const pages = this.docRef.pageCount;
    const objects = this.page.items().length;
    const notes: string[] = [];
    if (faults > 0) notes.push(`${faults} 处损坏已跳过`);
    if (dropped > 0) notes.push(`${dropped} 个对象装不进去`);
    if (report.warnings.length > 0) notes.push(`${report.warnings.length} 条警告`);
    const tail = notes.length > 0 ? `（${notes.join(' · ')}）` : '';
    return this.finishOpen({
      ok: true, pages, objects, dropped, faults,
      warnings: report.warnings,
      message: `已打开：${pages} 页 · ${objects} 个对象${tail}`
    });
  }

  private finishOpen(result: OpenResult): OpenResult {
    this.lastOpen = result;
    return result;
  }

  run(action: UiAction): void {
    // 每次动作先清提示：上一条「说明」在新的一次点击之后还留着，就变成误导
    this.setNotice('');
    applyAction(this, action);
  }

  /** 改文档的唯一登记处（第 6 章）。`roots` / `ids` 由调用方说清，快照与命令都由这里生成 */
  commit<R>(plan: EditPlan<R>, mutate: () => R): R {
    this.freezeAnim();
    return commit(this.page, this.history, { ...plan, run: mutate });
  }

  /**
   * 改清单的唯一登记处（2.11 的那批页面操作）。事前那一格必须在这一步之前就拍（#103）。
   *
   * 新建与复制都会把焦点搬到新页，删掉当前页也会——所以这里不止要 `stop`：
   * 那份按 id 记的时长与缓动在新页上指向的是另一个对象，留着就是张冠李戴（#117）。
   */
  commitPage(label: string, run: () => number): void {
    this.freezeAnim();
    const was = this.page.pageId;
    commitList(this.docRef, this.history, { label, run });
    if (this.page.pageId !== was) this.anim.forget();
  }

  /**
   * 切页（2.11）。装回必须排在 `gotoIndex` **之前**：`stop()` 写的是当时那一页，
   * 页切过去之后再写就写到同号的另一个对象上了（#117）。配置则在切成功之后才忘——
   * 「切到本来就在看的那一页」是失败而不是换页，不该把用户配好的那几格抹掉。
   */
  gotoPage(at: number): boolean {
    const had = this.anim.restorable;
    this.freezeAnim();
    const ok = this.docRef.gotoIndex(at);
    if (ok) this.anim.forget();
    if (had) this.setNotice('动画已停止，驱动量回到播放之前（换页了，2.15 的「动画不改变文件数据」）');
    return ok;
  }

  undo(): HistoryStep | null {
    this.freezeAnim();
    return this.jump(this.history.undo(this.docRef));
  }

  redo(): HistoryStep | null {
    this.freezeAnim();
    return this.jump(this.history.redo(this.docRef));
  }

  /**
   * 撤销栈是一条跨页的时间线（2.16），那一步发生在哪一页就把画面切回哪一页（#105）：
   * 用户的直觉是「撤销刚才那一步」，而那一步发生在哪一页是他已经忘了的事。
   * 切不过去（那一页刚好被这一步删掉了）就不动——此时容器自己的焦点才是对的。
   */
  private jump(step: HistoryStep | null): HistoryStep | null {
    if (step !== null) {
      // 基线已由上面 `undo()` / `redo()` 那道闸装回并清空，这里只剩「那份按 id 记的配置还要不要」：
      // 换了页就清（同号是另一个对象），没换页就留着——撤销一条构造不该顺手抹掉用户配的时长（#117）
      if (step.pageId !== this.docRef.current.pageId) this.anim.forget();
      this.docRef.setCurrent(step.pageId);
    }
    return step;
  }

  undoLabel(): string | null {
    return this.history.undoLabel();
  }

  redoLabel(): string | null {
    return this.history.redoLabel();
  }

  panelInput(): PanelInput {
    return panelInputOf(this.page, this.presentation, this.anim);
  }

  fragment(): Fragment | null {
    return this.clipRef;
  }

  setFragment(frag: Fragment | null): void {
    this.clipRef = frag;
  }

  /**
   * 粘贴落点（#113）。鼠标来过就用它最后停过的那个画布点，没来过就退回画布正中——
   * 键盘用户按 Ctrl+V 时不该得到一份叠在原物上的副本，也不该得到一份跑到屏幕外的副本。
   */
  pastePoint(): Vec2 {
    const vp = this.page.viewport;
    return screenToWorld(vp, this.lastPointer ?? { x: vp.size.width / 2, y: vp.size.height / 2 });
  }

  setPrefs(next: UiPrefs): void {
    this.prefs = next;
    this.persist(next);
    // 显隐与尺寸都会改画布的可用区域，所以偏好一变就重量一次画布（`fitCanvas` 自带 `invalidate`）
    this.fitCanvas();
    this.sync();
  }

  setPresentation(on: boolean): void {
    this.presentation = on;
    this.fitCanvas();
    this.sync();
  }

  notice(text: string): void {
    this.setNotice(text);
  }

  /** 五路输入里出现的工具 id 都从这里进（`actions.ts` 的 `{kind:'tool'}`） */
  setTool(toolId: string): void {
    const tool = TOOL_BY_ID.get(toolId);
    // 菜单项写错 id 是开发期的错，不该在用户面前变成「按了没反应」：报出来并留在原工具
    if (tool === undefined) this.notice(`没有 id 为「${toolId}」的工具`);
    else this.pickTool(tool);
  }

  openDialog(which: string, args?: { readonly ids?: readonly number[] }): void {
    // 同一时刻只该开着一个东西：浮层先收，对话框才是主角
    this.chrome.closePop();
    this.dialogs.open(which, args);
  }

  refresh(): void {
    this.sync();
    this.invalidate();
  }

  private setNotice(text: string): void {
    this.noticeText = text;
    this.dom.notice.textContent = text;
  }

  /* ------------------------------------------------------------------ 动画 */

  /**
   * 文档要变之前那道闸（2.15 最后一句，#117）。
   *
   * 一帧动画都不许出现在撤销栈或存盘的文件里，所以每一次改文档——以及撤销 / 重做——都先把播放
   * 装回「开始之前」。顺序很重要：`stop()` 的装回是**改文档之前**做的，于是命令层拍到的事前快照
   * 与动画无关，撤销撤掉的是用户那一步而不是某一帧（禁止事项 3 换了主语：「一次播放」=「一次拖动」）。
   *
   * 这里只 `stop()` 不 `halt()`：那份按 id 记的时长 / 缓动属会话配置，撤销一条构造不该顺手抹掉它。
   */
  private freezeAnim(): void {
    if (!this.anim.restorable) return;
    this.anim.stop();
    this.setNotice('动画已停止，驱动量回到播放之前（文档要改了，2.15 的「动画不改变文件数据」）');
  }

  /**
   * 推进一帧，并把「这一帧把播放放完了」说出来。rAF 与验收装置（`stepAnim`）共用这一处：
   * 那句话属产品而不属探针——`advance` 放完「一次」会自己 `stop()` 装回基线，画面就此交还给文档，
   * 不说出来用户看到的是「动完了却弹回去」，他会以为程序坏了。留住最后一帧的出口是
   * 「记录当前状态」（#118 的同一个出口，只是要用户点头），所以句子里把它指出来。
   *
   * 另一种走到这里的情形是报名的对象全被删了（空表也视为走完，见 `Animator.advance`）：
   * 那句话同样不误导，画面确实回到了播放之前。
   */
  private tickAnim(dt: number): void {
    const wasPlaying = this.anim.playing;
    this.anim.advance(dt);
    if (wasPlaying && !this.anim.playing) this.setNotice('动画放完了：驱动量回到播放之前（要留住最后这一帧，就先「记录当前状态」再停止）');
  }

  /**
   * 起停 rAF。`Animator` 只认「递进来的秒数」，墙钟差在这里折算——所以播放的每一帧都可复现：
   * 验收装置调 `stepAnim(n)` 得到的与浏览器真放 n 秒得到的是同一批数。
   *
   * 播放期间**不**跟着每一帧跑 `sync()`：面板与列表在放动画时没人看，而把 60 帧/秒的活儿花在重建
   * DOM 上会顺手关掉用户正在用的输入框（与 `chrome.ts` 里「指针读数不进 `sync()`」是同一条取舍）。
   * 面板因此只在动作边界对齐（`applyAnim` 末尾那句 `host.refresh()`），而暂停在中途时它显示的确实是
   * 文档里的当前帧——因为停下这一步就是一次动作。
   */
  private pumpAnim(playing: boolean): void {
    if (!playing) {
      if (this.animRaf !== 0) {
        window.cancelAnimationFrame(this.animRaf);
        this.animRaf = 0;
      }
      return;
    }
    if (this.animRaf !== 0) return;
    this.animAt = performance.now();
    const tick = (now: number): void => {
      this.animRaf = 0;
      const dt = (now - this.animAt) / 1000;
      this.animAt = now;
      this.tickAnim(dt);
      // 放完「一次」是 `tickAnim` 里的 stop() → 上面那条 onPlay 已把 this.animRaf 归零，这里就别再排下一帧
      if (this.anim.playing) this.animRaf = window.requestAnimationFrame(tick);
    };
    this.animRaf = window.requestAnimationFrame(tick);
  }

  /**
   * 验收装置：不靠 rAF 自己走，直接把时钟推进 n 秒。返回**推完之后还在不在放**。
   * 与 `pumpAnim` 用的是同一个 `tickAnim`，所以它验的是产品那条路而不是替身；
   * 分段是因为 `advance` 单帧夹在 `MAX_FRAME_SECONDS`（后台标签页回来那一下的墙钟差不能一次吞掉）。
   */
  stepAnim(seconds: number): boolean {
    let left = seconds;
    while (left > 0 && this.anim.playing) {
      const dt = Math.min(left, MAX_FRAME_SECONDS);
      left -= dt;
      this.tickAnim(dt);
    }
    this.invalidate();
    return this.anim.playing;
  }

  /* ------------------------------------------------------------ 每帧的那条流水线 */

  /** 重算显示列表并（仅在内容真的变了时）绘制。`sameDisplayFrame` 让「指针在空白处晃」不进绘制 */
  render(): void {
    const cfg = this.page.config();
    const ops = buildDisplayList({
      vp: this.page.viewport,
      items: this.page.items(),
      text: this.text,
      docs: cfg.displayDocs,
      bgColor: cfg.bgColor,
      grid: cfg.grid,
      axes: cfg.axes,
      selection: this.selectionState(),
      hoverId: this.view.hoverId,
      preview: this.previewState(this.view)
    });
    if (sameDisplayFrame(ops, this.frame)) {
      this.paintStatus();
      return;
    }
    this.frame = ops;
    const vp = this.page.viewport;
    executeDrawOps(this.ctx2d, ops, { dpr: vp.dpr, widthPx: vp.size.width, heightPx: vp.size.height });
    this.paintStatus();
  }

  private selectionState(): SelectionState | null {
    const ids = this.page.selection;
    if (ids.length === 0) return null;
    // 「方块就是点本身」：单选一个点时再画八个角只是噪声；多选也只描边不给把手（逐个改画布不是 M4 的事）
    const single = ids.length === 1 ? this.page.scene.node(ids[0]!) : undefined;
    const isPoint = single !== undefined && single.params.type === ObjType.FREE_POINT;
    return { ids, showHandles: ids.length === 1 && !isPoint };
  }

  /** 预览对象还没有 id、样式与标签：`previewItem` 给默认值，半透明与虚线由 `emitPreview` 施加（4.3） */
  private previewState(r: ToolResult): PreviewState | null {
    const items: DrawItem[] = [];
    const type = this.machine.currentTool.target ?? ObjType.FREE_POINT;
    r.preview.forEach((g: Geometry, i: number) => items.push(previewItem(PENDING_ID - i, type, g)));
    if (items.length === 0 && r.snapMark === null && r.box === null) return null;
    return {
      items,
      snapMarkPx: r.snapMark === null ? null : worldToScreen(this.page.viewport, r.snapMark),
      boxPx: r.box
    };
  }

  private paintStatus(): void {
    this.dom.status.textContent = this.view.status;
    this.dom.error.textContent = this.lastError ?? '';
    this.dom.notice.textContent = this.noticeText;
    this.dom.canvas.style.cursor = this.view.cursor;
  }

  private invalidate(): void {
    if (this.raf !== 0) return;
    this.raf = window.requestAnimationFrame(() => {
      this.raf = 0;
      this.render();
    });
  }

  /** 界面一侧的全量重给：面板、列表、区带、开着的那个对话框都是同一本账的投影（#75 的 DOM 版） */
  private sync(): void {
    this.syncToolId();
    this.chrome.sync();
    this.dialogs.refresh();
    this.paintStatus();
  }

  /** 当前工具 id 写在 root 的 data 上：`Chrome` 要高亮它，而 `ShellHost` 故意不暴露 `ToolMachine` */
  private syncToolId(): void {
    this.dom.root.dataset['tool'] = this.machine.currentTool.id;
  }

  /* -------------------------------------------------------------------- 事件 */

  /** 每帧重给：命中表与选择集可能已经被上一次 intent 改过（这就是「测试里的画布」同一条路径） */
  private toolContext(): ToolContext {
    return {
      scene: this.page.scene,
      vp: this.page.viewport,
      targets: this.page.targets(this.text),
      snap: this.page.snapOptions(),
      selection: this.page.selection,
      spaceDown: this.spaceDown,
      docs: this.page.toolDocs()
    };
  }

  private wire(): void {
    const { canvas } = this.dom;
    canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    canvas.addEventListener('pointerup', (e) => this.onPointerUp(e));
    canvas.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    canvas.addEventListener('pointerleave', () => this.onLeave());
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('keyup', (e) => this.onKeyUp(e));
    window.addEventListener('resize', () => this.fitCanvas());
  }

  /** 画布内 CSS 像素：状态机与命中测试认的单位（7.1 的屏幕坐标就是它）。wheel 与 pointer 都带这一对 */
  private at(e: { clientX: number; clientY: number }): Vec2 {
    const box = this.dom.canvas.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  }

  /** 画布点 → 视口点：浮层是 `position: fixed`，它要的是视口坐标，不是画布坐标 */
  private clientOf(p: Vec2): Vec2 {
    const box = this.dom.canvas.getBoundingClientRect();
    return { x: box.left + p.x, y: box.top + p.y };
  }

  private onPointerDown(e: PointerEvent): void {
    e.preventDefault();
    this.capture(e);
    const p = this.at(e);
    // 按下也算「指针在哪」：粘贴的落点读的是这一个格子，而一次触摸只有 down/up 没有 move——
    // 只记 move 的话，触屏上点完再粘贴会一路贴到画布正中
    this.lastPointer = p;
    this.chrome.closePop();
    this.setNotice('');
    // 右键不进状态机：`handleDown` 明确把非左键留给外壳（4.3 的上下文菜单归界面层管）
    if (buttonOf(e) === 'right') {
      this.openContextMenu(p, e.clientX, e.clientY);
      return;
    }
    if (e.pointerType === 'touch') {
      this.touches.set(e.pointerId, p);
      if (this.touches.size === 2) {
        this.pinch = this.pinchState();
        return; // 双指一成立，这次按下就不再是「点一下」：长按也该停
      }
      this.armLongPress(p);
    }
    this.dispatch('down', p, buttonOf(e), modifiers(e));
  }

  private onPointerMove(e: PointerEvent): void {
    const p = this.at(e);
    this.lastPointer = p;
    this.chrome.setPointer(pointerText(this.page.viewport, p));
    if (e.pointerType === 'touch' && this.touches.has(e.pointerId)) {
      this.touches.set(e.pointerId, p);
      if (this.touches.size === 2) {
        this.dispatchPinch();
        return;
      }
      this.breakLongPress(p);
    }
    // 按住拖动中的 move 也按 `move` 发，不按 `down`：状态机在 `dragPoint`/`boxSelect` 相位自己知道键还按着，
    // 把每次移动当成再一次按下等于每帧重开一次拖动（第 9 节 #69）
    this.dispatch('move', p, 'none', modifiers(e));
  }

  private onPointerUp(e: PointerEvent): void {
    this.touches.delete(e.pointerId);
    if (this.touches.size < 2) this.pinch = null;
    this.clearLongPress();
    this.release(e);
    this.dispatch('up', this.at(e), 'none', modifiers(e));
  }

  /** 指针离开画布：预览、吸附十字与描边该消失，否则它们会钉在边缘上（4.3） */
  private onLeave(): void {
    this.clearLongPress();
    this.chrome.setPointer('');
    this.view = { ...this.view, preview: [], snapMark: null, hoverId: null };
    this.invalidate();
  }

  private dispatch(kind: 'down' | 'move' | 'up', p: Vec2, button: PointerButton, mods: Modifiers): void {
    const ctx = this.toolContext();
    const ev: PointerInput = { phase: kind, x: p.x, y: p.y, button, ...mods };
    const r = kind === 'down' ? this.machine.onPointerDown(ctx, ev) : kind === 'move' ? this.machine.onPointerMove(ctx, ev) : this.machine.onPointerUp(ctx, ev);
    this.accept(r, kind !== 'move');
  }

  /** 状态机 → 文档：intent 落地、视口写回。这是外壳唯一改文档的地方（3.1） */
  private accept(r: ToolResult, ui: boolean): void {
    this.view = r;
    if (r.viewport !== null) this.page.setViewport(r.viewport);
    // 每一批都交给命令层，**空批次也交**：空批次是信息——手上那段拖动没有以松手收场，
    // 起点该由命令层作废并装回。外壳这里不留第二份判断，否则「什么算一段拖动的结束」就住进了两个地方
    //
    // 拖动中间态不进撤销栈这一条，判据只在这里有一次调用（禁止事项 3、#72）：
    // 有 intent 就是要改文档，先过那道闸（2.15 的「动画不改变文件数据」，见 `freezeAnim`）
    if (r.intents.length > 0) this.freezeAnim();
    //
    // `commitIntents` 认不出 `liveMove` 就直落 `page.apply`，认得 `endMove` / `construct` 才包成命令；
    // `dragAnchor` 是那条命令的事前状态，因为中间态已经把文档改过了
    const out = commitIntents(this.page, this.history, r.intents, this.dragAnchor);
    if (r.intents.length > 0) {
      this.lastError = out.ok ? null : explain(out.error.reason, out.error.detail?.['why']);
      if (ui) this.sync();
    }
    this.invalidate();
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const p = this.at(e);
    const mods = modifiers(e);
    // 4.3 的双指：触控板捏合在 DOM 里就是 ctrlKey 的 wheel；两指拖动是不带 ctrl 的 wheel。
    // 鼠标滚轮因此是「纵向平移」，缩放走 ctrl+滚轮——与网页上所有画布类应用一致，不为它另立一套判断。
    const zoom = e.ctrlKey || e.metaKey ? Math.exp(-e.deltaY * 0.01) : 1;
    const dx = e.shiftKey ? e.deltaY : e.deltaX;
    const dy = e.shiftKey ? 0 : e.deltaY;
    const input: WheelInput = { x: p.x, y: p.y, zoomFactor: zoom, panPx: { x: dx, y: dy }, shift: mods.shift, ctrl: mods.ctrl };
    // 滚轮只动视口：对象一个都没变，重表面板是纯浪费；但缩放读数得跟着改（4.5 的状态栏）
    this.accept(this.machine.onWheel(this.toolContext(), input), false);
    this.chrome.refreshReadout();
  }

  /** 双指手势折成一条 wheel：倍率 = 两指距离比，平移 = 中点位移（4.3 要求的正是这两个数） */
  private dispatchPinch(): void {
    const now = this.pinchState();
    if (now === null) return;
    const prev = this.pinch;
    this.pinch = now;
    if (prev === null) return;
    const factor = prev.dist > 0 ? now.dist / prev.dist : 1;
    this.clearLongPress();
    this.accept(
      this.machine.onWheel(this.toolContext(), {
        x: now.mid.x,
        y: now.mid.y,
        zoomFactor: sameNumber(factor, 1) ? 1 : clampZoom(factor),
        panPx: sub(now.mid, prev.mid),
        shift: false,
        ctrl: true
      }),
      false
    );
    this.chrome.refreshReadout();
  }

  private pinchState(): { dist: number; mid: Vec2 } | null {
    const [a, b] = [...this.touches.values()];
    if (a === undefined || b === undefined) return null;
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  }

  /* ------------------------------------------------------------------ 键盘 */

  private onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      this.escape(e);
      return;
    }
    if (e.key === 'Enter') {
      // 对话框与输入框里的 Enter 归它们自己（标签编辑的「确定」就长在对话框里）
      if (this.dialogs.isOpen || isTextEntry(e)) return;
      this.accept(this.machine.onKey(this.toolContext(), this.keyOf(e)), false);
      return;
    }
    if (e.key === ' ') {
      // 4.6 的 Space 临时抓手：按住期间任何工具都先让位给平移。打字时空格是内容不是修饰
      if (isTextEntry(e)) return;
      this.spaceDown = true;
      e.preventDefault();
      return;
    }
    const action = this.shortcutAction(e);
    if (action === null) return;
    e.preventDefault();
    this.run(action);
  }

  /**
   * Esc 的三段退路（4.3 的「Esc 取消当前操作」）：先收浮层，再关对话框，最后才中止手上的构造。
   * 顺序反过来的话，开着菜单按 Esc 会变成「菜单还在那儿，但构造已经废了」——
   * 用户看不出自己失去了什么，那比多按一次 Esc 更糟。
   */
  private escape(e: KeyboardEvent): void {
    if (!this.dom.pop.hidden) {
      this.chrome.closePop();
      return;
    }
    if (this.dialogs.isOpen) {
      this.dialogs.close();
      return;
    }
    // 演示模式排在中止构造之前：进到这一档时菜单栏、面板、状态栏都不在屏幕上，
    // 用户能看见的退路只有 Esc。这一条与 #93 是同一句话——Esc 只有一个主人，但那个主人必须把所有退路都管完
    if (this.presentation) {
      this.run({ kind: 'mode', mode: 'presentation', on: false });
      return;
    }
    this.accept(this.machine.onKey(this.toolContext(), this.keyOf(e)), false);
    this.lastError = null;
    this.paintStatus();
  }

  private keyOf(e: KeyboardEvent): KeyInput {
    return keyInput(e.key, { code: e.code, ...modifiers(e), repeat: e.repeat });
  }

  /**
   * 键串 → 动作（4.6 的「快捷键是一份可配置的列表」）。
   * 这里没有一张硬编码的字母表：查的是偏好表，而菜单右侧的提示文字查的也是同一张（`hintsFor`），
   * 于是「显示出来的键」与「真正生效的键」不可能分家。同一个键绑了两件事时按表的顺序取第一条，
   * 冲突本身由「快捷键与手势…」报出来。
   */
  private shortcutAction(e: KeyboardEvent): UiAction | null {
    if (isTextEntry(e)) return null;
    const combo = comboOf(e);
    if (combo === null) return null;
    for (const [action, bind] of Object.entries(this.prefs.shortcuts)) {
      if (bind === '' || normalizeKeys(bind) !== combo) continue;
      const found = actionForKey(action);
      if (found !== null) return found;
    }
    return null;
  }

  private onKeyUp(e: KeyboardEvent): void {
    if (e.key !== ' ') return;
    // 抓手松开不需要伪造一次事件：`spaceDown` 只参与 `handleDown` 的分派，
    // 画面下一次变动本来就是用户的下一个指针事件带来的
    this.spaceDown = false;
  }

  /* ------------------------------------------------------------------ 工具 */

  /** 换工具的唯一入口：工具栏、快捷键、验收脚本三条路径之后的行为必须完全一致 */
  private pickTool(tool: Tool): void {
    this.machine = new ToolMachine(tool);
    this.lastError = null;
    this.view = this.machine.reset(this.toolContext());
    this.sync();
    this.invalidate();
  }

  /** 验证脚本按 id 换工具：与点工具栏、按快捷键走的是同一个入口（抛错而不是提示，脚本要知道自己写错了） */
  setToolById(id: string): void {
    const tool = TOOL_BY_ID.get(id);
    if (tool === undefined) throw new Error(`没有 id 为「${id}」的工具`);
    this.pickTool(tool);
  }

  /**
   * 换一份文档：验收脚本装配下一个场景时用（也是 M6「文件 → 打开」的落点）。
   * 刻意复用构造时那条路径（新的 `Document` + 同一工具的新状态机），而不是往里塞「清空」的专用逻辑——
   * 生产路径的「打开另一个文件」将来也走这条。
   */
  resetPage(): void {
    // 换文档 = 那份按 id 记的动画账整体作废。必须在替换 `docRef` **之前**装回：`stop()` 写的是当时那一页
    this.anim.halt();
    this.docRef = Document.blank({ size: cssSize(this.dom.canvas), dpr: window.devicePixelRatio || 1, name: 'P' });
    // 换纸就是换时间线：旧页的对象在新页里不存在，留着那些命令会得到「撤销出一条不存在的对象」
    this.history.clear();
    this.dragAnchor.clear();
    this.frame = [];
    this.lastError = null;
    this.setNotice('');
    this.touches.clear();
    this.pinch = null;
    this.fitCanvas();
    this.pickTool(this.machine.currentTool);
  }

  get toolId(): string {
    return this.machine.currentTool.id;
  }

  /* ------------------------------------------------------------------ 画布 */

  /**
   * 画布的 CSS 尺寸由布局决定，设备像素由 dpr 决定，两者都要通知文档：
   * 视口的 `size`/`dpr` 是「DOM 侧唯一注入进来的两个数」，其余字段属于文档（8.4 的 VIEW）。
   * 走 `setCanvasSize` 而不是只给当前页：几页共用这一块画布，别的页留着旧尺寸会在切回去时少画一片。
   */
  fitCanvas(): void {
    const { canvas } = this.dom;
    const size = cssSize(canvas);
    const dpr = window.devicePixelRatio || 1;
    this.docRef.setCanvasSize(size, dpr);
    this.text.setDevicePixelRatio(dpr);
    const px = this.page.viewport;
    canvas.width = Math.max(1, Math.round(size.width * px.dpr));
    canvas.height = Math.max(1, Math.round(size.height * px.dpr));
    this.frame = [];
    this.invalidate();
  }

  /* -------------------------------------------------- 右键菜单与长按（4.3） */

  /**
   * 上下文菜单（4.3）。三步：命中 → 把它选上（已经选着就不动，多选右键不该塌成一个）→ 按命中档摆菜单。
   * 摆哪几项由 `ui/menu.ts` 的 `contextMenuFor` 决定，这里只负责报出命中档（#84 的同一词表）。
   */
  private openContextMenu(p: Vec2, clientX: number, clientY: number): void {
    const hit = hitTest(this.page.viewport, this.page.targets(this.text), p);
    if (hit !== null && !this.page.isSelected(hit.id)) this.run({ kind: 'object', op: 'select', ids: [hit.id] });
    this.chrome.showContextMenu(contextClassOf(hit), clientX, clientY);
    this.invalidate();
  }

  private armLongPress(p: Vec2): void {
    this.clearLongPress();
    const timer = window.setTimeout(() => {
      this.longPress = null;
      // 长按成立 = 「在这里弹上下文菜单」。手上的构造先中止：菜单开着、状态机还在等第二个点，
      // 是那种用户看不出区别、但下一步会画错的状态
      this.accept(this.machine.onKey(this.toolContext(), keyInput('Escape')), false);
      const at = this.clientOf(p);
      this.openContextMenu(p, at.x, at.y);
    }, LONG_PRESS_MS);
    this.longPress = { timer, at: p };
  }

  private breakLongPress(p: Vec2): void {
    const lp = this.longPress;
    if (lp === null) return;
    if (Math.hypot(p.x - lp.at.x, p.y - lp.at.y) > LONG_PRESS_JITTER_PX) this.clearLongPress();
  }

  private clearLongPress(): void {
    const lp = this.longPress;
    if (lp === null) return;
    window.clearTimeout(lp.timer);
    this.longPress = null;
  }

  /* -------------------------------------------------- 供验证脚本驱动的入口 */

  /**
   * 世界点 → 客户端坐标。**验收装置用**：`tools/shot.mjs` 要用 CDP 在真实浏览器里点中某个对象，
   * 而换算公式只许住在这里这一份（7.1）——脚本里再写一遍 `sx = (wx − ox) * scale` 就成了第二套公式，
   * 视口一改就会各算各的。走的是与真实事件完全相同的那两个函数。
   */
  clientOfWorld(w: Vec2): Vec2 {
    return this.clientOf(worldToScreen(this.page.viewport, w));
  }

  /**
   * 参数滑块的轨道在客户端的那块矩形（验收装置用，与 `clientOfWorld` 同一资格：只做换算，不做判断）。
   * 矩形本身**只有渲染层量得出来**（`display.sliderOf` → `HitTarget.sliderPx`），
   * 脚本或外壳各自按 `theme.SLIDER_*` 再排一遍就是第三份口径（#30）。
   */
  sliderClientOf(id: number): { x: number; y: number; width: number; height: number } | null {
    const track = this.page.targets(this.text).find((t) => t.id === id)?.sliderPx;
    if (track === undefined) return null;
    const a = this.clientOf({ x: track.x, y: track.y });
    const b = this.clientOf({ x: track.x + track.width, y: track.y + track.height });
    return { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y };
  }

  /** 以世界坐标点一下（真事件，走的是上面那条链，不是绕过它的捷径）。`shift` = 加选（2.12） */
  tapWorld(w: Vec2, shift = false): void {
    const p = worldToScreen(this.page.viewport, w);
    const mods = shift ? { ...NONE, shift: true } : NONE;
    this.emitPointer('pointerdown', p, 'left', mods);
    this.emitPointer('pointerup', p, 'left', mods);
  }

  /** 以世界坐标拖一次：外壳按真实鼠标那样 down→move→move→up，中途每帧都进状态机 */
  dragWorld(from: Vec2, to: Vec2): void {
    const a = worldToScreen(this.page.viewport, from);
    const b = worldToScreen(this.page.viewport, to);
    const steps = 8;
    this.emitPointer('pointerdown', a, 'left', NONE);
    for (let i = 1; i <= steps; i++) {
      this.emitPointer('pointermove', { x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }, 'none', NONE);
    }
    this.emitPointer('pointerup', b, 'none', NONE);
  }

  /**
   * 验收装置的唯一的驱动入口：在画布节点上派发**真实 DOM `PointerEvent`**，让事件顺着
   * `at()` 的画布偏移换算 → DOM 监听器 → `capture()` → 状态机 → `Page.apply` 一路走到底。
   *
   * 早先这里直接调 `this.dispatch(...)`，于是「浏览器验收」其实只验到状态机为止：
   * 监听器没接上、`getBoundingClientRect` 算错、`preventDefault` 吃掉默认行为这类事故全都查不出来，
   * 而文档当时写的是「派发真实 pointer 事件」。现在实现与描述对齐了。
   * `pointerType` 固定 mouse：长按与双指那两条要靠真实时间轴与多指序列，属手工 CDP 探针（`LAYOUT.md` 第 6 节记着）。
   */
  private emitPointer(type: 'pointerdown' | 'pointermove' | 'pointerup', p: Vec2, button: PointerButton, mods: Modifiers): void {
    const c = this.clientOf(p);
    const pressed = type !== 'pointerup';
    this.dom.canvas.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        pointerId: PROBE_POINTER_ID,
        pointerType: 'mouse',
        isPrimary: true,
        clientX: c.x,
        clientY: c.y,
        button: button === 'right' ? 2 : button === 'middle' ? 1 : type === 'pointermove' ? -1 : 0,
        buttons: pressed ? (button === 'right' ? 2 : button === 'middle' ? 4 : 1) : 0,
        shiftKey: mods.shift,
        ctrlKey: mods.ctrl,
        altKey: mods.alt,
        metaKey: mods.meta
      })
    );
  }

  /** 验证脚本要读的一切：对象状态、选择集、状态栏文案与最后一次失败原因 */
  report(): Record<string, unknown> {
    return {
      tool: this.machine.currentTool.id,
      status: this.dom.status.textContent,
      error: this.lastError,
      notice: this.noticeText,
      viewport: { ...this.page.viewport },
      // 清单的可观察面（2.11）：验收装置要能问「现在看的是哪一页、一共有几页、各叫什么」。
      // 少了这一格，「撤销一次删除页面」在断言里就只剩状态栏那一句文案，而文案是可以写错的
      page: {
        id: this.page.pageId,
        index: this.docRef.index,
        count: this.docRef.pageCount,
        names: this.docRef.pages().map((p) => p.name)
      },
      selection: [...this.page.selection],
      // 播放器的可观察面（2.15）：`playing` 证明「播放」真的改变了会话状态，`elapsed` 让断言能查
      // 「走了三秒的时钟」而不是只查最终位置，`restorable` 则是「停止该不该说回到播放之前」的判据
      anim: {
        playing: this.anim.playing,
        rate: this.anim.speedRate,
        elapsed: this.anim.elapsed,
        restorable: this.anim.restorable,
        tracks: this.anim.tracks().length
      },
      objects: this.page.items().map((it) => ({
        id: it.id,
        type: it.type,
        label: it.label,
        state: it.state,
        geometry: it.geometry,
        // 3.3 的两条各自的可观察面：降级对象**冻结最后有效几何**（所以 `geometry` 不是 null），
        // 但同时 `isUsableInput` 转 false——看得见、点得着，却不能当下一个构造的输入
        usable: this.page.scene.isUsableInput(it.id),
        // 面板上那三行布尔写的就是这三个位。M4-G-3 的验收要证明「点得下去、模型真的变了」，
        // 所以它们必须出现在报告里：否则「面板上勾着」与「文档里锁着」是两件事，断言只能查前者
        visible: it.style.visible,
        locked: this.page.isLocked(it.id),
        labelVisible: this.page.styleOf(it.id).labelVisible,
        // 报名位与它此刻的驱动量（2.15）。断言「放三秒后那个点真的沿圆走了一段」要的正是这两格：
        // 前者证明面板上那个勾选框落进了文档，后者证明写进文档的是时钟算出来的数而不是别的什么
        animated: this.page.metaOf(it.id).animated,
        anim: this.anim.stateOf(it.id)
      })),
      targets: this.page.targets(this.text).map((t) => t.id),
      // 每层实际进了显示列表的绘制操作数：截图上「看不见网格」既可能是没开、也可能是没画，
      // 这一个字段把两者分开——断言读得到数字，比人眼盯 PNG 可靠
      layers: layerCounts(this.frame),
      // M6 写出侧的验收探针：headless 里没有「下载目录」可查，把最近一次下载的字节原样放进报告，
      // 断言就能在页面里 read() 装回或核 PNG 签名，而不必钩 CDP 的下载事件
      download: (() => {
        const d = lastDownload();
        return d === null ? null : { name: d.name, mime: d.mime, seq: d.seq, bytes: Array.from(d.bytes) };
      })(),
      // M6 读入侧的结构化结果：验收不必解析状态栏文案就能问「打开成了吗、几页、几个对象、丢了几格」
      open: this.lastOpen,
      ui: this.uiSnapshot()
    };
  }

  /**
   * DOM 里现在有什么（14 章要的「面板与列表按浏览器验收」就读这几个数）。
   * 断言用节点数而不是截图：「属性面板画了 12 行」在像素上量不出来，而节点数骗不了人。
   */
  private uiSnapshot(): Record<string, unknown> {
    const d = this.dom;
    const n = (el: HTMLElement, selector: string): number => el.querySelectorAll(selector).length;
    return {
      menus: n(d.menubar, 'button'),
      tools: n(d.palette, 'button'),
      rail: n(d.rail, 'button'),
      groups: n(d.props, 'section.group'),
      rows: n(d.props, '.row'),
      objects: n(d.objects, '.obj'),
      tabs: n(d.tabs, '.tab'),
      popOpen: !d.pop.hidden,
      dialog: this.dialogs.name,
      presentation: this.presentation
    };
  }

  /** 让验证脚本能等到「真的画完」：rAF 回调跑过一次后 promise 才落地 */
  flushed(): Promise<void> {
    return new Promise((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
  }

  private capture(e: PointerEvent): void {
    // 合成事件（验证脚本发的）带的 pointerId 浏览器并不认识，捕获会抛：那不影响判定，忽略即可
    try {
      this.dom.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* 见上 */
    }
  }

  private release(e: PointerEvent): void {
    try {
      if (this.dom.canvas.hasPointerCapture(e.pointerId)) this.dom.canvas.releasePointerCapture(e.pointerId);
    } catch {
      /* 同上 */
    }
  }
}

interface Modifiers {
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

const NONE: Modifiers = { shift: false, ctrl: false, alt: false, meta: false };

/** 验收装置派发的事件用的 pointerId。挑一个不会与真实输入撞号的值：`setPointerCapture` 认不出它会抛，那里已经包好了 */
const PROBE_POINTER_ID = 900001;

/**
 * `ToolResult.status` 是「将要怎样」，失败原因是「为什么没有」。两者共用一个元素就会互相覆盖，
 * 所以分开放：`error` 有内容时它自己一行，状态栏继续给下一步的提示（4.1 的「出错要能继续工作」）。
 */
function explain(reason: DegenerateReason, why: unknown): string {
  const extra = typeof why === 'string' ? `：${why}` : '';
  return `${REASON_TEXT[reason] ?? '这一步没有成功'}${extra}（${reason}）`;
}

const REASON_TEXT: Partial<Record<DegenerateReason, string>> = {
  no_intersection: '两者没有交点',
  coincident: '有父对象重合，位置定不出来',
  zero_radius: '半径为 0',
  out_of_domain: '解落在对象之外',
  collinear: '三点共线，定不出圆',
  upstream_invalid: '上游对象当前无效，本对象跟着冻结',
  missing_parent: '引用的对象已经不在了',
  invalid_input: '参数不合法',
  undefined_expression: '表达式在这组取值下没有定义',
  limit_exceeded: '超出采样或迭代上限',
  unsupported: '这种组合暂不支持',
  numeric: '数值上算不出来'
};

function buttonOf(e: PointerEvent): PointerButton {
  if (e.button === 1) return 'middle';
  if (e.button === 2) return 'right';
  if (e.button === 0) return 'left';
  return 'none';
}

function modifiers(e: PointerEvent | WheelEvent | KeyboardEvent | undefined): Modifiers {
  if (e === undefined) return NONE;
  return { shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey };
}

/** 命中档：`render/hit.ts` 的优先级与 `ui/menu.ts` 的菜单档是两张表，这里是唯一的换算处 */
function contextClassOf(hit: Hit | null): ContextClass {
  if (hit === null) return 'blank';
  return classOfPriority(hit.priority);
}

function classOfPriority(priority: HitPriority): ContextClass {
  if (priority === 'point') return 'point';
  if (priority === 'curve') return 'path';
  if (priority === 'interior') return 'interior';
  return 'text';
}

/**
 * 焦点在输入控件里时，键盘属于那个控件：写字母不该换工具、按空格不该把画面变成抓手、
 * 按 Del 也不该删掉画布上的对象。这是外壳唯一一处「这按键归谁」的判定。
 */
function isTextEntry(e: Event): boolean {
  const t = e.target as HTMLElement | null;
  if (t === null) return false;
  if (t.isContentEditable === true) return true;
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT';
}

/** 单独成键的非字母键。名字与 `ui/shortcuts.ts` 的 `NAMED_KEYS` 同一套语法——那边是键串，这里是硬件到键串那一步 */
const SPECIAL_KEYS: Readonly<Record<string, string>> = {
  ' ': 'space',
  Escape: 'esc',
  Delete: 'del',
  Insert: 'ins',
  Enter: 'enter',
  Tab: 'tab',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  Home: 'home',
  End: 'end',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
  // `=` 与 `+` 是同一个物理键的两种输出（Shift 与否），而键表写的是 `Ctrl++`：两者都得归到 `+`
  '=': '+',
  '+': '+'
};

/** 这次按键的主键名。纯修饰键与认不出的多位键名返回 null（后者不值得为它 preventDefault） */
function keyNameOf(e: KeyboardEvent): string | null {
  const raw = e.key;
  if (raw === 'Control' || raw === 'Alt' || raw === 'Shift' || raw === 'Meta') return null;
  const named = SPECIAL_KEYS[raw];
  if (named !== undefined) return named;
  if (raw.length === 1) return raw.toLowerCase();
  return /^F\d{1,2}$/.test(raw) ? raw.toLowerCase() : null;
}

/** DOM 事件 → 键串（修饰键按 `shortcuts.ts` 的规范顺序）。与 `normalizeKeys` 同一语法，否则两张表对不上 */
function comboOf(e: KeyboardEvent): string | null {
  const main = keyNameOf(e);
  if (main === null) return null;
  const mods: string[] = [];
  if (e.ctrlKey) mods.push('ctrl');
  if (e.altKey) mods.push('alt');
  if (e.shiftKey) mods.push('shift');
  if (e.metaKey) mods.push('meta');
  return [...mods, main].join('+');
}

/** 画布的 CSS 尺寸：布局说了算，为 0（隐藏标签页里的 display:none）时退到 1，免得视口算出 NaN */
function cssSize(canvas: HTMLCanvasElement): ViewSize {
  return { width: Math.max(1, canvas.clientWidth), height: Math.max(1, canvas.clientHeight) };
}

function sameNumber(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-9;
}

/** 单帧的双指倍率夹一下：手指抖一下不该让画面跳两级（4.3 的「缩放手感」） */
function clampZoom(factor: number): number {
  if (!Number.isFinite(factor) || factor <= 0) return 1;
  return Math.min(4, Math.max(0.25, factor));
}

/** 状态栏的指针读数（4.5 的「坐标 / 缩放 / 选中信息」）。世界坐标：与画面上量出来的东西同一个单位 */
function pointerText(vp: Viewport, p: Vec2): string {
  if (!(vp.scale > 0)) return '';
  const w = screenToWorld(vp, p);
  return `指针 ${w.x.toFixed(2)}, ${w.y.toFixed(2)}`;
}

/** 显示列表按层计数：截图上「看不见网格」有两种原因（没开 / 没画），这份计数把它们分开 */
function layerCounts(ops: readonly DrawOp[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const op of ops) out[op.layer] = (out[op.layer] ?? 0) + 1;
  return out;
}
