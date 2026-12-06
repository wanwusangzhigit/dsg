/**
 * 「新建作图题目」的题目模型与自动作图器。
 *
 * 用户用结构化条件描述一道题（圆 a 与 b 相切、线段 AB = CD、点 C 是 AB 的中点…），
 * 这里负责两件事：
 *
 * 1. **能尺规构造的条件就用构造关系固化成动态对象**。例如「C 是 AB 的中点」直接建
 *    `MIDPOINT`，「P 在圆 c 上」直接建 `POINT_ON_PATH`，「D 在过 C 且平行 AB 的线上」
 *    直接建平行线 + 路径点。这类条件在生成后拖动任意自由点仍然成立。
 * 2. **其余条件用数值求解**。圆与圆相切 / 相交 / 相离、定角等没有现成构造器的条件，
 *    交给一个带阻尼的最小二乘求解器，在自由点坐标与路径参数上迭代，得到一组满足条件的示例图。
 *
 * 两条路是叠加的：先按条件规划动态构造，再用求解器只处理剩下的条件；如果动态方案因为
 * 退化或矛盾解不出来，就退回「全部条件数值求解」再试一次。求解器只改自由点与路径参数，
 * 构造出来的点由内核实时重算，所以动态条件不会在优化过程中被破坏。
 */

import type { Page } from '../document/page';
import { ObjType } from '../core/objects/types';
import type { Params } from '../core/objects/params';
import type { Vec2 } from '../core/geometry/vec2';
import { add, cross, dist, dot, fromTo, len, mul, sub } from '../core/geometry/vec2';
import { clampParam, domainOf, paramOf } from '../core/geometry/path';
import { angleAtVertex } from '../core/geometry/measure';
import { circumcenter } from '../core/geometry/triangle';
import { boundsOf } from '../render/display';
import { fitTo, unionBox, type WorldBox } from '../render/viewport';

/* ------------------------------------------------------------------ 条件模型 */

export type ProblemKind =
  | 'circleTangent'
  | 'circleLineTangent'
  | 'circleIntersect'
  | 'circleSeparate'
  | 'equalLength'
  | 'fixedLength'
  | 'parallel'
  | 'perpendicular'
  | 'midpoint'
  | 'collinear'
  | 'pointOnSegment'
  | 'pointOnLine'
  | 'pointOnCircle'
  | 'pointInside'
  | 'concyclic'
  | 'equilateral'
  | 'equalAngle'
  | 'fixedAngle';

export type TangentMode = 'external' | 'internal';

/** 与圆相切的「线」可以是无限直线、线段或射线 */
export type LineKind = 'line' | 'segment' | 'ray';

/** 一条条件。`slots` 是用户填的原始名字，生成前由 `parseConditions` 统一校验 / 规范化 */
export interface ProblemCondition {
  readonly kind: ProblemKind;
  readonly slots: readonly string[];
  readonly tangent?: TangentMode;
  readonly lineKind?: LineKind;
  readonly degrees?: number;
}

export interface ProblemMeta {
  readonly label: string;
  readonly hint: string;
  /** 每个槽位的短标签，长度与 `slots` 相同 */
  readonly slotLabels: readonly string[];
  readonly slotHints: readonly string[];
  readonly defaults: readonly string[];
}

export const PROBLEM_META: Readonly<Record<ProblemKind, ProblemMeta>> = {
  circleTangent: {
    label: '两圆相切',
    hint: '两个圆内切或外切',
    slotLabels: ['圆', '圆'],
    slotHints: ['a', 'b'],
    defaults: ['a', 'b']
  },
  circleLineTangent: {
    label: '圆与线相切',
    hint: '圆 a 与直线 / 线段 / 射线 AB 相切',
    slotLabels: ['圆', '线'],
    slotHints: ['a', 'AB'],
    defaults: ['a', 'AB']
  },
  circleIntersect: {
    label: '两圆相交',
    hint: '两个圆有两个交点',
    slotLabels: ['圆', '圆'],
    slotHints: ['a', 'b'],
    defaults: ['a', 'b']
  },
  circleSeparate: {
    label: '两圆相离',
    hint: '两个圆没有公共点',
    slotLabels: ['圆', '圆'],
    slotHints: ['a', 'b'],
    defaults: ['a', 'b']
  },
  equalLength: {
    label: '线段等长',
    hint: '线段 AB 与线段 CD 一样长',
    slotLabels: ['线段', '线段'],
    slotHints: ['AB', 'CD'],
    defaults: ['AB', 'CD']
  },
  fixedLength: {
    label: '线段定长',
    hint: '线段 AB 的长度等于指定数值',
    slotLabels: ['线段', '长度'],
    slotHints: ['AB', '3'],
    defaults: ['AB', '3']
  },
  parallel: {
    label: '线段平行',
    hint: '线段 AB 平行于线段 CD',
    slotLabels: ['线段', '线段'],
    slotHints: ['AB', 'CD'],
    defaults: ['AB', 'CD']
  },
  perpendicular: {
    label: '线段垂直',
    hint: '线段 AB 垂直于线段 CD',
    slotLabels: ['线段', '线段'],
    slotHints: ['AB', 'CD'],
    defaults: ['AB', 'CD']
  },
  midpoint: {
    label: '中点',
    hint: '点 C 是线段 AB 的中点',
    slotLabels: ['中点', '端点', '端点'],
    slotHints: ['C', 'A', 'B'],
    defaults: ['C', 'A', 'B']
  },
  collinear: {
    label: '三点共线',
    hint: 'A、B、C 在同一条直线上',
    slotLabels: ['点', '点', '点'],
    slotHints: ['A', 'B', 'C'],
    defaults: ['A', 'B', 'C']
  },
  pointOnSegment: {
    label: '点在线段上',
    hint: '点 P 落在线段 AB 上',
    slotLabels: ['点', '端点', '端点'],
    slotHints: ['P', 'A', 'B'],
    defaults: ['P', 'A', 'B']
  },
  pointOnLine: {
    label: '点在直线上',
    hint: '点 P 落在直线 AB 上',
    slotLabels: ['点', '端点', '端点'],
    slotHints: ['P', 'A', 'B'],
    defaults: ['P', 'A', 'B']
  },
  pointOnCircle: {
    label: '点在圆上',
    hint: '点 P 落在圆 c 上',
    slotLabels: ['点', '圆'],
    slotHints: ['P', 'c'],
    defaults: ['P', 'a']
  },
  pointInside: {
    label: '点在三角形内',
    hint: '点 P 落在 △ABC 的内部',
    slotLabels: ['点', '顶点', '顶点', '顶点'],
    slotHints: ['P', 'A', 'B', 'C'],
    defaults: ['P', 'A', 'B', 'C']
  },
  concyclic: {
    label: '四点共圆',
    hint: 'A、B、C、D 共圆',
    slotLabels: ['点', '点', '点', '点'],
    slotHints: ['A', 'B', 'C', 'D'],
    defaults: ['A', 'B', 'C', 'D']
  },
  equilateral: {
    label: '正三角形',
    hint: '△ABC 是正三角形',
    slotLabels: ['顶点', '顶点', '顶点'],
    slotHints: ['A', 'B', 'C'],
    defaults: ['A', 'B', 'C']
  },
  equalAngle: {
    label: '两角相等',
    hint: '∠ABC 等于 ∠DEF',
    slotLabels: ['角', '角'],
    slotHints: ['ABC', 'DEF'],
    defaults: ['ABC', 'DEF']
  },
  fixedAngle: {
    label: '定角',
    hint: '∠ABC 等于指定角度',
    slotLabels: ['角', '角度'],
    slotHints: ['ABC', '60'],
    defaults: ['ABC', '60']
  }
};

export const PROBLEM_KIND_ORDER: readonly ProblemKind[] = [
  'circleTangent',
  'circleLineTangent',
  'circleIntersect',
  'circleSeparate',
  'equalLength',
  'fixedLength',
  'parallel',
  'perpendicular',
  'midpoint',
  'collinear',
  'pointOnSegment',
  'pointOnLine',
  'pointOnCircle',
  'pointInside',
  'concyclic',
  'equilateral',
  'equalAngle',
  'fixedAngle'
];

