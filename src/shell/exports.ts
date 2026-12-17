/**
 * 写出侧的平台动作（M6）：`.gsb` 保存、SVG / PNG / PDF 导出、下载、复制为图片、读文件字节。
 *
 * 边界与 `prefs_store.ts` 同构（#86）：**编码全是纯函数或纯数据来源，本文件只负责把字节交给平台**。
 * - `.gsb` 字节来自 `io/gsb/doc.ts` 的 `write()`，SVG 字符串来自 `render/svg.ts` 的 `svgOf()`；
 * - 两者吃的分别是 `Document` 与那一帧的 `DrawOp[]`，与屏幕上画的是同一份数据，没有第二套真值；
 * - 平台分叉只在 `outputBytes()` / `pdfBytesOf()` 两处：`desktopBridge()` 非空时交给 preload 的
 *   原生保存对话框与 `printToPDF`，否则退回浏览器下载 / 明确说「当前平台不支持」。
 *   **打开**不分叉：`<input type="file">` 在 Chromium 与 Electron 里都弹系统对话框，见 `desktop.ts`。
 *
 * 本文件归 `tsconfig.web.json`（`lib` 含 DOM）；主 `tsconfig.json` 把它所在的 `src/shell` 排除在外。
 */

import { write } from '../io/gsb/doc';
import { defaultMeta } from '../io/gsb/model';
import { executeDrawOps } from '../render/canvas2d';
import { svgOf } from '../render/svg';
import type { Document } from '../document/document';
import type { DrawOp } from '../render/display';
import { desktopBridge } from './desktop';
import { imageOf } from './images';

/** 一帧的可导出内容：显示列表 + 它的 CSS 尺寸。坐标已经是 CSS 像素，后端不必再认识视口 */
export interface ExportFrame {
  readonly ops: readonly DrawOp[];
  readonly widthPx: number;
  readonly heightPx: number;
}

export interface DownloadRecord {
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
  /** 第几次下载。PNG 是异步编码，验收靠它等「这一笔」落地，而不是读到上一笔或 null */
  readonly seq: number;
}

/** 最近一次下载。验收装置从 `App.report()` 读它——headless 里没有「下载目录」可查，探针比钩 CDP 的下载事件稳 */
let last: DownloadRecord | null = null;
let seq = 0;

export function lastDownload(): DownloadRecord | null {
  return last;
}

/** 当前文档 → `.gsb` 字节。META 用默认值：创建/修改时间是推导值，不做第二份记录（FORMAT.md 第 2 节） */
export function gsbBytesOf(doc: Document): Uint8Array {
  return write(doc.toGsb(defaultMeta()));
}

/** 当前帧 → SVG 文本。`background` 不传 = 透明，与画布一致 */
export function svgTextOf(frame: ExportFrame, background?: string): string {
  return svgOf(frame.ops, { width: frame.widthPx, height: frame.heightPx, background });
}

export function encodeUtf8(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

/** 从 `Uint8Array` 造 Blob。拷贝一次是为了拿到确定是 `ArrayBuffer` 的底层缓冲，不受 SharedArrayBuffer 影响 */
function blobOf(bytes: Uint8Array, mime: string): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy], { type: mime });
}

/**
 * 当前帧 → PNG 字节，`scale` 是 2.17 要的「分辨率倍率」。
 * 做法是离屏 canvas 上重放**同一份 `DrawOp[]`**：`executeDrawOps` 用 `setTransform(dpr, …)` 把 CSS
 * 坐标整体放大，所以把 `scale` 当 dpr 传进去就得到 scale 倍分辨率，不必自己缩放路径（那会长出第二套坐标口径）。
 */
export async function pngBytesOf(frame: ExportFrame, scale: number): Promise<Uint8Array> {
  const s = Number.isFinite(scale) && scale > 0 ? Math.min(Math.max(scale, 0.25), 8) : 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(frame.widthPx * s));
  canvas.height = Math.max(1, Math.round(frame.heightPx * s));
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('拿不到 2D 上下文，PNG 导出没法进行');
  executeDrawOps(ctx, frame.ops, { dpr: s, widthPx: frame.widthPx, heightPx: frame.heightPx, imageOf });
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (blob === null) throw new Error('浏览器没能编码出 PNG');
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * 输出一份字节：Electron 走原生保存对话框写盘，浏览器走 `<a download>`。
 * 返回 `false` = 用户取消了，对话框据此不谎报「已导出」（4.3）。
 * `lastDownload` 两路都记：headless 没有下载目录，验收从 `App.report()` 读它。
 */
export async function outputBytes(name: string, mime: string, bytes: Uint8Array): Promise<boolean> {
  last = { name, mime, bytes, seq: ++seq };
  const bridge = desktopBridge();
  if (bridge !== null) return bridge.saveFile(name, bytes);
  browserDownload(name, mime, bytes);
  return true;
}

/** 触发一次浏览器下载。Chrome 在 `a.click()` 之后才真正取 Blob，URL 不能立刻 revoke */
function browserDownload(name: string, mime: string, bytes: Uint8Array): void {
  const url = URL.createObjectURL(blobOf(bytes, mime));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** `<input type="file">` 选中的一个 File → 字节。浏览器与 Electron 共用这一个 DOM 入口 */
export async function readGsbFile(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

/** 2.17 的 PDF：只有 Electron 有 `webContents.printToPDF`；浏览器返回 null，界面据此不摆一个死按钮 */
export async function pdfBytesOf(): Promise<Uint8Array | null> {
  const bridge = desktopBridge();
  return bridge === null ? null : bridge.printToPdf();
}

/**
 * 复制为图片（2.12 第六项 / #110）：把 PNG 字节写进系统剪贴板。
 * 返回 `false` 表示浏览器没给权限或没有 `ClipboardItem`——这不是错误，对话框据此说一句「请用导出图片」，
 * 而不是静默什么都不做（4.3）。与「文件 › 导出图片」共用同一个 `pngBytesOf`，没有第二个编码器。
 */
export async function copyPng(bytes: Uint8Array): Promise<boolean> {
  if (typeof ClipboardItem === 'undefined' || navigator.clipboard?.write === undefined) return false;
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobOf(bytes, 'image/png') })]);
    return true;
  } catch {
    return false;
  }
}
