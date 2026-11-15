/**
 * 界面外壳的「壳」（M4-G-2）：把 `src/ui/` 那份数据模型画成 DOM，再把点击折回 `UiAction`。
 *
 * 三条硬规矩，都是这一层能读下去的前提：
 * 1. **不自己列功能清单**。菜单栏来自 `MENUS`、左列工具来自 `menuById('tools')`、图标栏与状态栏的按钮
 *    来自 `ALL_ENTRIES` 的对应面、属性行与对象行来自 `propertyGroups()` / `objectRows()`。
 *    这里一个 `if (id === 'xxx')` 都不该有——有了就会出现「菜单里有、面板里也有、两边说的是两件事」。
 * 2. **不改文档**。一切变更都交回 `host.run(action)`（#84），由 `actions.ts` 那一处落地。
 * 3. **不存业务状态**。面板宽度、折叠、显隐属偏好（`UiPrefs`），页面对象属 `Page`；
 *    这个类只持有 DOM 引用与「当前开着哪个菜单」这一条瞬时界面态。
 */

import { rgbaToCss } from '../render/theme';
import { GRID_MODE } from '../io/gsb/model';
import {
  ALL_ENTRIES,
  MENUS,
  PANEL_SHORT,
  PANEL_TITLES,
  GRID_MODE_LABELS,
  contextMenuFor,
  hintsFor,
  menuById,
  pathOf,
  withHistoryLabels,
  type ContextClass,
  type MenuId,
  type MenuItem
} from '../ui/menu';
import { gridModeNameOf, type GridModeName, type PanelId, type UiAction } from '../ui/action';
import { objectRows, propertyGroups, type ObjectRow } from '../ui/panel';
import { PANEL_SIZE_LIMITS, type PanelLayout } from '../ui/prefs';
import { isEditingIn, makeButton, rowControl } from './row_control';
import type { ShellHost } from './host';

/** 外壳要的那几个节点。`main.ts` 负责按 id 取齐——与 `app.ts` 同一套约定 */
export interface ChromeDom {
  readonly root: HTMLElement;
  readonly menubar: HTMLElement;
  readonly tabs: HTMLElement;
  readonly rail: HTMLElement;
  readonly palette: HTMLElement;
  readonly props: HTMLElement;
  readonly objects: HTMLElement;
  /** 状态栏那一整条（`chrome.statusbar` 收的是它；`meter` 只是里面那格读数） */
  readonly strip: HTMLElement;
  readonly meter: HTMLElement;
  /** 浮层：菜单弹出与右键菜单共用一个容器（同一时刻只可能开着一个） */
  readonly pop: HTMLElement;
}

/** 按钮工厂在 `row_control.ts`（面板、对话框、图标栏共用一份），这里只是起个短名字 */
const button = makeButton;

const PROP_PANEL: PanelId = 'properties';
const OBJ_PANEL: PanelId = 'objects';
const TOOL_PANEL: PanelId = 'tools';

/** 浮层与视口边缘留的那一格（布局常量归布局层，禁止事项 4） */
const POP_EDGE_PX = 8;

/** 把 `pos` 处放一个 `size` 长的东西收进 `extent` 里：先保边缘，再让它别顶出对面（放不下时靠 `max-height` 滚动） */
const clampToViewport = (pos: number, size: number, extent: number): number => Math.min(Math.max(pos, POP_EDGE_PX), Math.max(POP_EDGE_PX, extent - size - POP_EDGE_PX));