export interface ParseOutcome {
  readonly ok: boolean;
  readonly message: string;
  readonly conditions: readonly ProblemCondition[];
}

const POINT_NAME = /^[A-Z]$/;
const CIRCLE_NAME = /^[a-z]$/;
const SEGMENT_NAME = /^[A-Z]{2}$/;
const ANGLE_NAME = /^[A-Z]{3}$/;

function fail(message: string): ParseOutcome {
  return { ok: false, message, conditions: [] };
}

function parseSegment(text: string, where: string): { ok: boolean; message: string; points: [string, string] } {
  const value = text.trim().toUpperCase().replace(/\s+/g, '');
  if (!SEGMENT_NAME.test(value)) return { ok: false, message: `${where}要写成两个点，例如 AB`, points: ['', ''] };
  if (value[0] === value[1]) return { ok: false, message: `${where}的两个端点不能相同`, points: ['', ''] };
  return { ok: true, message: '', points: [value[0]!, value[1]!] };
}

function parseAngle(text: string, where: string): { ok: boolean; message: string; points: [string, string, string] } {
  const value = text.trim().toUpperCase().replace(/\s+/g, '');
  if (!ANGLE_NAME.test(value)) return { ok: false, message: `${where}要写成三个点，例如 ABC`, points: ['', '', ''] };
  if (new Set(value).size !== 3) return { ok: false, message: `${where}的三个点不能重合`, points: ['', '', ''] };
  return { ok: true, message: '', points: [value[0]!, value[1]!, value[2]!] };
}

function parsePoint(text: string, _where: string): string | null {
  const value = text.trim().toUpperCase().replace(/\s+/g, '');
  return POINT_NAME.test(value) ? value : null;
}

function parseCircle(text: string, _where: string): string | null {
  const value = text.trim().toLowerCase().replace(/\s+/g, '');
  return CIRCLE_NAME.test(value) ? value : null;
}

/**
 * 把表单里的原始字符串校验并规范化。名字的约定是**点用大写、圆用小写**：
 * 这样「圆 a 与 b 相切」和「线段 AB = CD」可以同时出现而不打架。
 */
export function parseConditions(input: readonly ProblemCondition[]): ParseOutcome {
  if (input.length === 0) return fail('至少要添加一个条件。');
  if (input.length > 12) return fail('条件最多 12 条，先删掉一些再生成。');
  const out: ProblemCondition[] = [];
  for (let i = 0; i < input.length; i++) {
    const one = input[i]!;
    const meta = PROBLEM_META[one.kind];
    const where = `第 ${i + 1} 条「${meta.label}」`;
    const slots = one.slots.map((s) => s.trim());
    if (slots.length !== meta.defaults.length) return fail(`${where}的字段数量不对。`);
    switch (one.kind) {
      case 'circleTangent':
      case 'circleIntersect':
      case 'circleSeparate': {
        const a = parseCircle(slots[0]!, where);
        const b = parseCircle(slots[1]!, where);
        if (a === null || b === null) return fail(`${where}的圆名要用小写字母，例如 a、b。`);
        if (a === b) return fail(`${where}需要两个不同的圆。`);
        out.push({ ...one, slots: [a, b] });
        break;
      }
      case 'circleLineTangent': {
        const circle = parseCircle(slots[0]!, where);
        if (circle === null) return fail(`${where}的圆名要用小写字母，例如 a。`);
        const line = parseSegment(slots[1]!, `${where}的线`);
        if (!line.ok) return fail(line.message);
        const lineKind = one.lineKind ?? 'line';
        if (lineKind !== 'line' && lineKind !== 'segment' && lineKind !== 'ray') {
          return fail(`${where}的线类型只能是直线 / 线段 / 射线。`);
        }
        out.push({ ...one, slots: [circle, `${line.points[0]}${line.points[1]}`], lineKind });
        break;
      }
      case 'equalLength':
      case 'parallel':
      case 'perpendicular': {
        const s1 = parseSegment(slots[0]!, `${where}的第一条线段`);
        if (!s1.ok) return fail(s1.message);
        const s2 = parseSegment(slots[1]!, `${where}的第二条线段`);
        if (!s2.ok) return fail(s2.message);
        out.push({ ...one, slots: [`${s1.points[0]}${s1.points[1]}`, `${s2.points[0]}${s2.points[1]}`] });
        break;
      }
      case 'fixedLength': {
        const seg = parseSegment(slots[0]!, `${where}的线段`);
        if (!seg.ok) return fail(seg.message);
        const value = Number(slots[1]);
        if (!Number.isFinite(value) || value <= 0 || value > 1000) {
          return fail(`${where}的长度要是大于 0 的数字。`);
        }
        out.push({ ...one, slots: [`${seg.points[0]}${seg.points[1]}`, String(value)] });
        break;
      }
      case 'equilateral': {
        const names = slots.map((s) => parsePoint(s, where));
        if (names.some((n) => n === null)) return fail(`${where}的顶点名要用单个大写字母。`);
        if (new Set(names).size !== 3) return fail(`${where}需要三个不同的顶点。`);
        out.push({ ...one, slots: names as string[] });
        break;
      }
      case 'pointInside': {
        const names = slots.map((s) => parsePoint(s, where));
        if (names.some((n) => n === null)) return fail(`${where}的点名要用单个大写字母。`);
        if (new Set(names).size !== 4) return fail(`${where}需要目标点和三个不同的顶点。`);
        out.push({ ...one, slots: names as string[] });
        break;
      }
      case 'midpoint':
      case 'pointOnSegment':
      case 'pointOnLine': {
        const p = parsePoint(slots[0]!, where);
        const a = parsePoint(slots[1]!, where);
        const b = parsePoint(slots[2]!, where);
        if (p === null || a === null || b === null) return fail(`${where}的点名要用单个大写字母，例如 A、B、C。`);
        if (a === b) return fail(`${where}的两个端点不能相同。`);
        if (p === a || p === b) return fail(`${where}的目标点不能与端点重合。`);
        out.push({ ...one, slots: [p, a, b] });
        break;
      }
      case 'collinear': {
        const a = parsePoint(slots[0]!, where);
        const b = parsePoint(slots[1]!, where);
        const c = parsePoint(slots[2]!, where);
        if (a === null || b === null || c === null) return fail(`${where}的点名要用单个大写字母。`);
        if (new Set([a, b, c]).size !== 3) return fail(`${where}需要三个不同的点。`);
        out.push({ ...one, slots: [a, b, c] });
        break;
      }
      case 'pointOnCircle': {
        const p = parsePoint(slots[0]!, where);
        const c = parseCircle(slots[1]!, where);
        if (p === null) return fail(`${where}的点名要用单个大写字母。`);
        if (c === null) return fail(`${where}的圆名要用小写字母。`);
        out.push({ ...one, slots: [p, c] });
        break;
      }
      case 'concyclic': {
        const names = slots.map((s) => parsePoint(s, where));
        if (names.some((n) => n === null)) return fail(`${where}的点名要用单个大写字母。`);
        if (new Set(names).size !== 4) return fail(`${where}需要四个不同的点。`);
        out.push({ ...one, slots: names as string[] });
        break;
      }
      case 'equalAngle': {
        const a1 = parseAngle(slots[0]!, `${where}的第一个角`);
        if (!a1.ok) return fail(a1.message);
        const a2 = parseAngle(slots[1]!, `${where}的第二个角`);
        if (!a2.ok) return fail(a2.message);
        out.push({ ...one, slots: [`${a1.points.join('')}`, `${a2.points.join('')}`] });
        break;
      }
      case 'fixedAngle': {
        const a = parseAngle(slots[0]!, `${where}的角`);
        if (!a.ok) return fail(a.message);
        const deg = Number(slots[1]);
        if (!Number.isFinite(deg) || deg <= 0 || deg >= 180) return fail(`${where}的角度要在 0° 与 180° 之间。`);
        out.push({ ...one, slots: [a.points.join(''), String(deg)], degrees: deg });
        break;
      }
      default:
        return fail(`${where}不是支持的条件类型。`);
    }
  }
  return { ok: true, message: '', conditions: out };
}

/* ------------------------------------------------------------------ 实体与布局 */

