import { describe, expect, it } from 'vitest';
import { BinOpId, ConstId, FuncId, RpnOp, UnOpId, type ExprToken } from '../../src/core/expression/rpn';
import type { Geometry } from '../../src/core/geometry/geometry';
import { ObjType } from '../../src/core/objects/types';
import type { Params } from '../../src/core/objects/params';
import { ByteReader, ByteWriter } from '../../src/io/gsb/bytes';
import { exprByteLength, encodeExpr } from '../../src/io/gsb/expr';
import { EVALUATORS } from '../../src/core/objects/evaluate';
import { decodePayload, encodePayload, DEFAULT_DECODE_CTX, NO_ENCODE_CTX, type EncodeCtx } from '../../src/io/gsb/payload';
import { defaultExtras, type PayloadExtras } from '../../src/io/gsb/model';
import { expectFErr, expectFOk } from './helpers';
import { point, vector } from '../core/helpers';

function encode(params: Params, extras: PayloadExtras = defaultExtras(), ctx: EncodeCtx = NO_ENCODE_CTX): Uint8Array {
  const w = new ByteWriter();
  encodePayload(w, params, extras, ctx);
  return w.take();
}

/** 编 → 解 → 逐字段比对；空 payload 的类型也走这里（等价于「读出同样的空定义」） */
function roundtrip(params: Params, extras = defaultExtras(), ctx = NO_ENCODE_CTX): Params {
  const bytes = encode(params, extras, ctx);
  const out = expectFOk(decodePayload(new ByteReader(bytes), params.type, DEFAULT_DECODE_CTX));
  expect(out.extras, 'extras 必须原样搬回').toEqual(extras);
  expect(out.params, `${ObjType[params.type]} 的定义字段必须逐位一致`).toEqual(params);
  return out.params;
}

const noParams = <T extends ObjType>(type: T): Params => ({ type, value: {} } as Params);

describe('payload：8.4 的空 payload 类型', () => {
  const empties = [
    ObjType.MIDPOINT,
    ObjType.PERP_FOOT,
    ObjType.SYMMEDIAN_POINT,
    ObjType.ISOGONAL_CONJUGATE,
    ObjType.ORTHOCENTER,
    ObjType.INCENTER,
    ObjType.CIRCUMCENTER,
    ObjType.CENTROID,
    ObjType.EXCENTER,
    ObjType.GERGONNE_POINT,
    ObjType.NAGEL_POINT,
    ObjType.HARMONIC_CONJUGATE,
    ObjType.INVERSE_POINT,
    ObjType.SPIRAL_CENTER,
    ObjType.EULER_LINE,
    ObjType.SIMSON_LINE,
    ObjType.RADICAL_AXIS,
    ObjType.POLAR_LINE,
    ObjType.CIRCUMCIRCLE,
    ObjType.INCIRCLE,
    ObjType.NINE_POINT_CIRCLE,
    ObjType.EXCIRCLE,
    ObjType.BROCARD_FIRST,
    ObjType.BROCARD_SECOND,
    ObjType.SEGMENT,
    ObjType.RAY,
    ObjType.LINE,
    ObjType.VECTOR,
    ObjType.PERPENDICULAR,
    ObjType.PARALLEL,
    ObjType.SYMMEDIAN,
    ObjType.CIRCLE_CP,
    ObjType.CIRCLE_CR,
    ObjType.CIRCLE_3P,
    ObjType.ARC_3P,
    ObjType.POLYGON,
    ObjType.POLYGON_INTERIOR,
    ObjType.CIRCLE_INTERIOR,
    ObjType.SECTOR_INTERIOR,
    ObjType.BOW_INTERIOR
  ];
  it('写出 0 字节、读回同一定义（40 个类型全覆盖）', () => {
    expect(empties.length).toBe(40);
    for (const type of empties) {
      expect(encode(noParams(type)).length, ObjType[type]).toBe(0);
      roundtrip(noParams(type));
    }
  });

  it('尾部多出的字节被忽略而不是报错（8.4 的前向兼容原则）', () => {
    const bytes = new Uint8Array([0x99, 0x01, 0x02]);
    const out = expectFOk(decodePayload(new ByteReader(bytes), ObjType.SEGMENT, DEFAULT_DECODE_CTX));
    expect(out.params).toEqual(noParams(ObjType.SEGMENT));
  });
});

