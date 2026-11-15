/**
 * 工具语义分组的覆盖率守卫（M10）。
 *
 * 做法同 `gsb_payload` 的「探针集合 === EVALUATORS 全键」：分组表是手写的，
 * 而 `ALL_TOOLS` 会一直长（M7/M8/M8b 每轮都加工具）。少了这条守卫，
 * 新工具漏进分组表就会：菜单里被 `toolItems` 的「其它」兜底组悄悄收走，
 * 界面看着还在，但语义分组已经不完整——正是那种单测全绿、只有人眼发现得了的漂移。
 */
import { describe, expect, it } from 'vitest';
import { ALL_TOOLS } from '../../src/interaction/tools';
import { menuIdOfTool, menuById } from '../../src/ui/menu';
import { TOOL_GROUPS, groupOf, groupsOfMenu } from '../../src/ui/tool_groups';

const ids = ALL_TOOLS.map((t) => t.id);

describe('分组表本身', () => {
  it('组 id 唯一、label 非空、members 非空', () => {
    expect(new Set(TOOL_GROUPS.map((g) => g.id)).size).toBe(TOOL_GROUPS.length);
    for (const g of TOOL_GROUPS) {
      expect(g.label.trim().length, g.id).toBeGreaterThan(0);
      expect(g.members.length, g.id).toBeGreaterThan(0);
    }
  });

  it('一个工具只属于一组：members 里没有重复的 id', () => {
    const all = TOOL_GROUPS.flatMap((g) => g.members);
    expect(new Set(all).size).toBe(all.length);
  });

  it('分组恰好覆盖 ALL_TOOLS：不多不少，没有未归类的工具', () => {
    const all = TOOL_GROUPS.flatMap((g) => g.members);
    expect([...all].sort()).toEqual([...ids].sort());
    for (const id of ids) expect(groupOf(id), id).not.toBeNull();
    expect(groupOf('不存在的工具')).toBeNull();
  });

  it('组内每个工具的 menuIdOfTool 都等于该组声明的 menu（组不跨菜单）', () => {
    for (const g of TOOL_GROUPS) {
      for (const id of g.members) {
        const tool = ALL_TOOLS.find((t) => t.id === id);
        expect(tool, `${g.id}: ${id} 不在工具表里`).toBeDefined();
        expect(menuIdOfTool(tool!), `${g.id}: ${id}`).toBe(g.menu);
      }
    }
  });

  it('groupsOfMenu 按表顺序返回，非工具菜单返回空表', () => {
    expect(groupsOfMenu('construct').map((g) => g.id)).toEqual(
      TOOL_GROUPS.filter((g) => g.menu === 'construct').map((g) => g.id)
    );
    expect(groupsOfMenu('file')).toEqual([]);
    expect(groupsOfMenu('help')).toEqual([]);
  });
});

describe('菜单投影（menuItems 上的分组字段）', () => {
  const TOOL_MENUS = ['tools', 'construct', 'measure', 'transform'] as const;

  it('每个工具菜单项都带 groupId，且恰好等于分组表给出的那一组', () => {
    for (const menu of TOOL_MENUS) {
      for (const item of menuById(menu).items) {
        const toolId = item.action?.kind === 'tool' ? item.action.toolId : null;
        if (toolId === null) continue;
        expect(item.groupId, `${menu}/${item.id}`).toBe(groupOf(toolId)!.id);
      }
    }
  });

  it('每组第一项带 groupTitle（文案 = 组的 label），组内其余项不带', () => {
    for (const menu of TOOL_MENUS) {
      const items = menuById(menu).items;
      for (const g of groupsOfMenu(menu)) {
        const groupItems = items.filter((i) => i.groupId === g.id);
        expect(groupItems.length, `${menu}/${g.id}`).toBe(g.members.length);
        expect(groupItems[0]!.groupTitle, `${menu}/${g.id} 首项`).toBe(g.label);
        expect(groupItems.slice(1).every((i) => i.groupTitle === undefined), `${menu}/${g.id}`).toBe(true);
      }
    }
  });

  it('同组项在菜单里连续，组顺序 = 分组表顺序；没有「其它」兜底组', () => {
    for (const menu of TOOL_MENUS) {
      const items = menuById(menu).items;
      const firstOfGroup: string[] = [];
      for (const item of items) {
        if (item.groupTitle !== undefined) firstOfGroup.push(item.groupId!);
      }
      expect(firstOfGroup, menu).toEqual(groupsOfMenu(menu).map((g) => g.id));
      expect(items.some((i) => i.groupId === 'other'), `${menu} 出现兜底组`).toBe(false);
    }
  });

  it('分组字段不破坏工具项集合：项数 ≡ 工具数、label ≡ Tool.label', () => {
    const projected = TOOL_MENUS.flatMap((m) => menuById(m).items.filter((i) => i.action?.kind === 'tool'));
    expect(projected.length).toBe(ALL_TOOLS.length);
    for (const tool of ALL_TOOLS) {
      const item = projected.find((i) => i.id === tool.id);
      expect(item, tool.id).toBeDefined();
      expect(item!.label).toBe(tool.label);
    }
  });
});
