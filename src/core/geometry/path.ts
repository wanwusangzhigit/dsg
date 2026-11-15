import type { Geometry, LineishGeom, ArcGeom, CircleGeom } from './geometry';
import { isLineish } from './geometry';
import type { Vec2 } from './vec2';
import { add, angleOf, dot, fromAngle, fromTo, len, lenSq, lerp, mul, sub } from './vec2';
import { ANG_EPS, normalizeAngle, sweepOf } from './tolerance';
import { err, ok, type Result } from '../result';

/**
 * ArcGeom 约定「首尾同角 = 整圆」（见 geometry.ts 的注释与 intersect 的角度域判定）。
 * 路径参数化必须同一口径，否则整圆弧上的路径点会卡在起点不动。
 */
function isFullCircleArc(g: ArcGeom): boolean {
  const s = sweepOf(g.a0, g.a1);
  return s <= ANG_EPS || s >= Math.PI * 2 - ANG_EPS;
}

/**
 * 参数化与度量共用的有效扫角：整圆弧按 2π 计（与 isFullCircleArc 一致）。
 * 导出它是为了让 `measure.ts` 的弧长/扇形面积走同一口径。
 */
export function arcSweep(g: ArcGeom): number {
  return isFullCircleArc(g) ? Math.PI * 2 : sweepOf(g.a0, g.a1);
}

/**
 * 路径参数化：agents.md 2.1「对象上的点」以 t ∈ [0,1]（圆/弧为 t 映射到 0..2π）存储。
 * 对射线与无限直线，t ∈ [0,1] 不足以表达「跑出两端」的位置，内核放宽为无界参数：
 *   segment / vector: t ∈ [0,1]     ray: t ∈ [0, +∞)     line: t ∈ (-∞, +∞)
 *   circle: t ∈ [0,1) ↔ 角度 t·2π   arc: t ∈ [0,1] ↔ a0..a1 的逆时针扫角（整圆弧按 2π 环绕）
 *   polygon: t ∈ [0,n] ↔ 第 floor(t) 条边（末边回到首顶点），闭合环绕
 * 该放宽记录在 ARCHITECTURE.md 第 6 节。
 */
export function pointAt(g: Geometry, t: number): Vec2 {
  if (isLineish(g)) {
    const l = g as LineishGeom;
    return lerp(l.a, l.b, t);
  }
  if (g.kind === 'circle') {
    const c = g as CircleGeom;
    return add(c.center, mul(fromAngle(t * Math.PI * 2), c.r));
  }
  if (g.kind === 'arc') {
    const ar = g as ArcGeom;
    return add(ar.center, mul(fromAngle(ar.a0 + t * arcSweep(ar)), ar.r));
  }
  if (g.kind === 'polygon') return polygonPointAt(g.pts, t);
  if (g.kind === 'point') return g.p;
  return { x: Number.NaN, y: Number.NaN };
}

/** 多边形边界：t ∈ [0, n]，第 floor(t) 条边（末边的终点是首顶点，故闭合处连续） */
function polygonPointAt(pts: readonly Vec2[], t: number): Vec2 {
  const n = pts.length;
  if (n === 0) return { x: Number.NaN, y: Number.NaN };
  const u = Math.min(n, Math.max(0, t));
  const i = Math.min(n - 1, Math.floor(u));
  return lerp(pts[i]!, pts[(i + 1) % n]!, u - i);
}

/** 参数 t 的定义域；null 表示该几何不能作为承载路径 */
export function domainOf(g: Geometry): { min: number; max: number; wrap: boolean } | null {
  switch (g.kind) {
    case 'segment':
    case 'vector':
      return { min: 0, max: 1, wrap: false };
    case 'ray':
      return { min: 0, max: Number.POSITIVE_INFINITY, wrap: false };
    case 'line':
      return { min: Number.NEGATIVE_INFINITY, max: Number.POSITIVE_INFINITY, wrap: false };
    case 'circle':
      return { min: 0, max: 1, wrap: true };
    case 'arc':
      return isFullCircleArc(g) ? { min: 0, max: 1, wrap: true } : { min: 0, max: 1, wrap: false };
    case 'polygon':
      // 闭合边界按环绕处理：t = 0 与 t = n 是同一个点，拖过首顶点不会卡住
      return g.pts.length >= 2 ? { min: 0, max: g.pts.length, wrap: true } : null;
    default:
      return null;
  }
}