describe('payload：点与路径参数', () => {
  it('FREE_POINT 两个 f64 精确往返，含负零与极大值', () => {
    for (const value of [
      { x: 1.5, y: -2.25 },
      { x: -0, y: 0 },
      { x: 1e308, y: -1e308 },
      { x: Number.MIN_VALUE, y: -Number.MIN_VALUE }
    ]) {
      roundtrip({ type: ObjType.FREE_POINT, value });
    }
  });

  it('POINT_ON_PATH / ARC_ON_CIRCLE / INTERSECTION 的字段宽度', () => {
    expect(encode({ type: ObjType.POINT_ON_PATH, value: { t: 0.5 } })).toHaveLength(8);
    roundtrip({ type: ObjType.POINT_ON_PATH, value: { t: 0.5 } });
    expect(encode({ type: ObjType.ARC_ON_CIRCLE, value: { t0: 0.25, t1: 0.75 } })).toHaveLength(16);
    roundtrip({ type: ObjType.ARC_ON_CIRCLE, value: { t0: 0.25, t1: 0.75 } });
    expect(encode({ type: ObjType.INTERSECTION, value: { branch: 1 } })).toHaveLength(2);
    roundtrip({ type: ObjType.INTERSECTION, value: { branch: 1 } });
  });

  it('ANGLE_BISECTOR.branch 是尾部追加：写 2 字节、往返带回来；旧文件的 0 字节按 branch=0 读', () => {
    const params: Params = { type: ObjType.ANGLE_BISECTOR, value: { branch: 1 } };
    expect(encode(params)).toHaveLength(2);
    expect(new ByteReader(encode(params)).u16()).toBe(1);
    roundtrip(params);
    // 8.4 的空 payload 不算损坏：u16Or 不记错误，缺省 0 与三点形式的行为一致
    const legacy = expectFOk(decodePayload(new ByteReader(new Uint8Array(0)), ObjType.ANGLE_BISECTOR, DEFAULT_DECODE_CTX));
    expect(legacy.params).toEqual({ type: ObjType.ANGLE_BISECTOR, value: { branch: 0 } });
    // 尾部再多出来的字节（未来的字段）仍被 drain，不误读成 branch
    const w = new ByteWriter();
    w.u16(1).u8(9);
    const ahead = expectFOk(decodePayload(new ByteReader(w.take()), ObjType.ANGLE_BISECTOR, DEFAULT_DECODE_CTX));
    expect(ahead.params).toEqual(params);
  });

  it('ANGLE_BISECTOR.branch 饱和写：负数与超 u16 不回绕', () => {
    expect(new ByteReader(encode({ type: ObjType.ANGLE_BISECTOR, value: { branch: -3 } })).u16()).toBe(0);
    expect(new ByteReader(encode({ type: ObjType.ANGLE_BISECTOR, value: { branch: 70000 } })).u16()).toBe(65535);
  });

  it('8.4 既有字段读穿 → 报错而不是补默认值', () => {
    const f = expectFErr(decodePayload(new ByteReader(new Uint8Array(8)), ObjType.ARC_ON_CIRCLE, DEFAULT_DECODE_CTX));
    expect(f.reason).toBe('truncated');
    expect(f.detail?.['reading']).toBe('f64');
  });

  it('整数字段放不进去时饱和，而不是回绕或让保存炸掉', () => {
    const branch = encode({ type: ObjType.INTERSECTION, value: { branch: -1 } });
    expect(new ByteReader(branch).u16()).toBe(0);
    expect(decodePayload(new ByteReader(branch), ObjType.INTERSECTION, DEFAULT_DECODE_CTX).ok).toBe(true);
    const huge = encode({ type: ObjType.INTERSECTION, value: { branch: 70000 } });
    expect(new ByteReader(huge).u16()).toBe(65535);
    const nan = encode({ type: ObjType.INTERSECTION, value: { branch: NaN } });
    expect(new ByteReader(nan).u16()).toBe(0);
    // decimals 300 与 255 在内核里都夹到 MAX_DECIMALS，因此饱和不改变求值结果（见 FORMAT.md）
    const d = encode({ type: ObjType.MEASURE_LENGTH, value: { decimals: 300, anchor: { x: 0, y: 0 } } });
    expect(new ByteReader(d).u8()).toBe(255);
  });
});

