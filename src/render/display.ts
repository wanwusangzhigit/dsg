/**
 * 显示列表生成器（内部规范 7.2 / 7.3）。
 *
 * 输入是「场景状态 + 视口 + 页面配置」，输出是一串 `DrawOp`，**按 7.2 的图层序自底向上排好**。
 * 后端（M4-D 的 Canvas2D）只把这串指令翻译成 `ctx` 调用，不认识 Geometry、不认识 ObjType、
 * 不认识视口——于是所有「画成什么样」的裁决集中在本文件，可以在无浏览器环境里被单测钉死，
 * 换后端（WebGL / SVG / 位图导出）也不必重做这些判断。
 *
 * 三条贯穿全文件的口径：
 * - **坐标一律 CSS 像素，世界坐标只经 `worldToScreen` 出去一次**（7.1）。
 * - **线宽 / 点径 / 字号不随缩放变**（7.1 的线宽补偿，裁决 #48），所以显示尺寸直接取 STYLE 的像素值。
 * - **数字与颜色不硬编码**（禁止事项 4），一律来自 `theme.ts`。
 */

import type { Vec2 } from '../core/geometry/vec2';
import { add, fromAngle, len, mul, sub } from '../core/geometry/vec2';
import type {
  ArcGeom,
  CircleGeom,
  CoordGeom,
  Geometry,
  LineishGeom,
  MeasureGeom,
  MeasureRange,
  PointGeom,
  PolygonGeom
} from '../core/geometry/geometry';
import { arcSweep, pointAt } from '../core/geometry/path';
import { ObjType } from '../core/objects/types';
import type { ObjState } from '../core/objects/scene';
import {
  ARROW_HEAD_HALF_ANGLE,
  ARROW_HEAD_LEN_PX,
  AXIS_LABEL_GAP_PX,
  AXIS_LINE_PX,
  AXIS_NUMBER_MIN_STEP_PX,
  AXIS_TICK_PX,
  AXIS_UNIT_LABEL_GAP_PX,
  BOX_CROSS_DASH,
  BOX_FILL_ALPHA,
  CULL_MARGIN_PX,
  DEFAULT_PALETTE,
  FALLBACK_LINE_WIDTH_PX,
  FALLBACK_POINT_RADIUS_PX,
  GRID_LABEL_FONT_PX,
  GRID_LINE_PX,
  GRID_MAX_LINES,
  GRID_MIN_STEP_PX,
  HAIRLINE_PX,
  HIGHLIGHT_BOX_PAD_PX,
  HOVER_OUTLINE_PX,
  INTERIOR_FILL_ALPHA,
  INVALID_ALPHA,
  LINE_DASH,
  MEASURE_FONT,
  POINT_CROSS_RATIO,
  POLAR_SPOKE_COUNT,
  PREVIEW_ALPHA,
  PREVIEW_DASH,
  SELECTION_GLOW_ALPHA,
  SELECTION_GLOW_PX,
  SELECTION_HANDLE_PX,
  SLIDER_GAP_PX,
  SLIDER_HIT_PAD_PX,
  SLIDER_THUMB_PX,
  SLIDER_TICK_PX,
  SLIDER_TRACK_H_PX,
  SLIDER_TRACK_PX,
  SNAP_MARK_PX,
  UI,
  UNDERLINE_OFFSET_RATIO,
  rgbaToCss
} from './theme';
import type { TextCache, TextLayout, TextStyle } from './text';
import { underlineWidthPx } from './text';
import { renderMath } from './latex';
import type { ScreenRect } from './hit';
import type { Viewport, WorldBox } from './viewport';
import { boxContainsPoint, pxToWorld, screenToWorld, visibleWorldBox, worldLenToPx, worldToScreen } from './viewport';

/* ------------------------------------------------------------------ 词汇表 */

/** 7.2 的图层序，自底向上。数组顺序就是绘制顺序，测试直接钉它 */
export const LAYER_ORDER = [
  'background',
  'grid',
  'axes',
  'image',
  'interior',
  'locus',
  'line',
  'circleArc',
  'point',
  'label',
  'measure',
  'button',
  'selection',
  'hover',
  'preview'
] as const;

export type DrawLayer = (typeof LAYER_ORDER)[number];

export type PathSeg =
  | { readonly kind: 'move'; readonly x: number; readonly y: number }
  | { readonly kind: 'line'; readonly x: number; readonly y: number }
  | { readonly kind: 'close' }
  /**
   * 屏幕角与屏幕扫向：世界角在这里取负、扫向反过来（y 翻转的唯一后果，见 `viewport.worldToScreen`）。
   * 换算只允许发生一次，就是 `screenArc`，后端拿到的已经是画布口径。
   */
  | { readonly kind: 'arc'; readonly cx: number; readonly cy: number; readonly r: number; readonly a0: number; readonly a1: number; readonly ccw: boolean };

export interface StrokeStyle {
  readonly colorCss: string;
  readonly widthPx: number;
  readonly dash: readonly number[] | null;
  readonly alpha: number;
}

/** 排版结果在本层是不透明引用：后端按 `lines` / `lineWidths` / `ascentPx` 落字，不参与决定它们 */
export type TextLayoutRef = TextLayout;

export type TextAlign = 'left' | 'center' | 'right';

export type DrawOp =
  | { readonly op: 'fill'; readonly layer: DrawLayer; readonly path: readonly PathSeg[]; readonly colorCss: string; readonly alpha: number }
  | { readonly op: 'stroke'; readonly layer: DrawLayer; readonly path: readonly PathSeg[]; readonly style: StrokeStyle }
  /**
   * `(x, y)` 是文本框的**上边**与按 `align` 定的**左边界 / 中心 / 右边界**——
   * 与 `ctx.textBaseline='top'` + `ctx.textAlign` 一一对应，后端不需要再算偏移。
   */
  | { readonly op: 'text'; readonly layer: DrawLayer; readonly x: number; readonly y: number; readonly align: TextAlign; readonly layout: TextLayoutRef; readonly colorCss: string; readonly alpha: number }
  /** 位图/SVG 图片：`x/y/width/height` 已是 CSS 像素的轴对齐矩形，解码与缓存由 shell/images.ts 管 */
  | { readonly op: 'image'; readonly layer: DrawLayer; readonly src: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly alpha: number };

/** STYLE（8.4）在渲染侧的投影。数值字段一律 CSS 像素（裁决 #48） */
export interface DisplayStyle {
  readonly strokeColor: number;
  readonly fillColor: number;
  readonly lineWidthPx: number;
  readonly lineStyle: LineStyle;
  readonly pointStyle: PointStyle;
  readonly pointSizePx: number;
  /** 空串 = 未指定，由本层按对象类型补默认（与 8.4 的 `font_name` 同一条口径） */
  readonly fontName: string;
  readonly fontSizePx: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly labelVisible: boolean;
  /** 屏幕像素、y 向下为正（8.4 默认 (6, −6) = 右 6、上 6） */
  readonly labelOffsetPx: Vec2;
  readonly zOrder: number;
  readonly visible: boolean;
}

/**
 * 线型与点型的名字。**不 import 序列化层的 `LINE_STYLE` / `POINT_STYLE`**（裁决 #51）：
 * 字节 ↔ 名字的映射归文档层，渲染层只认名字，于是格式加第 5 种线型不会波及这里。
 */
export type LineStyle = 'solid' | 'dashed' | 'dotted' | 'dashDot';
export type PointStyle = 'filled' | 'hollow' | 'square' | 'cross';

/** 2.5 / 裁决 #13：长度与面积的单位后缀由渲染层追加，`unit_override`（8.4 MEASURE_*）优先 */
export type LengthUnit = 'cm' | 'px' | 'none';

export interface DisplayDocs {
  readonly lengthUnit: LengthUnit;
  /** `DOCS.default_font` */
  readonly defaultFont: string;
}

/** 一个待画对象：几何来自内核，样式与标签来自文档层，状态来自依赖图 */
export interface DrawItem {
  readonly id: number;
  readonly type: ObjType;
  readonly geometry: Geometry | null;
  readonly state: ObjState;
  readonly style: DisplayStyle;
  readonly label: string;
  /** 空串 = 跟随 `DOCS.lengthUnit` */
  readonly unitOverride: string;
}

export interface GridConfig {
  readonly mode: 'square' | 'triangular' | 'polar';
  /** 世界单位 */
  readonly spacing: number;
  /** 方形网格的起点 / 极坐标网格的中心，缺省为世界原点 */
  readonly origin?: Vec2;
}

/** 坐标系（2.11）。内核没有它的求值器，所以它是页面级配置而不是 DrawItem */
export interface AxesConfig {
  readonly origin: Vec2;
  /** 单位长度（世界单位） */
  readonly unit: number;
  /** 旋转角，弧度、逆时针 */
  readonly rotation?: number;
  /** 每 N 个单位一个刻度，缺省 1 */
  readonly tickEvery?: number;
  readonly xLabel?: string;
  readonly yLabel?: string;
}

export interface SelectionState {
  readonly ids: readonly number[];
  /** 选中单个自由点时不画控制方块（方块就是点本身）；选中构造对象时画端点 */
  readonly showHandles: boolean;
}

