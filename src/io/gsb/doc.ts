import { ANGLE_UNIT, OBJ_FLAG_RESERVED, defaultDocs, defaultMeta, type DocsRecord, type GsbDocument, type ObjectRecord } from './model';
import { ByteReader, ByteWriter } from './bytes';
import { decodeDocs, decodeMeta, decodePage, encodeDocs, encodeMeta, encodePage } from './chunks';
import { type DecodeCtx, type EncodeCtx } from './payload';
import { Report, fok, type FResult, type ReadReport } from './fault';
import { CHUNK, assembleFile, deriveFlags, parseFrame, type RawChunk } from './frame';

/**
 * 文档级读写：字节 ↔ `GsbDocument`（agents.md 8.1–8.10 的整条链）。
 *
 * `read` 只做**帧与记录**的恢复，不碰内核：把一页装进 `Scene` 是 `link.ts` 的事。
 * 这样分开是因为两件事的失败域不同——这里是「字节读不出来」，那里是「对象装不进去」。
 *
 * 恢复策略按 8.8 的两档：
 * - 硬错误只有 `header_too_short` / `bad_magic` / `version_major`（这份东西不是 .gsb，或版本不认识）；
 * - 其余一律**带着报告返回成功**，能读多少读多少。CRC 不符尤其不能拒绝：
 *   8.8 明写此时进入宽松模式尽可能恢复，一个字节写坏就拒开整个文件是不宽容的。
 */

export interface ReadFile {
  readonly doc: GsbDocument;
  readonly report: ReadReport;
  /** 文件头的 minor：高于本实现时报告 `minor_ahead`，字段表仍按本实现解释（8.9） */
  readonly versionMinor: number;
}

/**
 * 第二份及以后的 META / DOCS 存进 `opaque` 原样带回（与未知 chunk 同一条理由：丢掉就是数据损失），
 * 因此写出时不排除它们——读取方永远取第一份，重复份留在文件里不改变语义，重存也不丢东西。
 */

/**
 * 两趟扫描：DOCS 的 `angle_unit` 是 MEASURE_ANGLE 追加字段的缺省口径（第 7.3 节），
 * 而 8.3 只规定 META 在最前，没保证 DOCS 一定排在 PAGE 之前。
 * 单趟按序解会让「DOCS 排在后面」的文件里所有角度度量悄悄换成度——先拿到 DOCS 再解页面。
 */
export function read(bytes: Uint8Array): FResult<ReadFile> {
  const frame = parseFrame(bytes);
  if (!frame.ok) return frame;
  const report = new Report();
  for (const w of frame.value.warnings) report.warn(w);
  const chunks = frame.value.chunks;

  const rawMeta = chunks.find((c) => c.type === CHUNK.META);
  const rawDocs = chunks.find((c) => c.type === CHUNK.DOCS);
  const meta = decodeFirst(decodeMeta, rawMeta, report, defaultMeta(0), CHUNK.META);
  const docs = decodeFirst(decodeDocs, rawDocs, report, defaultDocs(0), CHUNK.DOCS);
  const ctx = docsToDecodeCtx(docs, report);

  const pages: GsbDocument['pages'] = [];
  const opaque: RawChunk[] = [];
  let metaTaken = false;
  let docsTaken = false;
  for (const chunk of chunks) {
    if (chunk.type === CHUNK.ENDC) continue;
    if (chunk.type === CHUNK.META) {
      if (metaTaken) {
        report.warn('duplicate_meta');
        opaque.push(chunk);
      } else metaTaken = true;
      continue;
    }
    if (chunk.type === CHUNK.DOCS) {
      if (docsTaken) {
        report.warn('duplicate_docs');
        opaque.push(chunk);
      } else docsTaken = true;
      continue;
    }
    if (chunk.type !== CHUNK.PAGE) {
      // 8.3 的「未知 chunk 跳过」在本项目改为保留（`GsbDocument.opaque` 的注释记了理由）
      opaque.push(chunk);
      continue;
    }
    const got = decodePage(new ByteReader(chunk.payload), ctx);
    if (!got.ok) {
      report.fault(got.error);
      continue;
    }
    const { page, objectCount, stop } = got.value;
    if (stop !== null) {
      report.fault({
        ...stop,
        detail: { ...stop.detail, pageId: page.pageId, missing: objectCount - page.objects.length }
      });
      report.warn('page_truncated');
    }
    for (const rec of page.objects) {
      if ((rec.flags & OBJ_FLAG_RESERVED) !== 0) report.warn('object_flags_reserved');
      if (rec.kind === 'foreign') report.warn(`foreign_${rec.why}`);
    }
    pages.push(page);
  }

  if (rawMeta === undefined) report.fault({ reason: 'meta_missing', detail: { chunks: chunks.length } });
  if (rawDocs === undefined) report.fault({ reason: 'docs_missing', detail: { chunks: chunks.length } });
  if (rawMeta !== undefined && chunks[0]?.type !== CHUNK.META) report.warn('meta_not_first');
  if (pages.length === 0) report.fault({ reason: 'page_missing', detail: { chunks: chunks.length } });
  if (docs.pageCount !== pages.length) report.warn('page_count_mismatch');
  if (deriveFlags(chunks) !== frame.value.header.flags) report.warn('flags_mismatch');

  return fok({ doc: { meta, docs, pages, opaque }, report: report.snapshot(), versionMinor: frame.value.header.versionMinor });
}

