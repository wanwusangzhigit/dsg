import {
  IDENTITY,
  ObjType,
  transformMatrix,
  type AngleUnit,
  type Geometry,
  type Mat2x3,
  type Params,
  type TransformKind,
  type TransformParams,
  type Vec2
} from '../../core/index';
import { type ByteReader, type ByteWriter } from './bytes';
import { decodeExpr, encodeExpr, exprByteLength } from './expr';
import { ferr, fok, type FResult } from './fault';
import { defaultExtras, type PayloadExtras } from './model';


/**
 * 34 个已实现类型的 payload 编解码（内部规范 8.4 的字段表 + ARCHITECTURE 第 7 章的追加方案）。
 *
 * 布局纪律，全场只有一条：**8.4 给过的字段一个都不动，本项目新增的一律排在尾部**。
 * 于是「8.4 既有字段读不出来」永远等于字节流损坏，而「尾部读不出来」永远等于旧文件，
 * 后者按第 7 章登记的默认值补齐。这条区分是 `payload_overrun` 与「静默补默认值」的分界，
 * 也是 `test/io/gsb_payload.test.ts` 里每个类型都钉一对「完整 / 截断到追加字段之前」用例的理由。
 *
 * 缓存字段（`TRANSFORM_IMAGE.matrix`、`LOCUS.cached_polyline` 与其追加块）**写出但读入即丢**：
 * 写出时它们的值来自求值结果或 `transformMatrix`，与求值同源，不另算一遍；
 * 读入时真值由 parents + 定义字段重算得到，任何缓存值都可能来自一个已经变了的定义。
 */

export interface EncodeCtx {
  /** 本对象当前的求值结果；从未有效过 → null，缓存字段写空 */
  self: Geometry | null;
  /** parents 的当前几何，顺序与记录里的 parent_ids 一致；无效/缺失为 null */
  args: readonly (Geometry | null)[];
}

export const NO_ENCODE_CTX: EncodeCtx = { self: null, args: [] };

export interface DecodeCtx {
  /** 第 7.3 节：MEASURE_ANGLE 缺 angle_unit 时取 DOCS 的口径 */
  docsAngleUnit: AngleUnit;
}

export const DEFAULT_DECODE_CTX: DecodeCtx = { docsAngleUnit: 'deg' };

export interface DecodedPayload {
  params: Params;
  extras: PayloadExtras;
}

const ANGLE_UNIT_BY_CODE: readonly AngleUnit[] = ['deg', 'rad'];

/** 8.4 的 `transform_type u8` 取值表，与内核的 TransformKind 一一对应 */
const TRANSFORM_KIND_BY_CODE: readonly TransformKind[] = ['translate', 'rotate', 'dilate', 'reflect'];
const TRANSFORM_CODE_BY_KIND: Readonly<Record<TransformKind, number>> = {
  translate: 0,
  rotate: 1,
  dilate: 2,
  reflect: 3
};

function readVec(r: ByteReader): Vec2 {
  const x = r.f64();
  return { x, y: r.f64() };
}

function readVecOr(r: ByteReader, def: Vec2): Vec2 {
  if (!r.has(16)) return def;
  return readVec(r);
}

/** 字节层的粘性错误转成解码结果；字段读穿即「8.4 既有字段缺失」= 损坏 */
function faultOf(r: ByteReader): FResult<never> | null {
  const e = r.error;
  if (e === null || e.ok) return null;
  return ferr(e.error.reason, e.error.detail);
}

function readAngleUnit(r: ByteReader, def: AngleUnit, field: string): FResult<AngleUnit> {
  const code = r.u8Or(def === 'rad' ? 1 : 0);
  if (code > 1) return ferr('bad_enum', { field, code, max: 1 });
  return fok(ANGLE_UNIT_BY_CODE[code]!);
}

