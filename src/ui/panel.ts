/**
 * 面板模型（内部规范 4.5 的「右侧属性面板 + 对象列表」，4.2 的可编辑项）。
 *
 * 这一层**只产出行，不持有状态**：给它一页对象与选择集，它返回该画什么控件、
 * 控件当前值是多少、改动要发哪条 `UiAction`。状态仍归 `Page`（#75 的唯一所有者），
 * 外壳把 `Page` 投影成 `PanelInput` 再调这里。之所以不直接吃 `Page`：
 * 一import 就把 ui 层焊死在应用层上，而这一层的规则（哪种几何有哪些可编辑项）纯属显示口径，
 * 应该在 node 里逐类型测，不需要造场景、不需要装配内核。
 *
 * **可编辑项按 `Geometry.kind` 分派，不按 `ObjType` 列清单**：样式能不能改，取决于这东西
 * 画出来是点、是线、还是有填充的面——这是内核的判别式，共 12 个分支写全（`traitsOf` 是总函数，
 * 少一个分支编译不过）。若改成按 ObjType 抄表，新增一个类型就得记得改两处，而不会有人记得。
 */

import type { Geometry } from '../core/geometry/geometry';
import { ObjType } from '../core/objects/types';
import type { NumField } from '../core/objects/params';
import { ANIM_DURATION, ANIM_EASES, ANIM_LOOPS, ANIM_RATE, ANIM_RATE_PRESETS, type AnimState } from '../document/animation';
import { ANGLE_UNIT, FONT_FLAG, LINE_STYLE, POINT_STYLE, UNIT, type StyleRecord } from '../io/gsb/model';
import { DEFAULT_PALETTE } from '../render/theme';
import type { GridModeName, ObjectAction, UiAction } from './action';
import { PAGE_FLAG_NAMES, GRID_MODE_NAMES } from './action';
import { ANGLE_UNIT_LABELS, GRID_MODE_LABELS, LENGTH_UNIT_LABELS, animRateLabel, typeNameOf } from './menu';

/** 控件类型：外壳按它选 DOM 元素，值域在这里定死。`action` = 只有按钮没有值（删除这类） */
export type RowKind = 'text' | 'number' | 'bool' | 'color' | 'choice' | 'readonly' | 'action';

export interface RowOption {
  readonly value: number | string;
  readonly label: string;
}

export interface PropertyRow {
  /** 面板内稳定且唯一的键（测试与 DOM id 用它） */
  readonly key: string;
  readonly label: string;
  readonly kind: RowKind;
  readonly value: string | number | boolean;
  /** 用户改动时要派发的动作。`ids` 显式带上这一行所属的对象——行上的勾选框不跟随选择集 */
  readonly action: UiAction;
  readonly options?: readonly RowOption[];
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  /** 数字行后缀（「px」「单位」），4.4 的等宽读数由外壳负责字体 */
  readonly unit?: string;
  /** 有这一行但此刻改不了：文案说清为什么，而不是灰一个控件不解释 */
  readonly disabled?: string;
  /** 空值时框里的灰字提示（例如轨迹的区间空着 = 用宿主整条路径），不是值本身 */
  readonly placeholder?: string;
}

export interface PropertyGroup {
  readonly id: string;
  readonly title: string;
  readonly rows: readonly PropertyRow[];
}

/** 一个对象在界面上需要露出的那面。`Page` 有等价字段，外壳逐条搬过来 */
export interface PanelObject {
  readonly id: number;
  readonly type: ObjType;
  /** 对象列表与属性面板标题用的名字（自动标签或用户改名后的标签） */
  readonly name: string;
  /** 标签文字本身，`object:label` 的可编辑值 */
  readonly label: string;
  readonly style: StyleRecord;
  readonly visible: boolean;
  readonly locked: boolean;
  readonly labelVisible: boolean;
  /** null = 从未有效过（#2：没有可命中的东西，也不该出现在列表里） */
  readonly geometry: Geometry | null;
  /** 3.3 冻结中：画淡 + 列表标「已失效」 */
  readonly invalid: boolean;
  readonly parents: readonly number[];
  /** MEASURE_* 的小数位与单位后缀 */
  readonly decimals: number;
  readonly unitOverride: string;
  /** 8.4 的两个动画位（`animated` / `anim_speed`）。它们在文件里，所以面板单独读得到 */
  readonly animated: boolean;
  readonly animSpeed: number;
  /**
   * 这一格在播放器里的账（2.15）。外壳从 `Animator.stateOf` 搬来；
   * undefined / null = 这一格不能当驱动用（自由点、度量、计算…），于是动画那一组行整个不出现。
   */
  readonly anim?: AnimState | null;
  /**
   * 这一格上「可以改的数」（内核 `numFieldsOf(type)` 那几格的当前 payload 值）。
   * 空数组 / undefined = 这一型没有可改的数，于是那一组行整个不出现。
   *
   * 「值」这一格给的是 payload 里的原始数：显示时面板会换成求值后的那一个（见 `numberRows`），
   * 因为同一个数摆两份进快照就等于授权别人读错的那一份。
   */
  readonly numbers?: readonly NumCell[];
  /** 迭代表那一组行的来源（2.7）。只有 ITERATION 有；没有这一格 = 那组行整个不出现 */
  readonly iteration?: IterationInfo;
}

