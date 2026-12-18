/**
 * 对外代码 API：让「引入本网站的代码」的页面可以直接往画布插入 SVG / 图片。
 *
 * 两种接法：
 *   1. 同页脚本：`Sketchpad.insertSvg('<svg …>…</svg>', { width: 4 })`
 *   2. iframe 嵌入：父页 `iframe.contentWindow.postMessage({ type: 'sketchpad:insert-svg', svg }, '*')`
 *
 * 插入的是一个普通 IMAGE 文档对象（可选中、删除、保存、随 .gsb 往返），
 * 不是浮在画布上的 DOM 装饰，所以缩放、平移、导出都与其它对象同一套坐标。
 * SVG 走 data URL 交给 <img> 解码，脚本不会在页面里执行。
 */

import { ObjType } from '../core/objects/types';
import { screenToWorld } from '../render/viewport';
import type { App } from './app';

export interface InsertOptions {
  /** 世界坐标；缺省为当前视口中心 */
  readonly x?: number;
  readonly y?: number;
  /** 世界单位下的宽 / 高；只给宽度时按 SVG viewBox 比例算高度 */
  readonly width?: number;
  readonly height?: number;
}

export interface SketchpadApi {
  readonly version: string;
  /** 插入一段 SVG 源码，返回文档对象 id；失败返回 null */
  insertSvg(svg: string, options?: InsertOptions): number | null;
  /** 插入任意图片地址（data URL / http(s)） */
  insertImage(src: string, options?: InsertOptions): number | null;
  /** 外壳已就绪：本 API 挂载时就已经可用，回调只是统一写法 */
  ready(callback: () => void): void;
}

declare global {
  interface Window {
    Sketchpad: SketchpadApi;
  }
}

const DEFAULT_WIDTH_PX = 260;

/** SVG 的 viewBox 宽高比；没有 viewBox 时按正方形处理 */
function svgAspect(svg: string): number {
  const m = /viewBox\s*=\s*["']\s*[-+0-9.eE]+[\s,]+[-+0-9.eE]+[\s,]+([-+0-9.eE]+)[\s,]+([-+0-9.eE]+)\s*["']/.exec(svg);
  if (m === null) return 1;
  const w = Number(m[1]);
  const h = Number(m[2]);
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? w / h : 1;
}

function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function mountPublicApi(app: App): SketchpadApi {
  const insert = (src: string, options: InsertOptions = {}, aspect = 1): number | null => {
    if (src.length === 0) return null;
    const vp = app.page.viewport;
    const center = screenToWorld(vp, { x: vp.size.width / 2, y: vp.size.height / 2 });
    const width = options.width !== undefined && options.width > 0 ? options.width : DEFAULT_WIDTH_PX / vp.scale;
    const height = options.height !== undefined && options.height > 0 ? options.height : width / aspect;
    const made = app.page.add({
      type: ObjType.IMAGE,
      value: {
        src,
        center: { x: options.x ?? center.x, y: options.y ?? center.y },
        width,
        height
      }
    });
    if (!made.ok) return null;
    app.refresh();
    app.render();
    return made.id;
  };

  const api: SketchpadApi = {
    version: '1.0',
    insertSvg: (svg, options) => insert(svgToDataUrl(svg), options, svgAspect(svg)),
    insertImage: (src, options) => insert(src, options),
    ready: (callback) => {
      queueMicrotask(callback);
    }
  };

  // iframe 嵌入方的消息入口：只认白名单里的 type，图像内容永远走 data URL / 地址，不 eval
  window.addEventListener('message', (ev) => {
    const data: unknown = ev.data;
    if (data === null || typeof data !== 'object') return;
    const msg = data as { type?: unknown; svg?: unknown; src?: unknown; options?: unknown };
    const options = (msg.options ?? {}) as InsertOptions;
    let id: number | null = null;
    if (msg.type === 'sketchpad:insert-svg' && typeof msg.svg === 'string') id = api.insertSvg(msg.svg, options);
    else if (msg.type === 'sketchpad:insert-image' && typeof msg.src === 'string') id = api.insertImage(msg.src, options);
    else return;
    ev.source?.postMessage({ type: 'sketchpad:inserted', id }, { targetOrigin: '*' });
  });

  window.Sketchpad = api;
  return api;
}
