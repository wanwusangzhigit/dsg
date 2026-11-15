import { ferr, fok, type FResult } from './fault';
import { ByteReader, ByteWriter, chunkType, chunkTypeName, padOf } from './bytes';
import { crc32 } from './crc32';

/**
 * `.gsb` 的分帧层（agents.md 8.1 / 8.2 / 8.3 / 8.8 / 8.9）：
 * 32 字节文件头 + chunk 序列。这一层认识 chunk 的**名字**，不认识任何 payload 的字段。
 *
 * 8.3 规定「遇到不认识的 chunk 类型必须跳过，不得报错」，本层把它落实为更强的一条：
 * 未知类型的字节原样交回上层，`read.ts` 再以 opaque 形式**逐字保存并在写回时还原**，
 * 于是「用一个旧版本保存新文件」不会静默丢掉未来的数据（FORMAT.md 的前向兼容一节）。
 */

export const MAGIC = 'GSKB';
export const HEADER_SIZE = 32;

/** 8.9：major 不同即拒读，minor 更高照读（跳过未知 chunk 与超长 payload） */
export const VERSION_MAJOR = 1;
/**
 * 本项目把第 7 章的扩展一律做成「payload 尾部追加」，读旧写新都不动 major。
 * minor 从 0 起步，M5-E2 落 `DOCS.default_decimals`（DOCS 尾部追加 1 字节）后升到 1：
 * 旧读取器（minor 0）虽能按 `payload_len` 跳过这一字节，另存时却会把它 drain 掉，
 * 于是文件头必须如实声明它带着这一格（FORMAT.md 第 2 / 20 / 21 节）。
 * 以后每落地一批追加字段或新 chunk 类型（M8 的 IMGS/TOLS 等）再 +1。
 */
export const VERSION_MINOR = 1;

/** 8.3 的 chunk 类型表 */
export const CHUNK = {
  META: 'META',
  DOCS: 'DOCS',
  PAGE: 'PAGE',
  TOLS: 'TOLS',
  IMGS: 'IMGS',
  THMB: 'THMB',
  HIST: 'HIST',
  ENDC: 'ENDC'
} as const;

export type ChunkName = (typeof CHUNK)[keyof typeof CHUNK];

/** 8.2 的 flags 位：含义是「这类 chunk 在文件里出现了没有」 */
export const FLAG = {
  thumbnail: 1 << 0,
  history: 1 << 1,
  images: 1 << 2,
  tools: 1 << 3
} as const;

const FLAG_BY_CHUNK: Readonly<Record<string, number>> = {
  [CHUNK.THMB]: FLAG.thumbnail,
  [CHUNK.HIST]: FLAG.history,
  [CHUNK.IMGS]: FLAG.images,
  [CHUNK.TOLS]: FLAG.tools
};

/** 一段尚未解释的 chunk：type 是 4 个 ASCII 字符，payload 不含对齐填充 */
export interface RawChunk {
  readonly type: string;
  readonly payload: Uint8Array;
}

/** 8.2：flags 是 chunk 存在性的**推导值**，不做第二份记录，否则两个数会各说各话 */
export function deriveFlags(chunks: readonly RawChunk[]): number {
  let flags = 0;
  for (const c of chunks) flags |= FLAG_BY_CHUNK[c.type] ?? 0;
  return flags;
}

/**
 * 头 + chunk 序列 → 完整文件字节。
 * CRC 覆盖「chunk 序列的全部字节（含填充），不含文件头」，因此 body 先成文、头后写。
 */
export function assembleFile(chunks: readonly RawChunk[]): Uint8Array {
  const body = new ByteWriter();
  for (const c of chunks) {
    body.raw(chunkType(c.type));
    body.u32(c.payload.length);
    body.raw(c.payload);
    const pad = padOf(c.payload.length);
    for (let i = 0; i < pad; i++) body.u8(0);
  }
  const bodyBytes = body.take();
  const crc = crc32(bodyBytes);
  const total = BigInt(HEADER_SIZE) + BigInt(bodyBytes.length);

  const head = new ByteWriter(HEADER_SIZE);
  head.raw(chunkType(MAGIC));
  head.u16(VERSION_MAJOR);
  head.u16(VERSION_MINOR);
  head.u32(deriveFlags(chunks));
  head.u32(chunks.length);
  head.u64(total);
  head.u32(crc);
  head.u32(0);

  const out = new Uint8Array(HEADER_SIZE + bodyBytes.length);
  out.set(head.take(), 0);
  out.set(bodyBytes, HEADER_SIZE);
  return out;
}