interface Entities {
  readonly points: Set<string>;
  readonly circles: Set<string>;
  /** 条件里出现过的线段：排序后的两个端点 -> 原始端点 */
  readonly segments: Map<string, [string, string]>;
  /** 条件里点名、需要画出来的直线 / 线段 / 射线（键含类型） */
  readonly lines: Map<string, { readonly a: string; readonly b: string; readonly kind: LineKind }>;
}

const segmentKey = (a: string, b: string): string => (a < b ? `${a}${b}` : `${b}${a}`);

function collectEntities(conditions: readonly ProblemCondition[]): Entities {
  const points = new Set<string>();
  const circles = new Set<string>();
  const segments = new Map<string, [string, string]>();
  const lines = new Map<string, { readonly a: string; readonly b: string; readonly kind: LineKind }>();
  const needSegment = (a: string, b: string): void => {
    points.add(a);
    points.add(b);
    segments.set(segmentKey(a, b), [a, b]);
  };
  for (const c of conditions) {
    switch (c.kind) {
      case 'circleTangent':
      case 'circleIntersect':
      case 'circleSeparate':
        circles.add(c.slots[0]!);
        circles.add(c.slots[1]!);
        break;
      case 'circleLineTangent': {
        circles.add(c.slots[0]!);
        const name = c.slots[1]!;
        const a = name[0]!;
        const b = name[1]!;
        points.add(a);
        points.add(b);
        lines.set(`${c.lineKind ?? 'line'}:${segmentKey(a, b)}`, { a, b, kind: c.lineKind ?? 'line' });
        break;
      }
      case 'equalLength':
      case 'parallel':
      case 'perpendicular': {
        const s1 = c.slots[0]!;
        const s2 = c.slots[1]!;
        needSegment(s1[0]!, s1[1]!);
        needSegment(s2[0]!, s2[1]!);
        break;
      }
      case 'fixedLength': {
        const s = c.slots[0]!;
        needSegment(s[0]!, s[1]!);
        break;
      }
      case 'equilateral': {
        for (const p of c.slots) points.add(p);
        needSegment(c.slots[0]!, c.slots[1]!);
        needSegment(c.slots[1]!, c.slots[2]!);
        needSegment(c.slots[2]!, c.slots[0]!);
        break;
      }
      case 'pointInside': {
        points.add(c.slots[0]!);
        for (let i = 1; i < 4; i++) points.add(c.slots[i]!);
        needSegment(c.slots[1]!, c.slots[2]!);
        needSegment(c.slots[2]!, c.slots[3]!);
        needSegment(c.slots[3]!, c.slots[1]!);
        break;
      }
      case 'midpoint':
      case 'pointOnSegment':
      case 'pointOnLine':
        points.add(c.slots[0]!);
        needSegment(c.slots[1]!, c.slots[2]!);
        break;
      case 'collinear':
        for (const p of c.slots) points.add(p);
        break;
      case 'pointOnCircle':
        points.add(c.slots[0]!);
        circles.add(c.slots[1]!);
        break;
      case 'concyclic':
        for (const p of c.slots) points.add(p);
        break;
      case 'equalAngle':
        for (const angle of c.slots) for (const p of angle) points.add(p);
        break;
      case 'fixedAngle':
        for (const p of c.slots[0]!) points.add(p);
        break;
      default:
        break;
    }
  }
  return { points, circles, segments, lines };
}

/**
 * 初始布局：条件里没写坐标，先摆成一个整齐的点阵，再由求解器修正。
 *
 * 有圆时把点阵整体抬到圆的上方：圆的半径通常 1.5 左右，点阵从 y=2.2 起排，
 * 于是「线段等长」「平行」这类条件生成的线段不会横穿两个圆，画面更像一道干净的题。
 */
function layoutPoints(names: readonly string[], hasCircles: boolean): Map<string, Vec2> {
  const out = new Map<string, Vec2>();
  const n = names.length;
  const cols = Math.max(1, Math.ceil(Math.sqrt(n)));
  const rows = Math.max(1, Math.ceil(n / cols));
  const sx = 3.8;
  const sy = 2.4;
  const originY = hasCircles ? 2.2 + (rows - 1) * sy : ((rows - 1) * sy) / 2;
  names.forEach((name, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    out.set(name, {
      x: (col - (cols - 1) / 2) * sx,
      y: originY - row * sy
    });
  });
  return out;
}

interface CircleLayout {
  readonly center: Vec2;
  readonly r: number;
}

function layoutCircles(names: readonly string[], conditions: readonly ProblemCondition[]): Map<string, CircleLayout> {
  const out = new Map<string, CircleLayout>();
  const n = names.length;
  const hasText = (kind: ProblemKind, a: string, b: string): boolean =>
    conditions.some((c) => c.kind === kind && c.slots[0] === a && c.slots[1] === b);
  names.forEach((name, i) => {
    let x = (i - (n - 1) / 2) * 3.6;
    let r = 1.5;
    if (n === 2) {
      const other = names[1 - i]!;
      if (hasText('circleTangent', name, other)) {
        x = i === 0 ? -1.5 : 1.5;
        r = 1.5;
      } else if (hasText('circleIntersect', name, other)) {
        x = i === 0 ? -1.2 : 1.2;
        r = 1.5;
      } else if (hasText('circleSeparate', name, other)) {
        x = i === 0 ? -2.4 : 2.4;
        r = 1.5;
      }
    }
    out.set(name, { center: { x, y: 0 }, r });
  });
  return out;
}

/* ------------------------------------------------------------------ 动态构造规划 */

type PointDef =
  | { readonly kind: 'midpoint'; readonly a: string; readonly b: string }
  | { readonly kind: 'onLine'; readonly a: string; readonly b: string }
  | { readonly kind: 'onSegment'; readonly a: string; readonly b: string }
  | { readonly kind: 'onCircle'; readonly circle: string }
  | { readonly kind: 'circumcircle'; readonly a: string; readonly b: string; readonly c: string }
  | { readonly kind: 'cut'; readonly a: string; readonly b: string; readonly anchor: string; readonly dir: string }
  | { readonly kind: 'parallel'; readonly a: string; readonly b: string; readonly anchor: string }
  | { readonly kind: 'perpendicular'; readonly a: string; readonly b: string; readonly anchor: string }
  | { readonly kind: 'equalAngle'; readonly a: string; readonly b: string; readonly c: string; readonly d: string; readonly e: string };

interface Definition {
  readonly def: PointDef;
  readonly condition: number;
}

function depsOf(def: PointDef): string[] {
  switch (def.kind) {
    case 'midpoint':
    case 'onLine':
    case 'onSegment':
      return [def.a, def.b];
    case 'onCircle':
      return [];
    case 'circumcircle':
      return [def.a, def.b, def.c];
    case 'cut':
      return [def.a, def.b, def.anchor];
    case 'parallel':
    case 'perpendicular':
      return [def.a, def.b, def.anchor];
    case 'equalAngle':
      return [def.a, def.b, def.c, def.d, def.e];
  }
}