describe('payload：MEASURE_*（第 7.3 节的追加）', () => {
  it('decimals + unit_override + anchor 追加段往返', () => {
    const params: Params = { type: ObjType.MEASURE_AREA, value: { decimals: 3, anchor: { x: 12.5, y: -7.25 } } };
    const extras = { ...defaultExtras(), unitOverride: 'px' };
    expect(encode(params, extras).length).toBe(1 + 4 + 2 + 16); // decimals + STR(长度前缀+「px」) + anchor
    roundtrip(params, extras);
  });

  it('旧文件（只有 decimals + unit_override）→ anchor 取 (0,0)、口径取 DOCS', () => {
    const w = new ByteWriter();
    w.u8(2);
    w.str('');
    const bytes = w.take();
    const out = expectFOk(decodePayload(new ByteReader(bytes), ObjType.MEASURE_LENGTH, DEFAULT_DECODE_CTX));
    expect(out.params).toEqual({ type: ObjType.MEASURE_LENGTH, value: { decimals: 2, anchor: { x: 0, y: 0 } } });
  });

  it('MEASURE_ANGLE 的 angle_unit / full_circle 排在 anchor 之后', () => {
    const params: Params = {
      type: ObjType.MEASURE_ANGLE,
      value: { decimals: 1, anchor: { x: 4, y: 5 }, angleUnit: 'rad', fullCircle: true }
    };
    expect(encode(params).length).toBe(1 + 4 + 16 + 1 + 1);
    roundtrip(params);
  });

  it('MEASURE_ANGLE 缺追加字段：angle_unit 落在 DOCS 的口径上，full_circle 取 0', () => {
    const w = new ByteWriter();
    w.u8(2).str('').f64(1).f64(2);
    for (const [docs, want] of [['deg', 'deg'], ['rad', 'rad']] as const) {
      const out = expectFOk(
        decodePayload(new ByteReader(w.take()), ObjType.MEASURE_ANGLE, { docsAngleUnit: docs })
      );
      expect(out.params).toEqual({
        type: ObjType.MEASURE_ANGLE,
        value: { decimals: 2, anchor: { x: 1, y: 2 }, angleUnit: want, fullCircle: false }
      });
    }
  });

  it('angle_unit / full_circle 出现第三值即 bad_enum，不猜', () => {
    const w = new ByteWriter();
    w.u8(2).str('').f64(0).f64(0).u8(7);
    const f = expectFErr(decodePayload(new ByteReader(w.take()), ObjType.MEASURE_ANGLE, DEFAULT_DECODE_CTX));
    expect(f.reason).toBe('bad_enum');
    expect(f.detail?.['field']).toBe('angle_unit');
  });

  it('八种度量都吃得下自己的往返（8.4 的 MEASURE_* 分组）', () => {
    const types = [
      ObjType.MEASURE_LENGTH,
      ObjType.MEASURE_DISTANCE,
      ObjType.MEASURE_ANGLE,
      ObjType.MEASURE_AREA,
      ObjType.MEASURE_PERIMETER,
      ObjType.MEASURE_COORD,
      ObjType.MEASURE_SLOPE,
      ObjType.MEASURE_RATIO
    ];
    expect(types.length).toBe(8);
    for (const type of types) {
      const value =
        type === ObjType.MEASURE_ANGLE
          ? { decimals: 2, anchor: { x: 1, y: 2 }, angleUnit: 'deg' as const, fullCircle: false }
          : { decimals: 2, anchor: { x: 1, y: 2 } };
      roundtrip({ type, value } as Params);
    }
  });
});

describe('payload：TRANSFORM_IMAGE（第 7.5 节的 matrix 是缓存）', () => {
  const t: Params = {
    type: ObjType.TRANSFORM_IMAGE,
    value: { kind: 'translate', dx: 3, dy: -4, value: 0, center: { x: 0, y: 0 } }
  };
  it('定义字段全部往返；matrix 不占定义', () => {
    expect(encode(t).length).toBe(1 + 48 + 8 + 8 + 8 + 16);
    roundtrip(t);
  });

  it('四种 kind 与 8.4 的 transform_type 编码一一对应', () => {
    const kinds = ['translate', 'rotate', 'dilate', 'reflect'] as const;
    for (let code = 0; code < kinds.length; code++) {
      const params: Params = {
        type: ObjType.TRANSFORM_IMAGE,
        value: { kind: kinds[code]!, dx: 0, dy: 0, value: 1, center: { x: 0, y: 0 } }
      };
      expect(new ByteReader(encode(params)).u8()).toBe(code);
      roundtrip(params);
    }
    const bad = new ByteWriter().u8(4).raw(new Uint8Array(48)).take();
    const f = expectFErr(decodePayload(new ByteReader(bad), ObjType.TRANSFORM_IMAGE, DEFAULT_DECODE_CTX));
    expect(f.reason).toBe('bad_enum');
  });

  it('写出的 matrix 就是求值器复合出来的那一个（同一口径，不另算）', () => {
    const bytes = encode(t, defaultExtras(), { self: null, args: [point({ x: 0, y: 0 })] });
    const r = new ByteReader(bytes);
    expect(r.u8()).toBe(0);
    expect([r.f64(), r.f64(), r.f64(), r.f64(), r.f64(), r.f64()]).toEqual([1, 0, 3, 0, 1, -4]);
  });

  it('参数父对象缺失时矩阵写 identity，读取端反正会丢', () => {
    const rotate: Params = {
      type: ObjType.TRANSFORM_IMAGE,
      value: { kind: 'rotate', dx: 0, dy: 0, value: Math.PI / 3, center: { x: 1, y: 1 } }
    };
    const bytes = encode(rotate, defaultExtras(), { self: null, args: [point({ x: 0, y: 0 }), null] });
    const r = new ByteReader(bytes);
    r.u8();
    expect([r.f64(), r.f64(), r.f64(), r.f64(), r.f64(), r.f64()]).toEqual([1, 0, 0, 0, 1, 0]);
    roundtrip(rotate, defaultExtras(), { self: null, args: [point({ x: 0, y: 0 }), null] });
  });

  it('matrix 不足 48 字节 → payload_overrun（8.4 既有字段）', () => {
    const f = expectFErr(
      decodePayload(new ByteReader(new Uint8Array(20)), ObjType.TRANSFORM_IMAGE, DEFAULT_DECODE_CTX)
    );
    expect(f.reason).toBe('payload_overrun');
    expect(f.detail?.['field']).toBe('matrix');
  });

  it('旧文件只到 matrix：四个追加字面值取 0，不猜变换', () => {
    const w = new ByteWriter();
    w.u8(1).raw(new Uint8Array(48));
    const out = expectFOk(decodePayload(new ByteReader(w.take()), ObjType.TRANSFORM_IMAGE, DEFAULT_DECODE_CTX));
    expect(out.params).toEqual({
      type: ObjType.TRANSFORM_IMAGE,
      value: { kind: 'rotate', dx: 0, dy: 0, value: 0, center: { x: 0, y: 0 } }
    });
  });

  it('向量父对象在场时平移仍按 parents 定义（缓存不参与还原）', () => {
    const params: Params = {
      type: ObjType.TRANSFORM_IMAGE,
      value: { kind: 'translate', dx: 99, dy: 99, value: 0, center: { x: 0, y: 0 } }
    };
    const ctx = { self: null, args: [point({ x: 0, y: 0 }), vector({ x: 1, y: 1 }, { x: 3, y: 2 })] };
    const bytes = encode(params, defaultExtras(), ctx);
    // 写出的缓存矩阵是父向量的位移，而 dx/dy 保持 99：读回来定义不变，缓存被丢弃
    const r = new ByteReader(bytes);
    r.u8();
    expect(r.f64()).toBe(1);
    expect(r.f64()).toBe(0);
    expect(r.f64()).toBe(2);
    const out = expectFOk(decodePayload(new ByteReader(bytes), ObjType.TRANSFORM_IMAGE, DEFAULT_DECODE_CTX));
    expect(out.params).toEqual(params);
  });
});

