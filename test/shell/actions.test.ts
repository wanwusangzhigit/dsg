/**
 * `applyAction` 的行为测试（M4-G-2，#84 的落地处）。
 *
 * 这里**不建 DOM**：外壳那一圈事件（菜单点击、面板输入、右击、快捷键）唯一的产物就是一个
 * `UiAction`，而五条入口既然都折到同一个函数，那么对这个函数逐条核对就等于对五条入口核对——
 * 反过来在浏览器里点五次再截图，只能证明「这五次碰巧一样」。界面渲染的另一半证据在
 * `tools/shot.mjs` 的验收里（M4-G-3），两边管的是不同的事。
 *
 * 钉住的三件事：
 * 1. **通道不交叉**（4.2）：文档动作不许写偏好，布局动作不许碰文档；
 * 2. **叠加闸**（#88）：整页锁定不逐个改写 `OBJ_FLAG.locked`；
 * 3. **没有静默的动作**：还没接通的（M5/M6）必须报出来，一个不动的按钮比一句「要到 M5」坏得多。
 */

import { describe, expect, it } from 'vitest';
import { commit, type EditPlan } from '../../src/command/edit';
import { History } from '../../src/command/history';
import { commitList } from '../../src/command/pages';
import { ObjType } from '../../src/core/objects/types';
import { numFieldsOf, type Params } from '../../src/core/objects/params';
import { Animator } from '../../src/document/animation';
import { Page } from '../../src/document/page';
import { Document } from '../../src/document/document';
import { DUPLICATE_OFFSET_PX, type Fragment } from '../../src/document/fragment';
import { PAGE_FLAG } from '../../src/document/map';
import { ANGLE_UNIT, FONT_FLAG, GRID_MODE, UNIT } from '../../src/io/gsb/model';
import { ZOOM_STEP } from '../../src/render/viewport';
import type { UiAction } from '../../src/ui/action';
import { DEFAULT_PANEL_LAYOUT, defaultPrefs, type UiPrefs } from '../../src/ui/prefs';
import { NUM_FIELD_LABELS } from '../../src/ui/panel';
import { applyAction } from '../../src/shell/actions';
import type { ShellHost } from '../../src/shell/host';
import { panelInputOf } from '../../src/shell/panel_input';

const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const distance = (): Params => ({ type: ObjType.MEASURE_DISTANCE, value: { decimals: 2, anchor: { x: 1, y: 1 } } });
const parameter = (): Params => ({
  type: ObjType.PARAMETER,
  value: { value: 1, min: 0, max: 2, step: 0, decimals: 0, anchor: { x: 0, y: 0 } }
});

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** 那一格现在在世界坐标的哪里。剪贴板那几条测的就是「落点」，没有这个出口就只能数对象个数 */
function spot(page: Page, id: number): { x: number; y: number } {
  const g = page.scene.geometryOf(id);
  if (g === null || g.kind !== 'point') throw new Error(`#${id} 不是一个点`);
  return g.p;
}

interface Log {
  notices: string[];
  dialogs: { which: string; ids?: readonly number[] }[];
  tools: string[];
  prefsWrites: UiPrefs[];
  presentation: boolean[];
  runs: number;
  refreshes: number;
  divisions: number[];
  tutorial: string[];
}

/** 假的 `ShellHost`：只记账，不画东西。文档那本账用的是真的 `Page`，所以断言读得到真实状态。
 *  撤销栈也是真的——`commit` 是文档修改的唯一登记处，把它换成假的那这些测试就只是在测假账本。
 *  M5-B 之后 `page` 不再是这个假宿主自己存的字段，而是 `doc.current` 的读出口（与真外壳同一条路） */
function makeHost() {
  const log: Log = { notices: [], dialogs: [], tools: [], prefsWrites: [], presentation: [], runs: 0, refreshes: 0, divisions: [], tutorial: [] };
  const state = { prefs: defaultPrefs(), presentation: false };
  const history = new History();
  const doc = Document.blank({ size: { width: 800, height: 600 } });
  const page = doc.current;
  /** 假剪贴板：一块碎片 + 一个落点。落点默认在世界原点，测试想量偏移就自己改它 */
  const clip = { frag: null as Fragment | null, at: { x: 0, y: 0 } };
  /**
   * 播放器是真的（M5-D）：`applyAnim` 要把意图落成 `Animator` 的调用，换成假账本就等于什么都没测。
   * 下面 `commit` / `gotoPage` / `undo` 那几道闸照抄 `shell/app.ts`——**这两处必须同形**，
   * 否则「记录当前状态时文档的事前快照与动画无关」这条（#118）在这里就只是在测假设定。
   * 同形的核对归浏览器验收（`tools/shot.mjs` 的 animate 场景），那里跑的是真的 `App`。
   */
  const anim = new Animator({ page: () => doc.current, repaint: () => undefined, onPlay: () => undefined });
  const freezeAnim = (): void => {
    if (anim.restorable) anim.stop();
  };
  const host: Mutable<ShellHost> = {
    get page(): Page {
      return doc.current;
    },
    doc,
    anim,
    get prefs(): UiPrefs {
      return state.prefs;
    },
    get presentation(): boolean {
      return state.presentation;
    },
    get presentationActive(): boolean {
      return state.presentation;
    },
    divisions: 3,
    setDivisions: (n: number) => {
      log.divisions.push(n);
    },
    run: (action: UiAction) => {
      log.runs += 1;
      applyAction(host, action);
    },
    // 这个假宿主没有工具状态机：列表行一律走「切换选择」那条老路
    useObject: () => false,
    newDocument: () => {},
    saved: () => undefined,
    commit: <R,>(plan: EditPlan<R>, mutate: () => R): R => {
      freezeAnim();
      return commit(host.page, history, { ...plan, run: mutate });
    },
    commitPage: (label: string, mutate: () => number) => {
      freezeAnim();
      const was = doc.current.pageId;
      commitList(doc, history, { label, run: mutate });
      if (doc.current.pageId !== was) anim.forget();
    },
    gotoPage: (at: number) => {
      freezeAnim();
      const ok = doc.gotoIndex(at);
      if (ok) anim.forget();
      return ok;
    },
    undo: () => {
      freezeAnim();
      const step = history.undo(doc);
      // 与真外壳 `app.ts` 的 `jump` 同一条（#105）：撤销一步之后跳到它发生的那一页
      if (step !== null) {
        if (step.pageId !== doc.current.pageId) anim.forget();
        doc.setCurrent(step.pageId);
      }
      return step;
    },
    redo: () => {
      freezeAnim();
      const step = history.redo(doc);
      if (step !== null) {
        if (step.pageId !== doc.current.pageId) anim.forget();
        doc.setCurrent(step.pageId);
      }
      return step;
    },
    undoLabel: () => history.undoLabel(),
    redoLabel: () => history.redoLabel(),
    panelInput: () => panelInputOf(host.page, state.presentation, anim),
    setPrefs: (next: UiPrefs) => {
      state.prefs = next;
      log.prefsWrites.push(next);
    },
    setPresentation: (on: boolean) => {
      state.presentation = on;
      log.presentation.push(on);
    },
    // 真正的退出会先问「保存/不保存」；这份假宿主只记账，直接退出就够验证动作路由
    requestExitPresentation: () => {
      if (!state.presentation) return;
      state.presentation = false;
      log.presentation.push(false);
    },
    confirmExitPresentation: (choice: 'save' | 'discard' | 'cancel') => {
      if (choice === 'cancel') return;
      state.presentation = false;
      log.presentation.push(false);
    },
    setBoardMode: () => undefined,
    openTextDialog: () => undefined,
    commitText: () => undefined,
    startTutorial: () => log.tutorial.push('start'),
    stopTutorial: () => log.tutorial.push('stop'),
    notice: (text: string) => log.notices.push(text),
    setTool: (toolId: string) => log.tools.push(toolId),
    openDialog: (which: string, args?: { readonly ids?: readonly number[]; readonly point?: { x: number; y: number }; readonly id?: number; readonly text?: string }) =>
      log.dialogs.push({ which, ids: args?.ids }),
    refresh: () => {
      log.refreshes += 1;
    },
    // M6 写出侧的假出口：动作层不碰它（导出是只读的对话框动作），这里只为满足宿主形状。
    // 真字节的往返由浏览器验收与 `svg.test.ts` / `gsb_roundtrip.test.ts` 管。
    exports: {
      name: () => '未命名',
      gsb: () => new Uint8Array(),
      svg: () => '<svg/>',
      png: async () => new Uint8Array()
    },
    // 打开要重建整份 Document，动作层不碰它；真往返由浏览器验收与 `App.openGsb` 的调用链管
    openGsb: () => ({ ok: false, pages: 0, objects: 0, dropped: 0, faults: 0, warnings: [], message: '假宿主不打开文件' }),
    // 剪贴板与粘贴落点是真的可写的格子（M5-C）：动作层因此能在没有 DOM 的情况下走完「复制→粘贴」整条链。
    // `pastePoint` 由测试给而不是读视口：浏览器里那个「指针在哪」的换算归 `tools/shot.mjs` 那一段
    fragment: () => clip.frag,
    setFragment: (frag: Fragment | null) => {
      clip.frag = frag;
    },
    pastePoint: () => clip.at
  };
  // 按个数给出元组类型：`noUncheckedIndexedAccess` 之下 `ids[1]` 会是 `number | undefined`，
  // 而点数是这里自己钉死的，没必要让每条断言再证明一次下标存在
  function points(n: 1): [number];
  function points(n: 2): [number, number];
  function points(n: 3): [number, number, number];
  function points(n: number): number[] {
    return Array.from({ length: n }, (_, i) => page.add(free(i * 2, i)).id);
  }
  return { host, log, state, page, history, points, clip, anim };
}

