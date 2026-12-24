/**
 * 面板模型的单测（4.5 的「属性面板 + 对象列表」）。
 *
 * 钉住的四类事：
 * ① **可编辑项按几何种类分派**——点是点样式与大小、线是线宽与线型、圆才有填充、
 *    度量才有小数位。这条规则若写成「按 ObjType 抄一张表」，加一个类型就得改两处；
 * ② **面板行必须作用于自己那个对象**（`ids` 显式带上），不能落到「当前选择集」上——
 *    否则在对象列表里勾一个隐藏框，被隐藏的是另一个刚选中的东西；
 * ③ **多选不许出现标签行**（那会把 N 个对象的标签改成同一句话）；
 * ④ **面板与菜单发同一批动作**（#72 的单一入口），界面多出第三条控制路径就是分家。
 */

import { describe, expect, it } from 'vitest';
import type { Geometry } from '../../src/core/geometry/geometry';
import { ObjType } from '../../src/core/objects/types';
import { ANGLE_UNIT, UNIT, defaultDocs, defaultStyle } from '../../src/io/gsb/model';
import { actionKey, type UiAction } from '../../src/ui/action';
import { MENUS } from '../../src/ui/menu';
import { defaultPrefs } from '../../src/ui/prefs';
import type { AnimState } from '../../src/document/animation';
import {
  animationGroups,
  documentRows,
  documentStateOf,
  iterationGroups,
  objectRows,
  propertyGroups,
  type DocumentState,
  type NumCell,
  type PageState,
  type PanelInput,
  type PanelObject,
  type PropertyRow
} from '../../src/ui/panel';
import type { NumField } from '../../src/core/objects/params';

const GEOMS: Record<string, Geometry> = {
  point: { kind: 'point', p: { x: 1, y: 2 } },
  segment: { kind: 'segment', a: { x: 0, y: 0 }, b: { x: 3, y: 4 } },
  ray: { kind: 'ray', a: { x: 0, y: 0 }, b: { x: 3, y: 4 } },
  line: { kind: 'line', a: { x: 0, y: 0 }, b: { x: 3, y: 4 } },
  vector: { kind: 'vector', a: { x: 0, y: 0 }, b: { x: 3, y: 4 } },
  circle: { kind: 'circle', center: { x: 0, y: 0 }, r: 2 },
  arc: { kind: 'arc', center: { x: 0, y: 0 }, r: 2, a0: 0, a1: 1 },
  polygon: { kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }], closed: true },
  text: { kind: 'text', anchor: { x: 0, y: 0 }, text: '你好' },
  image: { kind: 'image', src: 'data:image/svg+xml,<svg/>', quad: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] },
  locus: { kind: 'locus', curves: [[{ x: 0, y: 0 }, { x: 1, y: 1 }]] },
  iteration: { kind: 'iteration', levels: [[]] },
  measure: { kind: 'measure', values: [3.5], text: '3.50', anchor: { x: 0, y: 0 } },
  button: { kind: 'button', anchor: { x: 0, y: 0 }, label: '动画' }
};

function obj(overrides: Partial<PanelObject> & { id: number }): PanelObject {
  return {
    type: ObjType.FREE_POINT,
    name: `#${overrides.id}`,
    label: 'A',
    style: defaultStyle(),
    visible: true,
    locked: false,
    labelVisible: true,
    geometry: GEOMS.point!,
    invalid: false,
    parents: [],
    decimals: 2,
    unitOverride: '',
    animated: false,
    animSpeed: 1,
    ...overrides
  };
}

/**
 * 一格驱动量的会话账（M5-D）。面板不自己算这些数，所以测试给它一份真的形状：
 * `from`/`to` 取 0..2 是因为那是一个 `min:0 / max:2` 的参数对象的天然区间。
 */
function animOf(id: number, overrides: Partial<AnimState> = {}): AnimState {
  const base: AnimState = { id, driver: 'parameter', duration: 4, loop: 'loop', ease: 'linear', from: 0, to: 2, speed: 1, value: 1, marked: true, naturalFrom: 0, naturalTo: 2 };
  return { ...base, ...overrides };
}

