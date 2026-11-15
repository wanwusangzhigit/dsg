import { err, ok, type Result } from '../result';

/**
 * 表达式源文本的词法单元（parse.ts 的前半段，单独成文件是为了让「字符→词」与「词→树」各自可测）。
 * 只服务中缀源文本；`.gsb` 里存的是 RPN（8.7），不经过这里。
 */

export type LexOp = '+' | '-' | '*' | '/' | '^' | '%' | '(' | ')' | ',';

export type LexToken =
  | { readonly kind: 'num'; readonly value: number; readonly index: number }
  /** 标识符：常量名、函数名，以及中缀的 `mod`。已做小写折叠 */
  | { readonly kind: 'name'; readonly name: string; readonly index: number }
  /** `#<id>` 引用度量类对象，`$<id>` 引用参数类对象（对应 8.7 的两个 opcode） */
  | { readonly kind: 'ref'; readonly id: number; readonly role: 'measure' | 'param'; readonly index: number }
  | { readonly kind: 'op'; readonly op: LexOp; readonly index: number };

const isDigit = (c: string): boolean => c >= '0' && c <= '9';
const isIdentStart = (c: string): boolean => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === 'π';
const isIdentPart = (c: string): boolean => isIdentStart(c) || isDigit(c);
const OPS: Readonly<Record<string, LexOp>> = {
  '+': '+',
  '-': '-',
  '*': '*',
  '/': '/',
  '^': '^',
  '%': '%',
  '(': '(',
  ')': ')',
  ',': ','
};

function isSpace(c: string): boolean {
  return c === ' ' || c === '\t' || c === '\n' || c === '\r';
}

/**
 * 数字：整数/小数（允许 `.5` 这种省略整数位的写法）+ 可选指数。
 * 指数只在 `e`/`E` 后面确实跟着数字时才吃掉，这样 `2e` 里的 `e` 仍被识别为常量 e。
 */
function lexNumber(s: string, start: number): Result<{ readonly token: LexToken; readonly next: number }> {
  let i = start;
  while (i < s.length && isDigit(s[i]!)) i++;
  if (i < s.length && s[i] === '.') {
    i++;
    while (i < s.length && isDigit(s[i]!)) i++;
  }
  const expChar = i < s.length ? s[i] : '';
  if (expChar === 'e' || expChar === 'E') {
    let j = i + 1;
    if (j < s.length && (s[j] === '+' || s[j] === '-')) j++;
    if (j < s.length && isDigit(s[j]!)) {
      while (j < s.length && isDigit(s[j]!)) j++;
      i = j;
    }
  }
  const text = s.slice(start, i);
  const value = Number(text);
  if (!Number.isFinite(value)) return err('invalid_input', { why: 'number_not_finite', index: start, text });
  return ok({ token: { kind: 'num', value, index: start }, next: i });
}

export function lex(source: string): Result<readonly LexToken[]> {
  const out: LexToken[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i]!;
    if (isSpace(c)) {
      i++;
      continue;
    }
    if (isDigit(c) || (c === '.' && isDigit(source[i + 1] ?? ''))) {
      const r = lexNumber(source, i);
      if (!r.ok) return r;
      out.push(r.value.token);
      i = r.value.next;
      continue;
    }
    if (c === '#' || c === '$') {
      const role = c === '#' ? 'measure' : 'param';
      let j = i + 1;
      while (j < source.length && isDigit(source[j]!)) j++;
      if (j === i + 1) return err('invalid_input', { why: 'ref_needs_digits', index: i });
      const id = Number(source.slice(i + 1, j));
      if (!Number.isInteger(id) || id <= 0) {
        return err('invalid_input', { why: 'ref_id_invalid', index: i, text: source.slice(i, j) });
      }
      out.push({ kind: 'ref', id, role, index: i });
      i = j;
      continue;
    }
    if (isIdentStart(c)) {
      let j = i;
      while (j < source.length && isIdentPart(source[j]!)) j++;
      out.push({ kind: 'name', name: source.slice(i, j).toLowerCase(), index: i });
      i = j;
      continue;
    }
    const op = OPS[c];
    if (op !== undefined) {
      out.push({ kind: 'op', op, index: i });
      i++;
      continue;
    }
    return err('invalid_input', { why: 'unexpected_char', index: i, char: c });
  }
  return ok(out);
}
