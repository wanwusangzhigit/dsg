import type { Vec2 } from './vec2';
import { isZero } from './tolerance';
import { err, ok, type Result } from '../result';

/**
 * 2×3 仿射矩阵（agents.md 3.4「向量/矩阵」、8.4 TRANSFORM_IMAGE 的 `matrix f64[6]`）。
 * 行主序：`e = [a, b, c, d, e, f]` 对应
 *   ┌ a b c ┐   x' = a·x + b·y + c
 *   └ d e f ┘   y' = d·x + e·y + f
 * 平移分量在索引 2 与 5，因此 8.4 的 6 个 f64 可以按本数组原样落盘与读回。
 *
 * 本模块只处理**相似变换**（平移/旋转/缩放/反射及其组合）：
 * 弧的角度像只需一个旋转角与一个朝向符号就能表达，一般仿射（剪切）不行（见 ARCHITECTURE.md 第 7.5 节）。
 * 所有构造式都保证线性部分是 `s·R(θ)` 或 `s·R(φ)·F`（F = diag(1,−1)），故不做「是否相似」的兜底校验。
 */
export type Mat2x3 = readonly [number, number, number, number, number, number];

export const IDENTITY: Mat2x3 = [1, 0, 0, 0, 1, 0];

export function translation(t: Vec2): Mat2x3 {
  return [1, 0, t.x, 0, 1, t.y];
}

/** 绕原点的旋转（弧度，逆时针为正） */
export function rotation(rad: number): Mat2x3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, -s, 0, s, c, 0];
}

/** 以原点为不动点的缩放；k 允许为负（等价于 |k| 缩放 + 半圈旋转，几何画板的「比值」可为负） */
export function scaling(k: number): Mat2x3 {
  return [k, 0, 0, 0, k, 0];
}

/** 关于过原点、方向角为 axis 的直线的反射 */
export function reflectionAbout(axis: number): Mat2x3 {
  const c = Math.cos(2 * axis);
  const s = Math.sin(2 * axis);
  return [c, s, 0, s, -c, 0];
}

/**
 * 先做 inner，再做 outer。
 * 复合顺序与 `apply(outer ∘ inner, p) === apply(outer, apply(inner, p))` 一致，
 * 「绕点 c 的旋转」= T(c) ∘ R(θ) ∘ T(−c) 就是这样拼出来的。
 */
export function compose(outer: Mat2x3, inner: Mat2x3): Mat2x3 {
  const [a1, b1, c1, d1, e1, f1] = outer;
  const [a2, b2, c2, d2, e2, f2] = inner;
  return [
    a1 * a2 + b1 * d2,
    a1 * b2 + b1 * e2,
    a1 * c2 + b1 * f2 + c1,
    d1 * a2 + e1 * d2,
    d1 * b2 + e1 * e2,
    d1 * c2 + e1 * f2 + f1
  ];
}

export function around(center: Vec2, linear: Mat2x3): Mat2x3 {
  return compose(
    compose(translation(center), linear),
    translation({ x: -center.x, y: -center.y })
  );
}

export function rotateAbout(center: Vec2, rad: number): Mat2x3 {
  return around(center, rotation(rad));
}

export function dilateAbout(center: Vec2, k: number): Mat2x3 {
  return around(center, scaling(k));
}

export function reflectAboutPoint(p: Vec2): Mat2x3 {
  return around(p, scaling(-1));
}

export function apply(m: Mat2x3, p: Vec2): Vec2 {
  return { x: m[0] * p.x + m[1] * p.y + m[2], y: m[3] * p.x + m[4] * p.y + m[5] };
}

/**
 * 相似因子 s：线性部分把任意向量长度乘 s。
 * 取第一列的模长（= |M·eₓ|），对旋转与反射都成立；反射的第二列取不到 s，但 s = |−e|。
 */
export function similarityScale(m: Mat2x3): number {
  return Math.hypot(m[0], m[3]);
}

/** det(线性部分)：相似变换下为 ±s²，符号即朝向 */
export function linearDet(m: Mat2x3): number {
  return m[0] * m[4] - m[1] * m[3];
}

/** +1 = 保向（平移/旋转/缩放），−1 = 反向（含奇数次反射） */
export function orientation(m: Mat2x3): 1 | -1 {
  return linearDet(m) < 0 ? -1 : 1;
}

/**
 * 弧的「角度像」：圆心角的变换只用旋转角 φ 与朝向符号 σ，
 *   保向：a0 → φ + σ·a0 = φ + a0
 *   反向：a0 → φ + σ·a0 = φ − a0（此时 a0/a1 需交换才能维持「逆时针从 a0 扫到 a1」的约定）
 * 因此这里返回 σ 与 φ，由调用方决定端点顺序（见 transform.ts）。
 */
export function angleMap(m: Mat2x3): { sigma: 1 | -1; phi: number } {
  const sigma = orientation(m);
  // 保向：线性部分 = s·R(θ)，θ = atan2(m[3], m[0])
  // 反向：线性部分 = s·R(φ)·F，F = diag(1,−1)，故 φ = atan2(m[1], m[0])
  const phi = sigma > 0 ? Math.atan2(m[3], m[0]) : Math.atan2(m[1], m[0]);
  return { sigma, phi };
}

/** 仿射矩阵判等（逐位，供测试与「变换是否改变」的比较） */
export function matEquals(x: Mat2x3, y: Mat2x3): boolean {
  return x.every((v, i) => v === y[i]);
}

/**
 * 有限性检查：矩阵来自父对象几何或 params 数值，父对象可能带 Inf（例如上游把点拖到 1e308）。
 * 拦截后由求值器给出 numeric，绝不让 NaN 流入 Geometry（3.3）。
 */
export function isFiniteMat(m: Mat2x3): boolean {
  return m.every((v) => Number.isFinite(v));
}

/**
 * 校验缩放比值：k 是无量纲量，因此「为 0」的相对基准取自然单位 1（第 12 章禁止的是对**有量纲**
 * 判定用绝对容差）。k = 0 把整个平面压成一个点，圆退化为零半径，属规范外的构造。
 */
export function checkRatio(k: number): Result<number> {
  if (!Number.isFinite(k)) return err('numeric', { why: 'ratio_not_finite', k });
  if (isZero(k, 1)) return err('invalid_input', { why: 'ratio_is_zero', k });
  return ok(k);
}
