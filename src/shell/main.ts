/**
 * 外壳的装配点（M4-G-2）：取 DOM、读偏好与 URL 参数、起 app、挂分隔条，并把 `window.__app` 交给验证脚本。
 *
 * 只有这一个文件做全局 DOM 查找、偏好落盘的接线与 URL 解析；`app.ts` 收的是已经查好的节点。
 * 于是「页面长什么样」与「事件怎么处理」分开——换布局（4.5 的那张参考图改动）只动 html/css 与这里。
 *
 * `window.__app` 不是产品功能，是验收装置：`tools/shot.mjs` 用 headless Chrome 驱动它，
 * 截图核对第 11 节的验收 1（中位三角形实时跟随）与验收 2（两圆分离→降级→拖回精确恢复），
 * 并按 14 章核对面板与对话框真的画出来了。场景的**变化**走真实 pointer 事件（`dragWorld` 派发的是 DOM 事件），
 * 所以这里验的是整条链。
 */

import { App, type ShellDom } from './app';
import { browserStorage, loadPrefs, savePrefs } from './prefs_store';
import { desktopBridge, type DesktopBridge } from './desktop';
import { SCENARIOS, type Scenario } from './scenarios';
import { toolOrThrow, TOOL_BY_ID } from '../interaction/tools';
import type { Tool } from '../interaction/tool';

/** 浏览器控制台与验证脚本看到的形状 */
export interface AppWindow {
  readonly app: App;
  readonly names: readonly string[];
  /** 重建这一页并装配场景（不跑任何步骤） */
  load(name: string): Record<string, unknown>;
  /** 在当前场景上跑第 n 步（1 起），返回本步之后的报告 */
  runStep(name: string, n: number): Record<string, unknown>;
  /** 一步到位：装配 + 连跑到 step，并等真正画完 */
  scenario(name: string, step: number): Promise<Record<string, unknown>>;
}

/** 页面上的节点按 id 取齐。名字是 `web/index.html` 与这里的一份契约，改一边必须改另一边 */
function shellDom(): ShellDom {
  return {
    root: mustGet<HTMLElement>('app'),
    menubar: mustGet<HTMLElement>('menubar'),
    tabs: mustGet<HTMLElement>('tabbar'),
    rail: mustGet<HTMLElement>('rail'),
    palette: mustGet<HTMLElement>('palette'),
    props: mustGet<HTMLElement>('props'),
    objects: mustGet<HTMLElement>('objects'),
    strip: mustGet<HTMLElement>('strip'),
    meter: mustGet<HTMLElement>('meter'),
    pop: mustGet<HTMLElement>('pop'),
    canvas: mustGet<HTMLCanvasElement>('board'),
    status: mustGet<HTMLElement>('status'),
    error: mustGet<HTMLElement>('error'),
    notice: mustGet<HTMLElement>('notice'),
    dialogs: mustGet<HTMLElement>('dialogs')
  };
}

