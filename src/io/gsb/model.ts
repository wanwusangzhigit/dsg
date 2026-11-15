import { EVALUATORS, ObjType, type Params, type Vec2 } from '../../core/index';
import type { RawChunk } from './frame';

/**
 * `.gsb` 的文档模型（agents.md 8.4 各 chunk 的 payload 的 TypeScript 形状）。
 *
 * 这一层是**格式的形状**，不是内核的对象模型：`Scene` 里只有几何与依赖，
 * 而文件里每个对象还带 label / style / flags（8.4、8.5）与文档级的页面、视图、单位口径。
 * 因此模型分成两半，读一个文件时同时产出：
 *   - `params`：能进内核的定义（34 个已实现类型才有）
 *   - `label` / `style` / `flags` / `extras`：只有渲染层与动画驱动消费的显示数据
 * 两者的边界正是第 7.3 / 7.6 节那条口径——「无内核消费者的字段由序列化层原样保留」，
 * 于是打开一个含 TEXT / IMAGE / 按钮的文件不会把这些字段丢掉（M8 落地时不必改格式）。
 */

/** 8.4 DOCS：`default_unit u8` 0=cm 1=px 2=无单位 */
export const UNIT = { cm: 0, px: 1, none: 2 } as const;
/** 8.4 DOCS / 第 7.3 节：0=度 1=弧度 */
export const ANGLE_UNIT = { deg: 0, rad: 1 } as const;
/** VIEW.grid_mode 与 GRID.mode：0=无 1=方形 2=三角 3=极坐标 */
export const GRID_MODE = { none: 0, square: 1, triangular: 2, polar: 3 } as const;
/** STYLE.line_style：0=实线 1=虚线 2=点线 3=点划线 */
export const LINE_STYLE = { solid: 0, dashed: 1, dotted: 2, dashDot: 3 } as const;
/** STYLE.point_style：0=实心圆 1=空心圆 2=方块 3=叉 */
export const POINT_STYLE = { filledCircle: 0, hollowCircle: 1, square: 2, cross: 3 } as const;
/** STYLE.font_flags 位 */
export const FONT_FLAG = { bold: 1 << 0, italic: 1 << 1, underline: 1 << 2 } as const;
/** 8.5 OBJECT.flags 位 */
export const OBJ_FLAG = {
  visible: 1 << 0,
  locked: 1 << 1,
  traced: 1 << 2,
  selected: 1 << 3,
  labelAttached: 1 << 4,
  fromTool: 1 << 5
} as const;
/** 8.5 保留位（6–15）：写入必须为 0，读出非零只报告不改数据 */
export const OBJ_FLAG_RESERVED = ~0x3f & 0xffff;

/** 8.4 META */
export interface MetaRecord {
  title: string;
  author: string;
  /** Unix 毫秒；JS 侧是 number，落到文件是 i64 */
  createdAt: number;
  modifiedAt: number;
  appVersion: string;
}

/** 8.4 DOCS。`pageCount` 是 PAGE chunk 数的推导值（写入按实际数，读出不符以 chunk 为准） */
export interface DocsRecord {
  defaultUnit: number;
  angleUnit: number;
  defaultFont: string;
  defaultFontSize: number;
  snapEnabled: boolean;
  snapToGrid: boolean;
  snapToObject: boolean;
  gridSpacing: number;
  pageCount: number;
  /** 8.4 之后的尾部追加（version_minor=1）：新建度量的默认小数位，见 FORMAT.md 第 8 节 */
  defaultDecimals: number;
}

/** 8.4 VIEW */
export interface ViewRecord {
  scale: number;
  origin: Vec2;
  gridMode: number;
  /** RGBA u32 */
  bgColor: number;
}

/** 8.4 STYLE。f32 字段读回即 f32 精度，二次写出逐位一致 */
export interface StyleRecord {
  strokeColor: number;
  fillColor: number;
  lineWidth: number;
  lineStyle: number;
  pointStyle: number;
  pointSize: number;
  /** 空 = 用 DOCS.defaultFont */
  fontName: string;
  fontSize: number;
  fontFlags: number;
  labelVisible: boolean;
  labelOffset: Vec2;
  zOrder: number;
}

/**
 * payload 里那些**内核不读**的显示/动画字段（第 7.3 与 7.6 节同一条口径）：
 * 序列化层负责原样搬运，M4（渲染）与 M5（动画驱动）才是它们的消费者。
 */
export interface PayloadExtras {
  /** MEASURE_* 的 unit_override；空串 = 用 DOCS.defaultUnit */
  unitOverride: string;
  /** PARAMETER 的 animated u8 / anim_speed f64（2.15） */
  animated: boolean;
  animSpeed: number;
}

/** 8.4 OBJECT 的公共头部（type/flags/parents/label/style 之外的一切都在 payload 里） */
export interface ObjectHead {
  id: number;
  flags: number;
  parents: number[];
  label: string;
  style: StyleRecord;
}

