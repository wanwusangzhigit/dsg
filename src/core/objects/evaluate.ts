import type { CircleGeom, Geometry, LineishGeom, MeasureRange, PointGeom } from '../geometry/geometry';
import { isLineish } from '../geometry/geometry';
import type { CoordGeom } from '../geometry/geometry';
import type { Vec2 } from '../geometry/vec2';
import { angleOf, dist, fromAngle, fromTo, lenSq, same, sub, unit } from '../geometry/vec2';
import { REL_EPS, normalizeAngle } from '../geometry/tolerance';
import { domainOf, pointAt, arcSweep } from '../geometry/path';
import { footParam, intersect } from '../geometry/intersect';
import {
  arcLength,
  bowArea,
  bowPerimeter,
  circleArea,
  circlePerimeter,
  distance,
  formatAngle,
  formatNumber,
  formatPair,
  polygonPerimeter,
  polygonSignedArea,
  sectorArea,
  slopeOf,
  angleAtVertex,
  ccwAngleAtVertex,
  angleToUnit
} from '../geometry/measure';
import type { AngleUnit } from '../geometry/measure';
import { evalRpn } from '../expression/eval';
import { evalFunctionAt } from '../expression/function';
import type { RefRole } from '../expression/ast';
import { err, ok, type Degenerate, type Result } from '../result';
import {
  checkRatio,
  dilateAbout,
  reflectAboutPoint,
  rotateAbout,
  translation,
  type Mat2x3
} from '../geometry/mat2x3';
import { reflectAboutLine, transformGeometry } from '../geometry/transform';
import {
  circumcenter,
  incenter,
  isogonalConjugate,
  orthocenter,
  symmedianDir,
  symmedianPoint
} from '../geometry/triangle';
import {
  brocardFirst,
  brocardSecond,
  centroid,
  circumcircle as circumcircleOf,
  eulerLine,
  excenter,
  excircle,
  commonTangentLines,
  gergonnePoint,
  harmonicConjugate,
  incircle as incircleOf,
  inversePoint,
  nagelPoint,
  ninePointCircle,
  polarLine,
  radicalAxis,
  simsonLine,
  spiralCenter,
  tangentLinesFromPoint,
  type CircleSpec,
  type LineSpec
} from '../geometry/advanced';
import { circleFamilyCurves, type CircleSample } from '../geometry/locus';
import { cloudScale, simplifyTo } from '../geometry/downsample';
import {
  LOCUS_CIRCLE_POINTS,
  LOCUS_RDP_RATIO,
  LOCUS_RDP_ROUNDS,
  MAX_FUNCTION_SAMPLES,
  MAX_ITER_DEPTH,
  MAX_ITER_OBJECTS,
  MAX_LOCUS_POINTS,
  MAX_LOCUS_SAMPLES
} from '../limits';
import { ObjType } from './types';
import {
  pick,
  type Params,
  type ParameterParams,
  type TransformParams,
  type LocusParams,
  type IterationParams
} from './params';
import type { Override, SampleGraph } from './scene';

/**
 * 各对象类型的求值函数（内部规范 3.1 几何内核 + 3.4 原语 + 3.5 类型）。
 *
 * 硬性约束：每个求值函数都是 (parents 几何, params) 的**纯函数**，
 * 不读自身上一帧结果。这是 3.3「退化恢复后的值必须与从零重算完全一致」的前提，
 * 也是 fuzz 测试能逐字段比对增量与全量重算的依据。
 */

/**
 * 父对象的身份信息。表达式按 8.7 以**对象 id** 引用父对象，且需要知道被引用者是
 * 参数还是度量、是不是角度量（换算口径），所以 CALCULATION 的求值要拿到 id 与类型。
 * 其余求值器不读它。
 */
export interface ParentEnv {
  readonly ids: readonly number[];
  readonly types: readonly ObjType[];
}

/** 没有身份信息时的占位（位置参数默认值与 Scene 的非表达式路径共用） */
export const NO_ENV: ParentEnv = { ids: [], types: [] };

export interface EvalContext {
  readonly parents: readonly Geometry[];
  readonly params: Params;
  readonly env: ParentEnv;
  /**
   * 只读的「按覆写重算子图」通道。轨迹与迭代不是父对象几何的纯函数——
   * 它们要把驱动点/初象换成采样值后**重新走一遍来路**（2.7），只有这条通道能做到。
   * 其余求值器不读它；单元测试里为 null，届时两类聚合对象报 invalid_input。
   */
  readonly graph: SampleGraph | null;
}

export type Evaluator = (ctx: EvalContext) => Result<Geometry>;

function missingParent(index: number): Result<never> {
  return err('missing_parent', { index });
}

function asPoint(parents: readonly Geometry[], i: number): Result<Vec2> {
  const g = parents[i];
  if (g === undefined) return missingParent(i);
  if (g.kind !== 'point') return err('unsupported', { expected: 'point', got: g.kind });
  return ok(g.p);
}

/** 几何结果的有限性检查：拦截 NaN/Inf 流入渲染层 */
function pt(p: Vec2, who: string): Result<Geometry> {
  return Number.isFinite(p.x) && Number.isFinite(p.y) ? ok({ kind: 'point', p }) : err('numeric', { who, p });
}

/** 外接圆：先平移到 p1 原点，避免大坐标下相减抵消（内部规范 3.4） */
function circumCircle(p1: Vec2, p2: Vec2, p3: Vec2): Result<{ center: Vec2; r: number }> {
  const a = sub(p2, p1);
  const b = sub(p3, p1);
  const d = 2 * (a.x * b.y - a.y * b.x);
  const scale = Math.max(lenSq(a), lenSq(b), dist(p1, p2), dist(p1, p3), dist(p2, p3));
  if (Math.abs(d) <= REL_EPS * scale) return err('collinear', { d });
  // 由 |u|=|u-a|=|u-b| 得 2×2 线性方程组，Cramer 解：
  //   ux = (|a|²·b.y − |b|²·a.y) / d      uy = (|b|²·a.x − |a|²·b.x) / d
  const ta = lenSq(a);
  const tb = lenSq(b);
  const ux = (ta * b.y - tb * a.y) / d;
  const uy = (tb * a.x - ta * b.x) / d;
  const r = Math.hypot(ux, uy);
  const center: Vec2 = { x: p1.x + ux, y: p1.y + uy };
  if (!Number.isFinite(center.x) || !Number.isFinite(center.y) || !Number.isFinite(r)) {
    return err('numeric', { why: 'circumcircle' });
  }
  return ok({ center, r });
}

function radiusFrom(src: Geometry, center: Vec2): Result<number> {
  if (src.kind === 'measure') {
    // 半径必须是单值度量（坐标度量的 values 长度为 2，不能当半径用）
    if (src.values.length !== 1) return err('unsupported', { why: 'radius_needs_scalar_measure', n: src.values.length });
    const r = src.values[0]!;
    return Number.isFinite(r) ? ok(r) : err('numeric', { why: 'radius_measure' });
  }
  if (src.kind === 'point') return ok(dist(src.p, center));
  return err('unsupported', { expected: 'point|measure', got: src.kind });
}

/** 度量结果工厂：任一数值非有限 → numeric，NaN 因此不会流入文本或渲染（3.3） */
function measureOf(values: readonly number[], text: string, anchor: Vec2, range?: MeasureRange): Result<Geometry> {
  if (!values.every((v) => Number.isFinite(v))) return err('numeric', { values });
  if (!Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) return err('numeric', { why: 'measure_anchor' });
  return ok({ kind: 'measure', values, text, anchor, ...(range === undefined ? {} : { range }) });
}

/** 取度量的标量值（MEASURE_RATIO 与变换的 angle/ratio 参数的输入） */
function scalarMeasure(g: Geometry): Result<number> {
  if (g.kind !== 'measure') return err('unsupported', { expected: 'measure', got: g.kind });
  if (g.values.length !== 1) return err('unsupported', { why: 'measure_not_scalar', n: g.values.length });
  return ok(g.values[0]!);
}

/**
 * 表达式引用的解析（8.7 的 PUSH_MEASURE / PUSH_PARAM）。
 *
 * 角度量在这里换算成表达式自己的口径：内核 `values` 恒为弧度（第 4 节），
 * 而栈上的数应当是「用户在画布上看到的那个数」，否则度制下 `sin(角度度量)` 会拿弧度当度数。
 * role 与父对象真实类型不符是**结构错误**（引用参数却写成了度量），显式报错而不是静默取值。
 */
