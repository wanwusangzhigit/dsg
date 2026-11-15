/**
 * 字节 ↔ 名字的映射（agents.md 8.4 的字段与渲染层词汇之间唯一的通道，裁决 #51 的落点）。
 *
 * 渲染层不 import 序列化层的枚举（#51），于是 `LINE_STYLE.dashed` 与 `LineStyle:'dashed'`
 * 是两个必须有人翻译的名字。翻译只允许发生在这里，理由是两侧的变更方向不同：
 * 格式加第 5 种线型不该波及 `display.ts`，`display.ts` 想改虚线图案也不该波及格式。
 *
 * **本文件不 import DOM**，与内核同一条纯度要求（3.1）：映射是纯函数，能在 node 里逐条单测。
 * 反方向（名字 → 字节）也在这一层，`Page.toRecord()` 写文件时用它，于是「读进来的数」与
 * 「写出去的数」共用一张表，不可能出现读一遍改一个样。
 *
 * 坏字节一律退到默认值而不是报错：STYLE / VIEW / DOCS 的数值字段在格式层不做越界校验（第 15 节），
 * 一个 `line_style = 200` 的文件仍然有可读的几何，为了一个显示字段废掉整页是错的 trade-off（#48 同一条口径）。
 */

import type { AngleUnit } from '../core/geometry/measure';
import type { Vec2 } from '../core/geometry/vec2';
import type { DisplayDocs, DisplayStyle, GridConfig, AxesConfig, LengthUnit, LineStyle, PointStyle } from '../render/display';
import type { SnapOptions } from '../render/snap';
import { ANGLE_UNIT, FONT_FLAG, GRID_MODE, LINE_STYLE, OBJ_FLAG, POINT_STYLE, UNIT } from '../io/gsb/model';
import type { DocsRecord, StyleRecord, ViewRecord } from '../io/gsb/model';
import { defaultDocs, defaultStyle, defaultView } from '../io/gsb/model';

/**
 * PAGE.flags（8.4：bit0=显示网格 bit1=显示坐标轴 bit2=页锁定）。
 * 真值来源裁决：`VIEW.grid_mode` 给**图案**，PAGE bit0/bit1 给**显示开关**，两者缺一不可
 * （`grid_mode=0` 时打开 bit0 也不画，bit0 关掉时 `grid_mode=1` 也不画）。
 * `GRID` / `COORD_SYSTEM` 两个对象类型（3.5 的 0x00f0 / 0x00f1）目前没有求值器，
 * 因此这条通道上不存在第三种真值；它们落地时取代的是**这一层的缺省**，不是 PAGE.flags。
 */
export const PAGE_FLAG = { showGrid: 1 << 0, showAxes: 1 << 1, pageLocked: 1 << 2 } as const;
/** 位名（`src/ui` 的菜单与面板按这个名字摆勾，不重抄一份位表） */
export type PageFlagName = keyof typeof PAGE_FLAG;

/**
 * 是不是某个 8.4 枚举的合法值（`ANGLE_UNIT` / `UNIT` 这类 `as const` 表）。
 * 对话框把 `<select>` 的 value 交回来时是字符串，调用方负责转数字；这里只挡「数字越界」，
 * 因为一个 `angle_unit = 7` 的记录写进文件就是坏字节（`FORMAT.md` 第 13 节通则 1）。
 */
export function isEnumValue(table: { readonly [name: string]: number }, value: number): boolean {
  return Object.values(table).some((v) => v === value);
}

/** 坐标系的缺省口径（2.11 的参数在格式里没有落点，见 ARCHITECTURE 第 11 节的登记）。冻结：它被每一页共用 */
export const AXES_DEFAULT_ORIGIN: Vec2 = Object.freeze({ x: 0, y: 0 });
/** 没有 `grid_spacing` 可用时的刻度间隔（世界单位） */
const FALLBACK_AXIS_UNIT = 1;

export function lineStyleOf(code: number): LineStyle {
  switch (code) {
    case LINE_STYLE.dashed:
      return 'dashed';
    case LINE_STYLE.dotted:
      return 'dotted';
    case LINE_STYLE.dashDot:
      return 'dashDot';
    case LINE_STYLE.solid:
      return 'solid';
    default:
      return 'solid';
  }
}