describe('入口：tool 与 dialog 只做转发', () => {
  it('换工具交给 setTool，不碰文档也不额外刷新', () => {
    const { host, log, points } = makeHost();
    const ids = points(2);
    host.run({ kind: 'tool', toolId: 'compass' });
    expect(log.tools).toEqual(['compass']);
    expect(log.refreshes).toBe(0);
    expect(host.page.items().map((i) => i.id).sort()).toEqual([...ids].sort());
  });

  it('对话框把 which 与 ids 原样交给 openDialog', () => {
    const { host, log, points } = makeHost();
    const ids = points(1);
    host.run({ kind: 'dialog', which: 'preferences' });
    host.run({ kind: 'object', op: 'label', ids, text: '' });
    expect(log.dialogs).toEqual([{ which: 'preferences', ids: undefined }, { which: 'label', ids }]);
  });

  it('等分份数交给 setDivisions，不碰文档', () => {
    const { host, log } = makeHost();
    const flags = host.page.flags;
    host.run({ kind: 'divisions', n: 5 });
    expect(log.divisions).toEqual([5]);
    expect(host.page.flags).toBe(flags);
  });
});

describe('4.2：文档与偏好是两条不交叉的通道', () => {
  it('面板显隐只写偏好，不碰文档', () => {
    const { host, log, state } = makeHost();
    const flags = host.page.flags;
    host.run({ kind: 'panel', panel: 'tools', op: 'hide' });
    expect(state.prefs.panels.tools.visible).toBe(false);
    expect(log.prefsWrites).toHaveLength(1);
    expect(host.page.flags).toBe(flags);
    expect(log.notices).toEqual([]);
  });

  it('页面位只写文档，不调 setPrefs', () => {
    const { host, log } = makeHost();
    host.run({ kind: 'flag', flag: 'showGrid', on: false });
    expect(host.page.pageFlag('showGrid')).toBe(false);
    expect(log.prefsWrites).toEqual([]);
  });

  it('「重置界面布局」还原面板与区带，但保留用户练出来的快捷键（4.2）', () => {
    const { host, log, state } = makeHost();
    const dirty: UiPrefs = {
      ...state.prefs,
      chrome: { menubar: false, tabbar: false, statusbar: false },
      panels: {
        ...state.prefs.panels,
        tools: { ...state.prefs.panels.tools, visible: false, collapsed: true, width: 200 }
      },
      shortcuts: { ...state.prefs.shortcuts, 'tool:point': 'Q' }
    };
    state.prefs = dirty;
    host.run({ kind: 'panel', panel: 'all', op: 'resetLayout' });
    expect(state.prefs.panels.tools).toEqual(DEFAULT_PANEL_LAYOUT.tools);
    expect(state.prefs.chrome).toEqual({ menubar: true, tabbar: true, statusbar: true });
    expect(state.prefs.shortcuts['tool:point']).toBe('Q');
    expect(log.notices.join(' ')).toContain('快捷键');
  });

  it('折叠与隐藏是两件事：collapse 不动 visible', () => {
    const { host, state } = makeHost();
    host.run({ kind: 'panel', panel: 'objects', op: 'collapse' });
    expect(state.prefs.panels.objects).toMatchObject({ collapsed: true, visible: true });
    host.run({ kind: 'panel', panel: 'objects', op: 'expand' });
    expect(state.prefs.panels.objects.collapsed).toBe(false);
  });

  it('toggleCollapse 连点两次回到原状：偏好设置里那一行发的是它（#94）', () => {
    const { host, state } = makeHost();
    const before = { ...state.prefs.panels.properties };
    host.run({ kind: 'panel', panel: 'properties', op: 'toggleCollapse' });
    expect(state.prefs.panels.properties.collapsed).toBe(!before.collapsed);
    host.run({ kind: 'panel', panel: 'properties', op: 'toggleCollapse' });
    expect(state.prefs.panels.properties).toEqual(before);
    expect(state.prefs.panels.properties.visible).toBe(before.visible);
  });
});

describe('#88：整页锁定是叠加闸', () => {
  it('开合整页锁不改写任何对象自己的锁定位', () => {
    const { host, log, points } = makeHost();
    const [a, b] = points(2);
    host.run({ kind: 'object', op: 'locked', ids: [a], on: true });
    host.run({ kind: 'object', op: 'select', ids: [b] });
    host.run({ kind: 'flag', flag: 'pageLocked', on: 'toggle' });
    expect(host.page.pageLocked).toBe(true);
    expect(host.page.selection).toEqual([]);
    host.run({ kind: 'flag', flag: 'pageLocked', on: 'toggle' });
    // 单独锁着的还是锁着；只是被整页锁盖住的 b 恢复了可选
    expect(host.page.isLocked(a)).toBe(true);
    expect(host.page.isLocked(b)).toBe(false);
    expect(host.page.selectable([a, b])).toEqual([b]);
    expect(log.notices.join(' ')).toContain('已解除整页锁定');
  });

  it('三个页面位各自独立，toggle 读的是当前值', () => {
    const { host, points } = makeHost();
    points(1);
    expect(host.page.flags).toBe(PAGE_FLAG.showGrid);
    host.run({ kind: 'flag', flag: 'showAxes', on: 'toggle' });
    host.run({ kind: 'flag', flag: 'showGrid', on: 'toggle' });
    expect(host.page.flags).toBe(PAGE_FLAG.showAxes);
    host.run({ kind: 'flag', flag: 'showAxes', on: true });
    expect(host.page.pageFlag('showAxes')).toBe(true);
  });
});

