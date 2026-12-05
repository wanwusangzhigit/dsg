import { describe, expect, it } from 'vitest';
import type { Params } from '../../src/core/objects/params';
import { ObjType } from '../../src/core/objects/types';
import { ByteReader, ByteWriter } from '../../src/io/gsb/bytes';
import {
  decodeDocs,
  decodeMeta,
  decodePage,
  decodeView,
  encodeDocs,
  encodeMeta,
  encodePage,
  encodeView
} from '../../src/io/gsb/chunks';
import { read, write } from '../../src/io/gsb/doc';
import { assembleFile, CHUNK, deriveFlags, HEADER_SIZE, parseFrame, type RawChunk } from '../../src/io/gsb/frame';
import { hasFault, hasWarning } from '../../src/io/gsb/fault';
import {
  ANGLE_UNIT,
  defaultDocs,
  defaultExtras,
  defaultHead,
  defaultMeta,
  defaultStyle,
  defaultView,
  OBJ_FLAG,
  UNIT,
  type DecodedObject,
  type ForeignObject,
  type GsbDocument,
  type ObjectRecord,
  type PageRecord
} from '../../src/io/gsb/model';
import { decodeRecord, encodeRecord, encodeStyle } from '../../src/io/gsb/record';
import { linkPage, sceneEncodeCtx, unlinkPage } from '../../src/io/gsb/link';
import type { EncodeCtx } from '../../src/io/gsb/payload';
import { point, vector } from '../core/helpers';
import { expectFErr, expectFault, expectFOk } from './helpers';

const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const seg = (): Params => ({ type: ObjType.SEGMENT, value: {} });
const mid = (): Params => ({ type: ObjType.MIDPOINT, value: {} });
const translate = (dx: number, dy: number): Params => ({
  type: ObjType.TRANSFORM_IMAGE,
  value: { kind: 'translate', dx, dy, value: 0, center: { x: 0, y: 0 } }
});

function decoded(id: number, params: Params, parents: number[] = [], label = ''): DecodedObject {
  return { ...defaultHead(id), kind: 'decoded', id, type: params.type, params, extras: defaultExtras(), parents, label };
}

function foreign(id: number, rawType: number, payload: number[], why: ForeignObject['why'] = 'unknown_type'): ForeignObject {
  return { ...defaultHead(id), kind: 'foreign', id, rawType, payload: new Uint8Array(payload), why, parents: [], label: '' };
}

function recordBytes(rec: ObjectRecord, ctx?: EncodeCtx): Uint8Array {
  const w = new ByteWriter();
  encodeRecord(w, rec, ctx);
  return w.take();
}

function page(pageId: number, objects: ObjectRecord[], name = `页${pageId}`): PageRecord {
  return { pageId, name, flags: 0, view: defaultView(), objects };
}

function doc(pages: PageRecord[], opaque: RawChunk[] = []): GsbDocument {
  return { meta: defaultMeta(1700000000000), docs: defaultDocs(pages.length), pages, opaque };
}

/**
 * 独立于 parseFrame 再走一遍 chunk 表（8.3）：这几条用例要指出「某个字节在文件里的位置」，
 * 而 parseFrame 只交出 chunk 内容。两处对同一段字节的独立解释本身就是对分帧的交叉校验。
 */
function payloadAt(bytes: Uint8Array, name: string): number {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = HEADER_SIZE;
  while (pos + 8 <= bytes.length) {
    const type = String.fromCharCode(bytes[pos]!, bytes[pos + 1]!, bytes[pos + 2]!, bytes[pos + 3]!);
    const length = dv.getUint32(pos + 4, true);
    if (type === name) return pos + 8;
    pos += 8 + ((length + 3) & ~3);
  }
  throw new Error(`chunk ${name} 不在文件里`);
}

/** framing 完好、内容不足：换掉某个 chunk 的 payload 并重打包（8.8 逐 chunk 恢复那一档） */
function replaceChunk(bytes: Uint8Array, name: string, payload: Uint8Array): Uint8Array {
  const frame = expectFOk(parseFrame(bytes));
  return assembleFile(frame.chunks.map((c) => (c.type === name ? { ...c, payload } : c)));
}