export function inDomain(g: Geometry, t: number, tol: number): boolean {
  const d = domainOf(g);
  if (d === null) return false;
  if (d.wrap) return true;
  return t >= d.min - tol && t <= d.max + tol;
}

/** 把参数约束回定义域（拖动路径上的点时使用）；闭合曲线按周期环绕 */
export function clampParam(g: Geometry, t: number): number {
  const d = domainOf(g);
  if (d === null) return t;
  if (d.wrap) {
    // 环绕的周期是 max−min（圆/弧为 1，多边形边界为边数 n），不能硬编码 1
    const span = d.max - d.min;
    const one = (t - d.min) % span;
    return d.min + (one < 0 ? one + span : one);
  }
  return Math.min(d.max, Math.max(d.min, t));
}

/**
 * 世界坐标投影到路径上得到参数 t，用于鼠标拖动路径上的点。
 * 圆/弧用角度投影；直线类用最小二乘投影；多边形边界逐边投影取最近点。
 */
export function paramOf(g: Geometry, p: Vec2): Result<number> {
  switch (g.kind) {
    case 'segment':
    case 'ray':
    case 'line':
    case 'vector': {
      const d = fromTo(g.a, g.b);
      const dd = lenSq(d);
      if (dd === 0) return err('coincident', { type: g.kind });
      const t = dot(sub(p, g.a), d) / dd;
      return ok(g.kind === 'segment' || g.kind === 'vector' ? clampParam(g, t) : g.kind === 'ray' ? Math.max(0, t) : t);
    }
    case 'circle': {
      const theta = angleOf(sub(p, g.center));
      return ok(clampParam(g, normalizeAngle(theta) / (Math.PI * 2)));
    }
    case 'polygon': {
      const n = g.pts.length;
      // 逐边夹到 [0,1] 后取距离最小者：闭合边界上「最近的边」决定了点落在哪一段。
      // 零长度边（相邻顶点重合）投影到其起点，不会造成除零。
      let bestD = Number.POSITIVE_INFINITY;
      let bestT = 0;
      for (let i = 0; i < n; i++) {
        const a = g.pts[i]!;
        const b = g.pts[(i + 1) % n]!;
        const d = fromTo(a, b);
        const dd = lenSq(d);
        const f = dd === 0 ? 0 : Math.min(1, Math.max(0, dot(sub(p, a), d) / dd));
        const q = lerp(a, b, f);
        const distSq = lenSq(sub(q, p));
        if (distSq < bestD) {
          bestD = distSq;
          bestT = i + f;
        }
      }
      return ok(clampParam(g, bestT));
    }
    case 'arc': {
      const theta = angleOf(sub(p, g.center));
      if (isFullCircleArc(g)) return ok(clampParam(g, normalizeAngle(theta - g.a0) / (Math.PI * 2)));
      const span = sweepOf(g.a0, g.a1);
      const rel = normalizeAngle(theta - g.a0);
      if (rel <= span) return ok(rel / span);
      // 落在弧的补角区：夹到较近的端点（拖动弧上的点时它停在端点而非跳过）
      const toEnd = rel - span;
      const toStart = 2 * Math.PI - rel;
      return ok(toEnd <= toStart ? 1 : 0);
    }
    default:
      return err('unsupported', { type: g.kind });
  }
}

/** 路径的特征尺度，用于命中/容差换算 */
export function pathScale(g: Geometry): number {
  switch (g.kind) {
    case 'segment':
    case 'ray':
    case 'line':
    case 'vector':
      return Math.max(len(g.a), len(g.b), len(fromTo(g.a, g.b)));
    case 'circle':
    case 'arc':
      return Math.max(len(g.center), Math.abs(g.r));
    case 'point':
      return len(g.p);
    case 'polygon': {
      let m = 0;
      for (const p of g.pts) m = Math.max(m, len(p));
      return m;
    }
    default:
      return 1;
  }
}
