/**
 * 命中测试（内部规范 第 5 章）。
 *
 * **容差口径**：以屏幕像素计（`theme.HIT_TOL_PX`），随缩放用 `pxToWorld` 换成世界长度。
 * 这不是第 12 章禁止事项 2 说的「绝对容差」——那条禁的是拿固定小数判**几何关系**
 * （相切、共线、交点是否存在），因为那些关系换个数据尺度就会变质；这里判的是
 * 「鼠标离这条线近到足以点着」，属显示口径，完全不参与求值：把容差放宽到 100px
 * 也不会让一个圆多出第二个解。
 *
 * **距离在世界空间算、再 ×scale 换像素**：视口是等比缩放 + y 翻转，两种算法只差一个舍入方向，
 * 但在世界空间判角度（弧、扇形）不必处处记得翻转，正负号更容易核对。
 * 屏幕↔世界的换算只经由 `viewport.ts`，本文件不自己写 y 翻转。
 *
 * **参数 t 直接取内核的 `paramOf`**：命中给出的参数与 `Scene.slideOnPath` 共用一套定义域
 * （圆 0..1、多边形 0..边数、射线非负、直线无界）。格式层、内核、鼠标三处各算一遍同一个 t
 * 是第 9 节 #30 禁止的两个口径。
 *
 * **优先级**（第 5 章）：点 > 线/圆/弧 > 内部 > 文本/按钮 > 空白；同级内按 `z_order` 从顶到底，
 * 再按距离从近到远。于是文本压在点上时选中的是点，两条重叠线段之间选中的是图层在上那条。
 */

import type { Vec2 } from '../core/geometry/vec2';
import { dist, fromTo, lerp, len } from '../core/geometry/vec2';
import type { ArcGeom, Geometry, LineishGeom } from '../core/geometry/geometry';
import { isLineish } from '../core/geometry/geometry';
import { arcSweep, paramOf, pointAt } from '../core/geometry/path';
import { pxToWorld, screenToWorld, type Viewport } from './viewport';
import { HIT_TOL_PX, POINT_HIT_MIN_PX } from './theme';

export type HitPriority = 'point' | 'curve' | 'interior' | 'label';

/** 第 5 章的优先级顺序，数组下标即档位 */
export const HIT_PRIORITY_ORDER: readonly HitPriority[] = ['point', 'curve', 'interior', 'label'];

export interface ScreenRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface HitTarget {
  readonly id: number;
  /** 求值结果；`null`（无效且从未有效过）的对象由调用方滤掉——没有图形就没有可命中的东西 */
  readonly geometry: Geometry;
  readonly zOrder: number;
  /** POLYGON_INTERIOR / CIRCLE_INTERIOR / SECTOR_INTERIOR：判「落在里面」而不是「贴着边界」 */
  readonly filled: boolean;
  /** 文本 / 度量 / 按钮的屏幕包围盒（CSS 像素，排版层给出）。缺省则该目标不可命中 */
  readonly textRectPx?: ScreenRect;
  /**
   * 参数滑块轨道的屏幕矩形（2.5）。带它 = 这个目标可以「拖动改值」，`machine.ts` 因此不必
   * 自己再量一遍排版：量的那份归渲染层，指针换算读它给出的矩形（#30 的两个口径）。
   */
  readonly sliderPx?: ScreenRect;
  /** 点的显示半径（CSS 像素，由 STYLE.point_size 换算），保证缩到很小的点也点得着 */
  readonly pointRadiusPx?: number;
  /** 锁定对象不参与命中（OBJ_FLAG.locked，8.5） */
  readonly locked?: boolean;
}

export interface Hit {
  readonly id: number;
  readonly priority: HitPriority;
  /** 命中对象的图层值，比较同优先级内外的先后都用它 */
  readonly zOrder: number;
  /** 指针到目标最近处的屏幕距离；命中区域内部为 0 */
  readonly distancePx: number;
  /** 目标上离指针最近的世界点（吸附指示、「线的手柄」用它） */
  readonly nearestWorld: Vec2;
  /** 曲线目标上的参数 t；不能作为承载路径的目标为 null */
  readonly param: number | null;
}

/** 指针位置：屏幕像素（视口左上为原点）与世界坐标各带一份，免得每条分支自己换算 */
interface Pointer {
  readonly px: Vec2;
  readonly world: Vec2;
}

/** 单点命中：返回优先级最高那个，`null` 表示点在空白处 */
export function hitTest(vp: Viewport, targets: readonly HitTarget[], pointerPx: Vec2, tolPx = HIT_TOL_PX): Hit | null {
  const list = hitCandidates(vp, targets, pointerPx, tolPx);
  return list.length > 0 ? list[0]! : null;
}