/** 首个与末个不同字节之间的距离；0 表示完全相同。用来证明「只有定宽的那段缓存变了」 */
function diffSpan(a: Uint8Array, b: Uint8Array): number {
  expect(a.length, '长度必须相同才有跨度可比').toBe(b.length);
  const at = Array.from(a.keys()).filter((i) => a[i] !== b[i]);
  return at.length === 0 ? 0 : at[at.length - 1]! - at[0]!;
}

describe('record：8.4 的 OBJECT 记录布局', () => {
  it('定宽字段逐字节对号：id u32、type u16、flags u16、parent_count u16、parents u32[]', () => {
    const bytes = recordBytes(decoded(7, free(0, 0), [3, 4], 'A'));
    const r = new ByteReader(bytes);
    expect(r.u32()).toBe(7);
    expect(r.u16()).toBe(ObjType.FREE_POINT);
    expect(r.u16()).toBe(OBJ_FLAG.visible);
    expect(r.u16()).toBe(2);
    expect(r.u32()).toBe(3);
    expect(r.u32()).toBe(4);
    expect(r.u32()).toBe(1); // label 的字节数
    expect(r.u8()).toBe('A'.charCodeAt(0));
  });

  it('STYLE 在 label 之后、payload_len 之前；f32 字段读回即 f32 精度', () => {
    const rec = decoded(1, free(0, 0));
    rec.style.lineWidth = 1.5;
    rec.style.fontSize = 9.5;
    rec.style.zOrder = -3;
    const out = expectFOk(decodeRecord(new ByteReader(recordBytes(rec))));
    expect(out.style).toEqual(rec.style);
  });

  it('记录往返：decoded 与 foreign 两种都逐字段一致', () => {
    for (const rec of [decoded(1, free(2, 3), [9], '△'), foreign(2, 0x0fff, [1, 2, 3, 4])]) {
      const out = expectFOk(decodeRecord(new ByteReader(recordBytes(rec))));
      expect(out).toEqual(rec);
    }
  });

  it('type 没编过号 → foreign(unknown_type)，payload 一个字节不改', () => {
    const out = expectFOk(decodeRecord(new ByteReader(recordBytes(foreign(5, 0x0fff, [9, 8, 7, 6])))));
    const rec = out as ForeignObject;
    expect(rec.kind).toBe('foreign');
    expect(rec.why).toBe('unknown_type');
    expect([...rec.payload]).toEqual([9, 8, 7, 6]);
  });

  it('type 认识但求值器没实现（LABEL）→ foreign(not_implemented)，显示字段仍读到', () => {
    const out = expectFOk(decodeRecord(new ByteReader(recordBytes(foreign(6, ObjType.LABEL, [0, 0, 0, 0])))));
    const got = out as ForeignObject;
    expect(got.why).toBe('not_implemented');
    expect(got.id).toBe(6);
    expect(got.flags).toBe(OBJ_FLAG.visible);
    expect(got.style).toEqual(defaultStyle());
  });

  it('payload 解坏 → foreign(bad_payload) 而不是整条记录作废', () => {
    const w = new ByteWriter();
    w.u32(8).u16(ObjType.MEASURE_LENGTH).u16(OBJ_FLAG.visible).u16(1).u32(3);
    w.str('');
    const style = new ByteWriter();
    encodeStyle(style, defaultStyle());
    w.raw(style.take());
    w.u32(2).u8(3).u8(0); // decimals 后面本该还有 unit_override STR，这里只给 2 字节
    const out = expectFOk(decodeRecord(new ByteReader(w.take())));
    const rec = out as ForeignObject;
    expect(rec.kind).toBe('foreign');
    expect(rec.why).toBe('bad_payload');
    expect([...rec.payload]).toEqual([3, 0]);
  });

  it('id 为 0 不是合法身份（3.2：页内 id 从 1 起）', () => {
    expectFault(decodeRecord(new ByteReader(recordBytes(decoded(0, free(0, 0))))), 'id_out_of_range');
  });

  it('记录读穿 → object_overrun，detail.field 指到断在哪一段', () => {
    const full = recordBytes(decoded(1, free(0, 0), [2, 3], '标签'));
    // 头 10 字节 + 第一个 parent 4 字节 = 14，第二个 parent 只剩 0 字节可读
    const inParents = expectFErr(decodeRecord(new ByteReader(full.subarray(0, 14))));
    expect(inParents.reason).toBe('object_overrun');
    expect(inParents.detail?.['field']).toBe('parent_1');
    // label 的长度前缀占 18..21，停在 20 就是断在这个字段上
    const inLabel = expectFErr(decodeRecord(new ByteReader(full.subarray(0, 20))));
    expect(inLabel.detail?.['field']).toBe('label');
  });

  it('payload_len 声称的字节比剩余的多 → payload_overrun', () => {
    const w = new ByteWriter();
    w.u32(1).u16(ObjType.FREE_POINT).u16(0).u16(0);
    w.str('');
    const style = new ByteWriter();
    encodeStyle(style, defaultStyle());
    w.raw(style.take());
    w.u32(64).f64(0);
    const f = expectFErr(decodeRecord(new ByteReader(w.take())));
    expect(f.reason).toBe('payload_overrun');
    expect(f.detail?.['need']).toBe(64);
    expect(f.detail?.['have']).toBe(8);
  });

  it('8.5 的保留位与显示层枚举越界都不拒绝：照原值读回，交由文档层报告', () => {
    const rec = decoded(1, free(0, 0));
    rec.flags = 0x8000;
    rec.style.lineStyle = 9;
    rec.style.pointStyle = 200;
    const out = expectFOk(decodeRecord(new ByteReader(recordBytes(rec))));
    expect(out.flags).toBe(0x8000);
    expect(out.style.lineStyle).toBe(9);
    expect(out.style.pointStyle).toBe(200);
  });

  it('matrix 是缓存不是定义：写出取父几何，读回即丢（第 7.5 节）', () => {
    const rec = decoded(4, translate(0, 0), [1, 3]);
    // 没有场景可取 → 按字面 dx/dy（此处为 0）写矩阵；有场景 → 按父向量写。差异只落在定宽的 48 字节上
    const bare = recordBytes(rec);
    const cached = recordBytes(rec, { self: null, args: [point({ x: 0, y: 0 }), vector({ x: 0, y: 0 }, { x: 5, y: -1 })] });
    const span = diffSpan(bare, cached);
    expect(span).toBeGreaterThan(0);
    expect(span).toBeLessThan(48);
    expect(expectFOk(decodeRecord(new ByteReader(cached)))).toEqual(rec);
    expect(expectFOk(decodeRecord(new ByteReader(bare)))).toEqual(rec);
  });
});

