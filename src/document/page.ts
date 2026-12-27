/**
 * 一页画板（内部规范 第 4 章那块画布背后的状态，M4-F）。
 *
 * **存在的理由**：`Scene` 只有几何与依赖，`ToolMachine` 只有瞬时相位，而画布要的是两边的并集——
 * 每个对象的样式 / 标签 / 单位后缀 / 锁定与可见位（8.4 的 STYLE 与 8.5 的 flags）、页面级口径
 * （DOCS / VIEW / PAGE.flags）、选择集、运行时视口。这些合起来才是「一页」；没有这一层，
 * 外壳和测试就得各自重抄一遍这些账。
 *
 * 于是这一层是**唯一的构造点**：`targets()` 给交互层与命中测试，`items()` 给显示列表，
 * 两者读同一份 meta。M4-E 的测试脚手架（`test/interaction/helpers.ts`）以前自己拼 `HitTarget[]`、
 * 自己记选择集，现在改为调这里——「测试里的画布」与「浏览器里的画布」因此是同一份代码，
 * 外壳把某个映射写错，交互测试当场就红（第 9 节 #75）。
 *
 * **仍不认识 DOM**：文本度量是注入进来的 `TextCache`，视口的 `size` 与 `dpr` 由外壳在 resize 时给
 * （画布有多大是平台的事，见 `setViewportSize`），其余全部可在 node 里单测。
 *
 * M5 的撤销栈接的账也在这一层：`apply()` 与 `add()` 是本页仅有的两个文档变更入口，
 * 而 `PageState` / `ObjectState` 就是「最小状态快照」的两半（第 6 章）。配色游标 `colorCursor`
 * **不进快照**——它与对象 id 一样单调递增，理由写在 `PageState` 的注释里（#98）。
 */

import type { Geometry } from '../core/geometry/geometry';
import { ok, type Result } from '../core/result';
import { clampDecimals } from '../core/geometry/measure';
import { ObjType } from '../core/objects/types';
import type { Params } from '../core/objects/params';
import { type NumField, withNumField } from '../core/objects/params';
import { Scene, type NodeState } from '../core/objects/scene';
import type { DisplayDocs, DrawItem } from '../render/display';
import { hitRectOf, sliderOf } from '../render/display';
import type { HitTarget } from '../render/hit';
import type { SnapOptions } from '../render/snap';
import type { TextCache } from '../render/text';
import type { Viewport, ViewSize } from '../render/viewport';
import { makeViewport } from '../render/viewport';
import { DEFAULT_PALETTE } from '../render/theme';
import type { DecodedObject, DocsRecord, ObjectRecord, PageRecord, StyleRecord, ViewRecord } from '../io/gsb/model';
import { ANGLE_UNIT, UNIT, defaultDocs, defaultExtras, defaultHead, defaultStyle, defaultView, OBJ_FLAG } from '../io/gsb/model';
import { linkPage, unlinkPage, type DroppedObject } from '../io/gsb/link';
import { applyIntent, type ApplyOutcome } from '../interaction/apply';
import type { ToolIntent } from '../interaction/intents';
import { typeLabel } from '../interaction/machine';
import type { ToolDocs } from '../interaction/tool';
import type { PageDisplayConfig } from './map';
import { displayConfigOf, displayStyleOf, hasFlag, isEnumValue, PAGE_FLAG, viewportOriginOf, viewOfViewport, withFlag, type PageFlagName } from './map';

/** 画布还没有尺寸时的兜底：800×600 与 1 单位 = 40 像素，与 M4-E 的测试脚手架同一口径 */
const DEFAULT_SIZE: ViewSize = { width: 800, height: 600 };
const DEFAULT_SCALE = 40;

/**
 * 一个对象在文档层的附加数据（内核 `ObjNode` 之外的那一半）。
 * `visible` / `locked` / `labelAttached` 存成 8.5 的位而不是三个布尔字段：
 * `toRecord()` 直接写这个数，于是「界面上的勾选框」与「文件里的字节」之间没有第二份真值。
 */
export interface ObjMeta {
  label: string;
  style: StyleRecord;
  flags: number;
  /** MEASURE_* 的 `unit_override`；空串 = 跟随 `DOCS.default_unit` */
  unitOverride: string;
  /** PARAMETER 的动画位（2.15，消费者在 M5）：这一层只负责搬，不解释 */
  animated: boolean;
  animSpeed: number;
}

/** 自动标签的形状（`nextLabel` 的产物）。只有长这样的标签才允许被撤销栈改名，见 `relabelCollisions` */
const AUTO_LABEL = /^[A-Z](?:′{1,3})?$/;

/**
 * 一页的**页级**最小状态快照（内部规范 第 6 章）。
 *
 * 缺的两样是故意的，理由都写在这里而不是别处：
 * - `viewport` / `VIEW.scale` / 原点：**视口是观看方式，不是文档内容**。把它放进撤销栈，
 *   「撤销刚才那条构造」会连带把用户在这之前做的平移缩放一起退回（#98）。
 * - 配色游标 `colorCursor`：它是**单调**的，与对象 id 同一条纪律（3.2）。重做装回的是原对象连它的颜色，
 *   不需要游标倒退；而撤销后新画的对象取下一个颜色，就不会与那个被撤销又重做回来的对象撞色（#98）。
 */
