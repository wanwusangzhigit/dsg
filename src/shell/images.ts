/**
 * 位图缓存（M8 的 IMAGE / SVG_IMAGE 通道）。
 *
 * 求值器是同步的，而浏览器解码 SVG/PNG 是异步的，于是把「解码」单独放在这里：
 * 显示列表只带 data URL，`canvas2d` 通过 `imageOf()` 取图；第一帧拿不到就跳过，
 * 解码完成后通过 `setImageLoadListener` 注册的回调让外壳重画一次。
 *
 * PNG 导出重放的是同一份 `DrawOp[]`，因此自动吃到同一张图；
 * SVG 导出不经过这里——它直接把 data URL 写进 `<image href>`，不需要解码。
 */

const decoded = new Map<string, HTMLImageElement>();
const loading = new Map<string, Promise<boolean>>();
let onLoaded: (() => void) | null = null;

/** 外壳注册「有新图解码完成」的回调；同一时刻只有一个画板，因此只留一个槽 */
export function setImageLoadListener(fn: (() => void) | null): void {
  onLoaded = fn;
}

function load(src: string): Promise<boolean> {
  const ready = decoded.get(src);
  if (ready !== undefined) return Promise.resolve(true);
  const pending = loading.get(src);
  if (pending !== undefined) return pending;

  const task = new Promise<boolean>((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      decoded.set(src, img);
      loading.delete(src);
      resolve(true);
      onLoaded?.();
    };
    img.onerror = () => {
      loading.delete(src);
      resolve(false);
    };
    img.src = src;
  });
  loading.set(src, task);
  return task;
}

/** 提前解码：代码 API 插入时先等它完成，避免第一帧空着 */
export function preloadImage(src: string): Promise<boolean> {
  return load(src);
}

/** 画布取图；未解码时启动一次加载并返回 null（解码完成后回调会重画） */
export function imageOf(src: string): CanvasImageSource | null {
  const img = decoded.get(src);
  if (img !== undefined) return img;
  void load(src);
  return null;
}
