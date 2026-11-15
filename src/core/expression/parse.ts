import { err, ok, type Result } from '../result';
import { MAX_EXPR_DEPTH, MAX_EXPR_SOURCE } from '../limits';
import type { Ast, BinOpIdName, SourcePos } from './ast';
import { lex, type LexToken } from './lex';
import { CONST_NAMES, isKnownName, resolveCall } from './funcs';

/**
 * 递归下降表达式解析器（ARCHITECTURE.md 第 2.3 节）。产出带位置的 AST；
 * 编译成 RPN 见 compile.ts，求值见 eval.ts。
 *
 * 文法（2.5 的「任意表达式」在这里具体化，刻意不做隐式乘法——`2pi` 报错而不是猜意图）：
 *   expr    := operand (BINOP expr)*        优先级 ^ > 一元负 > * / % > + -，^ 右结合
 *   operand := ('+'|'-')* primary           连续一元负号折叠成多层 neg
 *   primary := NUMBER | CONST | ('#'|'$')ID | NAME '(' args ')' | '(' expr ')'
 *   BINOP   := '+' | '-' | '*' | '/' | '^' | '%' | 'mod'
 */

/** `mod` 写作关键字，`%` 是它的别名（8.7 的 BINOP 列表里只有一个 mod） */
const BINARY: Readonly<Record<string, BinOpIdName>> = {
  '+': 'add',
  '-': 'sub',
  '*': 'mul',
  '/': 'div',
  '^': 'pow',
  '%': 'mod',
  mod: 'mod'
};

const PREC: Readonly<Record<BinOpIdName, number>> = {
  add: 2,
  sub: 2,
  mul: 3,
  div: 3,
  mod: 3,
  pow: 5
};

/** 一元负号的结合力低于 `^`，所以 `-2^2` 是 -(2²) = -4，与数学惯例一致 */
const UNARY_PREC = 4;

class Parser {
  private i = 0;
  /** 嵌套深度：在 JS 调用栈溢出之前收手（第 12 章要求内核不许抛异常） */
  private depth = 0;

  constructor(
    private readonly tokens: readonly LexToken[],
    private readonly source: string
  ) {}

  private peek(): LexToken | undefined {
    return this.tokens[this.i];
  }

  private isOpenParen(t: LexToken | undefined): boolean {
    return t !== undefined && t.kind === 'op' && t.op === '(';
  }

  private pos(index: number): SourcePos {
    let line = 1;
    let lineStart = 0;
    for (let k = 0; k < index; k++) {
      if (this.source[k] === '\n') {
        line++;
        lineStart = k + 1;
      }
    }
    return { index, line, col: index - lineStart + 1 };
  }

  /** 解析错误统一是 invalid_input：源文本非法是结构问题，不是几何退化 */
  private fail(why: string, index: number, extra: Record<string, unknown> = {}): Result<never> {
    return err('invalid_input', { why, ...this.pos(index), ...extra });
  }

  /** 超限与「写错了」分开：上限是文档第 5 节的资源约束，UI 据此提示「表达式太长/太深」而非标记某个字符 */
  private exceed(why: string, index: number, max: number): Result<never> {
    return err('limit_exceeded', { why, ...this.pos(index), max });
  }

  private binaryOp(t: LexToken | undefined): BinOpIdName | null {
    if (t === undefined) return null;
    if (t.kind === 'op') return BINARY[t.op] ?? null;
    if (t.kind === 'name') return BINARY[t.name] ?? null;
    return null;
  }

  parseRoot(): Result<Ast> {
    if (this.tokens.length === 0) return this.fail('empty_expression', 0);
    const ast = this.expr(0);
    if (!ast.ok) return ast;
    const rest = this.peek();
    if (rest !== undefined) return this.fail('trailing_token', rest.index);
    return ast;
  }

  /** 所有递归都走这一层，因此左结合的 `1+1+1+…` 循环不计入深度 */
  private expr(minPrec: number): Result<Ast> {
    this.depth++;
    if (this.depth > MAX_EXPR_DEPTH) {
      this.depth--;
      return this.exceed('nested_too_deep', this.peek()?.index ?? this.source.length, MAX_EXPR_DEPTH);
    }
    const r = this.exprInner(minPrec);
    this.depth--;
    return r;
  }

