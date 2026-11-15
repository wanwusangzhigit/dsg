/**
 * `.gsb` 的 UTF-8 编解码（8.6 STR）。
 *
 * 为什么不用运行时的 `TextEncoder/TextDecoder`：那两个是 Node / DOM 的全局，
 * 而 `src/` 要在内核（3.1 零平台依赖）、主进程、渲染进程三处同构地跑；
 * 把平台全局引进化层等于给「内核不许依赖平台」这条铁律开一个不用 import 就能绕过的后门。
 * 代价是约 80 行必须自己测的代码，`test/io/gsb_utf8.test.ts` 按 WHATWG 的替换规则钉住它。
 */

const REPLACEMENT = 0xfffd;

/** 单个码点的字节数（编码侧按码点分档，解码侧按首字节分档） */
function encodedLength(cp: number): number {
  if (cp < 0x80) return 1;
  if (cp < 0x800) return 2;
  if (cp < 0x10000) return 3;
  return 4;
}

export function utf8ByteLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const cu = s.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff && i + 1 < s.length) {
      const lo = s.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        n += 4;
        i++;
        continue;
      }
    }
    // 落单代理项按 WHATWG 编成 U+FFFD（3 字节），不静默丢弃
    n += cu >= 0xd800 && cu <= 0xdfff ? 3 : encodedLength(cu);
  }
  return n;
}

export function encodeUtf8(s: string): Uint8Array {
  const out = new Uint8Array(utf8ByteLength(s));
  let p = 0;
  const put = (cp: number): void => {
    if (cp < 0x80) {
      out[p++] = cp;
    } else if (cp < 0x800) {
      out[p++] = 0xc0 | (cp >> 6);
      out[p++] = 0x80 | (cp & 0x3f);
    } else if (cp < 0x10000) {
      out[p++] = 0xe0 | (cp >> 12);
      out[p++] = 0x80 | ((cp >> 6) & 0x3f);
      out[p++] = 0x80 | (cp & 0x3f);
    } else {
      out[p++] = 0xf0 | (cp >> 18);
      out[p++] = 0x80 | ((cp >> 12) & 0x3f);
      out[p++] = 0x80 | ((cp >> 6) & 0x3f);
      out[p++] = 0x80 | (cp & 0x3f);
    }
  };
  for (let i = 0; i < s.length; i++) {
    const cu = s.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff && i + 1 < s.length) {
      const lo = s.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        put(0x10000 + ((cu - 0xd800) << 10) + (lo - 0xdc00));
        i++;
        continue;
      }
    }
    put(cu >= 0xd800 && cu <= 0xdfff ? REPLACEMENT : cu);
  }
  return out;
}

/**
 * 解码永不失败也不抛：非法序列消耗掉它的**最长子段**并产出一个 U+FFFD
 * （WHATWG 口径），于是坏文件里的一个乱码 label 只会显示成 replacement 字符，
 * 而不会让整个 chunk 解析中断。
 */
export function decodeUtf8(bytes: ArrayLike<number>): string {
  const parts: string[] = [];
  let run = '';
  let i = 0;
  const n = bytes.length;
  const flush = (): void => {
    if (run !== '') {
      parts.push(run);
      run = '';
    }
  };
  const bad = (): void => {
    flush();
    parts.push(String.fromCodePoint(REPLACEMENT));
  };
  while (i < n) {
    const b = bytes[i]!;
    if (b < 0x80) {
      run += String.fromCharCode(b);
      i++;
      continue;
    }
    let need: number;
    let min: number;
    if (b >= 0xc2 && b <= 0xdf) {
      need = 1;
      min = 0x80;
    } else if (b >= 0xe0 && b <= 0xef) {
      need = 2;
      min = 0x800;
    } else if (b >= 0xf0 && b <= 0xf4) {
      need = 3;
      min = 0x10000;
    } else {
      // 落单的 continuation、0xc0/0xc1 的 overlong、0xf5..0xff 的超范围首字节
      bad();
      i++;
      continue;
    }
    let k = 0;
    while (k < need && i + 1 + k < n && (bytes[i + 1 + k]! & 0xc0) === 0x80) k++;
    if (k < need) {
      bad();
      i += 1 + k;
      continue;
    }
    let cp = b & (0x7f >> need);
    for (let j = 1; j <= need; j++) cp = (cp << 6) | (bytes[i + j]! & 0x3f);
    if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
      bad();
      i += need + 1;
      continue;
    }
    flush();
    parts.push(String.fromCodePoint(cp));
    i += need + 1;
  }
  flush();
  return parts.join('');
}