export class Chrome {
  private openMenuId: MenuId | null = null;
  /** 当前浮层的层级：菜单弹出显示「返回」，右键菜单不需要 */
  private popStack: (readonly MenuItem[])[] = [];
  private toolButtons = new Map<string, HTMLButtonElement>();
  private railButtons = new Map<PanelId, HTMLButtonElement>();
  private menuButtons = new Map<string, HTMLButtonElement>();
  /**
   * 折叠的工具分组（M10）：**会话内视图状态**，跨菜单/工具箱重建保持，不进撤销栈、不改文档、
   * 不进 `UiPrefs`、不进 `.gsb`（与 #116 动画配置同一条界线，登记在 `LAYOUT.md` §9）。
   * 默认空 = 全展开，于是既有的 209 条浏览器断言看到的仍是老样子。
   */
  private collapsedGroups = new Set<string>();
  /** 上一次贴出来的页序。标签是清单的投影，只有清单真的变了才重建 DOM */
  private tabOrder = '';
  /** 面板尺寸拖拽中的那一块（`pointermove` 期间要认得是谁在被拉） */
  private resizing: { panel: PanelId; axis: 'x' | 'y'; from: number; start: number } | null = null;
  private pointerText = '';
  /** 状态栏读数里除指针那一段之外的部分：`sync` 时算好，`refreshReadout` 只拼接 */
  private readoutBase = '';

  constructor(
    private readonly dom: ChromeDom,
    private readonly host: ShellHost
  ) {
    this.buildMenubar();
    this.buildRail();
    this.buildPalette();
    this.buildTabs();
    this.buildMeter();
    this.wireGlobal();
  }

  /* ---------------------------------------------------------------- 构建一次 */

  private buildMenubar(): void {
    const frag = document.createDocumentFragment();
    for (const menu of MENUS) {
      const b = button(menu.title, 'menu-title');
      b.dataset['menu'] = menu.id;
      b.setAttribute('aria-haspopup', 'true');
      b.addEventListener('click', () => {
        if (this.openMenuId === menu.id) this.closePop();
        else this.openMenu(menu.id);
      });
      frag.appendChild(b);
      this.menuButtons.set(menu.id, b);
    }
    this.dom.menubar.replaceChildren(frag);
    this.dom.menubar.setAttribute('role', 'menubar');
  }

  /** 图标栏 = `ALL_ENTRIES` 里 `surface === 'rail'` 的那几条，一条不多一条不少 */
  private buildRail(): void {
    const frag = document.createDocumentFragment();
    for (const entry of ALL_ENTRIES.filter((e) => e.surface === 'rail')) {
      const panel = (entry.action as { panel: PanelId }).panel;
      const b = button(PANEL_SHORT[panel], 'rail-btn');
      b.dataset['panel'] = panel;
      b.title = `${PANEL_TITLES[panel]}：${pathOf(entry)}`;
      b.addEventListener('click', () => this.host.run(entry.action));
      frag.appendChild(b);
      this.railButtons.set(panel, b);
    }
    // 菜单栏是可以关掉的（4.2），而「偏好设置…」与「重置界面布局」都住在菜单栏里：关掉的瞬间就没有回来的路。
    // 图标栏因此常备一颗齿轮，只在菜单栏不在时露脸（显隐由 CSS 的 `:has(> .menubar.hidden)` 决定，代码里不问）
    const gear = button('⚙', 'rail-btn rail-prefs');
    gear.dataset['role'] = 'prefs';
    gear.title = '偏好设置（菜单栏关掉时的退路）';
    gear.setAttribute('aria-label', '偏好设置');
    gear.addEventListener('click', () => this.host.run({ kind: 'dialog', which: 'preferences' }));
    frag.appendChild(gear);
    this.dom.rail.replaceChildren(frag);
  }

  /** 左列工具 = 「工具」菜单的那批项。菜单与工具栏因此永远同步（#83 说的就是这个） */
  private buildPalette(): void {
    const hints = hintsFor(this.host.prefs.shortcuts);
    const frag = document.createDocumentFragment();
    this.toolButtons = new Map();
    let body: HTMLElement | null = null;
    for (const item of hints(menuById('tools').items)) {
      if (item.action === undefined || item.action.kind !== 'tool') continue;
      if (item.groupTitle !== undefined && item.groupId !== undefined) {
        const group = this.groupNode(item.groupTitle, item.groupId, 'tool-group');
        frag.appendChild(group.wrap);
        body = group.body;
      }
      const b = button(item.label, 'tool-btn');
      b.dataset['tool'] = item.action.toolId;
      b.title = item.shortcutHint === undefined ? item.label : `${item.label}（${item.shortcutHint}）`;
      b.addEventListener('click', () => this.host.run(item.action!));
      (body ?? frag).appendChild(b);
      this.toolButtons.set(item.action.toolId, b);
    }
    this.dom.palette.replaceChildren(frag);
    this.applyGroupFolds(this.dom.palette);
  }