function resolveRef(ctx: EvalContext, unit: AngleUnit, id: number, role: RefRole): Result<number> {
  const i = ctx.env.ids.indexOf(id);
  if (i < 0) return err('missing_parent', { id, why: 'expr_ref_not_parent' });
  const type = ctx.env.types[i];
  const g = ctx.parents[i];
  if (type === undefined || g === undefined) return err('missing_parent', { id });
  const wantParam = role === 'param';
  if ((type === ObjType.PARAMETER) !== wantParam) {
    return err('invalid_input', { why: 'expr_ref_role', id, role, got: ObjType[type] });
  }
  if (g.kind !== 'measure') return err('invalid_input', { why: 'expr_ref_not_number', id, got: g.kind });
  if (g.values.length !== 1) return err('unsupported', { why: 'expr_ref_not_scalar', id, n: g.values.length });
  const raw = g.values[0]!;
  return ok(type === ObjType.MEASURE_ANGLE ? angleToUnit(raw, unit) : raw);
}

/**
 * 参数对象的值：先夹到 [min, max]，再按 step 吸附（2.5 的「带最小值/最大值/步长」）。
 * 吸附放在内核而不是 UI：这样文件载入、撤销恢复、滑块拖动三条路径进来的原始值都得到同一个结果，
 * UI 只需负责给一个数。step = 0 表示无级。
 */
function parameterValue(p: ParameterParams): Result<number> {
  const { value, min, max, step } = p;
  if (!Number.isFinite(min) || !Number.isFinite(max)) return err('numeric', { why: 'param_range', min, max });
  if (min >= max) return err('invalid_input', { why: 'param_range_ordered', min, max });
  if (!Number.isFinite(step) || step < 0) return err('invalid_input', { why: 'param_step', step });
  if (!Number.isFinite(value)) return err('numeric', { why: 'param_value', value });
  const clamp = (v: number): number => Math.min(Math.max(v, min), max);
  if (step === 0) return ok(clamp(value));
  // 除以 step 可能溢出成 Infinity，Math.round(Infinity) 仍是 Infinity，最后的夹取会把它收进区间
  const k = Math.round((clamp(value) - min) / step);
  return ok(clamp(min + k * step));
}

/**
 * 内部对象（多边形/圆/扇形填充）的几何 = 宿主边界几何。
 * 填充本身是 STYLE.fill_color 的渲染口径，内核不引入第二种「面」表示，
 * 这样 MEASURE_AREA / MEASURE_PERIMETER 对「弧」和「扇形内部」给出同一个答案（同一 Geometry）。
 */
function echoBoundary(ctx: EvalContext, expected: Geometry['kind']): Result<Geometry> {
  const host = ctx.parents[0];
  if (host === undefined) return missingParent(0);
  if (host.kind !== expected) return err('unsupported', { expected, got: host.kind });
  return ok(host);
}

function hostLineish(parents: readonly Geometry[], i: number): Result<LineishGeom> {
  const g = parents[i];
  if (g === undefined) return missingParent(i);
  if (!isLineish(g)) return err('unsupported', { expected: 'lineish', got: g.kind });
  return ok(g);
}

function unitDir(g: LineishGeom): Result<Vec2> {
  const dir = unit(fromTo(g.a, g.b));
  return dir.x === 0 && dir.y === 0 ? err('coincident', { why: 'host_degenerate' }) : ok(dir);
}

/**
 * 「截取点」的长度来源（parents[1..2]）。
 * 单值度量只有在类型也确实是 MEASURE_LENGTH 时才收：面积/角度的数拿来当长度是量纲错误。
 * 取不到类型（单元测试的 NO_ENV）就不做这道类型检查，几何本身仍然有效。
 */
function cutLengthOf(ctx: EvalContext): Result<number> {
  const src = ctx.parents[1];
  if (src === undefined) return missingParent(1);
  if (src.kind === 'measure') {
    const type = ctx.env.types[1];
    if (type !== undefined && type !== ObjType.MEASURE_LENGTH) {
      return err('unsupported', { why: 'cut_needs_length_measure', got: ObjType[type] });
    }
    if (src.values.length !== 1) return err('unsupported', { why: 'cut_needs_scalar_measure', n: src.values.length });
    const v = src.values[0]!;
    return Number.isFinite(v) && v >= 0 ? ok(v) : err('invalid_input', { why: 'cut_bad_length', v });
  }
  if (src.kind === 'arc') return ok(arcLength(src));
  if (isLineish(src)) return ok(dist(src.a, src.b));
  const b = asPoint(ctx.parents, 1);
  const c = asPoint(ctx.parents, 2);
  if (!b.ok) return b;
  if (!c.ok) return c;
  return ok(dist(b.value, c.value));
}

/** 过点、方向为 dir 的无限直线；用单位方向，使显示尺度不进入世界坐标 */
function throughWithDir(p: Vec2, dir: Vec2): Geometry {
  return { kind: 'line', a: p, b: { x: p.x + dir.x, y: p.y + dir.y } };
}

/**
 * 专业三角形构造的公共骨架（六个新类型里五个走这里）：取三个父点 → 调 `geometry/triangle.ts`
 * 的纯公式 → 包成 point。求值器不写任何几何判定，退化由公式的 `Result` 原样带回。
 * 这样「陪位点」「垂心」「内心」「外心」共享同一段父对象取数，不会长出四份略有不同的口径。
 */
function trianglePointEvaluator(
  fn: (a: Vec2, b: Vec2, c: Vec2) => Result<Vec2>,
  who: string
): Evaluator {
  return (ctx) => {
    const a = asPoint(ctx.parents, 0);
    const b = asPoint(ctx.parents, 1);
    const c = asPoint(ctx.parents, 2);
    if (!a.ok) return a;
    if (!b.ok) return b;
    if (!c.ok) return c;
    const p = fn(a.value, b.value, c.value);
    return p.ok ? pt(p.value, who) : p;
  };
}

/**
 * M8 高级构造的公共骨架：按 arity 取 N 个父点 → 调 `geometry/advanced.ts` 的纯公式 →
 * 按结果形态包成 point / circle / line。十四个新类型里十二个走这里，求值器不写任何几何判定。
 */
function advancedPointEvaluator<T>(
  arity: number,
  fn: (p: readonly Vec2[]) => Result<T>,
  wrap: (v: T) => Geometry
): Evaluator {
  return (ctx) => {
    const p: Vec2[] = [];
    for (let i = 0; i < arity; i++) {
      const r = asPoint(ctx.parents, i);
      if (!r.ok) return r;
      p.push(r.value);
    }
    const v = fn(p);
    return v.ok ? ok(wrap(v.value)) : v;
  };
}
const pointGeom = (p: Vec2): Geometry => ({ kind: 'point', p });
const circleGeom = (c: CircleSpec): Geometry => ({ kind: 'circle', center: c.center, r: c.r });
const lineGeom = (l: LineSpec): Geometry => ({ kind: 'line', a: l.a, b: l.b });

function asCircle(parents: readonly Geometry[], i: number): Result<CircleGeom> {
  const g = parents[i];
  if (g === undefined) return missingParent(i);
  if (g.kind !== 'circle') return err('unsupported', { expected: 'circle', got: g.kind });
  return ok(g);
}

function evalLineish(kind: 'segment' | 'ray' | 'line' | 'vector'): Evaluator {
  return (ctx) => {
    const p1 = asPoint(ctx.parents, 0);
    const p2 = asPoint(ctx.parents, 1);
    if (!p1.ok) return p1;
    if (!p2.ok) return p2;
    const scale = Math.max(
      Math.abs(p1.value.x),
      Math.abs(p1.value.y),
      Math.abs(p2.value.x),
      Math.abs(p2.value.y),
      dist(p1.value, p2.value)
    );
    if (same(p1.value, p2.value, scale)) return err('coincident', { why: `${kind}_endpoints` });
    if (!Number.isFinite(p2.value.x) || !Number.isFinite(p2.value.y)) return err('numeric', { who: kind });
    return ok({ kind, a: p1.value, b: p2.value });
  };
}

function inSweep(theta: number, a0: number, a1: number): boolean {
  return normalizeAngle(theta - a0) <= normalizeAngle(a1 - a0);
}

/**
 * rotate/dilate 的操作数拆分（2.6「围绕指定中心」「按角度对象或角度度量值」）。
 * 父对象按几何种类区分角色：点 = 中心，度量 = 标量，因此 1 个父对象不会产生歧义。
 * 缺省的那一路用 params 里的字面值。
 */
function centeredOperands(
  args: readonly Geometry[],
  fallbackValue: number,
  fallbackCenter: Vec2,
  why: string
): Result<{ value: number; center: Vec2 }> {
  if (args.length === 0) return ok({ value: fallbackValue, center: fallbackCenter });
  if (args.length === 1) {
    const g = args[0]!;
    if (g.kind === 'point') return ok({ value: fallbackValue, center: g.p });
    const s = scalarMeasure(g);
    return s.ok ? ok({ value: s.value, center: fallbackCenter }) : s;
  }
  if (args.length === 2) {
    const s = scalarMeasure(args[0]!);
    if (!s.ok) return s;
    const c = args[1]!;
    if (c.kind !== 'point') return err('unsupported', { expected: 'point', got: c.kind });
    return ok({ value: s.value, center: c.p });
  }
  return err('invalid_input', { why: `${why}_args`, n: args.length });
}

