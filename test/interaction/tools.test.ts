import { describe, expect, it } from 'vitest';
import machineSource from '../../src/interaction/machine.ts?raw';
import type { Geometry } from '../../src/core/geometry/geometry';
import type { Vec2 } from '../../src/core/geometry/vec2';
import { MAX_DECIMALS } from '../../src/core/geometry/measure';
import { ObjType } from '../../src/core/objects/types';
import {
  ALL_TOOLS,
  LOCUS,
  PENDING_ID,
  TOOLS,
  TOOL_BY_ID,
  TOOL_BY_SHORTCUT,
  defaultPreview,
  implicitFilling,
  previewOf,
  toolOrThrow
} from '../../src/interaction/tools';
import type { SlotFilling, Tool, ToolDocs, ToolInput } from '../../src/interaction/tool';
import { nextSlot, slotAccepts, type SlotKind } from '../../src/interaction/slots';
import { arc, circle, line, measure, P, point, poly, seg } from '../core/helpers';

/**
 * 工具表自身的不变量（内部规范 5 的「工具是数据」到底成不成立，只有这张表能回答）。
 *
 * `machine.test.ts` 测的是「机器收到点击以后干什么」，这里测的是「表写得对不对」：
 * 字段之间的蕴含关系（behavior ⇒ 签名与 arity 的形状、快捷键 ⇒ 唯一）、arity 的上界、
 * params 的类型与 target 一致、空处落点规则在全表上的一致、预览与实际共用同一条求值。
 * 这些性质编译器看不出来，而表一旦写歪，症状是「某个工具在画布上莫名其妙」。
 */

const DOCS: ToolDocs = { angleUnit: 'deg', decimals: 2 };

const filling = (id: number, g: Geometry): SlotFilling => ({ id, geometry: g });

const inputOf = (
  filled: readonly SlotFilling[],
  over: Partial<Pick<ToolInput, 'hover' | 'hoverGeometry' | 'hoverAcceptable' | 'crossing' | 'nextSlot' | 'docs'>> = {}
): ToolInput => ({
  filled,
  hover: null,
  hoverGeometry: null,
  hoverAcceptable: false,
  crossing: null,
  nextSlot: null,
  docs: DOCS,
  ...over
});

const tool = (id: string): Tool => TOOL_BY_ID.get(id)!;

/**
 * 状态机给预览/params 的那个 input（`machine.ts` 里 `nextSlot` 就是这么算的）。
 * 预览的「下一个参数」来自槽位表，不手写：手写就等于在测试里另立一套口径。
 */
const hoverAt = (
  t: Tool,
  filled: readonly SlotFilling[],
  hover: Vec2 | null,
  over: Partial<Pick<ToolInput, 'hoverGeometry' | 'hoverAcceptable'>> = {}
): ToolInput => inputOf(filled, { hover, nextSlot: nextSlot(t.signature, filled.length), ...over });

const A = P(0, 0);
const B = P(4, 0);
const C = P(1, 3);
const DROP = P(2, 3);

/** 各槽位种类的代表几何：`arity`/`paramsFactory` 的全表扫描要喂点东西进去，喂什么不关键，关键是别抛 */
const GEOMS: readonly Geometry[] = [point(A), seg(A, B), line(A, B), circle(0, 0, 2), poly(A, B, C), measure(3)];

const fakeFilled = (n: number): SlotFilling[] =>
  Array.from({ length: n }, (_, i) => filling(i + 1, GEOMS[i % GEOMS.length]!));

/* ------------------------------------------------------------------ 表的结构 */