  /**
   * 标签栏（2.11）：一页一个标签，末尾一个「＋」。
   * 这里**不存第二份页序**：标签是从 `doc.pages()` 现取的投影，次序、页数、删除都只由容器说了算——
   * 存一份就会在撤销「删除页面」那一下与清单分家（那一步动的正是页的清单，#103）。
   * 页名与高亮每次同步重量（`syncTabs`），重建只在页序真的变了时发生。
   */
  private buildTabs(): void {
    const doc = this.host.doc;
    const pages = doc.pages();
    const frag = document.createDocumentFragment();
    pages.forEach((page, at) => {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'tab';
      tab.dataset['tab'] = String(at);
      // `title` 里带页号：它是不复用的（3.2），删了又撤回来还是同一个号——排查「撤销到哪一页去了」时只有它靠得住
      tab.title = `第 ${at + 1} / ${pages.length} 页 · 页号 ${page.pageId}`;
      tab.addEventListener('click', () => this.host.run({ kind: 'page', op: 'goto', index: at }));
      frag.appendChild(tab);
    });
    const add = button('＋', 'tab-add');
    add.title = '新建页面';
    add.addEventListener('click', () => this.host.run({ kind: 'page', op: 'new' }));
    frag.appendChild(add);
    this.dom.tabs.replaceChildren(frag);
  }

  /** 页序变了（增、删、排序、撤销页面操作）才重建标签。名字与高亮不在此列，那是 `syncTitles` 的活 */
  private syncTabs(): void {
    const order = this.host.doc.order().join(',');
    if (order === this.tabOrder) return;
    this.tabOrder = order;
    this.buildTabs();
  }

  /** 状态栏右段的读数与缩放按钮（缩放按钮同样取自 `ALL_ENTRIES`，与「显示」菜单同一批动作） */
  private buildMeter(): void {
    const frag = document.createDocumentFragment();
    const readout = document.createElement('span');
    readout.id = 'readout';
    readout.className = 'readout';
    frag.appendChild(readout);
    for (const entry of ALL_ENTRIES.filter((e) => e.surface === 'status')) {
      const b = button(entry.via[entry.via.length - 1] ?? '', 'mini');
      b.addEventListener('click', () => this.host.run(entry.action));
      frag.appendChild(b);
    }
    const fit = button('全图', 'mini');
    fit.title = '缩放到全图（显示 › 缩放到全图）';
    fit.addEventListener('click', () => this.host.run({ kind: 'view', op: 'zoomFit' }));
    frag.appendChild(fit);
    this.dom.meter.replaceChildren(frag);
  }

  private wireGlobal(): void {
    // 点浮层外面就关掉：菜单是临时态，不该需要「再按一次标题」才能收。
    // 右键不参与：右击那一下同时就是「打开上下文菜单」，两条规则若都收这句话，菜单会开了又立刻被自己关掉
    document.addEventListener('pointerdown', (e) => {
      if (e.button === 2) return;
      if (this.openMenuId === null && this.popStack.length === 0) return;
      const t = e.target as Node | null;
      if (t !== null && !this.dom.pop.contains(t) && !isMenuBarNode(this.dom.menubar, t)) this.closePop();
    });
    // Esc 不住在这里：`app.ts` 的退路是「浮层 → 对话框 → 中止构造」三段，两处各监听一次就会互相抢
    window.addEventListener('resize', () => this.applyLayout());
  }

  /* ------------------------------------------------------------------ 同步 */

