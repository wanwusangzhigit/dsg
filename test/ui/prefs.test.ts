/**
 * 界面偏好（4.2）的单测。
 *
 * 这一层是**系统边界**：内容来自 `localStorage` / userData 文件，可能被手改、可能是上个版本的残留、
 * 可能是半个 JSON。所以「读进来先净化」不是防御性代码，而是这一层唯一的入口——
 * 未净化的值一旦流进面板尺寸，表现是面板拖到屏幕外、再也点不到，那是很难恢复的用户状态。
 *
 * 另一条更重要的断言是**偏好的键面里不许出现文档字段**（4.2 的「不写进文档数据」）。
 * 这句话光靠「我们没写」是不够的：`UiPrefs` 与 `PageRecord` 的字段名有重叠风险
 * （`scale`、`origin`、`gridSpacing`…），一旦有人为了省事把视口存进偏好，
 * 同一份 `.gsb` 就会在不同机器上画出不同的图，而这是无法从文件本身查出的。
 */

import { describe, expect, it } from 'vitest';
import { PANEL_IDS } from '../../src/ui/action';
import { defaultShortcuts, shortcutCollisions } from '../../src/ui/shortcuts';
import {
  DEFAULT_PANEL_LAYOUT,
  PANEL_SIZE_LIMITS,
  PREFS_VERSION,
  defaultPrefs,
  parsePrefs,
  prefKeyPaths,
  resetLayout,
  resetPanel,
  sanitize,
  serializePrefs
} from '../../src/ui/prefs';

/** 文档层的字段名：这些一个都不许出现在偏好里 */
const DOCUMENT_FIELDS = [
  'pageId',
  'docs',
  'view',
  'flags',
  'selection',
  'viewport',
  'scene',
  'scale',
  'origin',
  'gridSpacing',
  'gridMode',
  'bgColor',
  'size',
  'dpr',
  'meta',
  'params',
  'parents'
];

describe('默认值 = 4.5 的参考布局', () => {
  it('左侧工具条 + 右侧双面板，三条区带全开', () => {
    const p = defaultPrefs();
    expect(p.version).toBe(PREFS_VERSION);
    expect(p.chrome).toEqual({ menubar: true, tabbar: true, statusbar: true });
    expect(Object.keys(p.panels).sort()).toEqual([...PANEL_IDS].sort());
    expect(p.panels.tools.dock).toBe('left');
    expect(p.panels.properties.dock).toBe('right');
    expect(p.panels.objects.dock).toBe('right');
    expect(Object.values(p.panels).every((panel) => panel.visible && !panel.collapsed)).toBe(true);
  });

  it('默认快捷键表就是 4.6 那张表（不另存一份）', () => {
    expect(defaultPrefs().shortcuts).toEqual(defaultShortcuts());
  });

  it('每次调用返回新对象：偏好是可变运行状态，共享一份会被外壳改脏', () => {
    const a = defaultPrefs();
    const b = defaultPrefs();
    expect(a.panels).not.toBe(b.panels);
    expect(a.shortcuts).not.toBe(b.shortcuts);
    expect(a.chrome).not.toBe(b.chrome);
  });
});

describe('重置界面布局（4.2 的退路）', () => {
  it('布局回到默认，快捷键保持用户的那份', () => {
    const user = defaultPrefs();
    const edited = { ...user, shortcuts: { ...user.shortcuts, 'history:undo': 'Ctrl+J' }, chrome: { ...user.chrome, menubar: false } };
    const reset = resetLayout(edited);
    expect(reset.chrome).toEqual(defaultPrefs().chrome);
    expect(reset.panels).toEqual(defaultPrefs().panels);
    expect(reset.shortcuts['history:undo']).toBe('Ctrl+J');
  });

  it('只重置单块面板时其余不动', () => {
    const user = defaultPrefs();
    const moved = { ...user, panels: { ...user.panels, objects: { ...user.panels.objects, dock: 'left' as const, width: 320 } } };
    const reset = resetPanel(moved, 'objects');
    expect(reset.panels.objects).toEqual(DEFAULT_PANEL_LAYOUT.objects);
    expect(reset.panels.properties).toEqual(moved.panels.properties);
    expect(reset.panels.tools).toEqual(moved.panels.tools);
  });
});

