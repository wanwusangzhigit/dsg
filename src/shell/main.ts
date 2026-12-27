/**
 * 外壳的装配点（M4-G-2）：取 DOM、读偏好与 URL 参数、起 app，并把 `window.__app` 交给验证脚本。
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
import type { InsertSvgOptions } from './app';
import { createDrawingApi } from './draw_api';
import { browserStorage, loadPrefs, savePrefs } from './prefs_store';
import { desktopBridge, type DesktopBridge } from './desktop';
import { SCENARIOS, type Scenario } from './scenarios';
import { clearDraft, pushRecent, saveDraft } from './draft_store';
import { mountWelcome } from './welcome';
import { mountProblem } from './problem_panel';
import { mountExamples, renderExampleCards, type ExampleDef } from './examples';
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
  /** 代码 API：插入一段 SVG 图片，返回新对象 id */
  insertSvg(svg: string, options?: InsertSvgOptions): Promise<number>;
}

/** 页面上的节点按 id 取齐。名字是 `web/index.html` 与这里的一份契约，改一边必须改另一边 */
function shellDom(): ShellDom {
  return {
    root: mustGet<HTMLElement>('app'),
    menubar: mustGet<HTMLElement>('menubar'),
    tabs: mustGet<HTMLElement>('tabbar'),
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
    dialogs: mustGet<HTMLElement>('dialogs'),
    whiteboard: mustGet<HTMLElement>('whiteboard'),
    stage: mustGet<HTMLElement>('stage'),
    textedit: mustGet<HTMLElement>('textedit'),
    textGhost: mustGet<HTMLElement>('text-ghost'),
    symbolbar: mustGet<HTMLElement>('symbolbar'),
    tutorial: mustGet<HTMLElement>('tutorial')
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
    persistPrefs: (prefs) => savePrefs(store, prefs),
    draft: {
      save: (name, bytes) => saveDraft(name, bytes),
      clear: () => clearDraft(),
      saved: (name, bytes) => {
        clearDraft();
        pushRecent(name, bytes);
      }
    }
  });

  /*
   * 桌面端多显示器演示：编辑窗口不进入演示布局，主进程在目标显示器另开一个全屏窗口。
   * 两个窗口同源，用 BroadcastChannel 传当前画布的干净 SVG；编辑、拖点、翻页都会实时反映到投影屏。
   */
  let presentationChannel: BroadcastChannel | null = null;
  let presentationTimer: number | null = null;
  let presentationLastSvg = '';
  const stopPresentationSync = (): void => {
    if (presentationTimer !== null) {
      window.clearInterval(presentationTimer);
      presentationTimer = null;
    }
    if (presentationChannel !== null) {
      presentationChannel.close();
      presentationChannel = null;
    }
    presentationLastSvg = '';
  };
  const pushPresentationFrame = (): void => {
    if (presentationChannel === null) return;
    try {
      const svg = app.presentationSvg();
      if (svg === presentationLastSvg) return;
      presentationLastSvg = svg;
      presentationChannel.postMessage({ type: 'frame', svg });
    } catch {
      /* 画布尚未就绪时下一拍再试 */
    }
  };
  const startPresentationSync = (channelName: string): void => {
    stopPresentationSync();
    try {
      presentationChannel = new BroadcastChannel(channelName);
    } catch {
      return;
    }
    presentationChannel.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown } | null;
      if (data?.type === 'ready') pushPresentationFrame();
    };
    presentationTimer = window.setInterval(pushPresentationFrame, 250);
    pushPresentationFrame();
  };
  if (desktop !== null && typeof desktop.presentation === 'function') {
    app.setExternalPresentationHandler((on) => desktop.presentation?.(on));
    desktop.onPresentationState?.((state) => {
      if (state.active && typeof state.channel === 'string') {
        startPresentationSync(state.channel);
      } else {
        stopPresentationSync();
        app.setPresentation(false);
      }
    });
    window.addEventListener('beforeunload', stopPresentationSync);
  }

  // 题目浮层关闭（未生成）时回到欢迎页；欢迎页要等 mountWelcome 之后才有 handle
  let showWelcome: () => void = () => {};
  const problem = mountProblem(mustGet<HTMLElement>('problem'), {
    app,
    onCancel: () => showWelcome()
  });

  /**
   * 打开一条作图样例：换纸 → 用公开的 `Page.add` 装配 → 取景。
   * 样例与「新建文档」产出的东西没有区别，因此接着就能拖点、撤销、另存。
   */
  const openExample = (example: ExampleDef): void => {
    welcome.hide();
    examples.hide();
    clearDraft();
    app.resetPage();
    app.page.rename(example.title);
    example.build(app.page);
    app.run({ kind: 'view', op: 'zoomFit' });
    app.refresh();
    app.render();
  };
  const examples = mountExamples(mustGet<HTMLElement>('examples'), openExample);
  renderExampleCards(mustGet<HTMLElement>('welcome-examples'), { compact: true, onOpen: openExample });

  const welcome = mountWelcome(mustGet<HTMLElement>('welcome'), {
    create: () => {
      clearDraft();
      app.newDocument();
    },
    open: (name, bytes) => {
      const result = app.openGsb(bytes, name);
      if (result.ok) {
        clearDraft();
        pushRecent(name, bytes);
      }
      return { ok: result.ok, message: result.message };
    },
    tutorial: () => {
      // 教学在一个干净的页面上进行：基线计数从零开始，步骤提示与真实对象一一对应
      clearDraft();
      app.newDocument();
      app.startTutorial();
    },
    problem: () => {
      clearDraft();
      app.newDocument();
      problem.show();
    },
    examples: () => {
      // 路由页是整页导航：/examples 在静态构建里有一份 index.html（见 tools/buildweb.mjs）
      window.location.href = '/examples';
    }
  });
  showWelcome = () => welcome.show();

  let current: Scenario | null = null;

  /**
   * 桌面端原生菜单 → 与页面内菜单同一套动作（`UiAction` / `App` 公有方法）。
   * 这样菜单栏不是在 Electron 里重抄一遍功能，只是把触发入口换个位置；
   * 普通浏览器没有 `window.desktop`，整段直接跳过。
   */
  if (desktop !== null && typeof desktop.onCommand === 'function') {
    desktop.onCommand((command) => {
      switch (command) {
        case 'new-document':
          welcome.hide();
          clearDraft();
          app.newDocument();
          break;
        case 'open':
          app.openDialog('open');
          break;
        case 'save':
          app.openDialog('save');
          break;
        case 'export-png':
          app.openDialog('exportPng');
          break;
        case 'undo':
          app.undo();
          break;
        case 'redo':
          app.redo();
          break;
        case 'zoom-reset':
          app.run({ kind: 'view', op: 'zoomReset' });
          break;
        case 'zoom-fit':
          app.run({ kind: 'view', op: 'zoomFit' });
          break;
        case 'presentation':
          app.run({ kind: 'mode', mode: 'presentation', on: 'toggle' });
          break;
        default:
          break;
      }
    });
  }

  const api: AppWindow = {
    app,
    names: [...SCENARIOS.keys()],
    load: (name) => {
      welcome.hide();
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
      welcome.hide();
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
    },
    insertSvg: (svg, options) => app.insertSvg(svg, options)
  };
  // `__app` 是验收装置；`sketchpad` 是给外部脚本/控制台用的稳定名字：
  // 当前画板 + 插入 SVG + 一套作图函数（点/线/圆/交点/轨迹…），不把内部状态整本交出去。
  const sketchpad = {
    app,
    insertSvg: (svg: string, options?: InsertSvgOptions): Promise<number> => app.insertSvg(svg, options),
    ...createDrawingApi(app)
  };
  Object.assign(window, { __app: api, sketchpad });

  const want = params.get('scenario');
  const route = window.location.pathname.replace(/\/index\.html$/, '').replace(/\/+$/, '');
  const onExamples = route === '/examples';
  // /examples 直接落在样例页；验证脚本按 `scenario=` 进来时仍然直接进画布
  if (want === null && onExamples) examples.show();
  // 验证脚本按 `scenario=` 进来时直接进画布；普通打开才停在欢迎页（`?welcome=off` 可跳过）
  else if (want === null && params.get('welcome') !== 'off') welcome.show();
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

function mustGet<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`页面缺少 id 为「${id}」的元素`);
  return el as T;
}

/** 入口：`<script type="module">` 放在 body 末尾，元素已经在 DOM 里，不需要等 DOMContentLoaded */
void boot();