/** 工具预览（4.3「半透明虚线」）。内容由 M4-E 的工具状态机给出 */
export interface PreviewState {
  readonly items: readonly DrawItem[];
  /** 吸附指示十字的屏幕坐标；null = 当前没有吸附 */
  readonly snapMarkPx: Vec2 | null;
  /**
   * 框选的橡皮筋（屏幕像素的两个对角点，不必有序）。2.12 的「含交叉框选」要求两种框可分辨：
   * `crossing` = 从右往左拖（交叉框，碰到即选），false = 从左往右（包含框）。
   */
  readonly boxPx: BoxBand | null;
}

export interface BoxBand {
  readonly aPx: Vec2;
  readonly bPx: Vec2;
  readonly crossing: boolean;
}

export interface DisplayInput {
  readonly vp: Viewport;
  readonly items: readonly DrawItem[];
  readonly text: TextCache;
  readonly docs: DisplayDocs;
  /** `VIEW.bg_color` */
  readonly bgColor: number;
  readonly grid: GridConfig | null;
  readonly axes: AxesConfig | null;
  readonly selection: SelectionState | null;
  readonly hoverId: number | null;
  readonly preview: PreviewState | null;
}

/* ------------------------------------------------------------------ 主入口 */

interface EmitCtx {
  readonly vp: Viewport;
  readonly text: TextCache;
  readonly docs: DisplayDocs;
}

export function buildDisplayList(input: DisplayInput): DrawOp[] {
  const out = new Bucket();
  const box = visibleWorldBox(input.vp);
  const ctx: EmitCtx = { vp: input.vp, text: input.text, docs: input.docs };

  out.add({
    op: 'fill',
    layer: 'background',
    path: rectPath(0, 0, input.vp.size.width, input.vp.size.height),
    colorCss: rgbaToCss(input.bgColor),
    alpha: 1
  });

  if (input.grid !== null) emitGrid(out, input.vp, box, input.grid);
  if (input.axes !== null) emitAxes(out, ctx, box, input.axes);

  const cull = expandBox(box, pxToWorld(input.vp, CULL_MARGIN_PX));
  const visible = sortItems(input.items).filter((it) => it.style.visible && it.geometry !== null);
  for (const item of visible) {
    const geom = item.geometry as Geometry;
    // 无限延伸的坐标系轴铺满整个视口，不能按它 payload 里那组「有限模式初值」裁剪
    if (!(geom.kind === 'coord' && !geom.bounded) && !overlapsBox(geom, cull)) continue;
    emitItem(out, ctx, item);
  }

  if (input.selection !== null) {
    const chosen = new Set(input.selection.ids);
    for (const item of visible) {
      if (!chosen.has(item.id)) continue;
      emitHighlight(out, ctx, item, 'selection', UI.selection, SELECTION_GLOW_PX * 2 + lineWidthPx(item.style), input.selection.showHandles);
    }
  }
  if (input.hoverId !== null) {
    for (const item of visible) {
      if (item.id === input.hoverId) emitHighlight(out, ctx, item, 'hover', UI.hover, HOVER_OUTLINE_PX, false);
    }
  }
  if (input.preview !== null) emitPreview(out, ctx, input.preview);

  return out.flatten();
}

/** 同一帧的两次结果是否等价（7.3 的「变化检测」）：外壳据此跳过重绘 */
export function sameDisplayFrame(a: readonly DrawOp[], b: readonly DrawOp[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!sameOp(a[i]!, b[i]!)) return false;
  return true;
}

/** 按 7.2 的图层分桶收集，最后摊平——「高亮与预览永远在最上层」因此是结构保证，不是排序约定 */
class Bucket {
  private readonly map = new Map<DrawLayer, DrawOp[]>();

  add(op: DrawOp): void {
    const list = this.map.get(op.layer);
    if (list === undefined) this.map.set(op.layer, [op]);
    else list.push(op);
  }

  flatten(): DrawOp[] {
    const res: DrawOp[] = [];
    for (const layer of LAYER_ORDER) {
      const list = this.map.get(layer);
      if (list !== undefined) res.push(...list);
    }
    return res;
  }
}

/* ------------------------------------------------------------------ 对象 */

function sortItems(items: readonly DrawItem[]): DrawItem[] {
  return items.slice().sort((x, y) => x.style.zOrder - y.style.zOrder || x.id - y.id);
}

function isInterior(type: ObjType): boolean {
  return (
    type === ObjType.POLYGON_INTERIOR ||
    type === ObjType.CIRCLE_INTERIOR ||
    type === ObjType.SECTOR_INTERIOR ||
    type === ObjType.BOW_INTERIOR
  );
}

/** 这些类型的文本就是自己的几何（度量 / 文本 / 按钮），不再追加自动标签 */
function isAutoLabelable(type: ObjType): boolean {
  switch (type) {
    case ObjType.TEXT:
    case ObjType.ACTION_BUTTON:
    case ObjType.CALCULATION:
    case ObjType.PARAMETER:
    case ObjType.MEASURE_LENGTH:
    case ObjType.MEASURE_DISTANCE:
    case ObjType.MEASURE_ANGLE:
    case ObjType.MEASURE_AREA:
    case ObjType.MEASURE_PERIMETER:
    case ObjType.MEASURE_COORD:
    case ObjType.MEASURE_SLOPE:
    case ObjType.MEASURE_RATIO:
      return false;
    default:
      return true;
  }
}

function emitItem(out: Bucket, ctx: EmitCtx, item: DrawItem): void {
  const g = item.geometry as Geometry;
  if (g.kind === 'iteration') {
    // 2.7「自动分级着色」：颜色由层下标决定，内核不存颜色
    for (let lv = 0; lv < g.levels.length; lv++) {
      const style: DisplayStyle = { ...item.style, strokeColor: DEFAULT_PALETTE[lv % DEFAULT_PALETTE.length]! };
      for (const child of g.levels[lv]!) emitShape(out, ctx, item, child, style, false);
    }
    return;
  }
  for (const spec of textsOf(item, ctx, g)) pushSpec(out, ctx, spec);
  // 度量与文本只有文字、没有主体形状；其余先画形状，文字由上面那条循环补
  if (g.kind !== 'measure' && g.kind !== 'text') emitShape(out, ctx, item, g, item.style, isInterior(item.type));
  // 带区间的度量（2.5 的参数）在文字下面多一个滑块，它是这个对象的一部分，不是另一层
  if (g.kind === 'measure') emitSlider(out, ctx, item);
}

/** 无效对象画的是**冻结的上一帧几何**（3.3），所以降透明度：画对了，但那是旧结果 */
function alphaOf(item: DrawItem): number {
  return item.state === 'valid' ? 1 : INVALID_ALPHA;
}

const LINE_STYLE_INDEX: Record<LineStyle, number> = { solid: 0, dashed: 1, dotted: 2, dashDot: 3 };

function lineWidthPx(style: DisplayStyle): number {
  return safePx(style.lineWidthPx, FALLBACK_LINE_WIDTH_PX);
}

function pointRadiusPx(style: DisplayStyle): number {
  return safePx(style.pointSizePx, FALLBACK_POINT_RADIUS_PX);
}

function dashOf(style: DisplayStyle): readonly number[] | null {
  return LINE_DASH[LINE_STYLE_INDEX[style.lineStyle] ?? 0] ?? null;
}

function strokeOf(style: DisplayStyle, alpha: number): StrokeStyle {
  return { colorCss: rgbaToCss(style.strokeColor), widthPx: lineWidthPx(style), dash: dashOf(style), alpha };
}

