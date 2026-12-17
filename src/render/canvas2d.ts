/**
 * Canvas2D 执行器（内部规范 7.2 的「渲染管线」末端，M4-D）。
 *
 * **它不认识几何，也不认识视口**：输入是 `display.ts` 摊平好的 `DrawOp[]`，坐标已经是 CSS 像素。
 * 显示判定（画什么、什么颜色、哪一层）全部留在 `display.ts`，这里只负责「按数组序执行一遍」——
 * 于是同一份显示列表可以喂给 SVG / PDF 导出（M5），而后端换实现不会改变任何显示口径（第 9 节 #63）。
 *
 * **本模块不 import DOM**：`CanvasTarget` 是 `CanvasRenderingContext2D` 的结构化子集，真实的 2D 上下文
 * 天然满足它（`fillStyle` / `strokeStyle` 声明成 `unknown` 是因为真实类型是 `string | CanvasGradient | CanvasPattern`，
 * 而这里只写不读）。于是这条执行路径能在 node 环境里用一个录制桩钉死（3.1 的反向要求：渲染层的数学
 * 也要能在没有渲染器的时候验证），也不需要 `@types/node` 或 DOM lib 进入主 tsconfig 的纯度守卫。
 *
 * **DPR 只有一个出场处**：`setTransform(dpr, 0, 0, dpr, 0, 0)`。之后路径、线宽、虚线图案、字号
 * 全部按 CSS 像素写，缩放交给变换——不在每条指令上乘 dpr，那种写法漏一处就是高倍屏上的错位。
 */

import type { DrawOp, PathSeg, TextAlign } from './display';
import type { TextLayout, TextMeasurer } from './text';
import {
  HAIRLINE_PX,
  TEXT_ASCENT_RATIO,
  TEXT_DESCENT_RATIO,
} from './theme';

/**
 * `CanvasRenderingContext2D` 中被执行器用到的那一小块。
 * 方法（而不是函数属性）声明是刻意的：方法参数按双变规则检查，`setLineDash(readonly number[])`
 * 才能容纳真实签名里的 `number[]`。
 */
export interface CanvasTarget {
  fillStyle: unknown;
  strokeStyle: unknown;
  globalAlpha: number;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  font: string;
  textAlign: string;
  textBaseline: string;
  save(): void;
  restore(): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  arc(cx: number, cy: number, r: number, a0: number, a1: number, ccw?: boolean): void;
  fill(): void;
  stroke(): void;
  fillText(text: string, x: number, y: number): void;
  setLineDash(segments: readonly number[]): void;
  measureText(text: string): TextMetricsLike;
}

/** `TextMetrics` 里度量用得上的几项；后四项在旧实现上可能缺（声明成可选，取值时逐条兜底） */
export interface TextMetricsLike {
  readonly width: number;
  readonly actualBoundingBoxAscent?: number;
  readonly actualBoundingBoxDescent?: number;
  readonly fontBoundingBoxAscent?: number;
  readonly fontBoundingBoxDescent?: number;
}

export interface RenderOptions {
  /** 设备像素 / CSS 像素之比。非法值退到 1 而不是让变换坏掉 */
  readonly dpr: number;
  /** 画布的 CSS 尺寸：`clearRect` 的范围，与 `viewport.size` 同值 */
  readonly widthPx: number;
  readonly heightPx: number;
  /** 图片解码缓存由外壳注入（render 层不碰 DOM）；不传 = 这一帧跳过图片指令 */
  readonly imageOf?: (src: string) => unknown | null;
}

const NO_DASH: readonly number[] = [];

/**
 * 执行一整帧。数组序就是绘制序（`display.ts` 已按 7.2 的图层摊平），所以这里不排序、不分层，
 * 也不 `save`/`restore`：每条指令都把自己那一组的样式写全，状态因此不可能从上一条指令漏过来。
 */
export function executeDrawOps(ctx: CanvasTarget, ops: readonly DrawOp[], opts: RenderOptions): void {
  const dpr = Number.isFinite(opts.dpr) && opts.dpr > 0 ? opts.dpr : 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, opts.widthPx, opts.heightPx);
  for (const op of ops) executeOp(ctx, op, opts);
}

function executeOp(ctx: CanvasTarget, op: DrawOp, opts: RenderOptions): void {
  switch (op.op) {
    case 'fill': {
      if (op.path.length === 0) return;
      tracePath(ctx, op.path);
      ctx.globalAlpha = safeAlpha(op.alpha);
      ctx.fillStyle = op.colorCss;
      ctx.fill();
      return;
    }
    case 'stroke': {
      if (op.path.length === 0) return;
      const dash = op.style.dash ?? NO_DASH;
      tracePath(ctx, op.path);
      ctx.globalAlpha = safeAlpha(op.style.alpha);
      ctx.strokeStyle = op.style.colorCss;
      ctx.lineWidth = safeWidth(op.style.widthPx);
      // 实线用圆头（相邻子路径之间不留针尖缝），虚线必须平头：圆头会把点线的每一段撑成圆点，图案就不是 8.4 的那个数了
      ctx.lineCap = dash.length === 0 ? 'round' : 'butt';
      ctx.lineJoin = 'round';
      ctx.setLineDash(dash);
      ctx.stroke();
      return;
    }
    case 'text': {
      drawText(ctx, op.x, op.y, op.align, op.layout, op.colorCss, safeAlpha(op.alpha));
      return;
    }
    case 'image': {
      const img = opts.imageOf?.(op.src) ?? null;
      if (img === null) return;
      // CanvasTarget 刻意不含 drawImage（那是 DOM 的形状），这里按结构化最小接口转一次：
      // 录制桩在 node 里不会遇到 image 指令，真浏览器里 ctx 天然有这个成员
      const draw = (ctx as unknown as { drawImage(image: unknown, x: number, y: number, w: number, h: number): void }).drawImage;
      ctx.globalAlpha = safeAlpha(op.alpha);
      draw.call(ctx, img, op.x, op.y, op.width, op.height);
      return;
    }
  }
}