describe('净化（外部数据 → 可用偏好）', () => {
  it('坏输入一律退回默认，不抛异常', () => {
    for (const bad of [undefined, null, '', '{', 'not json', '3', '"x"', '[]', 'true']) {
      expect(parsePrefs(bad), JSON.stringify(bad)).toEqual(defaultPrefs());
    }
  });

  it('尺寸越界被钳位：面板不能拖到点不到', () => {
    const p = sanitize({ panels: { properties: { width: 99999, height: -50 }, objects: { width: 1 }, tools: { width: 99999 } } });
    expect(p.panels.properties.width).toBe(PANEL_SIZE_LIMITS.properties.maxWidth);
    expect(p.panels.properties.height).toBe(PANEL_SIZE_LIMITS.properties.minHeight);
    expect(p.panels.objects.width).toBe(PANEL_SIZE_LIMITS.objects.minWidth);
    // 工具栏是一列图标，上限比两块右侧面板小：560 像素宽的工具栏不是自由，是误操作
    expect(p.panels.tools.width).toBe(PANEL_SIZE_LIMITS.tools.maxWidth);
  });

  it('每块面板的默认尺寸落在自己的允许范围内（否则每走一次读写循环布局就漂一格）', () => {
    for (const id of PANEL_IDS) {
      const d = DEFAULT_PANEL_LAYOUT[id];
      const l = PANEL_SIZE_LIMITS[id];
      expect(d.width >= l.minWidth && d.width <= l.maxWidth, `${id}.width=${d.width}`).toBe(true);
      expect(d.height >= l.minHeight && d.height <= l.maxHeight, `${id}.height=${d.height}`).toBe(true);
    }
    expect(sanitize(defaultPrefs())).toEqual(defaultPrefs());
  });

  it('非数值的尺寸 / 认不出的停靠边 / 字符串布尔都退回默认', () => {
    const p = sanitize({ panels: { properties: { width: 'big', height: NaN, dock: 'nowhere', visible: 'yes', collapsed: 1 } } });
    expect(p.panels.properties).toEqual(DEFAULT_PANEL_LAYOUT.properties);
  });

  it('折叠与显隐是两个独立字段（收起后面板仍要一步可达）', () => {
    const p = sanitize({ panels: { objects: { visible: false, collapsed: true, dock: 'bottom', width: 200, height: 120 } } });
    expect(p.panels.objects).toEqual({ visible: false, collapsed: true, dock: 'bottom', width: 200, height: 120 });
  });

  it('缺字段补默认、多字段丢弃：一次读写循环不会把废弃字段钉在磁盘上', () => {
    const p = sanitize({ chrome: { menubar: false }, legacyField: 1, panels: { tools: { width: 60 } }, nonsense: { a: 1 } });
    expect(p.chrome.menubar).toBe(false);
    expect(p.chrome.tabbar).toBe(true);
    expect(p.panels.tools.width).toBe(60);
    expect(p.panels.tools.dock).toBe('left');
    expect(JSON.stringify(p)).not.toContain('legacyField');
    expect(JSON.stringify(p)).not.toContain('nonsense');
    expect(p.version).toBe(PREFS_VERSION);
  });

  it('未知面板 id 被忽略，已知的那块照常读', () => {
    const p = sanitize({ panels: { dock: { width: 400 }, properties: { width: 300 } } });
    expect(p.panels.properties.width).toBe(300);
    expect(Object.keys(p.panels).sort()).toEqual([...PANEL_IDS].sort());
  });

  it('快捷键表按条合并：用户改的留下、没改的从默认补、按不出来的串丢掉', () => {
    const p = sanitize({ shortcuts: { 'history:undo': 'Ctrl+J', 'tool:point': 42, 'view:zoomIn': 'Ctrl+Plus', 'history:redo': 'Ctrl+', 'flag:showGrid': '' } });
    expect(p.shortcuts['history:undo']).toBe('Ctrl+J');
    expect(p.shortcuts['tool:point']).toBe('P');
    expect(p.shortcuts['view:zoomIn']).toBe('Ctrl+Plus');
    // 只有修饰键的串按不出来，留着就是一条永远不响的死绑定
    expect(p.shortcuts['history:redo']).toBe('Ctrl+Shift+Z');
    // 空串是「用户主动解绑」，与「这条没改过」是两回事，必须原样保留
    expect(p.shortcuts['flag:showGrid']).toBe('');
    expect(p.shortcuts['page:next']).toBe('Ctrl+PageDown');
    // 已经不存在的动作键（老版本留下的）不接受：否则它会被一次读写循环永久钉在磁盘上
    const stale = sanitize({ shortcuts: { 'tool:已经不存在的工具': 'Ctrl+K' } });
    expect(stale.shortcuts['tool:已经不存在的工具']).toBeUndefined();
  });

  it('同一张冲突检测表也能查用户改过的表（编辑界面的校验与这里同源）', () => {
    const p = sanitize({ shortcuts: { 'history:undo': 'Ctrl+Z', 'history:redo': 'Ctrl+Z' } });
    const clashes = shortcutCollisions(p.shortcuts);
    expect(clashes.length).toBeGreaterThan(0);
    expect(clashes[0]!.normalized).toBe('ctrl+z');
  });

  it('读写幂等：sanitize(sanitize(x)) === sanitize(x)，序列化再读回逐字不动', () => {
    const raw = { chrome: { statusbar: false }, panels: { properties: { width: 420, dock: 'float' } }, shortcuts: { 'object:delete': 'Backspace' }, junk: true };
    const once = sanitize(raw);
    expect(sanitize(once)).toEqual(once);
    expect(parsePrefs(serializePrefs(once))).toEqual(once);
  });
});

describe('偏好与文档数据的分界（4.2）', () => {
  it('偏好的键面里没有任何文档字段', () => {
    const paths = prefKeyPaths();
    expect(paths.length).toBeGreaterThan(0);
    const leaked = paths
      .flatMap((path) => path.split('.'))
      .filter((segment) => DOCUMENT_FIELDS.includes(segment));
    expect(leaked).toEqual([]);
  });

  it('键路径是有限、可枚举、可写进 LAYOUT.md 的一张表', () => {
    const paths = prefKeyPaths();
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths).toContain('version');
    expect(paths).toContain('chrome.menubar');
    expect(paths).toContain('panels.properties.width');
    expect(paths).toContain('panels.objects.collapsed');
    expect(paths.every((p) => p.startsWith('chrome.') || p.startsWith('panels.') || p.startsWith('shortcuts.') || p === 'version')).toBe(true);
  });

  it('面板的可见性、折叠、停靠边、宽、高五项齐备（4.2 逐个点到名字）', () => {
    const paths = prefKeyPaths();
    for (const id of PANEL_IDS) {
      for (const field of ['visible', 'collapsed', 'dock', 'width', 'height']) {
        expect(paths, `panels.${id}.${field}`).toContain(`panels.${id}.${field}`);
      }
    }
  });
});