export function lineStyleCode(style: LineStyle): number {
  switch (style) {
    case 'dashed':
      return LINE_STYLE.dashed;
    case 'dotted':
      return LINE_STYLE.dotted;
    case 'dashDot':
      return LINE_STYLE.dashDot;
    case 'solid':
      return LINE_STYLE.solid;
  }
}

export function pointStyleOf(code: number): PointStyle {
  switch (code) {
    case POINT_STYLE.hollowCircle:
      return 'hollow';
    case POINT_STYLE.square:
      return 'square';
    case POINT_STYLE.cross:
      return 'cross';
    case POINT_STYLE.filledCircle:
      return 'filled';
    default:
      return 'filled';
  }
}

export function pointStyleCode(style: PointStyle): number {
  switch (style) {
    case 'hollow':
      return POINT_STYLE.hollowCircle;
    case 'square':
      return POINT_STYLE.square;
    case 'cross':
      return POINT_STYLE.cross;
    case 'filled':
      return POINT_STYLE.filledCircle;
  }
}

export function lengthUnitOf(code: number): LengthUnit {
  switch (code) {
    case UNIT.px:
      return 'px';
    case UNIT.none:
      return 'none';
    case UNIT.cm:
      return 'cm';
    default:
      return 'cm';
  }
}

export function lengthUnitCode(unit: LengthUnit): number {
  switch (unit) {
    case 'px':
      return UNIT.px;
    case 'none':
      return UNIT.none;
    case 'cm':
      return UNIT.cm;
  }
}

/** `DOCS.angle_unit`：越界按度处理并照常（格式层的 `docs_angle_unit_bad` 警告由读文件那侧报告） */
export function angleUnitOf(code: number): AngleUnit {
  return code === ANGLE_UNIT.rad ? 'rad' : 'deg';
}

export function angleUnitCode(unit: AngleUnit): number {
  return unit === 'rad' ? ANGLE_UNIT.rad : ANGLE_UNIT.deg;
}

/** STYLE + OBJECT.flags 的 visible 位 → 渲染层的样式。`visible` 在 flags 里而不在 STYLE 里（8.4 / 8.5） */
export function displayStyleOf(rec: StyleRecord, flags: number): DisplayStyle {
  return {
    strokeColor: rec.strokeColor,
    fillColor: rec.fillColor,
    lineWidthPx: rec.lineWidth,
    lineStyle: lineStyleOf(rec.lineStyle),
    pointStyle: pointStyleOf(rec.pointStyle),
    pointSizePx: rec.pointSize,
    // 空串原样传下去：`font_name` 空 = 用 `DOCS.default_font`，补默认值是渲染层按对象类型决定的事（#58）
    fontName: rec.fontName,
    fontSizePx: rec.fontSize,
    bold: (rec.fontFlags & FONT_FLAG.bold) !== 0,
    italic: (rec.fontFlags & FONT_FLAG.italic) !== 0,
    underline: (rec.fontFlags & FONT_FLAG.underline) !== 0,
    labelVisible: rec.labelVisible,
    labelOffsetPx: { x: rec.labelOffset.x, y: rec.labelOffset.y },
    zOrder: rec.zOrder,
    visible: (flags & OBJ_FLAG.visible) !== 0
  };
}

/** 反方向：渲染层样式 + 可见位写回 STYLE 记录（属性面板改完样式、保存时走这条） */
export function styleRecordOf(style: DisplayStyle, base: StyleRecord = defaultStyle()): StyleRecord {
  return {
    ...base,
    strokeColor: style.strokeColor,
    fillColor: style.fillColor,
    lineWidth: style.lineWidthPx,
    lineStyle: lineStyleCode(style.lineStyle),
    pointStyle: pointStyleCode(style.pointStyle),
    pointSize: style.pointSizePx,
    fontName: style.fontName,
    fontSize: style.fontSizePx,
    fontFlags: (style.bold ? FONT_FLAG.bold : 0) | (style.italic ? FONT_FLAG.italic : 0) | (style.underline ? FONT_FLAG.underline : 0),
    labelVisible: style.labelVisible,
    labelOffset: { x: style.labelOffsetPx.x, y: style.labelOffsetPx.y },
    zOrder: style.zOrder
  };
}