/** 从一条条件里挑出「可以固化成构造」的那个点；做不到就返回 null */
function candidate(cond: ProblemCondition, conditionIndex: number, auxSeed: { n: number }): { target: string; definition: Definition } | null {
  switch (cond.kind) {
    case 'midpoint':
    case 'pointOnSegment':
    case 'pointOnLine': {
      const [target, a, b] = cond.slots;
      if (target === undefined || a === undefined || b === undefined) return null;
      const kind = cond.kind === 'midpoint' ? 'midpoint' : cond.kind === 'pointOnSegment' ? 'onSegment' : 'onLine';
      return { target, definition: { def: { kind, a, b }, condition: conditionIndex } };
    }
    case 'collinear': {
      const [a, b, target] = cond.slots;
      if (a === undefined || b === undefined || target === undefined) return null;
      return { target, definition: { def: { kind: 'onLine', a, b }, condition: conditionIndex } };
    }
    case 'pointOnCircle': {
      const [target, circle] = cond.slots;
      if (target === undefined || circle === undefined) return null;
      return { target, definition: { def: { kind: 'onCircle', circle }, condition: conditionIndex } };
    }
    case 'concyclic': {
      const [a, b, c, target] = cond.slots;
      if (a === undefined || b === undefined || c === undefined || target === undefined) return null;
      return { target, definition: { def: { kind: 'circumcircle', a, b, c }, condition: conditionIndex } };
    }
    case 'equalLength':
    case 'parallel':
    case 'perpendicular': {
      const s1 = cond.slots[0]!;
      const s2 = cond.slots[1]!;
      const first = [s1[0]!, s1[1]!];
      const second = [s2[0]!, s2[1]!];
      const target = !first.includes(second[1]!) ? second[1]! : !first.includes(second[0]!) ? second[0]! : null;
      if (target === null) return null;
      const anchor = second[0] === target ? second[1]! : second[0]!;
      if (cond.kind === 'equalLength') {
        const dir = `@dir${auxSeed.n++}`;
        return { target, definition: { def: { kind: 'cut', a: first[0]!, b: first[1]!, anchor, dir }, condition: conditionIndex } };
      }
      const kind = cond.kind;
      return { target, definition: { def: { kind, a: first[0]!, b: first[1]!, anchor }, condition: conditionIndex } };
    }
    case 'equalAngle': {
      const a1 = cond.slots[0]!;
      const a2 = cond.slots[1]!;
      const first = [a1[0]!, a1[1]!, a1[2]!];
      const second = [a2[0]!, a2[1]!, a2[2]!];
      const target = second[2]!;
      if (first.includes(target)) return null;
      const [d, e] = [second[0]!, second[1]!];
      return { target, definition: { def: { kind: 'equalAngle', a: first[0]!, b: first[1]!, c: first[2]!, d, e }, condition: conditionIndex } };
    }
    default:
      return null;
  }
}

function planDynamic(conditions: readonly ProblemCondition[]): Map<string, Definition> {
  const defs = new Map<string, Definition>();
  const auxSeed = { n: 0 };
  conditions.forEach((cond, index) => {
    const found = candidate(cond, index, auxSeed);
    if (found === null) return;
    if (defs.has(found.target)) return;
    if (depsOf(found.definition.def).includes(found.target)) return;
    defs.set(found.target, found.definition);
  });
  // 构造关系必须无环。真出现环（例如 C 是 AB 中点、A 又是 CD 中点…）就把环上的定义全部退回自由点，
  // 这几条条件随后走数值求解，而不是让递归创建点卡死。
  for (let guard = 0; guard < defs.size + 2; guard++) {
    const cycle = findCycle(defs);
    if (cycle.length === 0) break;
    for (const name of cycle) defs.delete(name);
  }
  return defs;
}

function findCycle(defs: ReadonlyMap<string, Definition>): string[] {
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const visit = (name: string): string[] => {
    const s = state.get(name) ?? 0;
    if (s === 1) return [...stack.slice(stack.indexOf(name)), name];
    if (s === 2) return [];
    state.set(name, 1);
    stack.push(name);
    const one = defs.get(name);
    if (one !== undefined) {
      for (const dep of depsOf(one.def)) {
        if (dep === name) {
          state.set(name, 2);
          stack.pop();
          return [name, name];
        }
        const hit = visit(dep);
        if (hit.length > 0) return hit;
      }
    }
    stack.pop();
    state.set(name, 2);
    return [];
  };
  for (const name of defs.keys()) {
    const hit = visit(name);
    if (hit.length > 0) return hit.slice(0, -1);
  }
  return [];
}

/* ------------------------------------------------------------------ 页面装配 */

interface Variable {
  readonly get: () => number;
  readonly set: (value: number) => void;
  /** 正则项把变量拉回初始值，避免欠定系统把图形推到很远 */
  readonly initial: number;
  readonly weight: number;
}

interface Build {
  readonly page: Page;
  readonly dynamicByCondition: readonly boolean[];
  readonly variables: Variable[];
  readonly allIds: number[];
  readonly segments: Map<string, number>;
  readonly circles: Map<string, number>;
  readonly points: Map<string, number>;
  readonly freePointIds: readonly number[];
  readonly auxPairs: [number, number][];
  readonly conditionResidual: (index: number) => number[];
}

const STYLE = {
  point: 0x2f6fd0ff,
  line: 0x3b424bff,
  circle: 0x2f6fd0ff
} as const;

function addObj(page: Page, params: Params, parents: readonly number[] = []): number | null {
  const r = page.add(params, parents);
  return r.ok ? r.id : null;
}

function freePoint(page: Page, p: Vec2): number | null {
  return addObj(page, { type: ObjType.FREE_POINT, value: { x: p.x, y: p.y } } as Params);
}

function hidden(page: Page, id: number): void {
  page.setVisible([id], false);
  // 只隐藏不清理标签的话，对象列表里会出现一堆同名辅助点（自动标签 A、B…），
  // 和题目里真正的点撞名。辅助对象一律清空标签。
  page.setLabel(id, '');
  page.setLabelVisible(id, false);
}

function stylePoint(page: Page, id: number, label: string): void {
  page.setStyle(id, { strokeColor: STYLE.point, fillColor: STYLE.point, pointSize: 3.6, lineWidth: 1 });
  if (label.length > 0) {
    page.setLabel(id, label);
    page.setLabelVisible(id, true);
  } else {
    page.setLabelVisible(id, false);
  }
}

function styleLine(page: Page, id: number): void {
  page.setStyle(id, { strokeColor: STYLE.line, fillColor: STYLE.line, lineWidth: 1.6, pointSize: 2 });
  page.setLabelVisible(id, false);
}

function styleCircle(page: Page, id: number, label: string): void {
  page.setStyle(id, { strokeColor: STYLE.circle, fillColor: 0x2f6fd000, lineWidth: 1.6, pointSize: 2 });
  if (label.length > 0) {
    page.setLabel(id, label);
    page.setLabelVisible(id, true);
  } else {
    page.setLabelVisible(id, false);
  }
}

/**
 * 把规划好的对象真正建进页面。所有辅助对象（方向点、隐线、隐射线、辅助圆）都隐藏，
 * 只留下题目里点名的点、线段、圆和构造出的目标点。
 */
