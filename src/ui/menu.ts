/**
 * 菜单模型（内部规范 4.1 / 4.5 / 4.6）——**全部工具项由 `ALL_TOOLS` 推导，不抄清单**。
 *
 * 第 5 章的工具表是唯一事实来源，菜单只是它的一个投影：按构造出的 `ObjType` 落在哪一段编号
 * 决定这项进哪个菜单（`TYPE_RANGES`）。这么做的全部理由是一条会真实发生的事故：
 * 新加一个工具却忘了加菜单项，界面上就永远点不到它，而单元测试照样全绿。
 * `test/ui/menu.test.ts` 里那条「菜单项个数 ≡ `ALL_TOOLS` 个数」的断言就是冲着这条来的。
 *
 * 编号段的划分照「几何画板」原版的习惯：圆是绘图工具、弧是构造项（弧要先有圆或三点，
 * 动词是「构造」而不是「画」）、内部（面）与轨迹是构造项、图像变换与迭代是变换项。
 *
 * 这里同样是**纯数据**：`buildEntries()` 把菜单 / 工具栏 / 标签页 / 图标栏 / 状态栏摊平成
 * 带点击步数的条目，于是「某个动作在界面上从哪儿进去」是一次查询而不是人眼核对。
 * 原 4.1 的「两步可达」硬上限已废止（见 ARCHITECTURE.md 第 9 节）；这里只保留可达性查询，
 * 不再对步数设限。「哪一项排在哪个菜单」允许写死，因为它本来就是布局意图；
 * 「有哪些工具、叫什么、默认快捷键是什么」一律取自工具表。
 */

import { ObjType } from '../core/objects/types';
import { ANIM_RATE_PRESETS } from '../document/animation';
import { ANGLE_UNIT, UNIT } from '../io/gsb/model';
import { typeLabel } from '../interaction/machine';
import { ALL_TOOLS } from '../interaction/tools';
import type { Tool } from '../interaction/tool';
import { GRID_MODE_NAMES, PAGE_FLAG_NAMES, actionKey, actionMatches, type UiAction } from './action';
import type { GridModeName, PageFlagName } from './action';
import { defaultShortcuts, shortcutFor } from './shortcuts';
import { barGroupsOfMenu, groupsOfMenu, TOOL_GROUPS } from './tool_groups';

/** 一级菜单的 id；顺序即菜单栏从左到右的顺序（4.5 参考布局） */
export const MENU_IDS = ['file', 'edit', 'display', 'tools', 'construct', 'measure', 'transform', 'present', 'help'] as const;
export type MenuId = (typeof MENU_IDS)[number];

const MENU_TITLES: Record<MenuId, string> = {
  file: '文件',
  edit: '编辑',
  display: '显示',
  tools: '工具',
  construct: '构造',
  measure: '度量',
  transform: '变换',
  present: '演示',
  help: '帮助'
};

/**
 * `ObjType` 区间 → 菜单。`lo`/`hi` 闭区间。
 * 区间之间故意留空隙（0x0002 是「对象上的点」，它由点工具在对象上双击产生，不是一条独立菜单项），
 * 空隙由 `orphanTools()` 兜住：新工具的 target 落不进任何区间就直接红。
 */
export const TYPE_RANGES: readonly { readonly lo: number; readonly hi: number; readonly menu: MenuId }[] = [
  { lo: 0x0001, hi: 0x0001, menu: 'tools' },
  { lo: 0x0003, hi: 0x000a, menu: 'construct' },
  { lo: 0x0010, hi: 0x0013, menu: 'tools' },
  { lo: 0x0014, hi: 0x001e, menu: 'construct' },
  { lo: 0x0020, hi: 0x0029, menu: 'construct' },
  { lo: 0x0030, hi: 0x0032, menu: 'tools' },
  { lo: 0x0033, hi: 0x0036, menu: 'construct' },
  // 切线与公切线是「圆的工具」，跟三种画圆一起留在工具菜单/圆工具组里
  { lo: 0x0037, hi: 0x0038, menu: 'tools' },
  { lo: 0x0040, hi: 0x0041, menu: 'construct' },
  { lo: 0x0050, hi: 0x0050, menu: 'tools' },
  { lo: 0x0051, hi: 0x0054, menu: 'construct' },
  { lo: 0x0060, hi: 0x006f, menu: 'construct' },
  { lo: 0x0070, hi: 0x0081, menu: 'measure' },
  { lo: 0x00b0, hi: 0x00c0, menu: 'transform' },
  // 坐标系对象（0x00f0）是画布工具；函数图像（0x00f2）从「显示 › 坐标系与函数」插入
  { lo: 0x00f0, hi: 0x00f2, menu: 'tools' }
];

