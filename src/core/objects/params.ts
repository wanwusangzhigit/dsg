import { ObjType } from './types';
import type { ExprToken } from '../expression/rpn';
import type { Vec2 } from '../geometry/vec2';
import type { AngleUnit } from '../geometry/measure';
import { err, ok, type Result } from '../result';

/**
 * 构造定义中的「类型私有数据」，与 内部规范 8.4 各 type 的 payload 一一对应。
 * 这些字段是对象身份的一部分（序列化、撤销快照按此比较）；
 * 求值结果 Geometry 由 parents + params 纯函数决定。
 *
 * 每个变体都带 `value`（无 payload 的类型用空对象），便于统一序列化与类型收窄。
 */
export interface FreePointParams {
  x: number;
  y: number;
}

export interface PointOnPathParams {
  /** 归一化参数，定义域见 core/geometry/path.ts */
  t: number;
}

export interface IntersectionParams {
  /** 多解时选择的分支索引，对应 8.4 的 branch u16 */
  branch: number;
}

/**
 * 两线定义的角平分线有两条互相垂直的解，8.4 的 payload 为空（ARCHITECTURE 第 7.1 节）。
 * `branch u16` 是 M6 落地时的尾部追加：0 = 两条线单位方向之和，1 = 之差；三点形式不读它
 * （三点定义的角只有一条内角平分线，保持 M1 以来的行为）。旧文件缺这一字节按 0 读。
 */
export interface AngleBisectorParams {
  branch: number;
}

/**
 * 作一个角等于已知角的分支：同一个已知角相对目标射线有两侧，`0` 与 `1` 各取一侧。
 * 与 `INTERSECTION` 的 branch 同一口径——多解时把「选了哪一个」记进对象身份，重算时不会左右跳。
 */
export interface EqualAngleParams {
  branch: number;
}

/**
 * 过圆外一点作切线：同一个外点有两条切线，`branch` 0 / 1 分别取 OP 绕 +α / −α 转向的那一条。
 * 与 INTERSECTION 的 branch 同一口径——多解时把「选了哪一个」写进对象身份，拖动时不会左右跳。
 */
export interface TangentParams {
  branch: number;
}

/**
 * 两圆的公切线：外公切线（同侧相切）占 branch 0/1，内公切线（交叉相切）占 2/3。
 * 某一类不存在（如两圆相交时没有内公切线）时，这一类的两个 branch 求值即退化，不向前挪位。
 */
export interface CommonTangentParams {
  branch: number;
}

/**
 * n 等分：`n` 是份数（≥ 2），`k` 是第几份（1..n-1）。
 * 份数与序号都写进对象身份——拖动父对象时不会因为重算顺序不同而互换位置。
 */
export interface DividePointParams {
  n: number;
  k: number;
}

/** 角 n 等分：在 DividePointParams 之外多一个 `branch` 选扫描方向（0 / 1 各一侧） */
export interface DivideRayParams {
  n: number;
  k: number;
  branch: number;
}

export interface ArcOnCircleParams {
  t0: number;
  t1: number;
}

/**
 * MEASURE_* 的 payload（8.4：`decimals u8` + `unit_override STR`）。
 * `unit_override` 是显示口径，属渲染层，内核不读它，因此这里不占字段。
 * `anchor` 是规范缺口的追加字段（2.5 要求度量对象可拖动，而 8.4 没给位置），
 * 扩展方案与旧文件默认值记录在 ARCHITECTURE.md 第 7.3 节。
 */
export interface MeasureParams {
  /** 展示小数位，求值时用 clampDecimals 夹到 [0, MAX_DECIMALS] */
  decimals: number;
  anchor: Vec2;
}

/** MEASURE_ANGLE 额外带角度口径（2.5「0°–180° 或 0°–360° 可配置」） */
export interface AngleMeasureParams extends MeasureParams {
  angleUnit: AngleUnit;
  /** false = 无向夹角 [0, π]；true = 从 p1 绕顶点到 p3 的逆时针张开量 [0, 2π) */
  fullCircle: boolean;
}

