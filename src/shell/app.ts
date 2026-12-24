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
import { desktopBridge } from './desktop';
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
import { imageOf, preloadImage, setImageLoadListener } from './images';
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
import { centerOn, screenToWorld, worldToScreen } from '../render/viewport';
import { key as keyInput, type KeyInput, type PointerButton, type PointerInput, type WheelInput } from '../interaction/events';
import { ToolMachine } from '../interaction/machine';
import { DEFAULT_DIVISIONS, PENDING_ID, TOOL_BY_ID, clampDivisions, toolOrThrow } from '../interaction/tools';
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
import { cssToRgba } from '../render/theme';
import { DEFAULT_TEXT_FORMAT, InlineTextEditor, type TextFormat } from './text_editor';
import { FONT_FLAG } from '../io/gsb/model';
import { Tutorial } from './tutorial';

/**
 * 外壳挂上的全部节点。`ChromeDom` 那几个由 `chrome.ts` 填内容，剩下的归这里。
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
  /** 演示模式的白板工具条（选择 / 笔 / 橡皮 / 撤销 + 色板） */
  readonly whiteboard: HTMLElement;
  /** 画布区域：就地编辑器、符号栏与教学卡片都绝对定位在它里面 */
  readonly stage: HTMLElement;
  /** 就地文字 / 公式编辑卡片 */
  readonly textedit: HTMLElement;
  /** 落点处的实时渲染浮层（透明、不吃事件） */
  readonly textGhost: HTMLElement;
  /** 左下角的符号底部栏（只在编辑文字时出现） */
  readonly symbolbar: HTMLElement;
  /** 新手教学卡片 */
  readonly tutorial: HTMLElement;
}

export interface ShellOptions {
  readonly tool?: Tool;
  readonly prefs?: UiPrefs;
  /** 偏好的落盘（`prefs_store.ts`）。不传就是纯内存偏好：在 node 里驱动外壳时用的正是这条 */
  readonly persistPrefs?: (prefs: UiPrefs) => void;
  /**
   * 未保存缓存的三条出口（`draft_store.ts` 在浏览器里实现；node 里不传 = 不做缓存）。
   * 外壳只负责「什么时候存」，存到哪儿、能不能存归调用者。
   */
  readonly draft?: {
    save(name: string, bytes: Uint8Array): void;
    clear(): void;
    saved(name: string, bytes: Uint8Array): void;
  };
}