describe('工具表的结构：字段之间的蕴含关系', () => {
  it('id 唯一、label 非空：菜单与快捷键查表都靠 id，重名会静默吞掉一个工具', () => {
    const ids = ALL_TOOLS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of ALL_TOOLS) expect(t.label.length).toBeGreaterThan(0);
  });

  it('默认快捷键唯一且是单个大写字母（4.6 的键表按字面查，空串表示不绑定）', () => {
    const keys = ALL_TOOLS.filter((t) => t.defaultShortcut !== '').map((t) => t.defaultShortcut);
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) expect(k).toMatch(/^[A-Z]$/);
    expect(TOOL_BY_SHORTCUT.size).toBe(keys.length);
    expect(toolOrThrow(TOOL_BY_SHORTCUT.get('C')!.id)).toBe(tool('circle'));
  });

  it('behavior 决定字段形状：select 没有签名与 target，slots 必须有签名与 arity', () => {
    for (const t of ALL_TOOLS) {
      if (t.behavior === 'select') {
        expect(t.target, t.id).toBeNull();
        expect(t.signature, t.id).toHaveLength(0);
        expect(t.arity, t.id).toBeNull();
      }
      if (t.behavior === 'freePoint') expect(t.target, t.id).not.toBeNull();
      if (t.behavior === 'slots') {
        expect(t.signature.length, t.id).toBeGreaterThan(0);
        expect(t.arity, t.id).not.toBeNull();
        expect(t.target, t.id).not.toBeNull();
      }
    }
  });

  it('变长槽只出现在签名末尾，且只有它带 min（`nextSlot` 的口径依赖这两条）', () => {
    for (const t of ALL_TOOLS) {
      t.signature.forEach((s, i) => {
        if (s.variadic === true) expect(i, `${t.id} 的变长槽位置`).toBe(t.signature.length - 1);
        if (s.min !== undefined) expect(s.variadic, `${t.id} 的非变长槽带了 min`).toBe(true);
      });
    }
  });

  it('onFull 为 stop 的 slots 工具必须以变长槽收尾：否则「按 Enter 结束」与「凑齐即提交」同时成立', () => {
    // select 的 onFull 是死字段：没有槽就永远谈不上「装满」，所以它只约束 slots 通路
    for (const t of ALL_TOOLS.filter((x) => x.onFull === 'stop' && x.behavior === 'slots')) {
      expect(t.signature.at(-1)?.variadic, t.id).toBe(true);
    }
  });

  it('TOOL_BY_ID 覆盖全表；LOCUS 只加进全表、不进 TOOLS（菜单与画布工具的分别）', () => {
    for (const t of ALL_TOOLS) expect(TOOL_BY_ID.get(t.id)).toBe(t);
    expect(ALL_TOOLS).toContain(LOCUS);
    expect(TOOLS).not.toContain(LOCUS);
    expect(TOOL_BY_ID.get('no-such-tool')).toBeUndefined();
    expect(() => toolOrThrow('no-such-tool')).toThrow();
  });

  it('只有选择与抓手工具的 target 是 null：其余工具必须给出 3.5 的构造类型', () => {
    expect(new Set(ALL_TOOLS.filter((t) => t.target === null).map((t) => t.id))).toEqual(new Set(['select', 'hand']));
    for (const t of ALL_TOOLS.filter((x) => x.target !== null)) {
      expect(Number.isInteger(t.target) && (t.target as number) > 0, t.id).toBe(true);
    }
  });

  it('表里没有按 id 特判的痕迹：状态机源码只有 behavior 三个 case（第 9 节 #70 的可验证形式）', () => {
    // 只在代码里查：文件头的注释正是「这里不许出现 tool.id ===」这句话本身
    const code = machineSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/tool\.id\s*[=!]==?/);
    expect(code).not.toMatch(/\.id\s*===\s*'/);
    expect(code).not.toMatch(/currentTool\.id/);
    // 三条通路是状态机唯一的分岔口；少一条就说明有人在给某个工具开后门
    expect(code).toMatch(/case 'select':/);
    expect(code).toMatch(/case 'freePoint':/);
    expect(code).toMatch(/case 'slots':/);
  });

  it('轨迹的两条附加条件都不在状态机里：驱动点靠槽位，依赖关系靠内核', () => {
    expect(LOCUS.signature[0]?.requires).toBe('onPath');
    // `dependsOn` 若出现在状态机里就说明有人按工具开了口子（该由 evaluate 报 locus_traced_independent）
    const code = machineSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/dependsOn/);
  });
});