function readBoolField(r: ByteReader, field: string): FResult<boolean> {
  const v = r.u8Or(0);
  if (v > 1) return ferr('bad_enum', { field, code: v, max: 1 });
  return fok(v === 1);
}

/** 跳过一个「f64 对」数组（轨迹折线）；返回是否真的读完 */
function skipPairRun(r: ByteReader, what: string): FResult<never> | null {
  const len = r.u32();
  if (r.failed) return faultOf(r);
  // 用除法比较，避开 len * 16 在 u32 上界附近的溢出
  if (len > r.remaining / 16) return ferr('payload_overrun', { field: what, len, remaining: r.remaining });
  r.skip(len * 16);
  return null;
}

export function encodePayload(w: ByteWriter, params: Params, extras: PayloadExtras, ctx: EncodeCtx): void {
  switch (params.type) {
    case ObjType.FREE_POINT: {
      w.f64(params.value.x).f64(params.value.y);
      return;
    }
    case ObjType.POINT_ON_PATH: {
      w.f64(params.value.t);
      return;
    }
    case ObjType.INTERSECTION: {
      w.u16Sat(params.value.branch);
      return;
    }
    case ObjType.ANGLE_BISECTOR: {
      // 第 7.1 节的尾部追加（8.4 里这个 payload 是空的）：旧读取器按 payload_len 跳过这 2 字节
      w.u16Sat(params.value.branch);
      return;
    }
    case ObjType.EQUAL_ANGLE_RAY: {
      w.u16Sat(params.value.branch);
      return;
    }
    case ObjType.TANGENT_LINE:
    case ObjType.COMMON_TANGENT: {
      w.u16Sat(params.value.branch);
      return;
    }
    case ObjType.DIVIDE_POINT: {
      w.u16Sat(params.value.n).u16Sat(params.value.k);
      return;
    }
    case ObjType.DIVIDE_RAY: {
      w.u16Sat(params.value.n).u16Sat(params.value.k).u16Sat(params.value.branch);
      return;
    }
    case ObjType.ARC_ON_CIRCLE: {
      w.f64(params.value.t0).f64(params.value.t1);
      return;
    }
    case ObjType.MEASURE_LENGTH:
    case ObjType.MEASURE_DISTANCE:
    case ObjType.MEASURE_AREA:
    case ObjType.MEASURE_PERIMETER:
    case ObjType.MEASURE_COORD:
    case ObjType.MEASURE_SLOPE:
    case ObjType.MEASURE_RATIO: {
      w.u8Sat(params.value.decimals);
      w.str(extras.unitOverride);
      w.f64(params.value.anchor.x).f64(params.value.anchor.y);
      return;
    }
    case ObjType.MEASURE_ANGLE: {
      const v = params.value;
      w.u8Sat(v.decimals);
      w.str(extras.unitOverride);
      w.f64(v.anchor.x).f64(v.anchor.y);
      w.u8(v.angleUnit === 'rad' ? 1 : 0);
      w.u8(v.fullCircle ? 1 : 0);
      return;
    }
    case ObjType.TRANSFORM_IMAGE: {
      const v = params.value;
      w.u8(TRANSFORM_CODE_BY_KIND[v.kind]);
      w.raw(matrixBytes(v, ctx));
      w.f64(v.dx).f64(v.dy);
      w.f64(v.value);
      w.f64(v.center.x).f64(v.center.y);
      return;
    }
    case ObjType.CALCULATION: {
      const v = params.value;
      w.u8Sat(v.decimals);
      w.u32(exprByteLength(v.expr));
      encodeExpr(w, v.expr);
      w.f64(v.anchor.x).f64(v.anchor.y);
      w.u8(v.angleUnit === 'rad' ? 1 : 0);
      return;
    }
    case ObjType.PARAMETER: {
      const v = params.value;
      w.f64(v.value).f64(v.min).f64(v.max).f64(v.step);
      w.u8(extras.animated ? 1 : 0);
      w.f64(extras.animSpeed);
      w.u8Sat(v.decimals);
      w.f64(v.anchor.x).f64(v.anchor.y);
      return;
    }
    case ObjType.LOCUS: {
      const v = params.value;
      w.u32Sat(v.sampleCount);
      // 第 7.7 节④：null（用宿主整个定义域）编码成 ±INF
      w.f64(v.tMin ?? -Infinity);
      w.f64(v.tMax ?? Infinity);
      const curves = ctx.self !== null && ctx.self.kind === 'locus' ? ctx.self.curves : [];
      const first = curves[0] ?? [];
      w.u32(first.length);
      for (const p of first) w.f64(p.x).f64(p.y);
      w.u16(Math.max(0, curves.length - 1));
      for (let i = 1; i < curves.length; i++) {
        const c = curves[i]!;
        w.u32(c.length);
        for (const p of c) w.f64(p.x).f64(p.y);
      }
      return;
    }
    case ObjType.ITERATION: {
      const v = params.value;
      w.u32Sat(v.depth);
      w.u32(v.depthSource);
      w.u32Sat(v.initialCount);
      // 8.4 的 image_count 是推导值 = initial_count（第 7.7 节⑤），不做第二份记录
      w.u32Sat(v.initialCount);
      return;
    }
    case ObjType.TEXT: {
      w.str(params.value.text);
      w.f64(params.value.anchor.x).f64(params.value.anchor.y);
      return;
    }
    case ObjType.INK: {
      const v = params.value;
      w.u32(v.points.length);
      for (const p of v.points) w.f64(p.x).f64(p.y);
      w.u32(v.color);
      w.f64(v.width);
      return;
    }
    case ObjType.COORD_SYSTEM: {
      const v = params.value;
      w.f64(v.origin.x).f64(v.origin.y);
      w.f64(v.unit).f64(v.rotation);
      w.u8(v.bounded ? 1 : 0);
      w.f64(v.xMin).f64(v.xMax).f64(v.yMin).f64(v.yMax);
      w.u8(v.showGrid ? 1 : 0);
      w.f64(v.gridStep);
      return;
    }
    case ObjType.FUNCTION: {
      const v = params.value;
      w.str(v.source);
      w.u32(exprByteLength(v.expr));
      encodeExpr(w, v.expr);
      w.f64(v.xMin).f64(v.xMax);
      w.u32Sat(v.sampleCount);
      return;
    }
    case ObjType.SVG_IMAGE: {
      const v = params.value;
      w.str(v.svg);
      w.f64(v.x).f64(v.y).f64(v.width).f64(v.height);
      return;
    }
    // 8.4 里 payload 为空的类型：MIDPOINT / PERP_FOOT / 线类 / 平行 / 垂线 / 圆 / 弧(3P) / 多边形与三种内部
    default:
      return;
  }
}