function emitShape(out: Bucket, ctx: EmitCtx, item: DrawItem, g: Geometry, style: DisplayStyle, interior: boolean): void {
  const { vp } = ctx;
  const alpha = alphaOf(item);
  if (interior) {
    if (g.kind !== 'polygon' && g.kind !== 'circle' && g.kind !== 'arc') return;
    const fill = fillOf(style);
    // 内部对象是「填充 + 一圈边界」：只画填充的话，边界属于另一个对象，删掉边界对象后填充会孤零零地飘着
    out.add({ op: 'fill', layer: 'interior', path: interiorPath(vp, g), colorCss: fill.colorCss, alpha: fill.alpha });
    out.add({ op: 'stroke', layer: 'interior', path: outlinePath(vp, g, style), style: strokeOf(style, alpha) });
    return;
  }
  switch (g.kind) {
    case 'point': {
      emitPointGlyph(out, vp, g, style, alpha);
      return;
    }
    case 'ink': {
      if (g.points.length === 0) return;
      const widthPx = Math.max(HAIRLINE_PX, worldLenToPx(vp, g.width));
      const colorCss = rgbaToCss(g.color);
      if (g.points.length === 1) {
        const c = screenOf(vp, g.points[0]!);
        out.add({ op: 'fill', layer: 'line', path: circlePath(c, widthPx / 2), colorCss, alpha });
        return;
      }
      const path: PathSeg[] = g.points.map((p, i) => {
        const q = screenOf(vp, p);
        return i === 0 ? move(q.x, q.y) : line(q.x, q.y);
      });
      out.add({ op: 'stroke', layer: 'line', path, style: { colorCss, widthPx, dash: null, alpha } });
      return;
    }
    case 'segment':
    case 'ray':
    case 'line':
    case 'vector': {
      out.add({ op: 'stroke', layer: 'line', path: outlinePath(vp, g, style), style: strokeOf(style, alpha) });
      if (g.kind === 'vector') out.add({ op: 'fill', layer: 'line', path: arrowHeadPath(screenAngle(vp, g.a, g.b), screenOf(vp, g.b), ARROW_HEAD_LEN_PX), colorCss: rgbaToCss(style.strokeColor), alpha });
      return;
    }
    case 'polygon': {
      // 普通多边形只在用户真给了填充色时填充；「内部」类型的淡填充是另一回事（见 fillOf）
      if (g.closed && !isTransparentFill(style)) {
        const fill = fillOf(style);
        out.add({ op: 'fill', layer: 'line', path: interiorPath(vp, g), colorCss: fill.colorCss, alpha: fill.alpha });
      }
      out.add({ op: 'stroke', layer: 'line', path: outlinePath(vp, g, style), style: strokeOf(style, alpha) });
      return;
    }
    case 'circle':
    case 'arc': {
      out.add({ op: 'stroke', layer: 'circleArc', path: outlinePath(vp, g, style), style: strokeOf(style, alpha) });
      return;
    }
    case 'locus': {
      const path = outlinePath(vp, g, style);
      if (path.length > 0) out.add({ op: 'stroke', layer: 'locus', path, style: strokeOf(style, alpha) });
      return;
    }
    case 'coord': {
      emitCoord(out, ctx, g);
      return;
    }
    case 'image': {
      if (g.src === undefined) return;
      const xs = g.quad.map((p) => screenOf(ctx.vp, p).x);
      const ys = g.quad.map((p) => screenOf(ctx.vp, p).y);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      const width = Math.max(...xs) - x;
      const height = Math.max(...ys) - y;
      if (!(width > 0) || !(height > 0) || !Number.isFinite(x) || !Number.isFinite(y)) return;
      out.add({ op: 'image', layer: 'image', src: g.src, x, y, width, height, alpha });
      return;
    }
    default:
      // button 内层：ACTION_BUTTON 没有求值器，等它的来源真的落地时再加，不留空壳。
      return;
  }
}

function emitPointGlyph(out: Bucket, vp: Viewport, g: PointGeom, style: DisplayStyle, alpha: number): void {
  const c = screenOf(vp, g.p);
  const r = pointRadiusPx(style);
  if (!(r > 0)) return;
  const colorCss = rgbaToCss(style.strokeColor);
  const w = Math.max(HAIRLINE_PX, lineWidthPx(style));
  switch (style.pointStyle) {
    case 'filled':
      out.add({ op: 'fill', layer: 'point', path: circlePath(c, r), colorCss, alpha });
      return;
    case 'hollow':
      out.add({ op: 'stroke', layer: 'point', path: circlePath(c, r), style: { colorCss, widthPx: w, dash: null, alpha } });
      return;
    case 'square':
      out.add({ op: 'fill', layer: 'point', path: rectPath(c.x - r, c.y - r, 2 * r, 2 * r), colorCss, alpha });
      return;
    case 'cross': {
      const d = r * POINT_CROSS_RATIO;
      out.add({
        op: 'stroke',
        layer: 'point',
        path: [move(c.x - d, c.y - d), line(c.x + d, c.y + d), move(c.x - d, c.y + d), line(c.x + d, c.y - d)],
        style: { colorCss, widthPx: w, dash: null, alpha }
      });
      return;
    }
  }
}

/* ------------------------------------------------------------------ 文本 */

/**
 * 一条文本的完整规格。**绘制、高亮包围盒、命中框三个消费者共用这一份**：
 * 三者若各算一次内容与排版，「看得见却点不着」（或点着了却框错位置）就是必然结果，
 * 而且这类错位只在特定字号 / 特定单位后缀下出现，最难复现。
 */
interface TextSpec {
  readonly layer: DrawLayer;
  /** 文本框左上角（`align` 非 left 时 x 是参考边） */
  readonly pos: Vec2;
  readonly align: TextAlign;
  readonly style: DisplayStyle;
  readonly defaultFamily: string;
  readonly content: string;
  readonly alpha: number;
  readonly colorCss: string;
}

/**
 * 这个对象要写的文字：度量 / 文本对象写自己的内容，其余写自动标签。
 * 一个对象最多产出一条：`isAutoLabelable` 把度量与文本排除在外，它们的文字就是主体。
 */
function textsOf(item: DrawItem, ctx: EmitCtx, g: Geometry): readonly TextSpec[] {
  const colorCss = rgbaToCss(item.style.strokeColor);
  const alpha = alphaOf(item);
  if (g.kind === 'measure') {
    const content = `${g.text}${unitSuffixFor(item.type, ctx.docs, item.unitOverride)}`;
    return [{ layer: 'measure', pos: screenOf(ctx.vp, g.anchor), align: 'left', style: item.style, defaultFamily: MEASURE_FONT, content, alpha, colorCss }];
  }
  if (g.kind === 'text') {
    return [{ layer: 'label', pos: screenOf(ctx.vp, g.anchor), align: 'left', style: item.style, defaultFamily: ctx.docs.defaultFont, content: renderMath(g.text), alpha, colorCss }];
  }
  if (item.label.length === 0 || !item.style.labelVisible || !isAutoLabelable(item.type)) return [];
  const anchor = labelAnchor(ctx.vp, g);
  if (anchor === null) return [];
  return [
    {
      layer: 'label',
      pos: add(anchor, item.style.labelOffsetPx),
      align: 'left',
      style: item.style,
      defaultFamily: ctx.docs.defaultFont,
      content: item.label,
      alpha,
      colorCss
    }
  ];
}

function pushSpec(out: Bucket, ctx: EmitCtx, spec: TextSpec): void {
  pushText(out, spec.layer, ctx, spec.pos, spec.style, spec.defaultFamily, spec.content, {
    alpha: spec.alpha,
    colorCss: spec.colorCss,
    align: spec.align
  });
}

/**
 * 文本类对象与自动标签的屏幕命中框（`hit.ts` 的 `label` 档要的正是这个矩形）。
 * 外壳与测试都从这里拿，于是「可点区域」按构造就等于「已绘制区域」——
 * 排版缓存给的是同一份 layout，两处不可能算出两个宽度。
 */
export function textRectOf(item: DrawItem, vp: Viewport, text: TextCache, docs: DisplayDocs): ScreenRect | null {
  const spec = textSpecOf(item, vp, text, docs);
  if (spec === null) return null;
  const layout = text.layout(spec.content, textStyleOf(spec.style), spec.defaultFamily);
  return {
    x: lineLeft(spec.align, spec.pos.x, layout.widthPx),
    y: spec.pos.y,
    width: layout.widthPx,
    height: layout.heightPx
  };
}

/** 排版一次要用两份（文本框、滑块），所以把「取那一行的 spec」也单独出来，别让调用各写一遍 `textsOf` */
function textSpecOf(item: DrawItem, vp: Viewport, text: TextCache, docs: DisplayDocs): TextSpec | null {
  if (item.geometry === null) return null;
  return textsOf(item, { vp, text, docs }, item.geometry)[0] ?? null;
}

/* --------------------------------------------------------------- 参数滑块（2.5） */

/**
 * 参数对象在画布上的滑块 = 文本行下面的一条轨道 + 一个机头。
 *
 * 区间的真值取自**求值结果**（`MeasureGeom.range`，由 `PARAMETER` 的求值附带），而不是让渲染层
 * 再去读一遍 params：轨道端点与内核夹取值用的是同一份 min/max，两处各读一次就会分家（#30）。
 * 尺寸全是 CSS 像素、不随缩放走（`theme.SLIDER_*`），于是缩到很小也拖得住。
 * 机头停在**求值后**的值上：步长吸附与区间夹取都已经在 `values[0]` 里生效，
 * 所以画出来的那个位置就是那个数，用户拖到两步之间看到的仍是格点上的值。
 */
export interface SliderBox {
  /** 轨道：`x` 是 `min` 那一端，`x + width` 是 `max` 那一端，机头在中线上滑动 */
  readonly trackPx: ScreenRect;
  /** 机头圆心 */
  readonly thumbPx: Vec2;
}

/** 值 → 轨道上的分数。夹到 0..1：区间外的值（不可能的旧数据）画在端点上，不画到轨道外面 */
function sliderFraction(value: number, range: MeasureRange): number {
  const span = range.max - range.min;
  if (!(span > 0) || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, (value - range.min) / span));
}

/** 这个对象的滑块矩形；没有区间（一切度量与计算）就是 null。`topPx` 是文本行的下沿 */
function sliderBoxOf(g: MeasureGeom, left: number, topPx: number): SliderBox | null {
  const range = g.range;
  if (range === undefined || range === null) return null;
  const y = topPx + SLIDER_GAP_PX;
  const trackPx = { x: left, y, width: SLIDER_TRACK_PX, height: SLIDER_TRACK_H_PX };
  const t = sliderFraction(g.values[0] ?? range.min, range);
  return { trackPx, thumbPx: { x: left + t * SLIDER_TRACK_PX, y: y + SLIDER_TRACK_H_PX / 2 } };
}