/** 内核认识的类型：payload 已解码成 `Params`（写出时定义字段全在 `params`，缓存字段按需重算） */
export interface DecodedObject extends ObjectHead {
  readonly kind: 'decoded';
  type: ObjType;
  params: Params;
  extras: PayloadExtras;
}

/**
 * 内核装不下的对象：type 不在 3.5 的枚举里、枚举里但求值器未实现（TEXT / IMAGE / 按钮…），
 * 或 payload 损坏到解不出定义。三种情形都**逐字保留 payload**，写出时原样回盘，
 * 于是「用今天的版本另存为」不会把未来的数据洗掉；它的依赖者按铁律 2 一并丢弃。
 */
export interface ForeignObject extends ObjectHead {
  readonly kind: 'foreign';
  rawType: number;
  payload: Uint8Array;
  why: 'unknown_type' | 'not_implemented' | 'bad_payload';
}

export type ObjectRecord = DecodedObject | ForeignObject;

/** 8.4 PAGE */
export interface PageRecord {
  pageId: number;
  name: string;
  /** bit0=显示网格 bit1=显示坐标轴 bit2=锁定 */
  flags: number;
  view: ViewRecord;
  objects: ObjectRecord[];
}

/**
 * 一个 `.gsb` 的完整可读内容。`opaque` 是本实现还不解释的 chunk（IMGS / TOLS / THMB / HIST
 * 与任何未知类型），按 8.3「跳过」的字面要求它们本可以被丢掉，本项目改为**保留**：
 * 丢掉一个 chunk 与丢掉一个对象是同一性质的数据损失，而保留的代价只是几行代码。
 */
export interface GsbDocument {
  meta: MetaRecord;
  docs: DocsRecord;
  pages: PageRecord[];
  opaque: RawChunk[];
}

/** 默认样式：黑线、无填充、实心点、z=0、可见。
 *  颜色常量只出现在这里（格式层的默认值），与渲染层的调色板无关——第 12 章禁止的是把主题色写进业务逻辑。 */
export function defaultStyle(): StyleRecord {
  return {
    strokeColor: 0x000000ff,
    fillColor: 0x00000000,
    lineWidth: 1,
    lineStyle: LINE_STYLE.solid,
    pointStyle: POINT_STYLE.filledCircle,
    pointSize: 3,
    fontName: '',
    fontSize: 12,
    fontFlags: 0,
    labelVisible: true,
    labelOffset: { x: 6, y: -6 },
    zOrder: 0
  };
}

export function defaultView(): ViewRecord {
  return { scale: 1, origin: { x: 0, y: 0 }, gridMode: GRID_MODE.none, bgColor: 0xffffffff };
}

export function defaultDocs(pageCount = 1): DocsRecord {
  return {
    defaultUnit: UNIT.cm,
    angleUnit: ANGLE_UNIT.deg,
    defaultFont: 'sans-serif',
    defaultFontSize: 12,
    snapEnabled: false,
    snapToGrid: false,
    snapToObject: false,
    gridSpacing: 10,
    pageCount,
    defaultDecimals: 2
  };
}

export function defaultMeta(now = Date.now()): MetaRecord {
  return { title: '', author: '', createdAt: now, modifiedAt: now, appVersion: '0.0.1' };
}

export function defaultExtras(): PayloadExtras {
  return { unitOverride: '', animated: false, animSpeed: 0 };
}

export function defaultHead(id: number): ObjectHead {
  return { id, flags: OBJ_FLAG.visible, parents: [], label: '', style: defaultStyle() };
}

/** 3.5 枚举里的全部编号（含求值器还没实现的那些），用来区分「认识但没实现」与「根本没编过号」 */
const ENUM_VALUES: ReadonlySet<number> = new Set<number>(
  Object.values(ObjType).filter((v): v is ObjType => typeof v === 'number')
);

export type TypeClass = 'decoded' | 'not_implemented' | 'unknown_type';

/**
 * 把文件里的 u16 分成三类：已实现 → 解码；认识但没实现 → foreign；没编过号 → foreign。
 * 后两类共用 `ForeignObject`，只是 `why` 不同——字节都保留，报告里区分得开
 * （第 7.4 节登记的「未知 type 怎么办」即在此裁决：跳过该对象、丢弃其依赖者、保留字节、明确报告）。
 *
 * 「已实现」的判据直接取 `EVALUATORS` 的注册表，不在格式层另立一张名单：
 * 求值器与格式对同一个 type 编号各说一套是最难查的漂移，M8 补 TEXT/IMAGE 时这张表会自动跟上。
 */
export function classifyType(rawType: number): TypeClass {
  if ((EVALUATORS as Record<number, unknown>)[rawType] !== undefined) return 'decoded';
  return ENUM_VALUES.has(rawType) ? 'not_implemented' : 'unknown_type';
}
