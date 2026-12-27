/**
 * 文档 → 一页的显示列表（4.x 的渲染入口）。
 *
 * 单独成文件是为了让「Node 作图 API」（`src/sketch.ts`）与「.gsb 渲染入口」（`src/index.ts`）
 * 共用同一条摊平路径：两边各自拼一份 `buildDisplayList` 就会在字号、网格、坐标系上长出第二套口径。
 * 本文件不碰 DOM。
 */

import type { Document } from '../document/document';
import { buildDisplayList, type DrawOp } from './display';
import { TextCache, approximateTextMeasurer, type TextMeasurer } from './text';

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

/** 有限正数才算覆盖值；0、负数、NaN 一律当作「没传」 */
export function positive(v: number | undefined): number | undefined {
  return v !== undefined && Number.isFinite(v) && v > 0 ? v : undefined;
}
