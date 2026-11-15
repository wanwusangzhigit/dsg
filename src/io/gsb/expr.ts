import { BinOpId, ConstId, funcArityOk, FuncId, RpnOp, UnOpId, type ExprToken } from '../../core/index';
import type { ByteReader, ByteWriter } from './bytes';
import { ferr, fok, type FResult } from './fault';

/**
 * 8.7 的表达式字节编码：`token_count u16` 后跟 token 序列。
 * `expression/rpn.ts` 的枚举值就是这里的字节，两边不另立编号（同 `objects/types.ts` 的口径）。
 *
 * **取值范围校验只在解码器做一次**：内核里 `evalRpn` / `applyBinOp` 假定 token 是合法枚举成员
 * （它们面对的是 compile 出来的内存对象），而字节流上没有 compile 这一步，
 * 于是「opcode 是 0x09」「binop 是 200」这类值必须在进入 `Params` 之前被拦下——
 * 否则它们会伪装成合法定义存进场景，求值时靠 switch 的 default 兜住就已经太晚了
 * （ARCHITECTURE 第 9 节 #30：一条约束只允许一个口径，这里选字节边界）。
 */

/** 8.7 的七个 opcode 各自的附加字节宽度（不含 opcode 本身） */
const PAYLOAD_WIDTH: Record<RpnOp, number> = {
  [RpnOp.PUSH_NUMBER]: 8,
  [RpnOp.PUSH_MEASURE]: 4,
  [RpnOp.PUSH_PARAM]: 4,
  [RpnOp.PUSH_CONST]: 1,
  [RpnOp.BINOP]: 1,
  [RpnOp.UNOP]: 1,
  [RpnOp.FUNC]: 2
};

export function encodeExpr(w: ByteWriter, tokens: readonly ExprToken[]): void {
  w.u16(tokens.length);
  for (const t of tokens) {
    w.u8(t.op);
    switch (t.op) {
      case RpnOp.PUSH_NUMBER:
        w.f64(t.value);
        break;
      case RpnOp.PUSH_MEASURE:
      case RpnOp.PUSH_PARAM:
        w.u32(t.id);
        break;
      case RpnOp.PUSH_CONST:
        w.u8(t.c);
        break;
      case RpnOp.BINOP:
      case RpnOp.UNOP:
        w.u8(t.id);
        break;
      case RpnOp.FUNC:
        w.u8(t.id);
        w.u8(t.arity);
        break;
    }
  }
}

/** 3.2：页内 id 从 1 起，0 永远不是合法引用 */
function checkId(id: number): FResult<number> {
  if (id < 1) return ferr('id_out_of_range', { id });
  return fok(id);
}

const BINOP_MAX = BinOpId.MOD;
const UNOP_MAX = UnOpId.SGN;
const FUNC_MAX = FuncId.LOG;
const CONST_MAX = ConstId.E;

export function decodeExpr(r: ByteReader): FResult<readonly ExprToken[]> {
  const count = r.u16();
  const out: ExprToken[] = [];
  for (let i = 0; i < count; i++) {
    if (!r.has(1)) return ferr('expr_overrun', { token: i, need: 1 });
    const opcode = r.u8();
    switch (opcode) {
      case RpnOp.PUSH_NUMBER: {
        if (!r.has(8)) return ferr('expr_overrun', { token: i, need: 8 });
        out.push({ op: RpnOp.PUSH_NUMBER, value: r.f64() });
        break;
      }
      case RpnOp.PUSH_MEASURE: {
        if (!r.has(4)) return ferr('expr_overrun', { token: i, need: 4 });
        const id = checkId(r.u32());
        if (!id.ok) return id;
        out.push({ op: RpnOp.PUSH_MEASURE, id: id.value });
        break;
      }
      case RpnOp.PUSH_PARAM: {
        if (!r.has(4)) return ferr('expr_overrun', { token: i, need: 4 });
        const id = checkId(r.u32());
        if (!id.ok) return id;
        out.push({ op: RpnOp.PUSH_PARAM, id: id.value });
        break;
      }
      case RpnOp.PUSH_CONST: {
        if (!r.has(1)) return ferr('expr_overrun', { token: i, need: 1 });
        const c = r.u8();
        if (c > CONST_MAX) return ferr('bad_const', { c, max: CONST_MAX });
        out.push({ op: RpnOp.PUSH_CONST, c: c as ConstId });
        break;
      }
      case RpnOp.BINOP: {
        if (!r.has(1)) return ferr('expr_overrun', { token: i, need: 1 });
        const id = r.u8();
        if (id > BINOP_MAX) return ferr('bad_binop', { id, max: BINOP_MAX });
        out.push({ op: RpnOp.BINOP, id: id as BinOpId });
        break;
      }
      case RpnOp.UNOP: {
        if (!r.has(1)) return ferr('expr_overrun', { token: i, need: 1 });
        const id = r.u8();
        if (id > UNOP_MAX) return ferr('bad_unop', { id, max: UNOP_MAX });
        out.push({ op: RpnOp.UNOP, id: id as UnOpId });
        break;
      }
      case RpnOp.FUNC: {
        if (!r.has(2)) return ferr('expr_overrun', { token: i, need: 2 });
        const id = r.u8();
        const arity = r.u8();
        if (id > FUNC_MAX) return ferr('bad_func', { id, max: FUNC_MAX });
        if (!funcArityOk(id as FuncId, arity)) return ferr('bad_arity', { id, arity });
        out.push({ op: RpnOp.FUNC, id: id as FuncId, arity });
        break;
      }
      default:
        return ferr('bad_opcode', { opcode, token: i });
    }
  }
  // expr 区段尾部的多余字节按 8.4 的前向兼容原则跳过，不算损坏：未来的 opcode 扩充只会加 token，
  // 而 token 数由 count 决定，剩下的只可能是更新版本写入的、本版本认不出的东西
  r.drain();
  return fok(out);
}

/** 8.7 的 PAYLOAD_WIDTH 表存在的理由：编码与解码的字节宽度必须同源，这里顺便把它钉给测试 */
export function exprByteLength(tokens: readonly ExprToken[]): number {
  let n = 2;
  for (const t of tokens) n += 1 + PAYLOAD_WIDTH[t.op];
  return n;
}
