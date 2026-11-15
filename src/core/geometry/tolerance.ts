/**
 * 相对容差（agents.md 3.4 / 第 12 章禁止绝对容差）。
 * 判定式一律写成 |a - b| <= REL_EPS * scale，其中 scale 为该判据的特征尺度。
 * 注意量纲：长度的判据用 scale，面积/叉积（长度²）的判据用 scale²。
 */

export const REL_EPS = 1e-10;

/** 角度判定的相对容差：弧度误差与几何误差同量级，稍放宽以吸收 atan2 误差 */
export const ANG_EPS = 1e-9;

export function eps(scale: number): number {
  return REL_EPS * Math.abs(scale);
}

/**
 * 相对容差比较。量纲为长度² 的判据（叉积、二次判别式）把 scale 传成特征长度的平方即可。
 */
export function near(a: number, b: number, scale: number): boolean {
  return Math.abs(a - b) <= REL_EPS * Math.abs(scale);
}

export function isZero(a: number, scale: number): boolean {
  return Math.abs(a) <= REL_EPS * Math.abs(scale);
}

/** 角度归一到 [0, 2π) */
export function normalizeAngle(a: number): number {
  const tau = Math.PI * 2;
  const r = a % tau;
  return r < 0 ? r + tau : r;
}

/** 从 a0 逆时针扫到 a1 的张角，结果落在 [0, 2π) */
export function sweepOf(a0: number, a1: number): number {
  return normalizeAngle(a1 - a0);
}