export interface PageState {
  name: string;
  /** 含 `defaultDecimals`（8.4 的 DOCS 尾部追加，M5-E2 落盘）；撤销因此不必再单列一份页内小数位 */
  docs: DocsRecord;
  flags: number;
  /** VIEW 里属于文档口径的两格（网格图案与底色），不含 scale/origin */
  gridMode: number;
  bgColor: number;
}

/** 一格对象状态 = 内核那一半（`NodeState`）+ 文档附加的那一半（`ObjMeta`） */
export interface ObjectState {
  node: NodeState;
  meta: ObjMeta;
}

/** 一页的来路：`.gsb` 的 DOCS / VIEW / PAGE 三段 + 画布给的尺寸 */
export interface PageInit {
  readonly pageId?: number;
  readonly name?: string;
  /**
   * 文档级口径那一份。**多页时必须给同一个对象**（`Document` 给的就是同一个），
   * 因为 8.3 的 DOCS 是一个文件一个 chunk，不是每页一个（#102）。
   * 不给就自己起一份：单页文档与测试脚手架走这条路。
   */
  readonly caliber?: Caliber;
  readonly view?: ViewRecord;
  readonly flags?: number;
  readonly size?: ViewSize;
  readonly dpr?: number;
  readonly scale?: number;
}

/**
 * 文档级口径（裁决 #102）：8.4 的那个 DOCS chunk，含 M5-E2 落盘的默认小数位。
 *
 * 为什么不是一个字段一份、每页各存一套：`PageRecord`（8.3 的 PAGE chunk）里**没有 docs**，
 * 整个文件只有一份 DOCS。若运行时按页各存一份，保存时就得挑一份写回去，其余各页的口径静默丢失——
 * 那正是 #97 那句「改了没反应」的更坏版本：改了、有反应、重开之后没了。
 *
 * 于是 `Page.docs` 是这个共享对象的读出口，`setCaliber` / `setSnapFlags` / `setPageState` 就地写字段。
 * 共享能被打破的唯一写法是「换引用」，所以 `setPageState` 也必须是逐字段赋值（那里有注释指着这条）。
 * 默认小数位曾经是 `Caliber` 上一格独立的内存字段（M4-F 遗留），落进 DOCS 之后由 `pageState()`
 * 的那份 `docs` 快照一并带走，撤销与重做不再需要第二处同步——两格会漂移的那种账本从根上少了一份。
 */
export interface Caliber {
  docs: DocsRecord;
}

export function defaultCaliber(pageCount = 1): Caliber {
  return { docs: defaultDocs(pageCount) };
}

/** 自动标签的字母表（2.1 的 A、B、C…）。用完一轮加素号而不是撞车，见 `nextLabel` */
const LABEL_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** 素号轮次上限：A⁗ 之后不再自动命名——宁可没有标签，也不要两个对象在画布上同名（#67 的同一判据） */
const LABEL_MAX_PRIME = 3;

/** 自动带标签的类型：只有点。线与圆靠端点与圆心的字母就够辨认，给每条线一个字母只会更吵 */
const LABELLED_TYPES: ReadonlySet<ObjType> = new Set([
  ObjType.FREE_POINT,
  ObjType.POINT_ON_PATH,
  ObjType.INTERSECTION,
  ObjType.MIDPOINT,
  ObjType.PERP_FOOT
]);

/** 「点里面也算命中」的内部对象（第 5 章的 `interior` 档）；按类型判，不看填充色是否非零 */
const FILLED_TYPES: ReadonlySet<ObjType> = new Set([
  ObjType.POLYGON_INTERIOR,
  ObjType.CIRCLE_INTERIOR,
  ObjType.SECTOR_INTERIOR,
  ObjType.BOW_INTERIOR
]);

/** 文本类对象没有别的可点东西，命中框只能来自排版（`label` 档） */
function isTextual(g: Geometry): boolean {
  return g.kind === 'measure' || g.kind === 'text' || g.kind === 'button';
}

export class Page {
  /**
   * 这一页的场景。`fromRecord` 会把它整个换成装配好的那个（`linkPage` 带着 id 与依赖图建完），
   * 所以字段不是 `readonly`——构造器先给一个空场景，装配路径随后接管。
   */
  scene: Scene = new Scene();
  readonly meta = new Map<number, ObjMeta>();
  pageId: number;
  name: string;
  /**
   * 文档级口径。多页时这一份在**所有页之间是同一个对象**（`Caliber` 的注释给了理由，#102），
   * 所以它 `readonly`：能换的是里面的字段，不是引用。
   */
  readonly caliber: Caliber;
  /** 8.4 的 VIEW 的持久部分：缩放、视口左上的世界点、网格图案、底色 */
  view: ViewRecord;
  /** PAGE.flags 的三个显示位 */
  flags: number;
  selection: number[] = [];
  /** 运行时视口 = `view` 的 scale/origin + 画布的 size/dpr。只有 `setViewportSize` 与 `setViewport` 会动它 */
  viewport: Viewport;
  /** 装配这页时用的原记录，`toRecord()` 据此保留 foreign 字节与原次序；内存里新建的页为 null */
  private source: PageRecord | null = null;
  /** 调色板游标：第 n 个新对象取 `DEFAULT_PALETTE[n % 8]`（4.4 的「同页可区分」） */
  private colorCursor = 0;

  /** 8.4 的 DOCS 的读出口（共享那一份）。写口径只有 `setCaliber` / `setSnapFlags` / `setPageState` 三条路 */
  get docs(): DocsRecord {
    return this.caliber.docs;
  }

