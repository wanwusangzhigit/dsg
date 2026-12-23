/**
 * 界面外壳的「壳」（M4-G-2）：把 `src/ui/` 那份数据模型画成 DOM，再把点击折回 `UiAction`。
 *
 * 三条硬规矩，都是这一层能读下去的前提：
 * 1. **不自己列功能清单**。菜单栏来自 `MENUS`、左侧图标条与「工具文件夹」来自 `menuById(…)`、
 *    状态栏的按钮来自 `ALL_ENTRIES` 的对应面。这里一个 `if (id === 'xxx')` 都不该有——
 *    有了就会出现「菜单里有、工具条里也有、两边说的是两件事」。
 * 2. **不改文档**。一切变更都交回 `host.run(action)`（#84），由 `actions.ts` 那一处落地。
 * 3. **不存业务状态**。区带显隐属偏好（`UiPrefs`），页面对象属 `Page`；
 *    这个类只持有 DOM 引用与「当前开着哪个菜单」这一条瞬时界面态。
 */

import { GRID_MODE } from '../io/gsb/model';
import {
  ALL_ENTRIES,
  MENUS,
  GRID_MODE_LABELS,
  contextMenuFor,
  hintsFor,
  menuBarItems,
  menuById,
  withHistoryLabels,
  type ContextClass,
  type MenuId,
  type MenuItem
} from '../ui/menu';
import { gridModeNameOf, type GridModeName, type UiAction } from '../ui/action';
import { objectRows, propertyGroups, type PanelInput } from '../ui/panel';
import { rgbaToCss } from '../render/theme';
import { makeButton, rowControl } from './row_control';
import type { ShellHost } from './host';

/** 外壳要的那几个节点。`main.ts` 负责按 id 取齐——与 `app.ts` 同一套约定 */
export interface ChromeDom {
  readonly root: HTMLElement;
  readonly menubar: HTMLElement;
  readonly tabs: HTMLElement;
  readonly palette: HTMLElement;
  /** 右侧颜色与属性栏：行来自 `ui/panel.ts` 的 `propertyGroups`，控件与对话框共用 `row_control.ts` */
  readonly props: HTMLElement;
  /** 右侧下部的对象列表：行来自 `ui/panel.ts` 的 `objectRows`，可见/锁定直接改文档 */
  readonly objects: HTMLElement;
  /** 状态栏那一整条（`chrome.statusbar` 收的是它；`meter` 只是里面那格读数） */
  readonly strip: HTMLElement;
  readonly meter: HTMLElement;
  /** 浮层：菜单弹出 / 右键菜单 / 工具文件夹共用一个容器（同一时刻只可能开着一个） */
  readonly pop: HTMLElement;
}

/** 按钮工厂在 `row_control.ts`（对话框、工具条共用一份），这里只是起个短名字 */
const button = makeButton;

/** 工具文件夹里要摊开的四个菜单：`ui/tool_groups.ts` 的 13 个语义组恰好按这个次序连续排列 */
const TOOL_MENU_IDS: readonly MenuId[] = ['tools', 'construct', 'measure', 'transform'];

/**
 * 左侧图标条上的主工具符号。没有图标资源，用字形代替；文字名在 `title` 里。
 * 只覆盖「工具」菜单本身（选择 / 点 / 线 / 圆 / 多边形）与常驻的轨迹，
 * 其余构造、度量、变换工具走工具文件夹。
 */
const TOOL_GLYPHS: Record<string, string> = {
  select: '↖',
  hand: '✥',
  point: '•',
  segment: '╱',
  ray: '→',
  line: '／',
  vector: '⇢',
  circle: '○',
  'circle-radius': '◎',
  'circle-3p': '◍',
  polygon: '△',
  coord: '#'
};