describe('payload：LOCUS（第 7.7 节的 ±INF 编码与追加曲线块）', () => {
  const locus = (sampleCount: number, tMin: number | null, tMax: number | null): Params => ({
    type: ObjType.LOCUS,
    value: { sampleCount, tMin, tMax }
  });

  const ctxWith = (curves: number[][]): { self: Geometry; args: (Geometry | null)[] } => ({
    self: { kind: 'locus', curves: curves.map((flat) => {
      const pts = [];
      for (let i = 0; i < flat.length; i += 2) pts.push({ x: flat[i]!, y: flat[i + 1]! });
      return pts;
    }) },
    args: []
  });

  it('null 区间写成 ±INF，读回 null', () => {
    const bytes = encode(locus(64, null, null));
    const r = new ByteReader(bytes);
    expect(r.u32()).toBe(64);
    expect(r.f64()).toBe(-Infinity);
    expect(r.f64()).toBe(Infinity);
    roundtrip(locus(64, null, null));
  });

  it('显式区间原样往返，且不会被误认成 null', () => {
    roundtrip(locus(200, 0, 1));
    roundtrip(locus(200, -0.5, 2.5));
    // 只有「t_min = −INF / t_max = +INF」才是哨兵；反过来写就是真实的无界区间，交给内核报错
    const swapped = new ByteWriter().u32(8).f64(Infinity).f64(-Infinity).u32(0).u16(0).take();
    const out = expectFOk(decodePayload(new ByteReader(swapped), ObjType.LOCUS, DEFAULT_DECODE_CTX));
    expect(out.params).toEqual(locus(8, Infinity, -Infinity));
  });

  it('缓存折线写第一条、读入即丢：坏缓存不会污染定义', () => {
    const params = locus(32, 0, 1);
    const bytes = encode(params, defaultExtras(), ctxWith([
      [0, 0, 1, 1, 2, 2],
      [3, 3, 4, 4]
    ]));
    const r = new ByteReader(bytes);
    expect(r.u32()).toBe(32); // sample_count
    expect(r.f64()).toBe(0); // t_min
    expect(r.f64()).toBe(1); // t_max
    expect(r.u32()).toBe(3); // cached_polyline_len：第一条曲线 3 点
    r.skip(48); // 3 点 × f64[2]；是缓存，不进 params
    expect(r.u16()).toBe(1); // 追加块：其余 1 条
    expect(r.u32()).toBe(2); // 第二条 2 点
    expect(r.remaining).toBe(32);
    // 追加块的点原样在流上（证明写了），只是不进 params——内核读到时一律重算
    expect([r.f64(), r.f64(), r.f64(), r.f64()]).toEqual([3, 3, 4, 4]);
    expect(r.atEnd()).toBe(true);
    const out = expectFOk(decodePayload(new ByteReader(bytes), ObjType.LOCUS, DEFAULT_DECODE_CTX));
    expect(out.params).toEqual(params);
  });

  it('追加块缺失（旧文件）与存在都只影响跳过的字节数', () => {
    const old = new ByteWriter().u32(16).f64(0).f64(1).u32(2).f64(0).f64(0).f64(1).f64(1).take();
    expect(expectFOk(decodePayload(new ByteReader(old), ObjType.LOCUS, DEFAULT_DECODE_CTX)).params).toEqual(locus(16, 0, 1));
    const withMore = encode(locus(16, 0, 1), defaultExtras(), ctxWith([
      [0, 0, 1, 1],
      [2, 2],
      [3, 3, 4, 4, 5, 5]
    ]));
    expect(expectFOk(decodePayload(new ByteReader(withMore), ObjType.LOCUS, DEFAULT_DECODE_CTX)).params).toEqual(
      locus(16, 0, 1)
    );
  });

  it('追加块被截断 → payload_overrun，不半读', () => {
    const withMore = encode(locus(16, 0, 1), defaultExtras(), ctxWith([
      [0, 0, 1, 1],
      [2, 2, 3, 3]
    ]));
    const truncated = withMore.subarray(0, withMore.length - 8);
    const f = expectFErr(decodePayload(new ByteReader(truncated), ObjType.LOCUS, DEFAULT_DECODE_CTX));
    expect(f.reason).toBe('payload_overrun');
    expect(String(f.detail?.['field'])).toMatch(/^cached_curve_/);
  });

  it('sample_count 负值饱和成 0（内核两条都判失败），极大值饱和到 u32 上界', () => {
    expect(new ByteReader(encode(locus(-5, 0, 1))).u32()).toBe(0);
    expect(new ByteReader(encode(locus(5e12, 0, 1))).u32()).toBe(4294967295);
  });
});

