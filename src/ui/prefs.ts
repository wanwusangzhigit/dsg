/**
 * 界面偏好（agents.md 4.2）：**面板位置 / 尺寸 / 折叠 / 显隐 + 快捷键表**，与文档数据彻底分开。
 *
 * 4.2 那句「存在用户偏好里而不是文档数据」是一条边界，不是一句风格：同一份 `.gsb`
 * 在两台机器上应当画出同一个图形，但允许两个用户各自把属性面板拖到不同宽度。
 * 于是这一层的字段**一个都不出现在 `src/io/gsb` 的任何记录里**，
 * 而 `test/ui/prefs.test.ts` 用「偏好 JSON 的键面里不许出现文档字段」把它钉住（做法同 #70）。
 *
 * 读写落在浏览器是 `localStorage`、在 Electron 是 userData 下的一个 json——**都在平台层**，
 * 所以这里只定义结构、默认值与一份「外部数据 → 可用偏好」的净化函数：
 * 磁盘上的东西属于系统边界之外（可能被手改、可能是老版本、可能是乱码），必须校验后再用；
 * 这不是防御性代码，而是这一层唯一的入口。
 */

import { PANEL_IDS, type PanelId } from './action';
import { defaultShortcuts, isBindable } from './shortcuts';

/** 偏好格式版本：字段变了就 +1，老数据靠 `migrate` 逐版搬，搬不动的整份回默认 */
export const PREFS_VERSION = 1;
/** `localStorage` 的键（Electron 侧同名文件 `ui-prefs.json`） */
export const PREFS_STORAGE_KEY = 'dsg.ui.prefs.v1';

export type DockSide = 'left' | 'right' | 'top' | 'bottom' | 'float';

/** 一块面板的布局状态。尺寸用逻辑像素（DPR 由外壳在写回前换算，见 4.2 的备注） */
export interface PanelLayout {
  readonly visible: boolean;
  /** 折叠 = 收成一条图标栏，仍然可达；这与 `visible:false` 是两件事（4.1 要求隐藏后也能一次点开） */
  readonly collapsed: boolean;
  readonly dock: DockSide;
  readonly width: number;
  readonly height: number;
}

/** 三条区带的显隐（4.5 的菜单栏 / 标签页 / 状态栏） */
export interface ChromePrefs {
  readonly menubar: boolean;
  readonly tabbar: boolean;
  readonly statusbar: boolean;
}

export interface UiPrefs {
  readonly version: number;
  readonly chrome: ChromePrefs;
  readonly panels: Record<PanelId, PanelLayout>;
  /** `actionKey → 键串`（4.6）。默认值由 `shortcuts.ts` 推导，用户改的就是这张表的副本 */
  readonly shortcuts: Record<string, string>;
}

/**
 * 每块面板各自的尺寸范围。
 * 工具栏是一列图标，给它 560 像素宽不是自由而是误操作；反过来若给它一个统一 160 的下限，
 * 默认宽度 52 就会被自己的钳位改小不成——**默认值必须落在自己的合法区间内**，
 * 否则 `sanitize(defaultPrefs())` 与 `defaultPrefs()` 不相等，读写循环每走一次布局就漂一格。
 */
export const PANEL_SIZE_LIMITS: Record<PanelId, { readonly minWidth: number; readonly maxWidth: number; readonly minHeight: number; readonly maxHeight: number }> = {
  tools: { minWidth: 40, maxWidth: 220, minHeight: 120, maxHeight: 900 },
  properties: { minWidth: 180, maxWidth: 560, minHeight: 120, maxHeight: 900 },
  objects: { minWidth: 160, maxWidth: 560, minHeight: 96, maxHeight: 900 }
};

/**
 * 参考布局（4.5）：左侧可折叠工具条 + 右侧「属性 / 对象列表」双停靠面板 + 三条区带。
 *
 * `tools.width` 是 120 而不是图标列的 52：我们没有图标资源，工具名是「圆（圆心与圆上一点）」
 * 这种六到十个字的中文，52 像素会把一个名字排成八行（裁决 #85 的分档理由不受影响——
 * 默认值照样落在自己的 `minWidth..maxWidth` 里，`sanitize` 仍然幂等）。
 */
export const DEFAULT_PANEL_LAYOUT: Record<PanelId, PanelLayout> = {
  tools: { visible: true, collapsed: false, dock: 'left', width: 120, height: 520 },
  properties: { visible: true, collapsed: false, dock: 'right', width: 260, height: 360 },
  objects: { visible: true, collapsed: false, dock: 'right', width: 260, height: 240 }
};

export const DEFAULT_CHROME: ChromePrefs = { menubar: true, tabbar: true, statusbar: true };

/** 默认偏好。每次调用返回新对象：偏好是可变的运行状态，共享一份会被外壳改脏 */
export function defaultPrefs(): UiPrefs {
  return {
    version: PREFS_VERSION,
    chrome: { ...DEFAULT_CHROME },
    panels: Object.fromEntries(PANEL_IDS.map((id) => [id, { ...DEFAULT_PANEL_LAYOUT[id] }])) as Record<PanelId, PanelLayout>,
    shortcuts: defaultShortcuts()
  };
}