describe('view：缩放、网格图案、底色', () => {
  it('zoomIn / zoomOut 互为逆运算；zoomReset 落到 #52 定义的那个 1:1', () => {
    const { host } = makeHost();
    host.run({ kind: 'view', op: 'zoomIn' });
    expect(host.page.scale).toBeCloseTo(40 * ZOOM_STEP, 10);
    host.run({ kind: 'view', op: 'zoomOut' });
    expect(host.page.scale).toBeCloseTo(40, 10);
    // 「1:1」= 1 世界单位 = 1 CSS 像素（#52），不是「回到默认 40」：默认值只是新建那次的取景，
    // 拿它当 100% 会让 Ctrl+1 与「按住不放」两义，而状态栏那个百分比就只有一个人能解释
    host.run({ kind: 'view', op: 'zoomIn' });
    host.run({ kind: 'view', op: 'zoomReset' });
    expect(host.page.scale).toBe(1);
  });

  it('空页的「缩放到全图」说话而不是把视口除零', () => {
    const { host, log } = makeHost();
    host.run({ kind: 'view', op: 'zoomFit' });
    expect(host.page.scale).toBe(40);
    expect(log.notices.join(' ')).toContain('还没有可放大的对象');
  });

  it('有内容时「缩放到全图」真的改了缩放', () => {
    const { host, points } = makeHost();
    points(1);
    host.page.add(free(60, 40));
    host.run({ kind: 'view', op: 'zoomFit' });
    expect(host.page.scale).not.toBe(40);
  });

  it('网格图案落到 GRID_MODE 的编号；认不出的模式退回 square', () => {
    const { host } = makeHost();
    host.run({ kind: 'view', op: 'gridMode', mode: 'polar' });
    expect(host.page.view.gridMode).toBe(GRID_MODE.polar);
    host.run({ kind: 'view', op: 'gridMode' });
    expect(host.page.view.gridMode).toBe(GRID_MODE.square);
  });

  it('底色写进 VIEW，随文档走', () => {
    const { host } = makeHost();
    host.run({ kind: 'view', op: 'bgColor', color: 0x11223344 });
    expect(host.page.view.bgColor).toBe(0x11223344);
    host.run({ kind: 'view', op: 'bgColor' });
    expect(host.page.view.bgColor).toBe(0x11223344);
  });
});

describe('selection：三个成组动作，剪贴板四条的细节在下面 M5-C 那一组', () => {
  it('全选 / 清空 / 反选', () => {
    const { host, points } = makeHost();
    points(3);
    host.run({ kind: 'selection', op: 'all' });
    expect(host.page.selection).toHaveLength(3);
    host.run({ kind: 'selection', op: 'none' });
    expect(host.page.selection).toEqual([]);
    host.run({ kind: 'selection', op: 'reverse' });
    expect(host.page.selection).toHaveLength(3);
    host.run({ kind: 'selection', op: 'reverse' });
    expect(host.page.selection).toEqual([]);
  });

  it('复制不改文档、也不动选择集（它只在剪贴板上留一格，行为细节在下面 M5-C 那一组）', () => {
    const { host, points } = makeHost();
    const ids = points(2);
    host.run({ kind: 'object', op: 'select', ids: [ids[0]] });
    host.run({ kind: 'selection', op: 'copy' });
    expect(host.page.items()).toHaveLength(2);
    expect(host.page.selection).toEqual([ids[0]]);
  });
});

describe('object：选择集省略 ids 时按当前选择作用', () => {
  it('Shift 加选走 toggle，面板行带自己的 id', () => {
    const { host, points } = makeHost();
    const [a, b] = points(2);
    host.run({ kind: 'object', op: 'select', ids: [a] });
    host.run({ kind: 'object', op: 'select', ids: [b], on: 'toggle' });
    expect(host.page.selection).toEqual([a, b]);
    host.run({ kind: 'object', op: 'select', ids: [a], on: 'toggle' });
    expect(host.page.selection).toEqual([b]);
    host.run({ kind: 'object', op: 'select', ids: [b] });
    expect(host.page.selection).toEqual([b]);
  });

  it('删除真的生效，并且在命令层留下一格（撤销回得来）', () => {
    const { host, history, points } = makeHost();
    const [a, b] = points(2);
    host.run({ kind: 'object', op: 'select', ids: [a, b] });
    host.run({ kind: 'object', op: 'delete' });
    expect(host.page.items()).toHaveLength(0);
    // 删除不再需要一句「要到 M5」：它自己就是撤销栈上的第 N 步，菜单报的也是它
    expect(history.undoLabel()).toBe('删除 2 个对象');

    host.undo();
    expect(host.page.items().map((i) => i.id).sort((x, y) => x - y)).toEqual([a, b].sort((x, y) => x - y));
  });

  it('没选对象时改属性会提醒，而不是悄悄什么都不做', () => {
    const { host, log, points } = makeHost();
    points(2);
    host.run({ kind: 'object', op: 'visible', on: false });
    expect(log.notices.join(' ')).toContain('先选中对象');
    expect(host.page.items().every((i) => i.style.visible)).toBe(true);
  });

  it("隐藏把对象踢出选择集；'toggle' 是全体都已如此才翻转", () => {
    const { host, points } = makeHost();
    const [a, b] = points(2);
    host.run({ kind: 'object', op: 'select', ids: [a, b] });
    host.run({ kind: 'object', op: 'visible', ids: [a], on: false });
    expect(host.page.selection).toEqual([b]);
    // 一开一关 → 混合，「toggle」要的是都显示
    host.run({ kind: 'object', op: 'visible', ids: [a, b], on: 'toggle' });
    expect(host.page.items().every((i) => i.style.visible)).toBe(true);
    host.run({ kind: 'object', op: 'visible', ids: [a, b], on: 'toggle' });
    expect(host.page.items().some((i) => i.style.visible)).toBe(false);
  });

  it('粗体与斜体翻的是各自对象的那一位，读的是此刻的模型（#94）', () => {
    const { host, points } = makeHost();
    const [a, b] = points(2);
    const boldOf = (id: number): boolean => (host.page.styleOf(id).fontFlags & FONT_FLAG.bold) !== 0;
    host.run({ kind: 'object', op: 'fontFlag', ids: [a], bit: 'bold' });
    expect(boldOf(a)).toBe(true);
    // 同一个动作原样再发一次（面板那行 DOM 可能是上一帧的，外壳能拿到的只有这一个动作）：必须翻回去
    host.run({ kind: 'object', op: 'fontFlag', ids: [a], bit: 'bold' });
    expect(boldOf(a)).toBe(false);
    host.run({ kind: 'object', op: 'fontFlag', ids: [a], bit: 'bold' });
    host.run({ kind: 'object', op: 'fontFlag', ids: [a, b], bit: 'bold' });
    expect([boldOf(a), boldOf(b)]).toEqual([false, true]);
  });

  it('标签：有文本直接写，空文本把用户送到对话框', () => {
    const { host, log, points } = makeHost();
    const [a, b] = points(2);
    host.run({ kind: 'object', op: 'label', ids: [a, b], text: '顶点' });
    expect([host.page.labelOf(a), host.page.labelOf(b)]).toEqual(['顶点', '顶点']);
    host.run({ kind: 'object', op: 'label', ids: [a], text: '' });
    expect(log.dialogs).toEqual([{ which: 'label', ids: [a] }]);
  });

  it('样式、小数位、单位覆盖分别落到 meta / params / meta', () => {
    const { host, page, points } = makeHost();
    const [a] = points(1);
    const b = page.add(free(3, 0)).id;
    const m = page.add(distance(), [a, b]).id;
    host.run({ kind: 'object', op: 'style', ids: [a, b], style: { lineWidth: 3, lineStyle: 1 } });
    expect([host.page.styleOf(a).lineWidth, host.page.styleOf(b).lineStyle]).toEqual([3, 1]);
    host.run({ kind: 'object', op: 'decimals', ids: [m], value: '4' });
    expect((host.page.scene.node(m)?.params.value as { decimals: number }).decimals).toBe(4);
    host.run({ kind: 'object', op: 'decimals', ids: [m], value: '许多' });
    expect(host.page.scene.node(m)?.params.value).toMatchObject({ decimals: host.page.defaultDecimals });
    host.run({ kind: 'object', op: 'unit', ids: [m], value: 'px' });
    expect(host.page.metaOf(m).unitOverride).toBe('px');
    host.run({ kind: 'object', op: 'unit', ids: [m], value: '' });
    expect(host.page.metaOf(m).unitOverride).toBe('');
  });

  it('报名认两种驱动量（参数与路径上的点），混合选择时滤掉其余（2.15）', () => {
    const { host, log, page, points } = makeHost();
    const [a, b] = points(2);
    const seg = page.add({ type: ObjType.SEGMENT, value: {} } as Params, [a, b]).id;
    const on = page.add({ type: ObjType.POINT_ON_PATH, value: { t: 0.25 } } as Params, [seg]).id;
    const p = page.add(parameter(), []).id;
    const m = page.add(distance(), [a, b]).id;
    host.run({ kind: 'object', op: 'animation', ids: [a, m], on: true });
    expect([host.page.metaOf(a).animated, host.page.metaOf(m).animated]).toEqual([false, false]);
    expect(log.notices.join(' ')).toContain('当不了驱动量');
    // 一条动作里同时给出两种驱动与一个度量：度量被跳过，两个驱动量都报名，且跳过这件事要说出来（#116）
    host.run({ kind: 'object', op: 'animation', ids: [p, on, m], on: true, value: '2' });
    expect([host.page.metaOf(p).animated, host.page.metaOf(on).animated]).toEqual([true, true]);
    expect(host.page.metaOf(m).animated).toBe(false);
    expect(log.notices.at(-1)).toContain('另有 1 个对象不能当驱动');
    expect([host.page.metaOf(p).animSpeed, host.page.metaOf(on).animSpeed]).toEqual([2, 2]);
    host.run({ kind: 'object', op: 'animation', ids: [p], on: 'toggle' });
    expect(host.page.metaOf(p).animated).toBe(false);
  });

  it('标签显隐：全体已显示时 toggle 才关掉', () => {
    const { host, points } = makeHost();
    const [a, b] = points(2);
    host.run({ kind: 'object', op: 'labelVisible', ids: [a], on: false });
    expect(host.page.styleOf(a).labelVisible).toBe(false);
    host.run({ kind: 'object', op: 'labelVisible', ids: [a, b], on: 'toggle' });
    expect([host.page.styleOf(a).labelVisible, host.page.styleOf(b).labelVisible]).toEqual([true, true]);
    host.run({ kind: 'object', op: 'labelVisible', ids: [a, b], on: 'toggle' });
    expect([host.page.styleOf(a).labelVisible, host.page.styleOf(b).labelVisible]).toEqual([false, false]);
  });
});

