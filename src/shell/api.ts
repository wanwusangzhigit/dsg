/**
 * 公开的代码 API（/api.js）。
 *
 * 用法（任意同源页面引入本站代码）：
 * ```html
 * <script type="module">
 *   import { insertSvg } from 'https://dsg-pro.pages.dev/api.js';
 *   await insertSvg('<svg viewBox="0 0 100 100">…</svg>', { x: 0, y: 0, width: 4 });
 * </script>
 * ```
 * 或者在控制台里直接 `await sketchpad.insertSvg(...)`。
 *
 * 这个文件不持有画板：它从页面上的 `window.sketchpad` 取当前实例。
 * 于是 API 与外壳的启动顺序无关，也不会因为 import 就悄悄再起一个应用。
 */

import type { App, InsertSvgOptions } from './app';
import { createDrawingApi, type DrawingApi, type LocusOptions } from './draw_api';
import type { Geometry } from '../core/geometry/geometry';

export type { InsertSvgOptions } from './app';
export type { DrawingApi, LocusOptions } from './draw_api';

interface SketchpadHost extends DrawingApi {
  readonly app: App;
  insertSvg(svg: string, options?: InsertSvgOptions): Promise<number>;
}

function host(): SketchpadHost {
  const found = (globalThis as { sketchpad?: SketchpadHost }).sketchpad;
  if (found === undefined) {
    throw new Error('没有找到画板：请先打开本网站的编辑器页面，再调用代码 API');
  }
  return found;
}

/** 取得当前画板实例，用于读文档、导出等更细的操作 */
export function currentApp(): App {
  return host().app;
}

/** 现取现用：接口无状态，跟着 `window.sketchpad` 走，页面重开后也不会指向旧实例 */
function draw(): DrawingApi {
  return createDrawingApi(currentApp());
}

/**
 * 把一段 SVG 作为图片插入当前页。
 * - `x/y`：图片中心的世界坐标；不传 = 当前视口中心
 * - `width/height`：世界长度；只给一边时按 viewBox 保持比例，都不给时宽 4
 * 返回新对象的 id，可直接交给 `app.page` 的其它方法。
 */
export function insertSvg(svg: string, options: InsertSvgOptions = {}): Promise<number> {
  return host().insertSvg(svg, options);
}

/* ------------------------------------------------------------------ 作图 */

/** 自由点（世界坐标）。返回对象 id，后续构造直接引用它 */
export function point(x: number, y: number): number {
  return draw().point(x, y);
}

/** 路径上的点：`t` 是归一化位置（0 = 起点，1 = 终点），缺省 0.5 */
export function pointOnPath(path: number, t = 0.5): number {
  return draw().pointOnPath(path, t);
}

export function segment(a: number, b: number): number {
  return draw().segment(a, b);
}

export function ray(a: number, b: number): number {
  return draw().ray(a, b);
}

export function line(a: number, b: number): number {
  return draw().line(a, b);
}

export function vector(a: number, b: number): number {
  return draw().vector(a, b);
}

/** 圆：圆心 + 圆上一点 */
export function circle(center: number, through: number): number {
  return draw().circle(center, through);
}

/** 圆：圆心 + 半径来源（点 / 参数 / 长度度量） */
export function circleWithRadius(center: number, radius: number): number {
  return draw().circleWithRadius(center, radius);
}

export function midpoint(a: number, b: number): number {
  return draw().midpoint(a, b);
}

/** 两对象的交点；`branch` 是第几个解（0 起） */
export function intersection(a: number, b: number, branch = 0): number {
  return draw().intersection(a, b, branch);
}

export function perpendicular(at: number, of: number): number {
  return draw().perpendicular(at, of);
}

export function perpendicularFoot(at: number, of: number): number {
  return draw().perpendicularFoot(at, of);
}

export function parallel(at: number, of: number): number {
  return draw().parallel(at, of);
}

export function polygon(...vertices: number[]): number {
  return draw().polygon(...vertices);
}

export function text(x: number, y: number, content: string): number {
  return draw().text(x, y, content);
}

/** 轨迹：驱动点必须是「对象上的点」，被追踪对象必须依赖它 */
export function locus(driver: number, traced: number, options: LocusOptions = {}): number {
  return draw().locus(driver, traced, options);
}

/** 删除一个对象（级联删掉依赖它的孩子），进撤销栈 */
export function remove(id: number): void {
  draw().remove(id);
}

/** 读回对象当前的几何；不存在或退化时返回 null */
export function geometryOf(id: number): Geometry | null {
  return draw().geometryOf(id);
}