/**
 * 抓手工具用内联 SVG：Unicode 里没有稳定可用的「手形」字形，
 * ✋ 会落到彩色 emoji 字体、✥ 又可能整格缺字（实测在 CI 的 Linux 字体里是空白）。
 * 这里画一条与其它图标同粗细的线稿手，颜色仍走 `currentColor`，选中态与其它按钮一起变。
 */
const HAND_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 13V6.5a1.5 1.5 0 0 1 3 0V12"/><path d="M12 12V5.5a1.5 1.5 0 0 1 3 0V12"/><path d="M15 12V7a1.5 1.5 0 0 1 3 0v5.5"/><path d="M18 12.5V10a1.5 1.5 0 0 1 3 0v4.5a6.5 6.5 0 0 1-6.5 6.5H13a6 6 0 0 1-4.2-1.7L4.4 16.4a1.6 1.6 0 0 1 2.3-2.3L9 16.4"/></svg>';
const TOOL_SVGS: Readonly<Record<string, string>> = {
  hand: HAND_ICON,
  // 轨迹：一条拖出来的曲线，两端各一个点（与抓手同一套 1.5px 线稿）
  locus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 18c3.5-9.5 12.5-9.5 16 0"/><circle cx="4" cy="18" r="1.8"/><circle cx="20" cy="18" r="1.8"/></svg>'
};

/** 工具按钮的字形：有 SVG 用 SVG，否则回落到文本字形（保持与其它图标同一套颜色） */
function paintToolGlyph(el: HTMLElement, id: string, fallback: string): void {
  const svg = TOOL_SVGS[id];
  if (svg !== undefined) {
    el.innerHTML = svg;
    el.classList.add('tool-svg');
    return;
  }
  el.classList.remove('tool-svg');
  el.textContent = TOOL_GLYPHS[id] ?? fallback;
}

/** 浮层与视口边缘留的那一格（布局常量归布局层，禁止事项 4） */
const POP_EDGE_PX = 8;

/**
 * 左侧图标条上合并显示的工具组：四种线合成一个主按钮，三种圆合成一个主按钮。
 * 主按钮跑「上一次选的子类」，左下角的展开箭头列出全部子类——不必每次先挑构造种类。
 * 子类 id 仍取自 `ui/menu` 的工具投影，这里只决定「哪些排在一起」。
 */
const MERGED_TOOL_GROUPS: readonly { readonly key: 'line' | 'circle'; readonly label: string; readonly members: readonly string[] }[] = [
  { key: 'line', label: '直线', members: ['segment', 'ray', 'line', 'vector'] },
  { key: 'circle', label: '圆', members: ['circle', 'circle-radius', 'circle-3p', 'tangent', 'common-tangent'] }
];

/** 把 `pos` 处放一个 `size` 长的东西收进 `extent` 里：先保边缘，再让它别顶出对面（放不下时靠 `max-height` 滚动） */
const clampToViewport = (pos: number, size: number, extent: number): number => Math.min(Math.max(pos, POP_EDGE_PX), Math.max(POP_EDGE_PX, extent - size - POP_EDGE_PX));

