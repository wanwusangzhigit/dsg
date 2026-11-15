import type { ArcGeom, CircleGeom, Geometry, LineishGeom } from './geometry';
import { isLineish } from './geometry';
import type { Vec2 } from './vec2';
import { angleOf, cross, dist, dot, fromTo, len, lenSq, sub } from './vec2';
import { ANG_EPS, REL_EPS, isZero, near, normalizeAngle, sweepOf } from './tolerance';
import { err, ok, type Result } from '../result';

/**
 * 求交（agents.md 2.1「交点」/ 3.4 数值稳定性要求）。
 *
 * 约定：
 * - 直线类用参数式求解（等价于齐次坐标叉积），不出现斜率，因此竖直直线无奇点。
 * - 圆-圆用 (r1-a)(r1+a) 形式算 h²，避免大坐标下 r1²-a² 的相减抵消。
 * - 结果按 (x, y) 规范化排序，使 branch 索引在连续拖动中稳定：两个解只有在彼此
 *   重合（相切）的那一刻才可能交换次序，而那一刻本身就是退化点。
 * - 相切（重根）是合法交点，标记 tangent=true；重合/共线重叠才有无穷多解，判退化。
 */

/** 参数域容差：t 是无量纲归一化参数，其容差不引入世界坐标的绝对量纲 */
const PARAM_TOL = 1e-9;

export interface Hit {
  readonly p: Vec2;
  /** 该解是相切重根 */
  readonly tangent: boolean;
}

function compareHits(x: Hit, y: Hit): number {
  return x.p.x - y.p.x || x.p.y - y.p.y;
}

function resultOf(hits: Hit[]): Result<Hit[]> {
  if (hits.length === 0) return err('no_intersection');
  const sorted = [...hits].sort(compareHits);
  return ok(sorted);
}

/** 特征尺度：参与判定的所有坐标与长度的最大量级 */
function scale4(a: Vec2, b: Vec2, c: Vec2, d: Vec2): number {
  return Math.max(len(a), len(b), len(c), len(d), dist(a, b), dist(c, d), dist(a, c), dist(b, d));
}

function acceptsParam(kind: Geometry['kind'], t: number): boolean {
  switch (kind) {
    case 'segment':
    case 'vector':
      return t >= -PARAM_TOL && t <= 1 + PARAM_TOL;
    case 'ray':
      return t >= -PARAM_TOL;
    case 'line':
      return true;
    default:
      return false;
  }
}

type LineLine = { t: number; u: number } | 'parallel' | 'coincident';

/** 无限直线 × 无限直线 */
function lineLine(a1: Vec2, d1: Vec2, a2: Vec2, d2: Vec2): LineLine {
  const scale = scale4(a1, { x: a1.x + d1.x, y: a1.y + d1.y }, a2, { x: a2.x + d2.x, y: a2.y + d2.y });
  // 叉积量纲为长度²，故容差尺度取 scale²
  const den = cross(d1, d2);
  if (isZero(den, scale * scale)) {
    return isZero(cross(d1, sub(a2, a1)), scale * scale) ? 'coincident' : 'parallel';
  }
  const r = sub(a2, a1);
  return { t: cross(r, d2) / den, u: cross(r, d1) / den };
}

function lineishTimesLineish(g1: LineishGeom, g2: LineishGeom): Result<Hit[]> {
  const d1 = fromTo(g1.a, g1.b);
  const d2 = fromTo(g2.a, g2.b);
  if (lenSq(d1) === 0 || lenSq(d2) === 0) return err('coincident', { why: 'degenerate_endpoints' });
  const r = lineLine(g1.a, d1, g2.a, d2);
  if (r === 'coincident') return err('coincident', { why: 'overlapping_support_lines' });
  if (r === 'parallel') return err('no_intersection', { why: 'parallel' });
  if (!acceptsParam(g1.kind, r.t) || !acceptsParam(g2.kind, r.u)) {
    return err('no_intersection', { why: 'out_of_domain', t: r.t, u: r.u });
  }
  return resultOf([{ p: { x: g1.a.x + d1.x * r.t, y: g1.a.y + d1.y * r.t }, tangent: false }]);
}

function circleTimesLineish(c: CircleGeom, g: LineishGeom): Result<Hit[]> {
  const d = fromTo(g.a, g.b);
  const A = lenSq(d);
  if (A === 0) return err('coincident', { why: 'degenerate_endpoints' });
  const f = sub(g.a, c.center);
  const B = dot(f, d);
  const C = lenSq(f) - c.r * c.r;
  const disc = B * B - A * C;
  const discScale = Math.max(Math.abs(B * B), Math.abs(A * C));
  const at = (t: number): Vec2 => ({ x: g.a.x + d.x * t, y: g.a.y + d.y * t });

  if (disc < 0 && !isZero(disc, discScale)) return err('no_intersection', { why: 'miss', disc });
  if (isZero(disc, discScale)) {
    const t = -B / A;
    return acceptsParam(g.kind, t) ? resultOf([{ p: at(t), tangent: true }]) : err('no_intersection', { why: 'out_of_domain' });
  }
  const sd = Math.sqrt(Math.max(0, disc));
  // 稳定求根：先算与 B 同号的一侧避免相减抵消，再用根积 C/A 反推另一根
  const q = -(B + (B >= 0 ? sd : -sd));
  const roots = [q / A, q === 0 ? -B / A : C / q];
  const hits: Hit[] = [];
  for (const t of roots) {
    if (acceptsParam(g.kind, t)) hits.push({ p: at(t), tangent: false });
  }
  return resultOf(hits);
}