  /**
   * 新建度量与标签文本的默认小数位，真值就是 DOCS 里那一格（8.4 的尾部追加字段）。
   * 在出口夹一次：读进来的 u8 可能来自损坏文件，而格式化器只认 `clampDecimals` 的口径。
   */
  get defaultDecimals(): number {
    return clampDecimals(this.docs.defaultDecimals);
  }

  private constructor(init: PageInit) {
    this.pageId = init.pageId ?? 1;
    this.name = init.name ?? 'P';
    this.caliber = init.caliber ?? defaultCaliber(1);
    this.view = init.view ?? defaultView();
    this.flags = init.flags ?? PAGE_FLAG.showGrid;
    const scale = init.scale ?? this.view.scale;
    this.viewport = makeViewport(viewportOriginOf(this.view), scale, init.size ?? DEFAULT_SIZE, init.dpr ?? 1);
    // 视口是这一页的真值，VIEW 只是它的持久化：立刻同步，免得「改了视口没写回」在保存时静默丢掉缩放
    this.view = viewOfViewport(this.viewport, this.view);
  }

  /* -------------------------------------------------------------- 装配与拆解 */

  /** 空白一页。`scale` 不给就用 `DEFAULT_SCALE`：`defaultView()` 的 1.0 是「1 单位 = 1 像素」，画布上什么都看不清 */
  static blank(init: PageInit = {}): Page {
    return new Page({ scale: DEFAULT_SCALE, ...init });
  }

  /**
   * 从 `.gsb` 的页面记录装配，并返回丢失清单（foreign / 缺父级联），外壳据此提示「这页有 N 个对象本版本读不了」。
   *
   * 8.5 的 `selected` 位在这里**读入即转成选择集并从 flags 清掉**（第 12 节「M4 载入后即清除」的落点）：
   * 选中态是运行态而不是文档内容，留着它会让「打开 → 另存为」在字节上把窗口里的勾选持久化下去。
   */
  static fromRecord(rec: PageRecord, init: PageInit = {}): { page: Page; dropped: readonly DroppedObject[] } {
    const linked = linkPage(rec);
    const page = new Page({ ...init, view: rec.view, flags: rec.flags, scale: rec.view.scale });
    // 装好的场景接管构造器给的那个空场景：id 与依赖图都在里面，换掉比逐对象 add 便宜且不改 id（3.2）
    page.scene = linked.scene;
    page.pageId = rec.pageId;
    page.name = rec.name;
    page.source = rec;
    const selected: number[] = [];
    for (const obj of rec.objects) {
      if (!linked.scene.has(obj.id)) continue;
      page.meta.set(obj.id, metaFromRecord(obj));
      if (hasFlag(obj.flags, OBJ_FLAG.selected)) selected.push(obj.id);
    }
    page.selection = selected;
    // 载入的文件次序未知，游标按「已有多少个」起步，新对象的颜色就不会与第一个对象撞上
    page.colorCursor = linked.scene.objectCount;
    return { page, dropped: linked.dropped };
  }

  /**
   * 写回页面记录。
   *
   * 先把当前 meta 覆盖到「原记录的副本」上（保留 foreign 与未装回的对象原样），再交给 `unlinkPage`
   * 刷新 params 与 parents——写记录的实现只有那一个（FORMAT 第 20 节第 6 条要求的确定性据此成立），
   * 而交互新建的对象因为已经带 meta 进入列表，不会被 `unlinkPage` 追加时退回黑色默认样式。
   */
  toRecord(): PageRecord {
    const merged: PageRecord = {
      pageId: this.pageId,
      name: this.name,
      flags: this.flags,
      view: viewOfViewport(this.viewport, this.view),
      objects: this.recordsWithMeta()
    };
    return unlinkPage(merged, this.scene);
  }

  private recordsWithMeta(): ObjectRecord[] {
    const out: ObjectRecord[] = [];
    const seen = new Set<number>();
    for (const rec of this.source?.objects ?? []) {
      seen.add(rec.id);
      // foreign 与「场景里没有」（读入即丢、或用户删掉但原页还带着字节）的记录逐字带回
      if (rec.kind === 'foreign' || !this.scene.has(rec.id)) {
        out.push(rec);
        continue;
      }
      out.push(this.decodedWithMeta(rec.id));
    }
    for (const id of this.scene.idsInDepOrder()) {
      if (seen.has(id)) continue;
      out.push(this.decodedWithMeta(id));
    }
    return out;
  }

  /** 一条解码记录 = 场景给的（type / params / parents）+ 本页给的（label / style / flags / extras） */
  private decodedWithMeta(id: number): DecodedObject {
    const node = this.scene.node(id);
    const m = this.metaOf(id);
    if (node === undefined) throw new Error(`#${id} 不在场景里，写不出记录`);
    return {
      kind: 'decoded',
      id,
      type: node.params.type,
      flags: withFlag(m.flags, OBJ_FLAG.selected, this.selection.includes(id)),
      parents: [...node.parents],
      label: m.label,
      style: m.style,
      params: node.params,
      extras: { unitOverride: m.unitOverride, animated: m.animated, animSpeed: m.animSpeed }
    };
  }

  /* ------------------------------------------------------------------ 口径 */

  /** DOCS + VIEW + PAGE.flags → 画布每一格的显示口径。吸附与网格线经由同一个函数，因此不可能分叉 */
  config(): PageDisplayConfig {
    return displayConfigOf(this.docs, this.view, this.flags);
  }

