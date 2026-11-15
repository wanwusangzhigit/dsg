import { eps } from './tolerance';

/** 世界坐标为右手系、y 轴向上（agents.md 3.4）；屏幕翻转在视口变换中处理。 */
export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

export function add(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function sub(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

/** a 指向 b 的方向向量 */
export function fromTo(a: Vec2, b: Vec2): Vec2 {
  return { x: b.x - a.x, y: b.y - a.y };
}

export function mul(a: Vec2, k: number): Vec2 {
  return { x: a.x * k, y: a.y * k };
}

export function dot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

/** 二维叉积的 z 分量（有向面积） */
export function cross(a: Vec2, b: Vec2): number {
  return a.x * b.y - a.y * b.x;
}

export function lenSq(a: Vec2): number {
  return a.x * a.x + a.y * a.y;
}

export function len(a: Vec2): number {
  return Math.hypot(a.x, a.y);
}

export function dist(a: Vec2, b: Vec2): number {
  return len(fromTo(a, b));
}

export function lerp(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

export function angleOf(a: Vec2): number {
  return Math.atan2(a.y, a.x);
}

export function unit(a: Vec2): Vec2 {
  const l = len(a);
  return l === 0 ? { x: 0, y: 0 } : { x: a.x / l, y: a.y / l };
}

export function fromAngle(theta: number): Vec2 {
  return { x: Math.cos(theta), y: Math.sin(theta) };
}

/** 相对容差下的向量相等判定 */
export function same(a: Vec2, b: Vec2, scale: number): boolean {
  const e = eps(scale);
  return Math.abs(a.x - b.x) <= e && Math.abs(a.y - b.y) <= e;
}
