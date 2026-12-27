/**
 * npm 包入口：把「一份 `.gsb` 字节 → 一帧显示列表 / 一张 SVG」这条路公开出去，
 * 并给出无浏览器的作图入口 `createSketch()`（见 `src/sketch.ts`）。
 *
 * 与 Web 外壳走的是同一条渲染管线（`io/gsb/doc.read()` → `Document.fromGsb()` →
 * `render/frame.frameOf()` → `render/svg.svgOf()`），不另造一套导出实现。
 * 因此这里**不引入任何 DOM**：主 `tsconfig.json` 的纯度守卫同样管着本文件，
 * 于是它在 node 里能跑、在浏览器 bundle 里也能跑。
 *
 * 文本度量在无浏览器时没有 `measureText`，`approximateTextMeasurer()` 给一份按字宽估的替身；
 * 需要像素级排版时把 `measurer` 传进来（CLI 的 PNG 后端就是这么做的）。
 */

import { Document, type Assembled } from './document/document';
import { read, write } from './io/gsb/doc';
import { buildDisplayList } from './render/display';
import { frameOf, type RenderFrame, type RenderOptions } from './render/frame';
import { svgOf as svgOfOps } from './render/svg';
import { TextCache } from './render/text';

export { Document, read, write, buildDisplayList, TextCache, frameOf };
export { svgOfOps as svgOf };
export { approximateTextMeasurer } from './render/text';
export { createSketch, type Sketch, type SketchOptions } from './sketch';
export { executeDrawOps, makeCanvasMeasurer } from './render/canvas2d';
export type { Assembled } from './document/document';
export type { ReadFile } from './io/gsb/doc';
export type { DrawOp } from './render/display';
export type { TextMeasurer, GlyphBox } from './render/text';
export type { RenderFrame, RenderOptions } from './render/frame';

/** `.gsb` 字节 → 文档；打不开时抛 `Error`，`message` 里带格式层给出的原因 */
export function loadDocument(bytes: Uint8Array): Assembled {
  const parsed = read(bytes);
  if (!parsed.ok) throw new Error(`打不开 .dsg：${parsed.error.reason}`);
  return Document.fromGsb(parsed.value.doc);
}

/** `.gsb` 字节 → 显示列表（一次调用完成解析与摊平） */
export function renderFrame(bytes: Uint8Array, options: RenderOptions = {}): RenderFrame {
  return frameOf(loadDocument(bytes).doc, options);
}

/** `.gsb` 字节 → SVG 文本。与「文件 › 导出图片 › SVG」共用 `render/svg.ts` */
export function renderSvg(bytes: Uint8Array, options: RenderOptions = {}): string {
  const frame = renderFrame(bytes, options);
  return svgOfOps(frame.ops, { width: frame.widthPx, height: frame.heightPx, background: options.background });
}