/** 面板上的一格数字。`value === null` = 这一格没填（只有取样区间两端给得出，含义是「用整条定义域」） */
export interface NumCell {
  readonly field: NumField;
  readonly value: number | null;
  /** 这一格此刻改不了：说清是被谁代管的（例如迭代深度由某个参数驱动），而不是灰一个框不解释 */
  readonly readonlyReason?: string;
  /** 空值的灰字提示（轨迹区间留空 = 整条路径）：说清「空」不是「没读到」 */
  readonly placeholder?: string;
}

/**
 * 迭代表里一格的构造信息（2.7）。只有 `ITERATION` 对象带这一格，其余对象 `undefined`。
 * `depthSource` 与 `initialCount` 都由外壳从内核 params 抄下来，UI 不另数一遍 parent 布局。
 */
export interface IterationInfo {
  /** 0 = 常数深度；非 0 = 那个参数对象的 id（它同时是 parents 的最后一项） */
  readonly depthSource: number;
  readonly initialCount: number;
}

/**
 * 播放器本身的状态（面板与「动画…」对话框要露的那两格）。
 * 与 `PanelObject.anim` 分开是因为它一页只有一份，而 `Animator` 的其余读数（时钟走了几秒）
 * 界面上没有消费者，露出来只会变成「面板上有一格谁都不读」。
 */
export interface AnimGlobal {
  readonly playing: boolean;
  readonly rate: number;
}

/**
 * 无选择时属性面板编辑的是页面本身（「几何画板」的文档属性对话框就是这一行为）。
 * 只有**开关与图案**这一类「一格一决定」的字段进来；需要联动的数值口径留给文档属性对话框
 * （见 `pageGroup` 末尾那条注释），面板因此不会与对话框各存一份编辑逻辑。
 */
export interface PageState {
  readonly showGrid: boolean;
  readonly showAxes: boolean;
  readonly pageLocked: boolean;
  readonly gridMode: GridModeName;
  readonly snapEnabled: boolean;
  /** 2.9 的两个吸附目标：`DOCS.snapToGrid` / `snapToObject`，一格一决定，所以它们进面板 */
  readonly snapToGrid: boolean;
  readonly snapToObject: boolean;
  readonly presentation: boolean;
  readonly objectCount: number;
}

export interface PanelInput {
  readonly objects: readonly PanelObject[];
  readonly selection: readonly number[];
  readonly page: PageState;
  /** 「文档属性…」对话框的输入。放在同一份输入里而不是另开一个入口：外壳只有一处「从文档取界面要的那本账」 */
  readonly document: DocumentState;
  /** 播放器状态（「动画…」对话框的那四个全局控制）。省略 = 没有播放器可读，对话框仍画得出默认值 */
  readonly animState?: AnimGlobal;
}

/**
 * 文档口径（#87 的那一组字段）。`angleUnit` / `defaultUnit` 用 `DOCS` 的编号而不是名字：
 * 编号才是文件与渲染层认的那个值，界面拿名字就得再维护一张双向表，而双向表总会漏一半。
 */
export interface DocumentState {
  readonly gridSpacing: number;
  readonly angleUnit: number;
  readonly defaultUnit: number;
  readonly decimals: number;
  readonly defaultFont: string;
  readonly snapEnabled: boolean;
  readonly snapToGrid: boolean;
  readonly snapToObject: boolean;
}

/** `DocsRecord` + 内存里那份默认小数位 → `DocumentState`。逐字段挑出来而不是整份摊平：面板与对话框不该看见 `pageCount` 这类与界面无关的字段 */
export function documentStateOf(docs: { readonly gridSpacing: number; readonly angleUnit: number; readonly defaultUnit: number; readonly defaultFont: string; readonly snapEnabled: boolean; readonly snapToGrid: boolean; readonly snapToObject: boolean }, decimals: number): DocumentState {
  return {
    gridSpacing: docs.gridSpacing,
    angleUnit: docs.angleUnit,
    defaultUnit: docs.defaultUnit,
    decimals,
    defaultFont: docs.defaultFont,
    snapEnabled: docs.snapEnabled,
    snapToGrid: docs.snapToGrid,
    snapToObject: docs.snapToObject
  };
}

