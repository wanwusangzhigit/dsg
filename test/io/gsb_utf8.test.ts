import { describe, expect, it } from 'vitest';
import { decodeUtf8, encodeUtf8, utf8ByteLength } from '../../src/io/gsb/utf8';

const hex = (b: ArrayLike<number>): string =>
  Array.from(b)
    .map((x) => (x as number).toString(16).padStart(2, '0'))
    .join(' ');
const bytes = (...v: number[]): Uint8Array => new Uint8Array(v);
const FFFD = '\uFFFD';

describe('UTF-8 编码（8.6 STR 的字节口径）', () => {
  it('分档字节数与参考实现一致', () => {
    expect([...encodeUtf8('A')]).toEqual([0x41]);
    expect([...encodeUtf8('△')]).toEqual([0xe2, 0x96, 0xb3]);
    expect([...encodeUtf8('言')]).toEqual([0xe8, 0xa8, 0x80]);
    expect([...encodeUtf8('😀')]).toEqual([0xf0, 0x9f, 0x98, 0x80]);
    expect(hex(encodeUtf8('三角形'))).toBe('e4 b8 89 e8 a7 92 e5 bd a2');
  });

  it('落单代理项编成 U+FFFD 而不是被丢弃或编出坏字节', () => {
    expect([...encodeUtf8('\ud800')]).toEqual([0xef, 0xbf, 0xbd]);
    expect([...encodeUtf8('A\udc00B')]).toEqual([0x41, 0xef, 0xbf, 0xbd, 0x42]);
  });

  it('utf8ByteLength 与实际写出的长度处处相等', () => {
    for (const s of ['', 'a', 'ab', '三角形△', '😀x', 'a😀b\ud800c', '中文与 latin 混排']) {
      expect(utf8ByteLength(s)).toBe(encodeUtf8(s).length);
    }
  });

  it('编解码互为逆运算（含 BMP 内外与混排）', () => {
    for (const s of ['', 'A', 'ab', '三角形△', '😀👍🏻', '中文 \u00e9 \u00fc mix', 'x'.repeat(300)]) {
      expect(decodeUtf8(encodeUtf8(s))).toBe(s);
    }
  });
});

describe('UTF-8 解码：非法序列按最长子段产出一个替换字符，绝不抛', () => {
  it('空输入 → 空串', () => {
    expect(decodeUtf8(bytes())).toBe('');
  });

  it('落单的 continuation 字节 = 1 个替换字符', () => {
    expect(decodeUtf8(bytes(0x80))).toBe(FFFD);
    expect(decodeUtf8(bytes(0xbf, 0xff))).toBe(FFFD + FFFD);
  });

  it('overlong 前导（0xc0/0xc1）与超范围前导（0xf5..）逐个报错', () => {
    expect(decodeUtf8(bytes(0xc0, 0x80))).toBe(FFFD + FFFD);
    expect(decodeUtf8(bytes(0xf5, 0x80, 0x80, 0x80))).toBe(FFFD + FFFD + FFFD + FFFD);
    expect(decodeUtf8(bytes(0xfe, 0xff))).toBe(FFFD + FFFD);
  });

  it('截断的多字节序列消耗掉已有的 continuation，只报 1 个替换字符', () => {
    expect(decodeUtf8(bytes(0xe2, 0x96))).toBe(FFFD);
    expect(decodeUtf8(bytes(0xf0, 0x9f, 0x98))).toBe(FFFD);
    // 中间夹了非 continuation：0xe2 单独成错，A 正常，0x96 又单独成错
    expect(decodeUtf8(bytes(0xe2, 0x41, 0x96))).toBe(FFFD + 'A' + FFFD);
  });

  it('编出代理项与超出 U+10FFFF 的序列按 WHATWG 拒绝', () => {
    expect(decodeUtf8(bytes(0xed, 0xa0, 0x80))).toBe(FFFD); // U+D800
    expect(decodeUtf8(bytes(0xf4, 0x90, 0x80, 0x80))).toBe(FFFD); // U+11000
    expect(decodeUtf8(bytes(0xf4, 0x8f, 0xbf, 0xbf))).toBe('\u{10ffff}'); // 合法上界
  });

  it('边界：U+0080 / U+07FF / U+0800 / U+FFFF / U+10000 往返一致', () => {
    for (const cp of [0x7f, 0x80, 0x7ff, 0x800, 0xffff, 0x10000, 0x10ffff]) {
      const s = String.fromCodePoint(cp);
      expect(decodeUtf8(encodeUtf8(s))).toBe(s);
    }
  });

  it('替换字符不影响后续合法字节：坏文件里的乱码 label 只坏自己', () => {
    const good = encodeUtf8('label');
    const mixed = new Uint8Array(good.length + 2);
    mixed[0] = 0xff;
    mixed[1] = 0xfe;
    mixed.set(good, 2);
    expect(decodeUtf8(mixed)).toBe(FFFD + FFFD + 'label');
  });
});
