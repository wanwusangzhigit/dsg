/**
 * 菜单模型的可执行检查。
 *
 * 这一整个文件在做一件事：把架构承诺变成断言（做法同第 9 节 #70）。
 * 「菜单覆盖全部工具」「每个动作至少有一条可达路径」「待接后端的占位项有台账」这几句话
 * 写在文档里会随布局改动悄悄失效，写成测试就必须在改动时被正面处理一次。
 *
 * 原 4.1 的「两步可达」硬上限已废止（见 ARCHITECTURE.md 第 9 节废止裁决）：
 * 分层菜单、工具文件夹、逐级展开的分类自此合法，不再对点击步数设限。
 * 这里保留的最低守卫是「入口不许藏起来」——每个动作、`ALL_TOOLS` 里每条工具
 * 都至少有一条 `ALL_ENTRIES` 路径，这是键位编辑器中文路径（#84）能成立的底座。
 */

import { describe, expect, it } from 'vitest';
import { ObjType } from '../../src/core/objects/types';
import { ANIM_RATE_PRESETS } from '../../src/document/animation';
import { ALL_TOOLS } from '../../src/interaction/tools';
import { actionKey, GRID_MODE_NAMES } from '../../src/ui/action';
import { type MenuId, type MenuItem } from '../../src/ui/menu';
import {
  ALL_ENTRIES,
  MENUS,
  PANEL_TITLES,
  TYPE_RANGES,
  collectPending,
  contextMenuFor,
  menuActionKeys,
  menuById,
  menuIdOfTarget,
  minSteps,
  orphanTools,
  pathsFor
} from '../../src/ui/menu';

/** 工具类菜单（其余五个是应用级菜单，内容与工具表无关） */
const TOOL_MENUS: readonly MenuId[] = ['tools', 'construct', 'measure', 'transform'];

function toolItemsOf(menuId: MenuId): readonly MenuItem[] {
  return menuById(menuId).items.filter((i) => i.action?.kind === 'tool');
}

describe('菜单表结构', () => {
  it('八个一级菜单，标题与 4.5 的菜单栏一致', () => {
    expect(MENUS.map((m) => m.title)).toEqual(['文件', '编辑', '显示', '工具', '构造', '度量', '变换', '帮助']);
  });

  it('每一个菜单项要么有动作、要么有子菜单，id 全页唯一', () => {
    const seen = new Set<string>();
    const walk = (items: readonly { id: string; label: string; action?: unknown; children?: readonly unknown[] }[], where: string): void => {
      for (const item of items) {
        expect(seen.has(item.id), `id 撞车：${item.id}（${where}）`).toBe(false);
        seen.add(item.id);
        expect(item.action === undefined && item.children === undefined, `${where} › ${item.id} 既没有动作也没有子项`).toBe(false);
        if (item.children !== undefined) walk(item.children as never, `${where} › ${item.label}`);
      }
    };
    for (const menu of MENUS) walk(menu.items, menu.title);
  });

  it('菜单里没有空标签（分隔线走 separatorBefore，不靠插一个空条目）', () => {
    const labels: string[] = [];
    const walk = (items: readonly { label: string; children?: readonly unknown[] }[]): void => {
      for (const item of items) {
        labels.push(item.label);
        if (item.children !== undefined) walk(item.children as never);
      }
    };
    for (const menu of MENUS) walk(menu.items);
    expect(labels.filter((l) => l.trim() === '')).toEqual([]);
  });
});

describe('菜单覆盖工具表（新工具不会漏出界面）', () => {
  it('没有任何工具落在编号段空隙里', () => {
    expect(orphanTools()).toEqual([]);
  });

  it('四个工具菜单的项数 ≡ 工具表条数，且每条工具恰好出现一次', () => {
    const items = TOOL_MENUS.flatMap((id) => toolItemsOf(id));
    expect(items.length).toBe(ALL_TOOLS.length);
    const ids = items.map((i) => (i.action as { toolId: string }).toolId).sort();
    expect(ids).toEqual(ALL_TOOLS.map((t) => t.id).sort());
  });

  it('菜单项的文案就是工具自己的 label（界面不另起一套名字）', () => {
    for (const tool of ALL_TOOLS) {
      const item = TOOL_MENUS.flatMap((id) => toolItemsOf(id)).find((i) => i.id === tool.id);
      expect(item, `菜单里没有 ${tool.id}`).toBeDefined();
      expect(item!.label).toBe(tool.label);
    }
  });

  it('编号区间表与 `menuIdOfTarget` 一致（改区间必须先过这里）', () => {
    // 这一条是给未来的工具准备的：给类型编号时若改动区间表，这里先红，而不是菜单里莫名多出/少掉一项
    expect(TYPE_RANGES.some((r) => r.lo === 0x0001 && r.menu === 'tools')).toBe(true);
    expect(TYPE_RANGES.every((r) => r.lo <= r.hi)).toBe(true);
    expect(menuIdOfTarget(ObjType.MIDPOINT)).toBe('construct');
    expect(menuIdOfTarget(ObjType.CIRCLE_CP)).toBe('tools');
    expect(menuIdOfTarget(ObjType.ARC_3P)).toBe('construct');
    expect(menuIdOfTarget(ObjType.LOCUS)).toBe('construct');
    expect(menuIdOfTarget(ObjType.MEASURE_RATIO)).toBe('measure');
    expect(menuIdOfTarget(ObjType.TRANSFORM_IMAGE)).toBe('transform');
    // 区间不许重叠：重叠时第一个匹配赢，菜单归属就会取决于表里的行序
    const sorted = [...TYPE_RANGES].sort((a, b) => a.lo - b.lo);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i]!.lo > sorted[i - 1]!.hi, `区间 ${JSON.stringify(sorted[i])} 与前一条重叠`).toBe(true);
    }
  });
});