/** 镜像：只能是点（中心对称）或线类（轴对称），2.6 的两种反射 */
function mirrorMatrix(mirror: Geometry): Result<Mat2x3> {
  if (mirror.kind === 'point') return ok(reflectAboutPoint(mirror.p));
  if (isLineish(mirror)) return reflectAboutLine(mirror.a, mirror.b);
  return err('unsupported', { expected: 'point|lineish', got: mirror.kind });
}

/** 由 payload 与尾部父对象拼出变换矩阵（内部规范 2.6 的四种变换） */
/**
 * 由定义（kind + 字面值 + 参数父对象的几何）复合出仿射矩阵。
 * 导出给 `io/gsb/payload.ts` 填 8.4 的 `matrix` **缓存字段**：缓存必须与求值同源，
 * 否则同一个对象会存在两套矩阵口径（ARCHITECTURE 第 7.5 节）。
 */
export function transformMatrix(t: TransformParams, args: readonly Geometry[]): Result<Mat2x3> {
  switch (t.kind) {
    case 'translate': {
      if (args.length === 0) {
        if (!Number.isFinite(t.dx) || !Number.isFinite(t.dy)) return err('numeric', { why: 'translate_value' });
        return ok(translation({ x: t.dx, y: t.dy }));
      }
      if (args.length !== 1) return err('invalid_input', { why: 'translate_args', n: args.length });
      const v = args[0]!;
      // 「按向量对象」只认向量：线段的两端点在几何上同形，但把它当位移用是构造口径的越权猜测
      if (v.kind !== 'vector') return err('unsupported', { expected: 'vector', got: v.kind });
      return ok(translation(fromTo(v.a, v.b)));
    }
    case 'rotate': {
      const op = centeredOperands(args, t.value, t.center, 'rotate');
      if (!op.ok) return op;
      const { value: rad, center } = op.value;
      if (!Number.isFinite(rad) || !Number.isFinite(center.x) || !Number.isFinite(center.y)) {
        return err('numeric', { why: 'rotate_operand' });
      }
      return ok(rotateAbout(center, rad));
    }
    case 'dilate': {
      const op = centeredOperands(args, t.value, t.center, 'dilate');
      if (!op.ok) return op;
      const { center } = op.value;
      const k = checkRatio(op.value.value);
      if (!k.ok) return k;
      if (!Number.isFinite(center.x) || !Number.isFinite(center.y)) {
        return err('numeric', { why: 'dilate_center' });
      }
      return ok(dilateAbout(center, k.value));
    }
    case 'reflect': {
      if (args.length !== 1) return err('invalid_input', { why: 'reflect_args', n: args.length });
      return mirrorMatrix(args[0]!);
    }
  }
}

/** 降采样：容差取曲线自身尺度的比例（相对判据），上限交给 simplifyTo 兜底 */
function simplifyCurve(pts: Vec2[]): Vec2[] {
  const scale = cloudScale(pts);
  if (scale <= 0) return [pts[0]!, pts[pts.length - 1]!];
  return simplifyTo(pts, scale * LOCUS_RDP_RATIO, MAX_LOCUS_POINTS, LOCUS_RDP_ROUNDS);
}

/**
 * 采样区间与段数（2.7「采样驱动参数」）。
 * 显式给定优先，否则取宿主路径的整个定义域；无界宿主（射线/直线）没有自然区间，
 * 必须两端都给，否则报 invalid_input 而不是自己编一个长度。
 */
function sampleInterval(
  host: Geometry,
  p: LocusParams
): Result<{ readonly from: number; readonly to: number; readonly n: number }> {
  const d = domainOf(host);
  if (d === null) return err('unsupported', { why: 'host_not_a_path', kind: host.kind });
  const count = p.sampleCount;
  if (!Number.isInteger(count) || count < 1) return err('invalid_input', { why: 'locus_sample_count', sampleCount: count });
  if (count > MAX_LOCUS_SAMPLES) return err('limit_exceeded', { why: 'locus_sample_count', sampleCount: count, max: MAX_LOCUS_SAMPLES });
  let from = p.tMin ?? d.min;
  let to = p.tMax ?? d.max;
  if (!Number.isFinite(from) || !Number.isFinite(to)) {
    return err('invalid_input', { why: 'locus_domain_unbounded', kind: host.kind, from, to });
  }
  if (from > to) {
    const swap = from;
    from = to;
    to = swap;
  }
  if (!d.wrap) {
    // 越界部分夹回宿主定义域（用户把区间填宽是常态），夹完塌成一个点才是真的无解
    from = Math.min(d.max, Math.max(d.min, from));
    to = Math.min(d.max, Math.max(d.min, to));
    if (to <= from) return err('out_of_domain', { from, to, min: d.min, max: d.max, kind: host.kind });
  }
  return ok({ from, to, n: count });
}

/**
 * 轨迹求值（2.7 / 验收 3）。
 *
 * 与其他求值器不同，它不是「父对象几何的纯函数」而是**依赖图 + params 的纯函数**：
 * 要沿被追踪对象的来路，把驱动点换成一个个采样位置重新走一遍（ctx.graph 提供这条通道，
 * 只读、不写回场景）。纯函数性质没有变，因此 3.3「恢复后与从零重算逐位一致」依旧成立。
 *
 * 采样失败（比如某一处圆退化）只丢掉那一个采样点，而不是让整条轨迹作废；
 * 全部采样都失败时才报错，并给出第一个失败原因——属性面板因此能说清是「相离」还是「半径为零」。
 */
function locus(ctx: EvalContext): Result<Geometry> {
  const p = pick(ctx.params, ObjType.LOCUS);
  if (!p.ok) return p;
  const { graph, env } = ctx;
  // 采样要按 id 重走来路；直接调 evaluate 的单测没有图，只能报结构非法
  if (graph === null) return err('invalid_input', { why: 'sample_graph_required' });
  const driverId = env.ids[0];
  const tracedId = env.ids[1];
  if (driverId === undefined) return missingParent(0);
  if (tracedId === undefined) return missingParent(1);
  const driver = graph.node(driverId);
  if (driver === undefined) return err('missing_parent', { id: driverId });
  if (driver.params.type !== ObjType.POINT_ON_PATH) {
    return err('invalid_input', { why: 'locus_driver_not_on_path', type: driver.params.type });
  }
  const hostId = driver.parents[0];
  if (hostId === undefined) return missingParent(0);
  const hostNode = graph.node(hostId);
  if (hostNode === undefined) return err('missing_parent', { id: hostId });
  if (hostNode.geometry === null) return err('upstream_invalid', { id: hostId, why: 'no_geometry' });
  // 宿主是驱动点的父对象，依赖图无环 ⇒ 宿主必然不随驱动点变化，采样区间的语义才是稳定的
  if (!graph.dependsOn(tracedId, driverId)) return err('invalid_input', { why: 'locus_traced_independent' });
  const tracedKind = ctx.parents[1]?.kind;
  if (tracedKind === undefined) return missingParent(1);
  // 内核目前只画得出点的轨迹与圆族的并集边界；线/多边形轨迹属 M4 之后的扩展
  if (tracedKind !== 'point' && tracedKind !== 'circle') {
    return err('unsupported', { why: 'locus_traced_kind', kind: tracedKind });
  }
  const iv = sampleInterval(hostNode.geometry, p.value);
  if (!iv.ok) return iv;

  const overrides = new Map<number, Override>();
  const pts: Vec2[] = [];
  const family: CircleSample[] = [];
  let firstError: Degenerate | null = null;
  for (let i = 0; i <= iv.value.n; i++) {
    const t = iv.value.from + ((iv.value.to - iv.value.from) * i) / iv.value.n;
    overrides.set(driverId, { kind: 'params', params: { type: ObjType.POINT_ON_PATH, value: { t } } });
    const r = graph.evalVirtual([tracedId], overrides).get(tracedId);
    if (r === undefined) {
      firstError ??= { reason: 'invalid_input', detail: { why: 'sample_target_missing', id: tracedId } };
    } else if (!r.ok) {
      firstError ??= r.error;
    } else if (r.value.kind === 'point') {
      pts.push(r.value.p);
    } else if (r.value.kind === 'circle') {
      family.push({ center: r.value.center, r: r.value.r });
    } else {
      firstError ??= { reason: 'unsupported', detail: { why: 'locus_traced_kind_changes', kind: r.value.kind } };
    }
  }

  const curves: Vec2[][] = [];
  if (pts.length > 0) curves.push(simplifyCurve(pts));
  for (const c of circleFamilyCurves(family, LOCUS_CIRCLE_POINTS)) curves.push(simplifyCurve(c));
  const kept = curves.filter((c) => c.length >= 2);
  if (kept.length === 0) {
    return firstError === null
      ? err('invalid_input', { why: 'locus_no_valid_sample' })
      : err(firstError.reason, firstError.detail);
  }
  return ok({ kind: 'locus', curves: kept });
}