/** 一个工具构造出的对象该进哪个菜单；`target === null`（选择工具）归「工具」 */
export function menuIdOfTool(tool: Tool): MenuId | null {
  if (tool.target === null) return 'tools';
  return menuIdOfTarget(tool.target);
}

export function menuIdOfTarget(type: ObjType): MenuId | null {
  for (const r of TYPE_RANGES) if (type >= r.lo && type <= r.hi) return r.menu;
  return null;
}

/** 落在区间空隙里的工具 id：非空就说明有条目进不了任何菜单，测试会把它报出来 */
export function orphanTools(): readonly string[] {
  return ALL_TOOLS.filter((t) => menuIdOfTool(t) === null).map((t) => t.id);
}

/**
 * 菜单项。`action` 与 `children` 二选一：带子项的是子菜单（点击步数因此 +1，
 * 4.1 的可达性检查按真实深度算，不给面子）。
 * `pending` 记录「这项已经在界面上占好位置、后端还没接」由哪个里程碑收尾——
 * 它由 `collectPending()` 收成台账，防止待办悄悄变成 permanent 的灰项。
 */
export interface MenuItem {
  readonly id: string;
  readonly label: string;
  readonly action?: UiAction;
  readonly children?: readonly MenuItem[];
  /** 4.6 的默认键（真值在 `prefs.ts` 的快捷键表里，这里只是给菜单画右栏提示用） */
  readonly shortcutHint?: string;
  readonly separatorBefore?: boolean;
  readonly pending?: string;
  /**
   * 工具语义分组（M10）：`groupId` 标这一项属于哪个组，`groupTitle` 只挂在**每组第一项**上，
   * 由 `chrome.ts` 渲染成可点击折叠的组标题。刻意不插入独立的「标题项」——那样会多出一个
   * 没有 action 的条目，让「菜单项数 ≡ 工具数」「每项一条可达路径」这类断言全要开特例。
   * 组界的分隔由标题承担，`separatorBefore` 不再为分组设置。
   */
  readonly groupId?: string;
  readonly groupTitle?: string;
}

export interface Menu {
  readonly id: MenuId;
  readonly title: string;
  readonly items: readonly MenuItem[];
}

/* ---------------------------------------------------------------- 工具投影 */

/** 按区间表把工具分到一个菜单，顺序 = (target, id)，选择工具固定排最前 */
function toolsOf(menu: MenuId): readonly Tool[] {
  const list = ALL_TOOLS.filter((t) => menuIdOfTool(t) === menu);
  list.sort((a, b) => {
    if (a.target === null) return -1;
    if (b.target === null) return 1;
    return a.target - b.target || a.id.localeCompare(b.id);
  });
  return list;
}

/**
 * 工具项的 id 直接用工具 id：菜单项与 `Tool.id` 因此不会两套名字。
 *
 * 排序按 `ui/tool_groups.ts` 的语义分组：组内用 `toolsOf` 的 (target, id) 顺序，组间用分组表顺序。
 * 每组第一项挂 `groupTitle`，每项挂 `groupId`——**项本身仍全部是工具项**，一个不多一个不少，
 * 于是「菜单项数 ≡ 工具数」「label ≡ Tool.label」「每个动作一条可达路径」都不用开特例。
 * 标题是呈现层的事，交给 `chrome.ts` 按 `groupTitle` 画成可折叠的表头。
 * 未归类的工具（分组表漏了，覆盖率守卫会挡）兜底进一个「其它」组，界面不会因为漏配就丢入口。
 */