export class Chrome {
  private openMenuId: MenuId | null = null;
  /** 当前浮层的层级：菜单弹出显示「返回」，右键菜单不需要 */
  private popStack: (readonly MenuItem[])[] = [];
  private toolButtons = new Map<string, HTMLButtonElement>();
  /** 合并工具组的主按钮与上一次选的子类（会话记忆，不进偏好） */
  private mergedBtns = new Map<'line' | 'circle', HTMLButtonElement>();
  private lineChoice = 'segment';
  private circleChoice = 'circle';
  /** 编辑模式的白板入口（笔 / 文字）按钮，同步时按 root 上的 dataset 高亮 */
  private boardBtns: HTMLButtonElement[] = [];
  /** 工具 id → 菜单项（同步合并按钮的字形与提示时要用到标签） */
  private mergedItems = new Map<string, MenuItem & { action: { kind: 'tool'; toolId: string } }>();
  private menuButtons = new Map<string, HTMLButtonElement>();
  /**
   * 折叠的工具分组（M10）：**会话内视图状态**，跨菜单/工具箱重建保持，不进撤销栈、不改文档、
   * 不进 `UiPrefs`、不进 `.gsb`（与 #116 动画配置同一条界线，登记在 `LAYOUT.md` §9）。
   * 默认空 = 全展开，于是既有的 209 条浏览器断言看到的仍是老样子。
   */
  private collapsedGroups = new Set<string>();
  /** 上一次贴出来的页序。标签是清单的投影，只有清单真的变了才重建 DOM */
  private tabOrder = '';
  /** 上一次贴出来的对象列表指纹：拖拽时 `sync` 每帧都跑，清单没变就不该重建（否则滚动位置每帧归零） */
  private objectSig = '';
  private pointerText = '';
  /** 状态栏读数里除指针那一段之外的部分：`sync` 时算好，`refreshReadout` 只拼接 */
  private readoutBase = '';