/* ------------------------------------------------------- arity 与 params 的形状 */

/**
 * 「新建参数」是表里唯一一条**零签名**的工具（2.5）。它值得单独钉：#70 把三条通路按
 * 「有没有落点」分开，而不是按对象种类分开，所以「没有参数槽」这件事必须落在数据上
 * （空签名 ⇒ `canHost` 恒不成立 ⇒ 每次点击都在落点建一个），而不是落在机器里的一句 `if (id === 'parameter')`。
 */
describe('新建参数：零签名的 freePoint 工具（2.5）', () => {
  const parameter = tool('parameter');
  const valueOf = (input: ToolInput) => {
    const p = parameter.paramsFactory(input);
    if (p === null || p.type !== ObjType.PARAMETER) throw new Error('这条工具没造出参数');
    return p.value;
  };

  it('没有参数槽也没有 arity：一次点击就是一整件事', () => {
    expect(parameter.signature).toEqual([]);
    expect(parameter.arity).toBeNull();
    expect(parameter.behavior).toBe('freePoint');
    expect(parameter.target).toBe(ObjType.PARAMETER);
  });

  it('零签名工具就是「选择 / 抓手 / 新建参数 / 坐标系」这四条：其余工具都要凑齐槽位才构造', () => {
    expect(ALL_TOOLS.filter((x) => x.signature.length === 0).map((x) => x.id).sort()).toEqual(['coord', 'hand', 'parameter', 'select']);
  });

  it('落点就是锚点；没有落点就没有构造（Enter 提交这条对它不成立）', () => {
    expect(valueOf(inputOf([], { hover: DROP })).anchor).toEqual(DROP);
    expect(parameter.paramsFactory(inputOf([]))).toBeNull();
  });

  it('四格取表里的默认值，小数位跟随文档口径（#87）', () => {
    const v = valueOf(inputOf([], { hover: DROP, docs: { angleUnit: 'deg', decimals: 4 } }));
    expect({ value: v.value, min: v.min, max: v.max, step: v.step }).toEqual({ value: 1, min: -10, max: 10, step: 0.5 });
    expect(v.decimals).toBe(4);
    // 文档默认小数位越界时按内核上界收，而不是把那个 99 原样写进文件（8.4 的合法区间）
    expect(valueOf(inputOf([], { hover: DROP, docs: { angleUnit: 'deg', decimals: 99 } })).decimals).toBe(MAX_DECIMALS);
    expect(valueOf(inputOf([], { hover: DROP, docs: { angleUnit: 'deg', decimals: -2 } })).decimals).toBe(0);
  });
});

