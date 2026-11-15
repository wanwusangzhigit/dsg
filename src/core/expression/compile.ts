import { ok, type Result } from '../result';
import type { Ast, BinOpIdName } from './ast';
import { BinOpId, RpnOp, UnOpId, type ExprToken } from './rpn';
import { resolveCall } from './funcs';

/** AST 的算子名 → 8.7 的 BINOP 编号 */
const BIN: Readonly<Record<BinOpIdName, BinOpId>> = {
  add: BinOpId.ADD,
  sub: BinOpId.SUB,
  mul: BinOpId.MUL,
  div: BinOpId.DIV,
  pow: BinOpId.POW,
  mod: BinOpId.MOD
};

/**
 * AST → 逆波兰序列（ARCHITECTURE.md 第 2.3 节的中间一步，产物就是 `.gsb` 里要写的字节序列，8.7）。
 *
 * 递归安全性：AST 的深度已由解析器的 MAX_EXPR_DEPTH 卡住，这里只是后序遍历，不会更深。
 * 这里**不查 token 上限**：上限由 evalRpn 在求值时统一把关（那是所有来源——解析、UI 拼装、
 * 文件读回——共同的必经之路），对象因此会规规矩矩地进入 invalid 而不是带着超限数据写出文件。
 */
export function compile(ast: Ast): Result<readonly ExprToken[]> {
  const out: ExprToken[] = [];
  const emit = (node: Ast): Result<void> => {
    switch (node.kind) {
      case 'num': {
        out.push({ op: RpnOp.PUSH_NUMBER, value: node.value });
        return ok(undefined);
      }
      case 'const': {
        out.push({ op: RpnOp.PUSH_CONST, c: node.c });
        return ok(undefined);
      }
      case 'ref': {
        out.push(node.role === 'measure' ? { op: RpnOp.PUSH_MEASURE, id: node.id } : { op: RpnOp.PUSH_PARAM, id: node.id });
        return ok(undefined);
      }
      case 'neg': {
        const a = emit(node.arg);
        if (!a.ok) return a;
        out.push({ op: RpnOp.UNOP, id: UnOpId.NEG });
        return ok(undefined);
      }
      case 'bin': {
        const l = emit(node.lhs);
        if (!l.ok) return l;
        const r = emit(node.rhs);
        if (!r.ok) return r;
        out.push({ op: RpnOp.BINOP, id: BIN[node.op] });
        return ok(undefined);
      }
      case 'call': {
        for (const arg of node.args) {
          const a = emit(arg);
          if (!a.ok) return a;
        }
        const target = resolveCall(node.name, node.args.length);
        if (!target.ok) return target;
        out.push(
          target.value.form === 'unop'
            ? { op: RpnOp.UNOP, id: target.value.id }
            : { op: RpnOp.FUNC, id: target.value.id, arity: node.args.length }
        );
        return ok(undefined);
      }
    }
  };
  const r = emit(ast);
  if (!r.ok) return r;
  return ok(out);
}