  constructor(
    private readonly dom: ChromeDom,
    private readonly host: ShellHost
  ) {
    this.buildMenubar();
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

  /**
   * 左侧 44px 图标条：选择、点、线、圆、多边形、坐标系与轨迹（线与圆已各合并为一颗）
   * + 「工具文件夹」+ 偏好退路。主工具与其余工具都取自同一份 `ui/menu` 投影，这里不另列清单；
   * 图标只是呈现，工具行为仍在状态机与动作层。
   */
  private buildPalette(): void {
    const hints = hintsFor(this.host.prefs.shortcuts);
    const frag = document.createDocumentFragment();
    this.toolButtons = new Map();
    this.mergedBtns = new Map();
    const toolItems = hints(menuById('tools').items).filter(
      (item): item is MenuItem & { action: { kind: 'tool'; toolId: string } } => item.action !== undefined && item.action.kind === 'tool'
    );
    // 轨迹住在构造菜单，但它是「拖一遍看关系是否保持」最常用的一步，所以图标条上也常驻一颗。
    // 这里只是借用菜单投影里的那一项，不另抄清单（工具的唯一事实来源仍是 `interaction/tools.ts`）
    const locusItem = hints(menuById('construct').items).find(
      (item): item is MenuItem & { action: { kind: 'tool'; toolId: string } } =>
        item.action !== undefined && item.action.kind === 'tool' && item.action.toolId === 'locus'
    );
    const afterPoint = toolItems.findIndex((item) => item.action.toolId === 'point');
    const items =
      locusItem === undefined
        ? toolItems
        : afterPoint < 0
          ? [...toolItems, locusItem]
          : [...toolItems.slice(0, afterPoint + 1), locusItem, ...toolItems.slice(afterPoint + 1)];
    const byId = new Map(items.map((item) => [item.action.toolId, item]));
    this.mergedItems = byId;
    const emitted = new Set<string>();
    for (const item of items) {
      const id = item.action.toolId;
      const group = MERGED_TOOL_GROUPS.find((g) => g.members.includes(id));
      if (group !== undefined) {
        if (emitted.has(group.key)) continue;
        emitted.add(group.key);
        frag.appendChild(this.mergedToolNode(group, byId));
        continue;
      }
      const b = button('', 'tool-btn');
      paintToolGlyph(b, id, item.label.slice(0, 1));
      b.dataset['tool'] = id;
      b.setAttribute('aria-label', item.label);
      b.title = item.shortcutHint === undefined ? item.label : `${item.label}（${item.shortcutHint}）`;
      b.addEventListener('click', () => this.host.run(item.action!));
      frag.appendChild(b);
      this.toolButtons.set(id, b);
    }

    // 编辑模式也要有画笔与文字：它们是白板工具，不是几何构造，所以不占「工具」菜单的 id
    this.boardBtns = [];
    for (const [mode, glyph, label] of [
      ['pen', '✎', '画笔（编辑与演示共用）'],
      ['text', 'T', '文字（编辑与演示共用）']
    ] as const) {
      const b = button(glyph, 'tool-btn tool-board');
      b.dataset['board'] = mode;
      b.setAttribute('aria-label', label);
      b.title = label;
      b.addEventListener('click', () => this.host.run({ kind: 'mode', mode, on: true }));
      frag.appendChild(b);
      this.boardBtns.push(b);
    }

    const sep = document.createElement('hr');
    sep.className = 'tool-sep';
    frag.appendChild(sep);

    const folder = button('☰', 'tool-btn tool-folder');
    folder.dataset['role'] = 'tool-folder';
    folder.setAttribute('aria-label', '工具文件夹');
    folder.title = '工具文件夹（按语义组逐级展开全部工具）';
    folder.addEventListener('click', () => this.openToolFolder(folder));
    frag.appendChild(folder);

    // 菜单栏是可以关掉的（4.2），而「偏好设置…」与「重置界面布局」都住在菜单栏里：关掉的瞬间就没有回来的路。
    // 图标条因此常备一颗齿轮，只在菜单栏不在时露脸（显隐由 CSS 的 `:has(> .menubar.hidden)` 决定，代码里不问）
    const gear = button('⚙', 'tool-btn rail-prefs');
    gear.dataset['role'] = 'prefs';
    gear.title = '偏好设置（菜单栏关掉时的退路）';
    gear.setAttribute('aria-label', '偏好设置');
    gear.addEventListener('click', () => this.host.run({ kind: 'dialog', which: 'preferences' }));
    frag.appendChild(gear);

    this.dom.palette.replaceChildren(frag);
    this.dom.palette.setAttribute('role', 'toolbar');
  }

  /**
   * 合并工具组的主按钮：点主按钮 = 用上次选的子类；左下角箭头 = 展开四个/三个子类。
   * 箭头里的项仍是 `ui/menu` 的工具项，点下去走同一个 `host.run`，不另写一套选择逻辑。
   */
  private mergedToolNode(
    group: { readonly key: 'line' | 'circle'; readonly label: string; readonly members: readonly string[] },
    byId: ReadonlyMap<string, MenuItem & { action: { kind: 'tool'; toolId: string } }>
  ): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'tool-merged';
    wrap.dataset['toolGroup'] = group.key;
    const main = button('?', 'tool-btn tool-main');
    main.dataset['toolGroup'] = group.key;
    main.addEventListener('click', () => this.chooseMerged(group.key, group.key === 'line' ? this.lineChoice : this.circleChoice, byId));
    wrap.appendChild(main);
    const arrow = button('◣', 'tool-arrow');
    arrow.dataset['toolExpand'] = group.key;
    arrow.setAttribute('aria-label', `展开${group.label}的全部构造方式`);
    arrow.title = `展开${group.label}的全部构造方式`;
    arrow.addEventListener('click', (e) => {
      e.stopPropagation();
      const sub = group.members.map((id) => byId.get(id)).filter((x): x is MenuItem & { action: { kind: 'tool'; toolId: string } } => x !== undefined);
      this.openMenuId = 'tools';
      this.popStack = [sub];
      this.renderPop();
      const box = wrap.getBoundingClientRect();
      this.placePop(Math.round(box.left), Math.round(box.bottom + 4));
      this.dom.pop.setAttribute('role', 'menu');
      this.syncMenuStates();
    });
    wrap.appendChild(arrow);
    this.mergedBtns.set(group.key, main);
    this.paintMerged(group, group.key === 'line' ? this.lineChoice : this.circleChoice, byId);
    return wrap;
  }