describe('arity 与 paramsFactory', () => {
  it('arity 永不报出比已装槽更多的父项（内核的父序是定义的一部分）', () => {
    for (const t of ALL_TOOLS) {
      if (t.arity === null) continue;
      for (let n = 0; n <= 6; n++) {
        const arity = t.arity(fakeFilled(n));
        if (arity === null) continue;
        expect(arity >= 0 && arity <= n, `${t.id} 在 ${n} 个槽时报了 ${arity}`).toBe(true);
      }
    }
  });

  it('定长签名的工具：装满之前 arity 必须是 null（凑不齐就不许提交）', () => {
    for (const t of ALL_TOOLS.filter((x) => x.behavior === 'slots' && x.signature.at(-1)?.variadic !== true)) {
      // 「定长」指开头连续必填的那一段；截取长度这种尾部可选的（线段两槽 / 两点三槽）不算定长
      let required = 0;
      for (const s of t.signature) {
        if (s.optional === true) break;
        required++;
      }
      expect(t.arity!(fakeFilled(required - 1)), t.id).toBeNull();
    }
  });

  it('paramsFactory 给出的 params.type 等于 target（`Scene.add` 按 params 写 3.5 的类型）', () => {
    let produced = 0;
    for (const t of ALL_TOOLS) {
      if (t.target === null) continue;
      for (let n = 0; n <= 4; n++) {
        const params = t.paramsFactory(inputOf(fakeFilled(n), { hover: DROP }));
        if (params === null) continue;
        produced++;
        expect(params.type, t.id).toBe(t.target);
      }
    }
    expect(produced).toBeGreaterThan(0);
  });

  it('paramsFactory 面对乱七八糟的槽位组合只会返回 null，不抛（第 12 章：求值期禁止异常）', () => {
    for (const t of ALL_TOOLS) {
      for (const g of GEOMS) {
        expect(() => t.paramsFactory(inputOf([filling(1, g), filling(2, g)], { hover: DROP })), t.id).not.toThrow();
      }
    }
  });

  it('度量类工具把文档口径写进 params：小数位与角度制来自 docs，不是工具自己定的（2.5）', () => {
    const length = tool('measure-length');
    const one = [filling(1, seg(A, B))];
    const valueOf = (p: { value: unknown } | null) => p!.value as { decimals: number; anchor: Vec2 };
    expect(valueOf(length.paramsFactory(inputOf(one, { hover: P(9, 9) }))).decimals).toBe(2);
    const other = length.paramsFactory(inputOf(one, { hover: P(9, 9), docs: { angleUnit: 'rad', decimals: 7 } }));
    expect(valueOf(other).decimals).toBe(7);
    expect(valueOf(other).anchor).toEqual(P(9, 9));
  });

  it('n 等分工具按 docs.divisions 一次交出 n−1 个对象（默认 3）', () => {
    const segment = seg(A, B);
    const line = tool('divide-segment');
    expect(line.arity!([filling(1, point(A))])).toBeNull();
    const three = line.emit!(inputOf([filling(1, segment)]), [1])!;
    expect(three.map((s) => (s.params as { value: { k: number } }).value.k)).toEqual([1, 2]);
    expect(three.every((s) => s.type === ObjType.DIVIDE_POINT && s.parents[0] === 1)).toBe(true);
    const four = line.emit!(inputOf([filling(1, segment)], { docs: { ...DOCS, divisions: 4 } }), [1])!;
    expect(four.map((s) => (s.params as { value: { n: number; k: number } }).value)).toEqual([
      { n: 4, k: 1 },
      { n: 4, k: 2 },
      { n: 4, k: 3 }
    ]);
  });

  it('角 n 等分同样按份数出 n−1 条射线，branch 由指针一侧决定', () => {
    const angle = tool('divide-angle');
    const filled = [filling(1, point(P(1, 0))), filling(2, point(P(0, 0))), filling(3, point(P(0, 1)))];
    const specs = angle.emit!(inputOf(filled, { hover: P(0, 9), docs: { ...DOCS, divisions: 4 } }), [1, 2, 3])!;
    expect(specs.map((s) => (s.params as { value: { n: number; k: number; branch: number } }).value)).toEqual([
      { n: 4, k: 1, branch: 0 },
      { n: 4, k: 2, branch: 0 },
      { n: 4, k: 3, branch: 0 }
    ]);
    const below = angle.emit!(inputOf(filled, { hover: P(9, -9) }), [1, 2, 3])!;
    expect((below[0]!.params as { value: { branch: number } }).value.branch).toBe(1);
  });

  it('三点角与弧的张角共用一个类型，靠 fullCircle 分开（0..π 与 0..2π）', () => {
    const three = tool('measure-angle');
    const arcTool = tool('measure-arc-angle');
    const read = (p: { value: unknown } | null) =>
      p === null ? null : (p.value as { decimals: number; anchor: Vec2; angleUnit: string; fullCircle: boolean });
    expect(read(three.paramsFactory(inputOf([filling(1, point(A)), filling(2, point(B)), filling(3, point(C))], { hover: P(1, 1) })))).toEqual({
      decimals: 2,
      anchor: P(1, 1),
      angleUnit: 'deg',
      fullCircle: false
    });
    expect(read(arcTool.paramsFactory(inputOf([filling(1, arc(0, 0, 2, 0, Math.PI / 2))], { hover: P(1, 1) })))?.fullCircle).toBe(true);
  });

  it('圆上弧的 params 存归一化参数 t0/t1，不是三个点（8.4 的口径）', () => {
    const params = tool('arc-on-circle').paramsFactory(
      inputOf([filling(1, circle(0, 0, 2)), filling(2, point(P(0, 2))), filling(3, point(P(2, 0)))])
    )!;
    expect(params.type).toBe(ObjType.ARC_ON_CIRCLE);
    const v = params.value as { t0: number; t1: number };
    expect(v.t0).toBeCloseTo(0.25, 10);
    expect(v.t1).toBeCloseTo(0, 10);
  });

  it('轨迹的 params 显式写明「用宿主整个定义域」：无界宿主会报错，画布不猜区间（2.7）', () => {
    const params = LOCUS.paramsFactory(inputOf([filling(1, point(A)), filling(2, point(C))]))!;
    expect(params.value).toEqual({ sampleCount: 128, tMin: null, tMax: null });
  });

  it('点工具的两形态：有落点就是自由点并带上坐标，没有落点就不给 params', () => {
    const pointTool = tool('point');
    expect(pointTool.paramsFactory(inputOf([], { hover: DROP }))).toEqual({
      type: ObjType.FREE_POINT,
      value: { x: DROP.x, y: DROP.y }
    });
    expect(pointTool.paramsFactory(inputOf([]))).toBeNull();
  });
});