  /** 文档、选择集、偏好任一变动之后调它。整个界面是这几份数据的函数（第 3 节 #75 的 DOM 侧版本） */
  sync(): void {
    const host = this.host;
    const input = host.panelInput();
    this.applyLayout();
    this.syncTabs();
    this.syncTitles();
    this.syncMenuStates();
    this.syncProps(input);
    this.syncObjects(input);
    this.syncReadout(input);
  }

  /** 面板显隐 / 折叠 / 尺寸：像素只从 `UiPrefs` 出来，写进 CSS 变量（禁止事项 4） */
  private applyLayout(): void {
    const prefs = this.host.prefs;
    const root = this.dom.root;
    root.classList.toggle('presentation', this.host.presentation);
    root.style.setProperty('--tools-w', `${prefs.panels[TOOL_PANEL].width}px`);
    root.style.setProperty('--props-h', `${prefs.panels[PROP_PANEL].height}px`);
    root.style.setProperty('--objects-h', `${prefs.panels[OBJ_PANEL].height}px`);
    root.style.setProperty('--dock-w', `${Math.max(prefs.panels[PROP_PANEL].width, prefs.panels[OBJ_PANEL].width)}px`);
    for (const id of [TOOL_PANEL, PROP_PANEL, OBJ_PANEL] as const) {
      const l = prefs.panels[id];
      root.classList.toggle(`hide-${id}`, !l.visible);
      root.classList.toggle(`fold-${id}`, l.collapsed);
    }
    for (const [id, b] of Array.from(this.railButtons)) {
      const l = prefs.panels[id];
      b.classList.toggle('on', l.visible && !l.collapsed);
      b.setAttribute('aria-pressed', String(l.visible));
    }
    this.dom.menubar.classList.toggle('hidden', !prefs.chrome.menubar);
    this.dom.tabs.classList.toggle('hidden', !prefs.chrome.tabbar);
    this.dom.strip.classList.toggle('hidden', !prefs.chrome.statusbar);
  }

  private syncTitles(): void {
    // 标签的文字与高亮每次都重量：名字可能被「重命名页面」或撤销改掉，而高亮跟着的是清单的焦点，
    // 两者都不是这里能猜的——猜一次就多一份真值
    const doc = this.host.doc;
    const tabs = this.dom.tabs.querySelectorAll<HTMLElement>('.tab');
    doc.pages().forEach((page, at) => {
      const tab = tabs[at];
      if (tab === undefined) return;
      tab.textContent = page.name;
      tab.classList.toggle('active', at === doc.index);
      tab.setAttribute('aria-current', at === doc.index ? 'page' : 'false');
    });
    for (const [id, b] of Array.from(this.toolButtons)) {
      b.classList.toggle('active', id === this.currentToolId());
    }
  }

  /** 工具高亮：`ShellHost` 没暴露 `ToolMachine`，所以由 App 把 id 写在 root 的 data 上（单一来源，不另存一份） */
  private currentToolId(): string {
    return this.dom.root.dataset['tool'] ?? 'select';
  }

  /**
   * 菜单项的勾选态：全部从文档 / 偏好现算，界面不缓存「上一次是什么」。
   * 判据只有 `isChecked` 一处——菜单、右键菜单、面板三处都读它，所以不会出现「面板里勾着、菜单里没勾」。
   */
  private syncMenuStates(): void {
    // `forEach` 而不是 `for…of`：`tsconfig.web.json` 的 lib 里有 DOM 但没有 DOM.Iterable（#64 的那份配置）
    this.dom.pop.querySelectorAll<HTMLElement>('[data-key]').forEach((item) => {
      const on = this.isChecked(itemActionOf(item));
      item.classList.toggle('checked', on);
      item.setAttribute('aria-checked', String(on));
    });
  }

