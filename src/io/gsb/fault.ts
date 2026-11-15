/**
 * `.gsb` 读写器的错误建模。
 *
 * **为什么不复用内核的 `Degenerate`/`Result`**：那套词汇描述的是「几何方程无解、父对象退化」
 * 这类求值失败，而这里失败的是**字节流**——长度越界、opcode 不认识、chunk 缺失。
 * 两种词汇混用会让「这条 `why` 属于哪一层」失去答案，也违背 3.1 的分层（`io/` 依赖 `core/`，反之不可）。
 * 因此 `io/gsb/` 自带 `Fault`，与内核的 `Result` 形状相同（`ok` / `error`）但词汇独立。
 *
 * 只有 reason 字符串，没有中文提示文案：文案属 UI（M6），格式层只负责把「哪里坏了」说清楚。
 */

export type FaultReason =
  // —— 文件头（8.1 / 8.9）
  | 'header_too_short'
  | 'bad_magic'
  | 'version_major'
  // —— 分帧与校验（8.8）
  | 'crc_mismatch'
  | 'chunk_overrun'
  | 'meta_missing'
  | 'meta_not_first'
  | 'docs_missing'
  | 'page_missing'
  // —— 字节层读取（8.1 / 8.6）
  | 'truncated'
  | 'str_overrun'
  // —— OBJECT 记录与 payload（8.4 / 8.5 / 8.7）
  | 'object_overrun'
  | 'payload_overrun'
  | 'expr_overrun'
  | 'bad_opcode'
  | 'bad_enum'
  | 'bad_binop'
  | 'bad_unop'
  | 'bad_func'
  | 'bad_const'
  | 'bad_arity'
  | 'id_out_of_range'
  // —— 记录一致性（第 7.7 节）
  | 'iteration_counts_mismatch'
  // —— 兜底：不该出现的内部状态（写入端调用者传错参数）
  | 'internal';

/**
 * 这里**没有**「父对象缺失 / 重复 id / 环」这几项：那是 `Scene.loadObjects` 的判据
 * （它手里才有整页的依赖图），io 层再校验一遍就是第 9 节 #30 禁止的两个口径。
 * 装配阶段的被丢对象也不记在这里——`read()` 不碰内核，无从知道谁能装进场景；
 * 那份清单在 `link.ts` 的 `LinkedPage.dropped` 里，两件事各归各的失败域。
 */

export interface Fault {
  readonly reason: FaultReason;
  readonly detail?: Record<string, unknown>;
}

export type FResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Fault };

export function fok<T>(value: T): FResult<T> {
  return { ok: true, value };
}

export function ferr<T>(reason: FaultReason, detail?: Record<string, unknown>): FResult<T> {
  return { ok: false, error: detail === undefined ? { reason } : { reason, detail } };
}

/** 一次读取的完整报告：UI 据此提示、测试据此断言 */
export interface ReadReport {
  /** 「本该读出来但读不出来」的每一处：chunk 级损坏、记录截断、枚举越界 */
  readonly faults: readonly Fault[];
  /** 合法但可疑：CRC 不符、版本号超前、保留位非零、尾部多余字节、重复 chunk —— 数据一律照读 */
  readonly warnings: readonly string[];
}

export function hasFault(report: ReadReport, reason: FaultReason): boolean {
  return report.faults.some((f) => f.reason === reason);
}

export function hasWarning(report: ReadReport, warning: string): boolean {
  return report.warnings.includes(warning);
}

/** 可变累积器：读取路径上到处要记账，`ReadReport` 对外只暴露只读形状 */
export class Report {
  readonly faults: Fault[] = [];
  readonly warnings: string[] = [];

  fault(f: Fault): void {
    this.faults.push(f);
  }

  warn(warning: string): void {
    if (!this.warnings.includes(warning)) this.warnings.push(warning);
  }

  snapshot(): ReadReport {
    return { faults: [...this.faults], warnings: [...this.warnings] };
  }
}
