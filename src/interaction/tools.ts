/**
 * 工具表（内部规范 5 的「参数槽位机制」落到 3.5 全部可构造类型上的样子）。
 *
 * 这张表是**数据**：每行描述一个画布工具的签名、参数生成与提交时机，事件处理一行都不写。
 * 判断它写得好不好只有一条标准——`machine.ts` 里有没有为某个具体工具开过 `if (tool.id === …)`。
 * 有，就说明签名机制没兜住内核的口径，得回来改这张表（第 9 节 #70 的裁决就为了逼这一条）。
 *
 * 预览不在这里逐个写：`defaultPreview` 把「已装的槽 + 悬停对象（或吸附后的悬停点）」当成
 * 最后一个父对象喂给**内核自己**求值，所以预览与实际结果共用同一份公式，不会分家。
 * 只有提交时形态会变的工具（点工具的两形态）需要特殊处理，而那在状态机的 `freePoint` 通路里。
 *
 * 类型覆盖范围：`evaluate.ts` 里有求值器的类型。TEXT / LABEL / IMAGE / ACTION_BUTTON /
 * CUSTOM_TOOL_INSTANCE / GRID 在内核里没有求值器（`io/gsb` 按第 8 节把它们原样保留），
 * 给它们做画布工具只会造出一个永久 invalid 的对象，因此**不做**，等各自的求值器落地；
 * CALCULATION / PARAMETER / ITERATION 的签名要对话框与表达式编辑器，
 * 属 M4-G 的面板工作。坐标系（COORD_SYSTEM）已有求值器，对应零签名的「坐标系」工具；
 * 函数图像（FUNCTION）要输入表达式与区间，走「显示 › 坐标系与函数 › 函数图像…」对话框。
 * GRID 与其余缺口记录在 ARCHITECTURE.md 第 11 节。
 */

import type { Geometry } from '../core/geometry/geometry';
import type { Vec2 } from '../core/geometry/vec2';
import { isLineish } from '../core/geometry/geometry';
import { clampDecimals, angleAtVertex } from '../core/geometry/measure';
import { intersect } from '../core/geometry/intersect';
import { paramOf } from '../core/geometry/path';
import { angleOf, cross, dist, dot, fromAngle, fromTo, unit } from '../core/geometry/vec2';
import { commonTangentLines, tangentLinesFromPoint, type LineSpec } from '../core/geometry/advanced';
import { evaluate } from '../core/objects/evaluate';
import type { Params, ParamsType, TransformKind, TransformParams } from '../core/objects/params';
import { ObjType } from '../core/objects/types';
import type { CursorKind } from './events';
import type { SlotFilling, Tool, ToolInput } from './tool';
import type { ConstructSpec } from './tool';
import type { Slot } from './slots';
import { implicitPointReason, slotAccepts } from './slots';

/* ------------------------------------------------------------------ 小工具 */

const slot = (kind: Slot['kind'], role: string, extra?: Partial<Slot>): Slot => ({ kind, role, ...extra });

/** 无 payload 的构造类型共用 `NoParams`；断言只在这一处出现 */
function noParams<K extends ParamsType>(type: K): Extract<Params, { type: K }> {
  return { type, value: {} } as Extract<Params, { type: K }>;
}

/** MEASURE_* 的 payload：小数位跟随文档口径，锚点是本次落点（#22 的尾部追加字段） */
function measureParams<K extends ParamsType>(type: K, input: ToolInput, anchor: Vec2): Extract<Params, { type: K }> {
  return { type, value: { decimals: clampDecimals(input.docs.decimals), anchor } } as Extract<Params, { type: K }>;
}

/**
 * 度量文本的落点。优先用提交时的指针位置：2.5 要求「度量结果是画布上可拖动的对象」，
 * 用户点哪儿就把文本摆哪儿。Enter 提交时没有指针位置，退回已选对象的几何中心。
 */
function anchorFor(input: ToolInput): Vec2 | null {
  if (input.hover !== null) return input.hover;
  const pts = input.filled.flatMap((f) => representativePoints(f.geometry));
  if (pts.length === 0) return null;
  return { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length };
}

function representativePoints(g: Geometry): readonly Vec2[] {
  switch (g.kind) {
    case 'point':
      return [g.p];
    case 'segment':
    case 'ray':
    case 'line':
    case 'vector':
      return [g.a, g.b];
    case 'circle':
    case 'arc':
      return [g.center];
    case 'polygon':
      return g.pts;
    case 'measure':
    case 'text':
    case 'button':
      return [g.anchor];
    case 'image':
      return g.quad;
    default:
      return [];
  }
}

function transformParams(kind: TransformKind, extra?: Partial<TransformParams>): Params {
  return { type: ObjType.TRANSFORM_IMAGE, value: { kind, dx: 0, dy: 0, value: 0, center: { x: 0, y: 0 }, ...extra } };
}

/** 悬停带来的「下一个参数」：命中的合法对象优先，其次是吸附后的空处落点 */
function pendingFilling(input: ToolInput): SlotFilling | null {
  const next = input.nextSlot;
  if (next === null) return null;
  if (input.hoverAcceptable && input.hoverGeometry !== null && slotAccepts(next.kind, input.hoverGeometry)) {
    return { id: PENDING_ID, geometry: input.hoverGeometry };
  }
  return input.hover === null ? null : implicitFilling(next, input.hover);
}

/**
 * 空处落点装进槽里 = 一个还没进文档的自由点。预览与实际提交都走这一个函数：
 * 预览画出的那条虚线段，点下去就一定得到同一条线段（4.3 的悬停预览不许只是装饰）。
 */
export function implicitFilling(next: Slot, world: Vec2): SlotFilling | null {
  if (implicitPointReason(next, world) !== null) return null;
  const geometry: Geometry = { kind: 'point', p: world };
  return { id: PENDING_ID, geometry, implicit: world };
}

/** 预览用的假 id：真实对象才有 id，`construct` 的 parents 里它换成坐标而不是这个负数 */
export const PENDING_ID = -1;

/** 缺省签名计数：非 optional 的槽装满即可提交；变长槽至少要 `min`（默认 1）个 */
export function fixedArity(signature: readonly Slot[]): (filled: readonly SlotFilling[]) => number | null {
  const variadic = signature.at(-1);
  const required = signature.filter((s) => s.optional !== true && s.variadic !== true).length;
  return (filled) => {
    const n = filled.length;
    if (variadic?.variadic === true) {
      const min = variadic.min ?? 1;
      return n >= required + min ? n : null;
    }
    return n >= required ? n : null;
  };
}

/**
 * 缺省预览 = 「假装最后一个参数已经点上，然后问内核」。
 *
 * 为什么值得为它写一段：预览若由交互层自己拼几何，公式就有两份，
 * 拖动时预览对、松手后画出来不对是最难复现的一类 bug。
 * 代价是每帧一次求值——`Scene.add` 本来也要在松手时求一次，而这里求的是**未提交**的对象，
 * 不进文档、不进撤销栈，7.3 的每帧预算里这属于常数项。
 *
 * 求值失败（退化、还差参数、LOCUS 需要依赖图）就返回空数组：不画预览比画个错的预览好。
 */
