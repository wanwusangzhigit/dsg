/**
 * 快捷键表（agents.md 4.6：「快捷键是一份可配置的列表」的默认值）。
 *
 * 两条推导规则，为的是让「界面显示的键」与「真正生效的键」不会分家：
 * ① 工具类动作（`tool:<id>`）的默认键**只取自 `Tool.defaultShortcut`**，这张表不重复写一遍；
 * ② 非工具动作在这张表里按键串与 `actionKey` 对应，菜单项右侧的提示文字由 `menu.ts` 反查这里。
 * 于是「给撤销绑 Ctrl+Z」改一处，菜单、命令面板、`keys` 设置界面同步跟着变。
 *
 * 键串语法：`Ctrl+Shift+Z`、`Del`、`F5`、`Ctrl++`（加号本身是键）。大小写与顺序都不算差异，
 * 规范化交给 `normalizeKeys`，冲突检测那条测试因此不会因为「Shift+Ctrl+Z 写成 Ctrl+Shift+Z」而误报。
 */

import { ALL_TOOLS } from '../interaction/tools';

/** 修饰键的规范顺序（冲突检测与显示共用一套排序，否则同一组合键会有两种写法） */
const MOD_ORDER = ['ctrl', 'alt', 'shift', 'meta'] as const;
const MODIFIER_SET: ReadonlySet<string> = new Set(MOD_ORDER);

/** 单独成键的命名键（不写字母也不该被当成修饰键） */
const NAMED_KEYS: ReadonlySet<string> = new Set([
  'del',
  'ins',
  'esc',
  'enter',
  'space',
  'tab',
  'pagedown',
  'pageup',
  'home',
  'end',
  'left',
  'right',
  'up',
  'down',
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6'
]);

/**
 * 拆一个键串成「修饰键（规范顺序）+ 主键」。
 * `Ctrl++` 拆开会得到 `['ctrl','','']`——末段空且倒数第二段也空，说明主键就是加号本身，
 * 而不是「只有修饰键」。这条特例是加号键的唯一表达方式，写错就会把放大功能绑到一个空键上。
 */
function parseKeys(bind: string): { readonly mods: readonly string[]; readonly key: string } {
  const raw = bind.trim();
  if (raw === '') return { mods: [], key: '' };
  const parts = raw.split('+').map((p) => p.trim().toLowerCase());
  let key = parts[parts.length - 1] ?? '';
  const head = parts.slice(0, -1);
  if (key === '' && head.length > 0 && head[head.length - 1] === '') {
    key = '+';
    head.pop();
  }
  const mods = head.filter((m) => m !== '');
  // 未知修饰键保留在后面，不至于被静默丢掉（丢了的绑定看起来就像「按了没反应」）
  return { mods: [...MOD_ORDER.filter((m) => mods.includes(m)), ...mods.filter((m) => !MODIFIER_SET.has(m))], key };
}

/** 规范化：判断「两个键串是不是同一个绑定」的唯一口径 */
export function normalizeKeys(bind: string): string {
  const { mods, key } = parseKeys(bind);
  return [...mods, key].join('+');
}

/** 一个键串是不是「一个真正的键」：只有修饰键的串（`Ctrl+`、`Ctrl`）与空串都不算 */
export function isBindable(bind: string): boolean {
  const { key } = parseKeys(bind);
  if (key === '') return false;
  return !MODIFIER_SET.has(key) || NAMED_KEYS.has(key);
}

/**
 * 非工具动作的默认绑定。刻意不用裸字母键——工具表已经占了 V P L N R C A G 八个字母，
 * 单键留给工具是「几何画板」的肌肉记忆，界面级操作一律带修饰键（`tool:*` 的键不在这张表里，
 * 它们由 `ALL_TOOLS` 提供，两处不会撞，撞了由 `shortcutCollisions` 报出来）。
 */
const NON_TOOL_KEYS: Readonly<Record<string, string>> = {
  'history:undo': 'Ctrl+Z',
  'history:redo': 'Ctrl+Shift+Z',
  'selection:all': 'Ctrl+A',
  'selection:none': 'Ctrl+Shift+A',
  'selection:copy': 'Ctrl+C',
  'selection:cut': 'Ctrl+X',
  'selection:paste': 'Ctrl+V',
  'selection:duplicate': 'Ctrl+D',
  'object:delete': 'Del',
  'object:label': 'F2',
  'object:labelVisible': 'Ctrl+L',
  'dialog:new': 'Ctrl+N',
  'dialog:open': 'Ctrl+O',
  'dialog:save': 'Ctrl+S',
  'dialog:saveAs': 'Ctrl+Shift+S',
  'page:new': 'Ctrl+Shift+N',
  'page:next': 'Ctrl+PageDown',
  'page:prev': 'Ctrl+PageUp',
  'flag:showGrid': 'Ctrl+G',
  'flag:showAxes': 'Ctrl+Shift+G',
  'view:zoomIn': 'Ctrl++',
  'view:zoomOut': 'Ctrl+-',
  'view:zoomReset': 'Ctrl+0',
  'view:zoomFit': 'Ctrl+Shift+F',
  'panel:tools': 'Ctrl+Shift+T',
  'panel:properties': 'Ctrl+Shift+P',
  'panel:objects': 'Ctrl+Shift+O',
  // 动画只给「播放 / 暂停」一个键（2.15 的三个全局控制里，用户按得最多的就是这个）。
  // F4 是剩下的空白位：F2 归标签、F5 归演示模式，F3/F6 留给后续轮，停止与倍率走菜单两步
  'anim:toggle': 'F4',
  'mode:presentation': 'F5'
};

/** 完整默认表：`actionKey → 键串`。工具部分从 `ALL_TOOLS` 取（空串表示默认不绑，布局层可配） */
export function defaultShortcuts(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of ALL_TOOLS) {
    if (t.defaultShortcut !== '') out[`tool:${t.id}`] = t.defaultShortcut;
  }
  for (const [key, bind] of Object.entries(NON_TOOL_KEYS)) out[key] = bind;
  return out;
}

/** 表内查一个动作的键；没绑就返回空串（菜单右栏因此是空的，而不是「undefined」） */
export function shortcutFor(actionKey: string, table: Readonly<Record<string, string>> = defaultShortcuts()): string {
  return table[actionKey] ?? '';
}

export interface ShortcutCollision {
  readonly normalized: string;
  readonly keys: readonly string[];
}

/** 同一个物理键绑了两件事的清单。4.6 的「可配置」必须建立在默认值无歧义之上，所以这条要能测 */
export function shortcutCollisions(table: Readonly<Record<string, string>> = defaultShortcuts()): readonly ShortcutCollision[] {
  const byKey = new Map<string, string[]>();
  for (const [action, bind] of Object.entries(table)) {
    if (bind === '') continue;
    const norm = normalizeKeys(bind);
    const list = byKey.get(norm);
    if (list === undefined) byKey.set(norm, [action]);
    else list.push(action);
  }
  return [...byKey.entries()]
    .filter(([, actions]) => actions.length > 1)
    .map(([normalized, keys]) => ({ normalized, keys }))
    .sort((a, b) => a.normalized.localeCompare(b.normalized));
}

/** 键串里有非修饰键但整体只有修饰键（`Ctrl+`）这类坏绑定 */
export function unbindable(table: Readonly<Record<string, string>> = defaultShortcuts()): readonly string[] {
  return Object.entries(table)
    .filter(([, bind]) => !isBindable(bind))
    .map(([action]) => action);
}