const LENGTH_UNIT_OPTIONS: readonly RowOption[] = [
  { value: UNIT.cm, label: LENGTH_UNIT_LABELS.cm },
  { value: UNIT.px, label: LENGTH_UNIT_LABELS.px },
  { value: UNIT.none, label: LENGTH_UNIT_LABELS.none }
];

const ANGLE_UNIT_OPTIONS: readonly RowOption[] = [
  { value: ANGLE_UNIT.deg, label: ANGLE_UNIT_LABELS.deg },
  { value: ANGLE_UNIT.rad, label: ANGLE_UNIT_LABELS.rad }
];

/**
 * 「文档属性…」对话框的每一栏。做成 `PropertyRow` 而不是对话框自己写一堆 `<input>`，
 * 为的是它与属性面板共用同一个控件工厂（`shell/row_control.ts`）：
 * 一个字段一种控件、一个动作键，两处不可能说出来不同的话（#84 的同一判据）。
 */
export function documentRows(doc: DocumentState): readonly PropertyRow[] {
  return [
    row('doc:gridSpacing', '网格间距', 'number', doc.gridSpacing, { kind: 'mode', mode: 'gridSpacing', value: doc.gridSpacing }, { min: 1, max: 500, step: 1, unit: 'px' }),
    row('doc:angleUnit', '角度制', 'choice', doc.angleUnit, { kind: 'mode', mode: 'angleUnit', value: doc.angleUnit }, ANGLE_UNIT_OPTIONS),
    row('doc:defaultUnit', '长度单位', 'choice', doc.defaultUnit, { kind: 'mode', mode: 'defaultUnit', value: doc.defaultUnit }, LENGTH_UNIT_OPTIONS),
    row('doc:decimals', '默认小数位', 'number', doc.decimals, { kind: 'mode', mode: 'decimals', value: doc.decimals }, { min: 0, max: 8, step: 1 }),
    row('doc:defaultFont', '默认字体', 'text', doc.defaultFont, { kind: 'mode', mode: 'font', value: doc.defaultFont }),
    row('doc:snap', '吸附点', 'bool', doc.snapEnabled, { kind: 'mode', mode: 'snap', on: 'toggle' }),
    row('doc:snapGrid', '吸附到格点', 'bool', doc.snapToGrid, { kind: 'mode', mode: 'snapGrid', on: 'toggle' }),
    row('doc:snapObject', '吸附到对象', 'bool', doc.snapToObject, { kind: 'mode', mode: 'snapObject', on: 'toggle' })
  ];
}

/** 样式_traits_：几何判别式的总函数。少一个分支编译不过 —— 这就是它按 kind 而不是按类型清单的理由 */
interface StyleTraits {
  readonly stroke: boolean;
  readonly fill: boolean;
  readonly width: boolean;
  readonly lineStyle: boolean;
  readonly point: boolean;
  readonly text: boolean;
  readonly measure: boolean;
  /** 有位置但没有描边（按钮、图像）也要能改标签与层级 */
  readonly labelable: boolean;
}

function traitsOf(kind: Geometry['kind'] | null): StyleTraits {
  switch (kind) {
    case null:
      return { stroke: false, fill: false, width: false, lineStyle: false, point: false, text: false, measure: false, labelable: false };
    case 'point':
      return { stroke: true, fill: false, width: false, lineStyle: false, point: true, text: false, measure: false, labelable: true };
    case 'segment':
    case 'ray':
    case 'line':
    case 'vector':
      return { stroke: true, fill: false, width: true, lineStyle: true, point: false, text: false, measure: false, labelable: true };
    case 'circle':
    case 'arc':
    case 'polygon':
      // 圆/弧/多边形的「内部」是同一个几何的另一副面孔（OBJ 层是独立对象但几何仍是这三者），所以填充一并按可得处理
      return { stroke: true, fill: true, width: true, lineStyle: true, point: false, text: false, measure: false, labelable: true };
    case 'locus':
      return { stroke: true, fill: false, width: true, lineStyle: true, point: false, text: false, measure: false, labelable: false };
    case 'iteration':
      return { stroke: true, fill: false, width: true, lineStyle: true, point: false, text: false, measure: false, labelable: false };
    case 'image':
      return { stroke: false, fill: false, width: false, lineStyle: false, point: false, text: false, measure: false, labelable: true };
    case 'text':
    case 'button':
      return { stroke: true, fill: false, width: false, lineStyle: false, point: false, text: true, measure: false, labelable: true };
    case 'ink':
      // 笔迹的颜色与粗细在 payload 里（落笔时定下），面板只给颜色/线宽之外的通用操作留位置
      return { stroke: true, fill: false, width: true, lineStyle: false, point: false, text: false, measure: false, labelable: false };
    case 'measure':
      return { stroke: true, fill: false, width: false, lineStyle: false, point: false, text: true, measure: true, labelable: false };
    case 'coord':
      // 坐标系的外观由自己的轴/网格口径决定，样式面板只留标签与层级
      return { stroke: false, fill: false, width: false, lineStyle: false, point: false, text: false, measure: false, labelable: true };
  }
}