/**
 * 参数滑块的屏幕矩形（渲染、命中、指针换算三处都从这里要，所以是导出的）。
 * 文本行的高度取自排版缓存，与刚画出去的那一行是同一个数。
 */
export function sliderOf(item: DrawItem, vp: Viewport, text: TextCache, docs: DisplayDocs): SliderBox | null {
  const g = item.geometry;
  if (g === null || g.kind !== 'measure') return null;
  const spec = textSpecOf(item, vp, text, docs);
  if (spec === null) return null;
  const layout = text.layout(spec.content, textStyleOf(spec.style), spec.defaultFamily);
  return sliderBoxOf(g, lineLeft(spec.align, spec.pos.x, layout.widthPx), spec.pos.y + layout.heightPx);
}

/**
 * 指针位置 → 滑块上的原始值（`machine.ts` 的拖动换算，读 `HitTarget.sliderPx` 那块轨道）。
 * 这里**只**做几何换算，不夹区间、不吸附步长：那两个是 `parameterValue` 的求值口径（#29），
 * 在这里再算一遍就是第二个真值，而面板上那一格与画布上那个数迟早会分家。
 */
export function sliderValueAt(trackPx: ScreenRect, range: MeasureRange, pxX: number): number {
  const t = trackPx.width <= 0 ? 0 : Math.min(1, Math.max(0, (pxX - trackPx.x) / trackPx.width));
  return range.min + t * (range.max - range.min);
}