function toolItems(menu: MenuId): readonly MenuItem[] {
  const byId = new Map(toolsOf(menu).map((t) => [t.id, t]));
  const items: MenuItem[] = [];
  const placed = new Set<string>();
  const pushGroup = (gid: string, title: string, ids: readonly string[]): void => {
    const group: Tool[] = [];
    for (const id of ids) {
      const t = byId.get(id);
      if (t === undefined || placed.has(id)) continue;
      placed.add(id);
      group.push(t);
    }
    if (group.length === 0) return;
    group.sort((a, b) => (a.target ?? -1) - (b.target ?? -1) || a.id.localeCompare(b.id));
    group.forEach((t, i) => {
      items.push({
        id: t.id,
        label: t.label,
        action: { kind: 'tool', toolId: t.id },
        groupId: gid,
        ...(i === 0 ? { groupTitle: title } : {})
      });
    });
  };
  for (const g of groupsOfMenu(menu)) pushGroup(g.id, g.label, g.members);
  // 兜底：分组表没收录的工具仍要进菜单（守卫测试会逼着补进分组表）
  const rest = toolsOf(menu).filter((t) => !placed.has(t.id));
  if (rest.length > 0) pushGroup('other', '其它', rest.map((t) => t.id));
  return items;
}

/* ---------------------------------------------------------------- 八个菜单 */

/**
 * 文件菜单。切页本身是标签栏一次点击（4.5），这里的「下一页 / 上一页」是给键盘与菜单用户的第二条路。
 * M6 已把文件菜单**全部**接通（写出侧 #126 + 读入侧的 `<input type="file">`），`collectPending()`
 * 现在返回空表——台账仍逐条对表，谁把一项悄悄改回占位或删掉入口都会红（#83）。
 */
const FILE_ITEMS: readonly MenuItem[] = [
  { id: 'file:new', label: '新建画板', action: { kind: 'dialog', which: 'new' } },
  { id: 'file:open', label: '打开…', action: { kind: 'dialog', which: 'open' } },
  { id: 'file:save', label: '保存', action: { kind: 'dialog', which: 'save' } },
  { id: 'file:saveAs', label: '另存为…', action: { kind: 'dialog', which: 'saveAs' } },
  { id: 'file:export', label: '导出图片…', action: { kind: 'dialog', which: 'exportPng' }, separatorBefore: true },
  { id: 'file:newPage', label: '新建页面', action: { kind: 'page', op: 'new' }, separatorBefore: true },
  { id: 'file:duplicatePage', label: '复制页面', action: { kind: 'page', op: 'duplicate' } },
  { id: 'file:deletePage', label: '删除页面', action: { kind: 'page', op: 'delete' } },
  { id: 'file:renamePage', label: '重命名页面…', action: { kind: 'page', op: 'rename' } },
  { id: 'file:nextPage', label: '下一页', action: { kind: 'page', op: 'next' } },
  { id: 'file:prevPage', label: '上一页', action: { kind: 'page', op: 'prev' } },
  // 2.11 的「排序」：挪的是标签在清单里的位置，不是画布上对象的前后（那在「显示 › 置于顶层」）
  { id: 'file:movePageLeft', label: '页面左移一格', action: { kind: 'page', op: 'moveLeft' } },
  { id: 'file:movePageRight', label: '页面右移一格', action: { kind: 'page', op: 'moveRight' } },
  { id: 'file:prefs', label: '偏好设置…', action: { kind: 'dialog', which: 'preferences' }, separatorBefore: true }
];

const EDIT_ITEMS: readonly MenuItem[] = [
  { id: 'edit:undo', label: '撤销', action: { kind: 'history', op: 'undo' } },
  { id: 'edit:redo', label: '重做', action: { kind: 'history', op: 'redo' } },
  { id: 'edit:cut', label: '剪切', action: { kind: 'selection', op: 'cut' }, separatorBefore: true },
  { id: 'edit:copy', label: '复制', action: { kind: 'selection', op: 'copy' } },
  { id: 'edit:paste', label: '粘贴', action: { kind: 'selection', op: 'paste' } },
  // 2.12 的「原地复制」：与粘贴同一个碎片，只是落点按屏幕像素偏移（#113），所以它挨着粘贴放
  { id: 'edit:duplicate', label: '原地复制', action: { kind: 'selection', op: 'duplicate' } },
  // 2.12 的「复制为图片」在这一栏，不在「文件 › 导出图片」那一栏：用户按的是「把选中的东西复制一份」，
  // 只是复制出来的是字节。M6 已接通，编码器与「文件 › 导出图片…」共用（#110 的最后一句、#126）
  { id: 'edit:copyAsImage', label: '复制为图片', action: { kind: 'dialog', which: 'copyImage' } },
  { id: 'edit:delete', label: '删除', action: { kind: 'object', op: 'delete' }, separatorBefore: true },
  { id: 'edit:all', label: '全选', action: { kind: 'selection', op: 'all' } },
  { id: 'edit:none', label: '取消选择', action: { kind: 'selection', op: 'none' } },
  { id: 'edit:reverse', label: '反选', action: { kind: 'selection', op: 'reverse' } },
  { id: 'edit:docs', label: '文档属性…', action: { kind: 'dialog', which: 'documentOptions' }, separatorBefore: true },
  { id: 'edit:objectProps', label: '对象属性…', action: { kind: 'dialog', which: 'objectProperties' } }
];