const COLOR_OPTIONS: readonly RowOption[] = DEFAULT_PALETTE.map((rgba, i) => ({ value: rgba, label: `调色板 ${i + 1}` }));

const LINE_STYLE_OPTIONS: readonly RowOption[] = [
  { value: LINE_STYLE.solid, label: '实线' },
  { value: LINE_STYLE.dashed, label: '虚线' },
  { value: LINE_STYLE.dotted, label: '点线' },
  { value: LINE_STYLE.dashDot, label: '点划线' }
];

const POINT_STYLE_OPTIONS: readonly RowOption[] = [
  { value: POINT_STYLE.filledCircle, label: '实心圆' },
  { value: POINT_STYLE.hollowCircle, label: '空心圆' },
  { value: POINT_STYLE.square, label: '方块' },
  { value: POINT_STYLE.cross, label: '叉' }
];

const GRID_MODE_OPTIONS: readonly RowOption[] = GRID_MODE_NAMES.map((mode) => ({ value: mode, label: GRID_MODE_LABELS[mode] }));

/** 一个对象的样式行。`ids` 只在这条动作里出现一次：行属于具体对象，改动不能落到「当前选择」上 */
function styleRows(o: PanelObject, traits: StyleTraits): readonly PropertyRow[] {
  const ids = [o.id];
  const patch = (style: Partial<StyleRecord>): UiAction => ({ kind: 'object', op: 'style', ids, style });
  const rows: PropertyRow[] = [];
  if (traits.stroke) rows.push(row(`stroke-${o.id}`, '描边色', 'color', o.style.strokeColor, patch({ strokeColor: o.style.strokeColor }), COLOR_OPTIONS));
  if (traits.fill) rows.push(row(`fill-${o.id}`, '填充色', 'color', o.style.fillColor, patch({ fillColor: o.style.fillColor }), COLOR_OPTIONS));
  if (traits.width) rows.push(row(`width-${o.id}`, '线宽', 'number', o.style.lineWidth, patch({ lineWidth: o.style.lineWidth }), { min: 0.5, max: 12, step: 0.5, unit: 'px' }));
  if (traits.lineStyle) rows.push(row(`lineStyle-${o.id}`, '线型', 'choice', o.style.lineStyle, patch({ lineStyle: o.style.lineStyle }), LINE_STYLE_OPTIONS));
  if (traits.point) {
    rows.push(row(`pointStyle-${o.id}`, '点样式', 'choice', o.style.pointStyle, patch({ pointStyle: o.style.pointStyle }), POINT_STYLE_OPTIONS));
    rows.push(row(`pointSize-${o.id}`, '点大小', 'number', o.style.pointSize, patch({ pointSize: o.style.pointSize }), { min: 1, max: 24, step: 1, unit: 'px' }));
  }
  if (traits.text) {
    rows.push(row(`font-${o.id}`, '字体', 'text', o.style.fontName === '' ? '（跟随文档默认）' : o.style.fontName, patch({ fontName: o.style.fontName })));
    rows.push(row(`fontSize-${o.id}`, '字号', 'number', o.style.fontSize, patch({ fontSize: o.style.fontSize }), { min: 6, max: 96, step: 1, unit: 'px' }));
    rows.push(
      row(`bold-${o.id}`, '粗体', 'bool', (o.style.fontFlags & FONT_FLAG.bold) !== 0, { kind: 'object', op: 'fontFlag', ids, bit: 'bold' }),
      row(`italic-${o.id}`, '斜体', 'bool', (o.style.fontFlags & FONT_FLAG.italic) !== 0, { kind: 'object', op: 'fontFlag', ids, bit: 'italic' })
    );
  }
  const numbers = numberRows(o);
  if (traits.measure) {
    rows.push(row(`value-${o.id}`, '当前值', 'readonly', o.geometry?.kind === 'measure' ? o.geometry.text : '—', { kind: 'object', op: 'select', ids }));
    // 参数那四格排在「当前值」之后、小数位之前：先说这个数是多少，再说它能动的那个范围，最后才是显示口径
    rows.push(...numbers);
    rows.push(row(`decimals-${o.id}`, '小数位', 'number', o.decimals, { kind: 'object', op: 'decimals', ids, value: o.decimals }, { min: 0, max: 8, step: 1 }));
    rows.push(row(`unit-${o.id}`, '单位后缀', 'text', o.unitOverride, { kind: 'object', op: 'unit', ids, value: o.unitOverride }));
  } else {
    // 轨迹与迭代不是「度量」：它们没有当前值与小数位，可那几格 payload 一样要改得动（2.7）
    rows.push(...numbers);
  }
  return rows;
}