/** 代码 API 插入 SVG 的选项：位置是世界坐标中心，尺寸是世界长度 */
export interface InsertSvgOptions {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

/** 补上 `xmlns`：data URL 里的 SVG 没有命名空间时，浏览器会当成非法图片 */
function normalizeSvgMarkup(svg: string): string {
  const markup = svg.trim();
  if (!/^<svg\b/i.test(markup)) throw new Error('insertSvg：需要以 <svg 开头的 SVG 文本');
  if (/<svg\b[^>]*\sxmlns\s*=/i.test(markup)) return markup;
  return markup.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
}

/** 从 viewBox（优先）或 width/height 取内在尺寸；百分比与缺失都退回 100×100 */
function svgIntrinsicSize(markup: string): { width: number; height: number } {
  const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
  if (doc.querySelector('parsererror') !== null) throw new Error('insertSvg：SVG 解析失败');
  const root = doc.documentElement;
  const viewBox = (root.getAttribute('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .filter((part) => part.length > 0)
    .map(Number);
  if (viewBox.length === 4 && viewBox.every(Number.isFinite) && viewBox[2]! > 0 && viewBox[3]! > 0) {
    return { width: viewBox[2]!, height: viewBox[3]! };
  }
  const lengthOf = (name: string): number => {
    const raw = (root.getAttribute(name) ?? '').trim();
    if (raw.endsWith('%')) return Number.NaN;
    const value = Number.parseFloat(raw);
    return Number.isFinite(value) && value > 0 ? value : Number.NaN;
  };
  const width = lengthOf('width');
  const height = lengthOf('height');
  return Number.isFinite(width) && Number.isFinite(height) ? { width, height } : { width: 100, height: 100 };
}

/** 长按（4.3 的「长按等价于右键菜单」）的判定门限：毫秒与允许的手指抖动 */
const LONG_PRESS_MS = 500;
const LONG_PRESS_JITTER_PX = 10;
/** 「一键清屏」第一步之后留给用户再点一次的时间：超时就退回普通状态，避免误以为已经清过 */
const CLEAR_CONFIRM_MS = 4000;

export class App implements ShellHost {
  /**
   * 这一份文档（M5-B）。`page` 是它的读出口：外壳内部一切「当前页」的说法都指 `doc.current`，
   * 这里不留第二份真值——否则切页时得记住「页在哪、还有没有那一页」，那些账本来就在容器里。
   */
  private docRef: Document;
  prefs: UiPrefs;
  /** 演示模式是界面状态：不进 `.gsb`，也不进偏好（4.2 的那条分离） */
  presentation = false;
  /** 桌面端：演示在另一个窗口/显示器上，编辑窗口保持原样 */
  private externalPresentationHandler: ((on: boolean) => void) | null = null;
  private externalPresentationActive = false;
  /** n 等分工具的份数（会话设置，默认 3）：对话框改它，`toolContext()` 再交给工具表 */
  divisions = DEFAULT_DIVISIONS;
  /** 进入演示模式前的相机与工具：退出时原样还回去，演示期间的等比放大不污染文档 */
  private presentBase: { readonly pageId: number; readonly viewport: Viewport } | null = null;
  private presentTool: string | null = null;
  /**
   * 演示期间的撤销检查点：进入演示时记下 `history` 深度。
   * 退出选「不保存」就一路撤销回这里，把移动、文字与笔迹一起还原。
   */
  private presentCheckpoint: number | null = null;
  /**
   * 正在画的一笔（世界坐标）。落笔到抬笔之间只画这一笔的预览；
   * 抬笔后它变成文档里的 INK 对象，于是撤销、保存、导出与切页都认得它。
   */
  private inkStroke: InkStroke | null = null;
  private inkPointer: number | null = null;
  /** 上一帧画面上有没有笔迹：最后一笔被撤销/擦掉时要强制重画一次，否则残影留在画布上 */
  private inkPainted = false;
  /** 白板工具：选择（只拖点）/ 笔 / 橡皮。与希沃白板同一档语义 */
  private wbMode: WbMode = 'select';
  private inkColor = '#f01414';
  private inkWidth = 4;
  private wbPaletteOpen = false;
  /** 橡皮的两档：整笔擦除 / 像素擦除；展开层里还有「一键清屏」 */
  private wbEraseMode: 'stroke' | 'pixel' = 'stroke';
  private wbEraserOpen = false;
  /** 「一键清屏」的两步确认：第一次点只换成「再点一次确认」，超时自动收回 */
  private clearPending = false;
  private clearTimer = 0;
  /** 未保存缓存：防抖 800ms 写一次，写不进去由调用者安静吞掉 */
  private readonly draft: ShellOptions['draft'];
  private draftTimer = 0;

  /** 界面区的 DOM 归它（`main.ts` 拖分隔条时要拿得到） */
  readonly chrome: Chrome;
  private readonly dialogs: Dialogs;
  /** 就地文字 / 公式编辑器（取代原来的模态对话框） */
  private readonly textEditor: InlineTextEditor;
  /** 新手教学：只认 `Page` 的对象增量，卡片在 `#tutorial` 里 */
  private readonly tutorial: Tutorial;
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
    // 图片解码完成时重画一次：第一帧可能还没拿到位图，回调让画布补上（代码 API 插入的 SVG 也走这条路）
    setImageLoadListener(() => this.invalidate());
    // 偏好必须在 Chrome 之前就位：菜单右侧的提示文字、面板的宽度都读它
    this.prefs = options.prefs ?? defaultPrefs();
    this.persist = options.persistPrefs ?? (() => undefined);
    this.draft = options.draft;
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
    this.textEditor = new InlineTextEditor(dom.stage, dom.textedit, dom.textGhost, dom.symbolbar, {
      locate: (point) => worldToScreen(this.page.viewport, point),
      commitText: (point, text, id, format) => this.commitText(point, text, id, format),
      notice: (text) => this.notice(text),
      onOpenChange: () => this.syncWhiteboard()
    });
    this.tutorial = new Tutorial(dom.tutorial, dom.palette, {
      page: () => this.page,
      run: (action) => this.run(action),
      notice: (text) => this.notice(text)
    });
    this.wire();
    this.wireWhiteboard();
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
   * 桌面端演示窗口用的「干净画面」：去掉选择框、悬停与预览，只保留画布内容。
   * 编辑窗口继续正常显示选中态，投影出去的画面不会出现编辑辅助标记。
   */
  presentationSvg(): string {
    const cfg = this.page.config();
    const ops = buildDisplayList({
      vp: this.page.viewport,
      items: this.page.items(),
      text: this.text,
      docs: cfg.displayDocs,
      bgColor: cfg.bgColor,
      grid: cfg.grid,
      axes: cfg.axes,
      selection: null,
      hoverId: null,
      preview: null
    });
    const vp = this.page.viewport;
    return svgTextOf({ ops, widthPx: vp.size.width, heightPx: vp.size.height });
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
    if (name !== undefined) this.fileName = name.replace(/\.dsg$/i, '');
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
    // 换工具 / 换模式等于「离开这次输入」：先把就地的文字收下，再执行动作
    this.textEditor.commit();
    // 演示模式只留两条路：拖点（状态机，不走这里）与书写（指针直落）。其余动作一律不落地
    if (this.presentation && !presentationAllows(action)) {
      this.setNotice('演示模式只允许拖动点和书写');
      return;
    }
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

  /**
   * 演示模式（F5 / 显示菜单）：菜单栏、工具栏、右栏与状态栏全部收起，
   * 只留下「拖点」与「书写」两种操作，并按窗口**等比放大**画面（不拉伸像素）。
   *
   * 等比放大的实现：先记下进入前的相机，每次画布尺寸变化都按
   * `min(新宽/旧宽, 新高/旧高)` 放大 scale、把原来的视口中心钉回新中心。
   * 退出时把 scale/origin 原样还回去——演示是会话态，不改文档里的 VIEW。
   */
  get presentationActive(): boolean {
    return this.presentation || this.externalPresentationActive;
  }

  /**
   * 桌面端把「演示」交给独立窗口：编辑窗口不进入演示布局，只报告开/关。
   * 普通浏览器不注册这个 handler，仍走下面的窗口内演示。
   */
  setExternalPresentationHandler(handler: ((on: boolean) => void) | null): void {
    this.externalPresentationHandler = handler;
  }

  setPresentation(on: boolean): void {
    if (this.externalPresentationHandler !== null) {
      if (on === this.externalPresentationActive) return;
      this.externalPresentationActive = on;
      this.externalPresentationHandler(on);
      this.sync();
      return;
    }
    if (on === this.presentation) return;
    // 进/出演示会改掉整块网格：量画布尺寸前先把过渡关掉，否则 clientWidth/Height 量到的是过渡起点，
    // backing store 与 CSS 从此对不上（浏览器会把位图拉着填满——这就是「图片变形」）。
    const root = this.dom.root;
    root.classList.add('no-motion');
    if (on) {
      // 演示里不该有教学卡片或就地编辑框：它们是编辑态的辅助物
      this.textEditor.commit();
      this.tutorial.stop();
      const vp = this.page.viewport;
      this.presentBase = { pageId: this.page.pageId, viewport: { ...vp, origin: { ...vp.origin }, size: { ...vp.size } } };
      this.presentTool = this.machine.currentTool.id;
      // 进入演示时记检查点：退出选「不保存」就撤销回这里
      this.presentCheckpoint = this.history.depth;
      this.wbMode = 'select';
      this.wbPaletteOpen = false;
      this.wbEraserOpen = false;
      this.wbEraseMode = 'stroke';
      root.classList.remove('drawing');
      const select = TOOL_BY_ID.get('select');
      if (select !== undefined && this.machine.currentTool.id !== 'select') this.pickTool(select);
    } else {
      this.finishInk();
      this.inkPointer = null;
      this.cancelClearPending();
      this.wbPaletteOpen = false;
      this.wbEraserOpen = false;
      this.wbEraseMode = 'stroke';
      this.wbMode = 'select';
      this.presentCheckpoint = null;
      root.classList.remove('drawing');
    }
    this.presentation = on;
    // 桌面端：让主进程把窗口搬到「演示显示器」并全屏（普通浏览器里没有 bridge，什么也不做）
    desktopBridge()?.presentation?.(on);
    // 先让类名落到布局上（`sync` 负责 applyLayout），再量尺寸；顺序反了就会量到旧的 696×616
    this.sync();
    this.fitCanvas();
    if (on) this.applyPresentationView();
    else this.restorePresentationView();
    this.invalidate();
    window.setTimeout(() => root.classList.remove('no-motion'), 260);
  }

  /**
   * 退出演示的唯一闸口（菜单、F5、Esc、白板「退出演示」都走这里）。
   * 没有演示期间的文档改动就直接退出；有就先问「保存 / 不保存 / 取消」。
   */
  requestExitPresentation(): void {
    if (!this.presentation) {
      if (this.externalPresentationActive) {
        this.setPresentation(false);
        this.notice('已退出演示模式');
      }
      return;
    }
    // 可能还有一笔没抬起来的笔迹：先落成对象，免得它既没进检查点、也没进保存
    this.finishInk();
    const checkpoint = this.presentCheckpoint ?? this.history.depth;
    if (this.history.depth <= checkpoint) {
      this.setPresentation(false);
      this.notice('已退出演示模式');
      return;
    }
    this.dialogs.open('presentExit');
  }

  /** 三选一的落点。`cancel` 只关对话框（由对话框自己关），留在演示 */
  confirmExitPresentation(choice: 'save' | 'discard' | 'cancel'): void {
    if (!this.presentation || choice === 'cancel') return;
    if (choice === 'discard') {
      const checkpoint = this.presentCheckpoint ?? this.history.depth;
      while (this.history.depth > checkpoint) {
        if (this.history.undo(this.docRef) === null) break;
      }
      this.history.dropRedo();
      this.notice('已撤销演示期间的改动');
    }
    this.setPresentation(false);
    this.invalidate();
    this.sync();
  }

  /**
   * 白板工具（编辑与演示共用）。编辑模式里选画笔/文字会顺手切回「选择」工具，
   * 免得下一次点击既落笔又想在画布上构造。选 select 则退出画笔。
   */
  setBoardMode(mode: 'select' | 'pen' | 'eraser' | 'text'): void {
    this.finishInk();
    this.cancelClearPending();
    this.wbMode = mode;
    this.wbPaletteOpen = false;
    this.wbEraserOpen = false;
    if (mode === 'select') {
      this.wbEraseMode = 'stroke';
    } else if (!this.presentation && this.machine.currentTool.id !== 'select') {
      const select = TOOL_BY_ID.get('select');
      // pickTool 会把画笔档收回 select；这里先站在 select 档上换工具，再落回目标档
      if (select !== undefined) {
        this.wbMode = 'select';
        this.pickTool(select);
        this.wbMode = mode;
      }
    }
    this.dom.root.classList.toggle('drawing', mode !== 'select' && !this.presentation);
    this.syncWhiteboard();
    this.sync();
    this.invalidate();
  }

  /** 点画布上的文字 → 就地编辑；点到空处 → 在该处新建。两种情况都不再弹模态框 */
  openTextDialog(point: Vec2, id?: number): void {
    this.chrome.closePop();
    if (id === undefined) {
      this.textEditor.open(point, id, '', { ...DEFAULT_TEXT_FORMAT });
      return;
    }
    const style = this.page.styleOf(id);
    const format: TextFormat = {
      fontName: style.fontName || this.page.docs.defaultFont,
      fontSize: style.fontSize > 0 ? style.fontSize : DEFAULT_TEXT_FORMAT.fontSize,
      color: style.strokeColor,
      bold: (style.fontFlags & FONT_FLAG.bold) !== 0,
      italic: (style.fontFlags & FONT_FLAG.italic) !== 0,
      underline: (style.fontFlags & FONT_FLAG.underline) !== 0
    };
    this.textEditor.open(point, id, this.textContentOf(id), format);
  }

  /** 新手教学：从首页「新手」板块或「帮助 › 新手教学」进来 */
  startTutorial(): void {
    this.textEditor.commit();
    this.tutorial.start();
  }

  stopTutorial(): void {
    this.tutorial.stop();
  }

  /** 就地编辑器确定后的落点：`id` 省略 = 新建，否则改那一条的正文与样式（锚点不动） */
  commitText(point: Vec2, text: string, id?: number, format?: TextFormat): void {
    const flags =
      (format === undefined ? 0 : format.bold ? FONT_FLAG.bold : 0) |
      (format === undefined ? 0 : format.italic ? FONT_FLAG.italic : 0) |
      (format === undefined ? 0 : format.underline ? FONT_FLAG.underline : 0);
    const style = format === undefined ? null : {
      fontName: format.fontName,
      fontSize: format.fontSize,
      strokeColor: format.color,
      fontFlags: flags
    };
    if (id === undefined) {
      this.commit({ label: '插入文字', roots: [] }, () => {
        const made = this.page.add({ type: ObjType.TEXT, value: { text, anchor: point } }, []);
        if (made.ok && style !== null) this.page.setStyle(made.id, style);
      });
      this.notice('已插入文字');
    } else {
      const existing = this.page.items().find((it) => it.id === id);
      const anchor = existing?.geometry?.kind === 'text' ? existing.geometry.anchor : point;
      this.commit({ label: '修改文字', roots: [id] }, () => {
        this.page.scene.setParams(id, ObjType.TEXT, { text, anchor });
        if (style !== null) this.page.setStyle(id, style);
      });
      this.notice('已修改文字');
    }
    this.invalidate();
    this.sync();
  }

  /** 当前页里所有笔迹对象（擦除、清屏与撤销按钮都从这里取） */
  private inkItems(): DrawItem[] {
    return this.page.items().filter((it) => it.geometry?.kind === 'ink');
  }

  private textContentOf(id: number): string {
    const item = this.page.items().find((it) => it.id === id);
    return item?.geometry?.kind === 'text' ? item.geometry.text : '';
  }


  /** 画布尺寸变化时的等比取景：内容整体放大到能填满新的宽高比，中心不跑 */
  private applyPresentationView(): void {
    const base = this.presentBase;
    if (!this.presentation || base === null || this.page.pageId !== base.pageId) return;
    const vp = this.page.viewport;
    const factor = Math.min(vp.size.width / base.viewport.size.width, vp.size.height / base.viewport.size.height);
    if (!Number.isFinite(factor) || factor <= 0) return;
    const center = screenToWorld(base.viewport, { x: base.viewport.size.width / 2, y: base.viewport.size.height / 2 });
    this.page.setViewport(centerOn({ ...vp, scale: base.viewport.scale * factor }, center));
    this.invalidate();
  }

  private restorePresentationView(): void {
    const base = this.presentBase;
    this.presentBase = null;
    if (base !== null) {
      const page = this.docRef.pages().find((p) => p.pageId === base.pageId);
      if (page !== undefined) page.setViewport({ ...page.viewport, scale: base.viewport.scale, origin: { ...base.viewport.origin } });
    }
    const back = this.presentTool;
    this.presentTool = null;
    if (back !== null && back !== this.machine.currentTool.id) {
      const tool = TOOL_BY_ID.get(back);
      if (tool !== undefined) this.pickTool(tool);
    }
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

  /** 对话框确认的份数：夹回 [2,20]，下一次构造立即按新值出对象 */
  setDivisions(n: number): void {
    this.divisions = clampDivisions(n);
    this.notice(`等分份数 = ${this.divisions}`);
    this.refresh();
  }

  /**
   * 4.5：用对象列表的一行代替在画布上点它。判定与落点全交给状态机（`useObjectFromList`），
   * 外壳只做「结果落地」这一件事；返回 false 表示这一行该按原语义切选择。
   */
  useObject(id: number): boolean {
    const r = this.machine.useObjectFromList(this.toolContext(), id);
    if (r === null) return false;
    this.accept(r, true);
    return true;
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
    // 正在画的一笔不在显示列表里（抬笔后才成为对象），所以有笔迹时不能走「显示列表没变就不重画」那条捷径。
    // 「上一帧有、这一帧没有」也要重画一次：否则抬笔/擦除后位图上的残影没有人去清
    const inked = this.inkStroke !== null;
    if (!inked && !this.inkPainted && sameDisplayFrame(ops, this.frame)) {
      this.paintStatus();
      return;
    }
    this.frame = ops;
    const vp = this.page.viewport;
    executeDrawOps(this.ctx2d, ops, {
      dpr: vp.dpr,
      widthPx: vp.size.width,
      heightPx: vp.size.height,
      imageOf
    });
    this.inkPainted = inked;
    this.paintInk();
    this.paintStatus();
  }

  /** 落笔到抬笔之间的预览：世界坐标换算到屏幕后直接画；抬笔即成为文档里的 INK 对象 */
  private paintInk(): void {
    if (this.inkStroke === null) return;
    const ctx = this.ctx2d;
    const vp = this.page.viewport;
    ctx.save();
    ctx.setTransform(vp.dpr, 0, 0, vp.dpr, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash([]);
    const stroke = this.inkStroke;
    const firstPoint = stroke.points[0];
    if (firstPoint === undefined) {
      ctx.restore();
      return;
    }
    const first = worldToScreen(vp, firstPoint);
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    if (stroke.points.length === 1) {
      // 轻点一下留一个圆点，否则「点一下没反应」比画错更让人怀疑笔坏了
      ctx.beginPath();
      ctx.arc(first.x, first.y, stroke.width / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(first.x, first.y);
    for (let i = 1; i < stroke.points.length; i++) {
      const point = worldToScreen(vp, stroke.points[i]!);
      ctx.lineTo(point.x, point.y);
    }
    ctx.stroke();
    ctx.restore();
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
    this.syncWhiteboard();
    this.dialogs.refresh();
    // 就地编辑器按世界锚点重新定位；教学按对象增量判断这一关过没过
    this.textEditor.reposition();
    this.tutorial.update();
    this.paintStatus();
    this.scheduleDraft();
  }

  /**
   * 未保存缓存：内容每变一次就重置 800ms 的闹钟，停下来才序列化一份。
   * 空文档不写草稿（否则第一次打开就会看到「恢复 0 个对象」），并顺手清掉上一份。
   */
  private scheduleDraft(): void {
    if (this.draft === undefined) return;
    window.clearTimeout(this.draftTimer);
    this.draftTimer = window.setTimeout(() => {
      this.draftTimer = 0;
      try {
        // 空文档不写也不清：欢迎页刚打开时后面就是一张白纸，此时把草稿清掉，
        // 等于用户还没来得及点「恢复」就先被删了。显式的「新建」会自己清（见 main.ts）
        if (this.page.items().length === 0) return;
        this.draft?.save(this.fileName, gsbBytesOf(this.docRef));
      } catch {
        /* 序列化或存储失败（配额满 / 隐私模式）：缓存不是产品路径，不打断编辑 */
      }
    }, 800);
  }

  /** 显式保存落盘：记「最近」、清草稿。由对话框在下载成功后调用 */
  saved(name: string, bytes: Uint8Array): void {
    window.clearTimeout(this.draftTimer);
    this.draftTimer = 0;
    this.fileName = name;
    this.draft?.saved(name, bytes);
  }

  /** 欢迎页与「文件 › 新建画板」共用：换回空白页、下载名复位，并把后果说给状态栏 */
  newDocument(): void {
    this.fileName = '未命名';
    this.resetPage();
    this.notice('已新建画板：空白一页，撤销栈已清空');
  }

  /**
   * 代码 API：把一段 SVG 作为图片对象插进当前页。
   *
   * `x/y` 是图片中心的世界坐标（不传 = 当前视口中心），`width/height` 是世界长度
   * （只给一边时按 SVG 的 viewBox 保持比例，都不给时宽 4 个世界单位）。
   * 先解码再落对象，于是第一帧就能画出来；对象本身带 SVG 源文本，随 `.gsb` 保存。
   */
  async insertSvg(svg: string, options: InsertSvgOptions = {}): Promise<number> {
    const markup = normalizeSvgMarkup(svg);
    const intrinsic = svgIntrinsicSize(markup);
    let width = options.width;
    let height = options.height;
    if (width === undefined && height === undefined) width = 4;
    if (width === undefined) width = height! * (intrinsic.width / intrinsic.height);
    if (height === undefined) height = width * (intrinsic.height / intrinsic.width);
    if (!(Number.isFinite(width) && width > 0) || !(Number.isFinite(height) && height > 0)) {
      throw new Error('insertSvg：width/height 必须是正数');
    }

    const vp = this.page.viewport;
    const middle = screenToWorld(vp, { x: vp.size.width / 2, y: vp.size.height / 2 });
    const x = options.x ?? middle.x;
    const y = options.y ?? middle.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('insertSvg：x/y 必须是有限数');

    const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
    if (!(await preloadImage(src))) throw new Error('insertSvg：浏览器无法解码这段 SVG');

    const made = this.page.add({
      type: ObjType.SVG_IMAGE,
      value: { svg: markup, x, y, width, height }
    });
    if (!made.ok) throw new Error('insertSvg：参数不合法，SVG 图片没有插入');
    this.refresh();
    this.render();
    return made.id;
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
      docs: { ...this.page.toolDocs(), divisions: this.divisions }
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
    // 区带收放（尤其进/出演示模式）会以 180ms 过渡改变 #stage 的尺寸；只听 window.resize 是在过渡起点量的，
    // 画布 CSS 随后继续变高，而 backing store 不变 —— 浏览器会把位图竖着拉长（就是「图片变形」）。
    // ResizeObserver 让 backing store 跟着每一帧的 CSS 尺寸走，过渡结束自然对齐。
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => {
        this.fitCanvas();
        this.applyPresentationView();
      }).observe(canvas);
    }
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
    // 就地编辑时点到画布别处 = 收下这次输入；这一下不再当工具点击（与输入框失焦同一个语义）
    if (this.textEditor.isOpen) {
      this.textEditor.commit();
      return;
    }
    // 右键不进状态机：`handleDown` 明确把非左键留给外壳（4.3 的上下文菜单归界面层管）。
    // 演示模式没有菜单可开，右键直接吞掉
    if (buttonOf(e) === 'right') {
      if (!this.presentation) this.openContextMenu(p, e.clientX, e.clientY);
      return;
    }
    // 白板工具：演示模式一律走这条；编辑模式只在选了画笔/橡皮/文字时走这条
    if (this.presentation || this.wbMode !== 'select') {
      if (this.wbMode === 'text') {
        this.wbPaletteOpen = false;
        this.wbEraserOpen = false;
        this.syncWhiteboard();
        this.clearLongPress();
        this.release(e);
        const world = screenToWorld(this.page.viewport, p);
        const hit = hitTest(this.page.viewport, this.page.targets(this.text), p);
        const item = hit === null ? undefined : this.page.items().find((it) => it.id === hit.id);
        if (item !== undefined && item.geometry?.kind === 'text') this.openTextDialog(item.geometry.anchor, item.id);
        else this.openTextDialog(world);
        return;
      }
      if (this.touches.size > 0 || this.inkPointer !== null) return;
      this.touches.set(e.pointerId, p);
      this.wbPaletteOpen = false;
      this.wbEraserOpen = false;
      this.syncWhiteboard();
      if (this.wbMode === 'eraser') {
        this.inkPointer = e.pointerId;
        this.eraseByMode(p);
        return;
      }
      if (this.wbMode === 'pen') {
        this.inkPointer = e.pointerId;
        this.inkStroke = { color: this.inkColor, width: this.inkWidth, points: [screenToWorld(this.page.viewport, p)] };
        this.invalidate();
        return;
      }
      // 演示模式的选择档：只有落在点上才拖得动
      if (this.presentation && !this.isPointHit(p)) return;
      this.dispatch('down', p, buttonOf(e), modifiers(e));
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
    if (this.inkPointer !== null && e.pointerId === this.inkPointer && this.wbMode === 'eraser') {
      this.eraseByMode(p);
      return;
    }
    if (this.inkStroke !== null) {
      if (e.pointerId === this.inkPointer) {
        const vp = this.page.viewport;
        const world = screenToWorld(vp, p);
        const points = this.inkStroke.points;
        const last = points[points.length - 1]!;
        // 1px 以下不落点：触控笔的抖动会在一条短线上塞进几百个几乎重合的点（比较的是屏幕距离）
        if (Math.hypot(world.x - last.x, world.y - last.y) * vp.scale >= 1) {
          points.push(world);
          this.invalidate();
        }
      }
      return;
    }
    if (this.presentation || this.wbMode !== 'select') {
      if (this.touches.has(e.pointerId)) this.dispatch('move', p, 'none', modifiers(e));
      return;
    }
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
    if (this.inkStroke !== null) {
      this.finishInk();
      this.release(e);
      return;
    }
    if (this.inkPointer !== null) {
      this.inkPointer = null;
      this.release(e);
      this.syncWhiteboard();
      return;
    }
    if (this.presentation || this.wbMode !== 'select') {
      if (this.wbMode === 'text') {
        this.clearLongPress();
        this.release(e);
        return;
      }
      if (this.touches.size < 2) this.pinch = null;
      this.clearLongPress();
      this.release(e);
      this.dispatch('up', this.at(e), 'none', modifiers(e));
      return;
    }
    if (this.touches.size < 2) this.pinch = null;
    this.clearLongPress();
    this.release(e);
    this.dispatch('up', this.at(e), 'none', modifiers(e));
  }

  /** 收笔：把当前笔画写成文档里的 INK 对象（可撤销、可保存、可导出） */
  private finishInk(): void {
    const stroke = this.inkStroke;
    this.inkStroke = null;
    this.inkPointer = null;
    if (stroke !== null && stroke.points.length > 0) {
      const vp = this.page.viewport;
      const width = Math.max(0.5, stroke.width) / Math.max(1e-6, vp.scale);
      const color = cssToRgba(stroke.color);
      const points = [...stroke.points];
      this.commit({ label: '书写', roots: [] }, () => {
        this.page.add({ type: ObjType.INK, value: { points, color, width } }, []);
      });
    }
    this.invalidate();
    this.syncWhiteboard();
  }

  /** 橡皮分两档：整笔擦除（碰到就整条没）与像素擦除（只挖掉经过的那一段，笔画断成两截） */
  private eraseByMode(p: Vec2): void {
    if (this.wbEraseMode === 'pixel') this.erasePixelsAt(p);
    else this.eraseStrokeAt(p);
  }

  /** 整笔擦除：删除命中的 INK 对象，走撤销栈 */
  private eraseStrokeAt(p: Vec2): void {
    const vp = this.page.viewport;
    const world = screenToWorld(vp, p);
    const radius = 12 / Math.max(1e-6, vp.scale);
    const ids = this.inkItems()
      .filter((it) => {
        const g = it.geometry;
        return g !== null && g.kind === 'ink' && g.points.some((q) => Math.hypot(q.x - world.x, q.y - world.y) <= radius);
      })
      .map((it) => it.id);
    if (ids.length === 0) return;
    this.commit({ label: '擦除笔迹', roots: ids }, () => this.page.remove(ids));
    this.invalidate();
    this.syncWhiteboard();
    this.sync();
  }

  /**
   * 像素擦除：把一条笔迹在橡皮圆内挖掉，剩下的连续段各自成为一条新笔迹。
   * 断成两截正是这一档的意义——整笔擦除做不到「只擦掉中间那一点」。
   */
  private erasePixelsAt(p: Vec2, radiusPx = 10): void {
    const vp = this.page.viewport;
    const world = screenToWorld(vp, p);
    const radius = radiusPx / Math.max(1e-6, vp.scale);
    const hits = this.inkItems().filter((it) => {
      const g = it.geometry;
      return g !== null && g.kind === 'ink' && g.points.some((q) => Math.hypot(q.x - world.x, q.y - world.y) <= radius);
    });
    if (hits.length === 0) return;
    const ids = hits.map((it) => it.id);
    const pieces: { points: Vec2[]; color: number; width: number }[] = [];
    for (const it of hits) {
      const g = it.geometry;
      if (g === null || g.kind !== 'ink') continue;
      let run: Vec2[] = [];
      for (const q of g.points) {
        if (Math.hypot(q.x - world.x, q.y - world.y) <= radius) {
          if (run.length > 0) {
            pieces.push({ points: run, color: g.color, width: g.width });
            run = [];
          }
        } else {
          run.push(q);
        }
      }
      if (run.length > 0) pieces.push({ points: run, color: g.color, width: g.width });
    }
    this.commit({ label: '擦除笔迹', roots: ids }, () => {
      this.page.remove(ids);
      for (const piece of pieces) this.page.add({ type: ObjType.INK, value: piece }, []);
    });
    this.invalidate();
    this.syncWhiteboard();
    this.sync();
  }

  /** 一键清屏：删掉当前页的全部笔迹对象（走撤销栈，不碰图形与文字） */
  private clearInk(): void {
    this.cancelClearPending();
    this.finishInk();
    const ids = this.inkItems().map((it) => it.id);
    if (ids.length === 0) return;
    this.commit({ label: '清空笔迹', roots: ids }, () => this.page.remove(ids));
    this.notice('已清空笔迹');
    this.invalidate();
    this.syncWhiteboard();
    this.sync();
  }

  /** 收回「再点一次确认」：切工具、退出演示或超时都走这条 */
  private cancelClearPending(): void {
    if (this.clearTimer !== 0) {
      window.clearTimeout(this.clearTimer);
      this.clearTimer = 0;
    }
    this.clearPending = false;
  }

  /**
   * 「一键清屏」是破坏性动作，不直接执行：第一次点只进入确认态（按钮变成「再点一次确认」），
   * 4 秒内再点一次才真的清空。切到别的档位或超时都会把确认态收回。
   */
  private requestClearInk(): void {
    this.finishInk();
    if (this.inkItems().length === 0) return;
    if (this.clearPending) {
      this.clearInk();
      return;
    }
    this.clearPending = true;
    if (this.clearTimer !== 0) window.clearTimeout(this.clearTimer);
    this.clearTimer = window.setTimeout(() => {
      this.clearTimer = 0;
      this.clearPending = false;
      this.syncWhiteboard();
    }, CLEAR_CONFIRM_MS);
    this.syncWhiteboard();
  }

  /** 撤销白板上刚才那一步（笔迹/文字/移动都在同一条文档时间线上） */
  private undoInk(): void {
    this.cancelClearPending();
    this.finishInk();
    if (this.presentation && this.presentCheckpoint !== null && this.history.depth <= this.presentCheckpoint) {
      this.notice('没有演示期间可撤销的改动');
      return;
    }
    const step = this.undo();
    this.notice(step === null ? '没有可撤销的一步' : `已撤销：${step.label}`);
    this.invalidate();
    this.syncWhiteboard();
    this.sync();
  }

  /** 白板按钮：选择 / 笔 / 橡皮 / 撤销。笔再点一下展开或收起色板 */
  private wireWhiteboard(): void {
    const wb = this.dom.whiteboard;
    for (const btn of Array.from(wb.querySelectorAll<HTMLButtonElement>('[data-wb]'))) {
      btn.addEventListener('click', () => {
        this.cancelClearPending();
        const name = btn.dataset['wb'];
        if (name === 'select') {
          this.wbMode = 'select';
          this.wbPaletteOpen = false;
          this.wbEraserOpen = false;
          if (!this.presentation) this.dom.root.classList.remove('drawing');
        } else if (name === 'pen') {
          if (this.wbMode === 'pen') this.wbPaletteOpen = !this.wbPaletteOpen;
          else {
            this.wbMode = 'pen';
            this.wbPaletteOpen = true;
          }
          this.wbEraserOpen = false;
        } else if (name === 'eraser') {
          if (this.wbMode === 'eraser') this.wbEraserOpen = !this.wbEraserOpen;
          else {
            this.wbMode = 'eraser';
            this.wbEraserOpen = true;
          }
          this.wbPaletteOpen = false;
        } else if (name === 'text') {
          this.wbMode = 'text';
          this.wbPaletteOpen = false;
          this.wbEraserOpen = false;
        } else if (name === 'undo') {
          this.undoInk();
        } else if (name === 'exit') {
          this.requestExitPresentation();
        }
        this.syncWhiteboard();
      });
    }
    for (const option of Array.from(wb.querySelectorAll<HTMLButtonElement>('[data-wb-erase]'))) {
      option.addEventListener('click', () => {
        this.cancelClearPending();
        const mode = option.dataset['wbErase'];
        if (mode === 'stroke' || mode === 'pixel') this.wbEraseMode = mode;
        this.syncWhiteboard();
      });
    }
    const clear = wb.querySelector<HTMLButtonElement>('[data-wb-clear]');
    if (clear !== null) clear.addEventListener('click', () => this.requestClearInk());
    for (const swatch of Array.from(wb.querySelectorAll<HTMLButtonElement>('[data-wb-color]'))) {
      swatch.addEventListener('click', () => {
        this.inkColor = swatch.dataset['wbColor'] ?? this.inkColor;
        this.syncWhiteboard();
      });
    }
    for (const width of Array.from(wb.querySelectorAll<HTMLButtonElement>('[data-wb-width]'))) {
      width.addEventListener('click', () => {
        const value = Number(width.dataset['wbWidth']);
        if (Number.isFinite(value) && value > 0) this.inkWidth = value;
        this.syncWhiteboard();
      });
    }
  }

  /**
   * 白板工具条的显隐与选中态。演示模式常驻；编辑模式只在画笔/橡皮/文字档出现。
   * 色板只在「笔」档且用户要求时展开；「一键清屏」与撤销按文档里的笔迹条数与历史深度置灰。
   */
  private syncWhiteboard(): void {
    const wb = this.dom.whiteboard;
    // 就地输入时把底部让给符号栏：白板条在文字模式下也在底部，两者会抢同一块地方
    const editing = this.textEditor !== undefined && this.textEditor.isOpen;
    const active = !editing && (this.presentation || this.wbMode !== 'select');
    wb.hidden = !active;
    this.dom.root.dataset['board'] = this.wbMode;
    if (!active) {
      this.wbPaletteOpen = false;
      this.wbEraserOpen = false;
    }
    const palette = wb.querySelector<HTMLElement>('#wb-palette');
    if (palette !== null) palette.hidden = !(this.wbPaletteOpen && this.wbMode === 'pen');
    const eraser = wb.querySelector<HTMLElement>('#wb-eraser');
    if (eraser !== null) eraser.hidden = !(this.wbEraserOpen && this.wbMode === 'eraser');
    for (const option of Array.from(wb.querySelectorAll<HTMLButtonElement>('[data-wb-erase]'))) {
      option.setAttribute('aria-pressed', String(option.dataset['wbErase'] === this.wbEraseMode));
    }
    const inkCount = this.inkItems().length;
    const clear = wb.querySelector<HTMLButtonElement>('[data-wb-clear]');
    if (clear !== null) {
      // 笔迹被别的路径清空（撤销、擦除）时确认态就失去了对象，顺手收回
      if (inkCount === 0 && this.clearPending) this.cancelClearPending();
      clear.disabled = inkCount === 0;
      clear.classList.toggle('is-confirming', this.clearPending);
      clear.textContent = this.clearPending ? '再点一次确认清屏' : '一键清屏';
    }
    const canUndo = this.presentation
      ? this.history.depth > (this.presentCheckpoint ?? 0)
      : this.history.canUndo;
    for (const btn of Array.from(wb.querySelectorAll<HTMLButtonElement>('[data-wb]'))) {
      const name = btn.dataset['wb'];
      if (name === 'undo') {
        btn.disabled = !canUndo;
        btn.setAttribute('aria-pressed', 'false');
        continue;
      }
      btn.setAttribute('aria-pressed', String(name === this.wbMode));
    }
    for (const swatch of Array.from(wb.querySelectorAll<HTMLButtonElement>('[data-wb-color]'))) {
      swatch.setAttribute('aria-pressed', String(swatch.dataset['wbColor'] === this.inkColor));
    }
    for (const width of Array.from(wb.querySelectorAll<HTMLButtonElement>('[data-wb-width]'))) {
      width.setAttribute('aria-pressed', String(Number(width.dataset['wbWidth']) === this.inkWidth));
    }
  }

  /** 落点是不是一个「点」对象（自由点、路径上的点、中点、交点都算）：演示模式只有它们可拖 */
  private isPointHit(p: Vec2): boolean {
    const hit = hitTest(this.page.viewport, this.page.targets(this.text), p);
    if (hit === null) return false;
    const item = this.page.items().find((it) => it.id === hit.id);
    return item !== undefined && item.geometry !== null && item.geometry.kind === 'point';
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
    // 演示模式不做缩放/平移：只允许拖点与书写，否则「等比例放大」的取景会被滚轮改掉
    if (this.presentation) return;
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
    this.textEditor.reposition();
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
    // 演示模式只留退出（Esc / F5）与书写：Enter 收构造、Space 临时抓手都不该在这一档生效
    if (this.presentation && e.key !== 'F5') {
      if (e.key === ' ' || e.key === 'Enter') e.preventDefault();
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
    // 就地编辑器排在最前：Esc 在它里面只表示「放弃这次输入」
    if (this.textEditor.isOpen) {
      this.textEditor.cancel();
      return;
    }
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
      if (found === null) continue;
      // 菜单里「进入 / 退出演示」是两条显式动作，但 F5 这类全局键必须是切换：
      // 只绑其中一条的话，进了演示再按 F5 就变成「再进一次」，退不出来
      if (found.kind === 'mode' && found.mode === 'presentation') return { ...found, on: 'toggle' };
      return found;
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
    // 选了构造/选择工具就离开画笔档：否则下一次落笔既画线又想构造，两条路都走不干净
    if (!this.presentation && this.wbMode !== 'select') {
      this.wbMode = 'select';
      this.dom.root.classList.remove('drawing');
      this.syncWhiteboard();
    }
    this.machine = new ToolMachine(tool);
    this.lastError = null;
    this.view = this.machine.reset(this.toolContext());
    this.sync();
    this.invalidate();
    // n 等分工具先问份数：工具本身不存状态，确认后写进会话设置（默认 3）
    if (tool.divisions === true) this.openDialog('divisions');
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
    // 换纸前先收拾编辑态：就地编辑器与教学都锚在旧页的对象上
    this.textEditor.close();
    this.tutorial.stop();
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
      // 就地编辑器与教学的可观察面：验收要问「卡片真的出现了、符号栏在左下角、教学停在第几关」
      editing: {
        text: this.textEditor.isOpen,
        symbolBar: !this.dom.symbolbar.hidden,
        symbolGroup: this.textEditor.groupIndex
      },
      tutorial: { open: this.tutorial.isOpen, step: this.tutorial.stepIndex },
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
   * DOM 里现在有什么（14 章要的「工具条与菜单按浏览器验收」就读这几个数）。
   * 断言用节点数而不是截图：「工具条画了 10 个工具」在像素上量不出来，而节点数骗不了人。
   */
  private uiSnapshot(): Record<string, unknown> {
    const d = this.dom;
    const n = (el: HTMLElement, selector: string): number => el.querySelectorAll(selector).length;
    return {
      menus: n(d.menubar, 'button'),
      tools: n(d.palette, '.tool-btn:not(.tool-folder):not(.rail-prefs)'),
      folder: n(d.palette, '.tool-folder'),
      propsGroups: n(d.props, '.group'),
      propsRows: n(d.props, '.row'),
      objects: n(d.objects, '.obj-row'),
      objectsHidden: n(d.objects, '.obj-row.off'),
      tabs: n(d.tabs, '.tab'),
      popOpen: !d.pop.hidden,
      dialog: this.dialogs.name,
      presentation: this.presentation,
      ink: this.inkItems().length,
      wbMode: this.wbMode,
      wbPalette: this.wbPaletteOpen,
      wbEraseMode: this.wbEraseMode,
      wbEraserOpen: this.wbEraserOpen,
      wbClearPending: this.clearPending,
      wbHidden: this.dom.whiteboard.hidden,
      inkColor: this.inkColor,
      inkWidth: this.inkWidth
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

/**
 * 演示模式里允许通过 `run()` 落地的动作：只剩「退出演示」。
 * 拖点走状态机、书写走指针，都不经过这里；于是菜单快捷键、删除、撤销都在这一档被同一句话拦住。
 */
function presentationAllows(action: UiAction): boolean {
  return action.kind === 'mode' && action.mode === 'presentation';
}

/** 白板四档：选择只拖点，笔写字，橡皮擦笔迹，文字插入/编辑文本 */
type WbMode = 'select' | 'pen' | 'eraser' | 'text';

/** 正在画的一笔：颜色与粗细跟着落笔那一刻，点集是世界坐标（缩放/平移时整笔跟着走） */
interface InkStroke {
  readonly color: string;
  readonly width: number;
  readonly points: Vec2[];
}