describe('payload：ITERATION（第 7.7 节⑤⑥）', () => {
  it('四个 u32 原样往返，image_count 由 initial_count 推导', () => {
    const params: Params = { type: ObjType.ITERATION, value: { depth: 5, depthSource: 0, initialCount: 3 } };
    const bytes = encode(params);
    expect(bytes.length).toBe(16);
    const r = new ByteReader(bytes);
    expect(r.u32()).toBe(5);
    expect(r.u32()).toBe(0);
    expect(r.u32()).toBe(3);
    expect(r.u32()).toBe(3); // 写出的 image_count == initial_count
    roundtrip(params);
  });

  it('image_count ≠ initial_count 即 chunk 损坏，不取较小者', () => {
    const w = new ByteWriter();
    w.u32(4).u32(0).u32(3).u32(2);
    const f = expectFErr(decodePayload(new ByteReader(w.take()), ObjType.ITERATION, DEFAULT_DECODE_CTX));
    expect(f.reason).toBe('iteration_counts_mismatch');
    expect(f.detail).toEqual({ initialCount: 3, imageCount: 2 });
  });

  it('depth_source 非 0 时是 PARAMETER 的页内 id，原样交回内核去查角色', () => {
    roundtrip({ type: ObjType.ITERATION, value: { depth: 1, depthSource: 17, initialCount: 2 } });
  });

  it('深度超出 u32 时饱和；非正深度留给内核拒绝而不是在这里改写', () => {
    expect(new ByteReader(encode({ type: ObjType.ITERATION, value: { depth: -1, depthSource: 0, initialCount: 1 } })).u32()).toBe(0);
    const zero = encode({ type: ObjType.ITERATION, value: { depth: 0, depthSource: 0, initialCount: 1 } });
    expect(expectFOk(decodePayload(new ByteReader(zero), ObjType.ITERATION, DEFAULT_DECODE_CTX)).params).toEqual({
      type: ObjType.ITERATION,
      value: { depth: 0, depthSource: 0, initialCount: 1 }
    });
  });
});

