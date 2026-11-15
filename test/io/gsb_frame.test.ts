import { describe, expect, it } from 'vitest';
import { ByteReader, ByteWriter, padOf } from '../../src/io/gsb/bytes';
import { crc32 } from '../../src/io/gsb/crc32';
import {
  assembleFile,
  CHUNK,
  deriveFlags,
  FLAG,
  HEADER_SIZE,
  MAGIC,
  parseFrame,
  VERSION_MAJOR,
  VERSION_MINOR,
  type RawChunk
} from '../../src/io/gsb/frame';
import { decodeUtf8, encodeUtf8 } from '../../src/io/gsb/utf8';
import { expectFault, expectFErr, expectFOk } from './helpers';

const ascii = (s: string): Uint8Array => encodeUtf8(s);

describe('字节原语（8.1 小端序）', () => {
  it('定宽整数按小端写出：与 8.10 的伪十六进制逐字节对齐', () => {
    const w = new ByteWriter();
    w.u8(0x12).u16(0x1234).u32(0x12345678).i32(-2).f32(0);
    const b = w.take();
    expect([...b]).toEqual([0x12, 0x34, 0x12, 0x78, 0x56, 0x34, 0x12, 0xfe, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00]);
  });

  it('f64 写出 IEEE-754 位模式，±Infinity 可写（第 7.7 节④ 的编码依赖它）', () => {
    const w = new ByteWriter();
    w.f64(1).f64(-Infinity).f64(Infinity);
    const r = new ByteReader(w.take());
    expect(r.f64()).toBe(1);
    expect(r.f64()).toBe(-Infinity);
    expect(r.f64()).toBe(Infinity);
    expect(r.failed).toBe(false);
  });

  it('u64 走 BigInt：total_size 超过 2^53 也不掉精度', () => {
    const w = new ByteWriter();
    const big = 2n ** 40n + 7n;
    w.u64(big);
    expect(new ByteReader(w.take()).u64()).toBe(big);
  });

  it('STR 是 u32 字节数 + UTF-8 字节，不含结尾 0（8.6）', () => {
    const w = new ByteWriter();
    w.str('').str('三角形△');
    const b = w.take();
    expect([...b.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
    const r = new ByteReader(b);
    expect(r.str()).toBe('');
    expect(r.str()).toBe('三角形△');
    // 4 + 4 + 12：中文 3 字节/字，长度字段记的是字节数而不是字符数
    expect(b.length).toBe(4 + 4 + 12);
  });

  it('写入越界即抛（编程错误），不静默截断成坏文件', () => {
    expect(() => new ByteWriter().u8(256)).toThrow(RangeError);
    expect(() => new ByteWriter().u8(-1)).toThrow(RangeError);
    expect(() => new ByteWriter().u16(65536)).toThrow(RangeError);
    expect(() => new ByteWriter().i32(-2147483649)).toThrow(RangeError);
    expect(() => new ByteWriter().u32(1.5)).toThrow(RangeError);
    expect(() => new ByteWriter().u32(4294967296)).toThrow(RangeError);
  });

  it('读取端越界不抛：置粘性错误、返回零值，首个错误不被覆盖', () => {
    const r = new ByteReader(new Uint8Array([1, 2]));
    expect(r.u8()).toBe(1);
    expect(r.u8()).toBe(2);
    expect(r.u32()).toBe(0);
    expect(r.f64()).toBe(0);
    expect(r.str()).toBe('');
    expect(r.failed).toBe(true);
    const e = expectFErr(r.error!);
    expect(e.reason).toBe('truncated');
    // 之后读到的仍是同一个长度字段位置：游标不再前进，报告里只有第一个错
    expect(e.detail?.['reading']).toBe('u32');
    expect(r.remaining).toBe(0);
  });

  it('*Or 是「尾部追加字段」的缺省读法：字节不够时不记错误', () => {
    const r = new ByteReader(ascii('ab'));
    expect(r.u8Or(7)).toBe(97);
    expect(r.u8Or(7)).toBe(98);
    expect(r.f64Or(1.5)).toBe(1.5);
    expect(r.u16Or(3)).toBe(3);
    expect(r.strOr('default')).toBe('default');
    expect(r.failed).toBe(false);
    expect(r.error).toBeNull();
  });

  it('child 把 payload 圈成独立小世界：子读取器读穿末尾不会伤到父游标', () => {
    const w = new ByteWriter();
    w.u32(2).u8(0xaa).u8(0xbb).u32(9);
    const r = new ByteReader(w.take());
    const c = r.child(r.u32());
    expect([...c.bytes(2)]).toEqual([0xaa, 0xbb]);
    expect(c.u8()).toBe(0);
    expect(c.failed).toBe(true);
    expect(r.failed).toBe(false);
    expect(r.u32()).toBe(9);
  });

  it('pad 只补到 4 的倍数，且 padOf 与之一致（8.1）', () => {
    for (const n of [0, 1, 2, 3, 4, 5, 8]) {
      const w = new ByteWriter();
      w.raw(new Uint8Array(n));
      const before = w.length;
      w.pad();
      expect(w.length - before).toBe(padOf(n));
      expect(w.length % 4).toBe(0);
    }
  });
});

describe('CRC32（8.8）', () => {
  it('命中公开校验值：与 zlib/PNG 的 CRC-32 同一条口径', () => {
    expect(crc32(new Uint8Array(0))).toBe(0x00000000);
    expect(crc32(ascii('a'))).toBe(0xe8b7be43);
    expect(crc32(ascii('123456789'))).toBe(0xcbf43926);
    expect(crc32(ascii('The quick brown fox jumps over the lazy dog'))).toBe(0x414fa339);
  });

  it('单字节翻转必然改变校验值', () => {
    const base = ascii('123456789');
    const other = new Uint8Array(base);
    other[4] = (other[4]! ^ 0x01) as number; // eslint 无此规则，保留位异或
    expect(crc32(other)).not.toBe(crc32(base));
  });
});

const chunk = (type: string, payload: number[]): RawChunk => ({ type, payload: new Uint8Array(payload) });

describe('文件框架（8.1 / 8.2 / 8.3）', () => {
  const sample: RawChunk[] = [
    chunk(CHUNK.META, [1, 2, 3]),
    chunk(CHUNK.PAGE, [4, 5, 6, 7]),
    chunk(CHUNK.THMB, [9]),
    chunk(CHUNK.ENDC, [])
  ];

  it('文件头恰为 32 字节，魔数与版本号在最前', () => {
    const bytes = assembleFile(sample);
    expect(bytes.length).toBeGreaterThanOrEqual(HEADER_SIZE);
    expect(decodeUtf8(bytes.subarray(0, 4))).toBe(MAGIC);
    const r = new ByteReader(bytes, 4, 12);
    expect(r.u16()).toBe(VERSION_MAJOR);
    expect(r.u16()).toBe(VERSION_MINOR);
    expect(r.u32()).toBe(deriveFlags(sample));
    expect(r.u32()).toBe(sample.length);
  });

  it('每个 chunk 的 (type,length,payload,填充) 都落在 4 字节边界上', () => {
    const bytes = assembleFile(sample);
    let off = HEADER_SIZE;
    for (const c of sample) {
      expect(off % 4).toBe(0);
      expect(decodeUtf8(bytes.subarray(off, off + 4))).toBe(c.type);
      const len = new DataView(bytes.buffer, off + 4, 4).getUint32(0, true);
      expect(len).toBe(c.payload.length);
      expect([...bytes.subarray(off + 8, off + 8 + len)]).toEqual([...c.payload]);
      for (let i = off + 8 + len; i < off + 8 + len + padOf(len); i++) expect(bytes[i]).toBe(0);
      off += 8 + len + padOf(len);
    }
    expect(off).toBe(bytes.length);
  });

  it('写出的文件读回：chunk 顺序、字节、数量全部一致（含未知类型）', () => {
    // 未知类型必须排在 ENDC 之前（8.3 的结束标记之后不再解析）
    const withUnknown: RawChunk[] = [sample[0]!, sample[1]!, sample[2]!, chunk('ZZZZ', [7, 7, 7, 7, 7]), chunk(CHUNK.ENDC, [])];
    const bytes = assembleFile(withUnknown);
    const frame = expectFOk(parseFrame(bytes));
    expect(frame.crcOk).toBe(true);
    expect(frame.framingBroken).toBe(false);
    expect(frame.warnings).toEqual([]);
    expect(frame.chunks.length).toBe(withUnknown.length);
    for (let i = 0; i < withUnknown.length; i++) {
      expect(frame.chunks[i]!.type).toBe(withUnknown[i]!.type);
      expect([...frame.chunks[i]!.payload]).toEqual([...withUnknown[i]!.payload]);
    }
  });

  it('total_size 与实际字节数一致；flags 由 chunk 存在性推导（8.2）', () => {
    const frame = expectFOk(parseFrame(assembleFile(sample)));
    expect(frame.header.totalSize).toBe(BigInt(assembleFile(sample).length));
    expect(frame.header.flags).toBe(FLAG.thumbnail);
    expect(deriveFlags([chunk(CHUNK.IMGS, []), chunk(CHUNK.TOLS, []), chunk(CHUNK.HIST, [])])).toBe(
      FLAG.images | FLAG.tools | FLAG.history
    );
    expect(deriveFlags([chunk(CHUNK.PAGE, [1])])).toBe(0);
  });

  it('魔数不对 / 头太短 / major 不认识都是硬错误，且不带猜测', () => {
    const good = assembleFile(sample);
    const badMagic = new Uint8Array(good);
    badMagic[0] = 0x58;
    expectFault(parseFrame(badMagic), 'bad_magic');
    expectFault(parseFrame(good.subarray(0, 8)), 'header_too_short');
    const major = new Uint8Array(good);
    major[4] = VERSION_MAJOR + 1;
    expectFault(parseFrame(major), 'version_major');
  });

  it('改一个 payload 字节 → crc 不匹配 + 明确告警，但 chunk 序列仍解析出来（8.8 的宽松模式入口）', () => {
    const bytes = new Uint8Array(assembleFile(sample));
    bytes[HEADER_SIZE + 9] = (bytes[HEADER_SIZE + 9]! ^ 0xff) as number;
    const frame = expectFOk(parseFrame(bytes));
    expect(frame.crcOk).toBe(false);
    expect(frame.crcExpected).not.toBe(frame.crcActual);
    expect(frame.warnings).toContain('crc_mismatch');
    expect(frame.chunks.length).toBe(sample.length);
  });

  it('chunk 的 length 越过缓冲：已解析的前缀保留，其余丢弃并报告（8.8「跳过坏 chunk」）', () => {
    const bytes = new Uint8Array(assembleFile([sample[0]!, sample[1]!]));
    // 第二个 chunk 从 HEADER_SIZE+12 起（META 的记录占 8+3+1 填充），把它的 length 从 4 撑到远超剩余字节
    new DataView(bytes.buffer).setUint32(HEADER_SIZE + 12 + 4, 100000, true);
    const frame = expectFOk(parseFrame(bytes));
    expect(frame.framingBroken).toBe(true);
    expect(frame.chunks.length).toBe(1);
    expect(frame.chunks[0]!.type).toBe(CHUNK.META);
    expect(frame.warnings).toContain('chunk_overrun');
    expect(frame.warnings).toContain('framing_broken');
  });

  it('chunk_count 虚报：按实际字节走，只告警不报错', () => {
    const bytes = new Uint8Array(assembleFile(sample));
    new DataView(bytes.buffer).setUint32(12, 99, true);
    const frame = expectFOk(parseFrame(bytes));
    // 走到 ENDC 正常收尾（不是撞缓冲），所以报的是数量不符而非断裂
    expect(frame.warnings).toContain('chunk_count_mismatch');
    expect(frame.framingBroken).toBe(false);
    expect(frame.chunks.length).toBe(sample.length);
  });

  it('ENDC 之后的尾部垃圾不再解析（8.10 的结束标记）', () => {
    const bytes = new Uint8Array(assembleFile([sample[0]!, sample[1]!, chunk(CHUNK.ENDC, [])]));
    const grown = new Uint8Array(bytes.length + 8);
    grown.set(bytes);
    grown.set([1, 2, 3, 4, 5, 6, 7, 8], bytes.length);
    // chunk_count 也一并放大，验证「是 ENDC 而非计数在收尾」
    new DataView(grown.buffer).setUint32(12, 6, true);
    const frame = expectFOk(parseFrame(grown));
    expect(frame.chunks.length).toBe(3);
    expect(frame.chunks[2]!.type).toBe(CHUNK.ENDC);
    expect(frame.warnings).toContain('total_size_trailing');
  });

  it('minor 比本实现更高：照读（8.9），只登记告警', () => {
    const bytes = new Uint8Array(assembleFile(sample));
    new DataView(bytes.buffer).setUint16(6, VERSION_MINOR + 5, true);
    const frame = expectFOk(parseFrame(bytes));
    expect(frame.warnings).toContain('minor_ahead');
    expect(frame.chunks.length).toBe(sample.length);
  });

  it('reserved / 保留 flags 位非零：告警而不拒读（未来的字段不该让今天打不开）', () => {
    const bytes = new Uint8Array(assembleFile(sample));
    new DataView(bytes.buffer).setUint32(28, 1, true);
    new DataView(bytes.buffer).setUint32(8, 1 << 7, true);
    // flags 改了必须重算 crc，否则先撞上 crc_mismatch，测不到想要的分支
    const body = bytes.subarray(HEADER_SIZE);
    new DataView(bytes.buffer).setUint32(24, crc32(body), true);
    const frame = expectFOk(parseFrame(bytes));
    expect(frame.crcOk).toBe(true);
    expect(frame.warnings).toContain('reserved_nonzero');
    expect(frame.warnings).toContain('flags_reserved_set');
  });
});