/** 全部命中候选，按优先级 → z_order 降序 → 距离升序 → id 升序（Tab 循环选择与测试都走这条） */
export function hitCandidates(
  vp: Viewport,
  targets: readonly HitTarget[],
  pointerPx: Vec2,
  tolPx = HIT_TOL_PX
): Hit[] {
  if (targets.length === 0 || !(vp.scale > 0)) return [];
  const pointer: Pointer = { px: pointerPx, world: screenToWorld(vp, pointerPx) };
  const tolWorld = pxToWorld(vp, tolPx);
  const out: Hit[] = [];
  for (const t of targets) {
    if (t.locked === true) continue;
    const hit = hitOne(vp, t, pointer, tolWorld);
    if (hit !== null) out.push(hit);
  }
  out.sort(compareHits);
  return out;
}

function compareHits(a: Hit, b: Hit): number {
  const p = priorityRank(a) - priorityRank(b);
  if (p !== 0) return p;
  const z = b.zOrder - a.zOrder;
  if (z !== 0) return z;
  const d = a.distancePx - b.distancePx;
  if (d !== 0) return d;
  return a.id - b.id;
}

function priorityRank(h: Hit): number {
  return HIT_PRIORITY_ORDER.indexOf(h.priority);
}

function hitOne(vp: Viewport, t: HitTarget, p: Pointer, tolWorld: number): Hit | null {
  const g = t.geometry;
  const scale = vp.scale;

  switch (g.kind) {
    case 'point': {
      const dWorld = dist(p.world, g.p);
      const radiusWorld = (t.pointRadiusPx ?? POINT_HIT_MIN_PX) / scale;
      if (dWorld > Math.max(tolWorld, radiusWorld)) return null;
      return {
        id: t.id,
        priority: 'point',
        zOrder: t.zOrder,
        distancePx: Math.max(0, dWorld - radiusWorld) * scale,
        nearestWorld: g.p,
        param: null
      };
    }
    case 'segment':
    case 'ray':
    case 'line':
    case 'vector': {
      const near = nearestOnLineish(g, p.world);
      return curveHit(t, g, scale, tolWorld, near, dist(p.world, near));
    }
    case 'circle': {
      const dCenter = dist(p.world, g.center);
      if (t.filled) return dCenter <= g.r ? interiorHit(t, nearestOnCircle(g, p.world)) : null;
      return curveHit(t, g, scale, tolWorld, nearestOnCircle(g, p.world), Math.abs(dCenter - g.r));
    }
    case 'arc': {
      const dCenter = dist(p.world, g.center);
      // 扇形内部按角域命中；弓形内部的边界是弦，圆心那一侧不属于它（见 insideBow）
      const inside = g.bow === true ? insideBow(g, p.world) : inArcAngle(g, p.world);
      if (!inside) return null;
      if (t.filled) return dCenter <= g.r ? interiorHit(t, nearestOnCircle(g, p.world)) : null;
      return curveHit(t, g, scale, tolWorld, nearestOnCircle(g, p.world), Math.abs(dCenter - g.r));
    }
    case 'polygon': {
      if (t.filled) return insidePolygon(g.pts, p.world) ? interiorHit(t, p.world) : null;
      const near = nearestOnPolyline(g.pts, g.closed, p.world);
      return curveHit(t, g, scale, tolWorld, near.p, dist(p.world, near.p));
    }
    case 'locus': {
      let best: { p: Vec2; d: number } | null = null;
      for (const pts of g.curves) {
        const near = nearestOnPolyline(pts, isClosedPolyline(pts), p.world);
        const d = dist(p.world, near.p);
        if (best === null || d < best.d) best = { p: near.p, d };
      }
      return best === null ? null : curveHit(t, g, scale, tolWorld, best.p, best.d);
    }
    case 'coord': {
      // 坐标系的命中区域就是它画出来的两条轴：光轴上算「线」，网格不算命中目标
      if (!Number.isFinite(g.unit) || g.unit <= 0) return null;
      const cos = Math.cos(g.rotation);
      const sin = Math.sin(g.rotation);
      const at = (x: number, y: number): Vec2 => ({
        x: g.origin.x + g.unit * (x * cos - y * sin),
        y: g.origin.y + g.unit * (x * sin + y * cos)
      });
      const axes: LineishGeom[] = [];
      if (g.bounded) {
        if (g.yMin <= 0 && 0 <= g.yMax) axes.push({ kind: 'segment', a: at(g.xMin, 0), b: at(g.xMax, 0) });
        if (g.xMin <= 0 && 0 <= g.xMax) axes.push({ kind: 'segment', a: at(0, g.yMin), b: at(0, g.yMax) });
      } else {
        axes.push({ kind: 'line', a: at(0, 0), b: at(1, 0) });
        axes.push({ kind: 'line', a: at(0, 0), b: at(0, 1) });
      }
      let best: { p: Vec2; d: number } | null = null;
      for (const axis of axes) {
        const near = nearestOnLineish(axis, p.world);
        const d = dist(p.world, near);
        if (best === null || d < best.d) best = { p: near, d };
      }
      return best === null ? null : curveHit(t, g, scale, tolWorld, best.p, best.d);
    }
    case 'iteration': {
      /** 展开层级不是可选中的对象（第 9 节 #35），所以命中的 id 恒为迭代对象自己 */
      let best: Hit | null = null;
      let bestRank = Number.POSITIVE_INFINITY;
      for (const level of g.levels) {
        for (const subGeom of level) {
          const hit = hitOne(vp, { id: t.id, geometry: subGeom, zOrder: t.zOrder, filled: false }, p, tolWorld);
          if (hit === null) continue;
          const rank = priorityRank(hit);
          if (rank < bestRank) {
            bestRank = rank;
            best = hit;
          }
        }
      }
      return best;
    }
    case 'image': {
      if (t.filled) return insidePolygon(g.quad, p.world) ? interiorHit(t, p.world) : null;
      const near = nearestOnPolyline(g.quad, true, p.world);
      return curveHit(t, g, scale, tolWorld, near.p, dist(p.world, near.p));
    }
    case 'text':
    case 'measure':
    case 'button': {
      const rect = t.textRectPx;
      if (rect === undefined || !rectContains(rect, p.px)) return null;
      return { id: t.id, priority: 'label', zOrder: t.zOrder, distancePx: 0, nearestWorld: g.anchor, param: null };
    }
    default:
      return null;
  }
}