describe('payload：CALCULATION 与 PARAMETER（第 7.6 节 + 8.7）', () => {
  const tokens: ExprToken[] = [
    { op: RpnOp.PUSH_NUMBER, value: 3.5 },
    { op: RpnOp.PUSH_MEASURE, id: 7 },
    { op: RpnOp.PUSH_PARAM, id: 9 },
    { op: RpnOp.PUSH_CONST, c: ConstId.PI },
    { op: RpnOp.PUSH_CONST, c: ConstId.E },
    { op: RpnOp.BINOP, id: BinOpId.ADD },
    { op: RpnOp.BINOP, id: BinOpId.MOD },
    { op: RpnOp.UNOP, id: UnOpId.NEG },
    { op: RpnOp.UNOP, id: UnOpId.SGN },
    { op: RpnOp.FUNC, id: FuncId.MIN, arity: 3 },
    { op: RpnOp.FUNC, id: FuncId.MAX, arity: 1 },
    { op: RpnOp.FUNC, id: FuncId.POW, arity: 2 },
    { op: RpnOp.FUNC, id: FuncId.ATAN2, arity: 2 },
    { op: RpnOp.FUNC, id: FuncId.LOG, arity: 2 }
  ];

  it('七种 opcode 全排一遍，字节长度与 exprByteLength 一致', () => {
    const calc: Params = {
      type: ObjType.CALCULATION,
      value: { decimals: 2, anchor: { x: 5, y: 6 }, angleUnit: 'deg', expr: tokens }
    };
    const bytes = encode(calc);
    const exprLen = new DataView(bytes.buffer).getUint32(1, true);
    expect(exprLen).toBe(exprByteLength(tokens));
    expect(bytes.length).toBe(1 + 4 + exprLen + 16 + 1);
    roundtrip(calc);
  });

  it('token 流逐字节还原：opcode 与附加字节顺序同 8.7', () => {
    const only: ExprToken[] = [{ op: RpnOp.PUSH_NUMBER, value: 2 }];
    const calc: Params = {
      type: ObjType.CALCULATION,
      value: { decimals: 0, anchor: { x: 0, y: 0 }, angleUnit: 'rad', expr: only }
    };
    const bytes = encode(calc);
    const r = new ByteReader(bytes.subarray(5, 5 + exprByteLength(only)));
    expect(r.u16()).toBe(1);
    expect(r.u8()).toBe(RpnOp.PUSH_NUMBER);
    expect(r.f64()).toBe(2);
  });

  it('angle_unit 追加段缺省为度（第 7.6 节），anchor 缺省 (0,0)', () => {
    const w = new ByteWriter();
    w.u8(4);
    const one: ExprToken[] = [{ op: RpnOp.BINOP, id: BinOpId.ADD }];
    const body = new ByteWriter();
    encodeExpr(body, one);
    w.u32(body.length).raw(body.take());
    const out = expectFOk(decodePayload(new ByteReader(w.take()), ObjType.CALCULATION, DEFAULT_DECODE_CTX));
    expect(out.params).toEqual({
      type: ObjType.CALCULATION,
      value: { decimals: 4, anchor: { x: 0, y: 0 }, angleUnit: 'deg', expr: one }
    });
  });

  it('opcode / 算子 / 函数 / 常量 / arity / id 的取值范围在解码器收口', () => {
    const mk = (body: Uint8Array): Uint8Array => {
      const w = new ByteWriter();
      w.u8(2).u32(body.length).raw(body);
      return w.take();
    };
    const decodeCalc = (body: Uint8Array) =>
      decodePayload(new ByteReader(mk(body)), ObjType.CALCULATION, DEFAULT_DECODE_CTX);

    let w = new ByteWriter();
    w.u16(1).u8(0x09);
    expect(expectFErr(decodeCalc(w.take())).reason).toBe('bad_opcode');

    w = new ByteWriter();
    w.u16(1).u8(RpnOp.BINOP).u8(99);
    expect(expectFErr(decodeCalc(w.take())).reason).toBe('bad_binop');

    w = new ByteWriter();
    w.u16(1).u8(RpnOp.UNOP).u8(16);
    expect(expectFErr(decodeCalc(w.take())).reason).toBe('bad_unop');

    w = new ByteWriter();
    w.u16(1).u8(RpnOp.FUNC).u8(5).u8(2);
    expect(expectFErr(decodeCalc(w.take())).reason).toBe('bad_func');

    w = new ByteWriter();
    w.u16(1).u8(RpnOp.PUSH_CONST).u8(2);
    expect(expectFErr(decodeCalc(w.take())).reason).toBe('bad_const');

    w = new ByteWriter();
    w.u16(1).u8(RpnOp.FUNC).u8(FuncId.POW).u8(3);
    expect(expectFErr(decodeCalc(w.take())).reason).toBe('bad_arity');

    w = new ByteWriter();
    w.u16(1).u8(RpnOp.PUSH_MEASURE).u32(0);
    expect(expectFErr(decodeCalc(w.take())).reason).toBe('id_out_of_range');

    w = new ByteWriter();
    w.u16(1).u8(RpnOp.PUSH_PARAM).u32(1);
    expect(expectFOk(decodeCalc(w.take())).params).toMatchObject({
      value: { expr: [{ op: RpnOp.PUSH_PARAM, id: 1 }] }
    });
  });

  it('token 数超过 expr 区段 → expr_overrun；expr 尾部多余字节 → 跳过', () => {
    const w = new ByteWriter();
    w.u16(2).u8(RpnOp.PUSH_NUMBER).f64(1);
    const out = expectFErr(
      decodePayload(new ByteReader(mkCalc(w.take())), ObjType.CALCULATION, DEFAULT_DECODE_CTX)
    );
    expect(out.reason).toBe('expr_overrun');

    const w2 = new ByteWriter();
    w2.u16(1).u8(RpnOp.PUSH_NUMBER).f64(1).u8(0xee).u8(0xee);
    const okOut = expectFOk(decodePayload(new ByteReader(mkCalc(w2.take())), ObjType.CALCULATION, DEFAULT_DECODE_CTX));
    expect(okOut.params).toMatchObject({ value: { expr: [{ op: RpnOp.PUSH_NUMBER, value: 1 }] } });
  });

  it('expr_len 大于剩余字节 → payload_overrun', () => {
    const w = new ByteWriter();
    w.u8(2).u32(4096).u8(RpnOp.PUSH_NUMBER);
    const f = expectFErr(decodePayload(new ByteReader(w.take()), ObjType.CALCULATION, DEFAULT_DECODE_CTX));
    expect(f.reason).toBe('payload_overrun');
    expect(f.detail?.['field']).toBe('expr');
  });

  it('PARAMETER：value/min/max/step/animated/anim_speed + 追加 decimals/anchor', () => {
    const params: Params = {
      type: ObjType.PARAMETER,
      value: { value: 3, min: 0, max: 10, step: 0.5, decimals: 4, anchor: { x: 1, y: 2 } }
    };
    const extras = { ...defaultExtras(), animated: true, animSpeed: 1.25 };
    expect(encode(params, extras).length).toBe(8 * 4 + 1 + 8 + 1 + 16);
    roundtrip(params, extras);
  });

  it('PARAMETER 的旧文件：decimals 取 2、anchor 取 (0,0)（第 7.6 节）', () => {
    const w = new ByteWriter();
    w.f64(1).f64(0).f64(5).f64(0).u8(1).f64(2);
    const out = expectFOk(decodePayload(new ByteReader(w.take()), ObjType.PARAMETER, DEFAULT_DECODE_CTX));
    expect(out.params).toEqual({
      type: ObjType.PARAMETER,
      value: { value: 1, min: 0, max: 5, step: 0, decimals: 2, anchor: { x: 0, y: 0 } }
    });
    expect(out.extras).toEqual({ unitOverride: '', animated: true, animSpeed: 2 });
  });

  it('animated 的非零任意值都算「参与动画」，unit_override 空串走默认', () => {
    const w = new ByteWriter();
    w.f64(0).f64(0).f64(1).f64(0).u8(3).f64(0).u8(2).f64(1).f64(2);
    const out = expectFOk(decodePayload(new ByteReader(w.take()), ObjType.PARAMETER, DEFAULT_DECODE_CTX));
    expect(out.extras.animated).toBe(true);
    expect(out.params).toMatchObject({ value: { decimals: 2, anchor: { x: 1, y: 2 } } });
  });
});

