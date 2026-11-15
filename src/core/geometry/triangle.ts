/**
 * 三角形专业几何原语（「专业构造模块」第一批）。
 *
 * 为什么单独一层：`objects/evaluate.ts` 的求值器只该做三件事——取父对象几何、调一个公式、
 * 把结果包成 `Geometry`。陪位中线的分比、等角共轭的重心坐标这些**几何口径**放在这里，
 * 于是它们能不建 `Scene`、不带 `Params` 地被逐条单测，也不会散进六个求值器里变成六份副本（#29）。
 *
 * 全是纯函数，退化一律走 `Result`（第 12 章：内核永不抛异常）。所有长度判据都用
 * `REL_EPS × 特征尺度`，不写死绝对阈值——大坐标下不会把正常的细长三角形误判成共线。
 */
import type { Vec2 } from './vec2';
import { cross, dist, lenSq, sub, unit } from './vec2';
import { REL_EPS } from './tolerance';
import { err, ok, type Result } from '../result';

export function finite(p: Vec2, who: string): Result<Vec2> {
  return Number.isFinite(p.x) && Number.isFinite(p.y) ? ok(p) : err('numeric', { who, p });
}

/** 三点互不重合且不共线。返回 2× 有向面积（叉积），供等角共轭的重心坐标复用 */
export function triangle(A: Vec2, B: Vec2, C: Vec2): Result<number> {
  const u = sub(B, A);
  const v = sub(C, A);
  const w = sub(C, B);
  const u2 = lenSq(u);
  const v2 = lenSq(v);
  const w2 = lenSq(w);
  const scale = Math.max(u2, v2, w2);
  if (scale <= REL_EPS * REL_EPS) return err('coincident', { why: 'triangle_vertices' });
  // 任意一对顶点重合都要单独报 coincident：否则 scale 由第三点撑住，d=0 会落到下面的共线分支
  if (u2 <= REL_EPS * scale || v2 <= REL_EPS * scale || w2 <= REL_EPS * scale) {
    return err('coincident', { why: 'coincident_vertices' });
  }
  const d = cross(u, v);
  if (Math.abs(d) <= REL_EPS * scale) return err('collinear', { d });
  return ok(d);
}

/** 对边平方：a²=|BC|² 对应顶点 A，b²=|CA|² 对应 B，c²=|AB|² 对应 C */
export function sideSquares(A: Vec2, B: Vec2, C: Vec2): { a2: number; b2: number; c2: number } {
  return { a2: lenSq(sub(B, C)), b2: lenSq(sub(C, A)), c2: lenSq(sub(A, B)) };
}

export function weighted(A: Vec2, B: Vec2, C: Vec2, wa: number, wb: number, wc: number): Vec2 {
  const s = wa + wb + wc;
  return { x: (wa * A.x + wb * B.x + wc * C.x) / s, y: (wa * A.y + wb * B.y + wc * C.y) / s };
}

/**
 * 陪位中线（symmedian）从顶点 A 出发的方向：中线的等角共轭线。
 *
 * 用「分点」而不是「把中线关于角平分线反射」来算：反射要先归一化方向、再处理平角，
 * 而经典性质给出闭式解——与对边 BC 交于 P，BP : PC = AB² : AC²。
 * 令 b=|AC|、c=|AB|，则 P = (b²·B + c²·C)/(b²+c²)，陪位中线即过 A、P 的直线。
 */
export function symmedianDir(A: Vec2, B: Vec2, C: Vec2): Result<Vec2> {
  const t = triangle(A, B, C);
  if (!t.ok) return t;
  const { b2, c2 } = sideSquares(A, B, C);
  const s = b2 + c2;
  if (!Number.isFinite(s) || s <= REL_EPS * Math.max(b2, c2, 1)) {
    return err('coincident', { why: 'vertex_equals_both_sides' });
  }
  const P = weighted(B, C, A, b2, c2, 0);
  const d = sub(P, A);
  if (lenSq(d) <= REL_EPS * REL_EPS * Math.max(1, lenSq(sub(B, A)), lenSq(sub(C, A)))) {
    return err('collinear', { why: 'symmedian_parallel_to_side' });
  }
  return finite(unit(d), 'symmedianDir');
}