/**
 * TRANSFORM_IMAGE 的 payload。
 * 8.4 给的 `transform_type u8` + `matrix f64[6]` 是**缓存口径**（与 LOCUS 的 cached_polyline 同类）：
 * 矩阵的真值来自 parents，重新求值即可再现，因此这里存「定义」而不是矩阵。
 * parents 布局为 `[source, ...args]`，args 的个数与含义由 kind 决定（见 ARCHITECTURE.md 第 7.5 节）：
 *   translate 0 个 → 用 dx/dy；1 个 → 该父对象必须是向量
 *   rotate / dilate 0 个 → 用 value 与 center；1 个 → 标量取自父对象、center 用字面值；2 个 → [标量, 中心点]
 *   reflect   1 个 → 镜像（点或线类，0 个则无法确定镜像）
 */
export type TransformKind = 'translate' | 'rotate' | 'dilate' | 'reflect';

export interface TransformParams {
  kind: TransformKind;
  /** translate 的直角增量（父对象给出向量时忽略） */
  dx: number;
  dy: number;
  /** rotate 的弧度、dilate 的比值（父对象给出标量时忽略）；角度一律存弧度，与 MEASURE_ANGLE 同口径 */
  value: number;
  /** rotate / dilate 的不动点中心（父对象给出中心点时忽略） */
  center: Vec2;
}

/**
 * TEXT 的 payload：画布上的文字与它的锚点（文本框左上角）。
 * 支持 `\(...\)` / `\[...\]` 内联公式，渲染层负责把公式转成可绘制的文本（`render/latex.ts`）。
 */
export interface TextParams {
  text: string;
  anchor: Vec2;
}

/**
 * INK 的 payload：一笔自由笔迹。点集是世界坐标（缩放/平移时整笔跟着走），
 * 线宽也是世界单位（由落笔时的屏幕像素除以缩放换算而来），颜色是 u32 RGBA。
 */
export interface InkParams {
  points: readonly Vec2[];
  color: number;
  width: number;
}

export interface NoParams {}

/**
 * 坐标系（2.11）。内核里是一等对象，因此画布上可以有任意多组，互不影响。
 * `bounded` 为 true 时四条轴只画到 [xMin,xMax]×[yMin,yMax] 的矩形边界，
 * 为 false 时轴与网格延伸到视口边缘。`unit` 是每个数学单位对应的世界长度。
 */
export interface CoordParams {
  origin: Vec2;
  /** 一个数学单位对应的世界长度（> 0） */
  unit: number;
  /** 数学轴相对世界坐标的逆时针旋转角（弧度） */
  rotation: number;
  /** true = 不无限延伸，轴/网格只画在给定矩形内 */
  bounded: boolean;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  showGrid: boolean;
  /** 网格与刻度间隔（数学单位，> 0） */
  gridStep: number;
}

/**
 * 函数图像 y = f(x)。
 * `expr` 是编译后的 RPN，独立变量在源文本里写作 `x`，编译前统一替换成 `$0`，
 * 求值时由求值器把 0 解析成当前采样横坐标（见 `core/expression/function.ts`）。
 * `source` 保留用户原文，面板与对话框回显用；它与 `expr` 必须由同一次编译产生。
 */
export interface FunctionParams {
  source: string;
  expr: readonly ExprToken[];
  xMin: number;
  xMax: number;
  /** 采样段数；非正或越过上限是求值失败（与 LOCUS 同一口径） */
  sampleCount: number;
}

/**
 * SVG 图片（代码 API 插入）。
 * `svg` 是原始 SVG 文本（不含 data URL 前缀），`x/y` 是图片中心的世界坐标，
 * `width/height` 是世界长度。渲染时转成 data URL 交给位图缓存，因此整张图随画布平移缩放，
 * 也能原样写进 `.gsb`。不引用任何父对象：它是一张独立的图，不参与几何依赖。
 */
