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

export type { InsertSvgOptions } from './app';

interface SketchpadHost {
  readonly app: App;
  insertSvg(svg: string, options?: InsertSvgOptions): Promise<number>;
}

function host(): SketchpadHost {
  const found = (globalThis as { sketchpad?: SketchpadHost }).sketchpad;
  if (found === undefined) {
    throw new Error('没有找到画板：请先打开本网站的编辑器页面，再调用 insertSvg');
  }
  return found;
}

/** 取得当前画板实例，用于读文档、导出等更细的操作 */
export function currentApp(): App {
  return host().app;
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