/**
 * 逐行 `fillText`。基线取 `y + ascentPx + i·lineHeightPx`：`TextLayout.y` 是**行盒上边**（裁决 #53），
 * 而 Canvas 的 `'top'` 基线量的是 em 盒上边，两者对不同字体会差几个像素，所以自己按度量出来的 ascent 落基线。
 * 对齐交给 `ctx.textAlign`：每行按**自己**的宽度对齐，与 `display.ts` 画下划线用的行宽是同一个数。
 */
function drawText(
  ctx: CanvasTarget,
  x: number,
  y: number,
  align: TextAlign,
  layout: TextLayout,
  colorCss: string,
  alpha: number
): void {
  if (layout.lines.length === 0 || !Number.isFinite(x) || !Number.isFinite(y)) return;
  ctx.globalAlpha = alpha;
  ctx.fillStyle = colorCss;
  ctx.font = layout.font;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  for (let i = 0; i < layout.lines.length; i++) {
    const line = layout.lines[i]!;
    if (line.length === 0) continue;
    ctx.fillText(line, x, y + layout.ascentPx + i * layout.lineHeightPx);
  }
}

/** 路径段 → Canvas 调用。非有限的数字一律跳过那一段，而不是让它污染整条子路径 */
function tracePath(ctx: CanvasTarget, path: readonly PathSeg[]): void {
  ctx.beginPath();
  for (const seg of path) {
    switch (seg.kind) {
      case 'move':
        if (isFinite2(seg.x, seg.y)) ctx.moveTo(seg.x, seg.y);
        break;
      case 'line':
        if (isFinite2(seg.x, seg.y)) ctx.lineTo(seg.x, seg.y);
        break;
      case 'close':
        ctx.closePath();
        break;
      case 'arc': {
        if (!isFinite2(seg.cx, seg.cy) || !Number.isFinite(seg.r) || !Number.isFinite(seg.a0) || !Number.isFinite(seg.a1)) break;
        // Canvas 对负半径**抛异常**（IndexSizeError）。显示列表里的半径来自 f32 字段（8.4），
        // 损坏文件给得出负数与 NaN，所以这里夹成 0：画不出圆，但不许崩掉整帧（第 12 章禁止事项 6）
        ctx.arc(seg.cx, seg.cy, Math.max(0, seg.r), seg.a0, seg.a1, seg.ccw);
        break;
      }
    }
  }
}

function isFinite2(a: number, b: number): boolean {
  return Number.isFinite(a) && Number.isFinite(b);
}

function safeAlpha(a: number): number {
  if (!Number.isFinite(a)) return 1;
  return Math.min(1, Math.max(0, a));
}

/**
 * `display.ts` 已经把非法线宽退到 `FALLBACK_LINE_WIDTH_PX`（#48），这里再夹一次是因为
 * Canvas 对 `lineWidth = 0 / 负数 / NaN` 的处理是**静默保持上一次设置**——那会让一条坏指令污染后续所有笔画。
 */
function safeWidth(w: number): number {
  return Number.isFinite(w) && w > 0 ? w : HAIRLINE_PX;
}

/**
 * 把真实的 2D 上下文包成 `TextCache` 要的度量函数。
 *
 * 返回 **CSS 像素**：`measureText` 不受 CTM 影响，它量的就是 `ctx.font` 里那个字号的排版本身，
 * 所以这里不除 dpr。行高用 `fontBoundingBox*`（字体盒）而不是 `actualBoundingBox*`（墨迹盒）：
 * 墨迹盒随具体字形变，同一列度量数字「12.34」与「1.00」会因为字形不同而上下抖动，而行盒必须是一个与内容无关的常数。
 * 设置 `ctx.font` 会污染绘制状态，但每条 `text` 指令落笔前都会重设自己的 `font`（见 `drawText`），所以无副作用。
 */
export function makeCanvasMeasurer(ctx: CanvasTarget): TextMeasurer {
  return (content, font, sizePx) => {
    ctx.font = font;
    const m = ctx.measureText(content);
    const ascent = positiveOr(m.fontBoundingBoxAscent, positiveOr(m.actualBoundingBoxAscent, sizePx * TEXT_ASCENT_RATIO));
    const descent = positiveOr(m.fontBoundingBoxDescent, positiveOr(m.actualBoundingBoxDescent, sizePx * TEXT_DESCENT_RATIO));
    const width = Number.isFinite(m.width) && m.width >= 0 ? m.width : 0;
    return { widthPx: width, ascentPx: ascent, descentPx: descent };
  };
}

function positiveOr(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isFinite(v) && v > 0 ? v : fallback;
}