const PAGE: PageState = {
  showGrid: true,
  showAxes: true,
  pageLocked: false,
  gridMode: 'square',
  snapEnabled: true,
  snapToGrid: false,
  snapToObject: true,
  presentation: false,
  objectCount: 3
};

const DOC: DocumentState = documentStateOf({ ...defaultDocs(), gridSpacing: 10, angleUnit: ANGLE_UNIT.deg, defaultUnit: UNIT.cm, defaultFont: 'serif', snapEnabled: true, snapToGrid: false, snapToObject: true }, 2);

function input(objects: readonly PanelObject[], selection: readonly number[], page: PageState = PAGE): PanelInput {
  return { objects, selection, page, document: DOC };
}

function rowsOf(subject: PanelInput): readonly PropertyRow[] {
  return propertyGroups(subject).flatMap((g) => g.rows);
}

function rowBy(rows: readonly PropertyRow[], label: string): PropertyRow {
  const hit = rows.find((r) => r.label === label);
  if (hit === undefined) throw new Error(`没有这一行：${label}（现有：${rows.map((r) => r.label).join(' / ')}）`);
  return hit;
}

const POINTS = [obj({ id: 1 }), obj({ id: 2, geometry: GEOMS.segment! })];

describe('单选：样式项按几何种类出现', () => {
  it('点：点样式与点大小，没有线宽线型填充', () => {
    const rows = rowsOf(input(POINTS, [1]));
    expect(rows.map((r) => r.label)).toContain('点样式');
    expect(rows.map((r) => r.label)).toContain('描边色');
    for (const absent of ['线宽', '线型', '填充色', '字体', '小数位']) {
      expect(rows.some((r) => r.label === absent), absent).toBe(false);
    }
  });

  it('线：线宽与线型，没有点样式', () => {
    const rows = rowsOf(input(POINTS, [2]));
    expect(rowBy(rows, '线宽').kind).toBe('number');
    expect(rowBy(rows, '线型').kind).toBe('choice');
    expect(rows.some((r) => r.label === '点样式')).toBe(false);
  });

  it('圆与多边形才有填充色，弧也算', () => {
    for (const kind of ['circle', 'arc', 'polygon'] as const) {
      const o = obj({ id: 3, geometry: GEOMS[kind]! });
      expect(rowsOf(input([o], [3])).some((r) => r.label === '填充色'), kind).toBe(true);
    }
    for (const kind of ['segment', 'locus', 'point'] as const) {
      const o = obj({ id: 4, geometry: GEOMS[kind]! });
      expect(rowsOf(input([o], [4])).some((r) => r.label === '填充色'), kind).toBe(false);
    }
  });

  it('度量才有小数位、单位后缀与只读的当前值', () => {
    const o = obj({ id: 5, type: ObjType.MEASURE_LENGTH, geometry: GEOMS.measure!, decimals: 3 });
    const rows = rowsOf(input([o], [5]));
    expect(rowBy(rows, '当前值').kind).toBe('readonly');
    expect(rowBy(rows, '当前值').value).toBe('3.50');
    expect(rowBy(rows, '小数位').value).toBe(3);
    expect(rowBy(rows, '单位后缀').kind).toBe('text');
  });

  it('文本与按钮有字体字号与粗体斜体，点没有', () => {
    for (const kind of ['text', 'button', 'measure'] as const) {
      const o = obj({ id: 6, geometry: GEOMS[kind]! });
      const labels = rowsOf(input([o], [6])).map((r) => r.label);
      expect(labels, kind).toContain('字体');
      expect(labels, kind).toContain('粗体');
    }
    expect(rowsOf(input(POINTS, [1])).map((r) => r.label)).not.toContain('字体');
  });

  it('只有能当驱动量的那一格出现动画那一组（2.15，M5-D）', () => {
    const rows = rowsOf(input([obj({ id: 7, type: ObjType.PARAMETER, animated: true, anim: animOf(7) })], [7]));
    expect(rowBy(rows, '动画').value).toBe(true);
    expect(rowBy(rows, '动画速度').kind).toBe('number');
    for (const label of ['起点', '终点', '单次时长', '循环模式', '缓动', '当前驱动量', '按对象自己的区间']) {
      expect(rows.map((r) => r.label), label).toContain(label);
    }
    // 判据住在 `animatableOf`，面板不自己猜谁能动画：`anim` 缺省时整组一行都不出现
    expect(rowsOf(input(POINTS, [1])).map((r) => r.label)).not.toContain('动画');
    expect(rowsOf(input([obj({ id: 8, type: ObjType.PARAMETER })], [8])).map((r) => r.label)).not.toContain('单次时长');
  });

  it('动画那一组的每一行发自己那一格的动作，id 显式带上（#84 的同一词表）', () => {
    const rows = rowsOf(input([obj({ id: 7, type: ObjType.PARAMETER, anim: animOf(7) })], [7]));
    const actionOf = (label: string): UiAction => rowBy(rows, label).action;
    expect(actionOf('起点')).toEqual({ kind: 'anim', op: 'from', id: 7, value: 0 });
    expect(actionOf('终点')).toEqual({ kind: 'anim', op: 'to', id: 7, value: 2 });
    expect(actionOf('单次时长')).toEqual({ kind: 'anim', op: 'duration', id: 7, value: 4 });
    expect(actionOf('循环模式')).toEqual({ kind: 'anim', op: 'loop', id: 7, value: 'loop' });
    expect(actionOf('缓动')).toEqual({ kind: 'anim', op: 'ease', id: 7, value: 'linear' });
    expect(actionOf('按对象自己的区间')).toEqual({ kind: 'anim', op: 'resetRange', id: 7 });
    // 「当前驱动量」是只读的：它那一格的动作只是选中，面板不许从这里改文档
    expect(actionOf('当前驱动量')).toEqual({ kind: 'object', op: 'select', ids: [7] });
    // 报名那一条仍是 `object:animation`（那一位进文件），与会话那六条分得很清
    expect(actionOf('动画')).toMatchObject({ kind: 'object', op: 'animation', ids: [7], on: 'toggle' });
  });

  it('每一种几何都至少有一行可编辑（新加的几何种类不会静默地什么都改不了）', () => {
    for (const [kind, geom] of Object.entries(GEOMS)) {
      const rows = rowsOf(input([obj({ id: 9, geometry: geom })], [9]));
      const editable = rows.filter((r) => r.kind !== 'readonly' && r.disabled === undefined);
      expect(editable.length, kind).toBeGreaterThan(0);
    }
  });
});