/** 网格图案四种说法的唯一中文表（「显示」子菜单与属性面板的正选项共用它） */
export const GRID_MODE_LABELS: Record<GridModeName, string> = {
  none: '无格线',
  square: '方格',
  triangular: '三角格',
  polar: '极坐标格'
};

/**
 * `DOCS.default_unit` / `angle_unit` 的中文表（#87：这两个口径在「文档属性…」的下拉里，
 * 名字仍只有这一份——对话框、状态栏、度量文本三处都读它，不各自拼一遍）
 */
export const LENGTH_UNIT_LABELS: Record<keyof typeof UNIT, string> = { cm: '厘米', px: '像素', none: '无单位' };
export const ANGLE_UNIT_LABELS: Record<keyof typeof ANGLE_UNIT, string> = { deg: '度', rad: '弧度' };

/** 网格图案：四个互斥项做成正选项，摊成四条平铺项会淹没「显示」菜单，所以宁可深一层（3 步） */
const GRID_PATTERN_CHILDREN: readonly MenuItem[] = GRID_MODE_NAMES.map((mode) => ({
  id: `display:grid:${mode}`,
  label: GRID_MODE_LABELS[mode],
  action: { kind: 'view', op: 'gridMode' as const, mode }
}));

/** 倍率的显示写法（`1` → `1×`）。预设表住在动画层，这里只做文案，两处不会各列一串数字 */
export const animRateLabel = (rate: number): string => `${rate}×`;

/** 2.15 的全局速度倍率 */
const ANIM_RATE_CHILDREN: readonly MenuItem[] = ANIM_RATE_PRESETS.map((rate) => ({
  id: `display:anim:rate:${rate}`,
  label: animRateLabel(rate),
  action: { kind: 'anim' as const, op: 'rate' as const, value: rate }
}));

/** PAGE 三个显示位的菜单文案。位名来自 `document/map` 的 `PAGE_FLAG`，这里只给中文 */
const FLAG_LABELS: Record<PageFlagName, string> = {
  showGrid: '网格',
  showAxes: '坐标轴',
  pageLocked: '锁定整页'
};

/**
 * 「显示」菜单：按主题收成六组子菜单，顶部不再摊开二十多项。
 * 分组只改呈现层级，动作 key 与快捷键表不动——可达性查询仍能逐项找到。
 */
