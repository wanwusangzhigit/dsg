import { ferr, type FResult, type FaultReason } from './fault';
import { decodeUtf8, encodeUtf8 } from './utf8';

/**
 * `.gsb` 的字节层：小端序定宽读写（agents.md 8.1）与 STR（8.6）。
 * 这一层只懂「宽度」，不懂任何字段语义——chunk 框架在 `frame.ts`，payload 在 `payload.ts`。
 *
 * 错误口径不对称，且是刻意的：
 *   写入端越界即抛：只有一个数字放进 u8/u16 才可能触发，那是本层调用者的编程错误，
 *     永远来自我们自己的代码而不是文件，测试阶段就该暴露（第 12 章禁止的是**求值**抛异常）。
 *   读取端永不抛：面对的是损坏乃至敌意的文件，越界读返回 0 并置**粘性错误**，
 *     由调用方在解析结束时汇总成报告；单个字段的损坏不会中断其余对象的读取。
 */

/** 8.1：所有 chunk 严格 4 字节对齐，length 不含填充 */
export const ALIGN = 4;

/** 补齐到 4 字节所需的填充字节数 */
export function padOf(length: number): number {
  return (ALIGN - (length % ALIGN)) % ALIGN;
}

function checked(v: number, bits: 8 | 16 | 32, signed: boolean, name: string): number {
  if (!Number.isInteger(v)) throw new RangeError(`写入 ${name}：需要整数，实际是 ${v}`);
  const max = signed ? 2 ** (bits - 1) - 1 : 2 ** bits - 1;
  const min = signed ? -(2 ** (bits - 1)) : 0;
  if (v < min || v > max) {
    throw new RangeError(`写入 ${name}：${v} 超出 ${signed ? 'i' : 'u'}${bits} 范围 [${min}, ${max}]`);
  }
  return v;
}

/** `*Sat` 系列的取法：NaN → 下界，±Inf → 对应方向的边界，其余向零取整后夹进范围 */
function saturate(v: number, min: number, max: number): number {
  if (Number.isNaN(v)) return min;
  if (v === Infinity) return max;
  if (v === -Infinity) return min;
  const t = Math.trunc(v);
  return t < min ? min : t > max ? max : t;
}

/** 可增长的字节写入器。8 字节以上一律走 DataView，保证小端序与 f64 位模式一致 */
export class ByteWriter {
  private buf: Uint8Array;
  private view: DataView;
  private pos = 0;

  constructor(capacity = 4096) {
    this.buf = new Uint8Array(capacity);
    this.view = new DataView(this.buf.buffer);
  }

  get length(): number {
    return this.pos;
  }

