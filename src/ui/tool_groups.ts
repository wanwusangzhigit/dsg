/**
 * 工具的语义分组（`ALL_TOOLS` 的呈现层分类，M10）。
 *
 * 参考原版几何画板左侧「工具文件夹」的编号分类（01 线工具 / 02 角工具 / 03 三角形 … 18 页面模版）：
 * 工具表本身是**一张扁平数据**，状态机按 id 判收（#70），这里给它加一层纯粹的呈现分组，
 * 让 62 条工具在菜单与工具箱里按几何语义成组、可折叠，而不是一字排开。
 *
 * 三条边界：
 * - **不动 `Tool` 类型、不动 `machine.ts`**：分组是 UI 呈现口径，不是工具行为。工具表仍是唯一事实来源，
 *   这里只按 `id` 引用它；`machine.ts` 里没有一个 `if (tool.id === …)` 因分组而生。
 * - **不在菜单里插入独立「标题项」**：`menu.ts` 把 `groupTitle` 挂在每组第一项上，项数仍 ≡ 工具数，
 *   于是「菜单覆盖全部工具」「每个动作一条可达路径」（#84 / 可达性基础设施）全部不变。
 * - **折叠是会话内视图状态**：存在 `Chrome` 的一个 `Set<groupId>` 里，跨菜单重建保持，不进撤销栈、
 *   不改文档、不进 `UiPrefs`、不进 `.gsb`（与 #116 的动画配置同一条界线，登记在 `LAYOUT.md` §9）。
 *
 * 本文件**零依赖**：不 import `menu.ts` / `tools.ts`，避免循环；「组内每个工具确实属于该菜单」由
 * `test/ui/tool_groups.test.ts` 用 `menuIdOfTool()` 逐条核验（覆盖率守卫，新增工具忘了归类当场红）。
 */

/** 分组只落在四个工具菜单里；用字面量而非 `MenuId` 以免反向依赖 `menu.ts` */
export type ToolMenu = 'tools' | 'construct' | 'measure' | 'transform';

export interface ToolGroup {
  readonly id: string;
  readonly label: string;
  readonly menu: ToolMenu;
  /** 该组内的工具 id，顺序即组内显示顺序 */
  readonly members: readonly string[];
}

/**
 * 13 个语义组，数组顺序即各菜单内的显示顺序。同菜单的组按这里出现的先后相邻排列。
 * 跨菜单的组（如「圆工具」在工具菜单、「三角形的圆」在构造菜单）刻意分开：一组必须整体属于一个菜单，
 * 否则标题会在两个菜单里各出现一次而成员被拆散。
 */
export const TOOL_GROUPS: readonly ToolGroup[] = [
  { id: 'select-point', label: '选择与点', menu: 'tools', members: ['select', 'hand', 'point'] },
  { id: 'lines', label: '线工具', menu: 'tools', members: ['segment', 'ray', 'line', 'vector'] },
  { id: 'circles', label: '圆工具', menu: 'tools', members: ['circle', 'circle-radius', 'circle-3p', 'tangent', 'common-tangent'] },
  { id: 'polygons', label: '多边形', menu: 'tools', members: ['polygon'] },
  { id: 'coords', label: '坐标系', menu: 'tools', members: ['coord'] },

  {
    id: 'basic-construct',
    label: '基础构造',
    menu: 'construct',
    members: ['midpoint', 'intersection', 'perpendicular', 'parallel', 'perpendicular-foot', 'angle-bisector', 'cut-length', 'equal-angle', 'divide-segment', 'divide-angle']
  },
  {
    id: 'triangle-centers',
    label: '三角形的心',
    menu: 'construct',
    members: [
      'symmedian-point', 'isogonal-conjugate', 'orthocenter', 'incenter', 'circumcenter',
      'centroid', 'excenter', 'gergonne-point', 'nagel-point', 'brocard-first', 'brocard-second'
    ]
  },
  {
    id: 'triangle-lines',
    label: '三角形的线与圆',
    menu: 'construct',
    members: ['symmedian', 'euler-line', 'simson-line', 'circumcircle', 'incircle', 'nine-point-circle', 'excircle']
  },
  {
    id: 'projective',
    label: '射影与反演',
    menu: 'construct',
    members: ['harmonic-conjugate', 'inverse-point', 'spiral-center', 'radical-axis', 'polar-line']
  },
  {
    id: 'arcs-interiors',
    label: '弧与内部',
    menu: 'construct',
    members: ['arc', 'arc-on-circle', 'polygon-interior', 'circle-interior', 'sector-interior', 'bow-interior']
  },
  { id: 'locus', label: '轨迹', menu: 'construct', members: ['locus'] },

  {
    id: 'measures',
    label: '度量',
    menu: 'measure',
    members: [
      'measure-length', 'measure-area', 'measure-perimeter', 'measure-coordinate', 'measure-slope',
      'measure-distance', 'measure-ratio', 'measure-angle', 'measure-arc-angle'
    ]
  },
  { id: 'parameters', label: '参数', menu: 'measure', members: ['parameter'] },

  { id: 'transforms', label: '变换', menu: 'transform', members: ['translate', 'rotate', 'dilate', 'reflect'] }
];

/** 某个菜单里的组，按 `TOOL_GROUPS` 的顺序。传非工具菜单的 id 时返回空表（不抛，调用方便） */
export function groupsOfMenu(menu: string): readonly ToolGroup[] {
  return TOOL_GROUPS.filter((g) => g.menu === menu);
}

/**
 * 菜单栏下拉里真正展开的组（未列出的菜单 = 全部组照旧展开）。
 * 「构造」只展开基础构造：40 条构造工具铺在下拉里太长；其余组仍完整留在工具文件夹
 * （左侧图标条的「更多工具」）里，入口一个都不少。工具文件夹本身**不受此表影响**。
 */
export const MENU_BAR_GROUPS: Readonly<Partial<Record<ToolMenu, readonly string[]>>> = {
  // 轨迹只有一条工具，却是「拖出来看关系」最常用的一步，和基础构造一起露在菜单栏
  construct: ['basic-construct', 'locus']
};

/** 菜单栏要显示的组；没有配置就是全部组（顺序同 `groupsOfMenu`） */
export function barGroupsOfMenu(menu: string): readonly ToolGroup[] {
  const allow = MENU_BAR_GROUPS[menu as ToolMenu];
  if (allow === undefined) return groupsOfMenu(menu);
  return groupsOfMenu(menu).filter((g) => allow.includes(g.id));
}

const GROUP_BY_TOOL = new Map<string, ToolGroup>();
for (const g of TOOL_GROUPS) for (const id of g.members) GROUP_BY_TOOL.set(id, g);

/** 工具 id → 组；未归类返回 null（覆盖率守卫会保证 `ALL_TOOLS` 里不会有这样的工具） */
export function groupOf(toolId: string): ToolGroup | null {
  return GROUP_BY_TOOL.get(toolId) ?? null;
}