  private isChecked(action: UiAction | null): boolean {
    if (action === null) return false;
    const host = this.host;
    switch (action.kind) {
      case 'flag':
        return host.page.pageFlag(action.flag);
      case 'panel':
        return action.panel !== 'all' && host.prefs.panels[action.panel].visible;
      case 'view':
        return action.op === 'gridMode' && action.mode !== undefined && host.page.view.gridMode === GRID_MODE[action.mode];
      case 'mode':
        if (action.mode === 'snap') return host.page.docs.snapEnabled;
        if (action.mode === 'snapGrid') return host.page.docs.snapToGrid;
        if (action.mode === 'snapObject') return host.page.docs.snapToObject;
        if (action.mode === 'presentation') return host.presentation;
        return false;
      case 'object':
        return false;
      default:
        return false;
    }
  }

  private syncProps(input: ReturnType<ShellHost['panelInput']>): void {
    // 焦点还在面板里就别重画：换掉一个 `<input type=color>` 会连带关掉它的取色器，
    // 而取色器是边拖边发 `input` 的——每发一次就重建一次，等于用户拖不动那个色轮
    if (isEditingIn(this.dom.props)) return;
    const groups = propertyGroups(input);
    const frag = document.createDocumentFragment();
    for (const g of groups) {
      const box = document.createElement('section');
      box.className = 'group';
      box.dataset['group'] = g.id;
      const h = document.createElement('h3');
      h.textContent = g.title;
      box.appendChild(h);
      for (const r of g.rows) box.appendChild(rowControl(r, (action) => this.host.run(action)));
      frag.appendChild(box);
    }
    this.dom.props.replaceChildren(frag);
  }

  private syncObjects(input: ReturnType<ShellHost['panelInput']>): void {
    const rows = objectRows(input);
    const frag = document.createDocumentFragment();
    for (const r of rows) frag.appendChild(this.objectNode(r));
    if (rows.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = '这一页还没有可显示的对象';
      frag.appendChild(empty);
    }
    this.dom.objects.replaceChildren(frag);
  }

  private objectNode(r: ObjectRow): HTMLElement {
    const li = document.createElement('div');
    li.className = 'obj';
    li.dataset['id'] = String(r.id);
    li.classList.toggle('sel', r.selected);
    li.classList.toggle('invalid', r.invalid);
    const sw = document.createElement('span');
    sw.className = 'swatch-dot';
    sw.style.background = rgbaToCss(r.color);
    li.appendChild(sw);
    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'obj-name';
    name.textContent = r.name;
    name.title = `${r.typeName} #${r.id}${r.invalid ? '（已失效，保留最后有效几何）' : ''}`;
    name.addEventListener('click', (e) => {
      const a = r.selectAction;
      // Shift = 加选（2.12）：同一份行数据，只是把动作换成 toggle——`actionKey` 因此不变（#84）
      this.host.run(e.shiftKey && a.kind === 'object' ? { ...a, on: 'toggle' } : a);
    });
    li.appendChild(name);
    const type = document.createElement('span');
    type.className = 'obj-type mono';
    type.textContent = r.typeName;
    li.appendChild(type);
    for (const a of r.actions) {
      const b = button(opGlyph(a), 'obj-btn');
      const op = a.kind === 'object' ? a.op : '';
      b.title = op === 'visible' ? (r.visible ? '隐藏' : '显示') : op === 'locked' ? (r.locked ? '解锁' : '锁定') : '删除';
      b.classList.toggle('off', op === 'visible' ? !r.visible : op === 'locked' ? !r.locked : false);
      b.addEventListener('click', () => this.host.run(a));
      li.appendChild(b);
    }
    return li;
  }

  private syncReadout(input: ReturnType<ShellHost['panelInput']>): void {
    // 不用百分比：#52 把 1:1 定成「1 世界单位 = 1 CSS 像素」，而默认取景是 40 px/单位，
    // 于是默认值会显示成 4000%——一个用户不会相信的数。直接报那两个量纲相除的结果
    const zoom = this.host.page.scale >= 10 ? Math.round(this.host.page.scale) : Math.round(this.host.page.scale * 100) / 100;
    const grid = GRID_MODE_LABELS[gridModeName(this.host.page.view.gridMode)];
    this.readoutBase = `缩放 ${zoom} px/单位 · ${input.selection.length}/${input.page.objectCount} 选中 · 网格 ${grid}`;
    this.refreshReadout();
  }