function mkCalc(exprBody: Uint8Array): Uint8Array {
  const w = new ByteWriter();
  w.u8(2).u32(exprBody.length).raw(exprBody).f64(0).f64(0).u8(0);
  return w.take();
}

describe('payload：解码上下文的边界', () => {
  it('未实现的类型编号没有 codec，直接回 internal 而不是崩', () => {
    const f = expectFErr(decodePayload(new ByteReader(new Uint8Array(0)), ObjType.LABEL, DEFAULT_DECODE_CTX));
    expect(f.reason).toBe('internal');
    expect(f.detail?.['type']).toBe(ObjType.LABEL);
  });

  it('解码不会把读穿的粘性错误留给下一个对象：每个对象用自己的子读取器', () => {
    const bytes = new Uint8Array([1, 2]);
    const a = decodePayload(new ByteReader(bytes, 0, 2), ObjType.FREE_POINT, DEFAULT_DECODE_CTX);
    const b = decodePayload(new ByteReader(bytes, 0, 2), ObjType.FREE_POINT, DEFAULT_DECODE_CTX);
    expect(a.ok).toBe(false);
    expect(b.ok).toBe(false);
    expect(expectFErr(b).detail?.['need']).toBe(8);
  });
});

const anchor = { x: 1.5, y: -2.5 };

/**
 * 每个可解码类型一个探针。「有定义的」类型一律给出非零字段，因此下面那条
 * 「非空 params 必写出非零字节」能抓住 encoder switch 里漏掉的 case——
 * 漏掉时它会安静地走 default 写出 0 字节，文件里看着合法，读回来全丢。
 */
