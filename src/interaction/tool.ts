/**
 * 工具描述符与状态机的输入输出（内部规范 5）。
 *
 * 5 给的 `Tool` 接口把 `onPointerDown` / `getPreview` / `expectedParams` 都放在每个工具上，
 * 而同一章的「参数槽位机制」又要求「通用状态机自动累积满足签名的参数，凑齐即构造」——两者是矛盾的：
 * 如果每个工具自己写 `onPointerDown`，槽位机制就只是文档里的一句话。
 * 裁决（第 9 节 #70）：**工具是数据，状态机是代码**。工具只声明签名、参数工厂与预览函数，
 * 事件处理全部走同一个 `ToolMachine`；`SELECT` 与 `POINT` 这类不靠签名走的行为，
 * 用 `behavior` 标签分出四条通路（`select` / `freePoint` / `slots` / `pan`），而不是让每个工具带一套回调。
 */

import type { Geometry } from '../core/geometry/geometry';
import type { Vec2 } from '../core/geometry/vec2';
import type { AngleUnit } from '../core/geometry/measure';
import type { Params } from '../core/objects/params';
import type { ObjType } from '../core/objects/types';
import type { Scene } from '../core/objects/scene';
import type { Slot } from './slots';
import type { Crossing } from './crossing';
import type { CursorKind } from './events';
import type { ToolIntent } from './intents';
import type { ConstructionParent } from './intents';
import type { HitTarget, Hit, ScreenRect } from '../render/hit';
import type { SnapOptions } from '../render/snap';
import type { BoxBand } from '../render/display';
import type { Viewport } from '../render/viewport';

/** 四条行为通路：选择与拖动、当场落点、按签名攒槽位、抓手平移 */
export type ToolBehavior = 'select' | 'freePoint' | 'slots' | 'pan';

/** 文档级的显示口径：构造度量对象时写进 params 的默认值 */
export interface ToolDocs {
  /** `DOCS.angle_unit`（2.5 的角度制开关） */
  readonly angleUnit: AngleUnit;
  /** `DOCS.decimals`：新度量的默认小数位 */
  readonly decimals: number;
  /** n 等分工具的份数（默认 3）；工具本身无状态，从外壳的会话设置读 */
  readonly divisions?: number;
}

/** 每次事件都重新给，因为视口、选择集与场景都可能在别处变过 */
export interface ToolContext {
  readonly scene: Scene;
  readonly vp: Viewport;
  /** 命中目标表：外壳按「几何非 null」准备（#2：从未有效过的对象没有可命中的东西） */
  readonly targets: readonly HitTarget[];
  readonly snap: SnapOptions;
  readonly selection: readonly number[];
  /** 4.6 的 Space 临时抓手：按下期间任何工具都先让位于平移 */
  readonly spaceDown: boolean;
  /** 度量与参数的显示口径来自文档层，不是工具自己定的 */
  readonly docs: ToolDocs;
}

/**
 * 一次事件的结果。字段全是必填，是为了让「忘了设置光标 / 忘了给状态栏文案」在编译期就暴露，
 * 而不是等到用户在界面上看到上一个工具的提示。
 */
export interface ToolResult {
  readonly intents: readonly ToolIntent[];
  /** 非 null = 视口要整个换掉（平移与锚点缩放）。视口不进撤销栈：那是视图状态不是文档状态 */
  readonly viewport: Viewport | null;
  readonly cursor: CursorKind;
  /** 状态栏文案（4.5）；空串 = 不提示 */
  readonly status: string;
  /** 4.3 的悬停预览：将要生成但还不存在的对象 */
  readonly preview: readonly Geometry[];
  /** 4.3 的吸附指示（世界坐标）；null = 这帧没吸上 */
  readonly snapMark: Vec2 | null;
  /**
   * 4.3 的「可构造目标高亮」：该描边哪个对象，null = 这帧不描。
   * 判据与点击共用（`computeHover`），所以下不去手的东西不会被描成「可以点」。
   */
  readonly hoverId: number | null;
  /** 已收集的槽位对象 id（属性面板与高亮要用） */
  readonly slots: readonly number[];
  /** 框选橡皮筋（屏幕像素两对角点）；null = 不在框选中。方向决定含入还是交叉，见 #71 */
  readonly box: BoxBand | null;
  /** true = 这一帧的状态变了，需要重画。拖动中途的每一帧都可能是 false（指针没动就没必要重绘） */
  readonly changed: boolean;
}