/** 曲线命中：超出容差即 null。`nearest` 必须是目标上的一点，`param` 由内核的投影口径给出 */
function curveHit(
  t: HitTarget,
  g: Geometry,
  scale: number,
  tolWorld: number,
  nearest: Vec2,
  dWorld: number
): Hit | null {
  if (dWorld > tolWorld) return null;
  return {
    id: t.id,
    priority: 'curve',
    zOrder: t.zOrder,
    distancePx: dWorld * scale,
    nearestWorld: nearest,
    param: paramFor(g, nearest)
  };
}

function interiorHit(t: HitTarget, nearest: Vec2): Hit {
  return { id: t.id, priority: 'interior', zOrder: t.zOrder, distancePx: 0, nearestWorld: nearest, param: null };
}

function rectContains(rect: ScreenRect, px: Vec2): boolean {
  const pad = 2;
  return (
    px.x >= rect.x - pad &&
    px.x <= rect.x + rect.width + pad &&
    px.y >= rect.y - pad &&
    px.y <= rect.y + rect.height + pad
  );
}

function paramFor(g: Geometry, nearest: Vec2): number | null {
  const t = paramOf(g, nearest);
  return t.ok ? t.value : null;
}

// —— 各类几何的最近点 ——

/** 线段/射线/直线的最近点：参数分别夹到 [0,1] / [0,∞) / 无界，与 `domainOf` 同一口径 */
function nearestOnLineish(g: LineishGeom, p: Vec2): Vec2 {
  const f = fractionOn(g.a, g.b, p, g.kind);
  return lerp(g.a, g.b, f);
}

function fractionOn(a: Vec2, b: Vec2, p: Vec2, kind: string): number {
  const ab = fromTo(a, b);
  const dd = ab.x * ab.x + ab.y * ab.y;
  if (dd === 0) return 0;
  const t = ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / dd;
  if (kind === 'line') return t;
  if (kind === 'ray') return Math.max(0, t);
  return Math.min(1, Math.max(0, t));
}

/** 圆周上离 p 最近的点；p 恰为圆心时取 (center+r, 0)，保证返回值有限 */
function nearestOnCircle(g: { center: Vec2; r: number }, p: Vec2): Vec2 {
  const d = fromTo(g.center, p);
  const l = len(d);
  if (l === 0) return { x: g.center.x + g.r, y: g.center.y };
  return { x: g.center.x + (d.x / l) * g.r, y: g.center.y + (d.y / l) * g.r };
}

/**
 * 指针的角度是否落在弧的扫角内。`arcSweep` 对整圆弧返回**恰好** 2π（内核口径见 path.ts），
 * 所以这里判等而不是比大小：写 `>= 2π - 1e-12` 就是往显示层塞一个绝对容差。
 */