  displayDocs(): DisplayDocs {
    return this.config().displayDocs;
  }

  snapOptions(): SnapOptions {
    return this.config().snap;
  }

  /** 给 `ToolContext.docs`：角度制与小数位属文档口径，不是工具自己定的 */
  toolDocs(): ToolDocs {
    return { angleUnit: this.config().angleUnit, decimals: this.defaultDecimals };
  }

  /* ------------------------------------------------------------ 画布的三个视图 */

  /** 显示列表的输入。`geometry` 为 null 的对象照样给出——「降级还是不画」由 `display.ts` 按状态判（#2） */
  items(): DrawItem[] {
    const out: DrawItem[] = [];
    for (const id of this.scene.idsInDepOrder()) {
      const node = this.scene.node(id);
      if (node === undefined) continue;
      const m = this.metaOf(id);
      out.push({
        id,
        type: node.params.type,
        geometry: node.geometry,
        state: node.state,
        style: displayStyleOf(m.style, m.flags),
        label: m.label,
        unitOverride: m.unitOverride
      });
    }
    return out;
  }

  /**
   * 命中目标表（第 5 章）。三条过滤都收在这里，交互层因此不需要任何对应的分支：
   * - 没有几何的不进表（#2：从未有效过的对象没有可命中的东西）；
   * - 锁定的也进表但带 `locked`，由 `hitCandidates` 剔掉（#74）；
   * - 文本类对象的矩形取自 `hitRectOf`（文本行 ∪ 参数滑块），与刚画出去的那份排版是同一个数。
   */
  targets(text: TextCache, vp: Viewport = this.viewport): HitTarget[] {
    const docs = this.displayDocs();
    const out: HitTarget[] = [];
    for (const item of this.items()) {
      const g = item.geometry;
      if (g === null || !item.style.visible) continue;
      // `hitRectOf` = 文本行 ∪ 参数滑块：可点的区域按构造等于画出来的东西
      const rect = isTextual(g) ? hitRectOf(item, vp, text, docs) : null;
      const slider = sliderOf(item, vp, text, docs);
      out.push({
        id: item.id,
        geometry: g,
        zOrder: item.style.zOrder,
        filled: FILLED_TYPES.has(item.type),
        locked: this.isLocked(item.id),
        pointRadiusPx: g.kind === 'point' ? item.style.pointSizePx : undefined,
        textRectPx: rect === null ? undefined : rect,
        sliderPx: slider === null ? undefined : slider.trackPx
      });
    }
    return out;
  }

  /* ---------------------------------------------------------------- 选择集 */

  select(ids: readonly number[], mode: 'replace' | 'toggle' | 'add' = 'replace'): void {
    const allowed = this.selectable(ids);
    if (mode === 'replace') this.selection = allowed;
    else if (mode === 'add') this.selection = unionSorted(this.selection, allowed);
    else this.selection = toggle(this.selection, allowed);
  }

  isSelected(id: number): boolean {
    return this.selection.includes(id);
  }

  /** 2.12 的「锁定后不可选中」：一切选择变更都先过这一道，外壳、面板、框选共用。整页锁同样在这里生效（#88） */
  selectable(ids: readonly number[]): number[] {
    return ids.filter((id) => !this.isLocked(id));
  }

  /* ---------------------------------------------------------------- 显示位 */

  /** 8.5 的 visible 位（2.2 的显示 / 隐藏）。隐藏时把它踢出选择集，否则选中框留在看不见的位置 */
  setVisible(ids: readonly number[], on: boolean): void {
    for (const id of ids) {
      const m = this.metaOf(id);
      m.flags = withFlag(m.flags, OBJ_FLAG.visible, on);
    }
    if (!on) this.selection = this.selection.filter((id) => !ids.includes(id));
  }

  setLocked(ids: readonly number[], on: boolean): void {
    for (const id of ids) {
      const m = this.metaOf(id);
      m.flags = withFlag(m.flags, OBJ_FLAG.locked, on);
    }
    this.dropLockedFromSelection();
  }

  /** 锁定的对象退出选择集（2.12）。`setLocked` 与 `setPageFlag('pageLocked')` 共用这一条（#88） */
  private dropLockedFromSelection(): void {
    if (this.selection.length === 0) return;
    this.selection = this.selection.filter((id) => !this.isLocked(id));
  }

  /* ------------------------------------------------------------ 页面级设置 */

  /**
   * PAGE.flags 的三个显示位（8.4）。菜单「显示 → 网格 / 坐标轴 / 锁定整页」与属性面板的页级分组
   * 共用这一条通道（#84）：勾选框与文件里那三个位之间不允许有第二份真值（#75）。
   */
  setPageFlag(name: PageFlagName, on: boolean): void {
    this.flags = withFlag(this.flags, PAGE_FLAG[name], on);
    if (name === 'pageLocked') this.dropLockedFromSelection();
  }

  pageFlag(name: PageFlagName): boolean {
    return hasFlag(this.flags, PAGE_FLAG[name]);
  }

  /** 8.5 的 bit2（`PAGE_FLAG.pageLocked`）。**整页锁是叠加在每对象锁之上的另一道闸**，不改写任何对象的 `OBJ_FLAG.locked`（#88） */
  get pageLocked(): boolean {
    return hasFlag(this.flags, PAGE_FLAG.pageLocked);
  }

