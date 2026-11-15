/**
 * 快捷键表（4.6）的可执行约束。
 *
 * 一张「可配置的快捷键列表」要能成立，前提是默认值本身没有歧义：
 * ① 一个物理键不能同时绑两件事（冲突）；
 * ② 一条绑定里必须真的有一个键（`Ctrl+` 这种串按下去谁都不该响应）；
 * ③ 表里不能出现界面动作之外的键（那是一条永远不会被触发的死绑定）；
 * ④ 菜单右栏印的键串必须来自这张表，而不是抄在菜单项上（改了绑定不能还印老键）。
 * 工具字母键（V/P/L/N/R/C/A/G）与界面级组合键分家，靠的就是 ① 这条测试。
 */

import { describe, expect, it } from 'vitest';
import { ALL_TOOLS } from '../../src/interaction/tools';
import { actionKey } from '../../src/ui/action';
import { ALL_ENTRIES, MENUS } from '../../src/ui/menu';
import { defaultShortcuts, isBindable, normalizeKeys, shortcutCollisions, shortcutFor, unbindable } from '../../src/ui/shortcuts';

describe('规范化', () => {
  it('修饰键顺序与大小写都不算差异', () => {
    expect(normalizeKeys('Shift+Ctrl+Z')).toBe(normalizeKeys('Ctrl+Shift+Z'));
    expect(normalizeKeys('ctrl + shift + Z')).toBe('ctrl+shift+z');
    expect(normalizeKeys('F5')).toBe('f5');
    expect(normalizeKeys('Del')).toBe('del');
  });

  it('`Ctrl++` 的主键是加号本身，不是空', () => {
    expect(normalizeKeys('Ctrl++')).toBe('ctrl++');
    expect(isBindable('Ctrl++')).toBe(true);
  });

  it('只有修饰键的串不是可绑定', () => {
    expect(isBindable('')).toBe(false);
    expect(isBindable('Ctrl+')).toBe(false);
    expect(isBindable('Ctrl')).toBe(false);
  });
});

describe('默认表', () => {
  it('没有任何物理键被绑了两件事', () => {
    expect(shortcutCollisions().map((c) => `${c.normalized} ← ${c.keys.join(', ')}`)).toEqual([]);
  });

  it('每一条绑定的键串都能真正按下', () => {
    expect(unbindable()).toEqual([]);
  });

  it('工具字母键逐条取自工具表（不在这张表里重抄）', () => {
    const table = defaultShortcuts();
    for (const tool of ALL_TOOLS) {
      const key = `tool:${tool.id}`;
      if (tool.defaultShortcut === '') {
        expect(table[key], `${tool.id} 没有默认键却出现在表里`).toBeUndefined();
      } else {
        expect(table[key]).toBe(tool.defaultShortcut);
      }
    }
  });

  it('表里的每个键都对应界面上真实存在的一个动作', () => {
    const live = new Set(ALL_ENTRIES.map((e) => actionKey(e.action)));
    const dead = Object.keys(defaultShortcuts()).filter((key) => !live.has(key));
    expect(dead).toEqual([]);
  });

  /** 4.6 明写了这四个键。方向与上面那条相反：上面管「别绑死人」，这条管「规范里写着的键不许漂」 */
  it('剪贴板四条绑的就是 C / X / V / D', () => {
    const table = defaultShortcuts();
    expect(['copy', 'cut', 'paste', 'duplicate'].map((op) => table[`selection:${op}`])).toEqual([
      'Ctrl+C',
      'Ctrl+X',
      'Ctrl+V',
      'Ctrl+D'
    ]);
  });

  it('没绑定的动作查出来是空串而不是 undefined（菜单画右栏时不用防 undefined）', () => {
    expect(shortcutFor('object:visible')).toBe('');
    expect(shortcutFor('不存在的东西')).toBe('');
  });
});

describe('菜单显示与表同源', () => {
  it('每个菜单项印的键串 = 表里那条动作的键串', () => {
    const walk = (items: readonly { action?: unknown; shortcutHint?: string; children?: readonly unknown[] }[]): void => {
      for (const item of items) {
        if (item.action !== undefined) {
          expect(item.shortcutHint).toBe(shortcutFor(actionKey(item.action as never)));
        }
        if (item.children !== undefined) walk(item.children as never);
      }
    };
    for (const menu of MENUS) walk(menu.items);
  });

  it('界面级操作一律带修饰键，裸字母留给工具', () => {
    const bare = Object.entries(defaultShortcuts()).filter(([key, bind]) => !key.startsWith('tool:') && normalizeKeys(bind).length === 1);
    expect(bare).toEqual([]);
  });
});
