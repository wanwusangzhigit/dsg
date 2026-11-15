/**
 * CRC32（8.8 的 `payload_crc32`）：多项式 0xEDB88320 的反射实现，初值 0xFFFFFFFF、输出取反。
 * 与 zlib / PNG / gzip 的 CRC-32 同一条口径，因此不必自证——但也不引入任何依赖（第 12 章：全离线）。
 *
 * 校验范围是「chunk 序列的全部字节，不含 32 字节文件头，**含对齐填充**」。
 * 8.8 只说了「不含文件头」，是否含填充必须固定一个口径：含填充让写入端不必排除尾部零，
 * 读取端的 CRC 覆盖到的正是它接下来要解析的全部字节。
 */

const POLY = 0xedb88320;

/** 表在首次使用时构建；不做模块级副作用，测试里单独调用 crc32 也能跑 */
let table: Uint32Array | null = null;

function tableOf(): Uint32Array {
  if (table !== null) return table;
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) === 1 ? POLY ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  table = t;
  return t;
}

export function crc32(bytes: ArrayLike<number>): number {
  const t = tableOf();
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = t[(c ^ (bytes[i]! & 0xff)) & 0xff]! ^ (c >>> 8);
  }
  return (~c) >>> 0;
}