/**
 * 可改数字格的中文名（2.5 的四格 + 2.7 的采样与深度）。撤销条目、面板行、对话框标题读的都是这一张表
 * （#84 的同一判据）。键是整个 `NumField` union：内核加了一格而这里漏了名字，编译就红，
 * 而不是面板上冒出一个 `undefined`。
 */
export const NUM_FIELD_LABELS: Record<NumField, string> = {
  value: '值',
  min: '最小值',
  max: '最大值',
  step: '步长',
  sampleCount: '采样段数',
  tMin: '取样起点',
  tMax: '取样终点',
  depth: '迭代深度'
};

/**
 * 每一栏的**输入提示**（步进、下限）。这不是校验：合法与否归内核（`sampleCount` 越界是
 * `limit_exceeded`，见 3.3 的冻结），这里只决定浏览器给什么样的加减步与占位下限。
 * `step` 的下限是 0 而不是 0.01，因为内核把 0 认成「无级」（`parameterValue`）。
 */
const NUM_FIELD_HINTS: Partial<Record<NumField, Partial<PropertyRow>>> = {
  value: { step: 0.05 },
  min: { step: 0.05 },
  max: { step: 0.05 },
  step: { min: 0, max: 1000, step: 0.05 },
  sampleCount: { min: 1, step: 1 },
  depth: { min: 1, step: 1 },
  tMin: { step: 0.05 },
  tMax: { step: 0.05 }
};

/**
 * 这一格对象上的可改数字（2.5 的四格 + 2.7 的三格与深度）。
 *
 * 有哪些格**不由这里决定**：外壳从内核的 `numFieldsOf(type)` 抄一份值下来（`PanelObject.numbers`），
 * 于是「轨迹有没有采样段数这一行」的答案在内核那张表里，面板不另数一遍类型清单。
 * 没有可改数字的对象给空数组，那一组行整个不出现。
 *
 * 写回去的都是**原始数**：面板不先夹一遍，否则画布上那个数与面板里那个数就是两套真值
 * （#29 的分工在这里的落点）。「值」那一格显示的是**求值之后**的数（`values[0]` 是真值，
 * `geometry.text` 是它的格式化形态），因为用户要核对的是画布上那一个；他打的原始数仍留在 payload 里。
 */
function numberRows(o: PanelObject): readonly PropertyRow[] {
  const cells = o.numbers;
  if (cells === null || cells === undefined || cells.length === 0) return [];
  const ids = [o.id];
  const evaluated = o.geometry !== null && o.geometry.kind === 'measure' ? o.geometry.values[0] : undefined;
  const rows: PropertyRow[] = [];
  for (const c of cells) {
    const shown = c.field === 'value' && evaluated !== undefined ? evaluated : c.value;
    const key = `param-${c.field}-${o.id}`;
    const label = NUM_FIELD_LABELS[c.field];
    if (c.readonlyReason !== undefined) {
      // 改不了但不是死框：那一格被谁代管了要说出来（与「带理由的只读行」同一条口径）
      rows.push(row(key, label, 'readonly', shown ?? '', { kind: 'object', op: 'param', ids, field: c.field }, { disabled: c.readonlyReason }));
      continue;
    }
    rows.push(
      row(
        key,
        label,
        'number',
        shown ?? '',
        { kind: 'object', op: 'param', ids, field: c.field, value: shown },
        { ...NUM_FIELD_HINTS[c.field], placeholder: c.placeholder }
      )
    );
  }
  return rows;
}

/** 倍率那一栏的正选项。名字取自 `menu.ts` 的 `animRateLabel`，与菜单子项共用一张写法 */
const ANIM_RATE_OPTIONS: readonly RowOption[] = ANIM_RATE_PRESETS.map((rate) => ({ value: rate, label: animRateLabel(rate) }));

/**
 * 一格驱动对象的动画行（2.15）。属性面板与「动画…」对话框共用这一份：
 * 同一格对象从两个入口看，看到的必须是同一个数、发的必须是同一条动作（#84 的同一句）。
 * 前两条是 8.4 里那两个位（报名与自带倍率，进文件），后面六条全是会话（不进文件，#116）。
 */
