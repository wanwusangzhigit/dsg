/**
 * KaTeX 的按需加载（只在「文字里有公式」时发生）。
 *
 * 项目本身零运行时依赖：KaTeX 的产物放在 `web/vendor/katex/`，构建时原样带进 `dist-web`，
 * 运行时不连外网。这里做三件事：
 *  1. **按需**——第一次真的出现公式才注入 `<script>` / `<link>`，纯文字对话框不付这份流量；
 *  2. **缓存**——加载 Promise 只创建一次，之后所有对话框共用同一份模块；脚本/CSS/字体
 *     再交给浏览器 HTTP 缓存，第二次打开是零请求；
 *  3. **可失败**——文件缺失或被离线策略挡住时返回 `null`，预览退回内置 Unicode 折行，
 *     不会因为一个排版引擎把整张对话框卡死。
 *
 * 只声明用到的那一小块 KaTeX 接口，不引它的 `.d.ts`，主项目依旧不依赖 npm 包。
 */

export interface KatexLike {
  renderToString(tex: string, options?: Record<string, unknown>): string;
}

const BASE = '/web/vendor/katex/';

let loading: Promise<KatexLike | null> | null = null;
let status: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';

export function katexStatus(): 'idle' | 'loading' | 'ready' | 'failed' {
  return status;
}

/** 第一次调用注入资源；之后（包括失败）都复用同一个 Promise */
export function ensureKatex(): Promise<KatexLike | null> {
  if (loading !== null) return loading;
  status = 'loading';
  loading = new Promise<KatexLike | null>((resolve) => {
    const existing = (window as unknown as { katex?: KatexLike }).katex;
    if (existing !== undefined) {
      status = 'ready';
      resolve(existing);
      return;
    }
    if (typeof document === 'undefined') {
      status = 'failed';
      resolve(null);
      return;
    }
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `${BASE}katex.min.css`;
    document.head.appendChild(link);

    const script = document.createElement('script');
    script.src = `${BASE}katex.min.js`;
    script.async = true;
    script.onload = () => {
      const katex = (window as unknown as { katex?: KatexLike }).katex;
      status = katex === undefined ? 'failed' : 'ready';
      resolve(katex ?? null);
    };
    script.onerror = () => {
      status = 'failed';
      resolve(null);
    };
    document.head.appendChild(script);
  });
  return loading;
}