const DISPLAY_ITEMS: readonly MenuItem[] = [
  {
    id: 'display:view',
    label: '页面显示',
    children: PAGE_FLAG_NAMES.map((flag) => ({
      id: `display:${flag}`,
      label: FLAG_LABELS[flag],
      action: { kind: 'flag' as const, flag, on: 'toggle' as const }
    }))
  },
  // 网格图案：四个互斥项收进子菜单，避免把「页面显示」撑长
  { id: 'display:gridPattern', label: '网格图案', children: GRID_PATTERN_CHILDREN },
  {
    id: 'display:graph',
    label: '坐标系与函数',
    children: [
      { id: 'display:coordinateSystem', label: '坐标系…', action: { kind: 'dialog', which: 'coordinateSystem' } },
      { id: 'display:functionGraph', label: '函数图像…', action: { kind: 'dialog', which: 'functionGraph' } }
    ]
  },
  {
    id: 'display:snapGroup',
    label: '吸附',
    children: [
      { id: 'display:snap', label: '吸附点', action: { kind: 'mode', mode: 'snap', on: 'toggle' } },
      { id: 'display:snapGrid', label: '吸附到格点', action: { kind: 'mode', mode: 'snapGrid', on: 'toggle' } },
      { id: 'display:snapObject', label: '吸附到对象', action: { kind: 'mode', mode: 'snapObject', on: 'toggle' } }
    ]
  },
  {
    id: 'display:zoom',
    label: '缩放',
    children: [
      { id: 'display:zoomIn', label: '放大', action: { kind: 'view', op: 'zoomIn' } },
      { id: 'display:zoomOut', label: '缩小', action: { kind: 'view', op: 'zoomOut' } },
      { id: 'display:zoomReset', label: '实际大小', action: { kind: 'view', op: 'zoomReset' } },
      { id: 'display:zoomFit', label: '缩放到全图', action: { kind: 'view', op: 'zoomFit' } }
    ]
  },
  {
    id: 'display:objects',
    label: '对象显示',
    children: [
      { id: 'display:label', label: '显示标签', action: { kind: 'object', op: 'labelVisible', on: 'toggle' } },
      { id: 'display:editLabel', label: '编辑标签 / 文本', action: { kind: 'object', op: 'label', text: '' } },
      { id: 'display:hide', label: '隐藏对象', action: { kind: 'object', op: 'visible', on: false } },
      { id: 'display:show', label: '显示隐藏对象', action: { kind: 'object', op: 'visible', on: true } },
      { id: 'display:lock', label: '锁定对象', action: { kind: 'object', op: 'locked', on: true } },
      { id: 'display:unlock', label: '解锁对象', action: { kind: 'object', op: 'locked', on: false } }
    ]
  },
  {
    id: 'display:anim',
    label: '动画',
    children: [
      { id: 'display:animate', label: '动画…', action: { kind: 'dialog', which: 'animate' } },
      { id: 'display:animToggle', label: '播放 / 暂停动画', action: { kind: 'anim', op: 'toggle' } },
      { id: 'display:animStop', label: '停止动画（回到播放之前）', action: { kind: 'anim', op: 'stop' } },
      { id: 'display:animRate', label: '动画速度', children: ANIM_RATE_CHILDREN },
      { id: 'display:animRecord', label: '记录当前状态', action: { kind: 'anim', op: 'record' } }
    ]
  },
  { id: 'display:resetLayout', label: '重置界面布局', action: { kind: 'panel', panel: 'all', op: 'resetLayout' }, separatorBefore: true }
];

/**
 * 独立的「演示」菜单：进入/退出演示模式，以及两种模式共用的白板工具（画笔 / 橡皮 / 文字）。
 * 演示退出走 `mode:presentation on:false`，由外壳在退出前弹「保存 / 不保存 / 取消」。
 */
const PRESENT_ITEMS: readonly MenuItem[] = [
  { id: 'present:enter', label: '进入演示模式', action: { kind: 'mode', mode: 'presentation', on: true } },
  { id: 'present:exit', label: '退出演示模式', action: { kind: 'mode', mode: 'presentation', on: false } },
  { id: 'present:select', label: '选择（移动图形）', action: { kind: 'mode', mode: 'select', on: true }, separatorBefore: true },
  { id: 'present:pen', label: '画笔', action: { kind: 'mode', mode: 'pen', on: true } },
  { id: 'present:eraser', label: '橡皮', action: { kind: 'mode', mode: 'eraser', on: true } },
  { id: 'present:text', label: '文字', action: { kind: 'mode', mode: 'text', on: true } }
];

const HELP_ITEMS: readonly MenuItem[] = [
  { id: 'help:tutorial', label: '新手教学', action: { kind: 'tutorial', op: 'start' } },
  { id: 'help:keys', label: '快捷键与手势…', action: { kind: 'dialog', which: 'shortcuts' } },
  { id: 'help:iter', label: '迭代表…', action: { kind: 'dialog', which: 'iterTable' } },
  { id: 'help:about', label: '关于几何画板', action: { kind: 'dialog', which: 'about' }, separatorBefore: true }
];

/**
 * 把 `shortcutHint` 从快捷键表里反查填上（表见 `shortcuts.ts`）。
 * 之所以不让每个菜单项自己写一遍键串：4.6 说快捷键是可配置列表，那么「界面上显示的键」
 * 必须是同一张表的投影，否则用户改了绑定、菜单上还印着老键。这里用的是默认表，
 * 外壳渲染时把这张表换成 `UiPrefs.shortcuts` 走同一个函数（`hintsFor`）。
 */
export function hintsFor(table: Readonly<Record<string, string>>): (items: readonly MenuItem[]) => readonly MenuItem[] {
  const fill = (item: MenuItem): MenuItem => {
    const hinted: MenuItem = {
      ...item,
      ...(item.action === undefined ? {} : { shortcutHint: shortcutFor(actionKey(item.action), table) })
    };
    return item.children === undefined ? hinted : { ...hinted, children: item.children.map(fill) };
  };
  return (items) => items.map(fill);
}

