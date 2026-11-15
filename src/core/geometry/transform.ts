import type { Geometry } from './geometry';
import type { Mat2x3 } from './mat2x3';
import { angleMap, apply, around, isFiniteMat, reflectionAbout, similarityScale } from './mat2x3';
import type { Vec2 } from './vec2';
import { angleOf, fromTo, len, same, unit } from './vec2';
import { normalizeAngle } from './tolerance';
import { err, ok, type Result } from '../result';

/**
 * 仿射像的几何映射（agents.md 2.6「变换作用于：点、线类、圆、弧、多边形、文本——全部支持」）。
 *
 * 只处理相似变换（平移/旋转/缩放/反射），因为只有相似变换能把「弧 = 圆心 + 半径 + 起止角」
 * 这种表示保形映回同一个表示（剪切会把圆映成椭圆，而 3.4 的 Geometry 里没有圆锥曲线）。
 * 像的有限性、非重合、正半径都在此处重新检查：比值极小时矩阵会把图形压到容差以下，
 * 那种情况宁可解释为退化，也不给渲染层一条两端重合的「线」（3.3）。
 */

function finiteVec(p: Vec2, who: string): Result<Vec2> {
  return Number.isFinite(p.x) && Number.isFinite(p.y) ? ok(p) : err('numeric', { who, p });
}

/** 反射矩阵：关于点，或关于过 a、b 的直线（要求 a ≠ b） */
export function reflectAboutLine(a: Vec2, b: Vec2): Result<Mat2x3> {
  const dir = fromTo(a, b);
  if (same(a, b, Math.max(len(a), len(b)))) return err('coincident', { why: 'mirror_degenerate' });
  const u = unit(dir);
  return ok(around(a, reflectionAbout(angleOf(u))));
}

function mapLineish(kind: 'segment' | 'ray' | 'line' | 'vector', a: Vec2, b: Vec2, m: Mat2x3): Result<Geometry> {
  const ia = apply(m, a);
  const ib = apply(m, b);
  const f = finiteVec(ia, 'transform_a');
  if (!f.ok) return f;
  const g = finiteVec(ib, 'transform_b');
  if (!g.ok) return g;
  if (same(ia, ib, Math.max(len(ia), len(ib)))) return err('coincident', { why: 'transform_collapsed' });
  return ok({ kind, a: ia, b: ib });
}

function mapCircleOrArc(g: Geometry & { kind: 'circle' | 'arc' }, m: Mat2x3): Result<Geometry> {
  const center = finiteVec(apply(m, g.center), 'transform_center');
  if (!center.ok) return center;
  const r = g.r * similarityScale(m);
  if (!Number.isFinite(r) || !(r > 0)) return err('zero_radius', { why: 'transform_radius', r });
  if (g.kind === 'circle') return ok({ kind: 'circle', center: center.value, r });
  const { sigma, phi } = angleMap(m);
  // 反向变换把逆时针弧映成顺时针弧：交换端点才能维持「从 a0 逆时针扫到 a1」的约定
  // （整圆弧两端同角，交换后仍是整圆，第 6 节的约定不被破坏）
  const from = sigma > 0 ? g.a0 : g.a1;
  const to = sigma > 0 ? g.a1 : g.a0;
  return ok({
    kind: 'arc',
    center: center.value,
    r,
    a0: normalizeAngle(phi + sigma * from),
    a1: normalizeAngle(phi + sigma * to),
    // 弓形内部仍是弓形：相似变换把弦映成弦、弧映成弧，标记跟着几何走
    bow: g.bow
  });
}

/** 单个对象的变换像；矩阵由调用方（求值器）从 params 与参数父对象构造 */
export function transformGeometry(g: Geometry, m: Mat2x3): Result<Geometry> {
  if (!isFiniteMat(m)) return err('numeric', { why: 'transform_matrix' });
  switch (g.kind) {
    case 'point': {
      const p = finiteVec(apply(m, g.p), 'transform_point');
      return p.ok ? ok({ kind: 'point', p: p.value }) : p;
    }
    case 'segment':
    case 'ray':
    case 'line':
    case 'vector':
      return mapLineish(g.kind, g.a, g.b, m);
    case 'circle':
    case 'arc':
      return mapCircleOrArc(g, m);
    case 'polygon': {
      const pts: Vec2[] = [];
      for (const p of g.pts) {
        const q = finiteVec(apply(m, p), 'transform_polygon');
        if (!q.ok) return q;
        pts.push(q.value);
      }
      return ok({ kind: 'polygon', pts, closed: g.closed });
    }
    case 'text': {
      const anchor = finiteVec(apply(m, g.anchor), 'transform_text');
      return anchor.ok ? ok({ kind: 'text', anchor: anchor.value, text: g.text }) : anchor;
    }
    default:
      // 度量、轨迹、图像、按钮不是可变换的图形（2.6 的清单不含它们）
      return err('unsupported', { why: 'transform_source_kind', got: g.kind });
  }
}