function build(page: Page, conds: readonly ProblemCondition[], entities: Entities, defs: ReadonlyMap<string, Definition>, defsEnabled: boolean): Build {
  const points = new Map<string, number>();
  const segments = new Map<string, number>();
  const visibleLines = new Map<string, number>();
  const circles = new Map<string, number>();
  const hiddenLines = new Map<string, number>();
  const hiddenRays = new Map<string, number>();
  const hiddenCircles = new Map<string, number>();
  const variables: Variable[] = [];
  const allIds: number[] = [];
  const freePointIds: number[] = [];
  const auxPairs: [number, number][] = [];
  const layout = layoutPoints([...entities.points].sort(), entities.circles.size > 0);
  const circleLayout = layoutCircles([...entities.circles].sort(), conds);
  const visiting = new Set<string>();
  const dynamicPoints = new Set<string>();
  const dynamicByCondition = conds.map(() => false);
  const circleCenters = new Map<string, number>();

  const note = (id: number): number => {
    allIds.push(id);
    return id;
  };

  const pointGeom = (name: string): Vec2 | null => {
    const id = points.get(name);
    if (id === undefined) return null;
    const g = page.scene.geometryOf(id);
    return g !== null && g.kind === 'point' ? g.p : null;
  };

  const addFreeVariable = (id: number, initial: Vec2, weight = 0.004): void => {
    // 一个自由点占两个标量变量。写回时两点一起写，避免只写 x 的中间态让依赖对象反复报错。
    variables.push({
      get: () => {
        const g = page.scene.geometryOf(id);
        return g !== null && g.kind === 'point' ? g.p.x : initial.x;
      },
      set: (value) => {
        const g = page.scene.geometryOf(id);
        if (g === null || g.kind !== 'point') return;
        page.scene.replaceParams(id, { type: ObjType.FREE_POINT, value: { x: value, y: g.p.y } } as Params);
      },
      initial: initial.x,
      weight
    });
    variables.push({
      get: () => {
        const g = page.scene.geometryOf(id);
        return g !== null && g.kind === 'point' ? g.p.y : initial.y;
      },
      set: (value) => {
        const g = page.scene.geometryOf(id);
        if (g === null || g.kind !== 'point') return;
        page.scene.replaceParams(id, { type: ObjType.FREE_POINT, value: { x: g.p.x, y: value } } as Params);
      },
      initial: initial.y,
      weight
    });
  };

  const addPathVariable = (id: number, parentId: number, initialT: number): void => {
    variables.push({
      get: () => {
        const node = page.scene.node(id);
        const value = node?.params.value;
        return node !== undefined && value !== null && typeof value === 'object' && 't' in value ? Number(value.t) : initialT;
      },
      set: (value) => {
        const parent = page.scene.geometryOf(parentId);
        const domain = parent === null ? null : domainOf(parent);
        const t = domain === null ? value : clampParam(parent!, value);
        page.scene.replaceParams(id, { type: ObjType.POINT_ON_PATH, value: { t } } as Params);
      },
      initial: initialT,
      weight: 0.002
    });
  };

  const ensurePoint = (name: string): number | null => {
    const made = points.get(name);
    if (made !== undefined) return made;
    const alone = layout.get(name) ?? { x: 0, y: 0 };
    if (visiting.has(name)) {
      // 规划阶段已经拆环；这里只是防御性兜底，退回自由点而不是无限递归
      const id = noteFree(name, alone);
      return id;
    }
    visiting.add(name);
    const one = defsEnabled ? defs.get(name) : undefined;
    let id: number | null = null;
    if (one === undefined) {
      id = noteFree(name, alone);
    } else {
      id = buildDerived(name, one.def, alone);
      if (id !== null) {
        dynamicPoints.add(name);
        dynamicByCondition[one.condition] = true;
      }
    }
    visiting.delete(name);
    if (id === null) {
      const fallback = noteFree(name, alone);
      return fallback;
    }
    points.set(name, id);
    const node = page.scene.node(id);
    if (node !== undefined) stylePoint(page, id, name);
    return id;
  };

  const noteFree = (name: string, at: Vec2): number => {
    const id = freePoint(page, at);
    if (id === null) throw new Error(`无法创建点 ${name}`);
    note(id);
    addFreeVariable(id, at);
    freePointIds.push(id);
    points.set(name, id);
    stylePoint(page, id, name);
    return id;
  };

  const ensureSegment = (a: string, b: string, visible = true): number | null => {
    const key = segmentKey(a, b);
    const made = segments.get(key);
    if (made !== undefined) {
      if (visible) page.setVisible([made], true);
      return made;
    }
    const ia = ensurePoint(a);
    const ib = ensurePoint(b);
    if (ia === null || ib === null) return null;
    const id = addObj(page, { type: ObjType.SEGMENT, value: {} } as Params, [ia, ib]);
    if (id === null) return null;
    note(id);
    segments.set(key, id);
    styleLine(page, id);
    if (visible) page.setVisible([id], true);
    else hidden(page, id);
    return id;
  };

  const ensureLine = (a: string, b: string): number | null => {
    const key = segmentKey(a, b);
    const made = hiddenLines.get(key);
    if (made !== undefined) return made;
    const ia = ensurePoint(a);
    const ib = ensurePoint(b);
    if (ia === null || ib === null) return null;
    const id = addObj(page, { type: ObjType.LINE, value: {} } as Params, [ia, ib]);
    if (id === null) return null;
    note(id);
    hiddenLines.set(key, id);
    hidden(page, id);
    return id;
  };

  /** 条件里点名的线：直线 / 线段 / 射线都要画出来，线段复用 ensureSegment 的缓存 */
  const ensureVisiblePath = (a: string, b: string, kind: LineKind): number | null => {
    const key = `${kind}:${segmentKey(a, b)}`;
    const made = visibleLines.get(key);
    if (made !== undefined) return made;
    if (kind === 'segment') {
      const id = ensureSegment(a, b, true);
      if (id !== null) visibleLines.set(key, id);
      return id;
    }
    const ia = ensurePoint(a);
    const ib = ensurePoint(b);
    if (ia === null || ib === null) return null;
    const type = kind === 'line' ? ObjType.LINE : ObjType.RAY;
    const id = addObj(page, { type, value: {} } as Params, [ia, ib]);
    if (id === null) return null;
    note(id);
    visibleLines.set(key, id);
    styleLine(page, id);
    page.setVisible([id], true);
    return id;
  };

  const ensureRay = (a: string, bId: number, key: string): number | null => {
    const made = hiddenRays.get(key);
    if (made !== undefined) return made;
    const ia = ensurePoint(a);
    if (ia === null) return null;
    const id = addObj(page, { type: ObjType.RAY, value: {} } as Params, [ia, bId]);
    if (id === null) return null;
    note(id);
    hiddenRays.set(key, id);
    hidden(page, id);
    auxPairs.push([ia, bId]);
    return id;
  };

  const circleNames = [...entities.circles].sort();
  const ensureCircle = (name: string): number | null => {
    const made = circles.get(name);
    if (made !== undefined) return made;
    const spec = circleLayout.get(name) ?? { center: { x: 0, y: 0 }, r: 1.5 };
    const centerId = freePoint(page, spec.center);
    if (centerId === null) return null;
    note(centerId);
    const centerLabel = circleNames.length > 1 ? `O${circleNames.indexOf(name) + 1}` : 'O';
    stylePoint(page, centerId, centerLabel);
    // 圆心是自由点，也参与求解
    addFreeVariable(centerId, spec.center);
    freePointIds.push(centerId);
    circleCenters.set(name, centerId);
    const radiusAt = { x: spec.center.x + spec.r, y: spec.center.y };
    const radiusId = freePoint(page, radiusAt);
    if (radiusId === null) return null;
    note(radiusId);
    hidden(page, radiusId);
    addFreeVariable(radiusId, radiusAt);
    freePointIds.push(radiusId);
    const circleId = addObj(page, { type: ObjType.CIRCLE_CP, value: {} } as Params, [centerId, radiusId]);
    if (circleId === null) return null;
    note(circleId);
    styleCircle(page, circleId, name);
    circles.set(name, circleId);
    return circleId;
  };

  const pathT = (parentId: number, target: Vec2, fallback = 0.5): number => {
    const g = page.scene.geometryOf(parentId);
    if (g === null) return fallback;
    const r = paramOf(g, target);
    return r.ok ? clampParam(g, r.value) : fallback;
  };

  const pointOnPath = (parentId: number, target: Vec2, hiddenPath: boolean): number | null => {
    const t = pathT(parentId, target);
    const id = addObj(page, { type: ObjType.POINT_ON_PATH, value: { t } } as Params, [parentId]);
    if (id === null) return null;
    note(id);
    if (hiddenPath) hidden(page, id);
    addPathVariable(id, parentId, t);
    return id;
  };

  const buildDerived = (name: string, def: PointDef, target: Vec2): number | null => {
    switch (def.kind) {
      case 'midpoint': {
        const seg = ensureSegment(def.a, def.b, true);
        if (seg === null) return null;
        const id = addObj(page, { type: ObjType.MIDPOINT, value: {} } as Params, [seg]);
        if (id === null) return null;
        note(id);
        stylePoint(page, id, name);
        return id;
      }
      case 'onSegment':
      case 'onLine': {
        const parent = def.kind === 'onSegment' ? ensureSegment(def.a, def.b, true) : ensureLine(def.a, def.b);
        if (parent === null) return null;
        const id = pointOnPath(parent, target, false);
        if (id !== null) stylePoint(page, id, name);
        return id;
      }
      case 'onCircle': {
        const circle = ensureCircle(def.circle);
        if (circle === null) return null;
        const id = pointOnPath(circle, target, false);
        if (id !== null) stylePoint(page, id, name);
        return id;
      }
      case 'circumcircle': {
        const ia = ensurePoint(def.a);
        const ib = ensurePoint(def.b);
        const ic = ensurePoint(def.c);
        if (ia === null || ib === null || ic === null) return null;
        const key = `${def.a}${def.b}${def.c}`;
        let circle = hiddenCircles.get(key);
        if (circle === undefined) {
          const made = addObj(page, { type: ObjType.CIRCUMCIRCLE, value: {} } as Params, [ia, ib, ic]);
          if (made === null) return null;
          note(made);
          circle = made;
          hiddenCircles.set(key, made);
          // 共圆辅助圆保留可见：它本身就是这道题的图形
          styleCircle(page, made, '');
          page.setVisible([made], true);
        }
        const id = pointOnPath(circle, target, false);
        if (id !== null) stylePoint(page, id, name);
        return id;
      }
      case 'cut': {
        // 方向点取在目标点方向，再让 CUT_POINT 用 AB 的长度截取。方向点属自由变量，
        // 其他条件需要时求解器可以转动它；目标点本身严格满足 |anchor-target| = |AB|。
        const ia = ensurePoint(def.a);
        const ib = ensurePoint(def.b);
        const anchor = ensurePoint(def.anchor);
        if (ia === null || ib === null || anchor === null) return null;
        const ap = pointGeom(def.anchor);
        if (ap === null) return null;
        const dir = target.x === ap.x && target.y === ap.y ? { x: ap.x + 1.4, y: ap.y + 0.9 } : { x: target.x, y: target.y };
        const dirId = freePoint(page, dir);
        if (dirId === null) return null;
        note(dirId);
        hidden(page, dirId);
        addFreeVariable(dirId, dir, 0.02);
        freePointIds.push(dirId);
        const ray = ensureRay(def.anchor, dirId, `cut:${def.anchor}:${def.dir}`);
        if (ray === null) return null;
        const seg = ensureSegment(def.a, def.b, true);
        if (seg === null) return null;
        const id = addObj(page, { type: ObjType.CUT_POINT, value: {} } as Params, [ray, seg]);
        if (id === null) return null;
        note(id);
        stylePoint(page, id, name);
        return id;
      }
      case 'parallel':
      case 'perpendicular': {
        const ia = ensurePoint(def.a);
        const ib = ensurePoint(def.b);
        const anchor = ensurePoint(def.anchor);
        if (ia === null || ib === null || anchor === null) return null;
        const ab = ensureSegment(def.a, def.b, true);
        if (ab === null) return null;
        const key = `${def.kind}:${def.a}${def.b}:${def.anchor}`;
        let line = hiddenLines.get(key);
        if (line === undefined) {
          const type = def.kind === 'parallel' ? ObjType.PARALLEL : ObjType.PERPENDICULAR;
          const made = addObj(page, { type, value: {} } as Params, [anchor, ab]);
          if (made === null) return null;
          note(made);
          line = made;
          hiddenLines.set(key, made);
          hidden(page, made);
        }
        const id = pointOnPath(line, target, false);
        if (id !== null) stylePoint(page, id, name);
        return id;
      }
      case 'equalAngle': {
        const ia = ensurePoint(def.a);
        const ib = ensurePoint(def.b);
        const ic = ensurePoint(def.c);
        const id_ = ensurePoint(def.d);
        const ie = ensurePoint(def.e);
        if (ia === null || ib === null || ic === null || id_ === null || ie === null) return null;
        const base = ensureRay(def.e, id_, `angle-base:${def.e}:${def.d}`);
        if (base === null) return null;
        const ray = addObj(page, { type: ObjType.EQUAL_ANGLE_RAY, value: { branch: 0 } } as Params, [ia, ib, ic, base]);
        if (ray === null) return null;
        note(ray);
        hidden(page, ray);
        const id = pointOnPath(ray, target, false);
        if (id !== null) stylePoint(page, id, name);
        return id;
      }
    }
  };

  // 1) 命名圆先生成：点可能在圆上，圆心 / 半径点同时成为自由变量
  for (const name of [...entities.circles].sort()) ensureCircle(name);
  // 2) 题目里的点（含动态构造点）
  for (const name of [...entities.points].sort()) ensurePoint(name);
  // 3) 条件里点名的线段一律可见
  for (const [, [a, b]] of entities.segments) ensureSegment(a, b, true);
  // 3b) 相切条件点名的直线 / 线段 / 射线也画出来
  for (const [, spec] of entities.lines) ensureVisiblePath(spec.a, spec.b, spec.kind);

  /* ---------------- 条件残差 ---------------- */

  const geometryOf = (id: number | undefined): ReturnType<Page['scene']['geometryOf']> =>
    id === undefined ? null : page.scene.geometryOf(id);

  const pointOf = (name: string): Vec2 | null => pointGeom(name);
  const segmentOf = (a: string, b: string) => {
    const g = geometryOf(segments.get(segmentKey(a, b)));
    return g !== null && (g.kind === 'segment' || g.kind === 'line' || g.kind === 'ray' || g.kind === 'vector') ? g : null;
  };
  const circleOf = (name: string) => {
    const g = geometryOf(circles.get(name));
    return g !== null && g.kind === 'circle' ? g : null;
  };

  const residual = (index: number): number[] => {
    const c = conds[index]!;
    const big = 4;
    switch (c.kind) {
      case 'circleTangent': {
        const c1 = circleOf(c.slots[0]!);
        const c2 = circleOf(c.slots[1]!);
        if (c1 === null || c2 === null) return [big];
        const d = dist(c1.center, c2.center);
        const target = c.tangent === 'internal' ? Math.abs(c1.r - c2.r) : c1.r + c2.r;
        return [(d - target) / 4];
      }
      case 'circleLineTangent': {
        const circle = circleOf(c.slots[0]!);
        const name = c.slots[1]!;
        const a = pointOf(name[0]!);
        const b = pointOf(name[1]!);
        if (circle === null || a === null || b === null) return [big, big];
        const d = fromTo(a, b);
        const n = len(d);
        if (n === 0) return [big, big];
        const rel = sub(circle.center, a);
        // 圆心到无限直线的距离 = 半径；切点 = A + t·AB
        const distance = Math.abs(cross(d, rel)) / n;
        const t = dot(rel, d) / (n * n);
        const out = [(distance - circle.r) / 4];
        const kind = c.lineKind ?? 'line';
        // 线段要求切点落在 [0,1]，射线要求落在 [0,∞)；留一点余量避免切在端点上
        const slack =
          kind === 'segment' ? Math.max(0, 0.02 - t, t - 0.98) : kind === 'ray' ? Math.max(0, 0.05 - t) : 0;
        if (slack > 0) out.push((slack * n) / 4);
        return out;
      }
      case 'circleIntersect': {
        const c1 = circleOf(c.slots[0]!);
        const c2 = circleOf(c.slots[1]!);
        if (c1 === null || c2 === null) return [big];
        return [(dist(c1.center, c2.center) - Math.max(c1.r, c2.r)) / 4];
      }
      case 'circleSeparate': {
        const c1 = circleOf(c.slots[0]!);
        const c2 = circleOf(c.slots[1]!);
        if (c1 === null || c2 === null) return [big];
        return [(dist(c1.center, c2.center) - (c1.r + c2.r + 0.9)) / 4];
      }
      case 'equalLength': {
        const s1 = segmentOf(c.slots[0]![0]!, c.slots[0]![1]!);
        const s2 = segmentOf(c.slots[1]![0]!, c.slots[1]![1]!);
        if (s1 === null || s2 === null) return [big];
        return [(dist(s1.a, s1.b) - dist(s2.a, s2.b)) / 4];
      }
      case 'fixedLength': {
        const a = pointOf(c.slots[0]![0]!);
        const b = pointOf(c.slots[0]![1]!);
        if (a === null || b === null) return [big];
        return [(dist(a, b) - Number(c.slots[1])) / 4];
      }
      case 'parallel': {
        const s1 = segmentOf(c.slots[0]![0]!, c.slots[0]![1]!);
        const s2 = segmentOf(c.slots[1]![0]!, c.slots[1]![1]!);
        if (s1 === null || s2 === null) return [big];
        const d1 = fromTo(s1.a, s1.b);
        const d2 = fromTo(s2.a, s2.b);
        const n = len(d1) * len(d2);
        return [n === 0 ? big : Math.abs(cross(d1, d2)) / n];
      }
      case 'perpendicular': {
        const s1 = segmentOf(c.slots[0]![0]!, c.slots[0]![1]!);
        const s2 = segmentOf(c.slots[1]![0]!, c.slots[1]![1]!);
        if (s1 === null || s2 === null) return [big];
        const d1 = fromTo(s1.a, s1.b);
        const d2 = fromTo(s2.a, s2.b);
        const n = len(d1) * len(d2);
        return [n === 0 ? big : Math.abs(dot(d1, d2)) / n];
      }
      case 'midpoint': {
        const p = pointOf(c.slots[0]!);
        const a = pointOf(c.slots[1]!);
        const b = pointOf(c.slots[2]!);
        if (p === null || a === null || b === null) return [big, big];
        return [(p.x - (a.x + b.x) / 2) / 4, (p.y - (a.y + b.y) / 2) / 4];
      }
      case 'collinear': {
        const a = pointOf(c.slots[0]!);
        const b = pointOf(c.slots[1]!);
        const p = pointOf(c.slots[2]!);
        if (a === null || b === null || p === null) return [big];
        const ab = fromTo(a, b);
        const ap = fromTo(a, p);
        const n = len(ab) * len(ap);
        return [n === 0 ? big : Math.abs(cross(ab, ap)) / n];
      }
      case 'pointOnSegment':
      case 'pointOnLine': {
        const p = pointOf(c.slots[0]!);
        const a = pointOf(c.slots[1]!);
        const b = pointOf(c.slots[2]!);
        if (p === null || a === null || b === null) return [big];
        const ab = fromTo(a, b);
        const n = len(ab);
        if (n === 0) return [big];
        const t = dot(sub(p, a), ab) / (n * n);
        const clamped = c.kind === 'pointOnSegment' ? Math.min(1, Math.max(0, t)) : t;
        const q = add(a, mul(ab, clamped));
        return [dist(p, q) / 4];
      }
      case 'pointOnCircle': {
        const p = pointOf(c.slots[0]!);
        const circle = circleOf(c.slots[1]!);
        if (p === null || circle === null) return [big];
        return [Math.abs(dist(p, circle.center) - circle.r) / 4];
      }
      case 'equilateral': {
        const a = pointOf(c.slots[0]!);
        const b = pointOf(c.slots[1]!);
        const d = pointOf(c.slots[2]!);
        if (a === null || b === null || d === null) return [big, big];
        return [(dist(a, b) - dist(b, d)) / 4, (dist(b, d) - dist(d, a)) / 4];
      }
      case 'pointInside': {
        const p = pointOf(c.slots[0]!);
        const a = pointOf(c.slots[1]!);
        const b = pointOf(c.slots[2]!);
        const d = pointOf(c.slots[3]!);
        if (p === null || a === null || b === null || d === null) return [big, big, big];
        const denom = cross(sub(b, a), sub(d, a));
        if (Math.abs(denom) < 1e-9) return [big, big, big];
        const la = cross(sub(b, p), sub(d, p)) / denom;
        const lb = cross(sub(d, p), sub(a, p)) / denom;
        const lc = cross(sub(a, p), sub(b, p)) / denom;
        // 留 3% 的余量，避免求解器把 P 恰好放在边界上
        return [Math.max(0, 0.03 - la) * 2, Math.max(0, 0.03 - lb) * 2, Math.max(0, 0.03 - lc) * 2];
      }
      case 'concyclic': {
        const [a, b, c0, d] = c.slots;
        const pa = pointOf(a!);
        const pb = pointOf(b!);
        const pc = pointOf(c0!);
        const pd = pointOf(d!);
        if (pa === null || pb === null || pc === null || pd === null) return [big];
        const o = circumcenter(pa, pb, pc);
        if (!o.ok) return [big];
        return [Math.abs(dist(pd, o.value) - dist(pa, o.value)) / 4];
      }
      case 'equalAngle': {
        const one = c.slots[0]!;
        const two = c.slots[1]!;
        const p1 = pointOf(one[0]!);
        const p2 = pointOf(one[1]!);
        const p3 = pointOf(one[2]!);
        const q1 = pointOf(two[0]!);
        const q2 = pointOf(two[1]!);
        const q3 = pointOf(two[2]!);
        if (p1 === null || p2 === null || p3 === null || q1 === null || q2 === null || q3 === null) return [big];
        const a1 = angleAtVertex(p1, p2, p3);
        const a2 = angleAtVertex(q1, q2, q3);
        if (!a1.ok || !a2.ok) return [big];
        return [(a1.value - a2.value) / Math.PI];
      }
      case 'fixedAngle': {
        const one = c.slots[0]!;
        const p1 = pointOf(one[0]!);
        const p2 = pointOf(one[1]!);
        const p3 = pointOf(one[2]!);
        if (p1 === null || p2 === null || p3 === null) return [big];
        const a = angleAtVertex(p1, p2, p3);
        if (!a.ok) return [big];
        return [(a.value - ((c.degrees ?? 60) * Math.PI) / 180) / Math.PI];
      }
      default:
        return [big];
    }
  };

  return {
    page,
    dynamicByCondition,
    variables,
    allIds,
    segments,
    circles,
    points,
    freePointIds,
    auxPairs,
    conditionResidual: residual
  };
}