/* ------------------------------------------------------------ 坐标系与函数图像 */

/** 数学坐标 → 世界坐标：world = origin + unit · R(rotation) · (x, y) */
function coordToWorld(c: CoordGeom, x: number, y: number): Vec2 {
  const cos = Math.cos(c.rotation);
  const sin = Math.sin(c.rotation);
  const sx = c.unit * x;
  const sy = c.unit * y;
  return { x: c.origin.x + sx * cos - sy * sin, y: c.origin.y + sx * sin + sy * cos };
}

/**
 * 坐标系求值：payload 原样成为几何，只做合法性检查。
 * `bounded` 的范围在求值期就要求有序——渲染层据此决定轴与网格画到哪儿，
 * 让坏范围在对象层变成 invalid，比在渲染层静默画一条反向的轴容易诊断。
 */
function coordSystem(ctx: EvalContext): Result<Geometry> {
  const p = pick(ctx.params, ObjType.COORD_SYSTEM);
  if (!p.ok) return p;
  const v = p.value;
  if (!Number.isFinite(v.unit) || v.unit <= 0) return err('invalid_input', { why: 'coord_unit', unit: v.unit });
  if (!Number.isFinite(v.rotation)) return err('numeric', { why: 'coord_rotation', rotation: v.rotation });
  if (!Number.isFinite(v.gridStep) || v.gridStep <= 0) return err('invalid_input', { why: 'coord_grid_step', step: v.gridStep });
  if (![v.xMin, v.xMax, v.yMin, v.yMax].every(Number.isFinite)) return err('numeric', { why: 'coord_range' });
  if (!(v.xMin < v.xMax) || !(v.yMin < v.yMax)) return err('invalid_input', { why: 'coord_range_ordered', xMin: v.xMin, xMax: v.xMax, yMin: v.yMin, yMax: v.yMax });
  return ok({ kind: 'coord', ...v });
}

/**
 * SVG 图片：payload 里的源文本 + 放置矩形直接变成 ImageGeom。
 * 转成 data URL 放在几何里而不是渲染层，是为了让画布、SVG 导出与 PNG 重放共用同一个来源；
 * 真正的解码与缓存由 `shell/images.ts` 负责（求值器保持同步）。
 */