/**
 * 「编辑 → 撤销 构造中点」：把撤销栈顶那一句拼进菜单项（内部规范 第 6 章给 `label` 留的显示位）。
 *
 * 与 `hintsFor` 同一条理由：菜单项的文案是**别处的表投影出来的**，不是这里手抄的。
 * 空栈时标签保持光秃秃的「撤销」——「撤销 （无）」这种写法只是把禁用态翻译成了噪音，
 * 而按下去仍然会得一句「没有可撤销的一步」（#97 的判据是有反馈，不是有字）。
 */
export function withHistoryLabels(labels: { readonly undo: string | null; readonly redo: string | null }): (items: readonly MenuItem[]) => readonly MenuItem[] {
  return (items) =>
    items.map((item) => {
      const a = item.action;
      if (a === undefined || a.kind !== 'history') return item;
      const word = a.op === 'undo' ? labels.undo : labels.redo;
      return word === null ? item : { ...item, label: `${item.label} ${word}` };
    });
}

/** 八个一级菜单（4.5 的菜单栏）。工具类三个菜单由 `ALL_TOOLS` 投影而来 */
export const MENUS: readonly Menu[] = MENU_IDS.map((id) => {
  const withHints = hintsFor(defaultShortcuts());
  const items: readonly MenuItem[] = withHints(
    id === 'file'
      ? FILE_ITEMS
      : id === 'edit'
        ? EDIT_ITEMS
        : id === 'display'
          ? DISPLAY_ITEMS
          : id === 'present'
            ? PRESENT_ITEMS
            : id === 'help'
              ? HELP_ITEMS
              : toolItems(id)
  );
  return { id, title: MENU_TITLES[id], items };
});

export function menuById(id: MenuId): Menu {
  const m = MENUS.find((x) => x.id === id);
  if (m === undefined) throw new Error(`没有这个菜单：${id}`);
  return m;
}

/**
 * 菜单栏下拉里实际展开的项（呈现投影）。`MENUS` / `menuById` 仍是完整模型：
 * 工具文件夹的「更多工具」与可达性查询都从完整表取。
 * 当前只有「构造」收窄为基本构造（`tool_groups.ts` 的 `MENU_BAR_GROUPS`），
 * 其余构造工具留在工具文件夹里，`buildEntries` 会为它们补上那条路径，入口不丢。
 */
export function menuBarItems(menuId: MenuId): readonly MenuItem[] {
  const menu = menuById(menuId);
  const all = groupsOfMenu(menuId);
  const bar = barGroupsOfMenu(menuId);
  if (bar.length === all.length) return menu.items;
  const allow = new Set(bar.map((g) => g.id));
  return menu.items.filter((i) => i.groupId !== undefined && allow.has(i.groupId));
}

/* ---------------------------------------- 入口面与可达性查询（基础设施，非纪律） */

/**
 * 「界面上每个动作至少有一条可达路径」的查询设施。
 * 原 4.1 的「≤2 步」硬上限与它的 `CAPABILITIES` / `reachableWithin` 强制检查已按需求变更删除
 * （见 ARCHITECTURE.md 第 9 节废止裁决）：分层菜单、工具文件夹、逐级展开的分类自此合法。
 * 这里保留的 `ALL_ENTRIES` / `pathsFor` / `minSteps` / `pathOf` / `labelOfActionKey` 不是纪律，
 * 而是 `chrome.ts`（图标栏 / 状态栏 tooltip）、`dialogs.ts`（键位编辑器中文路径）、
 * `shortcuts.test.ts`（新增动作必须能在界面上找到）共用的查询基础设施——删了它们，
 * 键位编辑器就只会显示 action key 而说不出「编辑 › 撤销」。
 */

/** 界面上所有可点击的东西所在的五个面（4.5 参考布局的五条区带） */
export const SURFACE_IDS = ['menubar', 'palette', 'tabs', 'rail', 'status'] as const;
export type SurfaceId = (typeof SURFACE_IDS)[number];

const SURFACE_TITLES: Record<SurfaceId, string> = {
  menubar: '菜单栏',
  palette: '工具栏',
  tabs: '页面标签',
  rail: '面板图标栏',
  status: '状态栏'
};

