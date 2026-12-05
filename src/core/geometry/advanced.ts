/**
 * 近代欧式几何 / 竞赛构型的几何原语（M8 预设工具扩展）。
 *
 * 与 `triangle.ts` 同一条纪律：**公式只认 Vec2 与圆，不认对象 id、Params、Scene**，
 * 于是能脱离整个文档模型逐条单测；求值器只负责把父几何取出来、把结果包成 `Geometry`。
 * 所有退化走 `Result`（第 12 章），判据用 `REL_EPS × 特征尺度` 而不是绝对阈值。
 *
 * 三族：
 * - 三角形心族（重心 / 旁心 / Gergonne / Nagel / 螺旋相似中心）
 * - 圆与线族（外接圆 / 内切圆 / 九点圆 / 欧拉线 / 根轴 / 极线）
 * - 变换射影族（调和共轭 / 反演点 / 西姆松线）
 */
import type { Vec2 } from './vec2';
import { cross, dist, dot, lenSq, sub, unit } from './vec2';
import type { CircleGeom } from './geometry';
import { REL_EPS } from './tolerance';
import { err, ok, type Result } from '../result';
import { circumcenter, finite, incenter, orthocenter, sideSquares, triangle, weighted } from './triangle';

export interface CircleSpec {
  readonly center: Vec2;
  readonly r: number;
}
/** 一条无限直线用两点给，渲染层自己按视口延长（7.1） */
export interface LineSpec {
  readonly a: Vec2;
  readonly b: Vec2;
}

function lineSpec(l: LineSpec, who: string): Result<LineSpec> {
  return [l.a.x, l.a.y, l.b.x, l.b.y].every(Number.isFinite) ? ok(l) : err('numeric', { who });
}
function circleSpec(c: CircleSpec, who: string): Result<CircleSpec> {
  return Number.isFinite(c.center.x) && Number.isFinite(c.center.y) && Number.isFinite(c.r) && c.r > 0
    ? ok(c)
    : err('numeric', { who });
}
function pts(p: readonly Vec2[], n: number, who: string): Result<readonly Vec2[]> {
  return p.length >= n ? ok(p.slice(0, n)) : err('missing_parent', { index: p.length, who });
}
const at = (v: readonly Vec2[], i: number): Vec2 => v[i]!;
const scaleOf = (v: readonly Vec2[]): number => {
  let m = 1;
  for (const q of v) m = Math.max(m, Math.abs(q.x), Math.abs(q.y));
  return m;
};

/** 复数乘除：螺旋相似中心用 (s−a)(s−d) = (s−c)(s−b) 解出 s = (cb−ad)/(b+c−a−d) */
const cmul = (u: Vec2, v: Vec2): Vec2 => ({ x: u.x * v.x - u.y * v.y, y: u.x * v.y + u.y * v.x });
const cadd = (u: Vec2, v: Vec2): Vec2 => ({ x: u.x + v.x, y: u.y + v.y });
const csub = (u: Vec2, v: Vec2): Vec2 => ({ x: u.x - v.x, y: u.y - v.y });
const cdiv = (u: Vec2, v: Vec2): Vec2 => {
  const d = lenSq(v);
  return { x: (u.x * v.x + u.y * v.y) / d, y: (u.y * v.x - u.x * v.y) / d };
};

/** 点到直线 xy 的垂足（Simson 线的三足） */
function foot(p: Vec2, x: Vec2, y: Vec2): Vec2 {
  const u = sub(y, x);
  const t = dot(sub(p, x), u) / lenSq(u);
  return { x: x.x + t * u.x, y: x.y + t * u.y };
}

/** 重心 G = (A+B+C)/3；等边/退化三角形仍要求三点不共线（与 triangle.ts 同一道闸） */
export function centroid(p: readonly Vec2[]): Result<Vec2> {
  const v = pts(p, 3, 'centroid');
  if (!v.ok) return v;
  const [A, B, C] = [at(v.value, 0), at(v.value, 1), at(v.value, 2)];
  const t = triangle(A, B, C);
  if (!t.ok) return t;
  return finite({ x: (A.x + B.x + C.x) / 3, y: (A.y + B.y + C.y) / 3 }, 'centroid');
}