describe('chunks：META / DOCS / VIEW / PAGE', () => {
  it('META 往返：i64 时间戳落回 number', () => {
    const m = {
      ...defaultMeta(0),
      title: '圆的演化',
      author: '×',
      createdAt: 1700000000123,
      modifiedAt: 1700000000456,
      appVersion: '0.0.1'
    };
    const w = new ByteWriter();
    encodeMeta(w, m);
    expect(expectFOk(decodeMeta(new ByteReader(w.take())))).toEqual(m);
  });

  it('META 的时间戳越过安全整数时贴边界，不产 NaN', () => {
    const w = new ByteWriter();
    w.str('');
    w.str('');
    w.i64(2n ** 62n);
    w.i64(-(2n ** 62n));
    w.str('');
    const m = expectFOk(decodeMeta(new ByteReader(w.take())));
    expect(m.createdAt).toBe(Number.MAX_SAFE_INTEGER);
    expect(m.modifiedAt).toBe(Number.MIN_SAFE_INTEGER);
  });

  it('DOCS 往返带 default_decimals；旧文件缺这一字节按 2 位缺省；再往后的追加字节 drain 掉', () => {
    const d = { ...defaultDocs(3), defaultUnit: UNIT.px, angleUnit: ANGLE_UNIT.rad, gridSpacing: 2.5, snapToObject: true, defaultDecimals: 5 };
    const w = new ByteWriter();
    encodeDocs(w, d);
    w.raw(new Uint8Array([1, 2, 3, 4, 5]));
    const out = expectFOk(decodeDocs(new ByteReader(w.take())));
    expect(out).toEqual(d);

    // 旧 DOCS 到 page_count 为止：缺追加字段是合法情形，不是损坏（u8Or 不记错误）
    const old = new ByteWriter();
    encodeDocs(old, d);
    const all = old.take();
    const legacy = expectFOk(decodeDocs(new ByteReader(all.subarray(0, all.length - 1))));
    expect(legacy.defaultDecimals).toBe(2);
    expect(legacy.gridSpacing).toBe(2.5);
  });

  it('DOCS 读穿 → truncated 带 chunk 名，不产半成品记录', () => {
    const w = new ByteWriter();
    w.u8(0).u8(0).str('');
    const f = expectFErr(decodeDocs(new ByteReader(w.take())));
    expect(f.reason).toBe('truncated');
    expect(f.detail?.['chunk']).toBe('DOCS');
  });

  it('VIEW 是内嵌结构，不单列 chunk', () => {
    const v = { scale: 2.5, origin: { x: -10, y: 20 }, gridMode: 2, bgColor: 0x10203040 };
    const w = new ByteWriter();
    encodeView(w, v);
    const r = new ByteReader(w.take());
    expect(decodeView(r)).toEqual(v);
    expect(r.atEnd()).toBe(true);
  });

  it('PAGE 往返：三个对象（含 foreign）顺序与内容不变', () => {
    const p = page(1, [decoded(1, free(0, 0)), decoded(2, seg(), [1, 3]), foreign(3, ObjType.LABEL, [1, 2, 3, 4], 'not_implemented')]);
    const w = new ByteWriter();
    encodePage(w, p);
    const out = expectFOk(decodePage(new ByteReader(w.take())));
    expect(out.objectCount).toBe(3);
    expect(out.stop).toBeNull();
    expect(out.page).toEqual(p);
  });

  it('PAGE 尾部多余字节 drain：追加字段不产生错误', () => {
    const w = new ByteWriter();
    encodePage(w, page(2, [decoded(1, free(0, 0))]));
    w.raw(new Uint8Array([0, 0, 0, 0]));
    const out = expectFOk(decodePage(new ByteReader(w.take())));
    expect(out.page.objects.length).toBe(1);
    expect(out.stop).toBeNull();
  });

  it('object_count 虚报：已读到的照常返回，stop 给出断因', () => {
    const w = new ByteWriter();
    w.u32(1).str('').u32(0);
    const v = new ByteWriter();
    encodeView(v, defaultView());
    w.raw(v.take());
    w.u32(5);
    w.raw(recordBytes(decoded(1, free(0, 0))));
    w.raw(recordBytes(decoded(2, free(1, 1))));
    const out = expectFOk(decodePage(new ByteReader(w.take())));
    expect(out.objectCount).toBe(5);
    expect(out.page.objects.length).toBe(2);
    expect(out.stop?.reason).toBe('object_overrun');
    expect(out.stop?.detail?.['field']).toBe('id');
  });

  it('PAGE 头就读穿 → FResult 失败，不返回半页', () => {
    const f = expectFErr(decodePage(new ByteReader(new Uint8Array([1, 0, 0, 0, 2]))));
    expect(f.reason).toBe('truncated');
    expect(f.detail?.['chunk']).toBe('PAGE');
  });
});