export function boot(): AppWindow {
  // 未捕获错误收集：白屏也能截出一张「看起来正常」的图，所以验证脚本必须能读到页内异常。
  // 这是验收装置的一部分，不是产品行为——产品路径上内核与渲染层都不抛（第 12 章）
  const errors: string[] = [];
  Object.assign(window, { __errors: errors });
  window.addEventListener('error', (e) => errors.push(String(e.message)));
  window.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));

  const params = new URLSearchParams(window.location.search);
  // 偏好（4.2）在这里读，不在 `App` 里读：`App` 因此能不带「存储在哪」的知识被 Electron 复用。
  // Electron 里把载体换成 userData 下的 json，只需把 bridge 包成 `prefs_store.ts` 认识的形状——
  // 那份代码一行不改，正是 #86 说的边界。
  const desktop = desktopBridge();
  const store = params.get('prefs') === 'off' ? null : desktop !== null ? desktopPrefsStore(desktop) : browserStorage();
  const app = new App(shellDom(), {
    tool: toolFor(params.get('tool')),
    prefs: loadPrefs(store),
    persistPrefs: (prefs) => savePrefs(store, prefs)
  });
  wireDividers(app);

  let current: Scenario | null = null;

  const api: AppWindow = {
    app,
    names: [...SCENARIOS.keys()],
    load: (name) => {
      current = scenarioOf(name);
      app.resetPage();
      current.build(app);
      // 装配是直接写 `Page` 的（场景不模拟点击），面板不会自己知道对象多了十三个：
      // 先整本重投影，再同步画一帧，`report()` 里的 `layers` 才是刚画出去的那一帧
      app.refresh();
      app.render();
      return app.report();
    },
    runStep: (name, n) => {
      // 步骤必须知道自己属于哪个场景：验证脚本分次调用时，装配与步骤之间隔着页面跳转以外的全部状态
      const sc = current === null || name !== current.name ? scenarioOf(name) : current;
      const step = sc.steps[n - 1];
      if (step === undefined) throw new Error(`场景「${name}」没有第 ${n} 步`);
      if (current !== sc) {
        current = sc;
        app.resetPage();
        sc.build(app);
      }
      step(app);
      app.refresh();
      app.render();
      return app.report();
    },
    scenario: async (name, step) => {
      api.load(name);
      for (let i = 1; i <= step; i++) api.runStep(name, i);
      await app.flushed();
      return app.report();
    }
  };
  Object.assign(window, { __app: api });

  const want = params.get('scenario');
  if (want !== null) void api.scenario(want, Number(params.get('step') ?? '0'));
  app.render();
  return api;
}

function scenarioOf(name: string): Scenario {
  const sc = SCENARIOS.get(name);
  if (sc === undefined) throw new Error(`没有场景「${name}」，可选：${[...SCENARIOS.keys()].join('、')}`);
  return sc;
}

/** URL 里的工具名写错不该白屏：退回选择工具 */
function toolFor(id: string | null): Tool {
  return (id === null ? undefined : TOOL_BY_ID.get(id)) ?? toolOrThrow('select');
}

/** `prefs_store.ts` 只认 `getItem` / `setItem`；这份 shim 把 Electron 的 userData 偏好塞进同一个形状 */
function desktopPrefsStore(d: DesktopBridge): Pick<Storage, 'getItem' | 'setItem'> {
  return {
    getItem: () => d.loadPrefs(),
    setItem: (_key, value) => d.savePrefs(value)
  };
}

/**
 * 分隔条（4.2 的「面板位置 / 尺寸可改」）。这里只做三件事：认出哪一条、把 clientX/clientY 交给
 * `Chrome` 的三个方法、把松手那一下变成一次偏好写入。尺寸范围与落盘都不在这里——那是 `ui/prefs.ts` 的账。
 *
 * 条上的 `data-resize` 是面板 id、`data-axis` 是拉宽还是拉高：加一条分隔条只需在 html 里写这两个属性。
 */
function wireDividers(app: App): void {
  document.querySelectorAll<HTMLElement>('[data-resize]').forEach((bar) => {
    const panel = bar.dataset['resize'];
    const axis = bar.dataset['axis'] === 'y' ? 'y' : 'x';
    if (panel !== 'tools' && panel !== 'properties' && panel !== 'objects') return;
    let dragging = false;
    const px = (e: PointerEvent): number => (axis === 'x' ? e.clientX : e.clientY);
    bar.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      dragging = true;
      try {
        bar.setPointerCapture(e.pointerId);
      } catch {
        /* 合成事件没有真实的 pointerId：抓不住不影响拖动，见 `app.ts` 的同一处 */
      }
      app.chrome.beginResize(panel, axis, px(e));
    });
    bar.addEventListener('pointermove', (e) => {
      if (dragging) app.chrome.dragResize(px(e));
    });
    const stop = (e: PointerEvent): void => {
      if (!dragging) return;
      dragging = false;
      app.chrome.endResize(px(e));
    };
    bar.addEventListener('pointerup', stop);
    bar.addEventListener('pointercancel', stop);
  });
}

function mustGet<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`页面缺少 id 为「${id}」的元素`);
  return el as T;
}

/** 入口：`<script type="module">` 放在 body 末尾，元素已经在 DOM 里，不需要等 DOMContentLoaded */
void boot();
