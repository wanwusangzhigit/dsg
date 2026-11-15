import { expect } from 'vitest';
import type { Fault, FResult } from '../../src/io/gsb/fault';

/** io 层的断言三件套，与 test/core/helpers.ts 同形但词汇是 Fault 而不是 Degenerate */
export function expectFOk<T>(r: FResult<T>): T {
  if (!r.ok) {
    throw new Error(`期望成功，实际失败：${r.error.reason} ${JSON.stringify(r.error.detail ?? {})}`);
  }
  return r.value;
}

export function expectFErr<T>(r: FResult<T>): Fault {
  if (r.ok) throw new Error(`期望失败，实际成功：${JSON.stringify(r.value)}`);
  return r.error;
}

export function expectFault<T>(r: FResult<T>, reason: string): Fault {
  const e = expectFErr(r);
  expect(e.reason, `${e.reason} ≠ ${reason}`).toBe(reason);
  return e;
}

export const detailOf = (f: Fault): Record<string, unknown> => f.detail ?? {};