/** A 对旁心 I_A：重心坐标 (−a : b : c)，a=|BC|、b=|CA|、c=|AB|。换 parents 顺序即换哪一个旁心（2.10） */
export function excenter(p: readonly Vec2[]): Result<Vec2> {
  const v = pts(p, 3, 'excenter');
  if (!v.ok) return v;
  const [A, B, C] = [at(v.value, 0), at(v.value, 1), at(v.value, 2)];
  const t = triangle(A, B, C);
  if (!t.ok) return t;
  const a = dist(B, C);
  const b = dist(C, A);
  const c = dist(A, B);
  if (Math.abs(-a + b + c) <= REL_EPS * Math.max(a, b, c)) return err('collinear', { why: 'excenter_degenerate' });
  return finite(weighted(A, B, C, -a, b, c), 'excenter');
}

/** 半周长分量 s−a / s−b / s−c，Gergonne 与 Nagel 共用，避免两份三角形不等式口径 */
function deficiencies(A: Vec2, B: Vec2, C: Vec2): Result<readonly [number, number, number]> {
  const a = dist(B, C);
  const b = dist(C, A);
  const c = dist(A, B);
  const sa = (b + c - a) / 2;
  const sb = (c + a - b) / 2;
  const sc = (a + b - c) / 2;
  const eps = REL_EPS * Math.max(a, b, c, 1);
  if (sa <= eps || sb <= eps || sc <= eps) return err('collinear', { why: 'degenerate_triangle' });
  return ok([sa, sb, sc] as const);
}

/** Gergonne 点：内切圆在三边切点的三线共点，重心坐标 (1/(s−a) : 1/(s−b) : 1/(s−c)) */
export function gergonnePoint(p: readonly Vec2[]): Result<Vec2> {
  const v = pts(p, 3, 'gergonne');
  if (!v.ok) return v;
  const [A, B, C] = [at(v.value, 0), at(v.value, 1), at(v.value, 2)];
  const t = triangle(A, B, C);
  if (!t.ok) return t;
  const d = deficiencies(A, B, C);
  if (!d.ok) return d;
  return finite(weighted(A, B, C, 1 / d.value[0], 1 / d.value[1], 1 / d.value[2]), 'gergonne');
}

/** Nagel 点：旁切圆切点的三线共点，重心坐标 (s−a : s−b : s−c)（Gergonne 的等距共轭） */
export function nagelPoint(p: readonly Vec2[]): Result<Vec2> {
  const v = pts(p, 3, 'nagel');
  if (!v.ok) return v;
  const [A, B, C] = [at(v.value, 0), at(v.value, 1), at(v.value, 2)];
  const t = triangle(A, B, C);
  if (!t.ok) return t;
  const d = deficiencies(A, B, C);
  if (!d.ok) return d;
  return finite(weighted(A, B, C, d.value[0], d.value[1], d.value[2]), 'nagel');
}

/**
 * 调和共轭：P 在直线 AB 上，求 Q 使交比 (A,B;P,Q) = −1。
 * 设 P = A + t(B−A)，则 t_Q = t/(2t−1)。P 为中点（t=1/2）时 Q 在无穷远，按退化返回。
 */
export function harmonicConjugate(p: readonly Vec2[]): Result<Vec2> {
  const v = pts(p, 3, 'harmonic');
  if (!v.ok) return v;
  const [A, B, P] = [at(v.value, 0), at(v.value, 1), at(v.value, 2)];
  const u = sub(B, A);
  const d2 = lenSq(u);
  const off = cross(u, sub(P, A));
  const scale = Math.max(d2, Math.abs(off), scaleOf(v.value) ** 2, 1);
  if (d2 <= REL_EPS * scale) return err('coincident', { why: 'harmonic_base_coincident' });
  if (Math.abs(off) > REL_EPS * scale) return err('invalid_input', { why: 'harmonic_point_off_line' });
  const t = dot(sub(P, A), u) / d2;
  const den = 2 * t - 1;
  if (Math.abs(den) <= REL_EPS) return err('numeric', { why: 'harmonic_midpoint' });
  if (Math.abs(t) <= REL_EPS || Math.abs(t - 1) <= REL_EPS) return err('coincident', { why: 'harmonic_at_endpoint' });
  const q = t / den;
  return finite({ x: A.x + q * u.x, y: A.y + q * u.y }, 'harmonicConjugate');
}