/**
 * 参数那四格的动作侧（2.5）。这里钉的是分工而不是数值：
 * **外壳写原始数，内核算夹取与吸附**（#29）。若这条通道上也夹一遍，
 * 面板那一格与画布上那个数就是两套真值，而「拖动滑块 → 撤销 → 再输入」会看见第三种。
 */
describe('object：参数四格 op:"param"（2.5）', () => {
  type Cell = 'value' | 'min' | 'max' | 'step';
  const cellOf = (page: Page, id: number, key: Cell): number =>
    (page.scene.node(id)!.params.value as Record<Cell, number>)[key];
  const numOf = (page: Page, id: number): number => {
    const g = page.scene.geometryOf(id);
    if (g === null || g.kind !== 'measure') throw new Error(`#${id} 不是度量`);
    return g.values[0] ?? Number.NaN;
  };

  it('改一格只动那一个键，撤销菜单上那句带着格名与数值', () => {
    const { host, history, page } = makeHost();
    const p = page.add(parameter()).id;
    host.run({ kind: 'object', op: 'param', ids: [p], field: 'max', value: 5 });
    expect([cellOf(page, p, 'value'), cellOf(page, p, 'min'), cellOf(page, p, 'step')]).toEqual([1, 0, 0]);
    expect(cellOf(page, p, 'max')).toBe(5);
    expect(history.undoLabel()).toBe('最大值 5');

    host.undo();
    expect(cellOf(page, p, 'max')).toBe(2);
  });

  it('「值」那一格写进去的是用户打的原始数，求值才夹进区间（#29 的分界线）', () => {
    const { host, page } = makeHost();
    const p = page.add(parameter()).id; // min 0 / max 2 / step 0
    host.run({ kind: 'object', op: 'param', ids: [p], field: 'value', value: 3.4 });
    expect(cellOf(page, p, 'value')).toBe(3.4);
    expect(numOf(page, p)).toBeCloseTo(2, 10);
    // 画布与面板上摆的都是求值之后那一个（decimals: 0 ⇒ '2'），payload 里那个 3.4 只是原料
    const g = page.scene.geometryOf(p);
    if (g === null || g.kind !== 'measure') throw new Error('参数求值结果不是度量');
    expect(g.text).toBe('2');
  });

  it('省略 ids 时按当前选择作用；什么都没选就提醒，而不是悄悄什么都不做', () => {
    const { host, log, page } = makeHost();
    const p = page.add(parameter()).id;
    host.run({ kind: 'object', op: 'select', ids: [p] });
    host.run({ kind: 'object', op: 'param', field: 'min', value: -4 });
    expect(cellOf(page, p, 'min')).toBe(-4);

    page.select([]); // 选择集清空是外壳的事：`op: 'select'` 那条通道只会落到当前选择集上
    host.run({ kind: 'object', op: 'param', field: 'min', value: -9 });
    expect(cellOf(page, p, 'min')).toBe(-4);
    expect(log.notices.join(' ')).toContain('先选中对象');
  });

  it('四格各有自己的名字（撤销记录与面板行读同一张表，#84）', () => {
    const { host, history, page } = makeHost();
    const p = page.add(parameter()).id;
    const labels: Record<Cell, string> = { value: '值', min: '最小值', max: '最大值', step: '步长' };
    for (const field of ['value', 'min', 'max', 'step'] as const) {
      host.run({ kind: 'object', op: 'param', ids: [p], field, value: 1.25 });
      expect(history.undoLabel()).toBe(`${labels[field]} 1.25`);
    }
    expect(NUM_FIELD_LABELS).toMatchObject(labels);
    // 内核那张表加了一格而标签表漏了名字，这条会直接指名道姓地红（而不是撤销标签上出现 undefined）
    for (const type of [ObjType.PARAMETER, ObjType.LOCUS, ObjType.ITERATION]) {
      for (const field of numFieldsOf(type)) expect(NUM_FIELD_LABELS[field], `${ObjType[type]}.${field}`).toBeTruthy();
    }
  });

  it('轨迹与迭代的那几格也走同一条 op:"param"（写的是原始数，越界交给求值判）', () => {
    const { host, page } = makeHost();
    const locus = page.add({ type: ObjType.LOCUS, value: { sampleCount: 100, tMin: null, tMax: null } }).id;
    host.run({ kind: 'object', op: 'param', ids: [locus], field: 'sampleCount', value: 400 });
    expect((page.scene.node(locus)!.params.value as { sampleCount: number }).sampleCount).toBe(400);
    // 空输入 = 没填 = null，不是 0（0 会让射线上的轨迹直接算不出来，而不是回到整条定义域）
    host.run({ kind: 'object', op: 'param', ids: [locus], field: 'tMin', value: null });
    expect((page.scene.node(locus)!.params.value as { tMin: number | null }).tMin).toBe(null);
    host.run({ kind: 'object', op: 'param', ids: [locus], field: 'tMax', value: 1.5 });
    expect((page.scene.node(locus)!.params.value as { tMax: number | null }).tMax).toBe(1.5);
    host.run({ kind: 'object', op: 'param', ids: [locus], field: 'tMax', value: 'abc' });
    expect((page.scene.node(locus)!.params.value as { tMax: number | null }).tMax).toBe(1.5);
  });

  it('迭代表的深度来源动作：换父项 + 改 depthSource 一起进撤销栈，坏值只报错不改文档', () => {
    const { host, page, log } = makeHost();
    const a = page.add(free(0, 0)).id;
    const b = page.add(free(2, 0)).id;
    const p = page.add(parameter()).id;
    const it = page.add({ type: ObjType.ITERATION, value: { depth: 3, depthSource: 0, initialCount: 1 } } as Params, [a, b]).id;
    host.run({ kind: 'object', op: 'iterationSource', ids: [it], value: p });
    expect(page.scene.parentsOf(it)).toEqual([a, b, p]);
    expect((page.scene.node(it)!.params.value as { depthSource: number }).depthSource).toBe(p);
    expect(host.undoLabel()).toContain('深度来源');
    host.run({ kind: 'object', op: 'iterationSource', ids: [it], value: 'abc' });
    expect(page.scene.parentsOf(it)).toEqual([a, b, p]); // 没被坏值写坏
    expect(log.notices.at(-1)).toContain('深度来源');
  });
});

