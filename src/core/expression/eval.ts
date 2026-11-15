import { err, ok, type Result } from '../result';
import { MAX_EXPR_TOKENS } from '../limits';
import type { AngleUnit } from '../geometry/measure';
import type { RefRole } from './ast';
import { applyBinOp, applyFunc, applyUnOp, constValue, funcArityOk } from './funcs';
import { FuncId, RpnOp, type ExprToken } from './rpn';

/**
 * RPN 栈机（agents.md 8.7 的「求值时用栈机，操作数为 f64」）。
 *
 * 这一层刻意不认识 Geometry / ObjType：引用解析交给回调，由 objects 层负责
 * 「按 id 找父对象、校验类别、把角度从内核弧度换算到本表达式的口径」。
 * 表达式引擎因此只处理 f64，可独立测试，也不会被拖进对象图的依赖里。
 */

/** 引用解析器：把 8.7 里的对象 id 变成一个 f64；失败原因由调用方给出 */
export type RefResolver = (id: number, role: RefRole) => Result<number>;

export function evalRpn(tokens: readonly ExprToken[], angleUnit: AngleUnit, resolve: RefResolver): Result<number> {
  // 上限检查是**入口守卫**：token 流可能来自损坏的 `.gsb`，parse/compile 不在那条路径上
  if (tokens.length > MAX_EXPR_TOKENS) {
    return err('limit_exceeded', { why: 'expr_too_long', count: tokens.length, max: MAX_EXPR_TOKENS });
  }
  const stack: number[] = [];
  const pop = (n: number): Result<void> =>
    stack.length >= n ? ok(undefined) : err('invalid_input', { why: 'expr_stack_underflow', need: n, have: stack.length });
  const push = (v: number): Result<void> => {
    // 良构的 RPN 里栈深不会超过 token 数；超了说明 token 流是拼出来的
    if (stack.length >= tokens.length) return err('limit_exceeded', { why: 'expr_stack_overflow', depth: stack.length });
    stack.push(v);
    return ok(undefined);
  };

  for (const t of tokens) {
    switch (t.op) {
      case RpnOp.PUSH_NUMBER: {
        if (!Number.isFinite(t.value)) return err('invalid_input', { why: 'number_not_finite', value: t.value });
        const r = push(t.value);
        if (!r.ok) return r;
        break;
      }
      case RpnOp.PUSH_CONST: {
        const v = constValue(t.c);
        if (!v.ok) return v;
        const r = push(v.value);
        if (!r.ok) return r;
        break;
      }
      case RpnOp.PUSH_MEASURE: {
        const v = resolve(t.id, 'measure');
        if (!v.ok) return v;
        const r = push(v.value);
        if (!r.ok) return r;
        break;
      }
      case RpnOp.PUSH_PARAM: {
        const v = resolve(t.id, 'param');
        if (!v.ok) return v;
        const r = push(v.value);
        if (!r.ok) return r;
        break;
      }
      case RpnOp.BINOP: {
        const p = pop(2);
        if (!p.ok) return p;
        const b = stack.pop()!;
        const a = stack.pop()!;
        const v = applyBinOp(t.id, a, b);
        if (!v.ok) return v;
        const r = push(v.value);
        if (!r.ok) return r;
        break;
      }
      case RpnOp.UNOP: {
        const p = pop(1);
        if (!p.ok) return p;
        const x = stack.pop()!;
        const v = applyUnOp(t.id, x, angleUnit);
        if (!v.ok) return v;
        const r = push(v.value);
        if (!r.ok) return r;
        break;
      }
      case RpnOp.FUNC: {
        if (!funcArityOk(t.id, t.arity)) {
          return err('invalid_input', { why: 'func_arity_mismatch', id: FuncId[t.id], arity: t.arity });
        }
        const p = pop(t.arity);
        if (!p.ok) return p;
        const args = stack.splice(stack.length - t.arity, t.arity);
        const v = applyFunc(t.id, args, angleUnit);
        if (!v.ok) return v;
        const r = push(v.value);
        if (!r.ok) return r;
        break;
      }
    }
  }
  const last = stack[0];
  if (stack.length !== 1 || last === undefined) {
    return err('invalid_input', { why: 'expr_not_reduced', depth: stack.length });
  }
  // 溢出（1e308²）与 0/0 类的漏网之鱼都在这里收口：宁可 invalid，也不让 NaN 流向文本与画布
  return Number.isFinite(last) ? ok(last) : err('numeric', { why: 'expr_result', value: last });
}
