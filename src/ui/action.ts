/**
 * 界面动作的**唯一词表**（内部规范 4.1 / 4.2 / 4.6）。
 *
 * 菜单项、工具栏、面板控件、右键菜单、快捷键——它们全都要落到同一个 `UiAction` 上。
 * 这条约束的用处不是整齐：外壳若各自发明「隐藏」「关网格」这类私有事件，
 * 4.1 的「两步可达」就只能对着一堆互不相干的入口逐个肉眼核对，而 4.6 的快捷键表
 * 更没有可枚举的键空间。有了这一层，可达性是「在词表上搜路径」的一道纯函数题（`menu.ts`）。
 *
 * **这里是数据**：没有 DOM、没有 `Page`、没有事件监听。动作只描述意图，
 * 由 `src/shell` 把它交给 `Page` / `ToolMachine` 的公开入口执行（#75 的唯一状态所有者）。
 * `ids` 省略 = 作用于当前选择集，派发时由外壳补全；这样「隐藏」这条菜单项
 * 不需要知道现在选了几几个对象，而面板行会显式带上自己的 id（行上的勾选框不能跟着选择集跑）。
 */

import { GRID_MODE, type StyleRecord } from '../io/gsb/model';
import type { NumField } from '../core/objects/params';
import type { Vec2 } from '../core/geometry/vec2';
import { PAGE_FLAG } from '../document/map';

/** 三块可停靠区域（4.5 参考布局的「左侧工具条 + 右侧双面板」） */
export const PANEL_IDS = ['tools', 'properties', 'objects'] as const;
export type PanelId = (typeof PANEL_IDS)[number];

/** PAGE.flags 的位名——直接从 `document/map` 的表取，不在此处重抄一遍（免得两处枚举各自长大） */
export type PageFlagName = keyof typeof PAGE_FLAG;
export const PAGE_FLAG_NAMES = Object.keys(PAGE_FLAG) as readonly PageFlagName[];

/** 网格图案名（8.4 的 `VIEW.grid_mode`）；同样从 `document/map` 的表反推，数值只有序列化层该见 */
export type GridModeName = keyof typeof GRID_MODE;
export const GRID_MODE_NAMES = Object.keys(GRID_MODE) as readonly GridModeName[];

/**
 * 编号 → 图案名（`GRID_MODE` 的反查）。读文件与写文件都只用编号，界面层拿到的是编号，
 * 而面板的正选项要的是名字——反查这一步必须有唯一一处，否则「`grid_mode: 2`」在两个界面里
 * 翻译成不同的图案就是最难查的那种漂移。认不出的编号返回 null，由调用方决定退到哪里。
 */
export function gridModeNameOf(code: number): GridModeName | null {
  return GRID_MODE_NAMES.find((name) => GRID_MODE[name] === code) ?? null;
}

/**
 * `collapse` / `expand` 指定方向（快捷键与脚本用得上），`toggleCollapse` 只负责「翻一下」。
 * 复选框这类开关只能走后者：把「当前值的反面」烤进动作，一旦那一行 DOM 因 #93 跳过重建就会点第二次不动。
 */
export type PanelOp = 'show' | 'hide' | 'toggle' | 'collapse' | 'expand' | 'toggleCollapse';
export type ViewOp = 'zoomIn' | 'zoomOut' | 'zoomReset' | 'zoomFit' | 'gridMode' | 'bgColor';
export type SelectionOp = 'all' | 'none' | 'reverse' | 'copy' | 'cut' | 'paste' | 'duplicate';
export type ObjectOp =
  | 'select'
  | 'delete'
  | 'visible'
  | 'locked'
  | 'label'
  | 'labelVisible'
  | 'style'
  | 'fontFlag'
  | 'decimals'
  | 'unit'
  | 'animation'
  /** 参数对象自己的四格（2.5）。带 `field` 说要改哪一格 */
  | 'param'
  /** 迭代表改「深度由哪个参数控制」（2.7）。`value` = 参数对象 id 或 0（常数深度） */
  | 'iterationSource';
/** 字形里那两个「勾一下」的位。`style` 收的是具体值，翻转必须现读当前的 `fontFlags`，故单开一个 op（#94） */
export type FontBit = 'bold' | 'italic';
/**
 * `snap` 是 2.9 的总开关，`snapGrid` / `snapObject` 是它下面两个「吸到什么」的位（DOCS 的三个 bool）。
 * 分成三条而不是合成一条：`DOCS.snapToGrid` 与 `snapToObject` 在文件里就是各自独立的字段，
 * 合并表达会让「只吸格点」这种组合无法落到一个动作上（而 内部规范 2.9 要的正是这两种目标都能选）。
 * `angleUnit` / `gridSpacing` / `decimals` / `defaultUnit` / `font` 是文档口径（#87）：
 * 它们只有「带一个值」这一种用法，落点在「文档属性…」对话框，菜单上没有它们的平铺项。
 */