export interface FileHeader {
  readonly versionMajor: number;
  readonly versionMinor: number;
  readonly flags: number;
  readonly chunkCount: number;
  readonly totalSize: bigint;
  readonly payloadCrc: number;
  readonly reserved: number;
}

export interface Frame {
  readonly header: FileHeader;
  readonly chunks: readonly RawChunk[];
  /** 头里声明的 crc 与实际算出的 crc（不匹配时上层决定提示与恢复策略，8.8） */
  readonly crcExpected: number;
  readonly crcActual: number;
  readonly crcOk: boolean;
  /** 分帧在中途断裂：chunks 是已恢复的前缀，上层必须据此降级 */
  readonly framingBroken: boolean;
  /** 不影响解析但必须报给用户的问题（8.8「文件可能已损坏」的具体内容） */
  readonly warnings: readonly string[];
}

/**
 * 硬错误只给「这份东西根本不是 .gsb」：长度不足、魔数不对、major 版本不认识。
 * CRC 不匹配与分帧断裂**不是**硬错误——8.8 要求据此进入宽松模式并尽可能恢复，
 * 所以它们以 `crcOk` / `framingBroken` / `warnings` 的形式交回上层裁决。
 */
export function parseFrame(bytes: Uint8Array): FResult<Frame> {
  if (bytes.length < HEADER_SIZE) {
    return ferr('header_too_short', { need: HEADER_SIZE, got: bytes.length });
  }
  const head = new ByteReader(bytes, 0, HEADER_SIZE);
  const magic = chunkTypeName(head.bytes(4));
  if (magic !== MAGIC) return ferr('bad_magic', { got: magic });
  const header: FileHeader = {
    versionMajor: head.u16(),
    versionMinor: head.u16(),
    flags: head.u32(),
    chunkCount: head.u32(),
    totalSize: head.u64(),
    payloadCrc: head.u32(),
    reserved: head.u32()
  };
  if (header.versionMajor !== VERSION_MAJOR) {
    return ferr('version_major', { got: header.versionMajor, want: VERSION_MAJOR });
  }

  const warnings: string[] = [];
  if (header.reserved !== 0) warnings.push('reserved_nonzero');
  if (header.versionMinor > VERSION_MINOR) warnings.push('minor_ahead');
  const declared = header.totalSize > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(header.totalSize);
  if (declared === null) warnings.push('total_size_overflow');
  else if (declared !== bytes.length) warnings.push(declared > bytes.length ? 'total_size_truncated' : 'total_size_trailing');
  if ((header.flags & ~0xf) !== 0) warnings.push('flags_reserved_set');

  const region = bytes.subarray(HEADER_SIZE);
  const crcActual = crc32(region);
  const crcOk = crcActual === header.payloadCrc;
  if (!crcOk) warnings.push('crc_mismatch');

  const body = new ByteReader(region);
  const chunks: RawChunk[] = [];
  let framingBroken = false;
  while (chunks.length < header.chunkCount) {
    if (!body.has(8)) {
      framingBroken = true;
      break;
    }
    const type = chunkTypeName(body.bytes(4));
    const length = body.u32();
    if (!body.has(length)) {
      framingBroken = true;
      warnings.push('chunk_overrun');
      break;
    }
    const payload = body.bytes(length);
    const pad = padOf(length);
    if (body.has(pad)) body.skip(pad);
    else body.drain();
    chunks.push({ type, payload });
    // ENDC 是结束标记（8.10）：此后即便 chunk_count 还有余额也不再接收，避免把尾部垃圾当数据
    if (type === CHUNK.ENDC) break;
  }
  if (!framingBroken && chunks.length !== header.chunkCount) warnings.push('chunk_count_mismatch');
  if (framingBroken) warnings.push('framing_broken');

  return fok({ header, chunks, crcExpected: header.payloadCrc, crcActual, crcOk, framingBroken, warnings });
}