/**
 * 陪位点 K（Lemoine 点 / 对称中点）：三条陪位中线的交点，重心坐标 (a² : b² : c²)。
 * 等边三角形上它与重心、外心、内心重合；直角三角形上可用这条性质做单测。
 */
export function symmedianPoint(A: Vec2, B: Vec2, C: Vec2): Result<Vec2> {
  const t = triangle(A, B, C);
  if (!t.ok) return t;
  const { a2, b2, c2 } = sideSquares(A, B, C);
  return finite(weighted(A, B, C, a2, b2, c2), 'symmedianPoint');
}

/**
 * 点 P 关于三角形 ABC 的等角共轭点 P*。
 *
 * 若 P 的重心坐标为 (u : v : w)，则 P* 的重心坐标为 (a²/u : b²/v : c²/w)。
 * 这是陪位中线（中线 G 的等角共轭是 K）、垂心与外心（H 与 O 互为等角共轭）等一串性质的源头，
 * 所以放在同一模块里而不是给每个心各写一套反射。
 * P 落在边上（某个重心坐标趋 0）时 P* 在无穷远，按退化返回，不产出 NaN。
 */
export function isogonalConjugate(A: Vec2, B: Vec2, C: Vec2, P: Vec2): Result<Vec2> {
  const t = triangle(A, B, C);
  if (!t.ok) return t;
  const d = t.value;
  const u0 = sub(B, A);
  const v0 = sub(C, A);
  const p = sub(P, A);
  const v = cross(p, v0) / d;
  const w = cross(u0, p) / d;
  const u = 1 - v - w;
  if (!Number.isFinite(u) || !Number.isFinite(v) || !Number.isFinite(w)) return err('numeric', { who: 'barycentric' });
  // 重心坐标的尺度是 1（u+v+w=1），用绝对容差即可
  if (Math.abs(u) <= REL_EPS || Math.abs(v) <= REL_EPS || Math.abs(w) <= REL_EPS) {
    return err('numeric', { why: 'isogonal_on_side', u, v, w });
  }
  const { a2, b2, c2 } = sideSquares(A, B, C);
  const ka = a2 / u;
  const kb = b2 / v;
  const kc = c2 / w;
  const s = ka + kb + kc;
  if (!Number.isFinite(s) || Math.abs(s) <= REL_EPS * Math.max(Math.abs(ka), Math.abs(kb), Math.abs(kc), 1)) {
    return err('numeric', { why: 'isogonal_at_infinity', s });
  }
  return finite(weighted(A, B, C, ka, kb, kc), 'isogonalConjugate');
}

/** 外心：|O−A|=|O−B|=|O−C|，Cramer 解 2×2 线性方程组（与 evaluate.ts 的 circumCircle 同一式） */
export function circumcenter(A: Vec2, B: Vec2, C: Vec2): Result<Vec2> {
  const t = triangle(A, B, C);
  if (!t.ok) return t;
  const u = sub(B, A);
  const v = sub(C, A);
  const d = 2 * cross(u, v);
  const ta = lenSq(u);
  const tb = lenSq(v);
  return finite(
    { x: A.x + (ta * v.y - tb * u.y) / d, y: A.y + (tb * u.x - ta * v.x) / d },
    'circumcenter'
  );
}

/** 垂心：欧拉线 H = 3G − 2O = A + B + C − 2O（G 为重心） */
export function orthocenter(A: Vec2, B: Vec2, C: Vec2): Result<Vec2> {
  const o = circumcenter(A, B, C);
  if (!o.ok) return o;
  return finite({ x: A.x + B.x + C.x - 2 * o.value.x, y: A.y + B.y + C.y - 2 * o.value.y }, 'orthocenter');
}

/** 内心：边长加权的重心坐标 (a : b : c)，a=|BC| 为顶点 A 的对边 */
export function incenter(A: Vec2, B: Vec2, C: Vec2): Result<Vec2> {
  const t = triangle(A, B, C);
  if (!t.ok) return t;
  const a = dist(B, C);
  const b = dist(C, A);
  const c = dist(A, B);
  return finite(weighted(A, B, C, a, b, c), 'incenter');
}