describe('mode：演示、吸附三位、文档口径', () => {
  it('演示模式三条写法各得其所', () => {
    const { host, points } = makeHost();
    points(1);
    host.run({ kind: 'mode', mode: 'presentation' });
    expect(host.presentation).toBe(true);
    host.run({ kind: 'mode', mode: 'presentation', on: 'toggle' });
    expect(host.presentation).toBe(false);
    host.run({ kind: 'mode', mode: 'presentation', on: false });
    expect(host.presentation).toBe(false);
  });

  it('#89：开子位顺手起总开关，关总开关不洗子位', () => {
    const { host, log } = makeHost();
    host.run({ kind: 'mode', mode: 'snapGrid', on: true });
    expect(host.page.docs).toMatchObject({ snapToGrid: true, snapEnabled: true });
    host.run({ kind: 'mode', mode: 'snapObject', on: true });
    expect(host.page.docs.snapToObject).toBe(true);
    host.run({ kind: 'mode', mode: 'snap', on: false });
    expect(host.page.docs.snapEnabled).toBe(false);
    expect(host.page.docs).toMatchObject({ snapToGrid: true, snapToObject: true });
    expect(log.notices.join(' ')).toContain('两个吸附目标保持原样');
  });

  it('三个位的文案分开：关总开关与关格点不是一句话', () => {
    const { host, log } = makeHost();
    host.run({ kind: 'mode', mode: 'snap', on: true });
    host.run({ kind: 'mode', mode: 'snapGrid', on: false });
    // 三个名字与面板、菜单上那三行一字不差（`ui/panel.ts` 的「吸附点 / 吸附到格点 / 吸附到对象」）：
    // 用户刚点的那一行是什么，回执就该写着什么
    expect(log.notices).toEqual(['已开启吸附', '已关闭吸附到格点']);
    // 子位默认关着，所以 toggle 是「开」——它必须与总开关那句不同，否则用户分不清自己关的是哪一层（#89）
    host.run({ kind: 'mode', mode: 'snapObject', on: 'toggle' });
    expect(log.notices[2]).toBe('已开启吸附到对象');
    host.run({ kind: 'mode', mode: 'snapObject', on: 'toggle' });
    expect(log.notices[3]).toBe('已关闭吸附到对象');
  });

  it('文档口径四项写进 DOCS 与 defaultDecimals', () => {
    const { host, page } = makeHost();
    host.run({ kind: 'mode', mode: 'angleUnit', value: ANGLE_UNIT.rad });
    host.run({ kind: 'mode', mode: 'gridSpacing', value: '25' });
    host.run({ kind: 'mode', mode: 'defaultUnit', value: UNIT.px });
    host.run({ kind: 'mode', mode: 'decimals', value: 3 });
    expect(page.docs).toMatchObject({ angleUnit: ANGLE_UNIT.rad, gridSpacing: 25, defaultUnit: UNIT.px, defaultDecimals: 3 });
    expect(page.defaultDecimals).toBe(3);
  });

  it('口径里的坏值退回当前值，不毒整页', () => {
    const { host, page } = makeHost();
    host.run({ kind: 'mode', mode: 'gridSpacing', value: 'abc' });
    expect(page.docs.gridSpacing).toBe(10);
    host.run({ kind: 'mode', mode: 'angleUnit', value: 9 });
    expect(page.docs.angleUnit).toBe(ANGLE_UNIT.deg);
  });

  it('字体：带名字就写，不带名字把人送去文档属性（#87）', () => {
    const { host, log, page } = makeHost();
    host.run({ kind: 'mode', mode: 'font', value: ' serif ' });
    expect(page.docs.defaultFont).toBe('serif');
    host.run({ kind: 'mode', mode: 'font' });
    expect(log.notices.join(' ')).toContain('默认字体在「文档属性…」里设置');
    expect(page.docs.defaultFont).toBe('serif');
  });
});

/**
 * M5-B 的页面动作（2.11「新建、删除、重命名、复制、排序」+ 第 6 章「页面操作也要可撤销」）。
 *
 * 断言分两条腿：清单本身（`doc.order()` / `currentId`）与撤销栈上那一格。
 * 只测前一条会漏掉这层的全部难点——`new`/`delete`/`duplicate`/`move` 走 `commitPage`，
 * 而**翻页**走 `gotoPage`（#108）：把切页记进栈，「撤销刚才那一步」会先撤掉五次翻页才撤到那条构造。
 */