function animRows(o: PanelObject, a: AnimState): readonly PropertyRow[] {
  const ids = [o.id];
  const cfg = (op: 'from' | 'to' | 'duration' | 'loop' | 'ease', value: number | string): UiAction => ({ kind: 'anim', op, id: o.id, value });
  return [
    row(`anim-${o.id}`, '动画', 'bool', a.marked, { kind: 'object', op: 'animation', ids, on: 'toggle', value: o.animSpeed }),
    // 显示的是**当前生效的倍率**（`a.speed`），不是文件里那一个数：8.4 的 `anim_speed` 用 0 表达「没配过」，
    // 而 0 摆在一个 min 0.1 的输入框里看着就像坏了。写回去的仍是用户打的那个数（0 从此不再出现在框里）
    row(`animSpeed-${o.id}`, '动画速度', 'number', a.speed, { kind: 'object', op: 'animation', ids, on: a.marked, value: a.speed }, { min: 0.1, max: 10, step: 0.1 }),
    row(`animFrom-${o.id}`, '起点', 'number', a.from, cfg('from', a.from)),
    row(`animTo-${o.id}`, '终点', 'number', a.to, cfg('to', a.to)),
    row(`animDuration-${o.id}`, '单次时长', 'number', a.duration, cfg('duration', a.duration), { min: ANIM_DURATION.min, max: ANIM_DURATION.max, step: ANIM_DURATION.step, unit: '秒' }),
    row(`animLoop-${o.id}`, '循环模式', 'choice', a.loop, cfg('loop', a.loop), ANIM_LOOPS.map((l) => ({ value: l.value, label: l.label }))),
    row(`animEase-${o.id}`, '缓动', 'choice', a.ease, cfg('ease', a.ease), ANIM_EASES.map((e) => ({ value: e.value, label: e.label }))),
    row(`animValue-${o.id}`, '当前驱动量', 'readonly', a.value, { kind: 'object', op: 'select', ids }),
    row(`animNatural-${o.id}`, '按对象自己的区间', 'action', '', { kind: 'anim', op: 'resetRange', id: o.id })
  ];
}

/** 播放器的四条全局控制（2.15 的「全局动画播放 / 暂停 / 速度倍率」加「记录当前状态」） */
function animGlobalRows(state: AnimGlobal): readonly PropertyRow[] {
  return [
    // 开关项的按钮文字读的是当前状态：`action` 那一类控件把 `value` 当文案，所以这一行本身就说明它在放还是在停
    row('anim:play', '播放 / 暂停', 'action', state.playing ? '暂停动画' : '播放动画', { kind: 'anim', op: 'toggle' }),
    row('anim:stop', '停止', 'action', '停止并回到播放之前', { kind: 'anim', op: 'stop' }),
    row('anim:rate', '速度倍率', 'choice', state.rate, { kind: 'anim', op: 'rate', value: state.rate }, ANIM_RATE_OPTIONS),
    row('anim:record', '记录', 'action', '记录当前状态', { kind: 'anim', op: 'record' })
  ];
}

/**
 * 「动画…」对话框的组（M5-D）。一组全局控制 + 每一格可驱动的对象一组。
 *
 * 逐格配置只在这个对话框里、菜单上没有平铺项，与 #87 给「网格间距」那四栏开的口子是同一条理由：
 * 对象有几格是运行时的事，菜单平铺出去就是 N×6 项，而 4.1 的两步可达是按项数算的。
 */
export function animationGroups(input: PanelInput): readonly PropertyGroup[] {
  const state = input.animState ?? { playing: false, rate: ANIM_RATE.def };
  const groups: PropertyGroup[] = [{ id: 'anim-global', title: '播放器', rows: animGlobalRows(state) }];
  for (const o of input.objects) {
    if (o.anim === undefined || o.anim === null) continue;
    groups.push({ id: `drive-${o.id}`, title: `${o.name}（${typeNameOf(o.type)}）`, rows: animRows(o, o.anim) });
  }
  return groups;
}

/**
 * 「迭代表…」对话框的组（M5-E2，2.7）。一组一格迭代对象，行与属性面板同源：
 * 深度那一行发的仍是 `object:param` 的同一条动作，换「深度由谁控制」要动 parents，才另开 `iterationSource`。
 *
 * 两处口径都只有一份：有哪几格可改由内核 `numFieldsOf` 说（外壳投影进 `numbers`），
 * 能当深度来源的候选由本页 `PARAMETER` 对象说，这里不重抄一份类型清单。
 */