  /** 「这一个对象现在锁着吗」= 自身锁定位 ∨ 整页锁。命中表与选择过滤共用这一个判据 */
  isLocked(id: number): boolean {
    return hasFlag(this.metaOf(id).flags, OBJ_FLAG.locked) || this.pageLocked;
  }

  /** 8.4 的 `VIEW.grid_mode`。图案与显示位是两回事（#51），所以这里只动图案，不碰 bit0 */
  setGridMode(code: number): void {
    this.view = { ...this.view, gridMode: code };
  }

  /**
   * 「文档属性…」那几格口径（8.4 的 DOCS 四格 + 默认小数位）。
   *
   * 逐字段自卫而不是照单全收：这些值的来源是对话框里的 `<input>`，
   * 而 `gridSpacing = 0` 会让吸附与刻度间距一起除零（`render/snap.ts`），NaN 会一路传到度量文本上。
   * 不接受的字段保持原值——「改了一格里毒了整页」不是用户能理解的行为。
   */
  setCaliber(input: { gridSpacing?: number; angleUnit?: number; defaultUnit?: number; decimals?: number; defaultFont?: string }): void {
    const docs = this.docs;
    const { gridSpacing, angleUnit, defaultUnit, decimals, defaultFont } = input;
    if (gridSpacing !== undefined && Number.isFinite(gridSpacing) && gridSpacing > 0) docs.gridSpacing = gridSpacing;
    if (angleUnit !== undefined && isEnumValue(ANGLE_UNIT, angleUnit)) docs.angleUnit = angleUnit;
    if (defaultUnit !== undefined && isEnumValue(UNIT, defaultUnit)) docs.defaultUnit = defaultUnit;
    // 空串会让 `TextCache` 拿到 `font:  px sans-serif` 这类畸形声明；只有真名字才写回
    if (defaultFont !== undefined && defaultFont.trim() !== '') docs.defaultFont = defaultFont.trim();
    if (decimals !== undefined && Number.isFinite(decimals)) docs.defaultDecimals = clampDecimals(Math.round(decimals));
  }

  /** 「显示 → 吸附点」与文档属性里的三个吸附位（2.9） */
  setSnapFlags(input: { enabled?: boolean; toGrid?: boolean; toObject?: boolean }): void {
    const docs = this.docs;
    if (input.enabled !== undefined) docs.snapEnabled = input.enabled;
    if (input.toGrid !== undefined) docs.snapToGrid = input.toGrid;
    if (input.toObject !== undefined) docs.snapToObject = input.toObject;
    // 单开子位却不动总开关，用户看到的效果是「什么都没变」，所以任一子位被打开时顺手把总开关带上。
    // 反向不做：关总开关时两个子位原样留着，那才是「临时不用吸附、等下还要开回来」
    if (input.toGrid === true || input.toObject === true) docs.snapEnabled = true;
  }

  /** PARAMETER 的动画位（2.15）。这里只记账，播放器属 M5 的时钟——与 `meta.animated` 的注释同一条口径 */
  setAnimation(ids: readonly number[], on: boolean, speed?: number): void {
    for (const id of ids) {
      const m = this.metaOf(id);
      m.animated = on;
      if (speed !== undefined && Number.isFinite(speed) && speed > 0) m.animSpeed = speed;
    }
  }

  /**
   * 可改的数字格里的一格（2.5 的参数四格、2.7 的采样段数 / 取样区间 / 迭代深度）。
   * 写的是**原始数**：夹区间与吸附归求值口径（`parameterValue`，#29 的分工），这里若先算一遍就有第二套真值。
   * `min >= max` 也不在这里挡——内核会判这个对象无效，3.3 的冻结与「拖动相关对象可恢复」接着管
   * （面板那两行报的是求值后的值，所以用户看得见自己填坏了什么）。采样段数与深度越界同理：
   * 越界是 `limit_exceeded`，那一格停在最后一次能算出来的样子，而不是被谁悄悄改小。
   *
   * 与 `setDecimals` 同一条批量口径：没有这一格的格子静默跳过，
   * 免得「选中一个参数与一条线段、改一次步长」整批失败。
   */
  setNumField(ids: readonly number[], field: NumField, value: number | null): void {
    for (const id of ids) {
      const node = this.scene.node(id);
      if (node === undefined) continue;
      // 写入只经由 `withNumField`：画布上的滑块走 `applyIntent`，面板走这里，两条路共用一个字段表
      const next = withNumField(node.params, field, value);
      if (next === null) continue;
      this.scene.replaceParams(id, next);
    }
  }

  /**
   * 迭代表换「深度由谁控制」（2.7，M5-E2）：0 = 常数深度，非 0 = 一个 `PARAMETER` 对象的 id。
   *
   * parents 的布局是 `[初象 × n, 映象 × n, 深度参数?]`，深度参数必须是最后一项（求值器钉死这条），
   * 所以换来源 = 换掉最后一项并同时改 `params.depthSource`。两件事走 `Scene.replaceDefinition`
   * 一次做完，否则中间那一帧必然求值失败。
   *
   * 非法输入一律整格跳过而不是整批失败：选中的可能是混合集，而把一个线段送进来时安静地什么都不做，
   * 比让「改一个迭代」把别的格子也带崩要好。参数不存在、参数就是初象之一、成环（`setParents` 会拒）
   * 这三种都落在同一个「跳过」里。
   */
  setIterationDepthSource(ids: readonly number[], sourceId: number): void {
    if (!Number.isInteger(sourceId) || sourceId < 0) return;
    if (sourceId !== 0) {
      const candidate = this.scene.node(sourceId);
      if (candidate === undefined || candidate.params.type !== ObjType.PARAMETER) return;
    }
    for (const id of ids) {
      const node = this.scene.node(id);
      if (node === undefined || node.params.type !== ObjType.ITERATION || id === sourceId) continue;
      const value = node.params.value;
      const base = node.parents.slice(0, 2 * value.initialCount);
      if (base.length !== 2 * value.initialCount || base.includes(sourceId)) continue;
      const parents = sourceId === 0 ? base : [...base, sourceId];
      const params: Params = { type: ObjType.ITERATION, value: { ...value, depthSource: sourceId } };
      this.scene.replaceDefinition(id, params, parents);
    }
  }

