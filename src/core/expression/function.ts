/**
 * 函数图像 y = f(x) 的表达式封装。
 *
 * 复用已有的解析 / 编译 / 栈机三件套，只多一件事：**独立变量**。
 * 文法里没有 `x` 这个记号（`#`/`$` 后面跟的是对象 id），于是这里在解析前把
 * 独立出现的小写 `x` / 大写 `X` 换成 `$0`——一个不可能与画布对象 id 冲突的占位引用。
 * 求值时由调用方把 0 解析成当前采样横坐标，表达式引擎本身因此完全不知道函数图像的存在。
 *
 * 替换是**按标识符边界**做的：`exp`、`max`、`sin` 里的 x 不会被当成变量，
 * 写成 `2x` 这种隐式乘法仍然按解析器的规则报错（不猜用户意图）。
 */

import { err, ok, type Result } from '../result';
import type { ExprToken } from './rpn';
import { evalRpn } from './eval';
import { compile } from './compile';
import { parse } from './parse';

/**
 * 独立变量的占位 id：格式层要求引用 id ≥ 1（0 永远不是合法引用），
 * 因此取 u32 的上界——真实对象 id 从 1 单调递增，几乎不可能撞上；
 * 即便撞上，函数求值器也只认这个 id、其余引用一律报错，不会误读画布对象。
 */
export const FUNCTION_VAR_ID = 0xffffffff;

const VARIABLE = /(^|[^A-Za-z0-9_])[xX](?![A-Za-z0-9_])/g;

/** 源码 → 编译后的 RPN。解析错误原样返回（调用方把它报给对话框/状态栏） */
export function compileFunctionSource(source: string): Result<readonly ExprToken[]> {
  const normalized = source.replace(VARIABLE, (_m, prefix: string) => `${prefix}$${FUNCTION_VAR_ID}`);
  const ast = parse(normalized);
  if (!ast.ok) return ast;
  return compile(ast.value);
}

/**
 * 在横坐标 x 处求值。引用只允许是独立变量本身；带对象引用的表达式在这里是结构错误
 * （函数图像按定义只依赖 x，不依赖画布上别的对象）。
 */
export function evalFunctionAt(tokens: readonly ExprToken[], x: number): Result<number> {
  return evalRpn(tokens, 'rad', (id) =>
    id === FUNCTION_VAR_ID ? ok(x) : err('invalid_input', { why: 'function_external_ref', id })
  );
}