/**
 * 参数对象那四格（2.5）。钉的是「面板不替内核做决定」：
 * 行上摆的是求值之后的数，写回去的也是用户打的那个数，中间没有第二遍夹取（#29）。
 */
describe('参数对象的四格（2.5）', () => {
  const paramObj = (...cells: NumCell[]): PanelObject =>
    obj({
      id: 7,
      type: ObjType.PARAMETER,
      geometry: { kind: 'measure', values: [3.5], text: '3.50', anchor: { x: 0, y: 0 }, range: { min: 0, max: 10 } },
      numbers: cells
    });
  const four = (over: Partial<Record<NumField, number | null>> = {}): NumCell[] =>
    (['value', 'min', 'max', 'step'] as const).map((field) => ({
      field,
      value: over[field] ?? { value: 3.4, min: 0, max: 10, step: 0.5 }[field]
    }));

  it('值 / 最小值 / 最大值 / 步长，每行自己说改哪一格', () => {
    const rows = rowsOf(input([paramObj(...four())], [7]));
    expect(rows.map((r) => r.label)).toEqual(
      expect.arrayContaining(['当前值', '值', '最小值', '最大值', '步长', '小数位', '单位后缀'])
    );
    for (const [label, field, value] of [
      ['值', 'value', 3.5],
      ['最小值', 'min', 0],
      ['最大值', 'max', 10],
      ['步长', 'step', 0.5]
    ] as const) {
      const r = rowBy(rows, label);
      expect(r.action).toMatchObject({ kind: 'object', op: 'param', field, ids: [7] });
      // 行上摆的是**求值之后**的那一个（画布上显示的也是它），payload 里那个没夹取的 3.4 不当第二份真值给用户看
      expect(r.value).toBe(value);
    }
  });

  it('只有参数对象有这四行：普通度量没有可动的区间，别的类型更没有', () => {
    const plain = obj({ id: 9, type: ObjType.MEASURE_LENGTH, geometry: GEOMS.measure! });
    expect(rowsOf(input([plain], [9])).map((r) => r.label)).not.toContain('最小值');
    expect(rowsOf(input([obj({ id: 1 })], [1])).map((r) => r.label)).not.toContain('步长');
  });

  it('步长那一栏的最小是 0（0 = 无级是内核口径，不是「不给填」）', () => {
    const r = rowBy(rowsOf(input([paramObj(...four())], [7])), '步长');
    expect(r.min).toBe(0);
  });
});

