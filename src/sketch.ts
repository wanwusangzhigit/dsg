/**
 * Node / 编辑器内的作图入口（`createSketch`）。
 *
 * 目标：在 VS Code 里写一段普通脚本就能作图，不需要打开网页。
 *
 * ```ts
 * import { createSketch } from 'dsgpad';
 *
 * const s = createSketch({ width: 800, height: 600 });
 * const A = s.point(0, 0);
 * const B = s.point(4, 0);
 * s.segment(A, B);
 * console.log(s.svg());
 * ```
 *
 * 复用浏览器同一套 `createDrawingApi` 与同一条渲染链（`render/frame.frameOf` → `render/svg`），
 * 唯一的差别是外壳：这里没有历史栈与 DOM，`commit` 直接执行——脚本没有「撤销」这回事。
 */

import { Document } from './document/document';
import { write } from './io/gsb/doc';
import { defaultMeta } from './io/gsb/model';
import { createDrawingApi, type DrawingApi } from './shell/draw_api';
import { frameOf, positive, type RenderOptions } from './render/frame';
import { svgOf } from './render/svg';

export interface SketchOptions {
  /** 画布宽度（世界与 CSS 像素在 dpr=1 时同值），缺省 800 */
  readonly width?: number;
  /** 画布高度，缺省 600 */
  readonly height?: number;
  /** 设备像素比，缺省 1；导出 PNG 时通常用 `renderPng(bytes, { scale })` 而不是改它 */
  readonly dpr?: number;
}

export interface Sketch extends DrawingApi {
  /** 底层文档（多页、样式、导出等更细的操作从这里进） */
  readonly document: Document;
  /** 文档字节（`.dsg`），可直接 `writeFileSync` 落盘，或交给 `renderSvg` / `renderPng` */
  bytes(): Uint8Array;
  /** 当前页 SVG 文本；`background` 可铺底色 */
  svg(options?: RenderOptions): string;
}

const DEFAULT_WIDTH = 800;
const DEFAULT_HEIGHT = 600;

/**
 * 建一个无界面的画板，返回与浏览器 `sketchpad.*` 同名同义的作图函数。
 *
 * 坐标是文档的世界坐标；`width/height` 只决定导出画面的尺寸，不改变坐标本身。
 */
export function createSketch(options: SketchOptions = {}): Sketch {
  const width = positive(options.width) ?? DEFAULT_WIDTH;
  const height = positive(options.height) ?? DEFAULT_HEIGHT;
  const dpr = positive(options.dpr) ?? 1;
  const document = Document.blank({ size: { width, height }, dpr });

  const api = createDrawingApi({
    page: document.current,
    // 脚本里没有撤销这回事：直接执行，不建历史栈
    commit: (_plan, run) => run(),
    refresh: () => {}
  });

  return {
    ...api,
    document,
    bytes: () => write(document.toGsb(defaultMeta())),
    svg: (render: RenderOptions = {}) => {
      const frame = frameOf(document, render);
      return svgOf(frame.ops, { width: frame.widthPx, height: frame.heightPx, background: render.background });
    }
  };
}
