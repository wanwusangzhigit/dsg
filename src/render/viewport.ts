/**
 * 视口变换（agents.md 7.1）。纯函数层：只做世界坐标 ↔ 屏幕坐标的换算，
 * 不碰 Canvas、不碰 DOM，因此可以在无浏览器环境里被单测钉死（3.1 的分层要求反过来的那半句：
 * 渲染层的数学也得能在没有渲染器的时候验证）。
 *
 * **单位约定**（第 12 章禁止事项 4 的落地方式）：
 * - `scale` = 每世界单位占多少 **CSS 像素**，7.1 的公式直译。
 * - 屏幕长度一律 CSS 像素：命中容差、线宽、点半径、字号都是 CSS 像素，缩放时不变（7.1 的「线宽补偿」）。
 * - 设备像素只在后端出场：`deviceWidth/Height` 由 CSS 尺寸 × `dpr` 得到，本模块的数学与 dpr 无关，
 *   除了把这个因子带上——于是一个世界点在任何 DPR 屏幕上算出的 CSS 坐标都相同，测试不必关心显示器。
 */

import type { Vec2 } from '../core/geometry/vec2';

export interface ViewSize {
  readonly width: number;
  readonly height: number;
}

export interface Viewport {
  /** 落在视口左上角 (0,0) 的那个世界点 */
  readonly origin: Vec2;
  /** 每世界单位 = 多少 CSS 像素；恒为正，故 y 翻转由公式负责 */
  readonly scale: number;
  readonly size: ViewSize;
  readonly dpr: number;
}

/** 世界坐标系下的轴对齐矩形（y 向上，故 min < max） */
export interface WorldBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/**
 * 缩放界限。规范没给，这里是实现裁决：下限保证「适应窗口」能把上千单位的轨迹收进屏幕
 * （1px = 10⁴ 单位），上限保证鼠标移动 1px 对应的世界位移不至于小于 double 的有效位（1px = 10⁻⁵ 单位）。
 * 越界一律夹住而不是拒绝，否则滚轮到底时 `zoomAtScreen` 会返回不自洽的视口。
 */
export const MIN_SCALE = 1e-4;
export const MAX_SCALE = 1e5;

/** 滚轮一格 / 快捷键一级的缩放倍率（4.6 的 Ctrl+= / Ctrl+-） */
export const ZOOM_STEP = 1.25;

export function makeViewport(origin: Vec2, scale: number, size: ViewSize, dpr = 1): Viewport {
  return { origin, scale: clampScale(scale), size, dpr };
}

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return MIN_SCALE;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/** 7.1 的原式：`sy = -(wy - origin.y) * scale`，y 轴翻转 */
export function worldToScreen(vp: Viewport, p: Vec2): Vec2 {
  return {
    x: (p.x - vp.origin.x) * vp.scale,
    y: -(p.y - vp.origin.y) * vp.scale
  };
}

export function screenToWorld(vp: Viewport, p: Vec2): Vec2 {
  return {
    x: vp.origin.x + p.x / vp.scale,
    y: vp.origin.y - p.y / vp.scale
  };
}

/** 世界长度 → CSS 像素长度（不带符号，用于画半径、线段长这类展示量） */
export function worldLenToPx(vp: Viewport, worldLen: number): number {
  return Math.abs(worldLen) * vp.scale;
}

/**
 * CSS 像素 → 世界单位，用来把「以像素计的容差」换到世界坐标（第 5 章：命中容差以屏幕像素计，随缩放动态换算）。
 * 这条换算是渲染层唯一合法的「像素进几何判定」通道：判据本身仍是相对的。
 */
export function pxToWorld(vp: Viewport, px: number): number {
  return px / vp.scale;
}

/**
 * 平移：`(dxPx, dyPx)` 是**画面内容**在屏幕上移动的量，因此抓手拖动的位移可以直接传进来
 * （内容跟指针走）。origin 的反向换算：往右拖 40px 等于视口左边缘的世界 x 减小 1（scale=40）。
 */
export function panByScreen(vp: Viewport, dxPx: number, dyPx: number): Viewport {
  return {
    ...vp,
    origin: { x: vp.origin.x - dxPx / vp.scale, y: vp.origin.y + dyPx / vp.scale }
  };
}

/**
 * 以屏幕上某点为锚缩放：该点下的世界点在缩放前后**必须是同一个**，否则每次滚轮都会「跑偏」。
 * 做法是先解出锚点的世界坐标，再按新 scale 反推 origin——不能先缩放再平移，那样累积舍入误差。
 */
