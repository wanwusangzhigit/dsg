import type { ArcGeom } from './geometry';
import type { Vec2 } from './vec2';
import { cross, dist, dot, fromTo, len, lenSq, unit } from './vec2';
import { REL_EPS, normalizeAngle } from './tolerance';
import { arcSweep } from './path';
import { err, ok, type Result } from '../result';

/**
 * 度量公式（agents.md 2.5）。全部为纯函数，返回 Result 而非 NaN。
 * 量纲约定见 ARCHITECTURE.md 第 8 节：长度判据用特征长度，面积判据用特征长度的平方。
 */

/** 折线长度；闭合多边形需自行补上末→首的边 */
function polylineLength(pts: readonly Vec2[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1]!, pts[i]!);
  return s;
}

export function polygonPerimeter(pts: readonly Vec2[]): number {
  if (pts.length < 2) return 0;
  return polylineLength(pts) + dist(pts[pts.length - 1]!, pts[0]!);
}

/**
 * 有向面积（鞋带公式）/2，右手系下逆时针为正。
 * 求和必须包含末→首的闭合边，否则结果随整体平移改变（曾漏掉该项，现由 measure.test.ts 的平移不变性用例钉住）。
 * 自交多边形得到的是各区域的代数和——这是鞋带公式的定义，规范 2.4 只要求 n ≥ 3，内核不额外判自交。
 */
export function polygonSignedArea(pts: readonly Vec2[]): number {
  const n = pts.length;
  if (n < 3) return 0;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

/** 夹角 ∠ABC（B 为顶点），返回 [0, π] 弧度；任一边为零向量 → coincident */
export function angleAtVertex(a: Vec2, b: Vec2, c: Vec2): Result<number> {
  const u = unit(fromTo(b, a));
  const v = unit(fromTo(b, c));
  if (lenSq(u) === 0 || lenSq(v) === 0) return err('coincident', { why: 'vertex_equals_side' });
  return ok(Math.atan2(Math.abs(cross(u, v)), dot(u, v)));
}

/** ∠ABC 的逆时针张开量，返回 [0, 2π) 弧度（规范 2.5 的「0°–360° 可配置」） */
export function ccwAngleAtVertex(a: Vec2, b: Vec2, c: Vec2): Result<number> {
  const u = unit(fromTo(b, a));
  const v = unit(fromTo(b, c));
  if (lenSq(u) === 0 || lenSq(v) === 0) return err('coincident', { why: 'vertex_equals_side' });
  return ok(normalizeAngle(Math.atan2(cross(u, v), dot(u, v))));
}

/** 弧长 = r·θ（θ 为张角，整圆约定下为 2π） */
export function arcLength(g: ArcGeom): number {
  return g.r * arcSweep(g);
}

/** 扇形面积 = ½ r² θ（「扇形内部」的面积度量用这个口径） */
export function sectorArea(g: ArcGeom): number {
  return 0.5 * g.r * g.r * arcSweep(g);
}

/**
 * 弓形面积 = ½ r²(θ − sinθ)（2.3 / 第 7.4 节）：扇形减去圆心与两个端点围成的三角形。
 * θ > π 时 sinθ 为负，面积超过半圆（优弓形），公式仍成立；θ = 2π 时退化为整圆 πr²。
 * 不用「扇形面积 − 三角形面积」那种写法，是为了避开 θ 接近 0 时两个相近数相减的抵消。
 */
export function bowArea(g: ArcGeom): number {
  const theta = arcSweep(g);
  return 0.5 * g.r * g.r * (theta - Math.sin(theta));
}

/** 弓形周长 = 弧长 + 弦长；弦长 = 2r·sin(θ/2)，整圆时弦长为 0 */
export function bowPerimeter(g: ArcGeom): number {
  const theta = arcSweep(g);
  return g.r * theta + 2 * g.r * Math.sin(theta / 2);
}

export function circleArea(r: number): number {
  return Math.PI * r * r;
}

export function circlePerimeter(r: number): number {
  return 2 * Math.PI * r;
}

/**
 * 直线斜率 (dy/dx)。竖直判定写成 |dx| ≤ REL_EPS·√(dx²+dy²)，即以「线段自身长度」为特征尺度，
 * 因此与坐标绝对大小无关（禁止事项第 2 条）。
 */
export function slopeOf(a: Vec2, b: Vec2): Result<number> {
  const d = fromTo(a, b);
  const l = len(d);
  if (Math.abs(d.x) <= REL_EPS * l) return err('out_of_domain', { why: 'vertical_line', dx: d.x, dy: d.y });
  return ok(d.y / d.x);
}

/** 两点距离；有限性兜底，避免 Inf 流入度量文本 */
export function distance(a: Vec2, b: Vec2): Result<number> {
  const d = dist(a, b);
  return Number.isFinite(d) ? ok(d) : err('numeric', { why: 'distance' });
}

/**
 * 展示精度上限。double 的十进制精度约 15~17 位，再多只是噪声，
 * 而且小数位参与 `.gsb` 的 payload（8.4 的 `decimals u8`），必须夹到可信区间才能可逆恢复。
 */
export const MAX_DECIMALS = 15;

/** u8 读回来的值可能带噪声（200、NaN），统一夹成 [0, MAX_DECIMALS] 的整数 */
export function clampDecimals(d: number): number {
  if (!Number.isFinite(d) || d < 0) return 0;
  return Math.min(MAX_DECIMALS, Math.trunc(d));
}

/** 调用方须保证 value 有限（求值器统一用 numeric 兜底）；-0 归一成 "0.00"，避免文本抖动 */
export function formatNumber(value: number, decimals: number): string {
  const d = clampDecimals(decimals);
  const s = value.toFixed(d);
  return s.startsWith('-') && Number(s) === 0 ? s.slice(1) : s;
}

/** 坐标对文本，对应 2.5 的「点的坐标 (x, y)」 */
export function formatPair(x: number, y: number, decimals: number): string {
  return `(${formatNumber(x, decimals)}, ${formatNumber(y, decimals)})`;
}

/**
 * 角度文本的显示单位。`values` 里**始终存弧度**（内核唯一的角度单位，表达式引擎也按弧度取用），
 * 这里只做展示换算：度 → 追加「°」，弧度 → 不追加后缀。
 */
export type AngleUnit = 'deg' | 'rad';

/** 内核真值（弧度）→ 指定显示口径的数值 */
export function angleToUnit(rad: number, unit: AngleUnit): number {
  return unit === 'rad' ? rad : (rad * 180) / Math.PI;
}

/** 指定口径的数值 → 内核真值（弧度），三角函数用它把用户输入的度数换成库要的弧度 */
export function angleFromUnit(value: number, unit: AngleUnit): number {
  return unit === 'rad' ? value : (value * Math.PI) / 180;
}

export function formatAngle(rad: number, unit: AngleUnit, decimals: number): string {
  if (unit === 'rad') return formatNumber(rad, decimals);
  return `${formatNumber(angleToUnit(rad, unit), decimals)}°`;
}