/**
 * 构造对象身上的那几格（2.7）。这一组钉的是**行的来源**：有哪几格由内核的 `numFieldsOf` 说，
 * 面板不抄一份「轨迹有哪几格」的清单；以及「没填」这一态怎么显示——它必须是空的，不能是 0。
 */
describe('构造参数行（2.7：轨迹的采样与区间、迭代的深度）', () => {
  const locus = (...cells: NumCell[]): PanelObject =>
    obj({ id: 21, type: ObjType.LOCUS, geometry: GEOMS.locus!, numbers: cells });
  const iteration = (...cells: NumCell[]): PanelObject =>
    obj({ id: 22, type: ObjType.ITERATION, geometry: GEOMS.iteration!, numbers: cells });

  it('轨迹三行：采样段数 / 取样起点 / 取样终点，行号按字段而不是按顺序', () => {
    const rows = rowsOf(
      input([locus({ field: 'sampleCount', value: 100 }, { field: 'tMin', value: 0 }, { field: 'tMax', value: 1 })], [21])
    );
    for (const [label, field, value] of [
      ['采样段数', 'sampleCount', 100],
      ['取样起点', 'tMin', 0],
      ['取样终点', 'tMax', 1]
    ] as const) {
      const r = rowBy(rows, label);
      expect(r.action).toMatchObject({ kind: 'object', op: 'param', field, ids: [21] });
      expect(r.value).toBe(value);
    }
  });

  it('没填的区间端点显示成空串，而不是显示 0（空 = 用整条定义域，0 是一个真的数）', () => {
    const rows = rowsOf(input([locus({ field: 'sampleCount', value: 100 }, { field: 'tMin', value: null }, { field: 'tMax', value: null })], [21]));
    expect(rowBy(rows, '取样起点').value).toBe('');
    expect(rowBy(rows, '取样起点').action).toMatchObject({ field: 'tMin' });
    // 空框要有灰字说明「空 = 整条路径」：两个空输入框否则看着像参数没读到
    const hinted = rowsOf(
      input([locus({ field: 'sampleCount', value: 100 }, { field: 'tMin', value: null, placeholder: '整条路径' }, { field: 'tMax', value: null })], [21])
    );
    expect(rowBy(hinted, '取样起点').placeholder).toBe('整条路径');
  });

  it('迭代深度被参数代管时是「带理由的只读行」，不是灰一个框不解释', () => {
    const rows = rowsOf(
      input([iteration({ field: 'depth', value: 5, readonlyReason: '深度由参数 参数 #3 控制，改那个参数' })], [22])
    );
    const r = rowBy(rows, '迭代深度');
    expect(r.kind).toBe('readonly');
    expect(r.disabled).toContain('参数 #3');
  });

  it('采样段数那一栏的下限是 1（0 段不是「少一点」而是求值失败，浏览器先给对的步进）', () => {
    const r = rowBy(rowsOf(input([locus({ field: 'sampleCount', value: 100 })], [21])), '采样段数');
    expect(r.min).toBe(1);
    expect(r.step).toBe(1);
  });

  it('一条线段没有这些行：可改数字是 payload 里那几格，不是每个对象都有一组', () => {
    const rows = rowsOf(input([obj({ id: 31, type: ObjType.SEGMENT, geometry: GEOMS.segment! })], [31]));
    const labels = rows.map((r) => r.label);
    expect(labels).not.toContain('采样段数');
    expect(labels).not.toContain('迭代深度');
  });
});