export function zoomAtScreen(vp: Viewport, anchorPx: Vec2, factor: number): Viewport {
  if (!Number.isFinite(factor) || factor <= 0) return vp;
  const anchor = screenToWorld(vp, anchorPx);
  const scale = clampScale(vp.scale * factor);
  return {
    ...vp,
    scale,
    origin: { x: anchor.x - anchorPx.x / scale, y: anchor.y + anchorPx.y / scale }
  };
}

export function visibleWorldBox(vp: Viewport): WorldBox {
  const leftTop = screenToWorld(vp, { x: 0, y: 0 });
  const rightBottom = screenToWorld(vp, { x: vp.size.width, y: vp.size.height });
  return { minX: leftTop.x, minY: rightBottom.y, maxX: rightBottom.x, maxY: leftTop.y };
}

export function boxContainsPoint(box: WorldBox, p: Vec2, padWorld = 0): boolean {
  return (
    p.x >= box.minX - padWorld &&
    p.x <= box.maxX + padWorld &&
    p.y >= box.minY - padWorld &&
    p.y <= box.maxY + padWorld
  );
}

export function boxIntersects(a: WorldBox, b: WorldBox): boolean {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
}

export function unionBox(a: WorldBox, b: WorldBox): WorldBox {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY)
  };
}

export const EMPTY_BOX: WorldBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };

/** 空盒（场景里没有有效对象）时给出一个单位盒，避免 `fitTo` 除零或把 scale 夹到上限 */
export function isFiniteBox(box: WorldBox): boolean {
  return Number.isFinite(box.minX) && Number.isFinite(box.minY) && Number.isFinite(box.maxX) && Number.isFinite(box.maxY);
}

/**
 * 适应窗口（4.6 的 Ctrl+0）：把 `box` 完整放进视口并留 `marginPx` 的边，居中。
 * 两个退化情形都**保持当前缩放、只做平移**——没有跨度就没有可算的比例，
 * 此时发明一个缩放（哪怕 40）会让「适应窗口」在同一场景的两次点击之间跳变：
 * - 盒子宽高之一为 0（一条竖线、一条水平线）：按另一维的比例，那一维只保证放得下。
 * - 宽高都为 0（单点）或盒子为空（场景没有有效对象）：不缩放，把那个点／世界原点摆到视口中心。
 */
export function fitTo(vp: Viewport, box: WorldBox, marginPx = 24): Viewport {
  if (!isFiniteBox(box)) return centerOn(vp, { x: 0, y: 0 });
  const w = box.maxX - box.minX;
  const h = box.maxY - box.minY;
  const availW = Math.max(1, vp.size.width - 2 * marginPx);
  const availH = Math.max(1, vp.size.height - 2 * marginPx);
  if (w <= 0 && h <= 0) {
    return centerOn(vp, { x: box.minX, y: box.minY });
  }
  const sx = w > 0 ? availW / w : Infinity;
  const sy = h > 0 ? availH / h : Infinity;
  const scale = clampScale(Math.min(sx, sy));
  const center = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
  return centerOn({ ...vp, scale }, center);
}

/** 把某个世界点放在视口中心（缩放不变） */
export function centerOn(vp: Viewport, world: Vec2): Viewport {
  return {
    ...vp,
    origin: {
      x: world.x - vp.size.width / (2 * vp.scale),
      y: world.y + vp.size.height / (2 * vp.scale)
    }
  };
}

function centerOf(vp: Viewport): Vec2 {
  return screenToWorld(vp, { x: vp.size.width / 2, y: vp.size.height / 2 });
}

/** Ctrl+1「1:1」：按 7.1 的公式，1:1 就是 1 世界单位 = 1 CSS 像素，并把当前视口中心保持在原处 */
export function oneToOne(vp: Viewport): Viewport {
  return centerOn({ ...vp, scale: 1 }, centerOf(vp));
}

/** 后端建画布用：CSS 尺寸 × DPR，向上取整以免丢掉半个像素 */
export function deviceWidth(vp: Viewport): number {
  return Math.ceil(vp.size.width * vp.dpr);
}

export function deviceHeight(vp: Viewport): number {
  return Math.ceil(vp.size.height * vp.dpr);
}

/**
 * 设备像素下的「世界 → 画布坐标」：把 7.1 的结果再乘 dpr。
 * 单独给一个函数是为了让后端只调一次，而不是在绘制代码里到处 `* vp.dpr`——后者漏掉一处就是高倍屏上的错位。
 */
export function worldToDevice(vp: Viewport, p: Vec2): Vec2 {
  const s = worldToScreen(vp, p);
  return { x: s.x * vp.dpr, y: s.y * vp.dpr };
}

export function pxToDevice(vp: Viewport, px: number): number {
  return px * vp.dpr;
}
