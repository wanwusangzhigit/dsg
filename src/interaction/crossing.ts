/**
 * 「点在交叉处」的识别：一次点击同时压中两条曲线，且两条曲线真的在附近相交。
 *
 * 为什么需要它：几何画板的两种自然动作在这里撞车——
 * - 用「点」工具点在线段上，得到的是**线上一点**（2.1 的 `POINT_ON_PATH`）；
 *   用户明明点的是两条线的交叉处，却只拿到其中一条线上的点，之后拖动另一条线它也不跟着走。
 * - 用「交点」工具按签名依次点两条曲线时，交叉处两次点击命中的是同一条（图层在上那条），
 *   第二个槽永远装不上，用户会觉得「这个工具点不出交点」。
 *
 * 于是把「交叉处」升级成一等公民：`hitCandidates` 本来就会给出指针下的**全部**候选
 * （第 5 章：优先级 → z_layer → 距离），这里取其中两条曲线，按内核的 `intersect` 真算一次；
 * 只有当交点离指针足够近（`CROSS_TOL_PX`，屏幕像素口径）时才算「点在交叉处」。
 * 这样就不会把「从交叉点旁边路过」误判成交点。
 *
 * 判据只在这一个文件里：点工具、交点工具、悬停预览与状态栏都读它的结果，
 * 不存在「预览画的是交点、点下去给的是线上点」的第二套规则。
 */

import { intersect } from '../core/geometry/intersect';
import type { Geometry } from '../core/geometry/geometry';
import type { Vec2 } from '../core/geometry/vec2';
import { dist } from '../core/geometry/vec2';
import type { Scene } from '../core/objects/scene';
import { hitCandidates, type HitTarget } from '../render/hit';
import type { Viewport } from '../render/viewport';
import { screenToWorld } from '../render/viewport';
import { slotRejectReason, type Slot } from './slots';

/** 指针离交点多少像素以内算「点在交叉处」。比命中容差宽一点，照顾手抖与低分屏 */
export const CROSS_TOL_PX = 10;
/** 交点处若已有别的点对象，就不再造一个重复的点（6px 内视为同一个位置） */
const DUPLICATE_TOL_PX = 6;
/** 一次点击最多考察几条曲线：交叉处附近的曲线通常只有两三条，封顶防止极端重叠图形上求交爆炸 */
const MAX_CANDIDATES = 6;

/** 参与交叉的一条曲线（几何取自场景当前求值结果） */
export interface CrossingEnd {
  readonly id: number;
  readonly geometry: Geometry;
}

/** 「这一击点在两条曲线的交叉处」：两条曲线的 id/几何 + 交点的分支与坐标 */
export interface Crossing {
  readonly a: CrossingEnd;
  readonly b: CrossingEnd;
  readonly point: Vec2;
  /** 交点在 `intersect(a, b)` 规范化解列表里的下标，与 `INTERSECTION` 的 branch 同一口径 */
  readonly branch: number;
}

/**
 * 找指针下的交叉点。`nextSlot` 是被填的那个槽：两条曲线都必须能装进去
 * （点工具是 `path`、交点工具是 `curve`），否则「识别出交叉」与「点击后能构造」就是两套判据。
 *
 * 返回 null 的四种情形：命中表最高优先级是**点**（用户点的是已有对象，不是交叉）、
 * 可用曲线不足两条、两条曲线不相交、交点离指针太远。
 * 「交点上已有别的点」也返回 null：那里已经是一个点了，再叠一个只会得到两个重合的点。
 */
export function findCrossing(
  vp: Viewport,
  targets: readonly HitTarget[],
  scene: Scene,
  nextSlot: Slot,
  pointerPx: Vec2
): Crossing | null {
  const candidates = hitCandidates(vp, targets, pointerPx);
  // 点 > 线/圆/弧：点在已有对象上时，用户的意图是那个对象，不是它旁边的交叉
  if (candidates.length === 0 || candidates[0]!.priority === 'point') return null;

  const curves: CrossingEnd[] = [];
  const seen = new Set<number>();
  for (const hit of candidates) {
    if (hit.priority !== 'curve' || seen.has(hit.id)) continue;
    seen.add(hit.id);
    const node = scene.node(hit.id);
    if (node === undefined || node.geometry === null || !scene.isUsableInput(hit.id)) continue;
    const geometry = node.geometry;
    if (slotRejectReason(nextSlot, geometry, node.params.type) !== null) continue;
    curves.push({ id: hit.id, geometry });
    if (curves.length >= MAX_CANDIDATES) break;
  }
  if (curves.length < 2) return null;

  const pointer = screenToWorld(vp, pointerPx);
  const tol = CROSS_TOL_PX / vp.scale;
  let best: Crossing | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < curves.length; i++) {
    for (let j = i + 1; j < curves.length; j++) {
      const hits = intersect(curves[i]!.geometry, curves[j]!.geometry);
      if (!hits.ok) continue;
      for (let branch = 0; branch < hits.value.length; branch++) {
        const p = hits.value[branch]!.p;
        const d = dist(pointer, p);
        if (d > tol || d >= bestDistance) continue;
        bestDistance = d;
        best = { a: curves[i]!, b: curves[j]!, point: p, branch };
      }
    }
  }
  if (best === null) return null;
  if (hasPointAt(targets, best.point, DUPLICATE_TOL_PX / vp.scale)) return null;
  return best;
}

/** 交叉点位置上是否已经有一个点对象（只看几何，不看类型：自由点/中点/旧交点都算） */
function hasPointAt(targets: readonly HitTarget[], p: Vec2, tolWorld: number): boolean {
  for (const t of targets) {
    if (t.geometry.kind === 'point' && dist(t.geometry.p, p) <= tolWorld) return true;
  }
  return false;
}