/**
 * 「重置界面布局」（4.2 必须有这一条退路）：只把面板与区带恢复默认，**快捷键保留**。
 * 分开的理由：布局是拖坏了要还原的，快捷键是练出来的，被一次「重置」抹掉会让人重新学一遍——
 * 那是把退路变成了惩罚。快捷键的还原另有入口（`defaultShortcuts()` 整表覆盖）。
 */
export function resetLayout(prefs: UiPrefs): UiPrefs {
  return { ...prefs, version: PREFS_VERSION, chrome: { ...DEFAULT_CHROME }, panels: deepDefaultPanels() };
}

function deepDefaultPanels(): Record<PanelId, PanelLayout> {
  return Object.fromEntries(PANEL_IDS.map((id) => [id, { ...DEFAULT_PANEL_LAYOUT[id] }])) as Record<PanelId, PanelLayout>;
}

/** 把任意一块面板换成默认值（面板标题栏的「恢复此面板」用得上） */
export function resetPanel(prefs: UiPrefs, id: PanelId): UiPrefs {
  return { ...prefs, panels: { ...prefs.panels, [id]: { ...DEFAULT_PANEL_LAYOUT[id] } } };
}

/* ---------------------------------------------------------------- 净化 */

function num(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, raw));
}

function bool(raw: unknown, fallback: boolean): boolean {
  return typeof raw === 'boolean' ? raw : fallback;
}

const DOCKS: readonly DockSide[] = ['left', 'right', 'top', 'bottom', 'float'];

function panelLayout(raw: unknown, id: PanelId): PanelLayout {
  const base = DEFAULT_PANEL_LAYOUT[id];
  const limits = PANEL_SIZE_LIMITS[id];
  if (typeof raw !== 'object' || raw === null) return { ...base };
  const o = raw as Record<string, unknown>;
  return {
    visible: bool(o.visible, base.visible),
    collapsed: bool(o.collapsed, base.collapsed),
    dock: DOCKS.includes(o.dock as DockSide) ? (o.dock as DockSide) : base.dock,
    width: num(o.width, base.width, limits.minWidth, limits.maxWidth),
    height: num(o.height, base.height, limits.minHeight, limits.maxHeight)
  };
}

function shortcuts(raw: unknown): Record<string, string> {
  const out = defaultShortcuts();
  if (typeof raw !== 'object' || raw === null) return out;
  for (const [key, bind] of Object.entries(raw as Record<string, unknown>)) {
    // 只认这张表里有的动作键：动作被删掉之后它留下的绑定要能消失，否则一次读写循环就把它永久钉住了
    if (!(key in out)) continue;
    // 空串 = 用户主动解绑（与「这条没改过」是两回事，必须原样保留）；
    // 其余必须按得出来，`Ctrl+` 这类串留着就是一条永不响的死绑定
    if (typeof bind !== 'string' || (bind !== '' && !isBindable(bind))) continue;
    out[key] = bind;
  }
  return out;
}

/**
 * 外部数据 → 可用偏好。缺字段补默认、越界钳位、认不出的值整块退回默认，
 * 并且**只认这张表的键**：多出来的键一律丢弃（老版本留下的字段不该被写回，
 * 否则一次「读—改—写」会把已经废弃的字段永久钉在磁盘上）。
 */
export function sanitize(raw: unknown): UiPrefs {
  const base = defaultPrefs();
  if (typeof raw !== 'object' || raw === null) return base;
  const o = raw as Record<string, unknown>;
  const chromeRaw = typeof o.chrome === 'object' && o.chrome !== null ? (o.chrome as Record<string, unknown>) : {};
  const panelsRaw = typeof o.panels === 'object' && o.panels !== null ? (o.panels as Record<string, unknown>) : {};
  return {
    version: PREFS_VERSION,
    chrome: {
      menubar: bool(chromeRaw.menubar, DEFAULT_CHROME.menubar),
      tabbar: bool(chromeRaw.tabbar, DEFAULT_CHROME.tabbar),
      statusbar: bool(chromeRaw.statusbar, DEFAULT_CHROME.statusbar)
    },
    panels: Object.fromEntries(PANEL_IDS.map((id) => [id, panelLayout(panelsRaw[id], id)])) as Record<PanelId, PanelLayout>,
    shortcuts: shortcuts(o.shortcuts)
  };
}

/** 从 `localStorage` 之类的字符串仓库读（解析失败 = 整份默认，坏 JSON 不该让界面起不来） */
export function parsePrefs(text: string | null | undefined): UiPrefs {
  if (text === null || text === undefined || text === '') return defaultPrefs();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return defaultPrefs();
  }
  return sanitize(json);
}

/** 写回：只写这一层认识的字段（`sanitize` 已经把外来键丢掉了，所以序列化结果就是 canonical 形状） */
export function serializePrefs(prefs: UiPrefs): string {
  return JSON.stringify(sanitize(prefs));
}

/** 偏好里出现过的全部键路径（给「重置界面布局」的作用域做断言，也给 LAYOUT.md 的表格做数据源） */
export function prefKeyPaths(prefs: UiPrefs = defaultPrefs()): readonly string[] {
  const out: string[] = [];
  const walk = (prefix: string, value: unknown): void => {
    if (typeof value === 'object' && value !== null) {
      for (const [k, v] of Object.entries(value)) walk(`${prefix}.${k}`, v);
      return;
    }
    out.push(prefix);
  };
  for (const [k, v] of Object.entries(prefs)) walk(k, v);
  return out.sort();
}