/**
 * 已完成槽位的几何（按签名顺序），预览与 `paramsFactory` 都读它。
 *
 * `implicit` 非 undefined = 这一格装的是「空处落点」：用户在空白处点了一下，
 * 该位置还不是文档里的对象（4.3 的悬停预览把这种落点当成下一个参数画出来，
 * 所以点击也必须按同一个落点接受它，见 `implicitPointReason`）。`id` 是 `PENDING_ID`，
 * 提交时由 `construct` 的父项携带**位置**、由应用层先建出这个自由点。
 */
export interface SlotFilling {
  readonly id: number;
  readonly geometry: Geometry;
  readonly implicit?: Vec2;
}

/**
 * 一次「凑参数」的现场。预览与 params 生成都只读它：给得足够写出一段构造，
 * 又不含 Scene，于是整张工具表可以在无文档、无画布的环境里逐条单测。
 */
export interface ToolInput {
  /** 已装满的槽，按签名顺序 */
  readonly filled: readonly SlotFilling[];
  /** 吸附之后的世界点（作图落点用它，不是原始指针位置）；null = 指针不在画布上 */
  readonly hover: Vec2 | null;
  /** 悬停命中的对象几何；用于「下一槽不是点」的工具（垂线悬在直线上时预览该直线系） */
  readonly hoverGeometry: Geometry | null;
  /** 悬停命中能否装进当前要填的槽（4.3 的「可构造目标高亮」与此是同一个判据） */
  readonly hoverAcceptable: boolean;
  /** 指针正压着两条曲线的交叉处；null = 不在交叉处（`crossing.ts` 是唯一判据） */
  readonly crossing: Crossing | null;
  /** 下一个待填的槽；签名装满时为 null（此时 `pending` 不成立，预览只看已装槽） */
  readonly nextSlot: Slot | null;
  readonly docs: ToolDocs;
}

/**
 * 一次构造要落进文档的一个对象。`parents` 的顺序就是签名顺序：
 * 多对象工具（n 等分）让所有对象共享同一批父项，隐式点由应用层按引用去重（`apply.ts`）。
 */
export interface ConstructSpec {
  readonly type: ObjType;
  readonly parents: readonly ConstructionParent[];
  readonly params: Params;
}

/**
 * 一个工具。`target` 是构造出来的对象类型；选择工具没有类型，给 `null`。
 * `signature` 为空数组 + `behavior: 'freePoint'` 就是点工具；`variadic` 尾槽就是多边形工具。
 */
export interface Tool {
  readonly id: string;
  /** 4.6 的快捷键默认值（键名 + 修饰键），空串 = 默认不绑定，布局层可配。快捷键不进业务逻辑 */
  readonly defaultShortcut: string;
  readonly label: string;
  readonly behavior: ToolBehavior;
  readonly target: ObjType | null;
  readonly signature: readonly Slot[];
  /** 光标：未悬停在任何目标上时用什么 */
  readonly cursorIdle: CursorKind;
  /** 悬停在合法参数目标上时用什么（4.3 要求不同目标不同光标） */
  readonly cursorTarget: CursorKind;
  /**
   * 构造成功后状态栏的文案（可选）。缺省由状态机给「已<label>」。
   * 零签名的插入类工具（新建参数、插入坐标系）靠它告诉用户下一步去哪改属性。
   */
  readonly afterStatus?: string;
  /**
   * 已装槽 → 本次构造需要的父对象个数；返回 null = 还不能提交，继续收集。
   * 函数本身为 null 表示「本工具不走签名收集」（选择工具、点工具），此时提交时机由 `behavior` 决定。
   * 大多数工具是「必填槽装满即可」（`fixedArity`）；中点这类「一个父对象就够、两个也行」的要自己写。
   * 之所以不把这条规则塞进槽位定义：`optional` 槽能否省略取决于**装进来的是哪种几何**，不是取决于槽。
   */
  readonly arity: ((filled: readonly SlotFilling[]) => number | null) | null;
  /** 凑齐后生成 params。失败（参数不合法，比如圆上两点的参数取不出来）返回 null，状态机就报文案不构造 */
  readonly paramsFactory: (input: ToolInput) => Params | null;
  /**
   * 预览几何（4.3）。缺省实现 `defaultPreview` 把「已有槽 + 悬停对象/悬停点」喂给内核求值，
   * 预览与实际结果因此不会分家。只有签名与求值入口不一致的工具需要自己写。
   */
  readonly preview?: (input: ToolInput) => readonly Geometry[];
  /**
   * `arity` 满足之后的行为：`'restart'` = 立即构造并开始下一次（连续作图，凑齐即构造）；
   * `'stop'` = 不自动提交，等 Enter（多边形这类「几个由用户说了算」的工具用这条）。
   */
  readonly onFull: 'restart' | 'stop';
  /**
   * 一次构造要生成**多个**对象时用它：返回 null = 不能提交；不写则按 `target` + `paramsFactory` 造一个。
   * 只是「一槽 → 多对象」的出口，不改变状态机的攒槽规则（`arity` 仍然决定何时凑齐）。
   */
  readonly emit?: (input: ToolInput, parents: readonly ConstructionParent[]) => readonly ConstructSpec[] | null;
  /**
   * true = 选中这个工具时先问份数（默认 3）。目前只有两个 n 等分工具用它，
   * 份数从 `ToolDocs.divisions` 进来，工具本身不存状态。
   */
  readonly divisions?: true;
  /**
   * `behavior:'freePoint'` 专用：指针落在合法路径宿主上时改构造这个类型（点工具的「在对象上作点」形态，
   * 2.1）。其余工具为 undefined——它不是可选装饰，而是同一个鼠标动作对应两个 ObjType 的唯一出口。
   */
  readonly onPathTarget?: ObjType;
  /**
   * true = 这一次点击若压在两条曲线的交叉处，就按「交点」处理：
   * - `freePoint`（点工具）：造 `INTERSECTION`（走 `emit`），而不是其中一条线上的点；
   * - `slots`（交点工具）：一次点击同时装满两个曲线槽，不必再点第二下。
   * 判据与预览都来自 `crossing.ts`；不开这个位的工具完全不受影响。
   */
  readonly crossing?: true;
}