  /**
   * 只重写状态栏那一格文本。指针移动与滚轮缩放每帧都在发生，而它们改的就是这一个数——
   * 为它跑一遍 `sync()`（重建面板与列表）是把 60 帧/秒的活儿花在没人看的地方。
   */
  refreshReadout(): void {
    const readout = this.dom.meter.querySelector<HTMLElement>('#readout');
    if (readout !== null) readout.textContent = this.readoutBase + (this.pointerText === '' ? '' : ` · ${this.pointerText}`);
  }

  /** 指针世界坐标（App 在 move 时推进来）。放在状态栏是 4.5 的「状态栏：坐标 / 缩放 / 选中信息」 */
  setPointer(text: string): void {
    this.pointerText = text;
    this.refreshReadout();
  }

  /* ------------------------------------------------------------------ 浮层 */

  private openMenu(menuId: MenuId): void {
    const menu = menuById(menuId);
    this.openMenuId = menuId;
    this.popStack = [menu.items];
    this.renderPop();
    const anchor = this.menuButtons.get(menuId);
    if (anchor !== undefined) {
      const box = anchor.getBoundingClientRect();
      this.placePop(Math.round(box.left), Math.round(box.bottom));
    } else {
      this.placePop(POP_EDGE_PX, POP_EDGE_PX);
    }
    this.dom.pop.setAttribute('role', 'menu');
    for (const [id, b] of Array.from(this.menuButtons)) b.classList.toggle('open', id === menuId);
    this.syncMenuStates();
  }

  /**
   * 把浮层放到视口里（放不下的那部分得能滚到）。
   * 「显示」菜单有 24 项，比 700 px 的窗口还高：照锚点直接铺开，底部几项就画在屏幕外，
   * 而 4.1 要求每项两步可达——**鼠标够不着的菜单项等于没有这一项**。
   */
  private placePop(x: number, y: number): void {
    const pop = this.dom.pop;
    pop.hidden = false;
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const room = Math.max(0, window.innerHeight - POP_EDGE_PX * 2);
    pop.style.maxHeight = h > room ? `${Math.floor(room)}px` : '';
    pop.style.overflowY = h > room ? 'auto' : '';
    pop.style.left = `${Math.round(clampToViewport(x, w, window.innerWidth))}px`;
    pop.style.top = `${Math.round(clampToViewport(y, Math.min(h, room), window.innerHeight))}px`;
  }

  private renderPop(): void {
    const items = this.popStack[this.popStack.length - 1] ?? [];
    const hints = hintsFor(this.host.prefs.shortcuts);
    // 撤销/重做那两项的文案来自撤销栈（第 6 章），每次展开菜单现问一次，所以打开时看到的是当下
    const labels = withHistoryLabels({ undo: this.host.undoLabel(), redo: this.host.redoLabel() });
    const frag = document.createDocumentFragment();
    if (this.popStack.length > 1) {
      const back = button('‹ 返回', 'pop-back');
      back.addEventListener('click', () => {
        this.popStack = this.popStack.slice(0, -1);
        this.renderPop();
        this.syncMenuStates();
      });
      frag.appendChild(back);
    }
    let body: HTMLElement | null = null;
    for (const item of labels(hints(items))) {
      // 分隔线必须进 frag（原来 append 到 this.dom.pop，会在 replaceChildren 时被冲掉——既有 bug）
      if (item.separatorBefore) {
        const hr = document.createElement('hr');
        hr.className = 'sep';
        frag.appendChild(hr);
      }
      if (item.groupTitle !== undefined && item.groupId !== undefined) {
        const group = this.groupNode(item.groupTitle, item.groupId, 'pop-group');
        frag.appendChild(group.wrap);
        body = group.body;
      }
      // 非工具项（编辑/显示/帮助菜单、右键菜单）没有 groupId，回到浮层根并断开当前组，
      // 免得后面万一再出现工具项时错挂到上一组的 body 里
      if (item.groupId === undefined) body = null;
      (body ?? frag).appendChild(this.popNode(item));
    }
    this.dom.pop.replaceChildren(frag);
    this.applyGroupFolds(this.dom.pop);
  }