/** 反演点：以 O 为心、|OA| 为半径，P → O + (|OA|²/|OP|²)(P−O) */
export function inversePoint(p: readonly Vec2[]): Result<Vec2> {
  const v = pts(p, 3, 'inverse');
  if (!v.ok) return v;
  const [O, A, P] = [at(v.value, 0), at(v.value, 1), at(v.value, 2)];
  const r2 = lenSq(sub(A, O));
  const w = sub(P, O);
  const d2 = lenSq(w);
  const scale = Math.max(r2, d2, 1);
  if (r2 <= REL_EPS * scale || d2 <= REL_EPS * scale) return err('coincident', { why: 'inversion_center_or_radius' });
  const k = r2 / d2;
  return finite({ x: O.x + k * w.x, y: O.y + k * w.y }, 'inversePoint');
}

/** 螺旋相似中心：把有向线段 AB 送到 CD 的直接相似中心，复数闭式解 s=(cb−ad)/(b+c−a−d) */
export function spiralCenter(p: readonly Vec2[]): Result<Vec2> {
  const v = pts(p, 4, 'spiralCenter');
  if (!v.ok) return v;
  const [A, B, C, D] = [at(v.value, 0), at(v.value, 1), at(v.value, 2), at(v.value, 3)];
  const num = csub(cmul(C, B), cmul(A, D));
  const den = csub(cadd(B, C), cadd(A, D));
  const d2 = lenSq(den);
  const scale = Math.max(d2, lenSq(num), lenSq(sub(B, A)), lenSq(sub(D, C)), 1);
  if (d2 <= REL_EPS * scale) return err('collinear', { why: 'pure_translation' });
  return finite(cdiv(num, den), 'spiralCenter');
}

/** 外接圆：(O, R)，O 由 triangle.ts 的 circumcenter 给 */
export function circumcircle(p: readonly Vec2[]): Result<CircleSpec> {
  const v = pts(p, 3, 'circumcircle');
  if (!v.ok) return v;
  const c = circumcenter(at(v.value, 0), at(v.value, 1), at(v.value, 2));
  if (!c.ok) return c;
  return circleSpec({ center: c.value, r: dist(c.value, at(v.value, 0)) }, 'circumcircle');
}

/** 内切圆：(I, r)，r = 2·面积/周长 = |cross(B−A,C−A)| / (a+b+c) */
export function incircle(p: readonly Vec2[]): Result<CircleSpec> {
  const v = pts(p, 3, 'incircle');
  if (!v.ok) return v;
  const [A, B, C] = [at(v.value, 0), at(v.value, 1), at(v.value, 2)];
  const I = incenter(A, B, C);
  if (!I.ok) return I;
  const twiceArea = Math.abs(cross(sub(B, A), sub(C, A)));
  const r = twiceArea / (dist(B, C) + dist(C, A) + dist(A, B));
  return circleSpec({ center: I.value, r }, 'incircle');
}

/** 九点圆：圆心 (O+H)/2、半径 R/2，过三边中点 / 三条高的垂足 / 欧拉中点 */
export function ninePointCircle(p: readonly Vec2[]): Result<CircleSpec> {
  const v = pts(p, 3, 'ninePointCircle');
  if (!v.ok) return v;
  const [A, B, C] = [at(v.value, 0), at(v.value, 1), at(v.value, 2)];
  const O = circumcenter(A, B, C);
  if (!O.ok) return O;
  const H = orthocenter(A, B, C);
  if (!H.ok) return H;
  return circleSpec(
    { center: { x: (O.value.x + H.value.x) / 2, y: (O.value.y + H.value.y) / 2 }, r: dist(O.value, A) / 2 },
    'ninePointCircle'
  );
}