  private exprInner(minPrec: number): Result<Ast> {
    const first = this.operand();
    if (!first.ok) return first;
    let lhs = first.value;
    for (;;) {
      const t = this.peek();
      const op = this.binaryOp(t);
      if (op === null) return ok(lhs);
      if (PREC[op] < minPrec) return ok(lhs);
      const index = t!.index;
      this.i++;
      // ^ 右结合：右操作数以同一优先级继续；其余用 prec+1 保证左结合
      const rhs = op === 'pow' ? this.expr(PREC[op]) : this.expr(PREC[op] + 1);
      if (!rhs.ok) return rhs;
      lhs = { kind: 'bin', op, lhs, rhs: rhs.value, pos: this.pos(index) };
    }
  }

  /**
   * 一元前缀。负号个数先数完，操作数再以 UNARY_PREC 继续解析：
   * 这样 `-2^2` 是 -(2²)（^ 的结合力更强），而 `-2*3` 是 (-2)*3（* 的结合力更弱，留给外层循环）。
   */
  private operand(): Result<Ast> {
    let negs = 0;
    let negIndex = 0;
    for (;;) {
      const t = this.peek();
      if (t === undefined || t.kind !== 'op' || (t.op !== '-' && t.op !== '+')) break;
      if (t.op === '-') {
        if (negs === 0) negIndex = t.index;
        negs++;
      }
      this.i++;
    }
    if (negs === 0) return this.primary();
    const inner = this.expr(UNARY_PREC);
    if (!inner.ok) return inner;
    let node = inner.value;
    for (let k = 0; k < negs; k++) node = { kind: 'neg', arg: node, pos: this.pos(negIndex) };
    return ok(node);
  }

  private primary(): Result<Ast> {
    const t = this.peek();
    if (t === undefined) return this.fail('unexpected_end', this.source.length);
    switch (t.kind) {
      case 'num': {
        this.i++;
        return ok({ kind: 'num', value: t.value, pos: this.pos(t.index) });
      }
      case 'ref': {
        this.i++;
        return ok({ kind: 'ref', id: t.id, role: t.role, pos: this.pos(t.index) });
      }
      case 'name': {
        return this.callOrConst(t.name, t.index);
      }
      case 'op': {
        if (t.op !== '(') return this.fail('unexpected_operator', t.index, { char: t.op });
        this.i++;
        const inner = this.expr(0);
        if (!inner.ok) return inner;
        const close = this.peek();
        if (close === undefined || close.kind !== 'op' || close.op !== ')') {
          return this.fail('missing_rparen', close?.index ?? this.source.length);
        }
        this.i++;
        return inner;
      }
    }
  }

  private callOrConst(name: string, index: number): Result<Ast> {
    if (!this.isOpenParen(this.tokens[this.i + 1])) {
      const c = CONST_NAMES[name];
      if (c !== undefined) {
        this.i++;
        return ok({ kind: 'const', c, pos: this.pos(index) });
      }
      return this.fail(isKnownName(name) ? 'func_needs_paren' : 'unknown_name', index, { name });
    }
    // 带括号时先分清「名字根本不认识」与「认识了但是常量」：后者是拼错用法，前者是拼错名字
    if (CONST_NAMES[name] !== undefined) return this.fail('not_a_function', index, { name });
    if (!isKnownName(name)) return this.fail('unknown_name', index, { name });
    this.i += 2;
    const args: Ast[] = [];
    for (;;) {
      const arg = this.expr(0);
      if (!arg.ok) return arg;
      args.push(arg.value);
      const sep = this.peek();
      if (sep !== undefined && sep.kind === 'op' && sep.op === ',') {
        this.i++;
        continue;
      }
      break;
    }
    const close = this.peek();
    if (close === undefined || close.kind !== 'op' || close.op !== ')') {
      return this.fail('missing_rparen', close?.index ?? this.source.length, { name });
    }
    this.i++;
    // 参数个数在这里核掉；compile.ts 复用同一个 resolveCall 判定，口径只有一处
    if (!resolveCall(name, args.length).ok) {
      return this.fail('func_arity', index, { name, argCount: args.length });
    }
    return ok({ kind: 'call', name, args, pos: this.pos(index) });
  }
}

/** 源文本 → AST。失败一律走 Result，detail 带 index/line/col 供 UI 定位 */
export function parse(source: string): Result<Ast> {
  if (source.length > MAX_EXPR_SOURCE) {
    return err('limit_exceeded', { why: 'expr_source_too_long', length: source.length, max: MAX_EXPR_SOURCE });
  }
  const tokens = lex(source);
  if (!tokens.ok) return tokens;
  return new Parser(tokens.value, source).parseRoot();
}
