/**
 * 文本排版缓存（内部规范 7.3「文本排版结果必须缓存，按内容 + 字体 + 字号 + DPR 做 key」）。
 *
 * 为什么这一层必须存在：`ctx.measureText` 是同步但昂贵的调用，而**度量文本在拖动中每帧都变**
 * （长度从 3.45 变成 3.46 就是一串新文本）。没有缓存的话每帧要重新问浏览器几十次；
 * 有了缓存，同一帧里重复出现的字符串（网格数字标签、多个同值度量）只问一次。
 *
 * DPR 进 key 是**保守**而不是必需：Canvas 的 `measureText` 与 CTM 无关，同一串文本在 1× 与 2× 屏上
 * 量回的行盒本来就相同。留着这一维是因为注入的 `TextMeasurer` 有权按设备像素取整（Electron 里 dpr 常是
 * 1.5 这类非整数），换屏后那种实现给出的数会变；而 dpr 一变就整张作废（`setDevicePixelRatio`），
 * 旧条目永不再命中，留着只是白白占上限。
 *
 * 真正的度量由调用方注入（`TextMeasurer`）：Canvas 在 DOM 侧，本模块要能在无浏览器环境里
 * 被单测钉死，于是这里只写「切行、取最宽、算行高」这些与显示器无关的部分。
 */

import { FALLBACK_FONT, LINE_HEIGHT_RATIO, TEXT_FALLBACK_SIZE_PX, UNDERLINE_OFFSET_RATIO, UNDERLINE_WIDTH_RATIO } from './theme';

/** CSS 像素下的单行字形盒：宽度 + 基线上下各占多少 */
export interface GlyphBox {
  readonly widthPx: number;
  readonly ascentPx: number;
  readonly descentPx: number;
}

/**
 * 注入的度量函数。契约是「返回 CSS 像素」：Canvas 的 `measureText` 本来就不受 CTM 影响
 * （`canvas2d.makeCanvasMeasurer` 因此不除 dpr），换成别的后端时由它自己把设备像素折回来，
 * 于是排版代码与测试都不必知道屏幕上到底有几个物理像素。
 */
export type TextMeasurer = (content: string, font: string, sizePx: number) => GlyphBox;

/** 字体描述。`family` 为空串 = 未指定，由调用方按对象类型补默认（8.4 的 `font_name` 同一条口径） */
export interface TextStyle {
  readonly family: string;
  readonly sizePx: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
}

/** 排版结果：一行一个条目，坐标一律 CSS 像素 */
export interface TextLayout {
  readonly content: string;
  /** `fontCss` 的结果，进缓存 key，也直接给后端的 `ctx.font` */
  readonly font: string;
  readonly sizePx: number;
  readonly dpr: number;
  readonly lines: readonly string[];
  /** 与 lines 等长：多行居中时后端需要每行自己的宽度 */
  readonly lineWidths: readonly number[];
  readonly widthPx: number;
  readonly heightPx: number;
  readonly lineHeightPx: number;
  /** 首行基线到文本框顶 */
  readonly ascentPx: number;
  /** 末行基线到文本框底 */
  readonly descentPx: number;
  readonly underline: boolean;
}

/** Canvas2D 的 `ctx.font` 串。字号非法时退到兜底值，而不是让 `ctx.font` 静默保持上一次设置 */
export function fontCss(style: TextStyle, defaultFamily: string): string {
  const size = safePx(style.sizePx, TEXT_FALLBACK_SIZE_PX);
  const family = pickFamily(style.family, defaultFamily);
  return `${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}${size}px ${family}`;
}

export function pickFamily(family: string, defaultFamily: string): string {
  const f = defaultFamily.length > 0 ? defaultFamily : FALLBACK_FONT;
  return family.length > 0 ? family : f;
}

/** 下划线要自己画（Canvas 没有 underline 属性）。这里只出几何，颜色与线宽由显示层决定 */
export function underlineOffsetPx(sizePx: number): number {
  return safePx(sizePx, TEXT_FALLBACK_SIZE_PX) * UNDERLINE_OFFSET_RATIO;
}

export function underlineWidthPx(sizePx: number): number {
  return Math.max(1, safePx(sizePx, TEXT_FALLBACK_SIZE_PX) * UNDERLINE_WIDTH_RATIO);
}

/**
 * 有上限的排版缓存。上限是必需的而不是优化：拖动中度量文本每帧换一个值，
 * 不设上限的 Map 就是一次长会话里唯一稳定增长的那块内存。淘汰用 FIFO——
 * 命中的是「同一帧内的重复字符串」，与保留多久无关，所以更聪明的策略在这里没有收益。
 */
export class TextCache {
  private readonly entries = new Map<string, TextLayout>();

  /**
   * @param maxEntries 超过这个数就丢掉最早的一条。默认值按「一屏文本对象的数量级」给：
   * 600 条足够覆盖一整页的标签 + 度量 + 网格数字，又让最坏情况的内存以几十 KB 计。
   */
  constructor(
    private readonly measure: TextMeasurer,
    private dpr = 1,
    private readonly maxEntries = 600
  ) {}

  get devicePixelRatio(): number {
    return this.dpr;
  }

  /** 窗口被拖到另一块屏上时调用；dpr 变了就整张作废（旧条目永远命不中） */
  setDevicePixelRatio(dpr: number): void {
    const next = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    if (next === this.dpr) return;
    this.dpr = next;
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }

  layout(content: string, style: TextStyle, defaultFamily = ''): TextLayout {
    const font = fontCss(style, defaultFamily);
    const size = safePx(style.sizePx, TEXT_FALLBACK_SIZE_PX);
    const key = `${this.dpr}\u0000${font}\u0000${content}`;
    const hit = this.entries.get(key);
    if (hit !== undefined) return hit;
    const built = this.typeset(content, font, size, style);
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
    this.entries.set(key, built);
    return built;
  }

  private typeset(content: string, font: string, size: number, style: TextStyle): TextLayout {
    const lines = content.split('\n');
    const lineWidths: number[] = [];
    let ascent = 0;
    let descent = 0;
    for (const line of lines) {
      const box = this.measure(line, font, size);
      lineWidths.push(Math.max(0, box.widthPx));
      ascent = Math.max(ascent, box.ascentPx);
      descent = Math.max(descent, box.descentPx);
    }
    const lineHeight = size * LINE_HEIGHT_RATIO;
    return {
      content,
      font,
      sizePx: size,
      dpr: this.dpr,
      lines,
      lineWidths,
      widthPx: Math.max(...lineWidths, 0),
      heightPx: lines.length * lineHeight,
      lineHeightPx: lineHeight,
      ascentPx: ascent,
      descentPx: descent,
      underline: style.underline
    };
  }
}

function safePx(v: number, fallback: number): number {
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

/**
 * 无浏览器时的文本度量替身：全角字符按 1em、其余按 0.55em 估宽，行盒按 0.8 / 0.2 em。
 * SVG 里文字最终由浏览器用自己的字体排，这份估值只影响对齐与换行后的外框，不影响字形。
 *
 * 放在本文件而不是 `index.ts`：Node 作图 API（`src/sketch.ts`）与渲染入口都要用它，
 * 两边都从 `render/text` 取，才不会有第二份估值。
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
