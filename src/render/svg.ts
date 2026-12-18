/**
 * SVG 导出后端（M6，2.17 的「SVG 矢量，保留对象结构」）。
 *
 * #63 预留的那句「M5 若要 SVG / PDF 导出复用同一份列表就是白拿」在这里兑现：它和 `canvas2d.ts`
 * 吃的是同一个 `readonly DrawOp[]`，**不认识几何、不认识视口**，只把已经摊平成 CSS 像素的指令翻成
 * SVG 元素。于是「点标记画成小圆、虚线用平头、弧取负角」这些显示口径仍然只住在 `display.ts` 一处，
 * 加一个后端不会长出第二份账（#30 / #51 同一条纪律）。
 *
 * 纯度：本文件归主 `tsconfig.json`（`lib` 只有 `ES2022`、`exclude: src/shell`），连 `document`
 * 这个名字都写不出来，输出只是一个字符串——node 里能逐字符断言，浏览器里只需把它交给 Blob。
 * 字符串全部经 XML 转义：标签与颜色来自文档内容，不转义就是一条通往 SVG 的注入口。
 */

import type { DrawLayer, DrawOp, PathSeg, TextAlign } from './display';

export interface SvgOptions {
  /** 画布的 CSS 尺寸，与 `viewport.size` 同值 */
  readonly width: number;
  readonly height: number;
  /** 背景色（CSS 颜色串）。不传 = 透明，与画布一致 */
  readonly background?: string;
}

const TWO_PI = 2 * Math.PI;

/** Canvas 对 0 / 负 / NaN 线宽会静默保持上一次设置，这里退到 1px 的细线（与 `canvas2d.ts` 的 HAIRLINE 同一条自卫） */
const HAIRLINE_PX = 1;

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** 数字统一成有限小数。NaN / Infinity 绝不许进 `d`（一条坏指令会污染整条路径） */
function n(x: number): string {
  const v = Math.round(x * 1e6) / 1e6;
  return Object.is(v, -0) ? '0' : String(v);
}

function finite(x: number): boolean {
  return Number.isFinite(x);
}

function clamp01(a: number): number {
  if (!finite(a)) return 1;
  return Math.min(1, Math.max(0, a));
}

type ArcSeg = Extract<PathSeg, { readonly kind: 'arc' }>;

/**
 * Canvas 的 `arc(cx,cy,r,a0,a1,ccw)` → SVG 的 `A`。三处要对齐：
 * ① Canvas 会**隐式**从当前点连到弧起点，所以先补一段 `L` 到 P0；
 * ② 屏幕 y 向下，Canvas `ccw=false`（角度增）正是 SVG 的正角方向，故 `sweep=1`；
 * ③ 整圆（|a1−a0| ≥ 2π）起点与终点重合，一条 `A` 画不出来，拆成两个半圆。
 * 半径取自 f32 字段（8.4），损坏文件给得出负数与 NaN：夹成 0 或整段跳过，与 `canvas2d.ts` 一致。
 */
function arcParts(seg: ArcSeg): readonly string[] {
  const r = Math.max(0, seg.r);
  if (!finite(seg.cx) || !finite(seg.cy) || !finite(r) || !finite(seg.a0) || !finite(seg.a1) || r === 0) return [];
  const { cx, cy, a0, a1, ccw } = seg;
  const sweep = ccw ? 0 : 1;
  const raw = ccw ? a0 - a1 : a1 - a0;
  const full = Math.abs(raw) >= TWO_PI - 1e-9;
  const delta = full ? TWO_PI : ((raw % TWO_PI) + TWO_PI) % TWO_PI;
  const p0x = cx + r * Math.cos(a0);
  const p0y = cy + r * Math.sin(a0);
  const start = `L ${n(p0x)} ${n(p0y)}`;
  const rr = `${n(r)} ${n(r)} 0`;
  if (full) {
    const am = a0 + (ccw ? -Math.PI : Math.PI);
    const pmx = cx + r * Math.cos(am);
    const pmy = cy + r * Math.sin(am);
    return [
      start,
      `A ${rr} 0 ${sweep} ${n(pmx)} ${n(pmy)}`,
      `A ${rr} 0 ${sweep} ${n(p0x)} ${n(p0y)}`
    ];
  }
  const large = delta > Math.PI ? 1 : 0;
  return [start, `A ${rr} ${large} ${sweep} ${n(cx + r * Math.cos(a1))} ${n(cy + r * Math.sin(a1))}`];
}