describe('行动作的目标（②）', () => {
  it('单选时所有对象类动作都带着这个对象的 id，不落到选择集上', () => {
    const rows = rowsOf(input(POINTS, [1]));
    for (const r of rows) {
      if (r.action.kind !== 'object') continue;
      expect(r.action.ids, r.label).toEqual([1]);
    }
  });

  it('多选时样式动作一次带上全部所选 id', () => {
    const rows = rowsOf(input(POINTS, [1, 2]));
    const stroke = rowBy(rows, '描边色');
    expect(stroke.action.kind === 'object' && stroke.action.ids).toEqual([1, 2]);
  });

  it('多选不出现标签行：改标签只能一个一个改', () => {
    const rows = rowsOf(input(POINTS, [1, 2]));
    expect(rows.some((r) => r.label === '标签文字')).toBe(false);
    expect(rows.map((r) => r.label)).toContain('删除所选');
  });

  it('对象列表的行动作也各自带 id（勾选框不跟选择集跑）', () => {
    const rows = objectRows(input(POINTS, [2]));
    expect(rows.length).toBe(2);
    for (const row of rows) {
      expect(row.selectAction.kind === 'object' && row.selectAction.ids).toEqual([row.id]);
      for (const action of row.actions) expect(action.kind === 'object' && action.ids).toEqual([row.id]);
      expect(row.selected).toBe(row.id === 2);
    }
  });

  it('勾选框发的是「翻转」，不是「当前值的反面」（#94）', () => {
    // 烤值在只点一次的界面上看不出区别；而 #93 让输入框获焦时跳过重建，那一行 DOM 于是可能带着
    // 上一帧的动作，第二次点击就把已经翻过去的值又写成原样 —— 开关变成单向按钮。
    // 结论：`kind === 'bool'` 的行不许把当前值烤进动作（`on: 'toggle'` 或 `op: 'fontFlag'`，值由外壳现读模型）
    const check = (rows: readonly PropertyRow[], where: string): void => {
      for (const r of rows) {
        if (r.kind !== 'bool') continue;
        const a = r.action as { readonly on?: unknown; readonly op?: string; readonly style?: unknown };
        expect(a.style, `${where}：${r.label} 烤住了样式位`).toBeUndefined();
        if (a.on !== undefined) expect(a.on, `${where}：${r.label} 不是翻转`).toBe('toggle');
        else expect(a.op, `${where}：${r.label} 既没有 on 也不是翻位`).toBe('fontFlag');
      }
    };
    check(rowsOf(input(POINTS, [1])), '单选');
    check(rowsOf(input(POINTS, [1, 2])), '多选');
    check(rowsOf(input(POINTS, [])), '页面');
    check(rowsOf(input([obj({ id: 9, geometry: GEOMS.text! })], [9])), '文本样式');
    for (const row of objectRows(input(POINTS, [1]))) {
      for (const action of row.actions) {
        if (action.kind !== 'object' || (action.op !== 'visible' && action.op !== 'locked')) continue;
        expect(action.on, action.op).toBe('toggle');
      }
    }
  });
});

describe('对象列表（4.5 的第二块面板）', () => {
  it('从未有效过的对象不进列表（#2：列出来只会让人以为它画在画布上）', () => {
    const rows = objectRows(input([obj({ id: 1 }), obj({ id: 2, geometry: null })], [1]));
    expect(rows.map((r) => r.id)).toEqual([1]);
  });

  it('失效对象照样进列表并标注状态（3.3 的冻结态要看得见）', () => {
    const rows = objectRows(input([obj({ id: 1, invalid: true })], []));
    expect(rows[0]!.invalid).toBe(true);
  });

  it('顺序就是传入顺序（文档序 id 升序），不重排', () => {
    const rows = objectRows(input([obj({ id: 3 }), obj({ id: 1 }), obj({ id: 2 })], []));
    expect(rows.map((r) => r.id)).toEqual([3, 1, 2]);
  });

  it('类型名与状态机那一份中文表同源（不另起一套名字）', () => {
    const rows = objectRows(input([obj({ id: 1, type: ObjType.CIRCLE_CP })], []));
    expect(rows[0]!.typeName).toBe('圆');
  });
});