describe('M5-B：页面动作', () => {
  it('新建：清单多一格、焦点落在新一页，撤销之后页号也不倒退（#103）', () => {
    const { host, log } = makeHost();
    host.run({ kind: 'page', op: 'new' });
    expect(host.doc.order()).toEqual([1, 2]);
    expect(host.doc.currentId).toBe(2);
    expect(log.notices.at(-1)).toContain('已新建页面');
    host.undo();
    expect(host.doc.order()).toEqual([1]);
    expect(host.doc.currentId).toBe(1);
    // 撤回来的一次不退还页号：再新建拿到的是 3，而不是被人拿过的 2
    host.run({ kind: 'page', op: 'new' });
    expect(host.doc.order()).toEqual([1, 3]);
  });

  it('每一页一套对象表：页 2 的 id 从 1 起，与页 1 上那两个无关（2.11 / 3.2）', () => {
    const { host, points } = makeHost();
    const ids = points(2);
    host.run({ kind: 'page', op: 'new' });
    expect(host.page.items()).toHaveLength(0);
    expect(host.page.add(free(2, 2)).id).toBe(1);
    expect(host.doc.page(1)?.items().map((i) => i.id).sort((x, y) => x - y)).toEqual([...ids].sort((x, y) => x - y));
  });

  it('口径是一个文档一份：改一次，每一页读到的都是同一个对象（#102）', () => {
    const { host } = makeHost();
    host.run({ kind: 'page', op: 'new' });
    host.run({ kind: 'mode', mode: 'gridSpacing', value: 7 });
    expect(host.doc.page(1)?.docs.gridSpacing).toBe(7);
    expect(host.doc.page(2)?.docs).toBe(host.doc.page(1)?.docs);
  });

  it('复制页面走的是记录那一趟：页号是新给的，页内 id 与对象逐位相同（#107）', () => {
    const { host, page } = makeHost();
    const ids = [page.add(free(1, 1)).id, page.add(free(2, 3)).id];
    host.run({ kind: 'page', op: 'duplicate' });
    expect(host.doc.order()).toEqual([1, 2]);
    expect(host.doc.currentId).toBe(2);
    expect(host.doc.page(2)?.name).toBe('页面 1 副本');
    expect(host.doc.page(2)?.items().map((i) => i.id)).toEqual(ids);
    // 副本不是同一页：在它上面画，原页不动
    host.commit({ label: '新建点' }, () => host.page.add(free(9, 9)));
    expect(host.doc.page(1)?.items()).toHaveLength(2);
    expect(host.doc.page(2)?.items()).toHaveLength(3);
  });

  it('最后一页删不掉：容器不动，那句话由外壳说出来，栈上也不留格（#106）', () => {
    const { host, log } = makeHost();
    host.run({ kind: 'page', op: 'delete' });
    expect(log.notices.at(-1)).toContain('至少要保留一页');
    expect(host.doc.order()).toEqual([1]);
    expect(host.undoLabel()).toBeNull();
  });

  it('删除页面撤回来的是同一个实例，页里的对象原样（#103 / #105）', () => {
    const { host, page } = makeHost();
    const ids = [page.add(free(3, 4)).id, page.add(free(5, 6)).id];
    host.run({ kind: 'page', op: 'new' });
    const gone = host.doc.current;
    host.run({ kind: 'page', op: 'delete' });
    expect(host.doc.order()).toEqual([1]);
    host.undo();
    expect(host.doc.order()).toEqual([1, 2]);
    // 装回的是命令扣着的那个 `Page`，而不是照着快照新造的一页
    expect(host.doc.page(2)).toBe(gone);
    expect(host.doc.currentId).toBe(2);
    expect(host.doc.page(1)?.items().map((i) => i.id).sort((x, y) => x - y)).toEqual([...ids].sort((x, y) => x - y));
  });

  it('重命名：不带值把人送去对话框，带值写进这一页且可以撤销', () => {
    const { host, log } = makeHost();
    host.run({ kind: 'page', op: 'rename' });
    expect(log.dialogs).toEqual([{ which: 'renamePage', ids: undefined }]);
    host.run({ kind: 'page', op: 'rename', name: '起点' });
    expect(host.page.name).toBe('起点');
    expect(log.notices.at(-1)).toContain('已把「页面 1」改名为「起点」');
    host.run({ kind: 'page', op: 'rename', name: '   ' });
    expect(host.page.name).toBe('起点');
    expect(log.notices.at(-1)).toContain('这个名字没有起作用');
    host.undo();
    expect(host.page.name).toBe('页面 1');
  });

  it('排序：挪的是清单里的位置，到头那一下不登记（2.11）', () => {
    const { host, log } = makeHost();
    host.run({ kind: 'page', op: 'new' });
    host.run({ kind: 'page', op: 'moveLeft' });
    expect(host.doc.order()).toEqual([2, 1]);
    expect(host.doc.currentId).toBe(2);
    host.run({ kind: 'page', op: 'moveLeft' });
    expect(log.notices.at(-1)).toContain('已经在最左');
    expect(host.doc.order()).toEqual([2, 1]);
    host.undo();
    expect(host.doc.order()).toEqual([1, 2]);
    expect(host.doc.currentId).toBe(2);
  });

  it('翻页不在撤销栈上留格：栈顶仍是那一次新建（#108）', () => {
    const { host, log } = makeHost();
    host.run({ kind: 'page', op: 'new' });
    host.run({ kind: 'page', op: 'goto', index: 0 });
    expect(host.doc.currentId).toBe(1);
    expect(log.notices.at(-1)).toContain('第 1/2 页');
    expect(host.undoLabel()).toBe('新建页面');
    host.run({ kind: 'page', op: 'next' });
    host.run({ kind: 'page', op: 'next' });
    expect(log.notices.at(-1)).toBe('已经是最后一页');
    expect(host.doc.currentId).toBe(2);
  });

  it('撤销内容那一步会把画面跳到它发生的那一页（#105）', () => {
    const { host } = makeHost();
    host.run({ kind: 'page', op: 'new' });
    host.commit({ label: '新建点' }, () => host.page.add(free(1, 1)));
    host.run({ kind: 'page', op: 'goto', index: 0 });
    host.run({ kind: 'page', op: 'goto', index: 0 });
    expect(host.doc.currentId).toBe(1);
    expect(host.page.items()).toHaveLength(0);
    host.undo();
    // 撤的是页 2 上那个点，于是画面跟着跳回页 2——用户的直觉是「撤销刚才那一步」，
    // 而那一步发生在哪一页是他已经忘了的事
    expect(host.doc.currentId).toBe(2);
    expect(host.page.items()).toHaveLength(0);
    expect(host.doc.page(1)?.items()).toHaveLength(0);
    host.redo();
    expect(host.doc.currentId).toBe(2);
    expect(host.page.items()).toHaveLength(1);
  });
});

/**
 * M5-C 剪贴板四条（2.12：复制 / 剪切 / 粘贴 / 原地复制，全部可撤销）。
 *
 * 碎片本身的机械部分在 `test/document/fragment.test.ts`，这里只测**外壳那三条规矩**，
 * 因为它们问的都是「按一次 Ctrl+Z 该发生什么」，与碎片怎么拼无关：
 * 复制不占栈、剪切占一格而不是两格、粘贴与原地复制各走各的落点。
 * 第四条是 2.11 与 3.2 的合流：碎片可以跨页，而每一页自己从头编号。
 */