function pathData(path: readonly PathSeg[]): string {
  const out: string[] = [];
  for (const seg of path) {
    switch (seg.kind) {
      case 'move':
        if (finite(seg.x) && finite(seg.y)) out.push(`M ${n(seg.x)} ${n(seg.y)}`);
        break;
      case 'line':
        if (finite(seg.x) && finite(seg.y)) out.push(`L ${n(seg.x)} ${n(seg.y)}`);
        break;
      case 'close':
        out.push('Z');
        break;
      case 'arc':
        out.push(...arcParts(seg));
        break;
    }
  }
  return out.join(' ');
}

function anchorOf(align: TextAlign): string {
  if (align === 'center') return 'middle';
  if (align === 'right') return 'end';
  return 'start';
}

function opElement(op: DrawOp): string | null {
  switch (op.op) {
    case 'fill': {
      if (op.path.length === 0) return null;
      const d = pathData(op.path);
      if (d.length === 0) return null;
      return `<path data-op="fill" d="${d}" fill="${esc(op.colorCss)}" fill-opacity="${n(clamp01(op.alpha))}" fill-rule="nonzero"/>`;
    }
    case 'stroke': {
      if (op.path.length === 0) return null;
      const d = pathData(op.path);
      if (d.length === 0) return null;
      const dash = op.style.dash;
      const hasDash = dash !== null && dash.length > 0;
      // 与 canvas2d.ts 同一条：实线用圆头（相邻子路径不留针尖缝），虚线必须平头
      const cap = hasDash ? 'butt' : 'round';
      const dashAttr = hasDash ? ` stroke-dasharray="${dash!.filter(finite).map(n).join(' ')}"` : '';
      const width = finite(op.style.widthPx) && op.style.widthPx > 0 ? op.style.widthPx : HAIRLINE_PX;
      return `<path data-op="stroke" d="${d}" fill="none" stroke="${esc(op.style.colorCss)}" stroke-width="${n(width)}" stroke-opacity="${n(clamp01(op.style.alpha))}" stroke-linecap="${cap}" stroke-linejoin="round"${dashAttr}/>`;
    }
    case 'text': {
      const l = op.layout;
      if (l.lines.length === 0 || !finite(op.x) || !finite(op.y)) return null;
      // 基线取 y + ascentPx + i·lineHeightPx，与 canvas2d.ts 的 drawText 逐字一致；
      // 空行也占一格行高（Canvas 的 for-i 只跳过绘制，不跳过 i）
      const spans = l.lines
        .map((line, i) =>
          line.length === 0
            ? ''
            : `<tspan x="${n(op.x)}" y="${n(op.y + l.ascentPx + i * l.lineHeightPx)}">${esc(line)}</tspan>`
        )
        .join('');
      if (spans.length === 0) return null;
      const deco = l.underline ? ' text-decoration="underline"' : '';
      return `<text data-op="text" fill="${esc(op.colorCss)}" fill-opacity="${n(clamp01(op.alpha))}" text-anchor="${anchorOf(op.align)}" style="font: ${esc(l.font)}"${deco}>${spans}</text>`;
    }
    case 'image': {
      if (![op.x, op.y, op.width, op.height].every(finite) || !(op.width > 0) || !(op.height > 0)) return null;
      // src 是 data URL：直接内嵌，导出文件不依赖任何外部资源；缩放口径与画布一致（铺满矩形）
      return `<image data-op="image" x="${n(op.x)}" y="${n(op.y)}" width="${n(op.width)}" height="${n(op.height)}" href="${esc(op.src)}" opacity="${n(clamp01(op.alpha))}" preserveAspectRatio="none"/>`;
    }
  }
}

/**
 * 把一帧摊平成 SVG 文档。按 `DrawLayer` 把连续的指令收进 `<g data-layer="…">`——
 * 2.17 要的「保留对象结构」不是给每个几何对象开一个元素（显示列表里已经没有对象边界了），
 * 而是保住**图层**这一层结构：导入矢量软件后仍能按图层选、按图层改颜色。
 */
export function svgOf(ops: readonly DrawOp[], opts: SvgOptions): string {
  const w = finite(opts.width) && opts.width > 0 ? opts.width : 1;
  const h = finite(opts.height) && opts.height > 0 ? opts.height : 1;
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n(w)}" height="${n(h)}" viewBox="0 0 ${n(w)} ${n(h)}">`
  ];
  if (opts.background !== undefined && opts.background.length > 0) {
    out.push(`<rect data-op="background" width="100%" height="100%" fill="${esc(opts.background)}"/>`);
  }
  let layer: DrawLayer | null = null;
  for (const op of ops) {
    if (op.layer !== layer) {
      if (layer !== null) out.push('</g>');
      out.push(`<g data-layer="${esc(op.layer)}">`);
      layer = op.layer;
    }
    const el = opElement(op);
    if (el !== null) out.push(el);
  }
  if (layer !== null) out.push('</g>');
  out.push('</svg>');
  return out.join('\n');
}