const PROBES: readonly Params[] = [
  { type: ObjType.FREE_POINT, value: { x: 3, y: 4 } },
  { type: ObjType.POINT_ON_PATH, value: { t: 0.25 } },
  { type: ObjType.INTERSECTION, value: { branch: 1 } },
  { type: ObjType.ARC_ON_CIRCLE, value: { t0: 0.5, t1: 2 } },
  { type: ObjType.LOCUS, value: { sampleCount: 64, tMin: null, tMax: null } },
  { type: ObjType.ITERATION, value: { depth: 3, depthSource: 0, initialCount: 2 } },
  { type: ObjType.MEASURE_LENGTH, value: { decimals: 2, anchor } },
  { type: ObjType.MEASURE_DISTANCE, value: { decimals: 0, anchor } },
  { type: ObjType.MEASURE_ANGLE, value: { decimals: 1, anchor, angleUnit: 'rad', fullCircle: true } },
  { type: ObjType.MEASURE_AREA, value: { decimals: 4, anchor } },
  { type: ObjType.MEASURE_PERIMETER, value: { decimals: 3, anchor } },
  { type: ObjType.MEASURE_COORD, value: { decimals: 5, anchor } },
  { type: ObjType.MEASURE_SLOPE, value: { decimals: 6, anchor } },
  { type: ObjType.MEASURE_RATIO, value: { decimals: 7, anchor } },
  {
    type: ObjType.TRANSFORM_IMAGE,
    value: { kind: 'rotate', dx: 7, dy: 8, value: 0.5, center: anchor }
  },
  {
    type: ObjType.CALCULATION,
    value: { decimals: 2, anchor, angleUnit: 'rad', expr: [{ op: RpnOp.PUSH_NUMBER, value: 1 }] }
  },
  { type: ObjType.PARAMETER, value: { value: 1, min: 0, max: 2, step: 0.5, decimals: 3, anchor } },
  noParams(ObjType.MIDPOINT),
  noParams(ObjType.PERP_FOOT),
  noParams(ObjType.SYMMEDIAN_POINT),
  noParams(ObjType.ISOGONAL_CONJUGATE),
  noParams(ObjType.ORTHOCENTER),
  noParams(ObjType.INCENTER),
  noParams(ObjType.CIRCUMCENTER),
  noParams(ObjType.CENTROID),
  noParams(ObjType.EXCENTER),
  noParams(ObjType.GERGONNE_POINT),
  noParams(ObjType.NAGEL_POINT),
  noParams(ObjType.HARMONIC_CONJUGATE),
  noParams(ObjType.INVERSE_POINT),
  noParams(ObjType.SPIRAL_CENTER),
  noParams(ObjType.EULER_LINE),
  noParams(ObjType.SIMSON_LINE),
  noParams(ObjType.RADICAL_AXIS),
  noParams(ObjType.POLAR_LINE),
  noParams(ObjType.CIRCUMCIRCLE),
  noParams(ObjType.INCIRCLE),
  noParams(ObjType.NINE_POINT_CIRCLE),
  noParams(ObjType.EXCIRCLE),
  noParams(ObjType.BROCARD_FIRST),
  noParams(ObjType.BROCARD_SECOND),
  noParams(ObjType.SEGMENT),
  noParams(ObjType.RAY),
  noParams(ObjType.LINE),
  noParams(ObjType.VECTOR),
  noParams(ObjType.PERPENDICULAR),
  noParams(ObjType.PARALLEL),
  noParams(ObjType.SYMMEDIAN),
  { type: ObjType.ANGLE_BISECTOR, value: { branch: 1 } },
  { type: ObjType.EQUAL_ANGLE_RAY, value: { branch: 1 } },
  { type: ObjType.DIVIDE_POINT, value: { n: 3, k: 2 } },
  { type: ObjType.DIVIDE_RAY, value: { n: 4, k: 3, branch: 1 } },
  { type: ObjType.TANGENT_LINE, value: { branch: 1 } },
  { type: ObjType.COMMON_TANGENT, value: { branch: 3 } },
  noParams(ObjType.CUT_POINT),
  noParams(ObjType.CIRCLE_CP),
  noParams(ObjType.CIRCLE_CR),
  noParams(ObjType.CIRCLE_3P),
  noParams(ObjType.ARC_3P),
  noParams(ObjType.POLYGON),
  noParams(ObjType.POLYGON_INTERIOR),
  noParams(ObjType.CIRCLE_INTERIOR),
  noParams(ObjType.SECTOR_INTERIOR),
  noParams(ObjType.BOW_INTERIOR),
  { type: ObjType.TEXT, value: { text: '直角三角形 \\(a^2+b^2=c^2\\)', anchor } },
  { type: ObjType.INK, value: { points: [{ x: 1, y: 2 }, { x: 3, y: 4 }], color: 0x11223344, width: 0.25 } },
  {
    type: ObjType.COORD_SYSTEM,
    value: { origin: anchor, unit: 0.5, rotation: 0.25, bounded: true, xMin: -3, xMax: 4, yMin: -2, yMax: 5, showGrid: true, gridStep: 0.5 }
  },
  {
    type: ObjType.FUNCTION,
    value: { source: 'x^2', expr: [{ op: RpnOp.PUSH_PARAM, id: 0xffffffff }, { op: RpnOp.PUSH_NUMBER, value: 2 }, { op: RpnOp.BINOP, id: 4 }], xMin: -3, xMax: 3, sampleCount: 128 }
  },
  {
    type: ObjType.SVG_IMAGE,
    value: {
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>',
      x: 1.5,
      y: -2.5,
      width: 3,
      height: 2
    }
  }
];

describe('payload：codec 覆盖 EVALUATORS 的每一个类型', () => {
  const evaluatorTypes = Object.keys(EVALUATORS)
    .map((k) => Number(k))
    .sort((a, b) => a - b);
  const probeTypes = PROBES.map((p) => p.type).sort((a, b) => a - b);

  it('探针集合 === 求值器集合：少一个类型就是 codec 缺位', () => {
    expect(probeTypes).toEqual(evaluatorTypes);
    expect(probeTypes.length).toBe(new Set(probeTypes).size);
  });

  for (const probe of PROBES) {
    const name = ObjType[probe.type];
    const bytes = encode(probe);
    if (Object.keys(probe.value).length === 0) {
      it(`${name}：8.4 的空 payload 确实一个字都不写`, () => expect(bytes.length).toBe(0));
    } else {
      it(`${name}：非空定义写出 ${bytes.length} 字节并逐字段读回`, () => {
        expect(bytes.length).toBeGreaterThan(0);
        roundtrip(probe);
      });
    }
  }
});