describe('M5-C：剪贴板四条', () => {
  it('复制只在剪贴板上留一格：文档、选择集、撤销栈都不动', () => {
    const { host, clip, log, points } = makeHost();
    const [a] = points(2);
    host.run({ kind: 'object', op: 'select', ids: [a] });
    log.notices.length = 0;
    host.run({ kind: 'selection', op: 'copy' });
    expect(clip.frag).not.toBeNull();
    expect(host.page.items()).toHaveLength(2);
    expect(host.page.selection).toEqual([a]);
    // 占一格的「复制」会让 Ctrl+Z 先撤掉一次什么都没变的动作，用户以为撤销坏了
    expect(host.undoLabel()).toBeNull();
    expect(log.notices).toHaveLength(1);
  });

  it('粘贴落在指针处：撤销一步回到粘贴前，重做再来一次，撤回来的号不退还（#113 / 3.2）', () => {
    const { host, clip, points } = makeHost();
    points(2);
    host.run({ kind: 'selection', op: 'all' });
    host.run({ kind: 'selection', op: 'copy' });
    clip.at = { x: 10, y: 10 };
    host.run({ kind: 'selection', op: 'paste' });
    expect(host.page.items()).toHaveLength(4);
    expect(host.undoLabel()).toBe('粘贴 2 个对象');
    // 指针接住的是碎片的中心 (1, 0.5)，于是整块平移 (9, 9.5)：两个点一起走，不会一半在原地
    expect(spot(host.page, 3)).toEqual({ x: 9, y: 9.5 });
    expect(spot(host.page, 4)).toEqual({ x: 11, y: 10.5 });
    host.undo();
    expect(host.page.items()).toHaveLength(2);
    expect(host.undoLabel()).toBeNull();
    host.redo();
    expect(host.page.items()).toHaveLength(4);
    host.undo();
    host.run({ kind: 'selection', op: 'paste' });
    expect(host.page.items().map((i) => i.id)).toEqual([1, 2, 5, 6]);
  });

  it('剪切是一条命令：一格栈、剪贴板还留着、撤销把删掉的那几个叫回来', () => {
    const { host, clip, points } = makeHost();
    const [a, b] = points(2);
    host.run({ kind: 'selection', op: 'all' });
    host.run({ kind: 'selection', op: 'cut' });
    expect(host.page.items()).toHaveLength(0);
    expect(host.undoLabel()).toBe('剪切 2 个对象');
    // 「剪切」= 装碎片 + 删除，但在栈上是一格：按一次 Ctrl+Z 就都回来了，不用按两次
    host.undo();
    expect(host.page.items().map((i) => i.id).sort((x, y) => x - y)).toEqual([a, b].sort((x, y) => x - y));
    expect(host.redoLabel()).toBe('剪切 2 个对象');
    expect(host.undoLabel()).toBeNull();
    // 撤销不倒带剪贴板（#110）：它是会话状态，不是文档内容
    expect(clip.frag).not.toBeNull();
  });

  it('剪切删的是选中的那几格，不是闭包：中点的两个端点留在原处（#111 的另一半）', () => {
    const { host, page } = makeHost();
    const a = page.add(free(0, 0)).id;
    const b = page.add(free(4, 0)).id;
    const mid = page.add({ type: ObjType.MIDPOINT, value: {} } as Params, [a, b]).id;
    host.run({ kind: 'object', op: 'select', ids: [mid] });
    host.run({ kind: 'selection', op: 'cut' });
    expect(page.items().map((i) => i.id)).toEqual([a, b]);
    // 粘出来的是完整的一套：中点没有父就重建不出来，所以连它的两个端点一起带回（#111）
    // 于是这一页上是 2 个原件 + 3 个副本，不是 2 + 1：剪切删的与复制带走的是两批东西
    host.run({ kind: 'selection', op: 'paste' });
    expect(page.items()).toHaveLength(5);
    expect(spot(page, 6).x).toBeCloseTo((spot(page, 4).x + spot(page, 5).x) / 2, 12);
  });

  it('剪切牵连到的后代一并没掉，而「贴回来的是哪一批」与「撤回来的是哪一批」是两件事（#111）', () => {
    const { host, page, log } = makeHost();
    const a = page.add(free(0, 0)).id;
    const b = page.add(free(4, 0)).id;
    const seg = page.add({ type: ObjType.SEGMENT, value: {} } as Params, [a, b]).id;
    const m = page.add({ type: ObjType.MIDPOINT, value: {} } as Params, [seg]).id;
    page.add({ type: ObjType.SEGMENT, value: {} } as Params, [m, b]);
    host.run({ kind: 'object', op: 'select', ids: [m] });
    log.notices.length = 0;
    host.run({ kind: 'selection', op: 'cut' });
    // 剪的只有中点那一格，但靠它活着的那条边也跟着没——级联由依赖图决定，不是由选择集决定
    expect(page.items()).toHaveLength(3);
    expect(log.notices[0]).toContain('靠它们活着');
    // 贴回来的是剪贴板里那一套（两个顶点、那条边、那个中点），被牵连掉的那条边不在其中：粘贴不是撤销
    host.run({ kind: 'selection', op: 'paste' });
    expect(page.items()).toHaveLength(7);
    host.undo();
    expect(page.items()).toHaveLength(3);
    host.undo();
    expect(page.items()).toHaveLength(5);
  });

  it('原地复制落在原物右下，而不是指针处：两条落点各走各的', () => {
    const { host, clip, points } = makeHost();
    const [a] = points(1);
    host.run({ kind: 'object', op: 'select', ids: [a] });
    host.run({ kind: 'selection', op: 'copy' });
    clip.at = { x: 100, y: 100 };
    host.run({ kind: 'selection', op: 'duplicate' });
    expect(host.page.items()).toHaveLength(2);
    expect(host.undoLabel()).toBe('原地复制 1 个对象');
    const copy = host.page.items().map((i) => i.id).find((id) => id !== a)!;
    // 位移按屏幕算：`DUPLICATE_OFFSET_PX` 像素在当前缩放下的世界量，与指针停在哪无关
    const step = DUPLICATE_OFFSET_PX / host.page.scale;
    expect(spot(host.page, copy)).toEqual({ x: step, y: -step });
  });

  it('原地复制吃当前选择集、不吃剪贴板，也不反手换掉剪贴板', () => {
    const { host, clip, points } = makeHost();
    const [a, b] = points(2);
    host.run({ kind: 'object', op: 'select', ids: [a] });
    host.run({ kind: 'selection', op: 'copy' });
    const copied = clip.frag;
    host.run({ kind: 'object', op: 'select', ids: [b] });
    host.run({ kind: 'selection', op: 'duplicate' });
    expect(host.page.items()).toHaveLength(3);
    const step = DUPLICATE_OFFSET_PX / host.page.scale;
    const twin = host.page.items().map((i) => i.id).find((id) => id !== a && id !== b)!;
    // 贴的是**选中的那一个**：剪贴板里那条 Ctrl+C 的东西与此无关
    expect(spot(host.page, twin)).toEqual({ x: spot(host.page, b).x + step, y: spot(host.page, b).y - step });
    // 剪贴板没被换掉：按 Ctrl+D 不该把用户下一次 Ctrl+V 正要贴的那一批悄悄改了
    expect(clip.frag).toBe(copied);
    host.undo();
    clip.at = spot(host.page, a);
    host.run({ kind: 'selection', op: 'paste' });
    expect(host.page.items()).toHaveLength(3);
  });

  it('跨页粘贴：新页从 1 开始编号，撤销跳到它发生的那一页并把贴出来的那几个删掉（#105）', () => {
    const { host, points } = makeHost();
    const ids = points(2);
    host.run({ kind: 'selection', op: 'all' });
    host.run({ kind: 'selection', op: 'copy' });
    host.run({ kind: 'page', op: 'new' });
    host.run({ kind: 'selection', op: 'paste' });
    expect(host.page.items().map((i) => i.id)).toEqual([1, 2]);
    expect(host.doc.page(1)?.items().map((i) => i.id)).toEqual(ids);
    host.run({ kind: 'page', op: 'goto', index: 0 });
    host.undo();
    expect(host.doc.currentId).toBe(2);
    expect(host.page.items()).toHaveLength(0);
    expect(host.doc.page(1)?.items()).toHaveLength(2);
  });
});

describe('M5 的槽位：有提示，无副作用', () => {
  it('空栈上的撤销不沉默，也不动文档', () => {
    const { host, log, points } = makeHost();
    const ids = points(2);
    host.run({ kind: 'history', op: 'undo' });
    expect(log.notices).toEqual(['没有可撤销的一步']);
    expect(host.page.items().map((i) => i.id).sort((x, y) => x - y)).toEqual([...ids].sort((x, y) => x - y));
  });

  /**
   * 词表里每一个「按下去没有东西可动」的入口。逐条在新页面上派发一次：
   * 断言的不是文案措辞（那会逼着每个改动都来改测试），而是**必须留下一句话**——
   * 静默的按钮会让人以为软件坏了，而一句「剪贴板是空的」或「没有可重做的一步」把期望移到了正确的地方。
   * 三种原因各占一行：这一步做不了（空栈）、缺少操作对象（没选中）、没有素材（剪贴板是空的）。
   */
  const UNSILENT: readonly { readonly action: UiAction; readonly say: string }[] = [
    { action: { kind: 'history', op: 'undo' }, say: '没有可撤销的一步' },
    { action: { kind: 'history', op: 'redo' }, say: '没有可重做的一步' },
    { action: { kind: 'selection', op: 'paste' }, say: '剪贴板是空的' },
    { action: { kind: 'selection', op: 'duplicate' }, say: '先选中对象' },
    { action: { kind: 'selection', op: 'copy' }, say: '先选中对象' },
    { action: { kind: 'selection', op: 'cut' }, say: '先选中对象' },
    { action: { kind: 'view', op: 'zoomFit' }, say: '还没有可放大的对象' },
    { action: { kind: 'mode', mode: 'font' }, say: '文档属性' },
    { action: { kind: 'object', op: 'delete' }, say: '先选中对象' },
    { action: { kind: 'object', op: 'animation', ids: [1], on: true }, say: '当不了驱动量' },
    // M5-D 那四条「按下没有东西可动」的动画入口。`anim:play` 的两种失败各有说法：
    // 「没人报名」是用户还没配，「报了名都动画不了」是对象被改成了不能当驱动的样子——混成一句就都得去猜
    { action: { kind: 'anim', op: 'play' }, say: '没有报名参与动画的对象' },
    { action: { kind: 'anim', op: 'toggle' }, say: '没有报名参与动画的对象' },
    { action: { kind: 'anim', op: 'stop' }, say: '没有放着' },
    { action: { kind: 'anim', op: 'record' }, say: '没什么可记录的' },
    { action: { kind: 'anim', op: 'duration', value: '3' }, say: '没带上对象 id' }
  ];

  it('未接通的入口都会说话', () => {
    for (const { action, say } of UNSILENT) {
      const { host, log } = makeHost();
      host.run(action);
      expect(log.notices, `${JSON.stringify(action)} 应当留下一句话`).toHaveLength(1);
      expect(log.notices[0]).toContain(say);
    }
  });
});

/**
 * 动画落地（2.15，M5-D）。
 *
 * 时钟本身的数学在 `test/document/animation.test.ts`（那一层是纯函数，不需要动作词表）。
 * 这里核对的是**动作到播放器的那一层翻译**，钉住四条：
 * 1. 控制类动作只动播放器，不动文档——「动画不改变文件数据」的另一半；
 * 2. 逐格配置只动会话，不进撤销栈（#116）；
 * 3. 「记录当前状态」是唯一那条改文档的路，而且事前快照与动画无关（#118）；
 * 4. 任何一次文档变更之前先装回（那道闸在 `app.ts`，这里的假宿主按同一形状抄了一遍）。
 */