  private chooseMerged(
    key: 'line' | 'circle',
    id: string,
    byId: ReadonlyMap<string, MenuItem & { action: { kind: 'tool'; toolId: string } }>
  ): void {
    if (key === 'line') this.lineChoice = id;
    else this.circleChoice = id;
    this.paintMerged(MERGED_TOOL_GROUPS.find((g) => g.key === key)!, id, byId);
    const item = byId.get(id);
    if (item !== undefined) this.host.run(item.action);
  }

  private paintMerged(
    group: { readonly key: 'line' | 'circle'; readonly label: string },
    id: string,
    byId: ReadonlyMap<string, MenuItem & { action: { kind: 'tool'; toolId: string } }>
  ): void {
    const main = this.mergedBtns.get(group.key);
    if (main === undefined) return;
    const label = byId.get(id)?.label ?? group.label;
    paintToolGlyph(main, id, label.slice(0, 1));
    main.title = `${group.label}：${label}（左下角箭头换构造方式）`;
    main.setAttribute('aria-label', `${group.label}（当前：${label}）`);
  }

  /**
   * 「工具文件夹」弹层：13 个语义组 / 62 条工具，内容与构造、度量、变换菜单同源。
   *
   * 这里**不把组摊成一列标题 + 工具清单**：组就是二级菜单项，点进去才是该组的工具（三级菜单）。
   * 于是「更多工具」不再是一张长列表，而是逐级择组——62 条工具摊平时总要滚，逐级一份只有几条。
   */
  private openToolFolder(anchor: HTMLElement): void {
    const groups: { readonly id: string; readonly label: string; readonly tools: MenuItem[] }[] = [];
    const index = new Map<string, { readonly id: string; readonly label: string; readonly tools: MenuItem[] }>();
    for (const id of TOOL_MENU_IDS) {
      for (const item of menuById(id).items) {
        if (item.action === undefined || item.action.kind !== 'tool') continue;
        // `groupId`/`groupTitle` 由 `menu.ts` 挂在工具项上：组的标题只在每组第一项出现一次
        const gid = item.groupId ?? `other:${item.id}`;
        let group = index.get(gid);
        if (group === undefined) {
          group = { id: `folder:${gid}`, label: item.groupTitle ?? '其它', tools: [] };
          index.set(gid, group);
          groups.push(group);
        }
        group.tools.push(item);
      }
    }
    const tree: MenuItem[] = groups.map((g) => ({ id: g.id, label: g.label, children: g.tools }));
    this.openMenuId = 'tools';
    this.popStack = [tree];
    this.renderPop();
    const box = anchor.getBoundingClientRect();
    this.placePop(Math.round(box.right + 4), Math.round(box.top));
    this.dom.pop.setAttribute('role', 'menu');
    this.syncMenuStates();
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
    const input = this.host.panelInput();
    this.applyLayout();
    this.syncTabs();
    this.syncTitles();
    this.syncPaletteState();
    this.syncProps(input);
    this.syncObjects(input);
    this.syncMenuStates();
    this.syncReadout(input);
  }

  /** 合并工具组记住「上次选的子类」：工具从菜单/快捷键切过去时，主按钮也跟着换字形 */
  private syncPaletteState(): void {
    const current = this.dom.root.dataset['tool'] ?? '';
    for (const group of MERGED_TOOL_GROUPS) {
      const active = group.members.includes(current);
      if (active) {
        if (group.key === 'line') this.lineChoice = current;
        else this.circleChoice = current;
      }
      const main = this.mergedBtns.get(group.key);
      if (main !== undefined) main.classList.toggle('active', active);
    }
    this.paintMerged(MERGED_TOOL_GROUPS[0]!, this.lineChoice, this.mergedItems);
    this.paintMerged(MERGED_TOOL_GROUPS[1]!, this.circleChoice, this.mergedItems);
    const board = this.dom.root.dataset['board'] ?? 'select';
    for (const b of this.boardBtns) b.classList.toggle('active', b.dataset['board'] === board);
  }