/** 一页的显示口径聚合：`DisplayInput` 除 items / vp / text / 选择 / 预览之外的每一格 */
export interface PageDisplayConfig {
  readonly displayDocs: DisplayDocs;
  readonly snap: SnapOptions;
  readonly grid: GridConfig | null;
  readonly axes: AxesConfig | null;
  readonly bgColor: number;
  readonly angleUnit: AngleUnit;
}

/**
 * DOCS + VIEW + PAGE.flags → 画布口径。
 *
 * **只画一遍、只吸一处**：网格的 `spacing` 与吸附的 `gridSpacing` 取的是同一个 `docs.gridSpacing`，
 * 网格原点与坐标系原点取的是同一个值，所以「吸到的格点」与「画出的格线」不可能分叉。
 * 是否*显示*网格是 PAGE bit0 的事，不改变吸附落点——关掉网格不该让同一个落点漂到别处。
 */
export function displayConfigOf(docs: DocsRecord, view: ViewRecord, pageFlags: number): PageDisplayConfig {
  // 每次给一份新对象：`GridConfig.origin` / `AxesConfig.origin` 会被面板层改写，不能共享同一个引用
  const origin: Vec2 = { x: AXES_DEFAULT_ORIGIN.x, y: AXES_DEFAULT_ORIGIN.y };
  const mode = gridModeName(view.gridMode);
  const spacing = docs.gridSpacing;
  const axes: AxesConfig | null =
    (pageFlags & PAGE_FLAG.showAxes) !== 0
      ? { origin, unit: spacing > 0 ? spacing : FALLBACK_AXIS_UNIT, tickEvery: 1, xLabel: 'x', yLabel: 'y' }
      : null;
  const grid: GridConfig | null =
    mode !== null && spacing > 0 && (pageFlags & PAGE_FLAG.showGrid) !== 0 ? { mode, spacing, origin } : null;
  return {
    displayDocs: { lengthUnit: lengthUnitOf(docs.defaultUnit), defaultFont: docs.defaultFont },
    snap: { enabled: docs.snapEnabled, toGrid: docs.snapToGrid, toObject: docs.snapToObject, gridSpacing: spacing, gridOrigin: origin },
    grid,
    axes,
    bgColor: view.bgColor,
    angleUnit: angleUnitOf(docs.angleUnit)
  };
}

function gridModeName(code: number): GridConfig['mode'] | null {
  switch (code) {
    case GRID_MODE.square:
      return 'square';
    case GRID_MODE.triangular:
      return 'triangular';
    case GRID_MODE.polar:
      return 'polar';
    default:
      return null;
  }
}

export function gridModeCodeOf(mode: GridConfig['mode']): number {
  switch (mode) {
    case 'square':
      return GRID_MODE.square;
    case 'triangular':
      return GRID_MODE.triangular;
    case 'polar':
      return GRID_MODE.polar;
  }
}

/**
 * 视口的持久字段只有 `scale` 与 `origin`（8.4 的 VIEW 共 29 字节，其余是 grid_mode 与底色）。
 * 这里的 `origin` 与 `Viewport.origin` 是**同一个定义**：画布左上角那个世界点（裁决 #76），
 * 于是读文件 → 建视口 → 求值 → 画布坐标整条链上没有第三次换算。
 */
export function viewportOriginOf(view: ViewRecord): Vec2 {
  return { x: view.origin.x, y: view.origin.y };
}

export function viewOfViewport(vp: { origin: Vec2; scale: number }, view: ViewRecord = defaultView()): ViewRecord {
  return { ...view, scale: vp.scale, origin: { x: vp.origin.x, y: vp.origin.y } };
}

/** 位操作的小工具集中在这里，避免每个调用点各写一份 `(flags & bit) !== 0` 的反向写法 */
export function withFlag(flags: number, bit: number, on: boolean): number {
  return on ? flags | bit : flags & ~bit;
}

export function hasFlag(flags: number, bit: number): boolean {
  return (flags & bit) !== 0;
}

/** 一页的默认文档口径：与格式层的默认值同一份，外壳不必自己造一套「新建文档」的常量 */
export function freshDocs(): DocsRecord {
  return defaultDocs(1);
}