/** 滑块整块的命中框：轨道向四周余出机头与指尖的余量，纵向把文本行也包进来（拖文字等于拖滑块） */
export function sliderHitRectOf(box: SliderBox, textRect: ScreenRect): ScreenRect {
  const pad = SLIDER_HIT_PAD_PX + SLIDER_THUMB_PX;
  const left = Math.min(textRect.x, box.trackPx.x - pad);
  const right = Math.max(textRect.x + textRect.width, box.trackPx.x + box.trackPx.width + pad);
  const top = Math.min(textRect.y, box.trackPx.y - pad);
  const bottom = Math.max(textRect.y + textRect.height, box.trackPx.y + box.trackPx.height + pad);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * 命中框：文本行 ∪ 滑块（没有滑块时就是文本行）。`Page.targets` 给 `hit.ts` 的 `textRectPx`
 * 读的正是这一个数，于是「点得着的区域」按构造等于「画出来的东西」——
 * 轨道画在框外、或者框比画大出一截这两类毛病都不会出现。
 */
export function hitRectOf(item: DrawItem, vp: Viewport, text: TextCache, docs: DisplayDocs): ScreenRect | null {
  const rect = textRectOf(item, vp, text, docs);
  if (rect === null) return null;
  const box = sliderOf(item, vp, text, docs);
  return box === null ? rect : sliderHitRectOf(box, rect);
}

/** 轨道 + 两端刻度 + 机头。文字已经由 `textsOf` 那条循环画过，这里只补滑块本体 */
function emitSlider(out: Bucket, ctx: EmitCtx, item: DrawItem): void {
  const box = sliderOf(item, ctx.vp, ctx.text, ctx.docs);
  if (box === null) return;
  const colorCss = rgbaToCss(item.style.strokeColor);
  const alpha = alphaOf(item);
  const { trackPx } = box;
  const midY = trackPx.y + trackPx.height / 2;
  const tick = SLIDER_TICK_PX / 2;
  out.add({
    op: 'stroke',
    layer: 'measure',
    path: [
      { kind: 'move', x: trackPx.x, y: midY },
      { kind: 'line', x: trackPx.x + trackPx.width, y: midY },
      { kind: 'move', x: trackPx.x, y: midY - tick },
      { kind: 'line', x: trackPx.x, y: midY + tick },
      { kind: 'move', x: trackPx.x + trackPx.width, y: midY - tick },
      { kind: 'line', x: trackPx.x + trackPx.width, y: midY + tick }
    ],
    style: { colorCss, widthPx: SLIDER_TRACK_H_PX, dash: null, alpha: alpha * 0.55 }
  });
  out.add({
    op: 'fill',
    layer: 'measure',
    path: circlePath(box.thumbPx, SLIDER_THUMB_PX),
    colorCss,
    alpha
  });
}

/** 标签锚点：挑一个「贴着主体」的世界点换算过来。无限线没有中点，取定义它的两点中点 */
function labelAnchor(vp: Viewport, g: Geometry): Vec2 | null {
  switch (g.kind) {
    case 'point':
      return screenOf(vp, g.p);
    case 'segment':
    case 'vector':
    case 'ray':
    case 'line':
      return screenOf(vp, { x: (g.a.x + g.b.x) / 2, y: (g.a.y + g.b.y) / 2 });
    case 'circle':
      return screenOf(vp, pointAt(g, 0.25));
    case 'arc':
      return screenOf(vp, pointAt(g, 0.5));
    case 'polygon': {
      if (g.pts.length === 0) return null;
      const sum = g.pts.reduce((acc, p) => add(acc, p), { x: 0, y: 0 });
      return screenOf(vp, { x: sum.x / g.pts.length, y: sum.y / g.pts.length });
    }
    case 'locus': {
      const first = g.curves[0];
      if (first === undefined || first.length === 0) return null;
      return screenOf(vp, first[Math.floor(first.length / 2)]!);
    }
    case 'coord':
      return screenOf(vp, g.origin);
    case 'image': {
      const cx = (g.quad[0]!.x + g.quad[1]!.x + g.quad[2]!.x + g.quad[3]!.x) / 4;
      const cy = (g.quad[0]!.y + g.quad[1]!.y + g.quad[2]!.y + g.quad[3]!.y) / 4;
      return screenOf(vp, { x: cx, y: cy });
    }
    default:
      return null;
  }
}

interface TextPush {
  readonly alpha: number;
  readonly colorCss: string;
  readonly align: TextAlign;
}

function pushText(
  out: Bucket,
  layer: DrawLayer,
  ctx: EmitCtx,
  pos: Vec2,
  style: DisplayStyle,
  defaultFamily: string,
  content: string,
  opts: TextPush
): void {
  if (content.length === 0) return;
  const layout = ctx.text.layout(content, textStyleOf(style), defaultFamily);
  out.add({ op: 'text', layer, x: pos.x, y: pos.y, align: opts.align, layout, colorCss: opts.colorCss, alpha: opts.alpha });
  if (!layout.underline) return;
  const path: PathSeg[] = [];
  for (let i = 0; i < layout.lines.length; i++) {
    const w = layout.lineWidths[i] ?? 0;
    const x0 = lineLeft(opts.align, pos.x, w);
    const y = pos.y + layout.ascentPx + i * layout.lineHeightPx + layout.sizePx * UNDERLINE_OFFSET_RATIO;
    path.push(move(x0, y), line(x0 + w, y));
  }
  out.add({
    op: 'stroke',
    layer,
    path,
    style: { colorCss: opts.colorCss, widthPx: underlineWidthPx(layout.sizePx), dash: null, alpha: opts.alpha }
  });
}

/** 一行的左边界：`align` 说的是锚点 x 落在框的哪条边上（与 `ctx.textAlign` 同口径） */
function lineLeft(align: TextAlign, x: number, lineWidth: number): number {
  if (align === 'center') return x - lineWidth / 2;
  if (align === 'right') return x - lineWidth;
  return x;
}

/**
 * 单位后缀（裁决 #13 / #27）：内核文本只有数值与 `°`，cm / px 在这里追加。
 * 坐标与斜率、比值无量纲；角度已由内核带 `°`；计算与参数的量纲内核不可知（#27）。
 * `unit_override` 是文件里的自由字符串，非空就原样用它。
 */
export function unitSuffixFor(type: ObjType, docs: DisplayDocs, override: string): string {
  const base = override.length > 0 ? override : UNIT_SYMBOL[docs.lengthUnit];
  if (base.length === 0) return '';
  switch (type) {
    case ObjType.MEASURE_LENGTH:
    case ObjType.MEASURE_DISTANCE:
    case ObjType.MEASURE_PERIMETER:
      return base;
    case ObjType.MEASURE_AREA:
      return `${base}²`;
    default:
      return '';
  }
}

const UNIT_SYMBOL: Record<LengthUnit, string> = { cm: 'cm', px: 'px', none: '' };

/* ------------------------------------------------------------------ 高亮 */

function emitHighlight(
  out: Bucket,
  ctx: EmitCtx,
  item: DrawItem,
  layer: DrawLayer,
  colorCss: string,
  widthPx: number,
  handles: boolean
): void {
  const g = item.geometry as Geometry;
  const alpha = layer === 'selection' ? SELECTION_GLOW_ALPHA : 1;
  if (g.kind === 'measure' || g.kind === 'text') {
    // 高亮框包住的就是刚画出去的那行字：内容与排版都取自 `textsOf`，不重算一遍
    const spec = textsOf(item, ctx, g)[0];
    if (spec === undefined) return;
    const layout = ctx.text.layout(spec.content, textStyleOf(spec.style), spec.defaultFamily);
    const pad = HIGHLIGHT_BOX_PAD_PX;
    const left = lineLeft(spec.align, spec.pos.x, layout.widthPx);
    const box = g.kind === 'measure' ? sliderBoxOf(g, left, spec.pos.y + layout.heightPx) : null;
    const rect =
      box === null
        ? { x: left, y: spec.pos.y, width: layout.widthPx, height: layout.heightPx }
        : sliderHitRectOf(box, { x: left, y: spec.pos.y, width: layout.widthPx, height: layout.heightPx });
    out.add({
      op: 'stroke',
      layer,
      path: rectPath(rect.x - pad, rect.y - pad, rect.width + 2 * pad, rect.height + 2 * pad),
      style: { colorCss, widthPx, dash: null, alpha }
    });
    return;
  }
  if (g.kind === 'image') {
    const xs = g.quad.map((p) => screenOf(ctx.vp, p).x);
    const ys = g.quad.map((p) => screenOf(ctx.vp, p).y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    const w = Math.max(...xs) - x;
    const h = Math.max(...ys) - y;
    out.add({ op: 'stroke', layer, path: rectPath(x, y, w, h), style: { colorCss, widthPx, dash: null, alpha } });
    if (handles) {
      for (const p of g.quad) {
        const s = screenOf(ctx.vp, p);
        const half = SELECTION_HANDLE_PX;
        const box = rectPath(s.x - half, s.y - half, 2 * half, 2 * half);
        out.add({ op: 'fill', layer, path: box, colorCss: UI.canvasBg, alpha: 1 });
        out.add({ op: 'stroke', layer, path: box, style: { colorCss, widthPx: HAIRLINE_PX, dash: null, alpha: 1 } });
      }
    }
    return;
  }
  const path = outlinePath(ctx.vp, g, item.style);
  if (path.length > 0) out.add({ op: 'stroke', layer, path, style: { colorCss, widthPx, dash: null, alpha } });
  if (!handles) return;
  for (const p of controlPoints(g)) {
    const s = screenOf(ctx.vp, p);
    const h = SELECTION_HANDLE_PX;
    const box = rectPath(s.x - h, s.y - h, 2 * h, 2 * h);
    out.add({ op: 'fill', layer, path: box, colorCss: UI.canvasBg, alpha: 1 });
    out.add({ op: 'stroke', layer, path: box, style: { colorCss, widthPx: HAIRLINE_PX, dash: null, alpha: 1 } });
  }
}

/** 高亮的控制点取自几何本身；能拖的是依赖图里的父点（`Scene.parentsOf`），那是交互层的事 */
function controlPoints(g: Geometry): readonly Vec2[] {
  switch (g.kind) {
    case 'point':
      return [g.p];
    case 'segment':
    case 'ray':
    case 'line':
    case 'vector':
      return [g.a, g.b];
    case 'circle':
      return [g.center];
    case 'arc':
      return [g.center, pointAt(g, 0), pointAt(g, 1)];
    case 'polygon':
      return g.pts;
    case 'measure':
    case 'text':
    case 'button':
      return [g.anchor];
    case 'image':
      return g.quad;
    default:
      return [];
  }
}

/* ------------------------------------------------------------------ 预览 */

function emitPreview(out: Bucket, ctx: EmitCtx, preview: PreviewState): void {
  const { vp } = ctx;
  for (const item of sortItems(preview.items)) {
    const g = item.geometry;
    if (g === null) continue;
    const colorCss = rgbaToCss(item.style.strokeColor);
    if (g.kind === 'point') {
      const c = screenOf(vp, g.p);
      const r = Math.max(HAIRLINE_PX, pointRadiusPx(item.style));
      out.add({ op: 'stroke', layer: 'preview', path: circlePath(c, r), style: { colorCss, widthPx: HOVER_OUTLINE_PX, dash: PREVIEW_DASH, alpha: PREVIEW_ALPHA } });
      continue;
    }
    const path = outlinePath(vp, g, item.style);
    if (path.length > 0) {
      out.add({ op: 'stroke', layer: 'preview', path, style: { colorCss, widthPx: lineWidthPx(item.style), dash: PREVIEW_DASH, alpha: PREVIEW_ALPHA } });
    }
    if (g.kind === 'vector') {
      out.add({ op: 'fill', layer: 'preview', path: arrowHeadPath(screenAngle(vp, g.a, g.b), screenOf(vp, g.b), ARROW_HEAD_LEN_PX), colorCss, alpha: PREVIEW_ALPHA });
    }
  }
  if (preview.snapMarkPx !== null) {
    const p = preview.snapMarkPx;
    const r = SNAP_MARK_PX;
    out.add({
      op: 'stroke',
      layer: 'preview',
      path: [move(p.x - r, p.y), line(p.x + r, p.y), move(p.x, p.y - r), line(p.x, p.y + r)],
      style: { colorCss: UI.snapMark, widthPx: HAIRLINE_PX, dash: null, alpha: 1 }
    });
  }
  const band = preview.boxPx;
  if (band !== null) {
    // 橡皮筋要用实线：虚线是「将要生成但还不存在」的语义（4.3），框选是在圈已有的东西
    const path = rectPathPx(band.aPx, band.bPx);
    const colorCss = band.crossing ? UI.boxCross : UI.boxSelect;
    out.add({ op: 'fill', layer: 'preview', path, colorCss, alpha: BOX_FILL_ALPHA });
    out.add({
      op: 'stroke',
      layer: 'preview',
      path,
      style: { colorCss, widthPx: HAIRLINE_PX, dash: band.crossing ? BOX_CROSS_DASH : null, alpha: 1 }
    });
  }
}

/** 两个对角点 → 闭合矩形（不要求 a 在左上；退化成一条线时面积为 0，填充自然看不见） */
function rectPathPx(a: Vec2, b: Vec2): PathSeg[] {
  return rectPath(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
}

/* ------------------------------------------------------------------ 网格 */

function emitGrid(out: Bucket, vp: Viewport, box: WorldBox, cfg: GridConfig): void {
  if (!Number.isFinite(cfg.spacing) || cfg.spacing <= 0) return;
  // 7.3：密到 2px 一格就不是网格而是噪点，画了看不清，还每帧多上万条线
  if (cfg.spacing * vp.scale < GRID_MIN_STEP_PX) return;
  const style: StrokeStyle = { colorCss: UI.gridLine, widthPx: GRID_LINE_PX, dash: null, alpha: 1 };
  const origin = cfg.origin ?? { x: 0, y: 0 };
  const path: PathSeg[] = [];

  if (cfg.mode === 'polar') {
    const c = screenOf(vp, origin);
    const reach = Math.max(
      Math.abs(box.minX - origin.x),
      Math.abs(box.maxX - origin.x),
      Math.abs(box.minY - origin.y),
      Math.abs(box.maxY - origin.y)
    );
    const rings = Math.min(GRID_MAX_LINES, Math.ceil(reach / cfg.spacing));
    for (let k = 1; k <= rings; k++) path.push(...circlePath(c, worldLenToPx(vp, k * cfg.spacing)));
    for (let k = 0; k < POLAR_SPOKE_COUNT; k++) {
      const clipped = clipLineToBox(origin, fromAngle((k * 2 * Math.PI) / POLAR_SPOKE_COUNT), box, 0);
      if (clipped !== null) appendSegment(path, screenOf(vp, clipped[0]), screenOf(vp, clipped[1]));
    }
    if (path.length > 0) out.add({ op: 'stroke', layer: 'grid', path, style });
    return;
  }

  // 方形两族平行线；三角格再加两族，族间距取等边三角形的高
  const gap = cfg.mode === 'square' ? cfg.spacing : (cfg.spacing * Math.sqrt(3)) / 2;
  const angles = cfg.mode === 'square' ? [0, Math.PI / 2] : [0, Math.PI / 3, (2 * Math.PI) / 3];
  const reach = Math.max(
    Math.abs(box.minX - origin.x),
    Math.abs(box.maxX - origin.x),
    Math.abs(box.minY - origin.y),
    Math.abs(box.maxY - origin.y)
  );
  const count = Math.min(GRID_MAX_LINES, Math.ceil(reach / gap) + 1);
  for (const theta of angles) {
    const dir = fromAngle(theta);
    const normal = { x: -dir.y, y: dir.x };
    for (let k = -count; k <= count; k++) {
      const clipped = clipLineToBox(add(origin, mul(normal, k * gap)), dir, box, -Infinity);
      if (clipped === null) continue;
      appendSegment(path, screenOf(vp, clipped[0]), screenOf(vp, clipped[1]));
    }
  }
  if (path.length > 0) out.add({ op: 'stroke', layer: 'grid', path, style });
}

/* ------------------------------------------------------------------ 坐标系 */

function emitAxes(out: Bucket, ctx: EmitCtx, box: WorldBox, cfg: AxesConfig): void {
  const unit = Number.isFinite(cfg.unit) && cfg.unit > 0 ? cfg.unit : 1;
  const rot = Number.isFinite(cfg.rotation ?? NaN) ? (cfg.rotation as number) : 0;
  const tickEvery = Number.isFinite(cfg.tickEvery ?? NaN) && (cfg.tickEvery as number) > 0 ? (cfg.tickEvery as number) : 1;
  const axis: StrokeStyle = { colorCss: UI.axis, widthPx: AXIS_LINE_PX, dash: null, alpha: 1 };
  const labelStyle: DisplayStyle = { ...EMPTY_STYLE, fontSizePx: GRID_LABEL_FONT_PX };
  const names = [cfg.xLabel ?? '', cfg.yLabel ?? ''];

  for (let i = 0; i < 2; i++) {
    const dir = fromAngle(rot + (i * Math.PI) / 2);
    const span = clipLineToBox(cfg.origin, dir, box, -Infinity);
    if (span === null) continue;
    const tail = screenOf(ctx.vp, span[0]);
    const tip = screenOf(ctx.vp, span[1]);
    out.add({ op: 'stroke', layer: 'axes', path: [move(tail.x, tail.y), line(tip.x, tip.y)], style: axis });
    const angle = Math.atan2(tip.y - tail.y, tip.x - tail.x);
    out.add({ op: 'fill', layer: 'axes', path: arrowHeadPath(angle, tip, ARROW_HEAD_LEN_PX), colorCss: UI.axis, alpha: 1 });
    const name = names[i]!;
    if (name.length > 0) {
      pushText(out, 'axes', ctx, offsetAlong(tip, angle, ARROW_HEAD_LEN_PX + AXIS_UNIT_LABEL_GAP_PX), labelStyle, ctx.docs.defaultFont, name, {
        alpha: 1,
        colorCss: UI.axisLabel,
        align: 'center'
      });
    }

    const step = tickEvery * unit;
    const stepPx = step * ctx.vp.scale;
    if (stepPx < GRID_MIN_STEP_PX) continue;
    const showNumbers = stepPx >= AXIS_NUMBER_MIN_STEP_PX;
    // 数字一律落在「x 轴下方、y 轴左方」那一侧（画板惯例），所以两轴取的垂向相反；
    // 屏幕角是世界角的相反数，因为 y 翻转（见 viewport.worldToScreen）
    const screenDir = fromAngle(-(rot + (i * Math.PI) / 2));
    const toNumber = i === 0 ? { x: -screenDir.y, y: screenDir.x } : { x: screenDir.y, y: -screenDir.x };
    const tickVec = { x: -dir.y, y: dir.x };
    const ticks: PathSeg[] = [];
    const reach = Math.max(
      Math.abs(box.minX - cfg.origin.x),
      Math.abs(box.maxX - cfg.origin.x),
      Math.abs(box.minY - cfg.origin.y),
      Math.abs(box.maxY - cfg.origin.y)
    );
    const n = Math.min(GRID_MAX_LINES, Math.ceil(reach / step) + 1);
    for (let k = -n; k <= n; k++) {
      if (k === 0) continue;
      const world = add(cfg.origin, mul(dir, k * step));
      // 视口外的刻度不画：reach 按两轴取的最大值给，不判一下就多出一串落在画布外的字
      if (!boxContainsPoint(box, world)) continue;
      const s = screenOf(ctx.vp, world);
      const t = screenOf(ctx.vp, add(world, mul(tickVec, pxToWorld(ctx.vp, AXIS_TICK_PX))));
      ticks.push(move(s.x, s.y), line(t.x, t.y));
      if (!showNumbers) continue;
      const anchor = add({ x: s.x, y: s.y }, mul(toNumber, AXIS_TICK_PX + AXIS_LABEL_GAP_PX));
      pushText(out, 'axes', ctx, anchor, labelStyle, ctx.docs.defaultFont, formatTick(k * tickEvery), {
        alpha: 1,
        colorCss: UI.axisLabel,
        align: 'center'
      });
    }
    if (ticks.length > 0) out.add({ op: 'stroke', layer: 'axes', path: ticks, style: axis });
  }
}

/** 刻度数字：整数不带小数点，0.1 步长不要写成 0.30000000000000004 */
export function formatTick(v: number): string {
  if (!Number.isFinite(v)) return '';
  const rounded = Math.round(v * 1e6) / 1e6;
  return String(rounded === 0 ? 0 : rounded);
}

function offsetAlong(p: Vec2, angle: number, px: number): Vec2 {
  return { x: p.x + px * Math.cos(angle), y: p.y + px * Math.sin(angle) };
}

/* -------------------------------------------------------- 坐标系对象（2.11） */

/**
 * 坐标系对象的绘制：一个可独立插入、可设范围的坐标平面。
 * 与页面级 `emitAxes` 的画法同源（同一组 `UI.axis` 与刻度常量），区别只在
 * 「原点、单位、旋转、范围」来自对象自己的 payload，且可以有多份同时存在。
 *
 * 有限范围（`bounded`）时轴与网格只画在 [xMin,xMax]×[yMin,yMax] 内，末端带箭头；
 * 无限范围时按视口反算数学区间，让轴铺满整个可见区域。
 */
function emitCoord(out: Bucket, ctx: EmitCtx, g: CoordGeom): void {
  if (!Number.isFinite(g.unit) || g.unit <= 0) return;
  const unit = g.unit;
  const cos = Math.cos(g.rotation);
  const sin = Math.sin(g.rotation);
  const dirX: Vec2 = { x: cos, y: sin };
  const dirY: Vec2 = { x: -sin, y: cos };
  const toWorld = (x: number, y: number): Vec2 => ({
    x: g.origin.x + unit * (x * dirX.x + y * dirY.x),
    y: g.origin.y + unit * (x * dirX.y + y * dirY.y)
  });
  const screen = (x: number, y: number): Vec2 => screenOf(ctx.vp, toWorld(x, y));

  const axis: StrokeStyle = { colorCss: UI.axis, widthPx: AXIS_LINE_PX, dash: null, alpha: 1 };
  const gridStyle: StrokeStyle = { colorCss: UI.gridLine, widthPx: GRID_LINE_PX, dash: null, alpha: 1 };
  const labelStyle: DisplayStyle = { ...EMPTY_STYLE, fontSizePx: GRID_LABEL_FONT_PX };

  // 视口四角反算到数学坐标：无界时用它当绘制范围，有界时直接用 payload 的矩形
  const corners = [
    screenToWorld(ctx.vp, { x: 0, y: 0 }),
    screenToWorld(ctx.vp, { x: ctx.vp.size.width, y: 0 }),
    screenToWorld(ctx.vp, { x: 0, y: ctx.vp.size.height }),
    screenToWorld(ctx.vp, { x: ctx.vp.size.width, y: ctx.vp.size.height })
  ].map((p) => {
    const vx = p.x - g.origin.x;
    const vy = p.y - g.origin.y;
    return { x: (vx * cos + vy * sin) / unit, y: (-vx * sin + vy * cos) / unit };
  });
  const viewXLo = Math.min(...corners.map((c) => c.x));
  const viewXHi = Math.max(...corners.map((c) => c.x));
  const viewYLo = Math.min(...corners.map((c) => c.y));
  const viewYHi = Math.max(...corners.map((c) => c.y));

  const xLo = g.bounded ? g.xMin : viewXLo;
  const xHi = g.bounded ? g.xMax : viewXHi;
  const yLo = g.bounded ? g.yMin : viewYLo;
  const yHi = g.bounded ? g.yMax : viewYHi;

  const step = g.gridStep;
  const stepPx = step * unit * ctx.vp.scale;
  const canGrid = g.showGrid && Number.isFinite(step) && step > 0 && stepPx >= GRID_MIN_STEP_PX;

  // 网格：先画，压在轴下面（与页面级网格同一条层次）
  if (canGrid) {
    const path: PathSeg[] = [];
    const kx0 = Math.ceil(xLo / step);
    const kx1 = Math.floor(xHi / step);
    const ky0 = Math.ceil(yLo / step);
    const ky1 = Math.floor(yHi / step);
    if (kx1 - kx0 <= GRID_MAX_LINES && ky1 - ky0 <= GRID_MAX_LINES) {
      for (let k = kx0; k <= kx1; k++) {
        if (k === 0) continue;
        appendSegment(path, screen(k * step, yLo), screen(k * step, yHi));
      }
      for (let k = ky0; k <= ky1; k++) {
        if (k === 0) continue;
        appendSegment(path, screen(xLo, k * step), screen(xHi, k * step));
      }
    }
    if (path.length > 0) out.add({ op: 'stroke', layer: 'grid', path, style: gridStyle });
  }

  const drawAxis = (from: Vec2, to: Vec2, arrowAtTo: boolean, arrowAtFrom: boolean): void => {
    out.add({ op: 'stroke', layer: 'axes', path: [move(from.x, from.y), line(to.x, to.y)], style: axis });
    if (arrowAtTo) {
      out.add({ op: 'fill', layer: 'axes', path: arrowHeadPath(Math.atan2(to.y - from.y, to.x - from.x), to, ARROW_HEAD_LEN_PX), colorCss: UI.axis, alpha: 1 });
    }
    if (arrowAtFrom) {
      out.add({ op: 'fill', layer: 'axes', path: arrowHeadPath(Math.atan2(from.y - to.y, from.x - to.x), from, ARROW_HEAD_LEN_PX), colorCss: UI.axis, alpha: 1 });
    }
  };

  // x 轴只在 y = 0 落在范围内时画；y 轴同理，避免在有限坐标系外凭空多一条轴
  const showX = yLo <= 0 && 0 <= yHi;
  const showY = xLo <= 0 && 0 <= xHi;
  if (showX) drawAxis(screen(xLo, 0), screen(xHi, 0), xHi > 0, xHi <= 0);
  if (showY) drawAxis(screen(0, yLo), screen(0, yHi), yHi > 0, yHi <= 0);

  // 刻度与数字：步长太密就不画（与页面级轴同一条显示口径）
  if (stepPx < GRID_MIN_STEP_PX) return;
  const showNumbers = stepPx >= AXIS_NUMBER_MIN_STEP_PX;
  const tickWorld = pxToWorld(ctx.vp, AXIS_TICK_PX);
  const labelWorld = pxToWorld(ctx.vp, AXIS_TICK_PX + AXIS_LABEL_GAP_PX);
  const ticks: PathSeg[] = [];
  const label = (p: Vec2, text: string): void => {
    if (!showNumbers) return;
    pushText(out, 'axes', ctx, screenOf(ctx.vp, p), labelStyle, ctx.docs.defaultFont, text, {
      alpha: 1,
      colorCss: UI.axisLabel,
      align: 'center'
    });
  };
  if (showX) {
    const k0 = Math.max(Math.ceil(xLo / step), -GRID_MAX_LINES);
    const k1 = Math.min(Math.floor(xHi / step), GRID_MAX_LINES);
    for (let k = k0; k <= k1; k++) {
      if (k === 0) continue;
      const x = k * step;
      const a = toWorld(x, 0);
      const s = screenOf(ctx.vp, a);
      const t = screenOf(ctx.vp, { x: a.x - dirY.x * tickWorld, y: a.y - dirY.y * tickWorld });
      ticks.push(move(s.x, s.y), line(t.x, t.y));
      label({ x: a.x - dirY.x * labelWorld, y: a.y - dirY.y * labelWorld }, formatTick(x));
    }
  }
  if (showY) {
    const k0 = Math.max(Math.ceil(yLo / step), -GRID_MAX_LINES);
    const k1 = Math.min(Math.floor(yHi / step), GRID_MAX_LINES);
    for (let k = k0; k <= k1; k++) {
      if (k === 0) continue;
      const y = k * step;
      const a = toWorld(0, y);
      const s = screenOf(ctx.vp, a);
      const t = screenOf(ctx.vp, { x: a.x - dirX.x * tickWorld, y: a.y - dirX.y * tickWorld });
      ticks.push(move(s.x, s.y), line(t.x, t.y));
      label({ x: a.x - dirX.x * labelWorld, y: a.y - dirX.y * labelWorld }, formatTick(y));
    }
  }
  if (ticks.length > 0) out.add({ op: 'stroke', layer: 'axes', path: ticks, style: axis });
}

/* ------------------------------------------------------------------ 路径构造 */

const move = (x: number, y: number): PathSeg => ({ kind: 'move', x, y });
const line = (x: number, y: number): PathSeg => ({ kind: 'line', x, y });

function screenOf(vp: Viewport, p: Vec2): Vec2 {
  return worldToScreen(vp, p);
}

/** 世界线段的屏幕倾角（y 已翻转，所以直接 atan2 屏幕差值） */
function screenAngle(vp: Viewport, a: Vec2, b: Vec2): number {
  const sa = screenOf(vp, a);
  const sb = screenOf(vp, b);
  return Math.atan2(sb.y - sa.y, sb.x - sa.x);
}

function appendSegment(path: PathSeg[], a: Vec2, b: Vec2): void {
  path.push(move(a.x, a.y), line(b.x, b.y));
}

function appendPolyline(path: PathSeg[], pts: readonly Vec2[], closed: boolean): void {
  if (pts.length < 2) return;
  path.push(move(pts[0]!.x, pts[0]!.y));
  for (let i = 1; i < pts.length; i++) path.push(line(pts[i]!.x, pts[i]!.y));
  if (closed) path.push({ kind: 'close' });
}

function rectPath(x: number, y: number, w: number, h: number): PathSeg[] {
  return [move(x, y), line(x + w, y), line(x + w, y + h), line(x, y + h), { kind: 'close' }];
}

/** 整圆：必须先 move 到弧的起点，否则后端会把上一子路径的终点连线过来 */
function circlePath(c: Vec2, r: number): PathSeg[] {
  return [move(c.x + r, c.y), { kind: 'arc', cx: c.x, cy: c.y, r, a0: 0, a1: 2 * Math.PI, ccw: false }];
}

function arrowHeadPath(angle: number, tip: Vec2, l: number): PathSeg[] {
  return [
    move(tip.x, tip.y),
    line(tip.x - l * Math.cos(angle - ARROW_HEAD_HALF_ANGLE), tip.y - l * Math.sin(angle - ARROW_HEAD_HALF_ANGLE)),
    line(tip.x - l * Math.cos(angle + ARROW_HEAD_HALF_ANGLE), tip.y - l * Math.sin(angle + ARROW_HEAD_HALF_ANGLE)),
    { kind: 'close' }
  ];
}

/** 世界圆弧 → 屏幕圆弧：角度取负、扫向取反，于是世界里的逆时针扫动在翻转 y 轴之后仍然是逆时针 */
function screenArc(vp: Viewport, center: Vec2, rWorld: number, a0: number, a1: number): PathSeg {
  const c = screenOf(vp, center);
  return { kind: 'arc', cx: c.x, cy: c.y, r: worldLenToPx(vp, rWorld), a0: -a0, a1: -a1, ccw: true };
}

function screenPointOnCircle(vp: Viewport, center: Vec2, rWorld: number, angle: number): Vec2 {
  const c = screenOf(vp, center);
  const r = worldLenToPx(vp, rWorld);
  return { x: c.x + r * Math.cos(-angle), y: c.y + r * Math.sin(-angle) };
}

function outlinePath(vp: Viewport, g: Geometry, style: DisplayStyle): PathSeg[] {
  switch (g.kind) {
    case 'point':
      return circlePath(screenOf(vp, g.p), Math.max(HAIRLINE_PX, pointRadiusPx(style)));
    case 'segment':
    case 'ray':
    case 'line':
    case 'vector': {
      const [a, b] = extendLineish(vp, g);
      return [move(a.x, a.y), line(b.x, b.y)];
    }
    case 'circle':
      return circlePath(screenOf(vp, g.center), worldLenToPx(vp, g.r));
    case 'arc': {
      if (arcSweep(g) >= 2 * Math.PI) return circlePath(screenOf(vp, g.center), worldLenToPx(vp, g.r));
      const start = screenPointOnCircle(vp, g.center, g.r, g.a0);
      const arc = screenArc(vp, g.center, g.r, g.a0, g.a1);
      // 弓形内部的边界是「弧 + 弦」；裸弧与扇形内部只画弧（两条半径属于别的对象的边界）
      if (g.bow === true) return [move(start.x, start.y), arc, line(start.x, start.y), { kind: 'close' }];
      return [move(start.x, start.y), arc];
    }
    case 'polygon': {
      const path: PathSeg[] = [];
      appendPolyline(path, g.pts.map((p) => screenOf(vp, p)), g.closed);
      return path;
    }
    case 'locus': {
      const path: PathSeg[] = [];
      for (const curve of g.curves) appendPolyline(path, curve.map((p) => screenOf(vp, p)), false);
      return path;
    }
    default:
      return [];
  }
}

function interiorPath(vp: Viewport, g: PolygonGeom | CircleGeom | ArcGeom): PathSeg[] {
  if (g.kind === 'polygon') {
    const path: PathSeg[] = [];
    appendPolyline(path, g.pts.map((p) => screenOf(vp, p)), true);
    return path;
  }
  const c = screenOf(vp, g.center);
  const r = worldLenToPx(vp, g.r);
  if (g.kind === 'circle' || arcSweep(g) >= 2 * Math.PI) return circlePath(c, r);
  const start = screenPointOnCircle(vp, g.center, g.r, g.a0);
  const arc = screenArc(vp, g.center, g.r, g.a0, g.a1);
  // 扇形内部 = 圆心 → 弧起点 → 弧 → 回到圆心；弓形内部 = 弧起点 → 弧 → 弦回到起点
  if (g.bow === true) return [move(start.x, start.y), arc, line(start.x, start.y), { kind: 'close' }];
  return [move(c.x, c.y), line(start.x, start.y), arc, { kind: 'close' }];
}

/**
 * 直线与射线画到视口外：世界端点只有定义它的两个点，而「无限」是几何事实（3.4）。
 * 延伸量按视口对角线给，多出去的部分由画布裁掉。端点重合时不延伸——
 * 内核此时给的是退化几何，本层没有方向可用。
 */
function extendLineish(vp: Viewport, g: LineishGeom): [Vec2, Vec2] {
  const a = screenOf(vp, g.a);
  const b = screenOf(vp, g.b);
  if (g.kind === 'segment') return [a, b];
  const d = sub(g.b, g.a);
  const dl = len(d);
  if (dl === 0) return [a, b];
  const box = visibleWorldBox(vp);
  const span = Math.hypot(box.maxX - box.minX, box.maxY - box.minY) + 1;
  const dir = { x: d.x / dl, y: d.y / dl };
  const from = g.kind === 'ray' ? g.a : sub(g.a, mul(dir, span));
  return [screenOf(vp, from), screenOf(vp, add(g.b, mul(dir, span)))];
}

/* ------------------------------------------------------------------ 裁剪与包围盒 */

/**
 * 参数直线 `p(t) = p0 + t·dir` 与轴对齐世界盒的交集（slab 法）。`tLo` 用来表达射线（`tLo = 0`）。
 * dir 分量为 0 时该轴要么整条线在带内（不约束 t）要么无解，两种都当场判掉，
 * 所以不需要「近乎平行于轴」的容差——那是第 12 章禁止的绝对容差用法。
 */
export function clipLineToBox(p0: Vec2, dir: Vec2, box: WorldBox, tLo: number): [Vec2, Vec2] | null {
  let lo = tLo;
  let hi = Infinity;
  const bounds: readonly [number, number, number, number][] = [
    [p0.x, dir.x, box.minX, box.maxX],
    [p0.y, dir.y, box.minY, box.maxY]
  ];
  for (const [o, d, min, max] of bounds) {
    if (d === 0) {
      if (o < min || o > max) return null;
      continue;
    }
    const t1 = (min - o) / d;
    const t2 = (max - o) / d;
    lo = Math.max(lo, Math.min(t1, t2));
    hi = Math.min(hi, Math.max(t1, t2));
    if (hi < lo) return null;
  }
  if (hi < lo) return null;
  return [add(p0, mul(dir, lo)), add(p0, mul(dir, hi))];
}

function expandBox(box: WorldBox, pad: number): WorldBox {
  return { minX: box.minX - pad, minY: box.minY - pad, maxX: box.maxX + pad, maxY: box.maxY + pad };
}

function overlapsBox(g: Geometry, box: WorldBox): boolean {
  const b = boundsOf(g);
  if (b === null) return true;
  return b.minX <= box.maxX && box.minX <= b.maxX && b.minY <= box.maxY && box.minY <= b.maxY;
}

/** 世界包围盒。退化的（NaN 顶点）给 null，意思是「不知道在哪，别裁」而不是「没有尺寸」 */
export function boundsOf(g: Geometry): WorldBox | null {
  let box: WorldBox | null = null;
  const grow = (p: Vec2): void => {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
    box =
      box === null
        ? { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }
        : {
            minX: Math.min(box.minX, p.x),
            minY: Math.min(box.minY, p.y),
            maxX: Math.max(box.maxX, p.x),
            maxY: Math.max(box.maxY, p.y)
          };
  };
  switch (g.kind) {
    case 'point':
      grow(g.p);
      break;
    case 'measure':
    case 'text':
    case 'button':
      grow(g.anchor);
      break;
    case 'segment':
    case 'ray':
    case 'line':
    case 'vector':
      grow(g.a);
      grow(g.b);
      break;
    case 'circle':
      grow({ x: g.center.x - g.r, y: g.center.y - g.r });
      grow({ x: g.center.x + g.r, y: g.center.y + g.r });
      break;
    case 'arc': {
      const sweep = arcSweep(g);
      grow(pointAt(g, 0));
      grow(pointAt(g, 1));
      const tau = 2 * Math.PI;
      for (let k = 0; k < 4; k++) {
        const theta = (Math.PI / 2) * k;
        let d = (theta - g.a0) % tau;
        if (d < 0) d += tau;
        if (d <= sweep) grow(pointAt(g, sweep > 0 ? d / sweep : 0));
      }
      break;
    }
    case 'polygon':
      for (const p of g.pts) grow(p);
      break;
    case 'ink':
      for (const p of g.points) grow(p);
      break;
    case 'image':
      for (const p of g.quad) grow(p);
      break;
    case 'locus':
      for (const curve of g.curves) for (const p of curve) grow(p);
      break;
    case 'coord': {
      // 有界时四角是轴与网格能到的最远处；无界时只取原点附近的特征尺度
      const cos = Math.cos(g.rotation);
      const sin = Math.sin(g.rotation);
      const at = (x: number, y: number): Vec2 => ({
        x: g.origin.x + g.unit * (x * cos - y * sin),
        y: g.origin.y + g.unit * (x * sin + y * cos)
      });
      grow(g.origin);
      grow(at(g.xMin, g.yMin));
      grow(at(g.xMax, g.yMax));
      grow(at(g.xMin, g.yMax));
      grow(at(g.xMax, g.yMin));
      break;
    }
    case 'iteration': {
      // 层里可能是任何形状，逐个取其包围盒的四角；点直接取坐标，省一次递归
      for (const level of g.levels) {
        for (const child of level) {
          if (child.kind === 'point') grow(child.p);
          else if (child.kind === 'measure' || child.kind === 'text') grow(child.anchor);
          else {
            const inner = boundsOf(child);
            if (inner !== null) {
              grow({ x: inner.minX, y: inner.minY });
              grow({ x: inner.maxX, y: inner.maxY });
            }
          }
        }
      }
      break;
    }
    default:
      return null;
  }
  return box;
}

/* ------------------------------------------------------------------ 兜底与比较 */

/** 8.4 的 f32 字段不做越界校验（第 15 节），坏值退到默认而不是让整帧消失 */
function safePx(v: number, fallback: number): number {
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

export const EMPTY_STYLE: DisplayStyle = {
  strokeColor: 0x000000ff,
  fillColor: 0x00000000,
  lineWidthPx: FALLBACK_LINE_WIDTH_PX,
  lineStyle: 'solid',
  pointStyle: 'filled',
  pointSizePx: FALLBACK_POINT_RADIUS_PX,
  fontName: '',
  fontSizePx: GRID_LABEL_FONT_PX,
  bold: false,
  italic: false,
  underline: false,
  labelVisible: false,
  labelOffsetPx: { x: 0, y: 0 },
  zOrder: 0,
  visible: true
};

/**
 * 工具预览项的构造器（4.3）。预览对象还不存在，没有样式也没有标签，
 * 但 `PreviewState.items` 的类型是 `DrawItem[]`——统一走一条出图通路比给预览单开一套词汇更便宜。
 * 半透明与虚线由 `emitPreview` 施加，所以这里给默认样式即可。
 */
export function previewItem(id: number, type: ObjType, geometry: Geometry): DrawItem {
  return { id, type, geometry, state: 'valid', style: EMPTY_STYLE, label: '', unitOverride: '' };
}

function textStyleOf(style: DisplayStyle): TextStyle {
  return { family: style.fontName, sizePx: style.fontSizePx, bold: style.bold, italic: style.italic, underline: style.underline };
}

function isTransparentFill(style: DisplayStyle): boolean {
  if (!Number.isFinite(style.fillColor)) return true;
  return (Math.trunc(style.fillColor) >>> 0 & 0xff) === 0;
}

/**
 * `fill_color` 全透明的内部对象按描边色补一层淡填充（8.4 的 `defaultStyle()` 就是全透明），
 * 否则用户选「填充内部」画出来是一片空白。
 */
function fillOf(style: DisplayStyle): { colorCss: string; alpha: number } {
  if (isTransparentFill(style)) return { colorCss: rgbaToCss(style.strokeColor), alpha: INTERIOR_FILL_ALPHA };
  return { colorCss: rgbaToCss(style.fillColor), alpha: 1 };
}

function sameStroke(a: StrokeStyle, b: StrokeStyle): boolean {
  return a.colorCss === b.colorCss && a.widthPx === b.widthPx && a.alpha === b.alpha && sameNumbers(a.dash, b.dash);
}

function sameNumbers(a: readonly number[] | null, b: readonly number[] | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function samePath(a: readonly PathSeg[], b: readonly PathSeg[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!sameSeg(a[i]!, b[i]!)) return false;
  return true;
}

function sameSeg(a: PathSeg, b: PathSeg): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'close') return true;
  if (a.kind === 'arc' && b.kind === 'arc') {
    return a.cx === b.cx && a.cy === b.cy && a.r === b.r && a.a0 === b.a0 && a.a1 === b.a1 && a.ccw === b.ccw;
  }
  if ((a.kind === 'move' || a.kind === 'line') && (b.kind === 'move' || b.kind === 'line')) return a.x === b.x && a.y === b.y;
  return false;
}

function sameLayout(a: TextLayout, b: TextLayout): boolean {
  return (
    a.content === b.content &&
    a.font === b.font &&
    a.sizePx === b.sizePx &&
    a.dpr === b.dpr &&
    a.widthPx === b.widthPx &&
    a.heightPx === b.heightPx &&
    a.lineHeightPx === b.lineHeightPx &&
    a.ascentPx === b.ascentPx &&
    a.descentPx === b.descentPx &&
    a.underline === b.underline &&
    a.lines.length === b.lines.length &&
    a.lines.every((l, i) => l === b.lines[i] && a.lineWidths[i] === b.lineWidths[i])
  );
}

function sameOp(a: DrawOp, b: DrawOp): boolean {
  if (a.op !== b.op || a.layer !== b.layer) return false;
  if (a.op === 'fill' && b.op === 'fill') return a.colorCss === b.colorCss && a.alpha === b.alpha && samePath(a.path, b.path);
  if (a.op === 'stroke' && b.op === 'stroke') return sameStroke(a.style, b.style) && samePath(a.path, b.path);
  if (a.op === 'text' && b.op === 'text') {
    return a.x === b.x && a.y === b.y && a.align === b.align && a.colorCss === b.colorCss && a.alpha === b.alpha && sameLayout(a.layout, b.layout);
  }
  return false;
}