/**
 * 一条可点击路径。`clicks` 就是从界面空闲态到「点中这一项」所需的指针点击次数——
 * 4.1 说的「步」按这个算（键盘快捷键不计入，那是 4.6 的另一条通道，不是更少的步数）。
 */
export interface UiEntry {
  readonly surface: SurfaceId;
  readonly clicks: number;
  /** 点击序列上每一项的文案，失败时能报出真实路径而不是一个数字 */
  readonly via: readonly string[];
  readonly action: UiAction;
}

export const ALL_ENTRIES: readonly UiEntry[] = buildEntries();

function buildEntries(): readonly UiEntry[] {
  const out: UiEntry[] = [];
  // 菜单栏：点标题 1 步，标题下的项 2 步，子菜单再 +1。
  // 用 `menuBarItems` 而不是 `menu.items`：构造菜单只展开基础构造，其余构造工具
  // 的实际入口是工具文件夹（下面那一段补路径），「每条工具都有路」的守卫因此仍然成立。
  for (const menu of MENUS) {
    out.push(...menuEntries({ ...menu, items: menuBarItems(menu.id) }, [menu.title], 2));
  }
  // 工具栏（左侧图标条）：图元类工具一次点击直达，与「工具」菜单是同一批项
  for (const item of menuById('tools').items) {
    if (item.action !== undefined) out.push({ surface: 'palette', clicks: 1, via: [item.label], action: item.action });
  }
  // 工具文件夹（「更多工具」）：文件夹 → 语义组 → 工具，三次点击。13 个组是它的完整内容，
  // 不论菜单栏是否收窄都从这里露出——键位编辑器因此能给出真实可点的路径。
  for (const g of TOOL_GROUPS) {
    for (const id of g.members) {
      const tool = ALL_TOOLS.find((t) => t.id === id);
      if (tool === undefined) continue;
      out.push({
        surface: 'palette',
        clicks: 3,
        via: ['工具文件夹', g.label, tool.label],
        action: { kind: 'tool', toolId: id }
      });
    }
  }
  // 页面标签栏（4.5）：切页一次点击
  out.push({ surface: 'tabs', clicks: 1, via: ['页面标签'], action: { kind: 'page', op: 'goto' } });
  // 状态栏：缩放读数旁的 +/- 与复位（4.5 的「状态栏」条目）
  for (const [op, label] of [
    ['zoomOut', '缩小'],
    ['zoomIn', '放大'],
    ['zoomReset', '实际大小']
  ] as const) {
    out.push({ surface: 'status', clicks: 1, via: ['状态栏', label], action: { kind: 'view', op } });
  }
  return out;
}

function menuEntries(menu: Menu | MenuItem, via: readonly string[], clicks: number): readonly UiEntry[] {
  const items = 'items' in menu ? menu.items : (menu.children ?? []);
  const out: UiEntry[] = [];
  for (const item of items) {
    if (item.action !== undefined) out.push({ surface: 'menubar', clicks, via: [...via, item.label], action: item.action });
    if (item.children !== undefined) out.push(...menuEntries(item, [...via, item.label], clicks + 1));
  }
  return out;
}

export function pathOf(entry: UiEntry): string {
  return `${SURFACE_TITLES[entry.surface]} › ${entry.via.join(' › ')}（${entry.clicks} 步）`;
}

/** 满足 `pattern` 的所有路径，按步数升序。空数组 = 这个动作在界面上无处可点 */
export function pathsFor(pattern: Partial<UiAction>): readonly UiEntry[] {
  return ALL_ENTRIES.filter((e) => actionMatches(e.action, pattern)).sort((a, b) => a.clicks - b.clicks || a.surface.localeCompare(b.surface));
}

/**
 * 动作键的中文名字：取所有面上最短那条路径的点击序列（`编辑 › 撤销`）。
 * 键位编辑器与「待接」提示都读它。查不到返回 null 而不是把 action key 直译成中文——
 * 界面上出现一个菜单里没有的名字，正是 #84 要防的那种分家。
 */
export function labelOfActionKey(key: string): string | null {
  let best: UiEntry | null = null;
  for (const e of ALL_ENTRIES) {
    if (actionKey(e.action) !== key) continue;
    if (best === null || e.clicks < best.clicks) best = e;
  }
  return best === null ? null : best.via.join(' › ');
}

/** 最短步数；`null` = 不可达 */
export function minSteps(pattern: Partial<UiAction>): number | null {
  const p = pathsFor(pattern)[0];
  return p === undefined ? null : p.clicks;
}

