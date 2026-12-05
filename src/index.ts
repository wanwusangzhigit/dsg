/**
 * npm 包入口：把「一份 `.gsb` 字节 → 一帧显示列表 / 一张 SVG」这条路公开出去。
 *
 * 与 Web 外壳走的是同一条渲染管线（`io/gsb/doc.read()` → `Document.fromGsb()` →
 * `render/display.buildDisplayList()` → `render/svg.svgOf()`），不另造一套导出实现。
 * 因此这里**不引入任何 DOM**：主 `tsconfig.json` 的纯度守卫同样管着本文件，
 * 于是它在 node 里能跑、在浏览器 bundle 里也能跑。
 *
 * 文本度量在无浏览器时没有 `measureText`，`approximateTextMeasurer()` 给一份按字宽估的替身；
 * 需要像素级排版时把 `measurer` 传进来（CLI 的 PNG 后端就是这么做的）。
 */

import { Document, type Assembled } from './document/document';
import { read, write } from './io/gsb/doc';
import { buildDisplayList, type DrawOp } from './render/display';
import { svgOf as svgOfOps } from './render/svg';
import { TextCache, type TextMeasurer } from './render/text';

export { Document, read, write, buildDisplayList, TextCache };
export { svgOfOps as svgOf };
export { executeDrawOps, makeCanvasMeasurer } from './render/canvas2d';
export type { Assembled } from './document/document';
export type { ReadFile } from './io/gsb/doc';
export type { DrawOp } from './render/display';
export type { TextMeasurer, GlyphBox } from './render/text';

/** `renderSvg` / `renderFrame` 的公共选项。缺省值都取自文档自身（页面尺寸、第一页） */
export interface RenderOptions {
  /** 页号，**1 起算**；越界夹到第一页 / 最后一页 */
  readonly page?: number;
  /** 覆盖画布 CSS 宽度（不传 = 文档里那一页的尺寸） */
  readonly width?: number;
  /** 覆盖画布 CSS 高度 */
  readonly height?: number;
  /** 仅 SVG：铺在最底下的底色（不传 = 透明，与画布一致） */
  readonly background?: string;
  /** 文本度量；不传用 `approximateTextMeasurer()` */
  readonly measurer?: TextMeasurer;
}

/** 一页摊平后的可渲染内容：显示列表 + 它的 CSS 尺寸 */
export interface RenderFrame {
  readonly ops: readonly DrawOp[];
  readonly widthPx: number;
  readonly heightPx: number;
  /** 实际渲染的页序号，0 起算 */
  readonly pageIndex: number;
  readonly pageCount: number;
  readonly pageName: string;
}

/** `.gsb` 字节 → 文档；打不开时抛 `Error`，`message` 里带格式层给出的原因 */
export function loadDocument(bytes: Uint8Array): Assembled {
  const parsed = read(bytes);
  if (!parsed.ok) throw new Error(`打不开 .dsg：${parsed.error.reason}`);
  return Document.fromGsb(parsed.value.doc);
}

/** 文档 → 一页的显示列表。`doc.current` 会被切到所选页（与界面上「切页」同一条路） */
export function frameOf(doc: Document, options: RenderOptions = {}): RenderFrame {
  const pages = doc.pages();
  const wanted = options.page ?? 1;
  const raw = Number.isFinite(wanted) ? Math.trunc(wanted) : 1;
  const at = Math.min(Math.max(raw, 1), pages.length) - 1;
  const page = pages[at]!;
  doc.setCurrent(page.pageId);

  const vp = page.viewport;
  const width = positive(options.width) ?? vp.size.width;
  const height = positive(options.height) ?? vp.size.height;
  page.setViewportSize({ width, height }, vp.dpr);

  const text = new TextCache(options.measurer ?? approximateTextMeasurer(), vp.dpr);
  const cfg = page.config();
  const ops = buildDisplayList({
    vp: page.viewport,
    items: page.items(),
    text,
    docs: cfg.displayDocs,
    bgColor: cfg.bgColor,
    grid: cfg.grid,
    axes: cfg.axes,
    selection: null,
    hoverId: null,
    preview: null
  });
  return {
    ops,
    widthPx: width,
    heightPx: height,
    pageIndex: at,
    pageCount: pages.length,
    pageName: page.name
  };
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

/** 有限正数才算覆盖值；0、负数、NaN 一律当作「没传」 */
function positive(v: number | undefined): number | undefined {
  return v !== undefined && Number.isFinite(v) && v > 0 ? v : undefined;
}

/**
 * 无浏览器时的文本度量替身：全角字符按 1em、其余按 0.55em 估宽，行盒按 0.8 / 0.2 em。
 * SVG 里文字最终由浏览器用自己的字体排，这份估值只影响对齐与换行后的外框，不影响字形。
 */
export function approximateTextMeasurer(): TextMeasurer {
  return (content, _font, sizePx) => {
    let width = 0;
    for (const ch of content) {
      const cp = ch.codePointAt(0) ?? 0;
      width += cp >= 0x2e80 ? sizePx : sizePx * 0.55;
    }
    return { widthPx: width, ascentPx: sizePx * 0.8, descentPx: sizePx * 0.2 };
  };
}