export type ModeName =
  | 'presentation'
  /** 白板工具（编辑与演示共用）：画笔 / 橡皮 / 文字 */
  | 'pen'
  | 'eraser'
  | 'text'
  /** 回到白板的「选择」：演示里只拖点，编辑里退出画笔 */
  | 'select'
  | 'snap'
  | 'snapGrid'
  | 'snapObject'
  | 'angleUnit'
  | 'decimals'
  | 'gridSpacing'
  | 'defaultUnit'
  | 'font';
/**
 * 页面操作分两族，判据是「改不改文档」：
 * - `new` / `duplicate` / `delete` / `rename` / `moveLeft` / `moveRight` 改清单或页的属性，**进撤销栈**（第 207 行）；
 * - `prev` / `next` / `goto` 只改「看着哪一页」，与缩放同类，**不进栈**（#98 的那条界线）。
 * 两族共用一个 `op` 词表是可以的，但它们落进不同的登记函数（`actions.ts` 的 `applyPage`）。
 */
export type PageOp =
  | 'new'
  | 'duplicate'
  | 'delete'
  | 'rename'
  | 'prev'
  | 'next'
  | 'goto'
  | 'moveLeft'
  | 'moveRight';
/** 新手教学只有开与关两种意图：分步的「下一步」由教学卡片自己管，不需要经过菜单 */
export type TutorialOp = 'start' | 'stop';
export type DialogName =
  | 'new'
  | 'open'
  | 'save'
  | 'saveAs'
  | 'exportPng'
  /** 2.12 的「复制为图片」：要的是 PNG 字节，编码器与「导出图片…」同一条路（M6） */
  | 'copyImage'
  | 'shortcuts'
  | 'preferences'
  | 'documentOptions'
  | 'objectProperties'
  | 'about'
  | 'iterTable'
  /** 2.15 的动画配置台：逐格的区间 / 时长 / 循环 / 缓动，加上全局那三个控制（M5-D） */
  | 'animate'
  | 'renamePage'
  /** 坐标系对象（多个坐标系）的插入与范围编辑 */
  | 'coordinateSystem'
  /** 函数图像 y=f(x) 的插入与编辑 */
  | 'functionGraph';

/**
 * 动画播放器（2.15，M5-D）。分两族：
 * - 全局五个不带 `id`：`play` / `pause` / `toggle` / `stop` / `record`，外加带值的 `rate`（倍率）；
 * - 逐格六个带 `id`：`from` / `to` / `duration` / `loop` / `ease` / `resetRange`。
 *
 * 逐格配置为什么不并进 `{kind:'object', op:'animation'}`：那一条管的是「报不报名」（`meta.animated`，
 * 进文件），这一条管的是「怎么动」（会话，不进文件，见 `src/document/animation.ts` 本文件头第 3 条）。
 * 两者写在同一个 op 上，就会有人以为勾掉「动画」也清掉了时长。
 *
 * `play` / `pause` 与 `toggle` 三条并存，与 `PanelOp` 那三个方向是同一个理由：菜单与快捷键上摆的是
 * 「播放 / 暂停」那一个开关（2.15 的原话也是一个），而脚本与以后的按键要能各自绑一条确定的方向。
 */
export type AnimOp =
  | 'play'
  | 'pause'
  | 'toggle'
  | 'stop'
  | 'record'
  | 'rate'
  | 'from'
  | 'to'
  | 'duration'
  | 'loop'
  | 'ease'
  | 'resetRange';

/** 对象级动作（面板、对象列表与右键菜单共用的那一类） */
export interface ObjectAction {
  readonly kind: 'object';
  readonly op: ObjectOp;
  /** 省略 = 当前选择集 */
  readonly ids?: readonly number[];
  /** 勾选框类操作的目标态；`'toggle'` = 翻转（快捷键只能表达翻转，表达不了「一律设为显示」） */
  readonly on?: boolean | 'toggle';
  /** 仅 `op: 'fontFlag'`：翻哪一个位 */
  readonly bit?: FontBit;
  /** 仅 `op: 'param'`：改哪一格数字（2.5 的参数四格 + 2.7 的采样 / 区间 / 深度）。面板各行各写自己那一格，不靠顺序猜 */
  readonly field?: NumField;
  readonly text?: string;
  /**
   * 控件里那一个值。`null` 只由「取样起点 / 终点」那两栏的空输入给出，意思是「这一格没填」
   * （于是取宿主的整个定义域）——它不是一个数字，也就不许被读成 0。
   */
  readonly value?: number | string | null;
  readonly style?: Partial<StyleRecord>;
}

/** 坐标系的用户可编辑字段（插入与更新共用；`origin` 只在插入时用） */
export interface CoordFields {
  readonly unit: number;
  readonly rotation: number;
  readonly bounded: boolean;
  readonly xMin: number;
  readonly xMax: number;
  readonly yMin: number;
  readonly yMax: number;
  readonly showGrid: boolean;
  readonly gridStep: number;
}