describe('可达性查询（基础设施，非步数纪律）', () => {
  it('每条工具都至少有一条可达路径（入口不许藏起来，步数不限）', () => {
    const lost = ALL_TOOLS.filter((t) => minSteps({ kind: 'tool', toolId: t.id }) === null);
    expect(lost.map((t) => t.id)).toEqual([]);
  });

  it('入口面覆盖全部工具（ALL_ENTRIES 里能找到每一条工具动作）', () => {
    const keys = new Set(ALL_ENTRIES.map((e) => actionKey(e.action)));
    const missing = ALL_TOOLS.filter((t) => !keys.has(actionKey({ kind: 'tool', toolId: t.id })));
    expect(missing.map((t) => t.id)).toEqual([]);
  });

  it('三块面板隐藏后仍能一步点开（4.2 的显隐不等于找不到）', () => {
    for (const id of Object.keys(PANEL_TITLES) as (keyof typeof PANEL_TITLES)[]) {
      const rail = pathsFor({ kind: 'panel', panel: id }).filter((e) => e.surface === 'rail');
      expect(rail.length, PANEL_TITLES[id]).toBeGreaterThan(0);
      expect(rail[0]!.clicks).toBe(1);
    }
  });

  it('网格图案与动画倍率子菜单覆盖完整，每个预设都可达', () => {
    // 步数不再受「≤2」限制；这里只守「每个预设都点得到」与「子菜单不漏项」
    expect(minSteps({ kind: 'view', op: 'gridMode', mode: 'square' })).not.toBeNull();
    for (const rate of ANIM_RATE_PRESETS) expect(minSteps({ kind: 'anim', op: 'rate', value: rate }), `${rate}×`).not.toBeNull();
    const submenu = menuById('display').items.find((i) => i.id === 'display:gridPattern')!.children!;
    expect(submenu.map((i) => (i.action as { mode: string }).mode).sort()).toEqual([...GRID_MODE_NAMES].sort());
    expect(new Set(submenu.map((i) => i.label)).size).toBe(GRID_MODE_NAMES.length);
  });

  it('动画的全局控制都在菜单可达：开关、停止、记录、动画…配置台（2.15）', () => {
    // 词表里的 `play` / `pause` 不在这里出现：菜单上摆的是那一个开关（`toggle`），两条方向留给脚本与按键
    for (const action of [
      { kind: 'anim', op: 'toggle' },
      { kind: 'anim', op: 'stop' },
      { kind: 'anim', op: 'record' },
      { kind: 'dialog', which: 'animate' }
    ] as const) {
      expect(minSteps(action), JSON.stringify(action)).not.toBeNull();
    }
  });
});

describe('pending 台账（占位项必须写明由谁收尾）', () => {
  it('台账逐条对表：新增或移除占位项都要在这里过一遍', () => {
    const ledger = collectPending()
      .map((p) => `${p.key}\t${p.pending}`)
      .sort();
    expect(ledger).toEqual([]);
  });

  it('文件菜单全部接通：台账空表，但五个入口仍可达（摘 pending ≠ 把入口藏起来）', () => {
    expect(collectPending()).toEqual([]);
    for (const w of ['open', 'save', 'saveAs', 'exportPng', 'copyImage'] as const) {
      expect(minSteps({ kind: 'dialog', which: w }), w).not.toBeNull();
    }
  });

  it('占位项自己也必须可达（占位不是把它藏起来的理由）', () => {
    for (const p of collectPending()) {
      expect(minSteps(p.action), p.path).not.toBeNull();
    }
  });
});

describe('右键菜单（4.3 的长按）', () => {
  it('每一档都非空，且不含空标签项', () => {
    for (const cls of ['point', 'path', 'interior', 'text', 'blank'] as const) {
      const items = contextMenuFor(cls);
      expect(items.length).toBeGreaterThan(0);
      expect(items.every((i) => i.label.trim() !== '' && i.action !== undefined)).toBe(true);
    }
  });

  it('右键项的动作全都已经在某个一级菜单里出现过（没有只有右键能点到的私货）', () => {
    const known = menuActionKeys();
    const orphans = (['point', 'path', 'interior', 'text', 'blank'] as const)
      .flatMap((cls) => contextMenuFor(cls))
      .map((i) => actionKey(i.action!))
      .filter((key) => !known.has(key));
    expect([...new Set(orphans)]).toEqual([]);
  });
});
