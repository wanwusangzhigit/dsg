import type { Vec2 } from './vec2';
import { lenSq, sub } from './vec2';

/**
 * 折线降采样（agents.md 7.3「轨迹曲线在采样点超过阈值时降采样（保留特征点）」）。
 *
 * Douglas–Peucker 而不是等间隔抽稀：抽稀会把尖角与自交处的细节抹平，
 * 而轨迹的形状特征（顶点、拐折）恰恰是判据「轨迹形状实时正确」要看的。
 *
 * 容差是**相对**的（第 12 章禁止绝对容差）：调用方按曲线尺度算好 epsilon 传进来。
 * 用显式栈而非递归——2048 个采样点的锯齿折线递归深度可达 2048，
 * 第 12 章要求求值路径不抛异常，不能把 RangeError 的风险留给 JS 引擎的栈深度。
 */
export function rdp(pts: readonly Vec2[], epsilon: number): Vec2[] {
  const n = pts.length;
  if (n <= 2) return pts.slice();

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const sq = epsilon * epsilon;
  const stack: [number, number][] = [[0, n - 1]];

  while (stack.length > 0) {
    const seg = stack.pop();
    if (seg === undefined) break;
    const [lo, hi] = seg;
    if (hi <= lo + 1) continue;
    const a = pts[lo]!;
    const b = pts[hi]!;
    const d = sub(b, a);
    const dd = lenSq(d);
    let worst = -1;
    let at = -1;
    for (let i = lo + 1; i < hi; i++) {
      const p = pts[i]!;
      // 投影参数按 (p−a)·d 算：漏掉 −a·d 会让「不落在原点附近的弦」量出错误的偏离距离，
      // 共线点合不掉、拐点又可能被吃掉
      const w = sub(p, a);
      // 退化弦（两端点重合）时全部按端点取，避免除零
      const f = dd === 0 ? 0 : Math.min(1, Math.max(0, (w.x * d.x + w.y * d.y) / dd));
      const px = a.x + d.x * f - p.x;
      const py = a.y + d.y * f - p.y;
      const distSq = px * px + py * py;
      if (distSq > worst) {
        worst = distSq;
        at = i;
      }
    }
    if (worst > sq && at >= 0) {
      keep[at] = 1;
      stack.push([lo, at], [at, hi]);
    }
  }

  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) if (keep[i] === 1) out.push(pts[i]!);
  return out;
}

/**
 * 把折线压到 `maxPoints` 点以内：从容差 `epsilon` 起逐级加倍重试。
 * 已经达标则原样返回（不产生新数组内容之外的形状变化）。
 *
 * `rounds` 限制放宽次数——超过它就退化成**等间隔抽稀**兜底：
 * 一条「几乎不动」的轨迹（采样点在 1e-13 尺度上抖动）extent 极小，
 * 相对容差跟着变小、RDP 永远合并不了任何点，此时宁可抽稀也不能把上限当成摆设。
 */
export function simplifyTo(
  pts: readonly Vec2[],
  epsilon: number,
  maxPoints: number,
  rounds: number
): Vec2[] {
  if (pts.length <= maxPoints) return pts.slice();
  let cur = pts.slice();
  let eps = epsilon;
  for (let i = 0; i < rounds && cur.length > maxPoints && eps > 0; i++) {
    cur = rdp(pts, eps);
    eps *= 2;
  }
  return cur.length <= maxPoints ? cur : thin(cur, maxPoints);
}

/** 等间隔抽稀（含首尾点），只在上限硬约束生效时使用 */
function thin(pts: readonly Vec2[], maxPoints: number): Vec2[] {
  if (maxPoints <= 2) return [pts[0]!, pts[pts.length - 1]!];
  const out: Vec2[] = [];
  const step = (pts.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) out.push(pts[Math.round(i * step)]!);
  return out;
}

/** 点集的特征尺度：到质心的最大距离，与包围盒对角线的较小者足以代表「这条曲线有多大」 */
export function cloudScale(pts: readonly Vec2[]): number {
  const n = pts.length;
  if (n === 0) return 0;
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= n;
  cy /= n;
  let m = 0;
  for (const p of pts) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const d = dx * dx + dy * dy;
    if (d > m) m = d;
  }
  return Math.sqrt(m);
}