describe('doc：整份文件的读回规则（8.8 / 8.9 / 8.10）', () => {
  it('write → read：多页文档逐字段一致，报告干净', () => {
    const src = doc([
      page(1, [decoded(1, free(0, 0)), decoded(2, seg(), [1, 1]), decoded(3, mid(), [1, 1], 'M')]),
      page(2, [decoded(4, free(1, 2))], '第二页')
    ]);
    src.pages[1]!.view = { scale: 0.5, origin: { x: 1, y: 2 }, gridMode: 1, bgColor: 0 };
    const bytes = write(src);
    const out = expectFOk(read(bytes));
    expect(out.doc).toEqual(src);
    expect(out.report.faults).toEqual([]);
    expect(out.report.warnings).toEqual([]);
  });

  it('二次写出逐位一致（打开→另存为不损数据）', () => {
    const src = doc([page(1, [decoded(1, free(0, 0)), foreign(2, 0x0abc, [7, 7, 7, 7])])]);
    const once = write(src);
    const twice = write(expectFOk(read(once)).doc);
    expect([...twice]).toEqual([...once]);
  });

  it('未知 chunk 原样保留并回写到 PAGE 之后、ENDC 之前', () => {
    const opaque: RawChunk = { type: 'ZZZZ', payload: new Uint8Array([1, 2, 3]) };
    const bytes = write(doc([page(1, [decoded(1, free(0, 0))])], [opaque]));
    const out = expectFOk(read(bytes));
    expect(out.doc.opaque).toEqual([opaque]);
    expect(out.doc.pages.length).toBe(1);
    const order = expectFOk(parseFrame(bytes)).chunks.map((c) => c.type);
    expect(order.indexOf('ZZZZ')).toBeGreaterThan(order.indexOf('PAGE'));
    expect(order[order.length - 1]).toBe('ENDC');
  });

  it('重复的 DOCS 不覆盖第一份，且作为 opaque 保留', () => {
    const m = new ByteWriter();
    encodeMeta(m, defaultMeta(0));
    const d1 = new ByteWriter();
    encodeDocs(d1, { ...defaultDocs(1), gridSpacing: 1 });
    const d2 = new ByteWriter();
    encodeDocs(d2, { ...defaultDocs(1), gridSpacing: 99 });
    const p = new ByteWriter();
    encodePage(p, page(1, []));
    const bytes = assembleFile([
      { type: CHUNK.META, payload: m.take() },
      { type: CHUNK.DOCS, payload: d1.take() },
      { type: CHUNK.DOCS, payload: d2.take() },
      { type: CHUNK.PAGE, payload: p.take() },
      { type: CHUNK.ENDC, payload: new Uint8Array(0) }
    ]);
    const out = expectFOk(read(bytes));
    expect(out.doc.docs.gridSpacing).toBe(1);
    expect(out.doc.opaque.map((c) => c.type)).toEqual([CHUNK.DOCS]);
    expect(hasWarning(out.report, 'duplicate_docs')).toBe(true);
  });

  it('META 不在第一位：照读内容，只报告一句', () => {
    const m = new ByteWriter();
    encodeMeta(m, defaultMeta(0));
    const d = new ByteWriter();
    encodeDocs(d, defaultDocs(0));
    const p = new ByteWriter();
    encodePage(p, page(1, []));
    const bytes = assembleFile([
      { type: CHUNK.DOCS, payload: d.take() },
      { type: CHUNK.META, payload: m.take() },
      { type: CHUNK.PAGE, payload: p.take() },
      { type: CHUNK.ENDC, payload: new Uint8Array(0) }
    ]);
    const out = expectFOk(read(bytes));
    expect(out.doc.meta).toEqual(defaultMeta(0));
    expect(hasWarning(out.report, 'meta_not_first')).toBe(true);
  });

  it('缺 META 与缺页是 fault 而不是拒绝打开：其余内容照常读出', () => {
    const d = new ByteWriter();
    encodeDocs(d, defaultDocs(1));
    const bytes = assembleFile([
      { type: CHUNK.DOCS, payload: d.take() },
      { type: CHUNK.ENDC, payload: new Uint8Array(0) }
    ]);
    const out = expectFOk(read(bytes));
    expect(hasFault(out.report, 'meta_missing')).toBe(true);
    expect(hasFault(out.report, 'page_missing')).toBe(true);
    expect(out.doc.meta).toEqual(defaultMeta(0));
    expect(out.doc.docs).toEqual(defaultDocs(1));
  });

  it('缺 DOCS 同样是 fault：页面照常读出，文档口径取默认值', () => {
    const m = new ByteWriter();
    encodeMeta(m, defaultMeta(0));
    const p = new ByteWriter();
    encodePage(p, page(1, [decoded(1, free(0, 0))]));
    const bytes = assembleFile([
      { type: CHUNK.META, payload: m.take() },
      { type: CHUNK.PAGE, payload: p.take() },
      { type: CHUNK.ENDC, payload: new Uint8Array(0) }
    ]);
    const out = expectFOk(read(bytes));
    expect(hasFault(out.report, 'docs_missing')).toBe(true);
    expect(out.doc.pages.length).toBe(1);
    expect(out.doc.docs).toEqual(defaultDocs(0));
  });

  it('单个 chunk 解坏只废它自己：坏 DOCS + 好 PAGE 仍能读出页', () => {
    const m = new ByteWriter();
    encodeMeta(m, defaultMeta(0));
    const p = new ByteWriter();
    encodePage(p, page(1, [decoded(1, free(3, 4))]));
    const bytes = assembleFile([
      { type: CHUNK.META, payload: m.take() },
      { type: CHUNK.DOCS, payload: new Uint8Array([1, 2]) },
      { type: CHUNK.PAGE, payload: p.take() },
      { type: CHUNK.ENDC, payload: new Uint8Array(0) }
    ]);
    const out = expectFOk(read(bytes));
    expect(out.doc.pages.length).toBe(1);
    expect(out.doc.docs).toEqual(defaultDocs(0));
    expect(hasWarning(out.report, 'DOCS_defaulted')).toBe(true);
    expect(out.report.faults.some((f) => f.reason === 'truncated')).toBe(true);
  });

  it('翻一个字节：CRC 报警，坏处只影响那一段文本，页与对象全部恢复（验收 8）', () => {
    const src = doc([page(1, [decoded(1, free(6, 7)), decoded(2, seg(), [1, 1])], '圆与弦')]);
    const bytes = write(src);
    const damaged = new Uint8Array(bytes);
    const nameAt = payloadAt(bytes, CHUNK.PAGE) + 8; // pageId u32 之后是 name 的字节
    damaged[nameAt + 8]! ^= 0xff; // 「弦」的最后一个 UTF-8 字节
    const out = expectFOk(read(damaged));
    expect(hasWarning(out.report, 'crc_mismatch')).toBe(true);
    expect(out.doc.pages.length).toBe(1);
    expect(out.doc.pages[0]!.objects.map((o) => o.id)).toEqual([1, 2]);
    expect(out.doc.pages[0]!.objects[1]).toMatchObject({ kind: 'decoded', type: ObjType.SEGMENT });
    expect(out.doc.pages[0]!.name).not.toBe('圆与弦');
    expect(out.doc.pages[0]!.name).toContain('圆与');
  });

  it('chunk 内容比声明的短：已读到的对象恢复，缺的数量进报告（8.8 逐 chunk 档）', () => {
    const bytes = write(doc([page(1, [1, 2, 3, 4, 5].map((id) => decoded(id, free(id, id))))]));
    const original = expectFOk(parseFrame(bytes)).chunks.find((c) => c.type === CHUNK.PAGE)!.payload;
    const damaged = replaceChunk(bytes, CHUNK.PAGE, original.subarray(0, original.length - 12));
    const out = expectFOk(read(damaged));
    expect(out.doc.pages.length).toBe(1);
    expect(out.doc.pages[0]!.objects.map((o) => o.id)).toEqual([1, 2, 3, 4]);
    expect(hasWarning(out.report, 'page_truncated')).toBe(true);
    const fault = out.report.faults.find((f) => f.reason === 'payload_overrun');
    expect(fault?.detail?.['pageId']).toBe(1);
    expect(fault?.detail?.['missing']).toBe(1);
  });

  it('文件被砍短：framing_broken，已完整的 chunk 照常恢复，尾部残缺不当数据', () => {
    const bytes = write(doc([page(1, [decoded(1, free(0, 0))]), page(2, [decoded(1, free(1, 1))])]));
    const cut = bytes.subarray(0, payloadAt(bytes, CHUNK.PAGE) + 20);
    const out = expectFOk(read(cut));
    expect(hasWarning(out.report, 'framing_broken')).toBe(true);
    expect(hasWarning(out.report, 'total_size_truncated')).toBe(true);
    expect(out.doc.pages.length).toBe(0);
    expect(out.doc.docs).toEqual(defaultDocs(2));
    expect(hasFault(out.report, 'page_missing')).toBe(true);
  });

  it('page_count 与 flags 是推导值：声明不符只报告，写出以实际内容为准', () => {
    const src = doc([page(1, []), page(2, [])]);
    const m = new ByteWriter();
    encodeMeta(m, src.meta);
    const d = new ByteWriter();
    encodeDocs(d, { ...src.docs, pageCount: 7 });
    const p = new ByteWriter();
    encodePage(p, src.pages[0]!);
    const forged = assembleFile([
      { type: CHUNK.META, payload: m.take() },
      { type: CHUNK.DOCS, payload: d.take() },
      { type: CHUNK.PAGE, payload: p.take() },
      { type: CHUNK.ENDC, payload: new Uint8Array(0) }
    ]);
    const patched = new Uint8Array(forged);
    new DataView(patched.buffer).setUint32(8, 0xf, true); // 声称带缩略图/历史/图片/工具，实际一个都没有
    const out = expectFOk(read(patched));
    expect(hasWarning(out.report, 'page_count_mismatch')).toBe(true);
    expect(hasWarning(out.report, 'flags_mismatch')).toBe(true);
    expect(out.doc.pages.length).toBe(1);
    const again = expectFOk(read(write(out.doc)));
    expect(again.report.warnings).toEqual([]);
  });

  it('minor 版本超前：按本实现的字段表解释并报告（8.9）', () => {
    const bytes = write(doc([page(1, [decoded(1, free(0, 0))])]));
    const ahead = new Uint8Array(bytes);
    new DataView(ahead.buffer).setUint16(6, 9, true);
    const out = expectFOk(read(ahead));
    expect(out.versionMinor).toBe(9);
    expect(hasWarning(out.report, 'minor_ahead')).toBe(true);
    expect(out.doc.pages.length).toBe(1);
  });

  it('写出把 chunk_count 与 crc 交给框架：读回的头部字段与内容自洽', () => {
    const bytes = write(doc([page(1, [decoded(1, free(0, 0))])]));
    const frame = expectFOk(parseFrame(bytes));
    expect(frame.header.versionMajor).toBe(1);
    expect(frame.header.chunkCount).toBe(frame.chunks.length);
    expect(frame.crcOk).toBe(true);
    expect(frame.header.flags).toBe(deriveFlags(frame.chunks));
    expect(frame.header.totalSize).toBe(BigInt(bytes.length));
  });

  it('不是 .gsb 的三种情况给硬错误，不带报告', () => {
    expectFault(read(new Uint8Array([1, 2, 3])), 'header_too_short');
    expectFault(read(new Uint8Array(HEADER_SIZE)), 'bad_magic');
    const wrong = new Uint8Array(write(doc([page(1, [])])));
    new DataView(wrong.buffer).setUint16(4, 2, true);
    expectFault(read(wrong), 'version_major');
  });
});