function inArcAngle(g: ArcGeom, p: Vec2): boolean {
  const sweep = arcSweep(g);
  if (sweep === Math.PI * 2) return true;
  return normalizeTurn(Math.atan2(p.y - g.center.y, p.x - g.center.x) - g.a0) <= sweep;
}

/**
 * 弓形（弧 + 弦）内部：点在圆内、落在弧的角域内，并且在**弦的弧侧**而不是圆心侧。
 *
 * 弦是直线 `{ (q−c)·u = r·cos(θ/2) }`，u 指向角平分线 a0+θ/2。扇形是圆心与弦之间那一块，
 * 弓形是弦与弧之间那一块，所以用 `>=` 取弦的另一侧。θ > π 时 cos(θ/2) < 0，圆心本身
 * 也满足判据（优弓形包含圆心），这一条自动成立；θ = 2π 时弦退化为一点，整圆都是弓形。
 */
function insideBow(g: ArcGeom, p: Vec2): boolean {
  const d = fromTo(g.center, p);
  if (len(d) > g.r) return false;
  if (!inArcAngle(g, p)) return false;
  const sweep = arcSweep(g);
  if (sweep === Math.PI * 2) return true;
  const mid = g.a0 + sweep / 2;
  return d.x * Math.cos(mid) + d.y * Math.sin(mid) >= g.r * Math.cos(sweep / 2);
}

function normalizeTurn(a: number): number {
  const tau = Math.PI * 2;
  const r = a % tau;
  return r < 0 ? r + tau : r;
}

/** 折线最近点；`closed` 时补上末点→首点那条边。`param` = 第几条边 + 边内比例，与 `pointAt` 的多边形参数化一致 */
function nearestOnPolyline(pts: readonly Vec2[], closed: boolean, p: Vec2): { p: Vec2; param: number } {
  const n = pts.length;
  if (n === 0) return { p, param: 0 };
  if (n === 1) return { p: pts[0]!, param: 0 };
  const edges = closed ? n : n - 1;
  let bestD = Number.POSITIVE_INFINITY;
  let bestP = pts[0]!;
  let bestParam = 0;
  for (let i = 0; i < edges; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    const f = fractionOn(a, b, p, 'segment');
    const q = lerp(a, b, f);
    const d = len(fromTo(p, q));
    if (d < bestD) {
      bestD = d;
      bestP = q;
      bestParam = i + f;
    }
  }
  return { p: bestP, param: bestParam };
}

/** 首尾同点即视为闭合（内核的闭合曲线就这么表达，见 `LocusGeom` 的注释） */
function isClosedPolyline(pts: readonly Vec2[]): boolean {
  if (pts.length < 3) return false;
  const a = pts[0]!;
  const b = pts[pts.length - 1]!;
  return a.x === b.x && a.y === b.y;
}

/** 奇偶法。纯显示判定，因此不引用内核的相对容差：射线穿过顶点时按「严格大于」的一侧计数，天然不重复计数 */
function insidePolygon(pts: readonly Vec2[], p: Vec2): boolean {
  const n = pts.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = pts[i]!;
    const b = pts[j]!;
    if (a.y > p.y !== b.y > p.y) {
      const xAt = ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
      if (p.x < xAt) inside = !inside;
    }
  }
  return inside;
}

/**
 * 把世界点投影到某个几何上（吸附到对象、「在线上作点」的落点）。
 * 与命中测试共用同一批最近点函数，于是「鼠标点到的位置」与「吸附后的位置」不会分叉。
 * 弧的角度落在扫角外时给**较近的端点**，与 `paramOf` 的夹取行为一致。
 */
export function projectOnGeometry(g: Geometry, p: Vec2): Vec2 | null {
  if (isLineish(g)) return nearestOnLineish(g, p);
  if (g.kind === 'circle') return nearestOnCircle(g, p);
  if (g.kind === 'arc') {
    if (inArcAngle(g, p)) return nearestOnCircle(g, p);
    const d0 = dist(p, pointAt(g, 0));
    const d1 = dist(p, pointAt(g, 1));
    return pointAt(g, d0 <= d1 ? 0 : 1);
  }
  if (g.kind === 'polygon') return nearestOnPolyline(g.pts, g.closed, p).p;
  if (g.kind === 'image') return nearestOnPolyline(g.quad, true, p).p;
  if (g.kind === 'locus') {
    let best: Vec2 | null = null;
    let bd = Number.POSITIVE_INFINITY;
    for (const pts of g.curves) {
      const q = nearestOnPolyline(pts, isClosedPolyline(pts), p).p;
      const d = dist(p, q);
      if (d < bd) {
        bd = d;
        best = q;
      }
    }
    return best;
  }
  if (g.kind === 'point') return g.p;
  return null;
}