/** 8.4 的 `matrix f64[6]` 是缓存：值来自求值器的同一条复合路径，算不出就写 identity */
function matrixBytes(v: TransformParams, ctx: EncodeCtx): Uint8Array {
  const args = ctx.args.slice(1);
  const known: Geometry[] = [];
  for (const g of args) {
    if (g === null) break;
    known.push(g);
  }
  let m: Mat2x3 = IDENTITY;
  if (known.length === args.length) {
    const r = transformMatrix(v, known);
    if (r.ok) m = r.value;
  }
  const out = new Uint8Array(48);
  const view = new DataView(out.buffer);
  for (let i = 0; i < 6; i++) view.setFloat64(i * 8, m[i]!, true);
  return out;
}

export function decodePayload(r: ByteReader, type: ObjType, ctx: DecodeCtx): FResult<DecodedPayload> {
  const extras = defaultExtras();
  switch (type) {
    case ObjType.FREE_POINT: {
      const p: Params = { type, value: { x: r.f64(), y: r.f64() } };
      return done(r, p, extras);
    }
    case ObjType.POINT_ON_PATH: {
      const p: Params = { type, value: { t: r.f64() } };
      return done(r, p, extras);
    }
    case ObjType.INTERSECTION: {
      const p: Params = { type, value: { branch: r.u16() } };
      return done(r, p, extras);
    }
    case ObjType.ANGLE_BISECTOR: {
      // 尾部追加：8.4 的空 payload 文件读不到 branch 是合法情形（不是损坏），缺省 0
      const p: Params = { type, value: { branch: r.u16Or(0) } };
      return done(r, p, extras);
    }
    case ObjType.EQUAL_ANGLE_RAY: {
      const p: Params = { type, value: { branch: r.u16() } };
      return done(r, p, extras);
    }
    case ObjType.TANGENT_LINE:
    case ObjType.COMMON_TANGENT: {
      const p: Params = { type, value: { branch: r.u16() } };
      return done(r, p, extras);
    }
    case ObjType.DIVIDE_POINT: {
      const p: Params = { type, value: { n: r.u16(), k: r.u16() } };
      return done(r, p, extras);
    }
    case ObjType.DIVIDE_RAY: {
      const p: Params = { type, value: { n: r.u16(), k: r.u16(), branch: r.u16() } };
      return done(r, p, extras);
    }
    case ObjType.ARC_ON_CIRCLE: {
      const t0 = r.f64();
      const p: Params = { type, value: { t0, t1: r.f64() } };
      return done(r, p, extras);
    }
    case ObjType.MEASURE_LENGTH:
    case ObjType.MEASURE_DISTANCE:
    case ObjType.MEASURE_AREA:
    case ObjType.MEASURE_PERIMETER:
    case ObjType.MEASURE_COORD:
    case ObjType.MEASURE_SLOPE:
    case ObjType.MEASURE_RATIO: {
      const decimals = r.u8();
      extras.unitOverride = r.str();
      const anchor = readVecOr(r, { x: 0, y: 0 });
      const p: Params = { type, value: { decimals, anchor } } as Params;
      return done(r, p, extras);
    }
    case ObjType.MEASURE_ANGLE: {
      const decimals = r.u8();
      extras.unitOverride = r.str();
      const anchor = readVecOr(r, { x: 0, y: 0 });
      const angleUnit = readAngleUnit(r, ctx.docsAngleUnit, 'angle_unit');
      if (!angleUnit.ok) return angleUnit;
      const fullCircle = readBoolField(r, 'full_circle');
      if (!fullCircle.ok) return fullCircle;
      const p: Params = { type, value: { decimals, anchor, angleUnit: angleUnit.value, fullCircle: fullCircle.value } };
      return done(r, p, extras);
    }
    case ObjType.TRANSFORM_IMAGE: {
      const code = r.u8();
      if (code >= TRANSFORM_KIND_BY_CODE.length) return ferr('bad_enum', { field: 'transform_type', code });
      if (!r.has(48)) return ferr('payload_overrun', { field: 'matrix', need: 48, remaining: r.remaining });
      // 8.4 的 matrix 是固定 6 个 f64，不是长度前缀的数组；读入即丢，真值由下面的字段重算
      r.skip(48);
      const kind = TRANSFORM_KIND_BY_CODE[code]!;
      const p: Params = {
        type,
        value: {
          kind,
          dx: r.f64Or(0),
          dy: r.f64Or(0),
          value: r.f64Or(0),
          center: readVecOr(r, { x: 0, y: 0 })
        }
      };
      return done(r, p, extras);
    }
    case ObjType.CALCULATION: {
      const decimals = r.u8();
      const exprLen = r.u32();
      if (r.failed) return faultOf(r)!;
      if (!r.has(exprLen)) {
        return ferr('payload_overrun', { field: 'expr', len: exprLen, remaining: r.remaining });
      }
      const expr = decodeExpr(r.child(exprLen));
      if (!expr.ok) return expr;
      const anchor = readVecOr(r, { x: 0, y: 0 });
      const angleUnit = readAngleUnit(r, 'deg', 'angle_unit');
      if (!angleUnit.ok) return angleUnit;
      const p: Params = { type, value: { decimals, anchor, angleUnit: angleUnit.value, expr: expr.value } };
      return done(r, p, extras);
    }
    case ObjType.PARAMETER: {
      const value = r.f64();
      const min = r.f64();
      const max = r.f64();
      const step = r.f64();
      const animated = r.u8();
      const animSpeed = r.f64();
      // 非零即「参与动画」：内核不读这个字段（第 7.6 节），搬运时不做第二套真值判断
      extras.animated = animated !== 0;
      extras.animSpeed = animSpeed;
      const decimals = r.u8Or(2);
      const anchor = readVecOr(r, { x: 0, y: 0 });
      const p: Params = { type, value: { value, min, max, step, decimals, anchor } };
      return done(r, p, extras);
    }
    case ObjType.LOCUS: {
      const sampleCount = r.u32();
      const tMinRaw = r.f64();
      const tMaxRaw = r.f64();
      if (r.failed) return faultOf(r)!;
      // 第 7.7 节④：±INF 是「未指定」的编码，必须在这里翻回 null——
      // 带着 INF 交给内核会被当成真实的无界区间去求值并报 locus_domain_unbounded
      const tMin = tMinRaw === -Infinity ? null : tMinRaw;
      const tMax = tMaxRaw === Infinity ? null : tMaxRaw;
      const overrun = skipPairRun(r, 'cached_polyline');
      if (overrun !== null) return overrun;
      const extraCurves = r.u16Or(0);
      for (let i = 0; i < extraCurves; i++) {
        const more = skipPairRun(r, `cached_curve_${i}`);
        if (more !== null) return more;
      }
      const p: Params = { type, value: { sampleCount, tMin, tMax } };
      return done(r, p, extras);
    }
    case ObjType.ITERATION: {
      const depth = r.u32();
      const depthSource = r.u32();
      const initialCount = r.u32();
      const imageCount = r.u32();
      if (r.failed) return faultOf(r)!;
      // 第 7.7 节⑤：两个集合等长是映射能自反馈的前提，不等即 chunk 损坏，不取较小者
      if (imageCount !== initialCount) {
        return ferr('iteration_counts_mismatch', { initialCount, imageCount });
      }
      const p: Params = { type, value: { depth, depthSource, initialCount } };
      return done(r, p, extras);
    }
    case ObjType.TEXT: {
      const text = r.str();
      const anchor = readVec(r);
      if (r.failed) return faultOf(r)!;
      const p: Params = { type, value: { text, anchor } };
      return done(r, p, extras);
    }
    case ObjType.INK: {
      const len = r.u32();
      if (r.failed) return faultOf(r)!;
      if (len > (r.remaining - 12) / 16) return ferr('payload_overrun', { field: 'ink_points', len, remaining: r.remaining });
      const points: Vec2[] = [];
      for (let i = 0; i < len; i++) points.push({ x: r.f64(), y: r.f64() });
      const color = r.u32();
      const width = r.f64();
      if (r.failed) return faultOf(r)!;
      const p: Params = { type, value: { points, color, width } };
      return done(r, p, extras);
    }
    case ObjType.COORD_SYSTEM: {
      const origin = readVec(r);
      const unit = r.f64Or(1);
      const rotation = r.f64Or(0);
      const bounded = r.u8Or(0);
      const xMin = r.f64Or(-10);
      const xMax = r.f64Or(10);
      const yMin = r.f64Or(-10);
      const yMax = r.f64Or(10);
      const showGrid = r.u8Or(1);
      const gridStep = r.f64Or(1);
      if (bounded > 1 || showGrid > 1) return ferr('bad_enum', { field: 'coord_flags', code: Math.max(bounded, showGrid), max: 1 });
      const p: Params = {
        type,
        value: { origin, unit, rotation, bounded: bounded === 1, xMin, xMax, yMin, yMax, showGrid: showGrid === 1, gridStep }
      };
      return done(r, p, extras);
    }
    case ObjType.FUNCTION: {
      const source = r.str();
      const exprLen = r.u32();
      if (r.failed) return faultOf(r)!;
      if (!r.has(exprLen)) {
        return ferr('payload_overrun', { field: 'function_expr', len: exprLen, remaining: r.remaining });
      }
      const expr = decodeExpr(r.child(exprLen));
      if (!expr.ok) return expr;
      const xMin = r.f64();
      const xMax = r.f64();
      const sampleCount = r.u32();
      const p: Params = { type, value: { source, expr: expr.value, xMin, xMax, sampleCount } };
      return done(r, p, extras);
    }
    case ObjType.SVG_IMAGE: {
      const svg = r.str();
      const x = r.f64Or(0);
      const y = r.f64Or(0);
      const width = r.f64Or(0);
      const height = r.f64Or(0);
      if (r.failed) return faultOf(r)!;
      const p: Params = { type, value: { svg, x, y, width, height } };
      return done(r, p, extras);
    }
    case ObjType.MIDPOINT:
    case ObjType.PERP_FOOT:    case ObjType.CUT_POINT:
    case ObjType.SYMMEDIAN_POINT:
    case ObjType.ISOGONAL_CONJUGATE:
    case ObjType.ORTHOCENTER:
    case ObjType.INCENTER:
    case ObjType.CIRCUMCENTER:
    case ObjType.CENTROID:
    case ObjType.EXCENTER:
    case ObjType.GERGONNE_POINT:
    case ObjType.NAGEL_POINT:
    case ObjType.HARMONIC_CONJUGATE:
    case ObjType.INVERSE_POINT:
    case ObjType.SPIRAL_CENTER:
    case ObjType.EULER_LINE:
    case ObjType.SIMSON_LINE:
    case ObjType.RADICAL_AXIS:
    case ObjType.POLAR_LINE:
    case ObjType.CIRCUMCIRCLE:
    case ObjType.INCIRCLE:
    case ObjType.NINE_POINT_CIRCLE:
    case ObjType.EXCIRCLE:
    case ObjType.BROCARD_FIRST:
    case ObjType.BROCARD_SECOND:
    case ObjType.SEGMENT:
    case ObjType.RAY:
    case ObjType.LINE:
    case ObjType.VECTOR:
    case ObjType.PERPENDICULAR:
    case ObjType.PARALLEL:
    case ObjType.SYMMEDIAN:
    case ObjType.CIRCLE_CP:
    case ObjType.CIRCLE_CR:
    case ObjType.CIRCLE_3P:
    case ObjType.ARC_3P:
    case ObjType.POLYGON:
    case ObjType.POLYGON_INTERIOR:
    case ObjType.CIRCLE_INTERIOR:
    case ObjType.SECTOR_INTERIOR:
    case ObjType.BOW_INTERIOR: {
      // 空 payload；尾部若有字节按 8.4 跳过（ANGLE_BISECTOR 的 branch 已在上面单独解码）
      // 判别联合的分配：case 收窄出的 type 是一串 NoParams 类型的联合，TS 不会把它自动摊回 Params
      // 的各个成员，故与 MEASURE 分支同用一次断言；这里每个 case 的 value 确实都是空的。
      const p = { type, value: {} } as Params;
      return done(r, p, extras);
    }
    default:
      return ferr('internal', { why: 'no_codec', type });
  }
}

/** 收尾：8.4 既有字段读穿即损坏，其余尾部字节一律忽略 */
function done(r: ByteReader, params: Params, extras: PayloadExtras): FResult<DecodedPayload> {
  const f = faultOf(r);
  if (f !== null) return f;
  r.drain();
  return fok({ params, extras });
}