  /**
   * 一个可折叠的分组容器。组标题**不是 `<button>`**：验收脚本 `clickByText` 按 `#pop button` 找，
   * 标题若是按钮就会被误命中（点「基础构造」结果选中了标题而不是工具）。用带 `role="button"` 的
   * `div[data-group-head]` + `tabindex`，既能键盘聚焦又不进按钮集合。
   * `wrap / body` 两级：`body` 里的项在折叠时整块 `hidden`，标题留着给用户点开。
   */
  private groupNode(title: string, gid: string, cls: string): { readonly wrap: HTMLElement; readonly body: HTMLElement } {
    const wrap = document.createElement('div');
    wrap.className = cls;
    wrap.dataset['group'] = gid;
    const head = document.createElement('div');
    head.className = `${cls}-head`;
    head.dataset['groupHead'] = gid;
    head.setAttribute('role', 'button');
    head.tabIndex = 0;
    const caret = document.createElement('span');
    caret.className = `${cls}-caret`;
    const label = document.createElement('span');
    label.textContent = title;
    head.append(caret, label);
    const toggle = (): void => {
      if (this.collapsedGroups.has(gid)) this.collapsedGroups.delete(gid);
      else this.collapsedGroups.add(gid);
      // 同一组可能同时出现在工具箱与菜单浮层里，两处一起跟随
      this.applyGroupFolds(this.dom.palette);
      this.applyGroupFolds(this.dom.pop);
    };
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        toggle();
      }
    });
    const body = document.createElement('div');
    body.className = `${cls}-body`;
    body.dataset['groupBody'] = gid;
    wrap.append(head, body);
    return { wrap, body };
  }

  /** 把会话内的折叠状态投影到某个容器里的所有分组（菜单重建后也照旧） */
  private applyGroupFolds(root: HTMLElement): void {
    root.querySelectorAll<HTMLElement>('[data-group-body]').forEach((body) => {
      const gid = body.dataset['groupBody'] ?? '';
      const collapsed = this.collapsedGroups.has(gid);
      body.hidden = collapsed;
      const head = root.querySelector<HTMLElement>(`[data-group-head="${gid}"]`);
      const caret = head?.querySelector<HTMLElement>(`.pop-group-caret, .tool-group-caret`);
      if (caret !== null && caret !== undefined) caret.textContent = collapsed ? '▸' : '▾';
      head?.setAttribute('aria-expanded', String(!collapsed));
    });
  }

  private popNode(item: MenuItem): HTMLElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pop-item';
    b.dataset['key'] = item.id;
    const mark = document.createElement('span');
    mark.className = 'mark';
    b.appendChild(mark);
    const text = document.createElement('span');
    text.className = 'pop-label';
    text.textContent = item.label;
    b.appendChild(text);
    const hint = document.createElement('span');
    hint.className = 'pop-hint mono';
    hint.textContent = item.shortcutHint ?? '';
    b.appendChild(hint);
    if (item.pending !== undefined) {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = '待接';
      b.appendChild(tag);
      b.title = item.pending;
    }
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (item.children !== undefined) {
        this.popStack = [...this.popStack, item.children];
        this.renderPop();
        this.syncMenuStates();
        return;
      }
      if (item.action !== undefined) {
        setActionOnNode(b, item.action);
        this.host.run(item.action);
      }
      if (this.openMenuId !== null) this.closePop();
    });
    if (item.children !== undefined) {
      const arrow = document.createElement('span');
      arrow.className = 'arrow';
      arrow.textContent = '›';
      b.appendChild(arrow);
    }
    return b;
  }

  /** 右键菜单（4.3 的长按与右击的落点）。内容取自 `contextMenuFor`，动作集与菜单一致（#84） */
  showContextMenu(cls: ContextClass, x: number, y: number): void {
    this.openMenuId = null;
    this.popStack = [contextMenuFor(cls)];
    this.renderPop();
    this.placePop(Math.round(x), Math.round(y));
    this.dom.pop.setAttribute('role', 'menu');
    this.syncMenuStates();
  }

  closePop(): void {
    this.openMenuId = null;
    this.popStack = [];
    this.dom.pop.hidden = true;
    this.dom.pop.replaceChildren();
    for (const [, b] of Array.from(this.menuButtons)) b.classList.remove('open');
  }

  /* -------------------------------------------------------------- 面板拖拽 */

  /**
   * 分隔条由 `main.ts` 在装配时挂：`panel` 是哪一块、`axis` 决定拉宽还是拉高。
   * 拖完才落盘（`setPrefs` 里写 localStorage），拖动过程中只改 CSS 变量——
   * 一次拖动产生几百个 pointermove，若每条都写 localStorage，偏好文件会被写成一份日志。
   */
  beginResize(panel: PanelId, axis: 'x' | 'y', startPx: number): void {
    const l = this.host.prefs.panels[panel];
    this.resizing = { panel, axis, from: axis === 'x' ? l.width : l.height, start: startPx };
    // 拖动期间关掉面板动效：分隔条必须贴在光标上，慢 180ms 就被读成「卡」而不是「动效」（4.4）
    this.dom.root.classList.add('resizing');
  }

  dragResize(px: number): void {
    const r = this.resizing;
    if (r === null) return;
    const limits = PANEL_SIZE_LIMITS[r.panel];
    const size = clamp(r.from + (px - r.start), r.axis === 'x' ? limits.minWidth : limits.minHeight, r.axis === 'x' ? limits.maxWidth : limits.maxHeight);
    // 拖动期间只动 CSS：偏好等松手再写，避免每次 pointermove 都落一次盘。
    // 工具栏只拖宽——它的高由画布那一行决定，写一个没人读的 `--tools-h` 会变成「拖动了、其实什么都没发生」（#97）
    this.dom.root.style.setProperty(r.axis === 'x' ? (r.panel === PROP_PANEL || r.panel === OBJ_PANEL ? '--dock-w' : '--tools-w') : r.panel === PROP_PANEL ? '--props-h' : '--objects-h', `${size}px`);
  }

  endResize(px: number): void {
    const r = this.resizing;
    if (r === null) return;
    this.resizing = null;
    this.dom.root.classList.remove('resizing');
    const limits = PANEL_SIZE_LIMITS[r.panel];
    const size = clamp(r.from + (px - r.start), r.axis === 'x' ? limits.minWidth : limits.minHeight, r.axis === 'x' ? limits.maxWidth : limits.maxHeight);
    const l = this.host.prefs.panels[r.panel];
    const next: PanelLayout = r.axis === 'x' ? { ...l, width: size } : { ...l, height: size };
    this.host.setPrefs({ ...this.host.prefs, panels: { ...this.host.prefs.panels, [r.panel]: next } });
  }
}

function isMenuBarNode(bar: HTMLElement, n: Node): boolean {
  return bar === n || bar.contains(n);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** 编号认不出来时退回「无格线」：读到的 `grid_mode` 属数据问题，界面不该因此起不来 */
function gridModeName(code: number): GridModeName {
  return gridModeNameOf(code) ?? 'none';
}

function opGlyph(action: UiAction): string {
  if (action.kind !== 'object') return '·';
  return action.op === 'visible' ? '👁' : action.op === 'locked' ? '🔒' : action.op === 'delete' ? '✕' : '·';
}

/** `syncMenuStates` 要按 DOM 找回那条动作：点击时把 action 存在节点上，避免第二次推导（推导规则只该有一处） */
function setActionOnNode(node: HTMLElement, action: UiAction): void {
  (node as HTMLElement & { __action?: UiAction }).__action = action;
}

function itemActionOf(node: HTMLElement): UiAction | null {
  return (node as HTMLElement & { __action?: UiAction }).__action ?? null;
}

