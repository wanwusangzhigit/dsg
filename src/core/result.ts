/**
 * 几何求值的失败建模：内核永不抛异常（见 agents.md 第 12 章）。
 */

export type DegenerateReason =
  /** 方程无解，如两圆相离 */
  | 'no_intersection'
  /** 父对象几何重合，如两点重合定义直线、两圆同心等半径 */
  | 'coincident'
  /** 半径为 0 或负 */
  | 'zero_radius'
  /** 解存在但落在对象定义域外，如垂足落在线段延长线上 */
  | 'out_of_domain'
  /** 三点共线导致圆/弧/角无定义 */
  | 'collinear'
  /** 上游父对象处于 invalid/stale，本对象冻结 */
  | 'upstream_invalid'
  /** 引用到不存在的对象 */
  | 'missing_parent'
  /** 操作在结构上非法：引用不存在的对象、会造成依赖环、params 与类型不符 */
  | 'invalid_input'
  /** 表达式定义域/除零错误 */
  | 'undefined_expression'
  /** 迭代深度或展开量超限 */
  | 'limit_exceeded'
  /** 该类型组合内核尚未支持 */
  | 'unsupported'
  /** 求值出现 NaN/Inf 等数值崩坏 */
  | 'numeric';

export interface Degenerate {
  reason: DegenerateReason;
  /** 供属性面板展示的附加信息 */
  detail?: Record<string, unknown>;
}

export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Degenerate };

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function err<T>(reason: DegenerateReason, detail?: Record<string, unknown>): Result<T> {
  return { ok: false, error: detail === undefined ? { reason } : { reason, detail } };
}