/** 欧拉线：过 O 与 G（H 也在此线上）。等边三角形 O=G=H，直线不唯一，按退化返回 */
export function eulerLine(p: readonly Vec2[]): Result<LineSpec> {
  const v = pts(p, 3, 'eulerLine');
  if (!v.ok) return v;
  const [A, B, C] = [at(v.value, 0), at(v.value, 1), at(v.value, 2)];
  const O = circumcenter(A, B, C);
  if (!O.ok) return O;
  const G = { x: (A.x + B.x + C.x) / 3, y: (A.y + B.y + C.y) / 3 };
  const e = sub(G, O.value);
  const scale = Math.max(lenSq(e), scaleOf(v.value) ** 2, 1);
  if (lenSq(e) <= REL_EPS * scale) return err('collinear', { why: 'equilateral_euler_line' });
  return lineSpec({ a: O.value, b: G }, 'eulerLine');
}

/**
 * 西姆松线：P 在外接圆上时，P 到三边的三个垂足共线。
 * P 不在圆上则垂足不共线（Simson 定理的逆否），按 `out_of_domain` 拒绝而不画一条假的线。
 */
export function simsonLine(p: readonly Vec2[]): Result<LineSpec> {
  const v = pts(p, 4, 'simsonLine');
  if (!v.ok) return v;
  const [A, B, C, P] = [at(v.value, 0), at(v.value, 1), at(v.value, 2), at(v.value, 3)];
  const cc = circumcircle([A, B, C]);
  if (!cc.ok) return cc;
  const d = dist(P, cc.value.center);
  if (Math.abs(d - cc.value.r) > REL_EPS * Math.max(cc.value.r, scaleOf(v.value), 1)) {
    return err('out_of_domain', { why: 'simson_needs_circumcircle', d, r: cc.value.r });
  }
  const F1 = foot(P, B, C);
  const F2 = foot(P, C, A);
  const F3 = foot(P, A, B);
  const e = sub(F2, F1);
  const scale = Math.max(lenSq(e), scaleOf(v.value) ** 2, 1);
  if (lenSq(e) <= REL_EPS * scale) return err('collinear', { why: 'simson_at_vertex' });
  // 第三足必须落在同一条线上：这是「P 真的在圆上」的数值自卫，不是另一次判定
  const off = cross(e, sub(F3, F1));
  if (Math.abs(off) > 1e-6 * scale) return err('numeric', { why: 'simson_feet_not_collinear' });
  return lineSpec({ a: F1, b: F2 }, 'simsonLine');
}

/** 根轴：两圆等幂点的轨迹，垂直于连心线。t 由 t²d²−r1² = (1−t)²d²−r2² 解出 */
export function radicalAxis(c1: CircleGeom, c2: CircleGeom): Result<LineSpec> {
  const w = sub(c2.center, c1.center);
  const d2 = lenSq(w);
  const scale = Math.max(d2, c1.r * c1.r, c2.r * c2.r, 1);
  if (d2 <= REL_EPS * scale) return err('coincident', { why: 'concentric_circles' });
  const t = (1 + (c1.r * c1.r - c2.r * c2.r) / d2) / 2;
  const a = { x: c1.center.x + t * w.x, y: c1.center.y + t * w.y };
  const dir = unit({ x: -w.y, y: w.x });
  return lineSpec({ a, b: { x: a.x + dir.x, y: a.y + dir.y } }, 'radicalAxis');
}

/** 极线：P 关于圆 (O,r) 的极线 (P−O)·(X−O) = r²，过 P 的反演点且垂直于 OP */
export function polarLine(c: CircleGeom, P: Vec2): Result<LineSpec> {
  const w = sub(P, c.center);
  const d2 = lenSq(w);
  const scale = Math.max(d2, c.r * c.r, 1);
  if (d2 <= REL_EPS * scale) return err('out_of_domain', { why: 'pole_at_center' });
  const k = (c.r * c.r) / d2;
  const a = { x: c.center.x + k * w.x, y: c.center.y + k * w.y };
  const dir = unit({ x: -w.y, y: w.x });
  return lineSpec({ a, b: { x: a.x + dir.x, y: a.y + dir.y } }, 'polarLine');
}

