import {
  encodePayload,
  decodePayload,
  DEFAULT_DECODE_CTX,
  NO_ENCODE_CTX,
  type DecodeCtx,
  type EncodeCtx
} from './payload';
import { ByteReader, ByteWriter } from './bytes';
import { ferr, fok, type FResult } from './fault';
import { ObjType } from '../../core/index';
import { classifyType, defaultStyle, type ObjectRecord, type StyleRecord } from './model';

/**
 * 8.4 的 OBJECT 记录与 STYLE。
 *
 * **记录没有总长前缀**（8.4 如此），这决定了两件事：
 * 1. 头部与 STYLE 的宽度**永远不能再改**——读取方是靠「定宽字段 + STR 长度前缀」把游标推到
 *    `payload_len` 的，中间插一个字段就会把后面的字段整体挪位，旧文件与新文件无法共存。
 * 2. 将来要加字段，只有两条路：加进 payload 尾部（payload 有 `payload_len` 定界，
 *    旧读取器按 8.4 的前向兼容规则 drain 掉多余字节即可，正是第 7 章那套追加方案），
 *    或者占用 8.5 的保留 flag 位 / 另立一个 chunk 类型。
 * 这条边界记进 `FORMAT.md`，因为它约束的是 M5/M8 能怎么写格式。
 *
 * 枚举值的校验口径按「错了会不会算错几何」划分（ARCHITECTURE 第 9 节）：
 * 求值层枚举（opcode、transform kind、角度口径）在解码器收口，越界即丢弃对象；
 * 显示层枚举（line_style / point_style / font_flags / flags 保留位）**不校验**——
 * 越界只可能来自更新的版本，为一个小数号线型把整个对象丢掉，损失远大于收益。
 */

/** 8.4 STYLE */
export function encodeStyle(w: ByteWriter, s: StyleRecord): void {
  w.u32(s.strokeColor).u32(s.fillColor);
  w.f32(s.lineWidth);
  w.u8(s.lineStyle).u8(s.pointStyle);
  w.f32(s.pointSize);
  w.str(s.fontName);
  w.f32(s.fontSize);
  w.u8(s.fontFlags);
  w.u8(s.labelVisible ? 1 : 0);
  w.f32(s.labelOffset.x).f32(s.labelOffset.y);
  w.i32(s.zOrder);
}

export function decodeStyle(r: ByteReader): StyleRecord {
  const s = defaultStyle();
  s.strokeColor = r.u32();
  s.fillColor = r.u32();
  s.lineWidth = r.f32();
  s.lineStyle = r.u8();
  s.pointStyle = r.u8();
  s.pointSize = r.f32();
  s.fontName = r.str();
  s.fontSize = r.f32();
  s.fontFlags = r.u8();
  s.labelVisible = r.u8() !== 0;
  s.labelOffset = { x: r.f32(), y: r.f32() };
  s.zOrder = r.i32();
  return s;
}

/**
 * 写出一个对象。`ctx` 只服务于两个「定义 + 缓存」同体的类型：
 * TRANSFORM_IMAGE 的 matrix 与 LOCUS 的 cached_polyline 都要求与求值同源（第 7.5 / 7.7 节）。
 */
export function encodeRecord(w: ByteWriter, rec: ObjectRecord, ctx: EncodeCtx = NO_ENCODE_CTX): void {
  const type = rec.kind === 'decoded' ? rec.type : rec.rawType;
  w.u32(rec.id);
  w.u16(type);
  w.u16(rec.flags);
  w.u16(rec.parents.length);
  for (const p of rec.parents) w.u32(p);
  w.str(rec.label);
  encodeStyle(w, rec.style);
  const body = new ByteWriter();
  if (rec.kind === 'decoded') encodePayload(body, rec.params, rec.extras, ctx);
  else body.raw(rec.payload);
  const bytes = body.take();
  w.u32(bytes.length);
  w.raw(bytes);
}

/**
 * 读出一个对象。调用方给 `r` 的范围就是这条记录的字节区间（PAGE 解码器按顺序推游标），
 * 因此这里的任何越界都是真损坏：`object_overrun`。
 *
 * 返回 `foreign` 不是错误——未知类型、未实现类型、解坏的 payload 三种都带着原样字节回来，
 * 由 PAGE 层决定是否连带丢弃依赖者（第 7.4 节的裁决）。
 */
export function decodeRecord(r: ByteReader, ctx: DecodeCtx = DEFAULT_DECODE_CTX): FResult<ObjectRecord> {
  const id = r.u32();
  if (r.failed) return fault(r, 'id');
  if (id < 1) return ferr('id_out_of_range', { id });
  const rawType = r.u16();
  const flags = r.u16();
  const parentCount = r.u16();
  if (r.failed) return fault(r, 'head');
  const parents: number[] = [];
  for (let i = 0; i < parentCount; i++) {
    const p = r.u32();
    if (r.failed) return fault(r, `parent_${i}`);
    parents.push(p);
  }
  const label = r.str();
  if (r.failed) return fault(r, 'label');
  const style = decodeStyle(r);
  if (r.failed) return fault(r, 'style');
  const payloadLen = r.u32();
  if (r.failed) return fault(r, 'payload_len');
  if (!r.has(payloadLen)) return ferr('payload_overrun', { id, need: payloadLen, have: r.remaining });
  // 先取副本再解码：foreign 的三种情形都要**原样**持有这些字节，而解码器会把游标推到自己认到的位置
  const payloadBytes = r.bytes(payloadLen);
  const body = new ByteReader(payloadBytes);

  const head = { id, flags, parents, label, style };
  const cls = classifyType(rawType);
  if (cls === 'unknown_type') return fok({ ...head, kind: 'foreign', rawType, payload: payloadBytes, why: 'unknown_type' });
  if (cls === 'not_implemented') return fok({ ...head, kind: 'foreign', rawType, payload: payloadBytes, why: 'not_implemented' });
  const decoded = decodePayload(body, rawType as ObjType, ctx);
  if (!decoded.ok) {
    // 定义解不出来 = 这个类型今天装不回去。字节仍然保留（why='bad_payload'），
    // 因为「跳过该对象、保留字节、报告」对使用者的损失远小于「整页作废」
    return fok({ ...head, kind: 'foreign', rawType, payload: payloadBytes, why: 'bad_payload' });
  }
  return fok({
    ...head,
    kind: 'decoded',
    type: rawType as ObjType,
    params: decoded.value.params,
    extras: decoded.value.extras
  });
}

function fault(r: ByteReader, field: string): FResult<never> {
  const inner = r.error;
  const reading = inner === null || inner.ok ? undefined : inner.error.detail?.['reading'];
  return ferr('object_overrun', { field, reading });
}