/**
 * 状态机的相位。`collect` 与 `ready` 都属「攒参数」，分开是因为 4.3 的高亮文案与 Esc 的语义不同。
 * `dragSlider` 是 2.5 的参数滑块：按在参数的命中框里就是「改这个数」而不是「挪这个对象」，
 * 所以它必须是一条独立的通路（`dragPoint` 搬的是点，`scene.isDraggable` 对参数根本不成立）。
 */
export type ToolPhase = 'idle' | 'collect' | 'ready' | 'dragPoint' | 'dragSlider' | 'boxSelect' | 'pan';

/**
 * 拖动的宿主信息。2.12 要求「拖动整组选中对象」，所以这里是一个**列表**而不是单个 id：
 * 按下的那个点在列表里，其余是当时被选中且可拖动的点。所有点共用同一个位移量
 * （`指针世界位置 - startWorld`），路径上的点各自沿自己的路径吸收这个位移。
 */
export interface DragPoint {
  readonly id: number;
  /** 拖动开始时的世界位置（撤销条目要用，见 ch.6） */
  readonly from: Vec2;
  readonly onPath: boolean;
}

export interface DragState {
  /** 按下时**吸附之后**的世界位置：位移量的基准 */
  readonly startWorld: Vec2;
  readonly points: readonly DragPoint[];
}

/**
 * 参数滑块的拖动现场（2.5）。按下那一刻量好的轨道矩形一路用到松手：
 * 轨道不随值变长变短，所以中途重排一次文本反而会因帧而漂（`HitTarget.sliderPx` 给的就是它）。
 */
export interface SliderState {
  readonly id: number;
  /** 轨道的屏幕矩形；`pxX` → 数值 的唯一换算依据 */
  readonly trackPx: ScreenRect;
  readonly min: number;
  readonly max: number;
  /** 按下那一刻的原始值（`endParam.from`） */
  readonly from: number;
}

/** 框选的两个对角点（屏幕像素）。方向决定含入还是交叉，见 #71 */
export interface BoxState {
  readonly startPx: Vec2;
  readonly nowPx: Vec2;
  readonly shift: boolean;
}

/** 一次悬停的判定结果，`getHoverTarget` 的返回 */
export interface HoverInfo {
  readonly hit: Hit | null;
  /** 这个命中能不能装进当前要填的槽 */
  readonly acceptable: boolean;
  /** 吸附之后的世界点（作图落点用它，不是原始指针位置） */
  readonly world: Vec2;
  readonly snapMark: Vec2 | null;
  /** 指针下的交叉处；只有开了 `Tool.crossing` 的工具才算，其余恒为 null */
  readonly crossing: Crossing | null;
}