export function defaultPreview(tool: Tool, input: ToolInput): readonly Geometry[] {
  if (tool.target === null || tool.arity === null) return [];
  const pending = pendingFilling(input);
  const filled = pending === null ? input.filled : [...input.filled, pending];
  if (filled.length === 0) return [];
  const arity = tool.arity(filled);
  if (arity === null) return [];
  const params = tool.paramsFactory({ ...input, filled });
  if (params === null) return [];
  const parents = filled.slice(0, arity).map((f) => f.geometry);
  const g = evaluate(tool.target, parents, params);
  return g.ok ? [g.value] : [];
}

/** 状态机取预览：工具自带的 `preview` 优先（点工具与轨迹两类形态特殊） */
export function previewOf(tool: Tool, input: ToolInput): readonly Geometry[] {
  return tool.preview === undefined ? defaultPreview(tool, input) : tool.preview(input);
}

/** 两个已选几何的代表点中点：`intersect` 分支选择在没有落点可用时的兜底参照 */
function midpointOf(a: Geometry, b: Geometry): Vec2 {
  const pa = representativePoints(a)[0] ?? { x: 0, y: 0 };
  const pb = representativePoints(b)[0] ?? pa;
  return { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
}

/* ------------------------------------------------------------------ 工具表 */

const SELECT: Tool = {
  id: 'select',
  defaultShortcut: 'V',
  label: '选择/移动',
  behavior: 'select',
  target: null,
  signature: [],
  cursorIdle: 'default',
  cursorTarget: 'pointer',
  arity: null,
  paramsFactory: () => null,
  onFull: 'stop'
};

/**
 * 抓手工具（4.6 的常驻入口）：左键拖动画布。
 * 与中键 / Space 临时抓手走同一条平移通路（状态机的 `pan` 相位），
 * 区别只在于「按下就一直是抓手」，不需要任何修饰键。
 */
const HAND: Tool = {
  id: 'hand',
  defaultShortcut: 'H',
  label: '抓手',
  behavior: 'pan',
  target: null,
  signature: [],
  cursorIdle: 'grab',
  cursorTarget: 'grab',
  arity: null,
  paramsFactory: () => null,
  onFull: 'restart'
};

/** 点工具的两形态（2.1「对象上的点」）：指针落在合法路径宿主上 → `POINT_ON_PATH`，
 * 落在空处 → `FREE_POINT`。宿主槽是签名里的唯一一条，且只用于判定「能不能当宿主」，
 * 提交时机由 `behavior:'freePoint'` 的通路决定（一次点击即一个点），所以 `arity` 为 null。
 */
const POINT: Tool = {
  id: 'point',
  defaultShortcut: 'P',
  label: '点',
  behavior: 'freePoint',
  target: ObjType.FREE_POINT,
  onPathTarget: ObjType.POINT_ON_PATH,
  signature: [slot('path', '路径宿主', { optional: true })],
  cursorIdle: 'crosshair',
  cursorTarget: 'pointer',
  arity: null,
  // 点在两条线的交叉处 → 交点，而不是其中一条线上的点（用户点的是交叉，不是那条线）
  crossing: true,
  paramsFactory: (input) => {
    const host = input.filled[0];
    if (host !== undefined && input.hover !== null) {
      const t = paramOf(host.geometry, input.hover);
      return t.ok ? { type: ObjType.POINT_ON_PATH, value: { t: t.value } } : null;
    }
    return input.hover === null ? null : { type: ObjType.FREE_POINT, value: { x: input.hover.x, y: input.hover.y } };
  },
  /**
   * 交叉处的一击：两个曲线父项一起进来，造一个 `INTERSECTION`。
   * 与交点工具共用 `branchNear`，于是「点一下交叉处」和「交点工具点两下」得到的是同一种对象。
   */
  emit: (input, parents) => {
    const g1 = input.filled[0]?.geometry;
    const g2 = input.filled[1]?.geometry;
    if (input.crossing === null || g1 === undefined || g2 === undefined || parents.length !== 2) return null;
    const branch = branchNear(g1, g2, input.crossing.point);
    if (branch === null) return null;
    return [{ type: ObjType.INTERSECTION, parents, params: { type: ObjType.INTERSECTION, value: { branch } } }];
  },
  preview: (input) =>
    input.crossing !== null
      ? [{ kind: 'point', p: input.crossing.point }]
      : input.hover === null
        ? []
        : [{ kind: 'point', p: input.hover }],
  onFull: 'restart'
};

const twoPoints = (role: string): Slot[] => [slot('point', role), slot('point', role)];

const LINEISH_TOOLS: readonly Tool[] = (
  [
    [ObjType.SEGMENT, 'segment', 'L', '线段', '端点'],
    [ObjType.RAY, 'ray', 'R', '射线', '起点'],
    [ObjType.LINE, 'line', 'N', '直线', '点'],
    [ObjType.VECTOR, 'vector', '', '向量', '起点']
  ] as const
).map(([type, id, key, label, role]) => ({
  id,
  defaultShortcut: key,
  label,
  behavior: 'slots',
  target: type,
  signature: twoPoints(role),
  cursorIdle: 'crosshair',
  cursorTarget: 'pointer',
  arity: fixedArity(twoPoints(role)),
  paramsFactory: () => noParams(type),
  onFull: 'restart'
}));

const MIDPOINT_SIGNATURE: readonly Slot[] = [
  slot('lineOrPoint', '线段或第一端点'),
  slot('point', '第二端点', { optional: true })
];

/**
 * 中点是这张表里唯一一个 `arity` 要自己写的工具：内核在 parents[0] 是线类时短路（第二父对象被忽略），
 * 是点时才需要第二个点。「装进来的几何决定要不要继续收集」这一条没法用槽位表达，
 * 槽位只描述单个参数的种类。
 */
const MIDPOINT: Tool = {
  id: 'midpoint',
  defaultShortcut: '',
  label: '中点',
  behavior: 'slots',
  target: ObjType.MIDPOINT,
  signature: MIDPOINT_SIGNATURE,
  cursorIdle: 'crosshair',
  cursorTarget: 'pointer',
  arity: (filled) => {
    const first = filled[0];
    if (first === undefined) return null;
    if (isLineish(first.geometry)) return 1;
    return filled.length >= 2 ? 2 : null;
  },
  paramsFactory: () => noParams(ObjType.MIDPOINT),
  onFull: 'restart'
};

/**
 * 两曲线交点里离参照点最近的那一支（2.1「多解时选一个」）。
 * 分支的序列号必须与求值器一致：`intersect` 已按 (x,y) 规范化排序，所以这里直接用它的下标。
 */
function branchNear(g1: Geometry, g2: Geometry, ref: Vec2): number | null {
  const hits = intersect(g1, g2);
  if (!hits.ok || hits.value.length === 0) return null;
  let branch = 0;
  let best = Number.POSITIVE_INFINITY;
  hits.value.forEach((h, i) => {
    const d = dist(h.p, ref);
    if (d < best) {
      best = d;
      branch = i;
    }
  });
  return branch;
}

/**
 * 多解切线里离落点最近的一支。序列号与 `tangentLinesFromPoint` / `commonTangentLines`
 * 返回数组的下标一致，所以预览与实际提交选中的是同一条（4.3 不许两套）。
 * 落点未知（Enter 提交）时取 0。
 */
function tangentBranchNear(lines: readonly LineSpec[], ref: Vec2 | null): number {
  if (ref === null) return 0;
  let branch = 0;
  let best = Number.POSITIVE_INFINITY;
  lines.forEach((l, i) => {
    const e = fromTo(l.a, l.b);
    const len = Math.hypot(e.x, e.y);
    const d = len === 0 ? dist(l.a, ref) : Math.abs(cross(e, fromTo(l.a, ref))) / len;
    if (d < best) {
      best = d;
      branch = i;
    }
  });
  return branch;
}

/** 交点的分支选择：以内核排序好的解列表为准，取离本次落点最近的一支（2.1「多解时选一个」） */
const INTERSECTION_SIGNATURE: readonly Slot[] = [slot('curve', '曲线'), slot('curve', '曲线')];
const INTERSECTION: Tool = {
  id: 'intersection',
  defaultShortcut: '',
  label: '交点',
  behavior: 'slots',
  target: ObjType.INTERSECTION,
  signature: INTERSECTION_SIGNATURE,
  cursorIdle: 'crosshair',
  cursorTarget: 'pointer',
  arity: fixedArity(INTERSECTION_SIGNATURE),
  // 点在两条曲线的交叉处时一击成点（`crossing.ts`）；不压交叉处仍按签名点两条曲线
  crossing: true,
  paramsFactory: (input) => {
    const g1 = input.filled[0]?.geometry;
    const g2 = input.filled[1]?.geometry;
    if (g1 === undefined || g2 === undefined) return null;
    // 落点未知（Enter 提交）时取第一个解：`intersect` 已按 (x,y) 排序，序列号因此是稳定的
    const branch = branchNear(g1, g2, input.hover ?? midpointOf(g1, g2));
    return branch === null ? null : { type: ObjType.INTERSECTION, value: { branch } };
  },
  preview: (input) => {
    // 还没选任何曲线、指针压在交叉处：预览就是将要作出的那个点
    if (input.filled.length === 0 && input.crossing !== null) return [{ kind: 'point', p: input.crossing.point }];
    return defaultPreview(INTERSECTION, input);
  },
  onFull: 'restart'
};

/** 过一点作垂线/平行线：内核的 parents 顺序都是 [点, 线类]，点在前 */
const THROUGH_TOOLS: readonly Tool[] = (
  [
    [ObjType.PERPENDICULAR, 'perpendicular', '垂线', '直线'],
    [ObjType.PARALLEL, 'parallel', '平行线', '直线']
  ] as const
).map(([type, id, label, role]) => {
  const sig = [slot('point', '点'), slot('line', role)];
  return {
    id,
    defaultShortcut: '',
    label,
    behavior: 'slots' as const,
    target: type,
    signature: sig,
    cursorIdle: 'crosshair' as CursorKind,
    cursorTarget: 'pointer' as CursorKind,
    arity: fixedArity(sig),
    paramsFactory: () => noParams(type),
    onFull: 'restart' as const
  };
});

const PERP_FOOT_SIGNATURE: readonly Slot[] = [slot('point', '点'), slot('line', '直线')];

const PERP_FOOT: Tool = {
  id: 'perpendicular-foot',
  defaultShortcut: '',
  label: '垂足',
  behavior: 'slots',
  target: ObjType.PERP_FOOT,
  signature: PERP_FOOT_SIGNATURE,
  cursorIdle: 'crosshair',
  cursorTarget: 'pointer',
  arity: fixedArity(PERP_FOOT_SIGNATURE),
  paramsFactory: () => noParams(ObjType.PERP_FOOT),
  onFull: 'restart'
};

/** 角平分线：顶点必须在 parents[1]（内核按这个下标取顶点），所以中间那个槽的角色写明白 */
const ANGLE_BISECTOR_SIGNATURE: readonly Slot[] = [
  slot('point', '边上一点'),
  slot('point', '顶点'),
  slot('point', '另一边一点')
];

const ANGLE_BISECTOR: Tool = {
  id: 'angle-bisector',
  defaultShortcut: '',
  label: '角平分线',
  behavior: 'slots',
  target: ObjType.ANGLE_BISECTOR,
  signature: ANGLE_BISECTOR_SIGNATURE,
  cursorIdle: 'crosshair',
  cursorTarget: 'pointer',
  arity: fixedArity(ANGLE_BISECTOR_SIGNATURE),
  // 三点形式只有一条内角平分线，branch 恒 0；两线形式（从 .gsb 读入）才用 1 选另一支
  paramsFactory: () => ({ type: ObjType.ANGLE_BISECTOR, value: { branch: 0 } }),
  onFull: 'restart'
};

/**
 * 截取长度（尺规作图的「圆规」）：在射线/直线上从起点量出一段等于已知长度的距离。
 *
 * 签名有两处与别的工具不同：
 * - 第二个槽 `lengthInput` 同时收「线段/向量/弧」「单值长度度量」与「点」，于是长度来源有四种给法；
 * - `arity` 要看第二个装进来的是什么：是点就还要第三槽（两点距离），否则两槽即可提交。
 */
const CUT_LENGTH_SIGNATURE: readonly Slot[] = [
  slot('line', '射线/直线'),
  slot('lengthInput', '已知线段 / 长度度量 / 第一点'),
  slot('point', '第二点', { optional: true })
];

const CUT_LENGTH: Tool = {
  id: 'cut-length',
  defaultShortcut: '',
  label: '截取长度',
  behavior: 'slots',
  target: ObjType.CUT_POINT,
  signature: CUT_LENGTH_SIGNATURE,
  cursorIdle: 'crosshair',
  cursorTarget: 'pointer',
  arity: (filled) => {
    if (filled.length < 2) return null;
    return filled[1]!.geometry.kind === 'point' ? (filled.length >= 3 ? 3 : null) : 2;
  },
  paramsFactory: () => noParams(ObjType.CUT_POINT),
  onFull: 'restart'
};

/**
 * 作一个角等于已知角：已知角是 ∠BCD（顶点在中间，与角平分线同口径），最后一条槽是目标线类。
 * 同一个角相对目标方向有两侧，`branch` 由提交时的指针位置挑近的一侧——与交点选分支同一条思路。
 */
const EQUAL_ANGLE_SIGNATURE: readonly Slot[] = [
  slot('point', '已知角边上一点 B'),
  slot('point', '已知角顶点 C'),
  slot('point', '已知角另一边上的点 D'),
  slot('line', '目标射线')
];

const EQUAL_ANGLE: Tool = {
  id: 'equal-angle',
  defaultShortcut: '',
  label: '作一个角等于已知角',
  behavior: 'slots',
  target: ObjType.EQUAL_ANGLE_RAY,
  signature: EQUAL_ANGLE_SIGNATURE,
  cursorIdle: 'crosshair',
  cursorTarget: 'pointer',
  arity: fixedArity(EQUAL_ANGLE_SIGNATURE),
  paramsFactory: (input) => ({ type: ObjType.EQUAL_ANGLE_RAY, value: { branch: equalAngleBranch(input) } }),
  onFull: 'restart'
};

/** 两侧里挑离指针更近的那一侧；指针未知就取 0。任何一边退化时也退回 0（求值会给出退化原因） */
function equalAngleBranch(input: ToolInput): number {
  const b = input.filled[0]?.geometry;
  const c = input.filled[1]?.geometry;
  const d = input.filled[2]?.geometry;
  const host = input.filled[3]?.geometry;
  if (b?.kind !== 'point' || c?.kind !== 'point' || d?.kind !== 'point' || host === undefined || !isLineish(host)) return 0;
  if (input.hover === null) return 0;
  const theta = angleAtVertex(b.p, c.p, d.p);
  if (!theta.ok) return 0;
  const base = unit(fromTo(host.a, host.b));
  if (base.x === 0 && base.y === 0) return 0;
  const v = fromTo(host.a, input.hover);
  const plus = fromAngle(angleOf(base) + theta.value);
  const minus = fromAngle(angleOf(base) - theta.value);
  return dot(plus, v) >= dot(minus, v) ? 0 : 1;
}

/* ---- n 等分：线段 → n−1 个点；角 → n−1 条射线。份数来自外壳会话设置（默认 3） ---- */

export const DEFAULT_DIVISIONS = 3;
export const MIN_DIVISIONS = 2;
export const MAX_DIVISIONS = 20;

/** 份数夹回 [2,20]：上限是防止一次点击造出上千个对象，下限是「等分」至少两段 */
export function clampDivisions(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_DIVISIONS;
  return Math.min(MAX_DIVISIONS, Math.max(MIN_DIVISIONS, Math.trunc(n)));
}

function divisionsOf(input: ToolInput): number {
  return clampDivisions(input.docs.divisions ?? DEFAULT_DIVISIONS);
}

/** 已装槽 + 悬停中的下一槽：预览与实际提交必须看到同一份输入（4.3） */
function withPending(input: ToolInput): readonly SlotFilling[] {
  const pending = pendingFilling(input);
  return pending === null ? input.filled : [...input.filled, pending];
}

const SEGMENT_DIVIDE: Tool = {
  id: 'divide-segment',
  defaultShortcut: '',
  label: '线段 n 等分',
  behavior: 'slots',
  target: ObjType.DIVIDE_POINT,
  signature: [slot('line', '被等分的线段')],
  cursorIdle: 'crosshair',
  cursorTarget: 'pointer',
  // 只有有限长的线段才谈得上等分；直线/射线上没有「第 k 个等分点」
  arity: (filled) => (filled.length >= 1 && filled[0]!.geometry.kind === 'segment' ? 1 : null),
  paramsFactory: () => ({ type: ObjType.DIVIDE_POINT, value: { n: DEFAULT_DIVISIONS, k: 1 } }),
  emit: (input, parents) => {
    if (input.filled[0]?.geometry.kind !== 'segment') return null;
    const n = divisionsOf(input);
    const specs: ConstructSpec[] = [];
    for (let k = 1; k < n; k++) {
      specs.push({ type: ObjType.DIVIDE_POINT, parents, params: { type: ObjType.DIVIDE_POINT, value: { n, k } } });
    }
    return specs;
  },
  preview: (input) => dividePreview(input, ObjType.DIVIDE_POINT),
  onFull: 'restart',
  divisions: true
};

const ANGLE_DIVIDE_SIGNATURE: readonly Slot[] = [
  slot('point', '角的一边上一点 A'),
  slot('point', '角的顶点 B'),
  slot('point', '另一边上的点 C')
];

const ANGLE_DIVIDE: Tool = {
  id: 'divide-angle',
  defaultShortcut: '',
  label: '角 n 等分',
  behavior: 'slots',
  target: ObjType.DIVIDE_RAY,
  signature: ANGLE_DIVIDE_SIGNATURE,
  cursorIdle: 'crosshair',
  cursorTarget: 'pointer',
  arity: fixedArity(ANGLE_DIVIDE_SIGNATURE),
  paramsFactory: () => ({ type: ObjType.DIVIDE_RAY, value: { n: DEFAULT_DIVISIONS, k: 1, branch: 0 } }),
  emit: (input, parents) => {
    const n = divisionsOf(input);
    const branch = divideRayBranch(input, input.filled);
    const specs: ConstructSpec[] = [];
    for (let k = 1; k < n; k++) {
      specs.push({ type: ObjType.DIVIDE_RAY, parents, params: { type: ObjType.DIVIDE_RAY, value: { n, k, branch } } });
    }
    return specs;
  },
  preview: (input) => dividePreview(input, ObjType.DIVIDE_RAY),
  onFull: 'restart',
  divisions: true
};

/** 角 n 等分扫描哪一侧：与「作等角」同口径，用指针更靠近 +θ 还是 −θ 决定 */
function divideRayBranch(input: ToolInput, filled: readonly SlotFilling[]): number {
  const a = filled[0]?.geometry;
  const v = filled[1]?.geometry;
  const c = filled[2]?.geometry;
  if (a?.kind !== 'point' || v?.kind !== 'point' || c?.kind !== 'point') return 0;
  if (input.hover === null) return 0;
  const theta = angleAtVertex(a.p, v.p, c.p);
  if (!theta.ok) return 0;
  const base = unit(fromTo(v.p, a.p));
  if (base.x === 0 && base.y === 0) return 0;
  const w = fromTo(v.p, input.hover);
  const plus = fromAngle(angleOf(base) + theta.value);
  const minus = fromAngle(angleOf(base) - theta.value);
  return dot(plus, w) >= dot(minus, w) ? 0 : 1;
}

/** 预览把 n−1 个对象一次性求出来；某个 k 退化时只跳过它，其余照画 */
function dividePreview(input: ToolInput, type: ObjType.DIVIDE_POINT | ObjType.DIVIDE_RAY): readonly Geometry[] {
  const filled = withPending(input);
  const need = type === ObjType.DIVIDE_POINT ? 1 : 3;
  if (filled.length < need) return [];
  const geoms = filled.slice(0, need).map((f) => f.geometry);
  if (type === ObjType.DIVIDE_POINT && geoms[0]?.kind !== 'segment') return [];
  const n = divisionsOf(input);
  const branch = type === ObjType.DIVIDE_RAY ? divideRayBranch(input, filled) : 0;
  const out: Geometry[] = [];
  for (let k = 1; k < n; k++) {
    const params: Params =
      type === ObjType.DIVIDE_POINT
        ? { type: ObjType.DIVIDE_POINT, value: { n, k } }
        : { type: ObjType.DIVIDE_RAY, value: { n, k, branch } };
    const g = evaluate(type, geoms, params);
    if (g.ok) out.push(g.value);
  }
  return out;
}

/**
 * 专业三角形构造（「专业构造模块」第一批）：陪位中线、陪位点、等角共轭点与三个心。
 *
 * 六个类型的 payload 都为空，差别只在「几个点、顶点是哪一个」，所以一条工具 = 一行数据；
 * `machine.ts` 里没有按 id 的特判，判收全由 `slot('point')` 与 `fixedArity` 兜住（#70）。
 * 槽 0 恒为陪位中线的顶点 / 三角形的第一个顶点——**次序就是语义**（与 2.10 的参数顺序同一条）：
 * 交换 A 与 B 得到的是另一个顶点的陪位中线，不是同一个对象换个标签。
 */
const TRIANGLE_SIGNATURE: readonly Slot[] = [
  slot('point', '顶点 A'),
  slot('point', '点 B'),
  slot('point', '点 C')
];
const ISOGONAL_SIGNATURE: readonly Slot[] = [...TRIANGLE_SIGNATURE, slot('point', '点 P')];

const TRIANGLE_TOOLS: readonly Tool[] = (
  [
    ['symmedian', '陪位中线', ObjType.SYMMEDIAN, TRIANGLE_SIGNATURE],
    ['symmedian-point', '陪位点（Lemoine 点）', ObjType.SYMMEDIAN_POINT, TRIANGLE_SIGNATURE],
    ['isogonal-conjugate', '等角共轭点', ObjType.ISOGONAL_CONJUGATE, ISOGONAL_SIGNATURE],
    ['orthocenter', '垂心', ObjType.ORTHOCENTER, TRIANGLE_SIGNATURE],
    ['incenter', '内心', ObjType.INCENTER, TRIANGLE_SIGNATURE],
    ['circumcenter', '外心', ObjType.CIRCUMCENTER, TRIANGLE_SIGNATURE]
  ] as const
).map(([id, label, type, signature]) => ({
  id,
  defaultShortcut: '',
  label,
  behavior: 'slots' as const,
  target: type,
  signature,
  cursorIdle: 'crosshair' as CursorKind,
  cursorTarget: 'pointer' as CursorKind,
  arity: fixedArity(signature),
  paramsFactory: () => noParams(type),
  onFull: 'restart' as const
}));

/**
 * M8 预设工具扩展：近代欧式几何与竞赛构型的十四种构造。
 *
 * 与 M7 同一条纪律——一条工具 = 一行数据，判收全由 `slot()` 的 kind 与 `fixedArity` 兜住，
 * `machine.ts` 里没有按 id 的特判（#70）。槽的**角色文案写清次序语义**：
 * 旁心要指定「A 对」、反演要指定「圆心 / 半径点 / 被反演点」、螺旋相似要指定两对有向线段，
 * 交换槽位得到的是另一个对象而不是同一对象换个标签（2.10 的参数顺序语义）。
 */
const tri3 = (): readonly Slot[] => [slot('point', '点 A'), slot('point', '点 B'), slot('point', '点 C')];
const ADVANCED_TOOLS: readonly Tool[] = (
  [
    ['centroid', '重心', ObjType.CENTROID, tri3()],
    ['excenter', '旁心（A 对）', ObjType.EXCENTER, [slot('point', '顶点 A'), slot('point', '点 B'), slot('point', '点 C')]],
    ['gergonne-point', '葛尔刚点', ObjType.GERGONNE_POINT, tri3()],
    ['nagel-point', '纳格尔点', ObjType.NAGEL_POINT, tri3()],
    ['circumcircle', '外接圆', ObjType.CIRCUMCIRCLE, tri3()],
    ['incircle', '内切圆', ObjType.INCIRCLE, tri3()],
    ['nine-point-circle', '九点圆', ObjType.NINE_POINT_CIRCLE, tri3()],
    ['euler-line', '欧拉线', ObjType.EULER_LINE, tri3()],
    ['harmonic-conjugate', '调和共轭点', ObjType.HARMONIC_CONJUGATE, [slot('point', '基点 A'), slot('point', '基点 B'), slot('point', '点 P')]],
    ['inverse-point', '反演点', ObjType.INVERSE_POINT, [slot('point', '反演中心 O'), slot('point', '半径点 A'), slot('point', '点 P')]],
    ['spiral-center', '螺旋相似中心', ObjType.SPIRAL_CENTER, [slot('point', '点 A'), slot('point', '点 B'), slot('point', '点 C'), slot('point', '点 D')]],
    ['simson-line', '西姆松线', ObjType.SIMSON_LINE, [slot('point', '点 A'), slot('point', '点 B'), slot('point', '点 C'), slot('point', '圆上点 P')]],
    ['radical-axis', '根轴', ObjType.RADICAL_AXIS, [slot('circle', '圆 1'), slot('circle', '圆 2')]],
    ['polar-line', '极线', ObjType.POLAR_LINE, [slot('circle', '圆'), slot('point', '点 P')]],
    // M8b：旁切圆（parents[0] 是所对顶点，轮换即得另两个）与两个 Brocard 点
    ['excircle', '旁切圆（A 对）', ObjType.EXCIRCLE, [slot('point', '所对顶点 A'), slot('point', '点 B'), slot('point', '点 C')]],
    ['brocard-first', '第一 Brocard 点', ObjType.BROCARD_FIRST, tri3()],
    ['brocard-second', '第二 Brocard 点', ObjType.BROCARD_SECOND, tri3()]
  ] as const
).map(([id, label, type, signature]) => ({
  id,
  defaultShortcut: '',
  label,
  behavior: 'slots' as const,
  target: type,
  signature,
  cursorIdle: 'crosshair' as CursorKind,
  cursorTarget: 'pointer' as CursorKind,
  arity: fixedArity(signature),
  paramsFactory: () => noParams(type),
  onFull: 'restart' as const
}));

const CIRCLE_CP_SIGNATURE: readonly Slot[] = [slot('point', '圆心'), slot('point', '圆上一点')];
const CIRCLE_CR_SIGNATURE: readonly Slot[] = [slot('point', '圆心'), slot('radius', '半径')];
const CIRCLE_3P_SIGNATURE: readonly Slot[] = [slot('point', '点'), slot('point', '点'), slot('point', '点')];
const TANGENT_SIGNATURE: readonly Slot[] = [slot('point', '圆外一点'), slot('circle', '圆')];
const COMMON_TANGENT_SIGNATURE: readonly Slot[] = [slot('circle', '圆 1'), slot('circle', '圆 2')];

/**
 * 圆的三种形态拆成三个工具（而不是一个工具两种槽位）：`CIRCLE_CP` 与 `CIRCLE_CR`
 * 是两个不同的 ObjType，`radius` 槽又同时收点与单值度量——合成一个工具就得在提交时猜类型，
 * 而菜单里明写「过点」与「半径」本来就是两件事。快捷键 `C` 归最常见的那个。
 */
const CIRCLE_TOOLS: readonly Tool[] = [
  {
    id: 'circle',
    defaultShortcut: 'C',
    label: '圆（圆心与圆上一点）',
    behavior: 'slots',
    target: ObjType.CIRCLE_CP,
    signature: CIRCLE_CP_SIGNATURE,
    cursorIdle: 'crosshair',
    cursorTarget: 'pointer',
    arity: fixedArity(CIRCLE_CP_SIGNATURE),
    paramsFactory: () => noParams(ObjType.CIRCLE_CP),
    onFull: 'restart'
  },
  {
    id: 'circle-radius',
    defaultShortcut: '',
    label: '圆（圆心与半径值）',
    behavior: 'slots',
    target: ObjType.CIRCLE_CR,
    signature: CIRCLE_CR_SIGNATURE,
    cursorIdle: 'crosshair',
    cursorTarget: 'pointer',
    arity: fixedArity(CIRCLE_CR_SIGNATURE),
    paramsFactory: () => noParams(ObjType.CIRCLE_CR),
    onFull: 'restart'
  },
  {
    id: 'circle-3p',
    defaultShortcut: '',
    label: '圆（过三点）',
    behavior: 'slots',
    target: ObjType.CIRCLE_3P,
    signature: CIRCLE_3P_SIGNATURE,
    cursorIdle: 'crosshair',
    cursorTarget: 'pointer',
    arity: fixedArity(CIRCLE_3P_SIGNATURE),
    paramsFactory: () => noParams(ObjType.CIRCLE_3P),
    onFull: 'restart'
  },
  {
    id: 'tangent',
    defaultShortcut: '',
    label: '切线',
    behavior: 'slots',
    target: ObjType.TANGENT_LINE,
    // 先点圆外一点、再点圆上靠近切点的位置：落点离哪条切线近就取哪条（branch 与内核解序一致）
    signature: TANGENT_SIGNATURE,
    cursorIdle: 'crosshair',
    cursorTarget: 'pointer',
    arity: fixedArity(TANGENT_SIGNATURE),
    paramsFactory: (input) => {
      const p = input.filled[0]?.geometry;
      const c = input.filled[1]?.geometry;
      if (p?.kind !== 'point' || c?.kind !== 'circle') return null;
      const lines = tangentLinesFromPoint(c, p.p);
      return lines.ok ? { type: ObjType.TANGENT_LINE, value: { branch: tangentBranchNear(lines.value, input.hover) } } : null;
    },
    onFull: 'restart'
  },
  {
    id: 'common-tangent',
    defaultShortcut: '',
    label: '公切线',
    behavior: 'slots',
    target: ObjType.COMMON_TANGENT,
    signature: COMMON_TANGENT_SIGNATURE,
    cursorIdle: 'crosshair',
    cursorTarget: 'pointer',
    arity: fixedArity(COMMON_TANGENT_SIGNATURE),
    paramsFactory: (input) => {
      const c1 = input.filled[0]?.geometry;
      const c2 = input.filled[1]?.geometry;
      if (c1?.kind !== 'circle' || c2?.kind !== 'circle') return null;
      const lines = commonTangentLines(c1, c2);
      return lines.ok ? { type: ObjType.COMMON_TANGENT, value: { branch: tangentBranchNear(lines.value, input.hover) } } : null;
    },
    onFull: 'restart'
  }
];

const ARC_3P_SIGNATURE: readonly Slot[] = [
  slot('point', '起点'),
  slot('point', '经过点'),
  slot('point', '终点')
];

/** 圆上弧：三个槽依次是圆、起点、终点，但 params 存的是归一化参数 t0/t1（8.4），不是三个点 */
const ARC_ON_CIRCLE_SIGNATURE: readonly Slot[] = [
  slot('circle', '圆'),
  slot('point', '起点'),
  slot('point', '终点')
];

const ARC_ON_CIRCLE: Tool = {
  id: 'arc-on-circle',
  defaultShortcut: '',
  label: '弧（圆上两段点）',
  behavior: 'slots',
  target: ObjType.ARC_ON_CIRCLE,
  signature: ARC_ON_CIRCLE_SIGNATURE,
  cursorIdle: 'crosshair',
  cursorTarget: 'pointer',
  arity: fixedArity(ARC_ON_CIRCLE_SIGNATURE),
  paramsFactory: arcOnCircleParams,
  onFull: 'restart'
};

function arcOnCircleParams(input: ToolInput): Params | null {
  const host = input.filled[0];
  const from = input.filled[1];
  const to = input.filled[2];
  if (host === undefined || from === undefined || to === undefined) return null;
  if (from.geometry.kind !== 'point' || to.geometry.kind !== 'point') return null;
  const t0 = paramOf(host.geometry, from.geometry.p);
  const t1 = paramOf(host.geometry, to.geometry.p);
  // 圆是环绕域，端点必然能投影出参数；取不到说明装进来的不是点（签名判据被绕过了）
  if (!t0.ok || !t1.ok) return null;
  return { type: ObjType.ARC_ON_CIRCLE, value: { t0: t0.value, t1: t1.value } };
}

const ARC_TOOLS: readonly Tool[] = [
  {
    id: 'arc',
    defaultShortcut: 'A',
    label: '弧（三点）',
    behavior: 'slots',
    target: ObjType.ARC_3P,
    signature: ARC_3P_SIGNATURE,
    cursorIdle: 'crosshair',
    cursorTarget: 'pointer',
    arity: fixedArity(ARC_3P_SIGNATURE),
    paramsFactory: () => noParams(ObjType.ARC_3P),
    onFull: 'restart'
  },
  ARC_ON_CIRCLE
];

/**
 * 多边形：变长尾槽 + `onFull:'stop'`。`stop` 在这里的含义是「凑满 3 个也不自动提交」——
 * 4 边形的第 4 个点和三角形的第 3 个点在槽位上没有任何区别，只有用户知道画完了没有，
 * 所以停止条件是 Enter（4.6）而不是计数。
 */
const POLYGON_SIGNATURE: readonly Slot[] = [slot('point', '顶点', { variadic: true, min: 3 })];

const POLYGON: Tool = {
  id: 'polygon',
  defaultShortcut: 'G',
  label: '多边形',
  behavior: 'slots',
  target: ObjType.POLYGON,
  signature: POLYGON_SIGNATURE,
  cursorIdle: 'crosshair',
  cursorTarget: 'pointer',
  arity: (filled) => (filled.length >= 3 ? filled.length : null),
  paramsFactory: () => noParams(ObjType.POLYGON),
  onFull: 'stop'
};

/** 四类内部对象：各自的宿主类型不同，签名一格就够（2.4「内部」是独立对象而不是多边形的属性） */
const INTERIOR_TOOLS: readonly Tool[] = (
  [
    [ObjType.POLYGON_INTERIOR, 'polygon-interior', '多边形内部', 'polygon', '多边形'],
    [ObjType.CIRCLE_INTERIOR, 'circle-interior', '圆内部', 'circle', '圆'],
    [ObjType.SECTOR_INTERIOR, 'sector-interior', '扇形内部', 'arc', '弧'],
    [ObjType.BOW_INTERIOR, 'bow-interior', '弓形内部', 'arc', '弧']
  ] as const
).map(([type, id, label, kind, role]) => {
  const sig = [slot(kind, role)];
  return {
    id,
    defaultShortcut: '',
    label,
    behavior: 'slots' as const,
    target: type,
    signature: sig,
    cursorIdle: 'crosshair' as CursorKind,
    cursorTarget: 'pointer' as CursorKind,
    arity: fixedArity(sig),
    paramsFactory: () => noParams(type),
    onFull: 'restart' as const
  };
});

/* --------------------------------------------------------------- 度量工具 */

/** 度量类型 → 签名。`anchor` 由 `measureParams` 统一从落点取，所以每行只写槽位 */
const MEASURE_TOOLS: readonly Tool[] = (
  [
    [ObjType.MEASURE_LENGTH, 'measure-length', '长度', 'finiteCurve', '线段/向量/弧'],
    [ObjType.MEASURE_AREA, 'measure-area', '面积', 'region', '区域'],
    [ObjType.MEASURE_PERIMETER, 'measure-perimeter', '周长', 'region', '区域'],
    [ObjType.MEASURE_COORD, 'measure-coordinate', '坐标', 'point', '点'],
    [ObjType.MEASURE_SLOPE, 'measure-slope', '斜率', 'line', '直线']
  ] as const
).map(([type, id, label, kind, role]) => {
  const sig = [slot(kind, role)];
  return {
    id,
    defaultShortcut: '',
    label: `度量：${label}`,
    behavior: 'slots' as const,
    target: type,
    signature: sig,
    cursorIdle: 'crosshair' as CursorKind,
    cursorTarget: 'pointer' as CursorKind,
    arity: fixedArity(sig),
    paramsFactory: (input: ToolInput) => {
      const anchor = anchorFor(input);
      return anchor === null ? null : measureParams(type, input, anchor);
    },
    onFull: 'restart' as const
  };
});

const MEASURE_DISTANCE_SIGNATURE: readonly Slot[] = [slot('point', '点'), slot('point', '点')];

const MEASURE_RATIO_SIGNATURE: readonly Slot[] = [
  slot('scalar', '分子度量'),
  slot('scalar', '分母度量')
];

/** 角度有两种给法：三个点（顶点在中间，与角平分线同口径）或一条弧（扫角） */
const ANGLE_MEASURES: readonly Tool[] = [
  {
    id: 'measure-angle',
    defaultShortcut: '',
    label: '度量：角度（三点）',
    behavior: 'slots',
    target: ObjType.MEASURE_ANGLE,
    signature: ANGLE_BISECTOR_SIGNATURE,
    cursorIdle: 'crosshair',
    cursorTarget: 'pointer',
    arity: fixedArity(ANGLE_BISECTOR_SIGNATURE),
    paramsFactory: angleMeasureParams,
    onFull: 'restart'
  },
  {
    id: 'measure-arc-angle',
    defaultShortcut: '',
    label: '度量：弧的张角',
    behavior: 'slots',
    target: ObjType.MEASURE_ANGLE,
    signature: [slot('arc', '弧')],
    cursorIdle: 'crosshair',
    cursorTarget: 'pointer',
    arity: fixedArity([slot('arc', '弧')]),
    paramsFactory: angleMeasureParams,
    onFull: 'restart'
  }
];

function angleMeasureParams(input: ToolInput): Params | null {
  const anchor = anchorFor(input);
  if (anchor === null) return null;
  const arcOnly = input.filled.length === 1 && input.filled[0]?.geometry.kind === 'arc';
  return {
    type: ObjType.MEASURE_ANGLE,
    value: {
      decimals: clampDecimals(input.docs.decimals),
      anchor,
      angleUnit: input.docs.angleUnit,
      // 弧的张角天然是「从起点到终点的逆时针扫角」，取 0..2π；三点角默认 0..π（2.5 说可配置）
      fullCircle: arcOnly
    }
  };
}

const MEASURE_EXTRA_TOOLS: readonly Tool[] = [
  {
    id: 'measure-distance',
    defaultShortcut: '',
    label: '度量：两点距离',
    behavior: 'slots',
    target: ObjType.MEASURE_DISTANCE,
    signature: MEASURE_DISTANCE_SIGNATURE,
    cursorIdle: 'crosshair',
    cursorTarget: 'pointer',
    arity: fixedArity(MEASURE_DISTANCE_SIGNATURE),
    paramsFactory: (input) => {
      const anchor = anchorFor(input);
      return anchor === null ? null : measureParams(ObjType.MEASURE_DISTANCE, input, anchor);
    },
    onFull: 'restart'
  },
  {
    id: 'measure-ratio',
    defaultShortcut: '',
    label: '度量：两值之比',
    behavior: 'slots',
    target: ObjType.MEASURE_RATIO,
    signature: MEASURE_RATIO_SIGNATURE,
    cursorIdle: 'crosshair',
    cursorTarget: 'pointer',
    // 比值必须是「先分子后分母」，反了得到倒数：签名顺序已经写死，这里再加一道槽位顺序的显式提交
    arity: fixedArity(MEASURE_RATIO_SIGNATURE),
    paramsFactory: (input) => {
      const anchor = anchorFor(input);
      return anchor === null ? null : measureParams(ObjType.MEASURE_RATIO, input, anchor);
    },
    onFull: 'restart'
  }
];

/* --------------------------------------------------------------- 变换工具 */

/** 2.6 的四种变换。源对象在前、操作数在后（内核 parents 布局 [source, ...args]） */
const TRANSFORM_TOOLS: readonly Tool[] = (() => {
  const shape = slot('shape', '原图形');
  const translateSig = [shape, slot('vector', '向量')];
  const centerSig = [shape, slot('scalar', '角度或比值'), slot('point', '中心')];
  const reflectSig = [shape, slot('mirror', '点或轴')];
  return [
    {
      id: 'translate',
      defaultShortcut: '',
      label: '变换：平移',
      behavior: 'slots' as const,
      target: ObjType.TRANSFORM_IMAGE,
      signature: translateSig,
      cursorIdle: 'crosshair' as CursorKind,
      cursorTarget: 'pointer' as CursorKind,
      arity: fixedArity(translateSig),
      paramsFactory: () => transformParams('translate'),
      onFull: 'restart' as const
    },
    {
      id: 'rotate',
      defaultShortcut: '',
      label: '变换：旋转',
      behavior: 'slots' as const,
      target: ObjType.TRANSFORM_IMAGE,
      signature: centerSig,
      cursorIdle: 'crosshair' as CursorKind,
      cursorTarget: 'pointer' as CursorKind,
      arity: fixedArity(centerSig),
      paramsFactory: () => transformParams('rotate'),
      onFull: 'restart' as const
    },
    {
      id: 'dilate',
      defaultShortcut: '',
      label: '变换：缩放',
      behavior: 'slots' as const,
      target: ObjType.TRANSFORM_IMAGE,
      signature: centerSig,
      cursorIdle: 'crosshair' as CursorKind,
      cursorTarget: 'pointer' as CursorKind,
      arity: fixedArity(centerSig),
      paramsFactory: () => transformParams('dilate'),
      onFull: 'restart' as const
    },
    {
      id: 'reflect',
      defaultShortcut: '',
      label: '变换：反射',
      behavior: 'slots' as const,
      target: ObjType.TRANSFORM_IMAGE,
      signature: reflectSig,
      cursorIdle: 'crosshair' as CursorKind,
      cursorTarget: 'pointer' as CursorKind,
      arity: fixedArity(reflectSig),
      paramsFactory: () => transformParams('reflect'),
      onFull: 'restart' as const
    }
  ];
})();

/* ------------------------------------------------------------------ 汇总 */

/* ------------------------------------------------- 坐标系（2.11） */

/**
 * 点击插入的坐标系默认值：单位 1（数学单位 = 世界单位）、不旋转、无限延伸、显示网格。
 * 范围给 -10..10 只是有限模式的初值；用户可以在「显示 › 坐标系…」里改成自己需要的窗口。
 */
export const COORD_DEFAULTS = {
  unit: 1,
  rotation: 0,
  bounded: false,
  xMin: -10,
  xMax: 10,
  yMin: -10,
  yMax: 10,
  showGrid: true,
  gridStep: 1
} as const;

/**
 * 插入坐标系：与「新建参数」同一条零签名 freePoint 通路——点哪儿就把原点放哪儿。
 * 一个坐标系是文档里的普通对象，于是「多组坐标系」不需要任何额外机制，
 * 删掉一组也不会影响另一组。
 */
export const COORD: Tool = {
  id: 'coord',
  defaultShortcut: '',
  label: '坐标系',
  behavior: 'freePoint',
  target: ObjType.COORD_SYSTEM,
  signature: [],
  cursorIdle: 'crosshair',
  cursorTarget: 'crosshair',
  arity: null,
  paramsFactory: (input: ToolInput) =>
    input.hover === null
      ? null
      : { type: ObjType.COORD_SYSTEM, value: { origin: input.hover, ...COORD_DEFAULTS } },
  afterStatus: '已插入坐标系：在「显示 › 坐标系…」里调整范围与是否有限延伸',
  onFull: 'restart'
};

/* --------------------------------------------------------------- 参数（2.5） */

/**
 * 新建参数的默认四格（2.5 的「带最小值 / 最大值 / 步长」）。
 *
 * 为什么是这四个数：区间要宽到同时放得下「一个角度」与「一条边长」这两种最常见的用途，
 * 而 `-10..10` 是**不用改就能用**的那一个宽度（0..1 只放得下比值，0..360 会把长度单位挤成笑话）；
 * 值取 1 而不是 0，因为 0 落进区间正中、拖动滑块时看不出方向；步长 0.5 是「拖得动、也读得出」的那一档，
 * 想要连续的用户把它填 0（内核口径：0 = 无级，见 `parameterValue`）。小数位不在这里定，
 * 跟 `DOCS.decimals` 走，与 `measureParams` 同一条口径（#22 的追加字段）。
 */
export const PARAMETER_DEFAULTS = { value: 1, min: -10, max: 10, step: 0.5 } as const;

/**
 * 新建参数（2.5）。走 `freePoint` 通路而不是 `slots`：这条通路的语义就是「按下即构造」，
 * 而参数没有任何参数槽，为它开第四条通路（#70 的三条通路是照着「有没有落点」分的，不是照着对象种类分的）。
 * 空签名 ⇒ `canHost` 恒不成立（没有宿主槽可收），于是每次点击都在吸附后的落点留下一个参数对象。
 */
export const PARAMETER: Tool = {
  id: 'parameter',
  defaultShortcut: '',
  label: '新建参数',
  behavior: 'freePoint',
  target: ObjType.PARAMETER,
  signature: [],
  cursorIdle: 'crosshair',
  cursorTarget: 'crosshair',
  arity: null,
  paramsFactory: (input: ToolInput) => {
    const anchor = anchorFor(input);
    if (anchor === null) return null;
    return {
      type: ObjType.PARAMETER,
      value: { ...PARAMETER_DEFAULTS, decimals: clampDecimals(input.docs.decimals), anchor }
    };
  },
  afterStatus: '已新建参数：在右侧面板改它的值与区间',
  onFull: 'restart'
};

export const TOOLS: readonly Tool[] = [
  SELECT,
  HAND,
  POINT,
  ...LINEISH_TOOLS,
  MIDPOINT,
  INTERSECTION,
  ...THROUGH_TOOLS,
  PERP_FOOT,
  ANGLE_BISECTOR,
  CUT_LENGTH,
  EQUAL_ANGLE,
  SEGMENT_DIVIDE,
  ANGLE_DIVIDE,
  ...TRIANGLE_TOOLS,
  ...ADVANCED_TOOLS,
  ...CIRCLE_TOOLS,
  ...ARC_TOOLS,
  POLYGON,
  ...INTERIOR_TOOLS,
  ...MEASURE_TOOLS,
  ...MEASURE_EXTRA_TOOLS,
  ...ANGLE_MEASURES,
  PARAMETER,
  COORD,
  ...TRANSFORM_TOOLS
];

/** 轨迹：驱动者必须是路径上的点（这条能用槽位的 `requires` 表达），被追踪者必须依赖它（这条只有依赖图知道）。
 *  裁决：两条都不许在状态机里按工具 id 特判（#70）。前者由 `slotRejectReason` 判收，
 *  后者交给内核求值——`evaluate` 报 `locus_traced_independent`，退化对象由 `apply.ts` 原样报给外壳
 *  （画布上表现为「点了两下、状态栏告诉你为什么没画出来」）。区间与采样数属属性面板（4.1 第 5 条）。 */
const LOCUS_SIGNATURE: readonly Slot[] = [
  slot('point', '驱动点', { requires: 'onPath' }),
  slot('pointOrCircle', '被追踪对象')
];

export const LOCUS: Tool = {
  id: 'locus',
  defaultShortcut: '',
  label: '轨迹',
  behavior: 'slots',
  target: ObjType.LOCUS,
  signature: LOCUS_SIGNATURE,
  cursorIdle: 'crosshair',
  cursorTarget: 'pointer',
  arity: fixedArity(LOCUS_SIGNATURE),
  paramsFactory: () => ({
    type: ObjType.LOCUS,
    // 区间默认用宿主的整个定义域；无界宿主（射线/直线）会报 locus_domain_unbounded，
    // 显式区间属属性面板的编辑项（4.1 的第 5 条），不在画布工具里猜
    value: { sampleCount: 128, tMin: null, tMax: null }
  }),
  // 采样要走依赖图（每帧最多 2048 次虚拟求值），画布预览不做；给出空预览而不是近似曲线
  preview: () => [],
  onFull: 'restart'
};

export const ALL_TOOLS: readonly Tool[] = [...TOOLS, LOCUS];

export const TOOL_BY_ID: ReadonlyMap<string, Tool> = new Map(ALL_TOOLS.map((t) => [t.id, t]));

/** 4.6 的快捷键查表：空串不占位，未绑定的工具只能从菜单进 */
export const TOOL_BY_SHORTCUT: ReadonlyMap<string, Tool> = new Map(
  ALL_TOOLS.filter((t) => t.defaultShortcut !== '').map((t) => [t.defaultShortcut, t])
);

export function toolOrThrow(id: string): Tool {
  const t = TOOL_BY_ID.get(id);
  if (t === undefined) throw new Error(`未知工具：${id}`);
  return t;
}