/* ------------------------------------------------------------- 空处落点（#73） */

describe('空处落点规则在全表上的一致（4.3 的预览与实际同一个判据，裁决 #73）', () => {
  it('每一格槽位的落点判收 = 「槽位收点且不附加 requires」：预览与实际不会分家', () => {
    for (const t of ALL_TOOLS.filter((x) => x.behavior === 'slots')) {
      const first = t.signature[0]!;
      const wantsPoint = slotAccepts(first.kind, { kind: 'point', p: DROP }) && first.requires !== 'onPath';
      expect(implicitFilling(first, DROP) !== null, `${t.id} 的第一槽 ${first.kind}`).toBe(wantsPoint);
    }
  });

  it('落的点带坐标、id 是 PENDING：它就是预览里那个「还没进文档的参数」', () => {
    const f = implicitFilling(tool('segment').signature[0]!, DROP)!;
    expect(f.id).toBe(PENDING_ID);
    expect(f.implicit).toEqual(DROP);
    expect(f.geometry).toEqual({ kind: 'point', p: DROP });
  });

  it('凭空变不出数与形状：标量、区域、多边形、弧、轨迹驱动点在空白处都拒绝', () => {
    const rejects: [string, number][] = [
      ['measure-ratio', 0],
      ['rotate', 1],
      ['measure-area', 0],
      ['polygon-interior', 0],
      ['arc-on-circle', 0],
      ['perpendicular', 1]
    ];
    for (const [id, index] of rejects) {
      const slot = tool(id).signature[index]!;
      expect(implicitFilling(slot, DROP), `${id} 的第 ${index + 1} 槽 ${slot.kind}`).toBeNull();
    }
    expect(implicitFilling(LOCUS.signature[0]!, DROP)).toBeNull();
  });

  it('多边形的变长槽永远允许继续空处加点（Enter 之前不必先用点工具建好）', () => {
    expect(implicitFilling(tool('polygon').signature[0]!, DROP)).not.toBeNull();
  });
});

/* --------------------------------------------------------- 预览与实际同源 */