describe('M5-D：动画', () => {
  /** 一页两种驱动量：线段上的点 + 一个参数，两个都报好名 */
  function drivers() {
    const made = makeHost();
    const { host, page } = made;
    const a = page.add(free(0, 0)).id;
    const b = page.add(free(4, 0)).id;
    const seg = page.add({ type: ObjType.SEGMENT, value: {} } as Params, [a, b]).id;
    const onPath = page.add({ type: ObjType.POINT_ON_PATH, value: { t: 0 } } as Params, [seg]).id;
    const param = page.add(parameter(), []).id;
    host.run({ kind: 'object', op: 'animation', ids: [onPath, param], on: true });
    return { ...made, a, b, seg, onPath, param };
  }
  /** 路径上的点此刻在第几参数（0..1）。直接读 params：那是文档里的那个数，不是界面算出来的副本 */
  const tOf = (page: Page, id: number): number => (page.scene.node(id)?.params.value as { t: number }).t;
  const vOf = (page: Page, id: number): number => (page.scene.node(id)?.params.value as { value: number }).value;

  it('播放只动播放器：文档一格没变，撤销栈一格没多', () => {
    const { host, anim, history, page } = drivers();
    const depth = history.depth;
    host.run({ kind: 'anim', op: 'play' });
    expect(anim.playing).toBe(true);
    expect(history.depth).toBe(depth);
    expect(page.items().length).toBe(5);
    host.run({ kind: 'anim', op: 'pause' });
    expect(anim.playing).toBe(false);
    expect(history.depth).toBe(depth);
  });

  it('toggle 两条路各说各的话：起来是「开始」，下去是「已暂停」', () => {
    const { host, log, anim } = drivers();
    host.run({ kind: 'anim', op: 'toggle' });
    expect([anim.playing, log.notices.at(-1)] as [boolean, string]).toEqual([true, expect.stringContaining('开始动画：2 个驱动量')]);
    host.run({ kind: 'anim', op: 'toggle' });
    expect([anim.playing, log.notices.at(-1)] as [boolean, string]).toEqual([false, expect.stringContaining('已暂停')]);
  });

  it('停止把驱动量装回播放之前，并说清文件数据没动', () => {
    const { host, log, anim, page, onPath, param } = drivers();
    host.run({ kind: 'anim', op: 'play' });
    // 0.25 秒正好是 `advance` 单帧的上限（`MAX_FRAME_SECONDS`），于是这一帧的数能直接手算：
    // 默认时长 4 秒 ⇒ 相位 0.0625 ⇒ 线段上的点在 0.0625、参数在 0 + 2×0.0625
    anim.advance(0.25);
    expect([tOf(page, onPath), vOf(page, param)]).toEqual([0.0625, 0.125]);
    host.run({ kind: 'anim', op: 'stop' });
    expect([tOf(page, onPath), vOf(page, param)]).toEqual([0, 1]);
    expect(host.page.metaOf(onPath).animated).toBe(true);
    expect(log.notices.at(-1)).toContain('文件数据没动');
  });

  it('倍率只夹数不重播；非法输入退回默认', () => {
    const { host, anim } = drivers();
    host.run({ kind: 'anim', op: 'rate', value: '3' });
    expect(anim.speedRate).toBe(3);
    host.run({ kind: 'anim', op: 'rate', value: '99' });
    expect(anim.speedRate).toBe(8);
    host.run({ kind: 'anim', op: 'rate', value: '许多' });
    expect(anim.speedRate).toBe(1);
  });

  it('逐格配置落进会话：文档没动、撤销栈没长、面板读得到新值', () => {
    const { host, anim, history, page, onPath } = drivers();
    const depth = history.depth;
    host.run({ kind: 'anim', op: 'duration', id: onPath, value: '10' });
    host.run({ kind: 'anim', op: 'loop', id: onPath, value: 'bounce' });
    host.run({ kind: 'anim', op: 'ease', id: onPath, value: 'easeInOut' });
    host.run({ kind: 'anim', op: 'from', id: onPath, value: '0.2' });
    host.run({ kind: 'anim', op: 'to', id: onPath, value: '0.8' });
    expect(anim.configOf(onPath)).toEqual({ duration: 10, loop: 'bounce', ease: 'easeInOut', from: 0.2, to: 0.8 });
    expect([history.depth, tOf(page, onPath)]).toEqual([depth, 0]);
    // 「按对象自己的区间」退回的是宿主路径的定义域，不是 0..1 这份写死的默认
    host.run({ kind: 'anim', op: 'resetRange', id: onPath });
    expect(anim.configOf(onPath)?.from).toBe(0);
    expect(anim.configOf(onPath)?.to).toBe(1);
    // 面板那一本账跟着变：属性面板上的「单次时长」显示的就是会话里这一格（#84 的同一份真值）
    const rows = host.panelInput().objects.find((o) => o.id === onPath)?.anim;
    expect(rows?.duration).toBe(10);
  });

  it('记录当前状态是唯一那条改文档的路：事前快照与动画无关，撤销撤回到播放之前', () => {
    const { host, anim, history, page, onPath, param } = drivers();
    const depth = history.depth;
    host.run({ kind: 'anim', op: 'play' });
    anim.advance(0.25);
    const held = { t: tOf(page, onPath), v: vOf(page, param) };
    host.run({ kind: 'anim', op: 'record' });
    expect(history.depth).toBe(depth + 1);
    // 记完接着放：「记录」不是「暂停」的别名（2.15）
    expect(anim.playing).toBe(true);
    expect([tOf(page, onPath), vOf(page, param)]).toEqual([held.t, held.v]);
    // 停止装回的是**记录之后**那一份，不是播放之前——否则「记下来」这一笔会被下一次停止偷偷抹掉
    host.run({ kind: 'anim', op: 'stop' });
    expect([tOf(page, onPath), vOf(page, param)]).toEqual([held.t, held.v]);
    // 撤销这一笔才回到播放之前（事前快照里没有动画帧，#118）
    host.undo();
    expect([tOf(page, onPath), vOf(page, param)]).toEqual([0, 1]);
  });

  it('没在放时记录不改文档也不占撤销格', () => {
    const { host, log, history } = drivers();
    const depth = history.depth;
    host.run({ kind: 'anim', op: 'record' });
    expect([history.depth, log.notices.at(-1)] as [number, string]).toEqual([depth, expect.stringContaining('没什么可记录的')]);
  });

  it('任何一次文档变更之前先装回：动画放着时改样式，画面交还给文档', () => {
    const { host, anim, history, page, onPath } = drivers();
    host.run({ kind: 'anim', op: 'play' });
    anim.advance(0.25);
    expect(tOf(page, onPath)).toBeGreaterThan(0);
    const depth = history.depth;
    host.run({ kind: 'object', op: 'style', ids: [onPath], style: { lineWidth: 4 } });
    expect(anim.playing).toBe(false);
    expect(tOf(page, onPath)).toBe(0);
    // 栈上只多了「样式」那一格：中途那一帧没被记进去，撤销撤掉的是样式而不是某一帧
    expect(history.depth).toBe(depth + 1);
    host.undo();
    expect(host.page.styleOf(onPath).lineWidth).not.toBe(4);
    expect(tOf(page, onPath)).toBe(0);
  });

  it('换页停播放并忘掉会话配置：id 是页内的（#117）', () => {
    const { host, anim, page, onPath } = drivers();
    host.run({ kind: 'anim', op: 'duration', id: onPath, value: '10' });
    host.run({ kind: 'anim', op: 'play' });
    host.run({ kind: 'page', op: 'new' });
    expect(anim.playing).toBe(false);
    expect(host.page.items().length).toBe(0);
    host.run({ kind: 'page', op: 'prev' });
    // 回到原来那一页：对象还在，但那份按时长配好的会话账已经作废（同号是另一个对象）
    expect(tOf(host.page, onPath)).toBe(0);
    expect(anim.configOf(onPath)?.duration).not.toBe(10);
    expect(page.items().length).toBe(5);
  });
});
