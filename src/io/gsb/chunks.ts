import { ByteReader, ByteWriter } from './bytes';
import { ferr, fok, type Fault, type FResult } from './fault';
import { decodeRecord, encodeRecord } from './record';
import { DEFAULT_DECODE_CTX, NO_ENCODE_CTX, type DecodeCtx, type EncodeCtx } from './payload';
import {
  defaultDocs,
  defaultMeta,
  defaultView,
  type DocsRecord,
  type MetaRecord,
  type ObjectRecord,
  type PageRecord,
  type ViewRecord
} from './model';

/**
 * META / DOCS / VIEW / PAGE 四种 chunk 的 payload 编解码（8.4）。
 *
 * 每个解码器都只管自己那段字节：`parseFrame` 已经把 chunk 圈成独立小世界，
 * 所以这里读穿了也只废掉这一个 chunk（8.8 的「按 chunk 宽容恢复」）。
 * PAGE 的截断另说——OBJECT 记录没有总长前缀，一条记录读短就再也找不到下一条的边界，
 * 因此那种情形只保留已读到的对象并停手（`truncated` 标记由调用方转成报告）。
 */

export function encodeMeta(w: ByteWriter, m: MetaRecord): void {
  w.str(m.title).str(m.author);
  w.i64(BigInt(Math.trunc(m.createdAt)));
  w.i64(BigInt(Math.trunc(m.modifiedAt)));
  w.str(m.appVersion);
}

export function decodeMeta(r: ByteReader): FResult<MetaRecord> {
  const m = defaultMeta(0);
  m.title = r.str();
  m.author = r.str();
  m.createdAt = numberOf(r.i64());
  m.modifiedAt = numberOf(r.i64());
  m.appVersion = r.str();
  if (r.failed) return inner(r, 'META');
  r.drain();
  return fok(m);
}

export function encodeDocs(w: ByteWriter, d: DocsRecord): void {
  w.u8(d.defaultUnit).u8(d.angleUnit);
  w.str(d.defaultFont);
  w.f32(d.defaultFontSize);
  w.u8(d.snapEnabled ? 1 : 0).u8(d.snapToGrid ? 1 : 0).u8(d.snapToObject ? 1 : 0);
  w.f64(d.gridSpacing);
  w.u32(d.pageCount);
  // 尾部追加（version_minor=1）：旧读取器按 payload_len 跳过这一字节，缺省 2 位小数
  w.u8(d.defaultDecimals);
}

export function decodeDocs(r: ByteReader): FResult<DocsRecord> {
  const d = defaultDocs(0);
  d.defaultUnit = r.u8();
  d.angleUnit = r.u8();
  d.defaultFont = r.str();
  d.defaultFontSize = r.f32();
  d.snapEnabled = r.u8() !== 0;
  d.snapToGrid = r.u8() !== 0;
  d.snapToObject = r.u8() !== 0;
  d.gridSpacing = r.f64();
  d.pageCount = r.u32();
  // 尾部追加字段：旧 DOCS 没有这一字节，缺了不算损坏（u8Or 不记错误）
  d.defaultDecimals = r.u8Or(2);
  if (r.failed) return inner(r, 'DOCS');
  // 追加字段（未来的单位表、未来的吸附模式）按 8.4 的前向兼容原则跳过
  r.drain();
  return fok(d);
}

export function encodeView(w: ByteWriter, v: ViewRecord): void {
  w.f64(v.scale);
  w.f64(v.origin.x).f64(v.origin.y);
  w.u8(v.gridMode);
  w.u32(v.bgColor);
}

export function decodeView(r: ByteReader): ViewRecord {
  const v = defaultView();
  v.scale = r.f64();
  v.origin = { x: r.f64(), y: r.f64() };
  v.gridMode = r.u8();
  v.bgColor = r.u32();
  return v;
}

export function encodePage(w: ByteWriter, page: PageRecord, ctxFor?: (rec: ObjectRecord) => EncodeCtx): void {
  w.u32(page.pageId);
  w.str(page.name);
  w.u32(page.flags);
  encodeView(w, page.view);
  w.u32(page.objects.length);
  // 缓存字段（matrix / cached_polyline）由写方按求值同源现算；不给 ctx 就写恒等与空曲线，
  // 读取方一律丢弃并重算，因此两种写法读回来的几何相同（第 7.5 / 7.7 节）
  for (const rec of page.objects) encodeRecord(w, rec, ctxFor?.(rec) ?? NO_ENCODE_CTX);
}

/**
 * 解出一个 PAGE 的 payload。
 * OBJECT 记录没有总长前缀，一条记录读穿就再也找不到下一条的边界：
 * 因此遇到截断只停下、不放弃整页——已读到的对象照常返回，`stop` 给出原因，
 * 没读到的条数（`objectCount - objects.length`）由调用方记进报告。
 */
export interface PageDecode {
  readonly page: PageRecord;
  readonly objectCount: number;
  /** 解析在第 N 条记录停下的原因（截断类）；null = 声明的对象全部读到 */
  readonly stop: Fault | null;
}

export function decodePage(r: ByteReader, ctx: DecodeCtx = DEFAULT_DECODE_CTX): FResult<PageDecode> {
  const pageId = r.u32();
  const name = r.str();
  const flags = r.u32();
  const view = decodeView(r);
  const objectCount = r.u32();
  if (r.failed) return inner(r, 'PAGE');
  const objects: PageRecord['objects'] = [];
  let stop: Fault | null = null;
  for (let i = 0; i < objectCount; i++) {
    const rec = decodeRecord(r, ctx);
    if (!rec.ok) {
      stop = rec.error;
      break;
    }
    // 单条「定义解不出」不是这里的错误：record 已把它降级成 foreign 并保留字节
    objects.push(rec.value);
  }
  r.drain();
  return fok({ page: { pageId, name, flags, view, objects }, objectCount, stop });
}

/** i64 落回 JS number：超出安全整数就贴边界，宁可显示一个离谱的时间也不要 NaN */
function numberOf(v: bigint): number {
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
  if (v < BigInt(Number.MIN_SAFE_INTEGER)) return Number.MIN_SAFE_INTEGER;
  return Number(v);
}

function inner(r: ByteReader, chunk: string): FResult<never> {
  const e = r.error;
  const cause = e === null || e.ok ? undefined : e.error;
  return ferr(cause?.reason ?? 'truncated', { chunk, reading: cause?.detail?.['reading'] });
}