/**
 * 过圆外一点 P 作圆 (O,r) 的切线：返回 [绕 OP 转 +α 的一条, 转 −α 的一条]。
 *
 * 切点 T 满足 OT ⟂ PT，于是 cos α = r/|OP|，T 在以 OP 为始边、转角 ±α 的半径端点上。
 * 点在圆上时两条切线重合（只有一条），仍返回单元素数组——branch 0 有效、branch 1 越界；
 * 点在圆内没有实切线，报 `no_intersection` 让状态栏把原因说清楚，而不是静默不画。
 */
export function tangentLinesFromPoint(c: CircleGeom, P: Vec2): Result<readonly LineSpec[]> {
  const w = sub(P, c.center);
  const d2 = lenSq(w);
  const d = Math.sqrt(d2);
  const scale = Math.max(d, c.r, 1);
  const eps = REL_EPS * scale;
  if (d <= eps) return err('out_of_domain', { why: 'tangent_point_at_center' });
  if (c.r <= eps) return err('out_of_domain', { why: 'zero_radius_circle' });
  if (d < c.r - eps) return err('no_intersection', { why: 'tangent_point_inside_circle' });
  const u = { x: w.x / d, y: w.y / d };
  if (Math.abs(d - c.r) <= eps) {
    // 点在圆上：切线垂直于半径
    const one = lineSpec({ a: P, b: { x: P.x - u.y, y: P.y + u.x } }, 'tangentLine');
    return one.ok ? ok([one.value]) : one;
  }
  const alpha = Math.acos(c.r / d);
  const out: LineSpec[] = [];
  for (const sign of [1, -1]) {
    const st = Math.sin(alpha) * sign;
    const ct = Math.cos(alpha);
    const T = {
      x: c.center.x + c.r * (ct * u.x - st * u.y),
      y: c.center.y + c.r * (st * u.x + ct * u.y)
    };
    // 用「切点处垂直于半径」的方向而不是 P→T：P 贴着圆时 T 几乎与 P 重合，两点定线会退化
    const n = { x: (T.x - c.center.x) / c.r, y: (T.y - c.center.y) / c.r };
    const one = lineSpec({ a: P, b: { x: P.x - n.y, y: P.y + n.x } }, 'tangentLine');
    if (!one.ok) return one;
    out.push(one.value);
  }
  return ok(out);
}

/**
 * 两圆的公切线：顺序固定为 [外公切 +, 外公切 −, 内公切 +, 内公切 −]，最多 4 条。
 *
 * 直线写成 n·X = c（|n|=1）；让 circle 1 在正侧（n·O₁ − c = r₁），
 * 则 n·(O₂−O₁) = s·r₂ − r₁（s = +1 同侧 / −1 交叉），
 * n = k·u ± √(1−k²)·u⊥，k = (s·r₂ − r₁)/d。切点 O₁ − r₁n，方向 u⊥。
 * 某一类不存在（两圆相交时没有内公切线、内含时两类都没有）就整类不出现；
 * branch 序号因此保持稳定：外公切永远是 0/1，不会因为内公切消失而挪位。
 */
export function commonTangentLines(c1: CircleGeom, c2: CircleGeom): Result<readonly LineSpec[]> {
  const w = sub(c2.center, c1.center);
  const d2 = lenSq(w);
  const d = Math.sqrt(d2);
  const scale = Math.max(d, c1.r, c2.r, 1);
  const eps = REL_EPS * scale;
  if (d <= eps) {
    const sameR = Math.abs(c1.r - c2.r) <= eps;
    return err(sameR ? 'coincident' : 'no_intersection', { why: 'concentric_circles' });
  }
  const u = { x: w.x / d, y: w.y / d };
  const v = { x: -u.y, y: u.x };
  const out: LineSpec[] = [];
  for (const same of [true, false]) {
    const k = same ? (c2.r - c1.r) / d : -(c1.r + c2.r) / d;
    const h2 = 1 - k * k;
    if (h2 < -REL_EPS) continue;
    const h = Math.sqrt(Math.max(0, h2));
    for (const sign of [1, -1]) {
      const n = { x: k * u.x + sign * h * v.x, y: k * u.y + sign * h * v.y };
      const a = { x: c1.center.x - c1.r * n.x, y: c1.center.y - c1.r * n.y };
      const one = lineSpec({ a, b: { x: a.x - n.y, y: a.y + n.x } }, 'commonTangent');
      if (!one.ok) return one;
      out.push(one.value);
    }
  }
  return out.length === 0 ? err('no_intersection', { why: 'no_common_tangent' }) : ok(out);
}