/* ------------------------------------------------------------------ 数值求解 */

interface SolveResult {
  readonly ok: boolean;
  readonly maxResidual: number;
}

function maxAbs(values: readonly number[]): number {
  let m = 0;
  for (const v of values) m = Math.max(m, Math.abs(v));
  return m;
}

/** 带阻尼的高斯-牛顿（Levenberg–Marquardt）；变量规模很小，直接高斯消元即可 */
function solve(build: Build, maxIter = 140): SolveResult {
  const vars = build.variables;
  if (vars.length === 0) {
    const residuals: number[] = [];
    build.dynamicByCondition.forEach((dynamic, i) => {
      if (!dynamic) residuals.push(...build.conditionResidual(i));
    });
    return { ok: maxAbs(residuals) < 2e-3, maxResidual: maxAbs(residuals) };
  }
  const current = vars.map((v) => v.get());

  const apply = (x: readonly number[]): void => {
    for (let i = 0; i < vars.length; i++) {
      const value = x[i]!;
      if (!Number.isFinite(value)) continue;
      if (Math.abs(value - current[i]!) < 1e-12) continue;
      vars[i]!.set(value);
      current[i] = value;
    }
  };

  const residualVector = (): number[] => {
    const out: number[] = [];
    build.dynamicByCondition.forEach((dynamic, i) => {
      if (!dynamic) out.push(...build.conditionResidual(i));
    });
    for (const v of vars) {
      const now = v.get();
      if (Number.isFinite(now)) out.push((now - v.initial) * v.weight);
    }
    // 构造退化（例如共圆的三点被拉成共线）时，依赖对象会变成无效；
    // 给它一个明确的惩罚，求解器才知道要避开这个方向
    let invalid = 0;
    for (const id of build.allIds) {
      if (build.page.scene.geometryOf(id) === null) invalid++;
    }
    if (invalid > 0) out.push(Math.min(8, invalid) * 1.2);
    return out;
  };

  const costOf = (r: readonly number[]): number => {
    let s = 0;
    for (const v of r) s += v * v;
    return s;
  };

  let x = [...current];
  let r = residualVector();
  let cost = costOf(r);
  let lambda = 1e-3;
  const n = vars.length;

  for (let iter = 0; iter < maxIter; iter++) {
    const condCount = r.length - n - (r.length > n ? 1 : 0);
    if (condCount > 0 && maxAbs(r.slice(0, condCount)) < 1e-4) break;

    // 数值雅可比：前向差分。只写被扰动的那一维，靠 apply 的增量写回。
    const m = r.length;
    const jac: number[][] = Array.from({ length: m }, () => new Array<number>(n).fill(0));
    const base = [...x];
    for (let j = 0; j < n; j++) {
      const h = Math.max(1e-5, Math.abs(base[j]!) * 1e-5);
      const trial = [...base];
      trial[j] = base[j]! + h;
      apply(trial);
      const rj = residualVector();
      for (let i = 0; i < m; i++) jac[i]![j] = (rj[i]! - r[i]!) / h;
      apply(base);
    }

    const ata: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    const atb = new Array<number>(n).fill(0);
    for (let i = 0; i < m; i++) {
      const row = jac[i]!;
      for (let p = 0; p < n; p++) {
        atb[p]! += row[p]! * r[i]!;
        for (let q = 0; q < n; q++) ata[p]![q]! += row[p]! * row[q]!;
      }
    }
    for (let p = 0; p < n; p++) ata[p]![p]! += lambda * (1 + Math.abs(ata[p]![p]!));

    const delta = solveLinear(ata, atb.map((v) => -v));
    if (delta === null) break;
    let step = Math.max(...delta.map((d) => Math.abs(d)));
    if (step > 6) {
      const k = 6 / step;
      for (let i = 0; i < n; i++) delta[i]! *= k;
      step = 6;
    }
    const trial = x.map((v, i) => v + delta[i]!);
    apply(trial);
    const rt = residualVector();
    const ct = costOf(rt);
    if (ct < cost) {
      x = trial;
      r = rt;
      cost = ct;
      lambda = Math.max(1e-9, lambda * 0.5);
    } else {
      lambda *= 4;
      if (lambda > 1e9) break;
    }
  }
  apply(x);
  const conds: number[] = [];
  build.dynamicByCondition.forEach((dynamic, i) => {
    if (!dynamic) conds.push(...build.conditionResidual(i));
  });
  const maxResidual = maxAbs(conds);
  return { ok: maxResidual < 2e-3, maxResidual };
}