export function iterationGroups(input: PanelInput): readonly PropertyGroup[] {
  const sources: RowOption[] = [{ value: 0, label: '常数（用迭代自身的深度）' }];
  for (const o of input.objects) {
    if (o.type === ObjType.PARAMETER) sources.push({ value: o.id, label: o.name });
  }
  const groups: PropertyGroup[] = [];
  for (const o of input.objects) {
    const it = o.iteration;
    if (it === undefined) continue;
    // 深度来源指向的参数已被删掉时，下拉框里仍要有一个能表示当前值的选项，否则显示成空白像没配过
    if (it.depthSource !== 0 && !sources.some((s) => s.value === it.depthSource)) {
      sources.push({ value: it.depthSource, label: `#${it.depthSource}（本页已无此对象）` });
    }
    const depth = o.numbers?.find((c) => c.field === 'depth');
    const shown = depth?.value ?? 0;
    const ids = [o.id];
    const rows: PropertyRow[] = [];
    if (depth?.readonlyReason !== undefined) {
      rows.push(row(`iter-depth-${o.id}`, NUM_FIELD_LABELS.depth, 'readonly', shown, { kind: 'object', op: 'param', ids, field: 'depth' }, { disabled: depth.readonlyReason }));
    } else {
      rows.push(row(`iter-depth-${o.id}`, NUM_FIELD_LABELS.depth, 'number', shown, { kind: 'object', op: 'param', ids, field: 'depth', value: shown }, NUM_FIELD_HINTS.depth));
    }
    rows.push(row(`iter-source-${o.id}`, '深度来源', 'choice', it.depthSource, { kind: 'object', op: 'iterationSource', ids, value: it.depthSource }, sources));
    rows.push(row(`iter-sets-${o.id}`, '初象 / 映象', 'readonly', `${it.initialCount} → ${it.initialCount}`, { kind: 'object', op: 'select', ids }, { disabled: '映象个数由初象个数推导（8.4），改它要重建迭代' }));
    groups.push({ id: `iter-${o.id}`, title: `${o.name}（${typeNameOf(o.type)}）`, rows });
  }
  return groups;
}

function row(
  key: string,
  label: string,
  kind: RowKind,
  value: string | number | boolean,
  action: UiAction,
  extra?: Partial<PropertyRow> | readonly RowOption[]
): PropertyRow {
  const rest = Array.isArray(extra) ? { options: extra } : (extra ?? {});
  return { key, label, kind, value, action, ...rest };
}

/**
 * 属性面板的全部组。
 * 单选 → 该对象的全部可编辑项；多选 → 只留公共项（样式与可见性，标签不放进去，
 * 否则「改一个标签」会变成「把 N 个对象的标签改成同一句话」）；无选择 → 页面属性。
 */
export function propertyGroups(input: PanelInput): readonly PropertyGroup[] {
  const picked = input.objects.filter((o) => input.selection.includes(o.id));
  if (picked.length === 0) return [pageGroup(input.page)];
  if (picked.length === 1) {
    const o = picked[0]!;
    const traits = traitsOf(o.geometry?.kind ?? null);
    // 布尔行的动作一律写 `'toggle'`，不写 `on: !当前值`：后者把「这一帧读到的值」烤进了动作里，
    // 而 #93 让输入框获焦时跳过重建，于是一行可以被点第二次、第三次，每次都是同一个烤住的值 —— 「开关」变成单向按钮。
    // 交给 `applyObject` 现读现翻，值就只有一个来源（模型），DOM 是不是新的都不影响对错。
    const general: PropertyRow[] = [
      row(`name-${o.id}`, '名称', 'readonly', o.name, { kind: 'object', op: 'select', ids: [o.id] }),
      row(`type-${o.id}`, '类型', 'readonly', typeNameOf(o.type), { kind: 'object', op: 'select', ids: [o.id] }),
      row(`label-${o.id}`, '标签文字', 'text', o.label, { kind: 'object', op: 'label', ids: [o.id], text: o.label }, o.geometry === null ? { disabled: '这个对象还没有有效的几何，标签无处可显示' } : undefined),
      row(`labelVisible-${o.id}`, '显示标签', 'bool', o.labelVisible, { kind: 'object', op: 'labelVisible', ids: [o.id], on: 'toggle' }),
      row(`visible-${o.id}`, '可见', 'bool', o.visible, { kind: 'object', op: 'visible', ids: [o.id], on: 'toggle' }),
      row(`locked-${o.id}`, '锁定', 'bool', o.locked, { kind: 'object', op: 'locked', ids: [o.id], on: 'toggle' }),
      row(`z-${o.id}`, '图层次序', 'number', o.style.zOrder, { kind: 'object', op: 'style', ids: [o.id], style: { zOrder: o.style.zOrder } }, { min: 0, max: 999, step: 1 })
    ];
    if (o.invalid) {
      general.push(row(`invalid-${o.id}`, '状态', 'readonly', '已失效：拖动相关对象可恢复', { kind: 'object', op: 'select', ids: [o.id] }, { disabled: '3.3 的冻结态，此处只报告' }));
    }
    if (o.parents.length > 0) {
      general.push(row(`parents-${o.id}`, '构造于', 'readonly', o.parents.join(', '), { kind: 'object', op: 'select', ids: o.parents }));
    }
    const anim = o.anim;
    if (anim !== undefined && anim !== null) general.push(...animRows(o, anim));
    return [
      { id: 'general', title: '常规', rows: general },
      { id: 'style', title: '样式', rows: styleRows(o, traits) }
    ].filter((g) => g.rows.length > 0);
  }
  const ids = picked.map((o) => o.id);
  const shared = (style: Partial<StyleRecord>): UiAction => ({ kind: 'object', op: 'style', ids, style });
  const allVisible = picked.every((o) => o.visible);
  const allLocked = picked.every((o) => o.locked);
  return [
    {
      id: 'multi',
      title: `${ids.length} 个对象`,
      rows: [
        row('multi-count', '已选', 'readonly', `${ids.length} 项`, { kind: 'selection', op: 'none' }),
        row('multi-visible', '可见', 'bool', allVisible, { kind: 'object', op: 'visible', ids, on: 'toggle' }),
        row('multi-locked', '锁定', 'bool', allLocked, { kind: 'object', op: 'locked', ids, on: 'toggle' }),
        row('multi-stroke', '描边色', 'color', picked[0]!.style.strokeColor, shared({ strokeColor: picked[0]!.style.strokeColor }), COLOR_OPTIONS),
        row('multi-delete', '删除所选', 'action', '', { kind: 'object', op: 'delete', ids })
      ]
    }
  ];
}