/**
 * A 对旁切圆：与 BC 边、AB/AC 两延长线相切。
 *
 * 沿用 `excenter` 的约定——**parents[0] 就是「所对顶点」**（2.10 的参数顺序语义）：
 * 想要 B 对 / C 对旁切圆，把三个父点轮换即可，不需要三个类型。
 * I_A 的重心坐标 (−a:b:c)；r_A = Δ/(s−a) = 2Δ/(b+c−a)，其中 2Δ = |cross(B−A,C−A)|。
 * 于是三个旁切圆与内切圆共用 `twiceArea`，不需第五套面积口径。
 */
export function excircle(p: readonly Vec2[]): Result<CircleSpec> {
  const v = pts(p, 3, 'excircle');
  if (!v.ok) return v;
  const [A, B, C] = [at(v.value, 0), at(v.value, 1), at(v.value, 2)];
  const t = triangle(A, B, C);
  if (!t.ok) return t;
  const a = dist(B, C);
  const b = dist(C, A);
  const c = dist(A, B);
  const den = b + c - a; // = 2(s−a)
  if (den <= REL_EPS * Math.max(a, b, c, 1)) return err('collinear', { why: 'excircle_degenerate' });
  const twiceArea = Math.abs(t.value);
  return circleSpec({ center: weighted(A, B, C, -a, b, c), r: twiceArea / den }, 'excircle');
}

/**
 * Brocard 点：第一点 Ω₁ 满足 ∠Ω₁AB = ∠Ω₁BC = ∠Ω₁CA = ω，第二点 Ω₂ 满足
 * ∠Ω₂BA = ∠Ω₂CB = ∠Ω₂AC = ω。两者互为等角共轭，且对称于 Brocard 轴（外接圆心 O 与陪位点 K 的连线）。
 *
 * 重心坐标（a=|BC|, b=|CA|, c=|AB|）：
 *   Ω₁ = (a²c² : a²b² : b²c²) = (1/b² : 1/c² : 1/a²)
 *   Ω₂ = (a²b² : b²c² : c²a²) = (1/c² : 1/a² : 1/b²)
 * 与陪位点 K = (a²:b²:c²) 同源：都是边长平方的循环乘积，故等边三角形上二者与五心重合。
 * 用 `sideSquares` 而不是再开平方，避免钝角/大坐标时的精度损失。
 */
function brocardPoint(p: readonly Vec2[], first: boolean, who: string): Result<Vec2> {
  const v = pts(p, 3, who);
  if (!v.ok) return v;
  const [A, B, C] = [at(v.value, 0), at(v.value, 1), at(v.value, 2)];
  const t = triangle(A, B, C);
  if (!t.ok) return t;
  const { a2, b2, c2 } = sideSquares(A, B, C);
  const wa = first ? a2 * c2 : a2 * b2;
  const wb = first ? a2 * b2 : b2 * c2;
  const wc = first ? b2 * c2 : c2 * a2;
  const sum = wa + wb + wc;
  if (!Number.isFinite(sum) || sum <= 0) return err('numeric', { who });
  return finite(weighted(A, B, C, wa, wb, wc), who);
}

/** 第一 Brocard 点 Ω₁ */
export function brocardFirst(p: readonly Vec2[]): Result<Vec2> {
  return brocardPoint(p, true, 'brocardFirst');
}

/** 第二 Brocard 点 Ω₂ */
export function brocardSecond(p: readonly Vec2[]): Result<Vec2> {
  return brocardPoint(p, false, 'brocardSecond');
}