export interface SvgImageParams {
  svg: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * LOCUS 的 payload（8.4：`sample_count u32` + `t_min f64` + `t_max f64` + `cached_polyline`）。
 * `cached_polyline` 是**缓存口径**，与 TRANSFORM_IMAGE 的 matrix 同类：真值来自采样，
 * 读文件时丢弃并重算即可，因此这里不占字段（追加方案见 ARCHITECTURE.md 第 7.7 节）。
 */
export interface LocusParams {
  /** 采样段数：非正或越过 MAX_LOCUS_SAMPLES 都是求值失败（拒而不夹，见 ARCHITECTURE 2.7） */
  sampleCount: number;
  /**
   * 驱动参数的取样区间；null = 用宿主路径的整个定义域。
   * 无界宿主（射线/直线）没有自然区间，此时必须显式给两端，否则 invalid_input。
   */
  tMin: number | null;
  tMax: number | null;
}

/**
 * ITERATION 的 payload（8.4：`depth` + `depth_source` + `initial_count` + `image_count`）。
 * parents 布局固定为 `[初象 × initialCount, 映象 × initialCount, 深度参数?]`：
 * 两个集合等长（下标一一对应），映射才能自反馈；深度参数存在时排最后。
 * 因此 8.4 的 image_count 在内核里是**推导值** = initialCount——不做第二份记录，
 * 避免两个数各说各话；M3 读文件时校验 image_count === initial_count，写文件时按推导值写。
 */
export interface IterationParams {
  /** depthSource 为 0 时使用的常数深度（= 展开的级数） */
  depth: number;
  /** 0 = 用 depth；否则为提供深度的 PARAMETER 对象**页内 id**，且必须是最后一个父对象 */
  depthSource: number;
  /** 初象（= 映象）集合的大小，至少 1 */
  initialCount: number;
}

/**
 * CALCULATION 的 payload（8.4：`decimals u8` + `expr_len u32` + `expr`，RPN 编码见 8.7）。
 * `anchor` 与 `angle_unit` 是尾部追加：8.4 既没给位置（2.5 要求计算结果同样是画布上的可见对象），
 * 也没给表达式的角度口径（2.5 要求「角度/弧度制切换」）。缺口与旧文件默认值见 ARCHITECTURE.md 第 7.6 节。
 */
export interface CalculationParams {
  decimals: number;
  anchor: Vec2;
  /** 三角函数与引用角度度量的口径；内核其余地方一律弧度，这里只影响本表达式的解释方式 */
  angleUnit: AngleUnit;
  /** 逆波兰序列，引用以**对象 id** 表达（8.7），id 必须出现在 parents 里 */
  expr: readonly ExprToken[];
}

/** 2.5 那一行说的四格（也是 8.4 的字段名）：面板上的「值 / 最小 / 最大 / 步长」与滑块写的都是它们 */
export type ParamField = 'value' | 'min' | 'max' | 'step';

/**
 * 构造对象上那些「可以改的数」（2.7 的采样段数与取样区间、迭代深度）。
 * 名字一律用 payload 的字段名：面板行、撤销标签、`.gsb` 往返三条路因此认的是同一个键。
 */
export type CtorNumField = 'sampleCount' | 'tMin' | 'tMax' | 'depth';

/** 面板「数字格」这一族动作改得了的所有字段。哪一型有哪几格，只由下面那张 `NUM_FIELDS` 说 */
export type NumField = ParamField | CtorNumField;

/** 四格 → `ParameterParams` 的字段名。写这一步是为了让面板、滑块、读文件三条路改的是同一个字段表 */
const PARAM_KEY: Record<ParamField, keyof ParameterParams> = { value: 'value', min: 'min', max: 'max', step: 'step' };

/**
 * 「这一型有没有可改的数、有哪几格」的唯一一张表。
 * 面板据此决定那几行出不出现在对象身上，外壳据此决定往哪一格写——两边都不再各抄一份类型清单。
 */
const NUM_FIELDS: Partial<Record<ObjType, readonly NumField[]>> = {
  [ObjType.PARAMETER]: ['value', 'min', 'max', 'step'],
  [ObjType.LOCUS]: ['sampleCount', 'tMin', 'tMax'],
  [ObjType.ITERATION]: ['depth']
};

/** 这一型的可改数字格。没有就给空数组（于是面板上那一组行整个不出现） */
export function numFieldsOf(type: ObjType): readonly NumField[] {
  return NUM_FIELDS[type] ?? [];
}

/** `tMin` / `tMax` 是仅有的两格「可以没有」的数：null = 用宿主路径的整个定义域 */
export function isNullableNumField(field: NumField): boolean {
  return field === 'tMin' || field === 'tMax';
}

/**
 * 改数字格里的一格，返回整份新的 `Params`；这一型没有这一格、或值不合法时给 null（不猜、不夹）。
 *
 * 这是**唯一的写入口**（属性面板与画布滑块都走它）：两处各写各的字段名，就会出现
 * 「面板改了 `min`、滑块改了 `max`，而求值读的是第三份」这种事故（#30 的两个口径）。
 * 这里只负责写，不负责夹取——夹到区间与吸附步长是 `parameterValue` 的事（#29 的分工），
 * 采样段数与迭代深度的上下限同样是求值口径的事（越界是 `limit_exceeded`，对象走 3.3 的冻结而不是被改掉）。
 */
export function withNumField(params: Params, field: NumField, value: number | null): Params | null {
  switch (params.type) {
    case ObjType.PARAMETER: {
      if (!isParamField(field)) return null;
      if (value === null || !Number.isFinite(value)) return null;
      return { type: params.type, value: { ...params.value, [PARAM_KEY[field]]: value } };
    }
    case ObjType.LOCUS: {
      if (field === 'sampleCount') {
        if (value === null || !Number.isFinite(value)) return null;
        return { type: params.type, value: { ...params.value, sampleCount: value } };
      }
      if (field === 'tMin') return { type: params.type, value: { ...params.value, tMin: value } };
      if (field === 'tMax') return { type: params.type, value: { ...params.value, tMax: value } };
      return null;
    }
    case ObjType.ITERATION: {
      if (field !== 'depth' || value === null || !Number.isFinite(value)) return null;
      return { type: params.type, value: { ...params.value, depth: value } };
    }
    default:
      return null;
  }
}

/** 落在 `ParameterParams` 那四格里吗。类型谓词：调用处因此不需要再断言一次字段名 */
function isParamField(field: NumField): field is ParamField {
  return field === 'value' || field === 'min' || field === 'max' || field === 'step';
}

/**
 * PARAMETER 的 payload（8.4：`value min max step animated anim_speed`）。
 * `animated`/`anim_speed` 属 2.15 的动画驱动（M5），求值不读，因此不进内核 Params
 * ——与 MEASURE_* 的 `unit_override` 同一口径：无内核消费者的字段由序列化层按 8.4 写默认值。
 * `decimals`/`anchor` 是尾部追加，理由见第 7.6 节。
 */
export interface ParameterParams {
  value: number;
  min: number;
  max: number;
  /** 0 = 无级；> 0 时求值把 value 吸附到 `min + k·step` 的格点上，UI 滑块因此可以只管给原始数 */
  step: number;
  decimals: number;
  anchor: Vec2;
}

export type Params =
  | { type: ObjType.FREE_POINT; value: FreePointParams }
  | { type: ObjType.POINT_ON_PATH; value: PointOnPathParams }
  | { type: ObjType.INTERSECTION; value: IntersectionParams }
  | { type: ObjType.MIDPOINT; value: NoParams }
  | { type: ObjType.PERP_FOOT; value: NoParams }
  /** 专业构造模块：六个类型的 payload 都为空，几何完全由 parents 决定（与 MIDPOINT 同一口径） */
  | { type: ObjType.SYMMEDIAN_POINT; value: NoParams }
  | { type: ObjType.ISOGONAL_CONJUGATE; value: NoParams }
  | { type: ObjType.ORTHOCENTER; value: NoParams }
  | { type: ObjType.INCENTER; value: NoParams }
  | { type: ObjType.CIRCUMCENTER; value: NoParams }
  /** M8 预设工具扩展：十四个类型的 payload 都为空，几何完全由 parents 决定 */
  | { type: ObjType.CENTROID; value: NoParams }
  | { type: ObjType.EXCENTER; value: NoParams }
  | { type: ObjType.GERGONNE_POINT; value: NoParams }
  | { type: ObjType.NAGEL_POINT; value: NoParams }
  | { type: ObjType.HARMONIC_CONJUGATE; value: NoParams }
  | { type: ObjType.INVERSE_POINT; value: NoParams }
  | { type: ObjType.SPIRAL_CENTER; value: NoParams }
  /** M8b：Brocard 点与旁切圆，payload 同样为空 */
  | { type: ObjType.BROCARD_FIRST; value: NoParams }
  | { type: ObjType.BROCARD_SECOND; value: NoParams }
  /** 截取点：几何完全由 parents（宿主线 + 长度来源）决定 */
  | { type: ObjType.CUT_POINT; value: NoParams }
  | { type: ObjType.EQUAL_ANGLE_RAY; value: EqualAngleParams }
  | { type: ObjType.DIVIDE_POINT; value: DividePointParams }
  | { type: ObjType.DIVIDE_RAY; value: DivideRayParams }
  | { type: ObjType.EULER_LINE; value: NoParams }
  | { type: ObjType.SIMSON_LINE; value: NoParams }
  | { type: ObjType.RADICAL_AXIS; value: NoParams }
  | { type: ObjType.POLAR_LINE; value: NoParams }
  | { type: ObjType.TANGENT_LINE; value: TangentParams }
  | { type: ObjType.COMMON_TANGENT; value: CommonTangentParams }
  | { type: ObjType.CIRCUMCIRCLE; value: NoParams }
  | { type: ObjType.INCIRCLE; value: NoParams }
  | { type: ObjType.NINE_POINT_CIRCLE; value: NoParams }
  | { type: ObjType.EXCIRCLE; value: NoParams }
  | { type: ObjType.SEGMENT; value: NoParams }
  | { type: ObjType.RAY; value: NoParams }
  | { type: ObjType.LINE; value: NoParams }
  | { type: ObjType.VECTOR; value: NoParams }
  | { type: ObjType.PERPENDICULAR; value: NoParams }
  | { type: ObjType.PARALLEL; value: NoParams }
  | { type: ObjType.ANGLE_BISECTOR; value: AngleBisectorParams }
  | { type: ObjType.SYMMEDIAN; value: NoParams }
  | { type: ObjType.CIRCLE_CP; value: NoParams }
  | { type: ObjType.CIRCLE_CR; value: NoParams }
  | { type: ObjType.CIRCLE_3P; value: NoParams }
  | { type: ObjType.ARC_ON_CIRCLE; value: ArcOnCircleParams }
  | { type: ObjType.ARC_3P; value: NoParams }
  | { type: ObjType.POLYGON; value: NoParams }
  | { type: ObjType.POLYGON_INTERIOR; value: NoParams }
  | { type: ObjType.CIRCLE_INTERIOR; value: NoParams }
  | { type: ObjType.SECTOR_INTERIOR; value: NoParams }
  | { type: ObjType.BOW_INTERIOR; value: NoParams }
  | { type: ObjType.MEASURE_LENGTH; value: MeasureParams }
  | { type: ObjType.MEASURE_DISTANCE; value: MeasureParams }
  | { type: ObjType.MEASURE_ANGLE; value: AngleMeasureParams }
  | { type: ObjType.MEASURE_AREA; value: MeasureParams }
  | { type: ObjType.MEASURE_PERIMETER; value: MeasureParams }
  | { type: ObjType.MEASURE_COORD; value: MeasureParams }
  | { type: ObjType.MEASURE_SLOPE; value: MeasureParams }
  | { type: ObjType.MEASURE_RATIO; value: MeasureParams }
  | { type: ObjType.TRANSFORM_IMAGE; value: TransformParams }
  | { type: ObjType.CALCULATION; value: CalculationParams }
  | { type: ObjType.PARAMETER; value: ParameterParams }
  | { type: ObjType.LOCUS; value: LocusParams }
  | { type: ObjType.ITERATION; value: IterationParams }
  | { type: ObjType.TEXT; value: TextParams }
  | { type: ObjType.INK; value: InkParams }
  | { type: ObjType.COORD_SYSTEM; value: CoordParams }
  | { type: ObjType.FUNCTION; value: FunctionParams }
  | { type: ObjType.SVG_IMAGE; value: SvgImageParams };

export type ParamsType = Params['type'];

export type ParamsValue<K extends ParamsType> = Extract<Params, { type: K }> extends { value: infer V } ? V : never;

/**
 * 取出与 type 匹配的 payload。
 * type/value 不一致意味着数据损坏（只可能来自 .gsb 读取或上游 bug），
 * 因此返回 Result 而不是断言，交由对象标记为 invalid。
 */
export function pick<K extends ParamsType>(params: Params, k: K): Result<ParamsValue<K>> {
  if (params.type !== k) {
    return err('invalid_input', { why: 'params_type_mismatch', got: params.type, want: k });
  }
  return ok((params as { type: K; value: ParamsValue<K> }).value);
}