  /** 区带显隐：只剩菜单栏 / 标签栏 / 状态栏三条（工具图标条常驻） */
  private applyLayout(): void {
    const prefs = this.host.prefs;
    const root = this.dom.root;
    root.classList.toggle('presentation', this.host.presentation);
    this.dom.menubar.classList.toggle('hidden', !prefs.chrome.menubar);
    this.dom.tabs.classList.toggle('hidden', !prefs.chrome.tabbar);
    this.dom.strip.classList.toggle('hidden', !prefs.chrome.statusbar);
  }

  /**
   * 右侧颜色与属性栏。行由 `ui/panel.ts` 的 `propertyGroups` 给：无选择时是页面属性，
   * 选中一个对象时是该对象的常规与样式（颜色、线宽、线型、字号…），多选时只留公共项。
   *
   * 正在这一栏里打字/取色时不重建：原生取色器边拖边发 `input`，
   * 每发一次就把 DOM 换掉等于把它自己关掉。值已经写进模型，离开控件后的下一次 `sync` 自然对齐。
   */
  private syncProps(input: PanelInput): void {
    const props = this.dom.props;
    // 只在文本 / 数字 / 取色控件里时跳过重建：原生取色器边拖边发 `input`，每换一次 DOM 就等于把它自己关掉。
    // 勾选框与下拉框不在此列——「可见」这一行会顺手把对象移出选择集，不重建就会留下一排对不上的行。
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && props.contains(active) && active.type !== 'checkbox') return;
    const frag = document.createDocumentFragment();
    for (const g of propertyGroups(input)) {
      const sec = document.createElement('section');
      sec.className = 'group';
      sec.dataset['group'] = g.id;
      const h = document.createElement('h3');
      h.textContent = g.title;
      sec.appendChild(h);
      for (const r of g.rows) sec.appendChild(rowControl(r, (a) => this.host.run(a)));
      frag.appendChild(sec);
    }
    props.replaceChildren(frag);
  }

  /**
   * 右栏下部的对象列表：一行一个已画出的对象，点行选中（Shift 加选），两只小按钮改可见与锁定。
   *
   * 它与上面的属性栏同源（`ui/panel.ts` 的 `objectRows`），所以「清单里有什么」与「画布上有什么」
   * 不会各说一套。指纹没变就不重建：拖动时 `sync` 每帧都跑，整表重建会把滚动位置每帧打回顶。
   */
  private syncObjects(input: PanelInput): void {
    const rows = objectRows(input);
    const sig = rows.map((r) => `${r.id}:${r.name}:${r.typeName}:${r.visible ? 1 : 0}:${r.locked ? 1 : 0}:${r.selected ? 1 : 0}:${r.invalid ? 1 : 0}:${r.color}`).join('|');
    if (sig === this.objectSig) return;
    this.objectSig = sig;

    const scroll = this.dom.objects.querySelector<HTMLElement>('.obj-list')?.scrollTop ?? 0;
    const head = document.createElement('div');
    head.className = 'obj-head';
    const title = document.createElement('span');
    title.className = 'obj-title';
    title.textContent = '对象';
    const count = document.createElement('span');
    count.className = 'obj-count';
    count.textContent = `${rows.length} 个`;
    head.append(title, count);

    const list = document.createElement('div');
    list.className = 'obj-list';
    if (rows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'obj-empty';
      empty.textContent = '还没有画出对象';
      list.appendChild(empty);
    }
    for (const r of rows) list.appendChild(this.objectRow(r));

    this.dom.objects.replaceChildren(head, list);
    list.scrollTop = scroll;
  }

  private objectRow(r: ReturnType<typeof objectRows>[number]): HTMLElement {
    const rowEl = document.createElement('div');
    rowEl.className = 'obj-row';
    if (r.selected) rowEl.classList.add('selected');
    if (!r.visible) rowEl.classList.add('off');
    if (r.locked) rowEl.classList.add('locked');
    if (r.invalid) rowEl.classList.add('invalid');
    rowEl.dataset['obj'] = String(r.id);
    rowEl.tabIndex = 0;
    rowEl.setAttribute('role', 'button');
    rowEl.setAttribute('aria-pressed', String(r.selected));
    rowEl.title = `${r.name} · ${r.typeName}`;
    const pick = (shift: boolean): void => {
      // 用着工具时，清单里的一行就是画布上的那个对象：先问工具吃不吃（4.5）。
      // 加 Shift 仍按老语义往选择集里加减——多选与「喂工具」是两件事，不混在一次点击里
      if (!shift && this.host.useObject(r.id)) return;
      this.host.run(shift ? { ...r.selectAction, on: 'toggle' } : r.selectAction);
    };
    rowEl.addEventListener('click', (e) => pick(e.shiftKey));
    rowEl.addEventListener('keydown', (e) => {
      if (e.target !== rowEl || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      pick(e.shiftKey);
    });

    const dot = document.createElement('span');
    dot.className = 'obj-dot';
    dot.style.background = rgbaToCss(r.color);
    const name = document.createElement('span');
    name.className = 'obj-name';
    name.textContent = r.name;
    const type = document.createElement('span');
    type.className = 'obj-type';
    type.textContent = r.typeName;

    const eye = button(r.visible ? '◉' : '◌', 'obj-eye');
    eye.dataset['objVisible'] = String(r.id);
    eye.title = r.visible ? '隐藏这个对象' : '显示这个对象';
    eye.setAttribute('aria-label', eye.title);
    eye.setAttribute('aria-pressed', String(r.visible));
    eye.addEventListener('click', (e) => {
      e.stopPropagation();
      this.runRowAction(r, 'visible');
    });

    const lock = button('锁', 'obj-lock');
    lock.dataset['objLocked'] = String(r.id);
    lock.title = r.locked ? '解锁这个对象' : '锁定这个对象';
    lock.setAttribute('aria-label', lock.title);
    lock.setAttribute('aria-pressed', String(r.locked));
    lock.addEventListener('click', (e) => {
      e.stopPropagation();
      this.runRowAction(r, 'locked');
    });

    rowEl.append(dot, name, type, eye, lock);
    return rowEl;
  }

  /** 列表行上的按钮只发这一行自己的动作（不读当前选择集）：隐藏/锁定必须落到被点的那一行 */
  private runRowAction(r: ReturnType<typeof objectRows>[number], op: 'visible' | 'locked'): void {
    const action = r.actions.find((a) => a.kind === 'object' && a.op === op);
    if (action !== undefined) this.host.run(action);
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
        if (action.mode === 'presentation') return host.presentationActive;
        return false;
      case 'object':
        return false;
      default:
        return false;
    }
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
    // 菜单栏展开的是呈现投影（构造只放基础构造）；完整模型 `menuById` 留给工具文件夹与查询
    this.openMenuId = menuId;
    this.popStack = [menuBarItems(menuId)];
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
      // 同一组可能同时出现在「工具文件夹」与「构造」等菜单浮层里，两处一起跟随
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
}

function isMenuBarNode(bar: HTMLElement, n: Node): boolean {
  return bar === n || bar.contains(n);
}

/** 编号认不出来时退回「无格线」：读到的 `grid_mode` 属数据问题，界面不该因此起不来 */
function gridModeName(code: number): GridModeName {
  return gridModeNameOf(code) ?? 'none';
}

/** `syncMenuStates` 要按 DOM 找回那条动作：点击时把 action 存在节点上，避免第二次推导（推导规则只该有一处） */
function setActionOnNode(node: HTMLElement, action: UiAction): void {
  (node as HTMLElement & { __action?: UiAction }).__action = action;
}

function itemActionOf(node: HTMLElement): UiAction | null {
  return (node as HTMLElement & { __action?: UiAction }).__action ?? null;
}