  /**
   * 度量 / 计算 / 参数对象的小数位（8.4 的 `decimals u8` 就在 params 里，所以这里改 params）。
   * 没有这一格的类型静默跳过：面板只对 `MEASURE_*` / `CALCULATION` / `PARAMETER` 发这一行，
   * 跳过而不是报错，是为了让「批量改 12 个对象里有 2 个不是度量」这种混合选择不至于整批失败。
   */
  setDecimals(ids: readonly number[], decimals: number): void {
    const d = clampDecimals(Math.round(decimals));
    for (const id of ids) {
      const node = this.scene.node(id);
      if (node === undefined) continue;
      const value = node.params.value;
      if (value === null || typeof value !== 'object' || !('decimals' in value)) continue;
      this.scene.replaceParams(id, { ...node.params, value: { ...value, decimals: d } } as Params);
    }
  }

  /** `unit_override`（7.3）在 meta 而不在 params：空串 = 跟随 `DOCS.default_unit` */
  setUnitOverride(ids: readonly number[], unit: string): void {
    for (const id of ids) this.metaOf(id).unitOverride = unit;
  }

  /** 4.5 的标签显隐（`STYLE.label_visible`）与 2.1 的自定义文本。空串 = 回到自动标签 */
  setLabel(id: number, text: string): void {
    const m = this.metaOf(id);
    m.label = text;
    m.flags = withFlag(m.flags, OBJ_FLAG.labelAttached, text.length > 0);
  }

  setLabelVisible(id: number, on: boolean): void {
    this.setStyle(id, { labelVisible: on });
  }

  labelOf(id: number): string {
    return this.metaOf(id).label;
  }

  /** 状态栏与属性面板的显示名：有标签用标签，否则「中文名 #id」（与 `machine.ts` 的 `labelOf` 同一口径） */
  displayNameOf(id: number): string {
    const label = this.labelOf(id);
    if (label.length > 0) return label;
    const node = this.scene.node(id);
    return node === undefined ? `#${id}` : `${typeLabel(node.params.type)} #${id}`;
  }

  styleOf(id: number): StyleRecord {
    return this.metaOf(id).style;
  }

  setStyle(id: number, patch: Partial<StyleRecord>): void {
    const m = this.metaOf(id);
    m.style = { ...m.style, ...patch };
  }

  /* ------------------------------------------------------------------ 变更 */

  /** 没记过账的对象取默认 meta（8.4 的 `defaultStyle()` + visible）。写而不读会让面板读到 null 分支 */
  metaOf(id: number): ObjMeta {
    let m = this.meta.get(id);
    if (m === undefined) {
      m = defaultMeta();
      this.meta.set(id, m);
    }
    return m;
  }

  /**
   * 建一个对象并记账。演示文件装配与 M5 的撤销重做走这条，与 `apply()` 共用同一份默认配色 / 标签规则。
   * 退化处理与 `applyIntent` 一致：`Scene.add` 会入库并标 invalid，这里把它当失败报出来，由调用方决定提示还是回滚。
   */
  add(params: Params, parents: readonly number[] = [], opts: { implicit?: boolean } = {}): { id: number; ok: boolean } {
    const r = this.addOrFault(params, parents, opts);
    return r.ok ? { id: r.value, ok: true } : { id: -1, ok: false };
  }

  /**
   * 与 `add` 走同一条路，但把内核的失败原因原样带出来——代码 API 需要说清「为什么没作成」，
   * 而 `add` 的布尔返回只够界面用。失败时场景里不会留下半个对象：`Scene.add` 在链接父项失败时就不插节点。
   */
  addOrFault(params: Params, parents: readonly number[] = [], opts: { implicit?: boolean } = {}): Result<number> {
    const r = this.scene.add(params, parents);
    if (!r.ok) return r;
    this.decorate([r.value.id], opts.implicit === true ? null : r.value.id);
    return ok(r.value.id);
  }

  /**
   * 剪贴板落地的一格（M5-C）。与 `add()` 的差别只有一句：建出来之后把碎片里那份显示数据盖过默认装饰——
   * 复制一份构造，用户期望拿到的是同一个颜色、同样的隐藏态与单位后缀，而不是轮转到的下一个默认色。
   *
   * `selected` 位在这里被清掉：选中态是运行态而不是文档内容（8.5 那个位在 `fromRecord` 里同样不带走），
   * 粘出来的哪些算选中由 `installFragment` 最后那一句 `select` 统一说。标签则是照抄的，
   * 抄完之后由调用方走 `relabelCollisions`——与撤销重做同一套收拾规则（#99），此处不另写一份。
   */
  paste(params: Params, parents: readonly number[], meta: ObjMeta): { id: number; ok: boolean } {
    const made = this.add(params, parents);
    if (!made.ok) return made;
    const m = copyMeta(meta);
    m.flags = withFlag(m.flags, OBJ_FLAG.selected, false);
    this.meta.set(made.id, m);
    return made;
  }

