import type { Vec2 } from './vec2';
import { fromAngle, len, sub, unit } from './vec2';
import { isZero } from './tolerance';

/**
 * 轨迹曲线生成（agents.md 2.7 / 7.3）。
 *
 * 被追踪对象是**点**时，轨迹就是它被驱动参数扫出来的位置序列。
 * 是**圆**时，「圆的轨迹」在几何上是这一族圆的**并集边界**：
 * 单参数圆族 F_t: |x−c(t)|² = r(t)² 的包络由 φ=0 且 ∂φ/∂t=0 给出，
 * 令 x = c + r·n（|n|=1）代入第二个条件得 **n·c′ = −r′**，
 * 于是以 â = c′/|c′|、b̂ = perp(â)：
 *   k = −r′/|c′|，s = √(1−k²)，n± = k·â ± s·b̂，p± = c + r·n±
 * 两支包络在 |r′| > |c′| 处不存在（半径跑得比圆心快，该处的圆整个被邻居吞掉），
 * 此时并集边界改由**族里的端点成员**承担——这正是「圆心沿 AB 匀速外移、半径同步增长」
 * 这类轨迹退化成一个大圆的原因。
 *
 * 采样序列等距，而 k 是 r′/|c′| 的**比值**，步长在分子分母同现、可约掉，
 * 因此这里不需要知道参数步长，只用差分。
 */

export interface CircleSample {
  readonly center: Vec2;
  readonly r: number;
}

function usable(s: CircleSample): boolean {
  return Number.isFinite(s.center.x) && Number.isFinite(s.center.y) && Number.isFinite(s.r) && s.r > 0;
}

/** 端点成员圆的近似折线；首尾重合，渲染层据此判定闭合 */
export function circlePolyline(center: Vec2, r: number, segments: number): Vec2[] {
  const n = Math.max(3, Math.floor(segments));
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const d = fromAngle((i / n) * Math.PI * 2);
    out.push({ x: center.x + d.x * r, y: center.y + d.y * r });
  }
  return out;
}

/** 第 i 个采样处的圆心差分与半径差分：内部用中心差分，两端用单侧差分 */
function derivativeAt(samples: readonly CircleSample[], i: number): { dc: Vec2; dr: number } {
  const n = samples.length;
  if (i === 0) {
    return { dc: sub(samples[1]!.center, samples[0]!.center), dr: samples[1]!.r - samples[0]!.r };
  }
  if (i === n - 1) {
    return { dc: sub(samples[n - 1]!.center, samples[n - 2]!.center), dr: samples[n - 1]!.r - samples[n - 2]!.r };
  }
  const prev = samples[i - 1]!.center;
  const next = samples[i + 1]!.center;
  return {
    dc: { x: (next.x - prev.x) / 2, y: (next.y - prev.y) / 2 },
    dr: (samples[i + 1]!.r - samples[i - 1]!.r) / 2
  };
}

/**
 * 圆族并集的边界曲线（可能多条）：
 * 包络存在处走包络；包络不存在的连续区段里，贴着采样首/尾的用那一端的成员圆，
 * 悬在中间的用该段半径最大的成员圆（同心膨胀族就是这一类）。
 * 半径为 0 的采样（退化的点圆）直接剔除，不参与差分。
 */
export function circleFamilyCurves(samples: readonly CircleSample[], circlePoints: number): Vec2[][] {
  const kept = samples.filter(usable);
  const n = kept.length;
  if (n === 0) return [];
  if (n === 1) {
    const only = kept[0]!;
    return [circlePolyline(only.center, only.r, circlePoints)];
  }

  let scale = 0;
  for (const s of kept) scale = Math.max(scale, len(s.center), s.r);

  const up: (Vec2 | null)[] = [];
  const low: (Vec2 | null)[] = [];
  for (let i = 0; i < n; i++) {
    const s = kept[i]!;
    const { dc, dr } = derivativeAt(kept, i);
    const speed = len(dc);
    // 圆心几乎不动（方向无定义）或半径增长快过圆心（|k|>1）：此处没有包络接触点
    if (isZero(speed, scale) || Math.abs(dr) >= speed) {
      up.push(null);
      low.push(null);
      continue;
    }
    const k = -dr / speed;
    const sgn = Math.sqrt(Math.max(0, 1 - k * k));
    const a = unit(dc);
    // n± = k·â ± s·b̂，b̂ = perp(â) = (−â.y, â.x)
    up.push({ x: s.center.x + s.r * (k * a.x - sgn * a.y), y: s.center.y + s.r * (k * a.y + sgn * a.x) });
    low.push({ x: s.center.x + s.r * (k * a.x + sgn * a.y), y: s.center.y + s.r * (k * a.y - sgn * a.x) });
  }

  const curves: Vec2[][] = [];
  for (const branch of [up, low]) {
    let run: Vec2[] = [];
    for (let i = 0; i < n; i++) {
      const p = branch[i];
      if (p === null || p === undefined) {
        if (run.length >= 2) curves.push(run);
        run = [];
      } else {
        run.push(p);
      }
    }
    if (run.length >= 2) curves.push(run);
  }

  const maxR = (from: number, to: number): CircleSample => {
    let best = kept[from]!;
    for (let m = from; m <= to; m++) if (kept[m]!.r > best.r) best = kept[m]!;
    return best;
  };
  const envelopeAnywhere = up.some((p) => p !== null);
  if (!envelopeAnywhere) {
    // 整族都没有包络（同心膨胀、圆心与半径同速那一类）：并集边界就是最大的那个成员
    const biggest = maxR(0, n - 1);
    curves.push(circlePolyline(biggest.center, biggest.r, circlePoints));
    return curves;
  }
  // 有包络时，族的两端成员是边界的两顶「帽子」（等半径平移的圆族就靠它们封端）
  curves.push(circlePolyline(kept[0]!.center, kept[0]!.r, circlePoints));
  curves.push(circlePolyline(kept[n - 1]!.center, kept[n - 1]!.r, circlePoints));
  // 中部无包络的连续区段：那里的边界由该段最大的成员圆承担
  let i = 1;
  while (i < n - 1) {
    if (up[i] !== null) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < n - 1 && up[j + 1] === null) j++;
    const member = maxR(i, j);
    curves.push(circlePolyline(member.center, member.r, circlePoints));
    i = j + 1;
  }
  return curves;
}