function solveLinear(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((row) => [...row]);
  const y = [...b];
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(m[row]![col]!) > Math.abs(m[pivot]![col]!)) pivot = row;
    }
    if (Math.abs(m[pivot]![col]!) < 1e-14) return null;
    if (pivot !== col) {
      [m[pivot], m[col]] = [m[col]!, m[pivot]!];
      [y[pivot], y[col]] = [y[col]!, y[pivot]!];
    }
    const p = m[col]![col]!;
    for (let row = col + 1; row < n; row++) {
      const k = m[row]![col]! / p;
      if (k === 0) continue;
      for (let j = col; j < n; j++) m[row]![j]! -= k * m[col]![j]!;
      y[row]! -= k * y[col]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let s = y[row]!;
    for (let col = row + 1; col < n; col++) s -= m[row]![col]! * x[col]!;
    x[row] = s / m[row]![row]!;
  }
  return x;
}

/* ------------------------------------------------------------------ 对外入口 */

export interface GenerateOutcome {
  readonly ok: boolean;
  readonly message: string;
  readonly dynamic: number;
  readonly numeric: number;
}

const MAX_ATTEMPTS = 3;
const TIME_BUDGET = 6000;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function jitter(build: Build, seed: number): void {
  const rand = mulberry32(seed);
  for (const v of build.variables) {
    const amp = v.weight > 0.003 ? 0.65 : 0.12;
    v.set(v.initial + (rand() * 2 - 1) * amp);
  }
}

