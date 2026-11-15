import type { ConstId } from './rpn';

/**
 * 表达式的语法树（ARCHITECTURE.md 第 2.3 节：解析器产出**带位置**的 AST，供 UI 报错定位）。
 * AST 是源文本层的结构，`rpn.ts` 的 ExprToken 是文件格式层的结构，两者不混。
 */

/** 源文本中的位置：index 为字符下标，line/col 从 1 起（UI 的行列显示口径） */
export interface SourcePos {
  readonly index: number;
  readonly line: number;
  readonly col: number;
}

/**
 * 引用对象的类别。8.7 用两个不同的 opcode 区分「度量」与「参数」，
 * 源文本里 `#12` 与 `$12` 一一对应；求值时拿它比对父对象真实类型，
 * 于是「把参数当度量引用」这类结构错误会显式报错而不是静默算出一个数。
 */
export type RefRole = 'measure' | 'param';

export type Ast =
  | { readonly kind: 'num'; readonly value: number; readonly pos: SourcePos }
  | { readonly kind: 'const'; readonly c: ConstId; readonly pos: SourcePos }
  /** `#<id>` / `$<id>`：引用一个已有对象的数值结果 */
  | { readonly kind: 'ref'; readonly id: number; readonly role: RefRole; readonly pos: SourcePos }
  | { readonly kind: 'neg'; readonly arg: Ast; readonly pos: SourcePos }
  | { readonly kind: 'bin'; readonly op: BinOpIdName; readonly lhs: Ast; readonly rhs: Ast; readonly pos: SourcePos }
  | { readonly kind: 'call'; readonly name: string; readonly args: readonly Ast[]; readonly pos: SourcePos };

/** 源文本里的算子名，与 rpn.ts 的编号解耦（编译期才换成编号） */
export type BinOpIdName = 'add' | 'sub' | 'mul' | 'div' | 'pow' | 'mod';