  /** 删除并连带清 meta：`Scene.remove` 按依赖图级联，样式必须跟着级联，否则残留配色会污染后来的同 id */
  remove(ids: readonly number[]): void {
    for (const id of ids) {
      const gone = this.scene.remove(id);
      if (!gone.ok) continue;
      for (const dropped of gone.value) this.meta.delete(dropped);
      this.selection = this.selection.filter((s) => !gone.value.includes(s));
    }
  }

  /**
   * 落一次鼠标事件产生的意图（3.1 的分界线：状态机不改文档，改文档只有这一个入口）。
   *
   * 与 M4-E 脚手架的 `consume()` 同构：intent 按序应用、`select` 只动选择集、构造成功即选中新对象、
   * 失败留下原因给状态栏。差别只在 `decorate`——新对象的配色与标签在这里分配，
   * 所以浏览器里和测试里看到同一套默认值。
   */
  apply(intents: readonly ToolIntent[]): ApplyOutcome {
    const ids: number[] = [];
    for (const intent of intents) {
      if (intent.kind === 'select') {
        this.applySelect(intent.ids, intent.mode);
        continue;
      }
      const r = applyIntent(this.scene, intent);
      if (!r.ok) return r;
      ids.push(...r.ids);
      if (intent.kind === 'construct') {
        // `applyIntent` 把顺手建的隐式点排在前面、目标对象在最后，所以「最后一个」就是用户要的那个
        this.decorate(r.ids, r.ids.at(-1) ?? null);
        this.selection = [...r.ids];
      }
    }
    return { ok: true, ids };
  }

  private applySelect(ids: readonly number[], mode: 'replace' | 'toggle' | 'addToBox'): void {
    const allowed = this.selectable(ids);
    if (mode === 'replace') this.selection = allowed;
    else if (mode === 'addToBox') this.selection = unionSorted(this.selection, allowed);
    else this.selection = toggle(this.selection, allowed);
  }

  /**
   * 给新对象补显示数据（4.4 的默认配色 + 2.1 的自动标签）。
   *
   * `labelId` 为 null 时不命名：一次构造顺手落下的隐式点是「临时拿来当端点」的，
   * 给它们编号会让用户得到两个用不上的标签。`nextLabel` 只看已有标签，所以这一步的顺序不能反。
   */
  private decorate(ids: readonly number[], labelId: number | null): void {
    for (const id of ids) {
      const m = this.metaOf(id);
      m.style = { ...m.style, strokeColor: this.nextColor() };
      m.flags = withFlag(m.flags, OBJ_FLAG.visible, true);
    }
    if (labelId === null) return;
    const node = this.scene.node(labelId);
    if (node === undefined || !LABELLED_TYPES.has(node.params.type)) return;
    const m = this.metaOf(labelId);
    if (m.label.length > 0) return;
    m.label = this.nextLabel();
    m.flags = withFlag(m.flags, OBJ_FLAG.labelAttached, m.label.length > 0);
  }

  /** 色觉友好八色轮转（4.4）。随机取色会在同一页里撞车，顺序取色不会——除非画到第 9 个对象 */
  private nextColor(): number {
    const c = DEFAULT_PALETTE[this.colorCursor % DEFAULT_PALETTE.length] ?? 0x000000ff;
    this.colorCursor += 1;
    return c;
  }

  /** 未占用的下一个自动标签：A…Z、A′…Z′、A″…，用完就不再生成 */
  private nextLabel(): string {
    const used = new Set<string>();
    for (const m of this.meta.values()) if (m.label.length > 0) used.add(m.label);
    for (let round = 0; round <= LABEL_MAX_PRIME; round++) {
      for (const ch of LABEL_LETTERS) {
        const name = round === 0 ? ch : `${ch}${'′'.repeat(round)}`;
        if (!used.has(name)) return name;
      }
    }
    return '';
  }

  /* ---------------------------------------------------------- 命令层的两个原语 */

  /**
   * 读一格对象状态（内部规范 第 6 章「受影响对象的**最小**状态快照」）。
   *
   * 两条都不显眼但必须写下来的规矩：
   * - **只读**：不能顺手 `metaOf(id)`，那个函数会在没有 meta 时创建一格，而「拍快照」把文档改了就
   *   等于撤销栈里凭空多出一条没人做的修改。
   * - **深复制 meta**：`ObjMeta.flags` / `label` 是被就地改的（`setVisible` / `setLabel`），
   *   存引用的话下一次修改会连快照一起改掉，撤销拿回来的就是修改后的值。
   */
  objectState(id: number): ObjectState | null {
    const node = this.scene.nodeState(id);
    if (node === null) return null;
    const m = this.meta.get(id);
    return { node, meta: m === undefined ? defaultMeta() : copyMeta(m) };
  }

  /** 装回一格；`null` = 这一格不该有对象（撤销一次新建，或重做一次删除）。调用方负责依赖序 */
  restoreObject(id: number, s: ObjectState | null): void {
    this.scene.restoreNode(id, s === null ? null : s.node);
    if (s === null) this.meta.delete(id);
    else this.meta.set(id, copyMeta(s.meta));
    if (!this.scene.has(id)) this.selection = this.selection.filter((x) => x !== id);
  }