/** 取不到 / 解不出都退回默认值并记一笔：单个 chunk 的损坏不传染给整个文件（8.8） */
function decodeFirst<T>(
  decode: (r: ByteReader) => FResult<T>,
  chunk: RawChunk | undefined,
  report: Report,
  fallback: T,
  name: string
): T {
  if (chunk === undefined) return fallback;
  const got = decode(new ByteReader(chunk.payload));
  if (!got.ok) {
    report.fault(got.error);
    report.warn(`${name}_defaulted`);
    return fallback;
  }
  return got.value;
}

/** DOCS 的 angle_unit 越界只影响「缺追加字段」的那几个旧对象：取度并报告，不废掉整个 DOCS */
function docsToDecodeCtx(docs: DocsRecord, report: Report): DecodeCtx {
  if (docs.angleUnit === ANGLE_UNIT.deg) return { docsAngleUnit: 'deg' };
  if (docs.angleUnit === ANGLE_UNIT.rad) return { docsAngleUnit: 'rad' };
  report.warn('docs_angle_unit_bad');
  return { docsAngleUnit: 'deg' };
}

/**
 * 写出一份文件。chunk 顺序固定为 META → DOCS → PAGE* → opaque* → ENDC，
 * `page_count` / `flags` / `chunk_count` / `crc` 全部由实际内容推导（8.2：推导值不做第二份记录）。
 *
 * `version_minor` 一律写本实现支持的版本号：读入时高于本版本的尾部字段已在重新保存时被丢弃
 * （见 FORMAT.md 的前向兼容边界），沿用一个写方解释不了的 minor 号会让文件头宣称它带着那些字段。
 */
export function write(doc: GsbDocument, ctxFor?: (rec: ObjectRecord) => EncodeCtx): Uint8Array {
  const chunks: RawChunk[] = [
    payloadOf((w) => encodeMeta(w, doc.meta), CHUNK.META),
    payloadOf((w) => encodeDocs(w, { ...doc.docs, pageCount: doc.pages.length }), CHUNK.DOCS)
  ];
  for (const page of doc.pages) chunks.push(payloadOf((w) => encodePage(w, page, ctxFor), CHUNK.PAGE));
  chunks.push(...doc.opaque);
  chunks.push({ type: CHUNK.ENDC, payload: new Uint8Array(0) });
  return assembleFile(chunks);
}

function payloadOf(body: (w: ByteWriter) => void, name: string): RawChunk {
  const w = new ByteWriter();
  body(w);
  return { type: name, payload: w.take() };
}