describe('defaultPreview：预览就是「再点一下会得到的那个对象」（4.3 不许两套公式）', () => {
  it('什么都没装、或装了但没悬停时不给预览', () => {
    expect(defaultPreview(tool('segment'), inputOf([]))).toHaveLength(0);
    expect(defaultPreview(tool('segment'), hoverAt(tool('segment'), [filling(1, point(A))], null))).toHaveLength(0);
  });

  it('选择工具与点工具不走 defaultPreview（形态由 behavior 决定，arity 为 null 就早退）', () => {
    expect(defaultPreview(toolOrThrow('select'), hoverAt(toolOrThrow('select'), [filling(1, point(A))], B))).toHaveLength(0);
    expect(defaultPreview(tool('point'), hoverAt(tool('point'), [filling(1, point(A))], B))).toHaveLength(0);
  });

  it('一个端点 + 悬停点 = 一条虚线线段，端点就是那两个位置', () => {
    const segment = tool('segment');
    const preview = defaultPreview(segment, hoverAt(segment, [filling(1, point(A))], P(5, 0)));
    expect(preview).toHaveLength(1);
    const g = preview[0]!;
    if (g.kind !== 'segment') throw new Error('预览不是线段');
    expect(g.a).toEqual(A);
    expect(g.b).toEqual(P(5, 0));
  });

  it('圆心 + 悬停点 = 圆，半径就是那两点的距离（3-4-5 检查一下公式没写歪）', () => {
    const circleTool = tool('circle');
    const g = defaultPreview(circleTool, hoverAt(circleTool, [filling(1, point(A))], P(3, 4)))[0]!;
    if (g.kind !== 'circle') throw new Error('预览不是圆');
    expect(g.center).toEqual(A);
    expect(g.r).toBeCloseTo(5, 10);
  });

  it('悬停的是合法对象时用它的几何，而不是把落点当参数（垂线悬在直线上预览那条直线系）', () => {
    const perpendicular = tool('perpendicular');
    const preview = defaultPreview(
      perpendicular,
      hoverAt(perpendicular, [filling(1, point(C))], P(2, 0), { hoverGeometry: line(A, B), hoverAcceptable: true })
    );
    expect(preview).toHaveLength(1);
    expect(preview[0]!.kind).toBe('line');
  });

  it('退化中的预览是「不画」而不是画错：两圆相离时交点没有预览', () => {
    const intersection = tool('intersection');
    const preview = defaultPreview(
      intersection,
      hoverAt(intersection, [filling(1, circle(0, 0, 1)), filling(2, circle(10, 0, 1))], P(5, 5))
    );
    expect(preview).toHaveLength(0);
  });

  it('轨迹的画布预览恒为空：采样要走依赖图，宁可不画也不近似（2.7 的代价）', () => {
    expect(previewOf(LOCUS, inputOf([filling(1, point(A))], { hover: P(2, 2) }))).toHaveLength(0);
  });

  it('每个 slots 工具装满签名后都能求预览：不抛、给数组（表与求值器不许各说一套）', () => {
    for (const t of ALL_TOOLS.filter((x) => x.behavior === 'slots')) {
      const preview = previewOf(t, hoverAt(t, fakeFilled(t.signature.length), DROP));
      expect(Array.isArray(preview), t.id).toBe(true);
    }
  });

  it('M8 预设工具：十四个 target 与槽位形状一一对应（圆槽 / 四槽 / 圆+点混合）', () => {
    const cases: readonly [string, ObjType, readonly SlotKind[]][] = [
      ['centroid', ObjType.CENTROID, ['point', 'point', 'point']],
      ['excenter', ObjType.EXCENTER, ['point', 'point', 'point']],
      ['gergonne-point', ObjType.GERGONNE_POINT, ['point', 'point', 'point']],
      ['nagel-point', ObjType.NAGEL_POINT, ['point', 'point', 'point']],
      ['circumcircle', ObjType.CIRCUMCIRCLE, ['point', 'point', 'point']],
      ['incircle', ObjType.INCIRCLE, ['point', 'point', 'point']],
      ['nine-point-circle', ObjType.NINE_POINT_CIRCLE, ['point', 'point', 'point']],
      ['euler-line', ObjType.EULER_LINE, ['point', 'point', 'point']],
      ['harmonic-conjugate', ObjType.HARMONIC_CONJUGATE, ['point', 'point', 'point']],
      ['inverse-point', ObjType.INVERSE_POINT, ['point', 'point', 'point']],
      ['spiral-center', ObjType.SPIRAL_CENTER, ['point', 'point', 'point', 'point']],
      ['simson-line', ObjType.SIMSON_LINE, ['point', 'point', 'point', 'point']],
      ['radical-axis', ObjType.RADICAL_AXIS, ['circle', 'circle']],
      ['polar-line', ObjType.POLAR_LINE, ['circle', 'point']]
    ];
    expect(cases.length).toBe(14);
    for (const [id, target, kinds] of cases) {
      const t = TOOL_BY_ID.get(id);
      expect(t?.target, id).toBe(target);
      expect(t?.signature.map((x) => x.kind), id).toEqual(kinds);
      expect(t?.paramsFactory(inputOf([]))?.type, id).toBe(target);
    }
  });

  it('M8b：旁切圆与两个 Brocard 点的 target / 三点槽位 / 角色文案', () => {
    const cases: readonly [string, ObjType, readonly string[]][] = [
      ['excircle', ObjType.EXCIRCLE, ['所对顶点 A', '点 B', '点 C']],
      ['brocard-first', ObjType.BROCARD_FIRST, ['点 A', '点 B', '点 C']],
      ['brocard-second', ObjType.BROCARD_SECOND, ['点 A', '点 B', '点 C']]
    ];
    for (const [id, target, roles] of cases) {
      const t = TOOL_BY_ID.get(id);
      expect(t?.target, id).toBe(target);
      expect(t?.signature.map((s) => s.kind), id).toEqual(['point', 'point', 'point']);
      expect(t?.signature.map((s) => s.role), id).toEqual(roles);
      expect(t?.paramsFactory(inputOf([]))?.type, id).toBe(target);
    }
    // 旁切圆槽 0 的角色必须说清「所对顶点」——它与另两个点不是对称的，重排即换圆
    expect(new Set(TOOL_BY_ID.get('excircle')!.signature.map((s) => s.role)).size).toBe(3);
  });

  it('专业三角形构造：六个工具的 target / 点数一一对应，等角共轭是唯一四槽工具', () => {
    const cases: readonly [string, ObjType, number][] = [
      ['symmedian', ObjType.SYMMEDIAN, 3],
      ['symmedian-point', ObjType.SYMMEDIAN_POINT, 3],
      ['isogonal-conjugate', ObjType.ISOGONAL_CONJUGATE, 4],
      ['orthocenter', ObjType.ORTHOCENTER, 3],
      ['incenter', ObjType.INCENTER, 3],
      ['circumcenter', ObjType.CIRCUMCENTER, 3]
    ];
    for (const [id, target, n] of cases) {
      const t = TOOL_BY_ID.get(id);
      expect(t, id).toBeDefined();
      expect(t?.target, id).toBe(target);
      expect(t?.signature, id).toHaveLength(n);
      for (const s of t?.signature ?? []) expect(s.kind, id).toBe('point');
      expect(t?.paramsFactory(inputOf([]))?.type, id).toBe(target);
    }
    // 槽 0 是顶点、次序是语义：所有三点工具的三个角色文案各不相同，避免「点来点去不知道选谁」
    for (const id of ['symmedian', 'symmedian-point', 'orthocenter', 'incenter', 'circumcenter']) {
      const roles = TOOL_BY_ID.get(id)?.signature.map((s) => s.role) ?? [];
      expect(new Set(roles).size, id).toBe(3);
    }
  });
});