/** 页面属性组：三块显示位 + 网格图案 + 吸附 + 演示模式 + 文档属性入口 */
function pageGroup(page: PageState): PropertyGroup {
  const flagRows = PAGE_FLAG_NAMES.map((flag) =>
    row(`page:${flag}`, PAGE_FLAG_LABELS[flag], 'bool', pageFlag(page, flag), { kind: 'flag', flag, on: 'toggle' })
  );
  return {
    id: 'page',
    title: '页面属性',
    rows: [
      row('page:objects', '对象', 'readonly', `共 ${page.objectCount} 个`, { kind: 'selection', op: 'all' }),
      ...flagRows,
      row('page:gridMode', '网格图案', 'choice', page.gridMode, { kind: 'view', op: 'gridMode', mode: page.gridMode }, GRID_MODE_OPTIONS),
      row('page:snap', '吸附点', 'bool', page.snapEnabled, { kind: 'mode', mode: 'snap', on: 'toggle' }),
      row('page:snapGrid', '吸附到格点', 'bool', page.snapToGrid, { kind: 'mode', mode: 'snapGrid', on: 'toggle' }),
      row('page:snapObject', '吸附到对象', 'bool', page.snapToObject, { kind: 'mode', mode: 'snapObject', on: 'toggle' }),
      row('page:presentation', '演示模式', 'bool', page.presentation, { kind: 'mode', mode: 'presentation', on: 'toggle' }),
      // 数值类口径（网格间距 / 角度制 / 默认小数位）不在面板上放输入框：它们是一组互相牵连的文档字段，
      // 面板里改一格要看另一格的联动，那是对话框的活。面板只留入口，动作仍是同一套词表。
      row('page:docs', '文档属性…', 'action', '', { kind: 'dialog', which: 'documentOptions' })
    ]
  };
}

const PAGE_FLAG_LABELS: Record<(typeof PAGE_FLAG_NAMES)[number], string> = {
  showGrid: '网格',
  showAxes: '坐标轴',
  pageLocked: '锁定整页'
};

function pageFlag(page: PageState, flag: (typeof PAGE_FLAG_NAMES)[number]): boolean {
  return flag === 'showGrid' ? page.showGrid : flag === 'showAxes' ? page.showAxes : page.pageLocked;
}

/* ---------------------------------------------------------------- 对象列表 */

export interface ObjectRow {
  readonly id: number;
  readonly name: string;
  readonly typeName: string;
  readonly visible: boolean;
  readonly locked: boolean;
  readonly selected: boolean;
  /** 3.3 冻结中 */
  readonly invalid: boolean;
  /** 描边色（行首的色块，颜色是「哪个对象」的第二信道） */
  readonly color: number;
  /** 点这一行 = 选中它（Shift 点 = 加选，由外壳按修饰键改 `mode`） */
  readonly selectAction: ObjectAction;
  readonly actions: readonly ObjectAction[];
}

/**
 * 对象列表的行，顺序 = id 升序（文档序）。
 * `hasGeometry === false` 的行**不产出**（#2：从未有效过的对象没有可展示的东西，
 * 列出来只会让人以为它画在画布上）；外壳要「显示全部（含失效）」时另开过滤。
 */
export function objectRows(input: PanelInput): readonly ObjectRow[] {
  const out: ObjectRow[] = [];
  for (const o of input.objects) {
    if (o.geometry === null) continue;
    out.push({
      id: o.id,
      name: o.name,
      typeName: typeNameOf(o.type),
      visible: o.visible,
      locked: o.locked,
      selected: input.selection.includes(o.id),
      invalid: o.invalid,
      color: o.style.strokeColor,
      selectAction: { kind: 'object', op: 'select', ids: [o.id] },
      actions: [
        { kind: 'object', op: 'visible', ids: [o.id], on: 'toggle' },
        { kind: 'object', op: 'locked', ids: [o.id], on: 'toggle' },
        { kind: 'object', op: 'delete', ids: [o.id] }
      ]
    });
  }
  return out;
}