describe('link：PageRecord ↔ Scene（第 7.4 节）', () => {
  const mixedPage = (): PageRecord =>
    page(1, [
      decoded(1, free(0, 0)),
      decoded(2, free(4, 0)),
      decoded(3, free(0, 3)),
      decoded(4, seg(), [1, 2], 'AB'),
      decoded(5, mid(), [1, 2]),
      decoded(6, { type: ObjType.CIRCLE_CP, value: {} }, [3, 5]),
      decoded(7, { type: ObjType.POINT_ON_PATH, value: { t: 0.25 } }, [6]),
      decoded(8, { type: ObjType.MEASURE_LENGTH, value: { decimals: 2, anchor: { x: 0, y: 0 } } }, [4])
    ]);

  it('id 原样进场景：表达式与轨迹的 id 引用不被改写', () => {
    const link = linkPage(mixedPage());
    expect([...link.scene.idsInDepOrder()].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(link.loaded.length).toBe(8);
    expect(link.dropped).toEqual([]);
    expect(link.scene.invalidIds()).toEqual([]);
  });

  it('foreign 对象不进场景，其依赖者级联缺席，两笔账都记得清', () => {
    const p = page(1, [
      decoded(1, free(0, 0)),
      foreign(2, ObjType.LABEL, [1, 2, 3, 4], 'not_implemented'),
      decoded(3, seg(), [1, 2]),
      decoded(4, mid(), [3, 3])
    ]);
    const link = linkPage(p);
    expect([...link.scene.idsInDepOrder()]).toEqual([1]);
    const why = new Map(link.dropped.map((d) => [d.id, d.why]));
    expect(why.get(2)).toBe('not_implemented');
    expect(why.get(3)).toBe('unknown_parent');
    expect(why.get(4)).toBe('unknown_parent');
    expect(link.dropped.every((d) => d.pageId === 1)).toBe(true);
  });

  it('打开→装回→写回：页面字节一字不改（含 foreign 与级联丢掉的对象）', () => {
    const p = page(1, [decoded(1, free(0, 0)), foreign(2, 0x0fff, [9, 9, 9, 9]), decoded(3, seg(), [1, 2])]);
    const before = new ByteWriter();
    encodePage(before, p);
    const after = new ByteWriter();
    encodePage(after, unlinkPage(p, linkPage(p).scene));
    expect([...after.take()]).toEqual([...before.take()]);
  });

  it('场景改定义后写回：新值进页面，旧文件里的显示字段保留', () => {
    const p = mixedPage();
    const rec = p.objects[0] as DecodedObject;
    rec.label = '顶点';
    rec.style.lineWidth = 2.5;
    const link = linkPage(p);
    expect(link.scene.movePoint(1, { x: 11, y: 12 }).ok).toBe(true);
    const out = unlinkPage(p, link.scene);
    const first = out.objects[0] as DecodedObject;
    expect(first.params).toEqual(free(11, 12));
    expect(first.label).toBe('顶点');
    expect(first.style.lineWidth).toBe(2.5);
    expect(first.extras).toEqual(defaultExtras());
    // 依赖者的几何跟着走，定义不变：写回只搬定义与显示数据
    expect((out.objects[4] as DecodedObject).type).toBe(ObjType.MIDPOINT);
    expect(link.scene.geometryOf(5)).toMatchObject({ kind: 'point', p: { x: 7.5, y: 6 } });
  });

  it('交互构造的新对象追加在末尾，带默认显示字段', () => {
    const p = page(1, [decoded(1, free(0, 0))]);
    const link = linkPage(p);
    expect(link.scene.add(free(3, 4)).ok).toBe(true);
    const out = unlinkPage(p, link.scene);
    expect(out.objects.length).toBe(2);
    const tail = out.objects[1] as DecodedObject;
    expect(tail.id).toBe(2);
    expect(tail.style).toEqual(defaultStyle());
    expect(tail.flags).toBe(OBJ_FLAG.visible);
    expect(tail.label).toBe('');
  });

  it('sceneEncodeCtx 从场景取几何填缓存：只动 matrix，定义读回不变（第 7.5 节）', () => {
    const p = page(1, [
      decoded(1, free(0, 0)),
      decoded(2, free(5, 0)),
      decoded(3, { type: ObjType.VECTOR, value: {} }, [1, 2]),
      decoded(4, translate(0, 0), [1, 3])
    ]);
    const link = linkPage(p);
    expect(link.scene.invalidIds()).toEqual([]);
    const bare = new ByteWriter();
    encodePage(bare, unlinkPage(p, link.scene)); // 没有场景 → matrix 按字面 dx/dy（此处为 0）
    const cached = new ByteWriter();
    encodePage(cached, unlinkPage(p, link.scene), sceneEncodeCtx(link.scene));
    const span = diffSpan(bare.take(), cached.take());
    expect(span).toBeGreaterThan(0);
    expect(span).toBeLessThan(48); // 变的只有 matrix 那 48 字节
    // 缓存跟着场景走：拖动向量的终点，写出的缓存随之改变，而读回的定义一字不动
    expect(link.scene.movePoint(2, { x: 9, y: 0 }).ok).toBe(true);
    const moved = new ByteWriter();
    encodePage(moved, unlinkPage(p, link.scene), sceneEncodeCtx(link.scene));
    expect([...moved.take()]).not.toEqual([...cached.take()]);
    expect(expectFOk(decodePage(new ByteReader(moved.take()))).page.objects[3]).toMatchObject({
      kind: 'decoded',
      params: translate(0, 0)
    });
  });

  it('装回的场景与「从零重算」逐位一致：恢复一致性在文档层同样成立（3.3）', () => {
    const link = linkPage(mixedPage());
    const before = link.scene.snapshot();
    expect(before.size).toBe(8);
    link.scene.recomputeFromScratch();
    expect(link.scene.snapshot()).toEqual(before);
  });
});