export type UiAction =
  /** 切换当前工具（`toolId` 是 `ALL_TOOLS` 的 `id`，外壳查表，不在这里重述签名） */
  | { readonly kind: 'tool'; readonly toolId: string }
  /** 坐标系与函数图像（2.11）：插入 / 更新。两者都是普通文档对象，走撤销栈 */
  | { readonly kind: 'graph'; readonly op: 'addCoord'; readonly origin?: Vec2; readonly coord: CoordFields }
  | { readonly kind: 'graph'; readonly op: 'updateCoord'; readonly id: number; readonly coord: CoordFields }
  | { readonly kind: 'graph'; readonly op: 'addFunction'; readonly coordId?: number; readonly source: string; readonly xMin: number; readonly xMax: number }
  | { readonly kind: 'graph'; readonly op: 'updateFunction'; readonly id: number; readonly source: string; readonly xMin: number; readonly xMax: number }
  /** PAGE.flags 的三个显示位（网格、坐标轴、整页锁定） */
  | { readonly kind: 'flag'; readonly flag: PageFlagName; readonly on: boolean | 'toggle' }
  /** 面板显隐 / 折叠；`panel: 'all'` + `op: 'resetLayout'` 见 `prefs.ts` 的 `LAYOUT_RESET` */
  | { readonly kind: 'panel'; readonly panel: PanelId | 'all'; readonly op: PanelOp | 'resetLayout' }
  | { readonly kind: 'view'; readonly op: ViewOp; readonly mode?: GridModeName; readonly color?: number }
  | { readonly kind: 'selection'; readonly op: SelectionOp }
  | ObjectAction
  /** 页面级口径与运行模式（4.1 的演示模式、2.4 的吸附、2.5 的角度制…） */
  | { readonly kind: 'mode'; readonly mode: ModeName; readonly on?: boolean | 'toggle'; readonly value?: string | number }
  /** 动画播放器（2.15）。`id` 省略 = 全局控制；带 `id` 的那些只作用于一格 */
  | { readonly kind: 'anim'; readonly op: AnimOp; readonly id?: number; readonly value?: number | string }
  /** 多页（2.11）：`index` 给 `goto`（第几格），`name` 给 `rename`（不带名字时是「想改名」这个意图，落点是对话框） */
  | { readonly kind: 'page'; readonly op: PageOp; readonly index?: number; readonly name?: string }
  | { readonly kind: 'history'; readonly op: 'undo' | 'redo' }
  /** n 等分工具的份数（会话设置，默认 3）；只影响下一次等分构造 */
  | { readonly kind: 'divisions'; readonly n: number }
  /** 新手教学（首页「新手」板块与「帮助」菜单）：开 / 关 */
  | { readonly kind: 'tutorial'; readonly op: TutorialOp }
  | { readonly kind: 'dialog'; readonly which: DialogName };

/** 动作的种类，用于台账与测试断言（比整条动作打印出来好读） */
export type ActionKind = UiAction['kind'];

/**
 * 动作的稳定字符串键：快捷键表（4.6）的键、pending 台账的条目名、可达性搜索的匹配结果都用它。
 * 只取「区分意图的那一两个字段」——`style` 的具体颜色值不算不同动作，否则快捷键表会没法写。
 */
export function actionKey(action: UiAction): string {
  const anyAction = action as UiAction & Record<string, unknown>;
  switch (action.kind) {
    case 'tool':
      return `tool:${action.toolId}`;
    case 'flag':
      return `flag:${action.flag}`;
    case 'panel':
      return anyAction.op === 'resetLayout' ? 'panel:resetLayout' : `panel:${action.panel}`;
    case 'view':
      return action.op === 'gridMode' ? `view:gridMode:${String(anyAction.mode)}` : `view:${action.op}`;
    case 'selection':
      return `selection:${action.op}`;
    case 'object':
      return `object:${action.op}`;
    case 'mode':
      return `mode:${action.mode}`;
    case 'anim':
      return `anim:${action.op}`;
    case 'page':
      return `page:${action.op}`;
    case 'history':
      return `history:${action.op}`;
    case 'divisions':
      return 'divisions';
    case 'tutorial':
      return `tutorial:${action.op}`;
    case 'dialog':
      return `dialog:${action.which}`;
    case 'graph':
      // 插入与更新是同一个「坐标系/函数图像」入口下的两个方向，台账按 op 区分
      return `graph:${action.op}`;
  }
}

/**
 * 模式匹配：`pattern` 里写了的字段必须相等，没写的字段不约束。
 * 可达性检查因此能问「有没有一条通向『打开属性面板』的路径」而不必关心它是切换还是显示。
 */
export function actionMatches(action: UiAction, pattern: Partial<UiAction>): boolean {
  const a = action as Record<string, unknown>;
  for (const [key, want] of Object.entries(pattern)) {
    if (a[key] !== want) return false;
  }
  return true;
}