describe('无选择 = 编辑页面本身', () => {
  it('页面组覆盖显示位、网格图案、吸附与演示模式', () => {
    const groups = propertyGroups(input(POINTS, []));
    expect(groups.map((g) => g.title)).toEqual(['页面属性']);
    const labels = groups[0]!.rows.map((r) => r.label);
    for (const want of ['网格', '坐标轴', '锁定整页', '网格图案', '吸附点', '吸附到格点', '吸附到对象', '演示模式', '文档属性…']) {
      expect(labels, want).toContain(want);
    }
  });

  it('数值口径不进面板：网格间距 / 角度制 / 默认小数位只在文档属性对话框里改', () => {
    const labels = rowsOf(input(POINTS, [])).map((r) => r.label);
    expect(labels).not.toContain('网格间距');
    expect(labels).not.toContain('角度制');
    expect(labels).not.toContain('默认小数位');
  });

  it('页面行的动作与菜单里的是同一批（#72 的单一入口）', () => {
    const menuKeys = new Set<string>();
    const walk = (items: readonly { action?: unknown; children?: readonly unknown[] }[]): void => {
      for (const item of items) {
        if (item.action !== undefined) menuKeys.add(actionKey(item.action as never));
        if (item.children !== undefined) walk(item.children as never);
      }
    };
    for (const menu of MENUS) walk(menu.items);
    for (const row of rowsOf(input(POINTS, []))) {
      expect(menuKeys.has(actionKey(row.action)), `${row.label} 在菜单里没有对应项`).toBe(true);
    }
  });

  it('三块显示位都在，且位名取自 PAGE_FLAG（不手写第三个名字）', () => {
    const labels = rowsOf(input(POINTS, [])).map((r) => r.label);
    expect(labels).toContain('网格');
    expect(labels).toContain('坐标轴');
    expect(labels).toContain('锁定整页');
  });
});