function circleTimesCircle(c1: CircleGeom, c2: CircleGeom): Result<Hit[]> {
  if (c1.r <= 0 || c2.r <= 0) return err('zero_radius', { r1: c1.r, r2: c2.r });
  const delta = sub(c2.center, c1.center);
  const dd = lenSq(delta);
  const scale = Math.max(len(c1.center), len(c2.center), c1.r, c2.r, Math.sqrt(dd));
  if (isZero(dd, scale * scale)) {
    if (near(c1.r, c2.r, scale)) return err('coincident', { why: 'concentric_equal_radius' });
    return err('no_intersection', { why: 'concentric' });
  }
  const d = Math.sqrt(dd);
  const u: Vec2 = { x: delta.x / d, y: delta.y / d };
  const a = (c1.r * c1.r - c2.r * c2.r + dd) / (2 * d);
  // h² = r1² - a² 写成 (r1-a)(r1+a)，在 r1 ≈ a（近相切）时不失精度
  const h2 = (c1.r - a) * (c1.r + a);
  const h2Scale = Math.max(c1.r * c1.r, a * a);
  if (h2 < 0 && !isZero(h2, h2Scale)) return err('no_intersection', { why: 'separate_or_contained', d, a });
  const base: Vec2 = { x: c1.center.x + u.x * a, y: c1.center.y + u.y * a };
  if (isZero(h2, h2Scale)) return resultOf([{ p: base, tangent: true }]);
  const h = Math.sqrt(Math.max(0, h2));
  return resultOf([
    { p: { x: base.x - u.y * h, y: base.y + u.x * h }, tangent: false },
    { p: { x: base.x + u.y * h, y: base.y - u.x * h }, tangent: false }
  ]);
}

/**
 * 弧的角度域判定。容差由位置容差换算而来（tol = REL_EPS * scale / r），
 * 因此仍是相对量纲而非绝对角度阈值。
 */
function angleInArc(arc: ArcGeom, p: Vec2): boolean {
  if (!(arc.r > 0)) return false;
  const scale = Math.max(len(arc.center), arc.r, len(p));
  const tol = ANG_EPS + (REL_EPS * scale) / arc.r;
  const rel = normalizeAngle(angleOf(sub(p, arc.center)) - arc.a0);
  const span = sweepOf(arc.a0, arc.a1);
  // 首尾同角与首尾同角的两端都表示整圆（ArcGeom 约定），空弧不是有意义的几何对象
  if (span <= tol || span >= 2 * Math.PI - tol) return true;
  return rel <= span + tol || rel <= tol || rel >= 2 * Math.PI - tol;
}

function filterArc(arc: ArcGeom, hits: Hit[]): Hit[] {
  return hits.filter((h) => angleInArc(arc, h.p));
}

function arcAsCircle(a: ArcGeom): CircleGeom {
  return { kind: 'circle', center: a.center, r: a.r };
}

function circleTimesArc(c: CircleGeom, arc: ArcGeom): Result<Hit[]> {
  const inner = circleTimesCircle(c, arcAsCircle(arc));
  return inner.ok ? resultOf(filterArc(arc, inner.value)) : inner;
}

function arcTimesArc(a1: ArcGeom, a2: ArcGeom): Result<Hit[]> {
  const inner = circleTimesCircle(arcAsCircle(a1), arcAsCircle(a2));
  return inner.ok ? resultOf(filterArc(a2, filterArc(a1, inner.value))) : inner;
}

function lineishTimesArc(g: LineishGeom, arc: ArcGeom): Result<Hit[]> {
  const inner = circleTimesLineish(arcAsCircle(arc), g);
  return inner.ok ? resultOf(filterArc(arc, inner.value)) : inner;
}

/**
 * 两个曲线类几何对象的交点集合。
 * 覆盖：直线类×直线类、直线类×圆/弧、圆×圆、圆×弧、弧×弧。
 */
export function intersect(g1: Geometry, g2: Geometry): Result<Hit[]> {
  if (isLineish(g1) && isLineish(g2)) return lineishTimesLineish(g1, g2);
  if (isLineish(g1) && g2.kind === 'circle') return circleTimesLineish(g2, g1);
  if (isLineish(g1) && g2.kind === 'arc') return lineishTimesArc(g1, g2);
  if (g1.kind === 'circle' && isLineish(g2)) return circleTimesLineish(g1, g2);
  if (g1.kind === 'arc' && isLineish(g2)) return lineishTimesArc(g2, g1);
  if (g1.kind === 'circle' && g2.kind === 'circle') return circleTimesCircle(g1, g2);
  if (g1.kind === 'circle' && g2.kind === 'arc') return circleTimesArc(g1, g2);
  if (g1.kind === 'arc' && g2.kind === 'circle') return circleTimesArc(g2, g1);
  if (g1.kind === 'arc' && g2.kind === 'arc') return arcTimesArc(g1, g2);
  return err('unsupported', { pair: [g1.kind, g2.kind] });
}

/** 点 p 在直线 ab 上的垂足参数（无界） */
export function footParam(a: Vec2, b: Vec2, p: Vec2): Result<number> {
  const d = fromTo(a, b);
  const dd = lenSq(d);
  if (dd === 0) return err('coincident', { why: 'degenerate_lineish' });
  return ok(dot(sub(p, a), d) / dd);
}