function svgImage(ctx: EvalContext): Result<Geometry> {
  const p = pick(ctx.params, ObjType.SVG_IMAGE);
  if (!p.ok) return p;
  const v = p.value;
  if (v.svg.trim().length === 0) return err('invalid_input', { why: 'svg_image_empty' });
  if (![v.x, v.y, v.width, v.height].every(Number.isFinite)) return err('numeric', { why: 'svg_image_rect' });
  if (!(v.width > 0) || !(v.height > 0)) {
    return err('invalid_input', { why: 'svg_image_size', width: v.width, height: v.height });
  }
  const hw = v.width / 2;
  const hh = v.height / 2;
  return ok({
    kind: 'image',
    quad: [
      { x: v.x - hw, y: v.y - hh },
      { x: v.x + hw, y: v.y - hh },
      { x: v.x + hw, y: v.y + hh },
      { x: v.x - hw, y: v.y + hh }
    ],
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(v.svg)}`
  });
}

/**
 * 函数图像 y = f(x)：在 [xMin, xMax] 上等距采样，逐点求值后拼成折线。
 * 采样失败（NaN、定义域外）处断开而不是让整条曲线作废——这与 LOCUS 的「丢掉坏样本」同一口径。
 * 父对象存在时必须是坐标系：函数图像按那个坐标系的单位与原点落进世界坐标；没有父对象时按 1:1 画。
 */
function functionGraph(ctx: EvalContext): Result<Geometry> {
  const p = pick(ctx.params, ObjType.FUNCTION);
  if (!p.ok) return p;
  const v = p.value;
  if (!Number.isFinite(v.xMin) || !Number.isFinite(v.xMax)) return err('numeric', { why: 'function_range', xMin: v.xMin, xMax: v.xMax });
  if (!(v.xMin < v.xMax)) return err('invalid_input', { why: 'function_range_ordered', xMin: v.xMin, xMax: v.xMax });
  const n = v.sampleCount;
  if (!Number.isInteger(n) || n < 1) return err('invalid_input', { why: 'function_sample_count', sampleCount: n });
  if (n > MAX_FUNCTION_SAMPLES) return err('limit_exceeded', { why: 'function_sample_count', sampleCount: n, max: MAX_FUNCTION_SAMPLES });
  if (v.expr.length === 0) return err('invalid_input', { why: 'function_empty_expr' });

  const host = ctx.parents[0];
  if (host !== undefined && host.kind !== 'coord') {
    return err('unsupported', { expected: 'coord', got: host.kind });
  }
  const coord = host?.kind === 'coord' ? host : null;

  const curves: Vec2[][] = [];
  let current: Vec2[] = [];
  let firstError: Degenerate | null = null;
  const flush = (): void => {
    if (current.length >= 2) curves.push(simplifyCurve(current));
    current = [];
  };
  for (let i = 0; i <= n; i++) {
    const x = v.xMin + ((v.xMax - v.xMin) * i) / n;
    const y = evalFunctionAt(v.expr, x);
    if (!y.ok) {
      firstError ??= y.error;
      flush();
      continue;
    }
    // 极端值当作不连续（tan 的渐近线附近）：连上去会得到一条横扫全屏的竖线
    if (!Number.isFinite(y.value) || Math.abs(y.value) > 1e7) {
      flush();
      continue;
    }
    current.push(coord === null ? { x, y: y.value } : coordToWorld(coord, x, y.value));
  }
  flush();
  if (curves.length === 0) {
    return firstError === null
      ? err('invalid_input', { why: 'function_no_valid_sample' })
      : err(firstError.reason, firstError.detail);
  }
  return ok({ kind: 'locus', curves });
}

/** 深度：常数或取自父对象里的最后一个 PARAMETER（2.7「深度为常数或由参数对象控制」） */function iterationDepth(ctx: EvalContext, p: IterationParams): Result<number> {
  let raw: number;
  if (p.depthSource === 0) {
    raw = p.depth;
  } else {
    const i = ctx.env.ids.indexOf(p.depthSource);
    if (i < 0) return err('missing_parent', { id: p.depthSource, why: 'depth_source_not_parent' });
    if (i !== ctx.env.ids.length - 1) return err('invalid_input', { why: 'iteration_depth_not_last_parent', id: p.depthSource });
    if (ctx.env.types[i] !== ObjType.PARAMETER) {
      return err('invalid_input', { why: 'iteration_depth_source_role', id: p.depthSource, got: ctx.env.types[i] });
    }
    const g = ctx.parents[i];
    if (g === undefined) return err('missing_parent', { id: p.depthSource });
    const v = scalarMeasure(g);
    if (!v.ok) return v;
    raw = v.value;
  }
  if (!Number.isInteger(raw) || raw < 1) return err('invalid_input', { why: 'iteration_depth', depth: raw });
  if (raw > MAX_ITER_DEPTH) return err('limit_exceeded', { why: 'iteration_depth', depth: raw, max: MAX_ITER_DEPTH });
  return ok(raw);
}

/**
 * 迭代求值（2.7 / 验收 4）。
 *
 * parents 布局固定为 `[初象 × n, 映象 × n, 深度参数?]`，两个集合按**下标一一对应**：
 * 下一级的初象就是上一级的映象，所以集合不等长时映射无法自反馈（sets_unbalanced），
 * 而 8.4 的 image_count 在这套布局里是冗余字段（M3 读入时校验它等于 initial_count）。
 *
 * 每一级把上一级映象点的位置覆写回初象点，再沿依赖图重走一遍映象的来路
 * （ctx.graph 的只读通道，与轨迹共用）。因此迭代同样是「依赖图 + params 的纯函数」，
 * 3.3 的逐位一致判据不受影响。
 *
 * 某一级算不出来（比如中点链退化成重合点）就**停在那一级**，已展开的级照常输出——
 * 这与「无效对象冻结上一次几何」是两件事：这里是映射自然终止，不是失败。
 * 唯一例外是第一级就失败：那说明映射本身走不通，报错误而不是给出一个只有一级的迭代。
 */
function iteration(ctx: EvalContext): Result<Geometry> {
  const p = pick(ctx.params, ObjType.ITERATION);
  if (!p.ok) return p;
  const { graph, env } = ctx;
  if (graph === null) return err('invalid_input', { why: 'sample_graph_required' });
  const depth = iterationDepth(ctx, p.value);
  if (!depth.ok) return depth;

  const ids = env.ids;
  const n = p.value.initialCount;
  if (!Number.isInteger(n) || n < 1) return err('invalid_input', { why: 'iteration_initial_count', initialCount: n });
  const tail = ids.length - n - (p.value.depthSource === 0 ? 0 : 1);
  if (tail !== n) return err('invalid_input', { why: 'iteration_sets_unbalanced', initialCount: n, imageCount: tail });
  const initials = ids.slice(0, n);
  const images = ids.slice(n, n + n);
  if (new Set(initials).size !== initials.length || new Set(images).size !== images.length) {
    return err('invalid_input', { why: 'iteration_duplicate_object' });
  }
  if (depth.value * n > MAX_ITER_OBJECTS) {
    return err('limit_exceeded', { why: 'iteration_expanded', depth: depth.value, perLevel: n, max: MAX_ITER_OBJECTS });
  }

  for (const id of initials) {
    const node = graph.node(id);
    if (node === undefined) return err('missing_parent', { id });
    // 覆写只认「位置决定一切」的点：多边形/线段的迭代靠迭代它的顶点实现
    if (node.params.type !== ObjType.FREE_POINT && node.params.type !== ObjType.POINT_ON_PATH) {
      return err('invalid_input', { why: 'iteration_initial_not_positionable', id, type: node.params.type });
    }
  }
  const first: Geometry[] = [];
  for (let i = 0; i < n; i++) {
    const g = ctx.parents[n + i];
    if (g === undefined) return missingParent(n + i);
    if (g.kind !== 'point') return err('unsupported', { why: 'iteration_image_not_point', id: images[i], kind: g.kind });
    first.push(g);
  }
  // 初象没参与任何映象的构造：每一级都长一样，多半是把映象接错了对象
  const feeds = images.some((img) => initials.some((init) => graph.dependsOn(img, init)));
  if (!feeds) return err('invalid_input', { why: 'iteration_initial_unused' });

  const levels: Geometry[][] = [first];
  const overrides = new Map<number, Override>();
  let fail: Degenerate | null = null;
  for (let k = 1; k < depth.value; k++) {
    const prev = levels[levels.length - 1]!;
    for (let i = 0; i < n; i++) overrides.set(initials[i]!, { kind: 'pos', p: (prev[i] as PointGeom).p });
    const virtual = graph.evalVirtual(images, overrides);
    const next: Geometry[] = [];
    fail = null;
    for (const id of images) {
      const r = virtual.get(id);
      if (r === undefined) fail = { reason: 'invalid_input', detail: { why: 'sample_target_missing', id } };
      else if (!r.ok) fail = r.error;
      else if (r.value.kind !== 'point') fail = { reason: 'unsupported', detail: { why: 'iteration_image_kind_changes', id, kind: r.value.kind } };
      else next.push(r.value);
    }
    if (fail !== null) break;
    levels.push(next);
  }
  if (fail !== null && levels.length === 1) return err(fail.reason, fail.detail);
  return ok({ kind: 'iteration', levels });
}

export const EVALUATORS: Partial<Record<ObjType, Evaluator>> = {
  [ObjType.FREE_POINT]: (ctx) => {
    const p = pick(ctx.params, ObjType.FREE_POINT);
    if (!p.ok) return p;
    return pt({ x: p.value.x, y: p.value.y }, 'free_point');
  },

  [ObjType.POINT_ON_PATH]: (ctx) => {
    const host = ctx.parents[0];
    if (host === undefined) return missingParent(0);
    const domain = domainOf(host);
    if (domain === null) return err('unsupported', { why: 'host_not_a_path', kind: host.kind });
    const p = pick(ctx.params, ObjType.POINT_ON_PATH);
    if (!p.ok) return p;
    const t = p.value.t;
    if (!domain.wrap && (t < domain.min || t > domain.max)) {
      return err('out_of_domain', { t, min: domain.min, max: domain.max, kind: host.kind });
    }
    return pt(pointAt(host, t), 'point_on_path');
  },

  [ObjType.INTERSECTION]: (ctx) => {
    const g1 = ctx.parents[0];
    const g2 = ctx.parents[1];
    if (g1 === undefined) return missingParent(0);
    if (g2 === undefined) return missingParent(1);
    const hits = intersect(g1, g2);
    if (!hits.ok) return err(hits.error.reason, { ...hits.error.detail, pair: [g1.kind, g2.kind] });
    const branch = pick(ctx.params, ObjType.INTERSECTION);
    if (!branch.ok) return branch;
    const i = branch.value.branch;
    // 分支数变少时不自动降级到最近的解：那会让交点在退化边缘跳变（见 3.3）
    if (i < 0 || i >= hits.value.length) {
      return err('no_intersection', { why: 'branch_vanished', branch: i, available: hits.value.length });
    }
    return pt(hits.value[i]!.p, 'intersection');
  },

  [ObjType.MIDPOINT]: (ctx) => {
    const first = ctx.parents[0];
    if (first === undefined) return missingParent(0);
    let a: Vec2;
    let b: Vec2;
    if (isLineish(first)) {
      a = first.a;
      b = first.b;
    } else {
      const p1 = asPoint(ctx.parents, 0);
      const p2 = asPoint(ctx.parents, 1);
      if (!p1.ok) return p1;
      if (!p2.ok) return p2;
      a = p1.value;
      b = p2.value;
    }
    return pt({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, 'midpoint');
  },

  [ObjType.PERP_FOOT]: (ctx) => {
    const p = asPoint(ctx.parents, 0);
    const host = hostLineish(ctx.parents, 1);
    if (!p.ok) return p;
    if (!host.ok) return host;
    const t = footParam(host.value.a, host.value.b, p.value);
    if (!t.ok) return t;
    const domain = domainOf(host.value);
    if (domain === null) return err('unsupported', { kind: host.value.kind });
    if (!domain.wrap && (t.value < domain.min || t.value > domain.max)) {
      return err('out_of_domain', { t: t.value, kind: host.value.kind, min: domain.min, max: domain.max });
    }
    return pt(pointAt(host.value, t.value), 'perp_foot');
  },

  /**
   * 截取点：从宿主线类的起点出发，沿它的方向量出「来源长度」——AD = BC。
   * 来源长度有四种给法，parents[1] 的几何决定是哪一种：
   * 线段 / 向量（|ab|）、弧（弧长）、单值长度度量、两个点（parents[1..2] 的距离）。
   */
  [ObjType.CUT_POINT]: (ctx) => {
    const host = hostLineish(ctx.parents, 0);
    if (!host.ok) return host;
    const dir = unitDir(host.value);
    if (!dir.ok) return dir;
    const length = cutLengthOf(ctx);
    if (!length.ok) return length;
    return pt(
      { x: host.value.a.x + dir.value.x * length.value, y: host.value.a.y + dir.value.y * length.value },
      'cut_point'
    );
  },

  /**
   * 作一个角等于已知角：parents = [B, C, D, 目标线类]，已知角是 ∠BCD（顶点 C）。
   * 输出以目标线类起点 A 为端点、与目标方向成 ±∠BCD 的射线；`branch` 决定落在哪一侧。
   */
  [ObjType.EQUAL_ANGLE_RAY]: (ctx) => {
    const b = asPoint(ctx.parents, 0);
    const c = asPoint(ctx.parents, 1);
    const d = asPoint(ctx.parents, 2);
    const host = hostLineish(ctx.parents, 3);
    if (!b.ok) return b;
    if (!c.ok) return c;
    if (!d.ok) return d;
    if (!host.ok) return host;
    const theta = angleAtVertex(b.value, c.value, d.value);
    if (!theta.ok) return theta;
    const dir = unitDir(host.value);
    if (!dir.ok) return dir;
    const branch = pick(ctx.params, ObjType.EQUAL_ANGLE_RAY);
    if (!branch.ok) return branch;
    const side = branch.value.branch === 0 ? 1 : -1;
    const out = fromAngle(angleOf(dir.value) + side * theta.value);
    return ok({ kind: 'ray', a: host.value.a, b: { x: host.value.a.x + out.x, y: host.value.a.y + out.y } });
  },

  /**
   * 线段 n 等分点：parents = [线段]，payload {n,k}，返回 a + (b−a)·k/n。
   * n 与 k 都是对象身份的一部分：文件里越界就明确报错，不悄悄取模（同一个 k 不能画在别的位置）。
   */
  [ObjType.DIVIDE_POINT]: (ctx) => {
    const host = ctx.parents[0];
    if (host === undefined) return missingParent(0);
    if (host.kind !== 'segment') return err('unsupported', { expected: 'segment', got: host.kind });
    const p = pick(ctx.params, ObjType.DIVIDE_POINT);
    if (!p.ok) return p;
    const { n, k } = p.value;
    if (!Number.isInteger(n) || n < 2) return err('invalid_input', { why: 'divide_n', n });
    if (!Number.isInteger(k) || k < 1 || k >= n) return err('invalid_input', { why: 'divide_k', k, n });
    const t = k / n;
    return pt(
      { x: host.a.x + (host.b.x - host.a.x) * t, y: host.a.y + (host.b.y - host.a.y) * t },
      'divide_point'
    );
  },

  /**
   * 角 n 等分射线：parents = [A, 顶点 B, C]，从 BA 向 BC 方向扫过 ∠ABC 的 k/n 处。
   * `branch` 与「作等角」同一口径：0 / 1 各取一侧，重算时不会左右跳。
   */
  [ObjType.DIVIDE_RAY]: (ctx) => {
    const a = asPoint(ctx.parents, 0);
    const vertex = asPoint(ctx.parents, 1);
    const c = asPoint(ctx.parents, 2);
    if (!a.ok) return a;
    if (!vertex.ok) return vertex;
    if (!c.ok) return c;
    const theta = angleAtVertex(a.value, vertex.value, c.value);
    if (!theta.ok) return theta;
    const p = pick(ctx.params, ObjType.DIVIDE_RAY);
    if (!p.ok) return p;
    const { n, k, branch } = p.value;
    if (!Number.isInteger(n) || n < 2) return err('invalid_input', { why: 'divide_n', n });
    if (!Number.isInteger(k) || k < 1 || k >= n) return err('invalid_input', { why: 'divide_k', k, n });
    const u = unit(fromTo(vertex.value, a.value));
    const v = unit(fromTo(vertex.value, c.value));
    if ((u.x === 0 && u.y === 0) || (v.x === 0 && v.y === 0)) return err('coincident', { why: 'vertex_equals_side' });
    const side = branch === 0 ? 1 : -1;
    const out = fromAngle(angleOf(u) + side * theta.value * (k / n));
    return ok({ kind: 'ray', a: vertex.value, b: { x: vertex.value.x + out.x, y: vertex.value.y + out.y } });
  },

  /* ---- 专业构造模块：三角形的心与等角共轭族。几何公式全在 geometry/triangle.ts，这里只取父点 ---- */
  [ObjType.SYMMEDIAN_POINT]: trianglePointEvaluator(symmedianPoint, 'symmedian_point'),
  [ObjType.ORTHOCENTER]: trianglePointEvaluator(orthocenter, 'orthocenter'),
  [ObjType.INCENTER]: trianglePointEvaluator(incenter, 'incenter'),
  [ObjType.CIRCUMCENTER]: trianglePointEvaluator(circumcenter, 'circumcenter'),
  [ObjType.ISOGONAL_CONJUGATE]: (ctx) => {
    const a = asPoint(ctx.parents, 0);
    const b = asPoint(ctx.parents, 1);
    const c = asPoint(ctx.parents, 2);
    const p = asPoint(ctx.parents, 3);
    if (!a.ok) return a;
    if (!b.ok) return b;
    if (!c.ok) return c;
    if (!p.ok) return p;
    const q = isogonalConjugate(a.value, b.value, c.value, p.value);
    return q.ok ? pt(q.value, 'isogonal_conjugate') : q;
  },

  /* ---- M8 预设工具扩展：近代欧式几何 / 竞赛构型。几何公式全在 geometry/advanced.ts ---- */
  [ObjType.CENTROID]: advancedPointEvaluator(3, centroid, pointGeom),
  [ObjType.EXCENTER]: advancedPointEvaluator(3, excenter, pointGeom),
  [ObjType.GERGONNE_POINT]: advancedPointEvaluator(3, gergonnePoint, pointGeom),
  [ObjType.NAGEL_POINT]: advancedPointEvaluator(3, nagelPoint, pointGeom),
  [ObjType.HARMONIC_CONJUGATE]: advancedPointEvaluator(3, harmonicConjugate, pointGeom),
  [ObjType.INVERSE_POINT]: advancedPointEvaluator(3, inversePoint, pointGeom),
  [ObjType.SPIRAL_CENTER]: advancedPointEvaluator(4, spiralCenter, pointGeom),
  [ObjType.CIRCUMCIRCLE]: advancedPointEvaluator(3, circumcircleOf, circleGeom),
  [ObjType.INCIRCLE]: advancedPointEvaluator(3, incircleOf, circleGeom),
  [ObjType.NINE_POINT_CIRCLE]: advancedPointEvaluator(3, ninePointCircle, circleGeom),
  [ObjType.EULER_LINE]: advancedPointEvaluator(3, eulerLine, lineGeom),
  [ObjType.SIMSON_LINE]: advancedPointEvaluator(4, simsonLine, lineGeom),
  [ObjType.RADICAL_AXIS]: (ctx) => {
    const c1 = asCircle(ctx.parents, 0);
    const c2 = asCircle(ctx.parents, 1);
    if (!c1.ok) return c1;
    if (!c2.ok) return c2;
    const l = radicalAxis(c1.value, c2.value);
    return l.ok ? ok(lineGeom(l.value)) : l;
  },
  [ObjType.POLAR_LINE]: (ctx) => {
    const c = asCircle(ctx.parents, 0);
    const p = asPoint(ctx.parents, 1);
    if (!c.ok) return c;
    if (!p.ok) return p;
    const l = polarLine(c.value, p.value);
    return l.ok ? ok(lineGeom(l.value)) : l;
  },
  [ObjType.TANGENT_LINE]: (ctx) => {
    const p = asPoint(ctx.parents, 0);
    const c = asCircle(ctx.parents, 1);
    if (!p.ok) return p;
    if (!c.ok) return c;
    const prm = pick(ctx.params, ObjType.TANGENT_LINE);
    if (!prm.ok) return prm;
    const lines = tangentLinesFromPoint(c.value, p.value);
    if (!lines.ok) return lines;
    const one = lines.value[prm.value.branch ?? 0];
    return one === undefined ? err('no_intersection', { why: 'tangent_branch_out_of_range' }) : ok(lineGeom(one));
  },
  [ObjType.COMMON_TANGENT]: (ctx) => {
    const c1 = asCircle(ctx.parents, 0);
    const c2 = asCircle(ctx.parents, 1);
    if (!c1.ok) return c1;
    if (!c2.ok) return c2;
    const prm = pick(ctx.params, ObjType.COMMON_TANGENT);
    if (!prm.ok) return prm;
    const lines = commonTangentLines(c1.value, c2.value);
    if (!lines.ok) return lines;
    const one = lines.value[prm.value.branch ?? 0];
    return one === undefined ? err('no_intersection', { why: 'common_tangent_branch_out_of_range' }) : ok(lineGeom(one));
  },

  /* ---- M8b：旁切圆与 Brocard 点。同样只做「取父点 → 调公式 → 包 Geometry」 ---- */
  [ObjType.EXCIRCLE]: advancedPointEvaluator(3, excircle, circleGeom),
  [ObjType.BROCARD_FIRST]: advancedPointEvaluator(3, brocardFirst, pointGeom),
  [ObjType.BROCARD_SECOND]: advancedPointEvaluator(3, brocardSecond, pointGeom),

  [ObjType.SEGMENT]: evalLineish('segment'),
  [ObjType.RAY]: evalLineish('ray'),
  [ObjType.LINE]: evalLineish('line'),
  [ObjType.VECTOR]: evalLineish('vector'),

  [ObjType.PERPENDICULAR]: (ctx) => {
    const p = asPoint(ctx.parents, 0);
    const host = hostLineish(ctx.parents, 1);
    if (!p.ok) return p;
    if (!host.ok) return host;
    const dir = unitDir(host.value);
    return dir.ok ? ok(throughWithDir(p.value, { x: -dir.value.y, y: dir.value.x })) : dir;
  },

  [ObjType.PARALLEL]: (ctx) => {
    const p = asPoint(ctx.parents, 0);
    const host = hostLineish(ctx.parents, 1);
    if (!p.ok) return p;
    if (!host.ok) return host;
    const dir = unitDir(host.value);
    return dir.ok ? ok(throughWithDir(p.value, dir.value)) : dir;
  },

  [ObjType.ANGLE_BISECTOR]: (ctx) => {
    const p = pick(ctx.params, ObjType.ANGLE_BISECTOR);
    if (!p.ok) return p;
    const g1 = ctx.parents[0];
    const g2 = ctx.parents[1];
    const g3 = ctx.parents[2];
    if (g1 !== undefined && g2 !== undefined && g3 === undefined && isLineish(g1) && isLineish(g2)) {
      // 两线形式（2.3）：两条互相垂直的平分线，选哪一条由 payload 尾部追加的 branch 决定（第 7.1 节）。
      // 交点取 intersect 的规范化第一个解；两条线的单位方向之和 / 之差给出两支，彼此垂直。
      const d1 = unitDir(g1);
      if (!d1.ok) return d1;
      const d2 = unitDir(g2);
      if (!d2.ok) return d2;
      const branch = p.value.branch ?? 0;
      // 越界即拒，不夹取：branch 是「选了哪一支」的定义，取模会让 2 悄悄变成 0
      if (branch !== 0 && branch !== 1) return err('invalid_input', { why: 'bisector_branch', branch });
      const sum: Vec2 = branch === 0
        ? { x: d1.value.x + d2.value.x, y: d1.value.y + d2.value.y }
        : { x: d1.value.x - d2.value.x, y: d1.value.y - d2.value.y };
      if (lenSq(sum) <= REL_EPS * REL_EPS) return err('coincident', { why: 'parallel_lines' });
      const hits = intersect(g1, g2);
      if (!hits.ok) return hits;
      const hit = hits.value[0];
      if (hit === undefined) return err('no_intersection', { why: 'two_lines' });
      return ok(throughWithDir(hit.p, unit(sum)));
    }
    // 三点形式只有一条内角平分线，branch 对它没有意义（旧文件 branch=0 的行为不变）
    const p1 = asPoint(ctx.parents, 0);
    const vertex = asPoint(ctx.parents, 1);
    const p3 = asPoint(ctx.parents, 2);
    if (!p1.ok) return p1;
    if (!vertex.ok) return vertex;
    if (!p3.ok) return p3;
    const u = unit(sub(p1.value, vertex.value));
    const v = unit(sub(p3.value, vertex.value));
    if ((u.x === 0 && u.y === 0) || (v.x === 0 && v.y === 0)) return err('coincident', { why: 'vertex_equals_side' });
    const sum: Vec2 = { x: u.x + v.x, y: u.y + v.y };
    // |u+v| = 2cos(θ/2)：无量纲量，趋于 0 即平角，平分线方向病态
    if (lenSq(sum) <= REL_EPS * REL_EPS) return err('collinear', { why: 'straight_angle' });
    return ok(throughWithDir(vertex.value, unit(sum)));
  },

  /** 陪位中线：过顶点 A 的无限直线，方向由 BP:PC = AB²:AC² 的分点给出（geometry/triangle.ts） */
  [ObjType.SYMMEDIAN]: (ctx) => {
    const a = asPoint(ctx.parents, 0);
    const b = asPoint(ctx.parents, 1);
    const c = asPoint(ctx.parents, 2);
    if (!a.ok) return a;
    if (!b.ok) return b;
    if (!c.ok) return c;
    const d = symmedianDir(a.value, b.value, c.value);
    return d.ok ? ok(throughWithDir(a.value, d.value)) : d;
  },

  [ObjType.CIRCLE_CP]: (ctx) => {
    const center = asPoint(ctx.parents, 0);
    const on = asPoint(ctx.parents, 1);
    if (!center.ok) return center;
    if (!on.ok) return on;
    const r = dist(center.value, on.value);
    const scale = Math.max(Math.abs(center.value.x), Math.abs(center.value.y), Math.abs(r));
    if (r <= REL_EPS * scale) return err('zero_radius', { r });
    return ok({ kind: 'circle', center: center.value, r });
  },

  [ObjType.CIRCLE_CR]: (ctx) => {
    const center = asPoint(ctx.parents, 0);
    const src = ctx.parents[1];
    if (!center.ok) return center;
    if (src === undefined) return missingParent(1);
    const r = radiusFrom(src, center.value);
    if (!r.ok) return r;
    const scale = Math.max(Math.abs(center.value.x), Math.abs(center.value.y), Math.abs(r.value));
    if (r.value <= REL_EPS * scale) return err('zero_radius', { r: r.value });
    return ok({ kind: 'circle', center: center.value, r: r.value });
  },

  [ObjType.CIRCLE_3P]: (ctx) => {
    const p1 = asPoint(ctx.parents, 0);
    const p2 = asPoint(ctx.parents, 1);
    const p3 = asPoint(ctx.parents, 2);
    if (!p1.ok) return p1;
    if (!p2.ok) return p2;
    if (!p3.ok) return p3;
    const c = circumCircle(p1.value, p2.value, p3.value);
    return c.ok ? ok({ kind: 'circle', center: c.value.center, r: c.value.r }) : c;
  },

  [ObjType.ARC_ON_CIRCLE]: (ctx) => {
    const host = ctx.parents[0];
    if (host === undefined) return missingParent(0);
    if (host.kind !== 'circle') return err('unsupported', { expected: 'circle', got: host.kind });
    const p = pick(ctx.params, ObjType.ARC_ON_CIRCLE);
    if (!p.ok) return p;
    const a0 = normalizeAngle(p.value.t0 * Math.PI * 2);
    const a1 = normalizeAngle(p.value.t1 * Math.PI * 2);
    return ok({ kind: 'arc', center: host.center, r: host.r, a0, a1 });
  },

  [ObjType.ARC_3P]: (ctx) => {
    const p1 = asPoint(ctx.parents, 0);
    const p2 = asPoint(ctx.parents, 1);
    const p3 = asPoint(ctx.parents, 2);
    if (!p1.ok) return p1;
    if (!p2.ok) return p2;
    if (!p3.ok) return p3;
    const c = circumCircle(p1.value, p2.value, p3.value);
    if (!c.ok) return c;
    const start = normalizeAngle(angleOf(sub(p1.value, c.value.center)));
    const end = normalizeAngle(angleOf(sub(p3.value, c.value.center)));
    const mid = angleOf(sub(p2.value, c.value.center));
    // 三点顺序决定弧的点集；内核统一用「逆时针从 a0 扫到 a1」表示，必要时交换首尾
    const forward = inSweep(mid, start, end);
    return ok({
      kind: 'arc',
      center: c.value.center,
      r: c.value.r,
      a0: forward ? start : end,
      a1: forward ? end : start
    });
  },

  [ObjType.POLYGON]: (ctx) => {
    const pts: Vec2[] = [];
    for (let i = 0; i < ctx.parents.length; i++) {
      const p = asPoint(ctx.parents, i);
      if (!p.ok) return p;
      pts.push(p.value);
    }
    // 2.4 要求 n ≥ 3。顶点重合/共线**不算**退化：鞋带公式与周长对这种输入仍有确定值（面积为 0），
    // 而拒绝会让拖动穿过共线位置时对象反复 invalid/valid 抖动。
    if (pts.length < 3) return err('invalid_input', { why: 'polygon_needs_3_vertices', n: pts.length });
    if (!pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return err('numeric', { why: 'polygon' });
    return ok({ kind: 'polygon', pts, closed: true });
  },

  [ObjType.POLYGON_INTERIOR]: (ctx) => echoBoundary(ctx, 'polygon'),
  [ObjType.CIRCLE_INTERIOR]: (ctx) => echoBoundary(ctx, 'circle'),
  [ObjType.SECTOR_INTERIOR]: (ctx) => echoBoundary(ctx, 'arc'),
  [ObjType.BOW_INTERIOR]: (ctx) => {
    const g = ctx.parents[0];
    if (g === undefined) return missingParent(0);
    if (g.kind !== 'arc') return err('unsupported', { expected: 'arc', got: g.kind });
    // 与扇形内部共用那一条弧，但边界是**弦**而不是两条半径：用 bow 标记让面积、周长、
    // 填充路径与命中区域四处分叉。求值器不原地改父几何（§4），因此新建一份只读形状。
    return ok({ kind: 'arc', center: g.center, r: g.r, a0: g.a0, a1: g.a1, bow: true });
  },

  [ObjType.MEASURE_LENGTH]: (ctx) => {
    const g = ctx.parents[0];
    if (g === undefined) return missingParent(0);
    const p = pick(ctx.params, ObjType.MEASURE_LENGTH);
    if (!p.ok) return p;
    let v: Result<number>;
    if (g.kind === 'segment' || g.kind === 'vector') v = distance(g.a, g.b);
    // 弧的「长度」只算曲线部分；封闭边界（含两条半径）是 MEASURE_PERIMETER 的口径
    else if (g.kind === 'arc') v = ok(arcLength(g));
    else if (g.kind === 'circle') return err('unsupported', { why: 'circle_use_perimeter' });
    else return err('unsupported', { why: 'length_needs_finite_curve', got: g.kind });
    if (!v.ok) return v;
    return measureOf([v.value], formatNumber(v.value, p.value.decimals), p.value.anchor);
  },

  [ObjType.MEASURE_DISTANCE]: (ctx) => {
    const p1 = asPoint(ctx.parents, 0);
    const p2 = asPoint(ctx.parents, 1);
    if (!p1.ok) return p1;
    if (!p2.ok) return p2;
    const p = pick(ctx.params, ObjType.MEASURE_DISTANCE);
    if (!p.ok) return p;
    const d = distance(p1.value, p2.value);
    if (!d.ok) return d;
    return measureOf([d.value], formatNumber(d.value, p.value.decimals), p.value.anchor);
  },

  [ObjType.MEASURE_ANGLE]: (ctx) => {
    const g1 = ctx.parents[0];
    const g2 = ctx.parents[1];
    const g3 = ctx.parents[2];
    if (g1 === undefined) return missingParent(0);
    const p = pick(ctx.params, ObjType.MEASURE_ANGLE);
    if (!p.ok) return p;
    const { decimals, anchor, angleUnit, fullCircle } = p.value;
    // 单父且是弧：2.5 的「弧度」= 弧的圆心角（弧的扫角，整圆弧为 2π）
    if (g2 === undefined && g3 === undefined && g1.kind === 'arc') {
      const th = arcSweep(g1);
      return measureOf([th], formatAngle(th, angleUnit, decimals), anchor);
    }
    if (g2 !== undefined && g3 === undefined && isLineish(g1) && isLineish(g2)) {
      // 与两线角平分线同一个规范缺口（ARCHITECTURE.md 第 7.1 节）：两线交角有 4 个，
      // 不猜测选哪一个，否则拖动时文本会在补角间跳变。
      return err('unsupported', { why: 'two_line_angle_needs_branch' });
    }
    const first = asPoint(ctx.parents, 0);
    const vertex = asPoint(ctx.parents, 1);
    const p3 = asPoint(ctx.parents, 2);
    if (!first.ok) return first;
    if (!vertex.ok) return vertex;
    if (!p3.ok) return p3;
    const th = fullCircle
      ? ccwAngleAtVertex(first.value, vertex.value, p3.value)
      : angleAtVertex(first.value, vertex.value, p3.value);
    if (!th.ok) return th;
    return measureOf([th.value], formatAngle(th.value, angleUnit, decimals), anchor);
  },

  [ObjType.MEASURE_AREA]: (ctx) => {
    const g = ctx.parents[0];
    if (g === undefined) return missingParent(0);
    const p = pick(ctx.params, ObjType.MEASURE_AREA);
    if (!p.ok) return p;
    let v: Result<number>;
    // 面积取绝对值：顶点顺序（顺/逆时针）不该改变度量结果，符号只是鞋带公式的内部约定
    if (g.kind === 'polygon') v = ok(Math.abs(polygonSignedArea(g.pts)));
    else if (g.kind === 'circle') v = ok(circleArea(g.r));
    // 扇形（含整圆弧）面积 = ½r²θ；弓形面积 = ½r²(θ − sinθ)（第 7.4 节，按 bow 标记分叉）
    else if (g.kind === 'arc') v = ok(g.bow === true ? bowArea(g) : sectorArea(g));
    else return err('unsupported', { expected: 'polygon|circle|arc', got: g.kind });
    if (!v.ok) return v;
    return measureOf([v.value], formatNumber(v.value, p.value.decimals), p.value.anchor);
  },

  [ObjType.MEASURE_PERIMETER]: (ctx) => {
    const g = ctx.parents[0];
    if (g === undefined) return missingParent(0);
    const p = pick(ctx.params, ObjType.MEASURE_PERIMETER);
    if (!p.ok) return p;
    let v: number;
    if (g.kind === 'polygon') v = polygonPerimeter(g.pts);
    else if (g.kind === 'circle') v = circlePerimeter(g.r);
    // 弧的「周长」= 封闭扇形边界的长度（曲线 + 两条半径）；只算曲线是 MEASURE_LENGTH。
    // 弓形封闭边界 = 曲线 + 弦（第 7.4 节）。
    else if (g.kind === 'arc') v = g.bow === true ? bowPerimeter(g) : arcLength(g) + 2 * g.r;
    else return err('unsupported', { expected: 'polygon|circle|arc', got: g.kind });
    return measureOf([v], formatNumber(v, p.value.decimals), p.value.anchor);
  },

  [ObjType.MEASURE_COORD]: (ctx) => {
    const p1 = asPoint(ctx.parents, 0);
    if (!p1.ok) return p1;
    const p = pick(ctx.params, ObjType.MEASURE_COORD);
    if (!p.ok) return p;
    const { x, y } = p1.value;
    return measureOf([x, y], formatPair(x, y, p.value.decimals), p.value.anchor);
  },

  [ObjType.MEASURE_SLOPE]: (ctx) => {
    const host = hostLineish(ctx.parents, 0);
    if (!host.ok) return host;
    const p = pick(ctx.params, ObjType.MEASURE_SLOPE);
    if (!p.ok) return p;
    const s = slopeOf(host.value.a, host.value.b);
    // 竖直 → out_of_domain（斜率不存在）；重合端点 → coincident，由 slopeOf/unitDir 给出
    if (!s.ok) return s;
    return measureOf([s.value], formatNumber(s.value, p.value.decimals), p.value.anchor);
  },

  [ObjType.MEASURE_RATIO]: (ctx) => {
    const g1 = ctx.parents[0];
    const g2 = ctx.parents[1];
    if (g1 === undefined) return missingParent(0);
    if (g2 === undefined) return missingParent(1);
    const p = pick(ctx.params, ObjType.MEASURE_RATIO);
    if (!p.ok) return p;
    const n = scalarMeasure(g1);
    if (!n.ok) return n;
    const d = scalarMeasure(g2);
    if (!d.ok) return d;
    // 相对判据：分母相对分子可忽略即视为 0。两项都恰为 0 时 scale=0，判据同样成立（0/0 无定义）
    if (Math.abs(d.value) <= REL_EPS * Math.max(Math.abs(n.value), Math.abs(d.value))) {
      return err('undefined_expression', { why: 'zero_divisor', numerator: n.value, denominator: d.value });
    }
    const v = n.value / d.value;
    return measureOf([v], formatNumber(v, p.value.decimals), p.value.anchor);
  },

  [ObjType.TRANSFORM_IMAGE]: (ctx) => {
    const p = pick(ctx.params, ObjType.TRANSFORM_IMAGE);
    if (!p.ok) return p;
    const src = ctx.parents[0];
    if (src === undefined) return missingParent(0);
    // 3.5 的 parents 是 [source..., transform]：内核一个对象只产出一个几何，
    // 因此源固定为 parents[0]，多选由命令层（M5）展开成多个变换像
    const m = transformMatrix(p.value, ctx.parents.slice(1));
    if (!m.ok) return m;
    return transformGeometry(src, m.value);
  },

  [ObjType.CALCULATION]: (ctx) => {
    const p = pick(ctx.params, ObjType.CALCULATION);
    if (!p.ok) return p;
    const unit = p.value.angleUnit;
    const v = evalRpn(p.value.expr, unit, (id, role) => resolveRef(ctx, unit, id, role));
    if (!v.ok) return v;
    // 文本是纯数：表达式结果的量纲内核不可知（见 ARCHITECTURE.md 第 9 节 #27），
    // 验收 5 的「180.00°」里的 ° 由渲染层按 DOCS.angle_unit 追加，与 #13 同一条规则
    return measureOf([v.value], formatNumber(v.value, p.value.decimals), p.value.anchor);
  },

  [ObjType.PARAMETER]: (ctx) => {
    const p = pick(ctx.params, ObjType.PARAMETER);
    if (!p.ok) return p;
    const v = parameterValue(p.value);
    if (!v.ok) return v;
    // 区间随求值结果一起出去：画布上的轨道、命中框、指针→数值的换算都读这一个数（2.5）
    const { min, max } = p.value;
    return measureOf([v.value], formatNumber(v.value, p.value.decimals), p.value.anchor, { min, max });
  },

  [ObjType.LOCUS]: (ctx) => locus(ctx),

  [ObjType.COORD_SYSTEM]: (ctx) => coordSystem(ctx),

  [ObjType.FUNCTION]: (ctx) => functionGraph(ctx),

  [ObjType.SVG_IMAGE]: (ctx) => svgImage(ctx),

  [ObjType.ITERATION]: (ctx) => iteration(ctx),

  // 画布上的文字：内容与锚点都是 payload 的真值，没有 parents
  [ObjType.TEXT]: (ctx) => {
    const p = pick(ctx.params, ObjType.TEXT);
    if (!p.ok) return p;
    if (p.value.text.length === 0) return err('unsupported', { type: ObjType.TEXT, why: 'empty_text' });
    return ok({ kind: 'text', anchor: p.value.anchor, text: p.value.text });
  },

  // 自由笔迹：payload 原样成为几何。点集为空时没有可画的东西
  [ObjType.INK]: (ctx) => {
    const p = pick(ctx.params, ObjType.INK);
    if (!p.ok) return p;
    if (p.value.points.length === 0) return err('unsupported', { type: ObjType.INK, why: 'empty_ink' });
    return ok({ kind: 'ink', points: p.value.points, color: p.value.color, width: p.value.width });
  }
};

export function evaluate(
  type: ObjType,
  parents: readonly Geometry[],
  params: Params,
  env: ParentEnv = NO_ENV,
  graph: SampleGraph | null = null
): Result<Geometry> {
  const fn = EVALUATORS[type];
  if (fn === undefined) return err('unsupported', { type, why: 'evaluator_not_implemented' });
  return fn({ parents, params, env, graph });
}