describe('组与键的唯一性', () => {
  it('行 key 在整个面板内唯一，且没有空组', () => {
    const subjects: PanelInput[] = [input([], []), input(POINTS, [1]), input(POINTS, [1, 2]), input([obj({ id: 5, type: ObjType.PARAMETER })], [5])];
    for (const subject of subjects) {
      const groups = propertyGroups(subject);
      expect(groups.every((g) => g.rows.length > 0)).toBe(true);
      const keys = groups.flatMap((g) => g.rows.map((r) => r.key));
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it('偏好默认值不掺进面板：面板只读传入的 PageState', () => {
    // 面板若从偏好取网格图案这类显示口径，就会出现「文档里是方格、面板说极轴」的第二个真值
    expect(defaultPrefs().panels.properties.dock).toBe('right');
    const rows = rowsOf(input(POINTS, [], { ...PAGE, gridMode: 'polar' }));
    expect(rowBy(rows, '网格图案').value).toBe('polar');
  });
});

describe('「文档属性…」对话框的栏位（#87 的那一组口径字段）', () => {
  const rows = documentRows(DOC);
  const by = (label: string): PropertyRow => rowBy(rows, label);

  it('八栏齐全：五个输入框（间距 / 角度制 / 长度单位 / 小数位 / 字体）+ 吸附三位', () => {
    expect(rows.map((r) => r.label)).toEqual(['网格间距', '角度制', '长度单位', '默认小数位', '默认字体', '吸附点', '吸附到格点', '吸附到对象']);
    expect(by('网格间距').kind).toBe('number');
    expect(by('角度制').kind).toBe('choice');
    expect(by('吸附到格点').kind).toBe('bool');
  });

  it('每一栏显示的就是文档里那个值，控件不替文档编一份默认值', () => {
    expect(by('网格间距').value).toBe(10);
    expect(by('长度单位').value).toBe(UNIT.cm);
    expect(by('默认字体').value).toBe('serif');
    expect(by('吸附到对象').value).toBe(true);
    expect(by('吸附到格点').value).toBe(false);
  });

  it('下拉里给的是中文表而不是编号（`0`/`1`/`2` 出现在界面上就是漏了映射）', () => {
    const labels = (r: PropertyRow) => (r.options ?? []).map((o) => o.label);
    expect(labels(by('角度制'))).toEqual(['度', '弧度']);
    expect(labels(by('长度单位'))).toEqual(['厘米', '像素', '无单位']);
    expect(labels(by('角度制')).some((l) => /^\d+$/.test(l))).toBe(false);
  });

  it('每栏发一条 `mode` 动作，且这些动作键在菜单里都找得到（#72 的单一入口）', () => {
    const menuKeys = new Set<string>();
    const walk = (items: readonly { action?: unknown; children?: readonly unknown[] }[]): void => {
      for (const item of items) {
        if (item.action !== undefined) menuKeys.add(actionKey(item.action as never));
        if (item.children !== undefined) walk(item.children as never);
      }
    };
    for (const menu of MENUS) walk(menu.items);
    for (const r of rows) {
      expect(r.action.kind, r.label).toBe('mode');
      // 勾选框发的是「翻转」，输入框发的是「就是这个值」：两者的 `value`/`on` 分工不同，
      // 但都必须自带当前值，外壳的 `withValue` 才能只是覆盖而不是补默认
      if (r.kind === 'bool') expect(r.action.kind === 'mode' && r.action.on === 'toggle', `${r.label} 不是翻转`).toBe(true);
      else expect(r.action.kind === 'mode' && r.action.value === r.value, `${r.label} 的值与显示值不一致`).toBe(true);
    }
    // 吸附三位在「显示」菜单里有平铺项；四个数值口径按 #87 故意只在这个对话框里，菜单没有平铺项
    for (const label of ['吸附点', '吸附到格点', '吸附到对象']) {
      expect(menuKeys.has(actionKey(by(label).action)), `${label} 在菜单里没有对应项`).toBe(true);
    }
  });

  it('`documentStateOf` 只搬界面要的那几格：DOCS 的其余字段（`pageCount` 这类）不渗进面板口径', () => {
    expect(Object.keys(documentStateOf(defaultDocs(), 3)).sort()).toEqual([
      'angleUnit',
      'decimals',
      'defaultFont',
      'defaultUnit',
      'gridSpacing',
      'snapEnabled',
      'snapToGrid',
      'snapToObject'
    ]);
    expect(documentStateOf(defaultDocs(), 3).decimals).toBe(3);
    expect(documentStateOf(defaultDocs(), 3).snapToObject).toBe(defaultDocs().snapToObject);
  });

  it('多选时面板仍然不出现这些口径栏：对话框与面板是两份职责，不互相抄（#87）', () => {
    const labels = rowsOf(input(POINTS, [1, 2])).map((r) => r.label);
    expect(labels).not.toContain('默认字体');
    expect(labels).not.toContain('网格间距');
  });
});

/**
 * 「动画…」对话框的那一组行（2.15，M5-D）。
 * 界面怎么画属 `tools/shot.mjs` 的浏览器验收，这里只核对**组的形状与动作**：
 * 对话框与属性面板共用 `animRows`，所以两侧看到的必须是同一批数、发的必须是同一条动作（#84）。
 */
describe('「动画…」对话框：animationGroups', () => {
  const driver = obj({ id: 7, type: ObjType.PARAMETER, animated: true, anim: animOf(7) });
  const plain = obj({ id: 8 });

  function animInput(playing: boolean, rate: number, objects: readonly PanelObject[]): PanelInput {
    return { ...input(objects, objects.map((o) => o.id)), animState: { playing, rate } };
  }
  const globalRows = (playing: boolean, rate = 1): readonly PropertyRow[] =>
    animationGroups(animInput(playing, rate, [driver, plain]))[0]!.rows;

  it('一组播放器 + 每一格驱动量一组；不能当驱动的对象不开组', () => {
    const groups = animationGroups(animInput(false, 1, [driver, plain]));
    expect(groups.map((g) => g.id)).toEqual(['anim-global', 'drive-7']);
    expect(groups[1]!.rows.map((r) => r.label)).toContain('单次时长');
    expect(globalRows(false).map((r) => r.label)).toEqual(['播放 / 暂停', '停止', '速度倍率', '记录']);
  });

  it('播放器那一组的按钮文字读当前状态，动作始终是同一条 toggle（#93 的那个坑）', () => {
    expect(rowBy(globalRows(false), '播放 / 暂停').value).toBe('播放动画');
    const pause = rowBy(globalRows(true), '播放 / 暂停');
    expect(pause.value).toBe('暂停动画');
    expect(pause.action).toEqual({ kind: 'anim', op: 'toggle' });
    expect(rowBy(globalRows(true, 2), '速度倍率').action).toEqual({ kind: 'anim', op: 'rate', value: 2 });
    expect(rowBy(globalRows(true), '记录').action).toEqual({ kind: 'anim', op: 'record' });
  });

  it('一格驱动量都没有时不空开组：判据住在 `animatableOf`，对话框不发明对象', () => {
    expect(animationGroups(animInput(false, 1, [plain])).map((g) => g.id)).toEqual(['anim-global']);
  });
});

/** 迭代表（M5-E2，2.7）：一组一格迭代；深度行与属性面板同源，深度来源是本页参数对象的投影 */
describe('「迭代表…」对话框：iterationGroups', () => {
  const iteration = obj({
    id: 22,
    type: ObjType.ITERATION,
    geometry: GEOMS.iteration!,
    numbers: [{ field: 'depth', value: 5 }],
    iteration: { depthSource: 0, initialCount: 2 }
  });
  const parameter = obj({ id: 9, type: ObjType.PARAMETER, name: '参数 k' });
  const plain = obj({ id: 31, type: ObjType.SEGMENT, geometry: GEOMS.segment! });

  it('只有 ITERATION 开组，别的类型一个对象都不出现', () => {
    const groups = iterationGroups(input([iteration, parameter, plain], []));
    expect(groups.map((g) => g.id)).toEqual(['iter-22']);
  });

  it('常数深度：深度是 number 行且发 object:param 的同一条动作；来源下拉给出「常数」与本页参数', () => {
    const rows = iterationGroups(input([iteration, parameter], []))[0]!.rows;
    const depth = rowBy(rows, '迭代深度');
    expect(depth.kind).toBe('number');
    expect(depth.value).toBe(5);
    expect(depth.action).toMatchObject({ kind: 'object', op: 'param', field: 'depth', ids: [22] });
    const source = rowBy(rows, '深度来源');
    expect(source.kind).toBe('choice');
    expect(source.value).toBe(0);
    expect(source.action).toMatchObject({ kind: 'object', op: 'iterationSource', ids: [22], value: 0 });
    expect(source.options).toEqual([
      { value: 0, label: '常数（用迭代自身的深度）' },
      { value: 9, label: '参数 k' }
    ]);
  });

  it('深度由参数代管时是「带理由的只读行」，改来源仍可选回常数', () => {
    const driven: PanelObject = { ...iteration, numbers: [{ field: 'depth', value: 5, readonlyReason: '深度由参数 参数 k 控制，改那个参数' }], iteration: { depthSource: 9, initialCount: 2 } };
    const rows = iterationGroups(input([driven, parameter], []))[0]!.rows;
    expect(rowBy(rows, '迭代深度').kind).toBe('readonly');
    expect(rowBy(rows, '迭代深度').disabled).toContain('参数 k');
    expect(rowBy(rows, '深度来源').value).toBe(9);
  });

  it('初象 / 映象是只读报告，个数由 initialCount 推导而不是再存一份', () => {
    const rows = iterationGroups(input([iteration], []))[0]!.rows;
    expect(rowBy(rows, '初象 / 映象').value).toBe('2 → 2');
    expect(rowBy(rows, '初象 / 映象').disabled).toContain('推导');
  });

  it('深度来源指向已删掉的参数时，下拉框补一个说得清的选项，不显示成空白', () => {
    const orphan = { ...iteration, iteration: { depthSource: 77, initialCount: 2 } };
    const rows = iterationGroups(input([orphan], []))[0]!.rows;
    expect(rowBy(rows, '深度来源').options?.some((o) => o.value === 77 && String(o.label).includes('已无此对象'))).toBe(true);
  });
});