/* ---------------------------------------------------------------- 右键菜单（4.3 长按） */

/** 长按 / 右键的命中档：与 `render/hit.ts` 的优先级同源，外壳把命中结果翻成其中之一 */
export type ContextClass = 'point' | 'path' | 'interior' | 'text' | 'blank';

const OBJECT_SHARED: readonly MenuItem[] = [
  { id: 'ctx:visible', label: '隐藏', action: { kind: 'object', op: 'visible', on: false } },
  { id: 'ctx:locked', label: '锁定', action: { kind: 'object', op: 'locked', on: true } },
  // 右键的「复制」取的是当前选择集（长按那一下已经把它选中了），与菜单里那条是同一个 action（#84）
  { id: 'ctx:copy', label: '复制', action: { kind: 'selection', op: 'copy' } },
  { id: 'ctx:delete', label: '删除', action: { kind: 'object', op: 'delete' } }
];

/**
 * 右键菜单的项。约束（由测试保证）：**这里每一项的 actionKey 都必须已经在某个一级菜单里出现过**，
 * 否则它就是只有右键能点到的私货——偏好、快捷键表、无障碍（键盘没法触达）都会因此漏掉它。
 */
export function contextMenuFor(cls: ContextClass): readonly MenuItem[] {
  if (cls === 'blank') {
    return [
      { id: 'ctx:select', label: '全选', action: { kind: 'selection', op: 'all' } },
      { id: 'ctx:paste', label: '粘贴', action: { kind: 'selection', op: 'paste' } },
      { id: 'ctx:zoomReset', label: '实际大小', action: { kind: 'view', op: 'zoomReset' } },
      { id: 'ctx:grid', label: '网格', action: { kind: 'flag', flag: 'showGrid', on: 'toggle' } }
    ];
  }
  const head: MenuItem[] =
    cls === 'text'
      ? [{ id: 'ctx:label', label: '编辑标签', action: { kind: 'object', op: 'label', text: '' } }]
      : cls === 'point'
        ? [{ id: 'ctx:label', label: '显示标签', action: { kind: 'object', op: 'labelVisible', on: true } }]
        : cls === 'path'
          ? [{ id: 'ctx:point', label: '在对象上作点', action: { kind: 'tool', toolId: 'point' } }]
          : [{ id: 'ctx:label', label: '显示标签', action: { kind: 'object', op: 'labelVisible', on: true } }];
  return [...head, ...OBJECT_SHARED];
}

/* ---------------------------------------------------------------- pending 台账 */

export interface PendingItem {
  readonly key: string;
  readonly path: string;
  readonly action: UiAction;
  readonly pending: string;
}

function walk(items: readonly MenuItem[], via: readonly string[], into: PendingItem[]): void {
  for (const item of items) {
    const path = [...via, item.label];
    if (item.pending !== undefined && item.action !== undefined) {
      into.push({ key: actionKey(item.action), path: path.join(' › '), action: item.action, pending: item.pending });
    }
    if (item.children !== undefined) walk(item.children, path, into);
  }
}

/** 所有已占位、后端未接的菜单项（含子菜单）。台账变化必须过第 9 章裁决，所以测试把它钉住 */
export function collectPending(): readonly PendingItem[] {
  const out: PendingItem[] = [];
  for (const menu of MENUS) walk(menu.items, [menu.title], out);
  return out;
}

/** 菜单里出现过的全部动作键：快捷键表与右键菜单的合法性都以它为准 */
export function menuActionKeys(): ReadonlySet<string> {
  const set = new Set<string>();
  for (const e of ALL_ENTRIES) if (e.surface === 'menubar') set.add(actionKey(e.action));
  return set;
}

/**
 * 动作键 → 那条动作本身（`UiAction` 的字符串形式在快捷键表里存的就是它）。
 * 只认五个面上出现过的条目：词表里的动作未必都能点（`mode:font` 就是），
 * 而**能按的键必须能点**，所以查不到就返回 null，外壳不自己拼一个动作出来。
 */
export function actionForKey(key: string): UiAction | null {
  for (const e of ALL_ENTRIES) {
    if (actionKey(e.action) === key) return e.action;
  }
  return null;
}

/** 类型名（对象列表与属性面板标题共用；`typeLabel` 在内核侧只有一份，这里不另写中文表） */
export function typeNameOf(type: ObjType): string {
  return typeLabel(type);
}
