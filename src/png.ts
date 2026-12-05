/**
 * PNG 后端（node 专用子路径 `dsg-sketchpad/png`）。
 *
 * 为什么不在根入口导出：它依赖可选原生包 `@napi-rs/canvas`。只要不 import 本文件，
 * 根入口仍是零依赖、浏览器也能 bundle；需要位图时再走这一条。
 *
 * 绘制不是第二套实现：`executeDrawOps` 吃的是和画布、SVG 完全相同的一份 `DrawOp[]`，
 * 文本度量也来自同一个 `makeCanvasMeasurer`（只是这里的 canvas 是 Skia 而不是浏览器）。
 */

import { createCanvas } from '@napi-rs/canvas';
import { executeDrawOps, makeCanvasMeasurer } from './render/canvas2d';
import { frameOf, loadDocument, type RenderOptions } from './index';

export interface PngOptions extends RenderOptions {
  /** 分辨率倍率：1 = CSS 像素，2 = 两倍图。非法值退到 1 */
  readonly scale?: number;
}

/**
 * `.gsb` 字节 → PNG 字节。
 *
 * 先按页面尺寸建 Skia 画布，再把同一个 `ctx` 同时当作度量器与绘制目标：
 * 于是「排版时量的宽度」与「落笔时的字形」出自同一套字体栈，不会像估宽那样在居中对齐时偏半格。
 */
export function renderPng(bytes: Uint8Array, options: PngOptions = {}): Uint8Array {
  const { doc } = loadDocument(bytes);
  const pages = doc.pages();
  const wanted = options.page ?? 1;
  const raw = Number.isFinite(wanted) ? Math.trunc(wanted) : 1;
  const at = Math.min(Math.max(raw, 1), pages.length) - 1;
  const page = pages[at]!;

  const width = positive(options.width) ?? page.viewport.size.width;
  const height = positive(options.height) ?? page.viewport.size.height;
  const scale = positive(options.scale) ?? 1;

  const canvas = createCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('这个平台拿不到 2D 上下文，PNG 编码没法进行');

  const frame = frameOf(doc, { ...options, width, height, measurer: makeCanvasMeasurer(ctx) });
  executeDrawOps(ctx, frame.ops, { dpr: scale, widthPx: width, heightPx: height });
  return new Uint8Array(canvas.toBuffer('image/png'));
}

function positive(v: number | undefined): number | undefined {
  return v !== undefined && Number.isFinite(v) && v > 0 ? v : undefined;
}