  private reserve(n: number): void {
    if (this.pos + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  u8(v: number): this {
    checked(v, 8, false, 'u8');
    this.reserve(1);
    this.view.setUint8(this.pos, v);
    this.pos += 1;
    return this;
  }

  u16(v: number): this {
    checked(v, 16, false, 'u16');
    this.reserve(2);
    this.view.setUint16(this.pos, v, true);
    this.pos += 2;
    return this;
  }

  i16(v: number): this {
    checked(v, 16, true, 'i16');
    this.reserve(2);
    this.view.setInt16(this.pos, v, true);
    this.pos += 2;
    return this;
  }

  u32(v: number): this {
    checked(v, 32, false, 'u32');
    this.reserve(4);
    this.view.setUint32(this.pos, v, true);
    this.pos += 4;
    return this;
  }

  i32(v: number): this {
    checked(v, 32, true, 'i32');
    this.reserve(4);
    this.view.setInt32(this.pos, v, true);
    this.pos += 4;
    return this;
  }

  /** 8.1 的 total_size 是 u64；JS 侧只有 BigInt 能无损表示，格式层不做近似 */
  u64(v: bigint): this {
    this.reserve(8);
    this.view.setBigUint64(this.pos, v, true);
    this.pos += 8;
    return this;
  }

  /** 8.4 META 的时间戳是 i64（Unix 毫秒） */
  i64(v: bigint): this {
    this.reserve(8);
    this.view.setBigInt64(this.pos, v, true);
    this.pos += 8;
    return this;
  }

  f32(v: number): this {
    this.reserve(4);
    this.view.setFloat32(this.pos, v, true);
    this.pos += 4;
    return this;
  }

  /**
   * f64 不拒绝 NaN / ±Infinity：±INF 是 ARCHITECTURE 第 7.7 节④ 指定的「未指定区间」编码，
   * 而 NaN 只能来自 params 本身就是 NaN 的对象——文件写出的是**定义**，
   * 读回来求值失败正是期望行为（3.3 保证 NaN 进不了 Geometry）。
   */
  f64(v: number): this {
    this.reserve(8);
    this.view.setFloat64(this.pos, v, true);
    this.pos += 8;
    return this;
  }

  raw(bytes: ArrayLike<number>): this {
    this.reserve(bytes.length);
    this.buf.set(bytes, this.pos);
    this.pos += bytes.length;
    return this;
  }

  /** 8.6：u32 字节数 + UTF-8 字节，不含结尾 0；空串写 length = 0 */
  str(s: string): this {
    const bytes = encodeUtf8(s);
    this.u32(bytes.length);
    return this.raw(bytes);
  }

  /**
   * 饱和写入：值放不进这个宽度时取**最近的合法值**，而不是抛、也不是绕回 0。
   * 理由是内核对这些字段本来就要么夹取要么判失败（`clampDecimals`、`locus_sample_count`、
   * 迭代深度…），饱和后的边界值与原值在求值上等价——`decimals = 300` 与 `255` 都夹到 15，
   * 而若把它们写成 0 反倒会把一个「显示 15 位」的对象存成「显示 0 位」。
   * 于是「保存绝不炸」与「保存不丢定义」同时成立。
   */
  u8Sat(v: number): this {
    return this.u8(saturate(v, 0, 255));
  }

  u16Sat(v: number): this {
    return this.u16(saturate(v, 0, 65535));
  }

  u32Sat(v: number): this {
    return this.u32(saturate(v, 0, 4294967295));
  }

  i32Sat(v: number): this {
    return this.i32(saturate(v, -2147483648, 2147483647));
  }

  /** 只在「本条记录到此结束」处调用（chunk 边界），记录内部字段一律紧凑排列（8.4） */
  pad(): this {
    const n = padOf(this.pos);
    this.reserve(n);
    this.pos += n;
    return this;
  }

  /** 已写入字节的快照（副本，可安全长期持有） */
  take(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

/**
 * 游标式读取器。`limit` 界定可读范围：chunk 框架用它把每个 payload 圈成独立小世界，
 * 一个 chunk 读穿了自己的末尾就只会影响到自己。
 */
export class ByteReader {
  private readonly view: DataView;
  private pos: number;
  private readonly end: number;
  /** 粘性错误：首个结构错误，后续读取一律返回零值不再推进（调用方在末尾检查） */
  private fail: { reason: FaultReason; detail?: Record<string, unknown> } | null = null;

  constructor(bytes: Uint8Array, offset = 0, length = bytes.length - offset) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = offset;
    this.end = offset + Math.max(0, Math.min(length, bytes.length - offset));
  }

  /** 从当前游标切出一段子读取器（父游标同步前移 length 字节，不看填充） */
  child(length: number): ByteReader {
    const c = new ByteReader(this.source(), this.pos, length);
    this.pos += length;
    return c;
  }

  private source(): Uint8Array {
    return new Uint8Array(this.view.buffer, this.view.byteOffset, this.view.byteLength);
  }

  get offset(): number {
    return this.pos;
  }

  get remaining(): number {
    return this.end - this.pos;
  }

  atEnd(): boolean {
    return this.pos >= this.end;
  }

  get failed(): boolean {
    return this.fail !== null;
  }

  get error(): FResult<never> | null {
    if (this.fail === null) return null;
    return ferr(this.fail.reason, this.fail.detail);
  }

  /** 记录首个错误；已有错误时不覆盖，保证「首个损坏点」可被报告 */
  mark(reason: FaultReason, detail?: Record<string, unknown>): void {
    if (this.fail === null) this.fail = { reason, detail };
  }

  private short(need: number, what: string): boolean {
    if (this.remaining >= need) return false;
    this.mark('truncated', { need, got: this.remaining, reading: what });
    return true;
  }

  has(n: number): boolean {
    return !this.failed && this.remaining >= n;
  }

  u8(): number {
    if (this.short(1, 'u8')) return 0;
    const v = this.view.getUint8(this.pos);
    this.pos += 1;
    return v;
  }

  u16(): number {
    if (this.short(2, 'u16')) return 0;
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  u32(): number {
    if (this.short(4, 'u32')) return 0;
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  i32(): number {
    if (this.short(4, 'i32')) return 0;
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }

  u64(): bigint {
    if (this.short(8, 'u64')) return 0n;
    const v = this.view.getBigUint64(this.pos, true);
    this.pos += 8;
    return v;
  }

  i64(): bigint {
    if (this.short(8, 'i64')) return 0n;
    const v = this.view.getBigInt64(this.pos, true);
    this.pos += 8;
    return v;
  }

  f32(): number {
    if (this.short(4, 'f32')) return 0;
    const v = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }

  f64(): number {
    if (this.short(8, 'f64')) return 0;
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  /** 返回副本：opaque chunk 要长期持有这些字节，不能依赖读取器的缓冲区存活 */
  bytes(n: number): Uint8Array {
    if (this.short(n, 'bytes')) return new Uint8Array(0);
    const out = this.source().slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  str(): string {
    if (this.failed) return '';
    const len = this.u32();
    if (this.failed) return '';
    if (this.remaining < len) {
      this.mark('str_overrun', { len, got: this.remaining });
      return '';
    }
    const out = decodeUtf8(this.source().subarray(this.pos, this.pos + len));
    this.pos += len;
    return out;
  }

  /**
   * 尾部追加字段的缺省读法（ARCHITECTURE 第 7 章的扩展方案依赖它）：
   * 剩余字节不够时**不记错误**，直接给默认值——旧文件缺追加字段是合法情形，不是损坏。
   */
  u8Or(def: number): number {
    return this.has(1) ? this.u8() : def;
  }

  u16Or(def: number): number {
    return this.has(2) ? this.u16() : def;
  }

  f32Or(def: number): number {
    return this.has(4) ? this.f32() : def;
  }

  f64Or(def: number): number {
    return this.has(8) ? this.f64() : def;
  }

  strOr(def: string): string {
    return this.has(4) ? this.str() : def;
  }

  /** 跳过 payload 尾部认不出的字节（8.4 前向兼容原则）：不报错，只前进 */
  skip(n: number): void {
    if (n <= 0) return;
    if (this.remaining < n) {
      this.mark('truncated', { need: n, got: this.remaining, reading: 'skip' });
      return;
    }
    this.pos += n;
  }

  /** 跳到本段末尾：字段读完后剩下的字节一律忽略（8.4「实际解析长度小于 payload_len」） */
  drain(): void {
    this.pos = this.end;
  }
}

/** 校验字节段是否为可打印的 4 字符 ASCII chunk 类型（8.3）；不合规也不抛，交给 unknown 通道 */
export function chunkTypeName(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return s;
}

/** 4 字符 ASCII chunk 类型（8.3）；长度不是 4 直接抛——同样是编程错误 */
export function chunkType(name: string): Uint8Array {
  if (name.length !== 4) throw new RangeError(`chunk 类型必须是 4 个 ASCII 字符：${name}`);
  return encodeUtf8(name);
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