  pageState(): PageState {
    return {
      name: this.name,
      docs: { ...this.docs },
      flags: this.flags,
      gridMode: this.view.gridMode,
      bgColor: this.view.bgColor
    };
  }

  /**
   * 写回页级字段。**缩放与平移原点不在这里**（`PageState` 的注释给了理由），
   * 所以这一句不会把用户在你看不见的时候做的平移一起撤销掉。
   */
  setPageState(s: PageState): void {
    this.name = s.name;
    // 逐字段写回而不是换引用：口径那一份是全文档共享的，换引用等于把这一页从共享上悄悄摘下来（#102）。
    // `defaultDecimals` 就在这份 docs 里，撤销装回它不需要第二处赋值
    Object.assign(this.docs, s.docs);
    this.flags = s.flags;
    this.view = { ...this.view, gridMode: s.gridMode, bgColor: s.bgColor };
  }

  /**
   * 改页名（2.11 的「重命名」）。来源是对话框里的 `<input>`，所以在系统边界上自卫：
   * 收掉首尾空白、掐掉换行（页名会进标签栏与菜单文案，一个换行能把标签顶高），空名保持原值——
   * 「改成一格空的」不是重命名而是没改，静默接受只会让人以为名字丢了。
   */
  rename(name: string): boolean {
    const clean = name.replace(/[\r\n]+/g, ' ').trim().slice(0, 40);
    if (clean === '' || clean === this.name) return false;
    this.name = clean;
    return true;
  }

  /**
   * 装回快照之后收拾标签（第 6 章 #99）：撤销一次新建、再画一个新点，那个新点会拿走空出来的字母；
   * 此时重做，装回来的点不能与它同名——两个 A 在画布上是看不见的重复，2.1 的自动命名就白做了。
   *
   * 只动**自动标签**：形状对不上 A…Z / A′ / A″ / A‴ 的那一格是用户自己打的字，
   * 重做一次不该把人家取的名字改掉（用户手写的重名本来也允许，2.13 没有唯一性要求）。
   */
  relabelCollisions(ids: readonly number[]): void {
    for (const id of ids) {
      const label = this.meta.get(id)?.label ?? '';
      if (!AUTO_LABEL.test(label) || this.labelTaken(label, id) === false) continue;
      const fresh = this.nextLabel();
      // 字母表用尽时 `nextLabel` 给空串：宁可留一个重复标签（本来就有），也不把标签清空
      if (fresh === '') continue;
      const m = this.metaOf(id);
      m.label = fresh;
      m.flags = withFlag(m.flags, OBJ_FLAG.labelAttached, true);
    }
  }

  /** 与 `nextLabel` 同一口径的「这个字母已经被占」：只看记账的 meta，不看是否在场景里 */
  private labelTaken(label: string, except: number): boolean {
    for (const [id, m] of this.meta) if (id !== except && m.label === label) return true;
    return false;
  }

  /* ------------------------------------------------------------------ 视口 */

  /** 画布尺寸与 dpr 变了：DOM 侧唯一注入进来的两个数，其余视口字段都来自文档 */
  setViewportSize(size: ViewSize, dpr: number): void {
    const vp = this.viewport;
    if (vp.size.width === size.width && vp.size.height === size.height && vp.dpr === dpr) return;
    this.viewport = { ...vp, size, dpr };
  }

  /** 平移与缩放的结果由状态机给出（`ToolResult.viewport`）：记回页面并同步 VIEW 的持久字段 */
  setViewport(vp: Viewport): void {
    this.viewport = vp;
    this.view = viewOfViewport(vp, this.view);
  }

  get scale(): number {
    return this.viewport.scale;
  }
}

/** 画布口径的缺省：给还没有 meta 的对象（读入时被级联丢掉、或 foreign 的显示字段） */
export function defaultMeta(): ObjMeta {
  const head = defaultHead(0);
  return {
    label: head.label,
    style: defaultStyle(),
    // 可见位与 `STYLE.label_visible` 的默认值必须一致，否则「标签附着」与「对象不可见」互相矛盾
    flags: OBJ_FLAG.visible,
    unitOverride: '',
    animated: false,
    animSpeed: 0
  };
}

/** meta 是就地改的（`setVisible` 写 `flags`、`setLabel` 写 `label`），所以快照与装回都要复制一格 */
function copyMeta(m: ObjMeta): ObjMeta {
  return { ...m, style: { ...m.style, labelOffset: { ...m.style.labelOffset } } };
}

function metaFromRecord(obj: ObjectRecord): ObjMeta {
  const extras = obj.kind === 'decoded' ? obj.extras : defaultExtras();
  return {
    label: obj.label,
    style: obj.style,
    flags: withFlag(obj.flags, OBJ_FLAG.selected, false),
    unitOverride: extras.unitOverride,
    animated: extras.animated,
    animSpeed: extras.animSpeed
  };
}

function unionSorted(current: readonly number[], added: readonly number[]): number[] {
  return [...new Set([...current, ...added])].sort((a, b) => a - b);
}

function toggle(current: readonly number[], ids: readonly number[]): number[] {
  const out = [...current];
  for (const id of ids) {
    const i = out.indexOf(id);
    if (i >= 0) out.splice(i, 1);
    else out.push(id);
  }
  return out;
}