function clearPage(page: Page, keep: ReadonlySet<number>): void {
  const ids = page.items().map((item) => item.id).filter((id) => !keep.has(id));
  if (ids.length > 0) page.remove(ids);
}

/** 求解成功后的终检：动态条件虽然由构造保证，但构造点可能因退化而无效，必须再逐条读一遍 */
function verify(build: Build): boolean {
  for (const id of build.allIds) {
    if (build.page.scene.geometryOf(id) === null) return false;
  }
  for (let i = 0; i < build.dynamicByCondition.length; i++) {
    if (maxAbs(build.conditionResidual(i)) > 2e-3) return false;
  }
  return true;
}

function fitVisible(page: Page): void {
  let box: WorldBox | null = null;
  for (const item of page.items()) {
    if (!item.style.visible || item.geometry === null) continue;
    if (item.geometry.kind === 'line' || item.geometry.kind === 'ray') continue;
    const b = boundsOf(item.geometry);
    if (b !== null) box = box === null ? b : unionBox(box, b);
  }
  // 留出标签的位置：点坐标之外还有文字外沿，64px 在有些构图里会把 B/C 的标签顶到画布边缘
  if (box !== null) page.setViewport(fitTo(page.viewport, box, 128));
}

function pointOfId(page: Page, id: number | undefined): Vec2 | null {
  if (id === undefined) return null;
  const g = page.scene.geometryOf(id);
  return g !== null && g.kind === 'point' ? g.p : null;
}

/**
 * 把「正三角形」题目摆正：让 BC 水平、A 在上方。
 * 对全部自由点做同一个刚体旋转，距离 / 角度 / 共线 / 内外关系都不变，
 * 但生成的图和课本上的方向一致，读起来更自然。
 */
function orientEquilateral(build: Build, conds: readonly ProblemCondition[]): void {
  const cond = conds.find((c) => c.kind === 'equilateral');
  if (cond === undefined) return;
  const idA = build.points.get(cond.slots[0]!);
  const idB = build.points.get(cond.slots[1]!);
  const idC = build.points.get(cond.slots[2]!);
  if (idA === undefined || idB === undefined || idC === undefined) return;
  const firstB = pointOfId(build.page, idB);
  const firstC = pointOfId(build.page, idC);
  if (firstB === null || firstC === null) return;
  const dx = firstC.x - firstB.x;
  const dy = firstC.y - firstB.y;
  if (dx === 0 && dy === 0) return;

  const rotate = (theta: number): void => {
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    for (const id of build.freePointIds) {
      const p = pointOfId(build.page, id);
      if (p === null) continue;
      build.page.scene.replaceParams(id, {
        type: ObjType.FREE_POINT,
        value: { x: c * p.x - s * p.y, y: s * p.x + c * p.y }
      } as Params);
    }
  };

  rotate(-Math.atan2(dy, dx));
  const A = pointOfId(build.page, idA);
  const B = pointOfId(build.page, idB);
  if (A === null || B === null || A.y >= B.y) return;
  // A 在 BC 下方时，绕原点转 180° 会把 B、C 左右对调；改用关于 BC 的镜像，
  // 既把 A 翻到上方，又保持 B 在左、C 在右，和课本图一致。
  for (const id of build.freePointIds) {
    const p = pointOfId(build.page, id);
    if (p === null) continue;
    build.page.scene.replaceParams(id, {
      type: ObjType.FREE_POINT,
      value: { x: p.x, y: -p.y }
    } as Params);
  }
}

/**
 * 生成一页图形。调用前页面应当为空（欢迎页的「新建作图题目」已经换了一张白纸）。
 * 失败时会把本次新增的对象清掉，页面回到调用前的样子。
 */
export function generateProblem(page: Page, raw: readonly ProblemCondition[]): GenerateOutcome {
  const parsed = parseConditions(raw);
  if (!parsed.ok) return { ok: false, message: parsed.message, dynamic: 0, numeric: 0 };
  const conds = parsed.conditions;
  const entities = collectEntities(conds);
  const before = new Set(page.items().map((item) => item.id));

  const plans: { defs: ReadonlyMap<string, Definition>; enabled: boolean }[] = [
    { defs: planDynamic(conds), enabled: true },
    { defs: new Map(), enabled: false }
  ];
  const deadline = Date.now() + TIME_BUDGET;

  for (const plan of plans) {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (Date.now() > deadline) break;
      try {
        const built = build(page, conds, {
          points: new Set(entities.points),
          circles: new Set(entities.circles),
          segments: new Map(entities.segments),
          lines: new Map(entities.lines)
        }, plan.defs, plan.enabled);
        for (let round = 0; round < 2; round++) {
          if (Date.now() > deadline) break;
          const result = solve(built);
          if (result.ok && verify(built)) {
            orientEquilateral(built, conds);
            fitVisible(page);
            const dynamic = built.dynamicByCondition.filter(Boolean).length;
            const numeric = conds.length - dynamic;
            return {
              ok: true,
              message: `已生成图形：${conds.length} 条条件（${dynamic} 条动态约束，${numeric} 条示例${numeric > 0 ? '，拖动后示例可能变化' : ''}）`,
              dynamic,
              numeric
            };
          }
          // 第一轮用初始布局，之后把变量抖开避开局部极小
          jitter(built, 0x9e3779b9 + attempt * 97 + round * 7919);
        }
      } catch {
        // 构造退化或内核拒绝：清掉半成品，换一种方案 / 下一轮
      }
      clearPage(page, before);
    }
  }

  // 还失败：删掉本次新增的对象，保证页面干净
  const now = page.items().map((item) => item.id).filter((id) => !before.has(id));
  if (now.length > 0) page.remove(now);
  return {
    ok: false,
    message: '这些条件暂时画不出来。请检查条件之间是否矛盾（例如同一对圆既相切又相离），或减少几条后再试。',
    dynamic: 0,
    numeric: 0
  };
}
