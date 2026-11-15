/**
 * 剪贴板碎片的机械部分（M5-C，#110–#113）。
 *
 * 这里测的是「一块碎片应该长成什么样、装回去应该变成什么」，不碰外壳也不碰撤销栈——
 * 那两件事各自在 `test/shell/actions.test.ts`（动作与命令）与 `tools/shot.mjs`（整条链）里。
 * 分开放的理由是这一层最容易出错的三条都不在界面上：
 * 1. 闭包的方向（往上而不是往下，#111）；
 * 2. id 重映射藏在 payload 里的那两处（#112）——表达式引用与迭代的深度来源；
 * 3. 「点是位置要搬、向量与标量不搬」那张表（#113）。
 *
 * **所有断言按「原 id → 新 id」这张表取值，不按下标**。`captureFragment` 交出的次序是拓扑序，
 * 而 `DepGraph` 对互不依赖的两格没有先后承诺（`test/document/page.ts` 第 522 行同一条口径）——
 * 把 [1,2,3] 这样的次序写进断言，测的就不是碎片的契约，而是 Kahn 队列恰好怎么排。
 * 契约只有一句：**每一格的父都排在它前面**，`installFragment` 一遍装完靠的是它，下面单列一条断言守着。
 */

import { describe, expect, it } from 'vitest';
import { RpnOp, type ExprToken } from '../../src/core/expression/rpn';
import type { Params } from '../../src/core/objects/params';
import { ObjType } from '../../src/core/objects/types';
import type { Geometry, PointGeom } from '../../src/core/geometry/geometry';
import type { Vec2 } from '../../src/core/geometry/vec2';
import { Document } from '../../src/document/document';
import { Page, defaultMeta } from '../../src/document/page';
import { withFlag } from '../../src/document/map';
import { OBJ_FLAG } from '../../src/io/gsb/model';
import {
  DUPLICATE_OFFSET_PX,
  captureFragment,
  duplicateTarget,
  installFragment,
  type Fragment,
  type PasteOutcome
} from '../../src/document/fragment';
import { P } from '../core/helpers';

const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const noP = (type: ObjType): Params => ({ type, value: {} } as Params);
const distance = (anchor: Vec2 = P(0, 0)): Params => ({ type: ObjType.MEASURE_DISTANCE, value: { decimals: 2, anchor } });
const parameter = (value: number, anchor: Vec2 = P(0, 0)): Params => ({
  type: ObjType.PARAMETER,
  value: { value, min: 0, max: 10, step: 0, decimals: 2, anchor }
});
const calcOf = (tokens: readonly ExprToken[], anchor: Vec2 = P(0, 0)): Params => ({
  type: ObjType.CALCULATION,
  value: { decimals: 2, anchor, angleUnit: 'rad', expr: tokens }
});
const circleCp = (): Params => noP(ObjType.CIRCLE_CP);
const translateBy = (dx: number, dy: number): Params => ({
  type: ObjType.TRANSFORM_IMAGE,
  value: { kind: 'translate', dx, dy, value: 0, center: P(0, 0) }
});
const rotateAt = (rad: number, center: Vec2): Params => ({
  type: ObjType.TRANSFORM_IMAGE,
  value: { kind: 'rotate', dx: 0, dy: 0, value: rad, center }
});
const iteration = (depth: number, initialCount: number, depthSource: number): Params => ({
  type: ObjType.ITERATION,
  value: { depth, depthSource, initialCount }
});

const SIZE = { width: 800, height: 600 };
const newPage = (pageId = 1): Page => Page.blank({ pageId, size: SIZE });

const sorted = (xs: readonly number[]): number[] => [...xs].sort((a, b) => a - b);

function add(page: Page, params: Params, parents: readonly number[] = []): number {
  const made = page.add(params, parents);
  if (!made.ok) throw new Error(`这一页不收：${JSON.stringify(params)}`);
  return made.id;
}

function geom(page: Page, id: number): Geometry {
  const g = page.scene.geometryOf(id);
  if (g === null) throw new Error(`#${id} 没有几何`);
  return g;
}

const pt = (page: Page, id: number): Vec2 => {
  const g = geom(page, id);
  if (g.kind !== 'point') throw new Error(`期望 point，实际 ${g.kind}`);
  return (g as PointGeom).p;
};

const val = (page: Page, id: number): number => {
  const g = geom(page, id);
  if (g.kind !== 'measure') throw new Error(`期望 measure，实际 ${g.kind}`);
  return g.values[0] ?? Number.NaN;
};

/** 三角形 + AB 的中点。返回四个 id，中点在最后 */
function triangle(page: Page): { a: number; b: number; c: number; mid: number } {
  const a = add(page, free(0, 0));
  const b = add(page, free(4, 0));
  const c = add(page, free(0, 3));
  const mid = add(page, noP(ObjType.MIDPOINT), [a, b]);
  return { a, b, c, mid };
}

/** 装出来的新号按原号取。有格没装出来就直接红——想测「没装出来」的那条自己拼碎片 */
function land(frag: Fragment, out: PasteOutcome): Map<number, number> {
  expect(out.dropped).toEqual([]);
  expect(out.ids).toHaveLength(frag.cells.length);
  const made = new Map<number, number>();
  frag.cells.forEach((cell, i) => made.set(cell.from, out.ids[i]!));
  return made;
}

/** #111 真正的承诺：每一格的父都排在它前面，于是 `installFragment` 不必多轮扫描 */
function expectParentsFirst(frag: Fragment): void {
  const rank = new Map(frag.cells.map((cell, i) => [cell.from, i]));
  for (const cell of frag.cells) {
    for (const p of cell.state.node.parents) {
      expect(rank.get(p), `第 ${p} 号是第 ${cell.from} 号的父，必须排在前面`).toBeLessThan(rank.get(cell.from)!);
    }
  }
}

describe('captureFragment：闭包往上，不往下（#111）', () => {
  it('只选中一个中点，带走的是它和它的两个端点', () => {
    const page = newPage();
    const { a, b, mid } = triangle(page);
    const frag = captureFragment(page, [mid]);
    expect(frag).not.toBeNull();
    expect(sorted(frag!.cells.map((c) => c.from))).toEqual(sorted([a, b, mid]));
    expect(frag!.picked).toBe(1);
    expectParentsFirst(frag!);
  });

  it('不顺依赖边往下走：中点的孩子不会被一起复制', () => {
    const page = newPage();
    const { a, b, c, mid } = triangle(page);
    const seg = add(page, noP(ObjType.SEGMENT), [mid, c]);
    const frag = captureFragment(page, [mid])!;
    expect(sorted(frag.cells.map((cell) => cell.from))).toEqual(sorted([a, b, mid]));
    expect(frag.cells.some((cell) => cell.from === seg)).toBe(false);
  });

  it('共享的父只带一份：两条构造靠同一个点，碎片里那一格只出现一次', () => {
    const page = newPage();
    const { a, b, c } = triangle(page);
    const m1 = add(page, noP(ObjType.MIDPOINT), [a, b]);
    const m2 = add(page, noP(ObjType.MIDPOINT), [a, c]);
    const frag = captureFragment(page, [m1, m2])!;
    expect(sorted(frag.cells.map((cell) => cell.from))).toEqual(sorted([a, b, c, m1, m2]));
    expect(frag.cells).toHaveLength(5);
    expect(frag.picked).toBe(2);
    expectParentsFirst(frag);
  });

  it('什么都没选中（或选中的已经不在了）→ null，外壳据此说话', () => {
    const page = newPage();
    const { a } = triangle(page);
    expect(captureFragment(page, [])).toBeNull();
    page.remove([a]);
    expect(captureFragment(page, [a])).toBeNull();
  });

  it('中心是整块碎片的包围盒，撑起它的那几个点也算在内', () => {
    const page = newPage();
    const { a, b, c, mid } = triangle(page);
    expect(captureFragment(page, [a, b, c, mid])!.center).toEqual(P(2, 1.5));
    // 只选中一条线段，闭包把它那两个端点带了进来，于是中心是那两个端点的中心而不是原点：
    // 「贴到落点」指的是整块碎片贴到落点，副本不会一半在原位一半在指针上
    expect(captureFragment(page, [add(page, noP(ObjType.SEGMENT), [a, b])])!.center).toEqual(P(2, 0));
  });
});

describe('installFragment：换号（#112）', () => {
  it('粘出来的号是新的、依赖边指向新号', () => {
    const page = newPage();
    const { a, b, mid } = triangle(page);
    const frag = captureFragment(page, [mid])!;
    const out = installFragment(page, frag, P(10, 10));
    const made = land(frag, out);
    expect(sorted(out.ids)).toEqual([5, 6, 7]);
    expect(page.scene.parentsOf(made.get(mid)!)).toEqual([made.get(a), made.get(b)]);
    expect(page.scene.node(made.get(mid)!)!.parents).toEqual([made.get(a), made.get(b)]);
    expect(pt(page, made.get(mid)!).x).toBeCloseTo((pt(page, made.get(a)!).x + pt(page, made.get(b)!).x) / 2, 12);
    // 原件一个没动
    expect(pt(page, a)).toEqual(P(0, 0));
    expect(pt(page, b)).toEqual(P(4, 0));
  });

  it('删掉原物再粘，号也不退还（3.2 的永不复用）', () => {
    const page = newPage();
    const { a, b, c, mid } = triangle(page);
    const frag = captureFragment(page, [a, b, c, mid])!;
    page.remove([mid]);
    const out = installFragment(page, frag, P(0, 0));
    expect(out.ids.every((id) => id > mid)).toBe(true);
    expect(sorted(out.ids)).toEqual([5, 6, 7, 8]);
  });

  it('表达式的引用跟着换号：粘出来的算式指的是粘出来的那个度量（#112）', () => {
    const page = newPage();
    const { a, b } = triangle(page);
    const m = add(page, distance(P(6, 6)), [a, b]);
    const calc = add(page, calcOf([{ op: RpnOp.PUSH_MEASURE, id: m }, { op: RpnOp.PUSH_NUMBER, value: 2 }, { op: RpnOp.BINOP, id: 0 }]), [m]);
    const frag = captureFragment(page, [calc])!;
    const out = installFragment(page, frag, P(0, 0));
    const made = land(frag, out);
    const newCalc = made.get(calc)!;
    const newMeasure = page.scene.parentsOf(newCalc)[0]!;
    expect(newMeasure).toBe(made.get(m));
    expect(newMeasure).not.toBe(m);
    const expr = page.scene.node(newCalc)!.params.value as { expr: readonly ExprToken[] };
    expect(expr.expr.map((t) => (t.op === RpnOp.PUSH_MEASURE ? t.id : -1))).toEqual([newMeasure, -1, -1]);
    expect(val(page, newCalc)).toBeCloseTo(val(page, newMeasure) + 2, 10);
  });

  it('迭代的深度来源跟着换号：payload 里写的那个 id 也是父对象（7.4）', () => {
    const page = newPage();
    const { a, b } = triangle(page);
    const p = add(page, parameter(3));
    const mid = add(page, noP(ObjType.MIDPOINT), [a, b]);
    const it = add(page, iteration(2, 1, p), [a, mid, p]);
    const frag = captureFragment(page, [it])!;
    const out = installFragment(page, frag, P(0, 0));
    const made = land(frag, out);
    const newIt = made.get(it)!;
    const parents = page.scene.parentsOf(newIt);
    const value = page.scene.node(newIt)!.params.value as { depthSource: number };
    expect(parents).toEqual([made.get(a), made.get(mid), made.get(p)]);
    expect(value.depthSource).toBe(parents[2]);
    expect(value.depthSource).toBe(made.get(p));
    expect(value.depthSource).not.toBe(p);
  });

  it('缺了父的那一格不装，它的孩子跟着不装（级联不必再遍历一次图）', () => {
    const page = newPage();
    const { a, b, mid } = triangle(page);
    const full = captureFragment(page, [mid])!;
    const broken: Fragment = { ...full, cells: full.cells.filter((cell) => cell.from !== a) };
    const out = installFragment(page, broken, P(0, 0));
    // 独立的那个端点照装（它没有父可依赖），中点因为查不到父被判掉，并被点名是哪个号没落地
    expect(out.ids).toEqual([5]);
    expect(out.dropped).toEqual([{ from: mid, why: '它依赖的第 1 号没装出来' }]);
    expect(page.items()).toHaveLength(5);
    expect(page.scene.has(b)).toBe(true);
  });

  it('可以贴回同一页多次，每次一套新号、互不重叠', () => {
    const page = newPage();
    const { a, b, c, mid } = triangle(page);
    const frag = captureFragment(page, [a, b, c, mid])!;
    const one = installFragment(page, frag, P(10, 0));
    const two = installFragment(page, frag, P(20, 0));
    const first = land(frag, one);
    const second = land(frag, two);
    expect(sorted(one.ids)).toEqual([5, 6, 7, 8]);
    expect(sorted(two.ids)).toEqual([9, 10, 11, 12]);
    expect(pt(page, first.get(a)!)).toEqual(P(8, -1.5));
    expect(pt(page, second.get(a)!)).toEqual(P(18, -1.5));
  });
});

describe('installFragment：位置的搬运（#113）', () => {
  it('落点就是碎片中心：贴到 (10,10)，那三个顶点的中心就落在 (10,10)', () => {
    const page = newPage();
    const { a, b, c, mid } = triangle(page);
    const frag = captureFragment(page, [a, b, c, mid])!;
    const out = installFragment(page, frag, P(10, 10));
    const made = land(frag, out);
    expect(pt(page, made.get(a)!)).toEqual(P(8, 8.5));
    expect(pt(page, made.get(b)!)).toEqual(P(12, 8.5));
    expect(pt(page, made.get(c)!)).toEqual(P(8, 11.5));
    // 派生对象没有位置字段，它靠父对象跟着走——中点是 AB 的中点，不是「原中点 + 偏移」
    expect(pt(page, made.get(mid)!)).toEqual(P(10, 8.5));
  });

  it('度量与参数与计算的锚点跟着走，两份读数量不会叠在同一个位置上', () => {
    const page = newPage();
    const { a, b } = triangle(page);
    const m = add(page, distance(P(6, 6)), [a, b]);
    const p = add(page, parameter(3, P(-2, -2)));
    const frag = captureFragment(page, [m, p])!;
    // 中心算的是整块碎片：顶点 (0,0)、(4,0) 与两个锚点 (6,6)、(-2,-2) 的包围盒
    expect(frag.center).toEqual(P(2, 2));
    const out = installFragment(page, frag, P(0, 0));
    const made = land(frag, out);
    const anchorOf = (id: number): Vec2 => (page.scene.node(id)!.params.value as { anchor: Vec2 }).anchor;
    expect(anchorOf(made.get(m)!)).toEqual(P(4, 4));
    expect(anchorOf(made.get(p)!)).toEqual(P(-4, -4));
    // 整块碎片同一个偏移：顶点也挪了 (-2,-2)，否则新的读数会指到旧的点上去
    expect(pt(page, made.get(a)!)).toEqual(P(-2, -2));
  });

  it('变换的 dx/dy 是向量，不搬；字面 center 是位置，搬', () => {
    const page = newPage();
    const { a, b } = triangle(page);
    const t1 = add(page, translateBy(5, -5), [a]);
    const t2 = add(page, rotateAt(Math.PI / 3, P(9, 9)), [b]);
    const frag = captureFragment(page, [t1, t2])!;
    // 带上前置的那两个顶点：(0,0)、(4,0) 与两个中心 (0,0)、(9,9)
    expect(frag.center).toEqual(P(4.5, 4.5));
    const out = installFragment(page, frag, P(2, 2));
    const made = land(frag, out);
    const v1 = page.scene.node(made.get(t1)!)!.params.value as { dx: number; dy: number };
    const v2 = page.scene.node(made.get(t2)!)!.params.value as { center: Vec2 };
    expect({ dx: v1.dx, dy: v1.dy }).toEqual({ dx: 5, dy: -5 });
    expect(v2.center).toEqual(P(6.5, 6.5));
    // 平移的副本确实平移了新那一个点，不是原来那一个
    expect(pt(page, page.scene.parentsOf(made.get(t1)!)[0]!)).toEqual(P(-2.5, -2.5));
  });

  it('原地复制的落点按屏幕像素偏移，与缩放无关（#113）', () => {
    const page = newPage();
    const { a, b, c, mid } = triangle(page);
    const frag = captureFragment(page, [a, b, c, mid])!;
    expect(duplicateTarget(frag, 40)).toEqual(P(2 + DUPLICATE_OFFSET_PX / 40, 1.5 - DUPLICATE_OFFSET_PX / 40));
    // 缩到 1:4，同样 20 像素就换成 5 个世界单位：副本仍在画面里看得见
    expect(duplicateTarget(frag, 4).x - frag.center.x).toBeCloseTo(5, 12);
  });
});

describe('installFragment：显示数据与选择集', () => {
  it('标签、颜色、可见位、小数位、单位后缀、动画位一起复制过来', () => {
    const page = newPage();
    const a = add(page, free(0, 0));
    const b = add(page, free(4, 0));
    page.setLabel(a, '甲');
    page.setStyle(a, { strokeColor: 0xff0000ff, pointSize: 7 });
    page.setVisible([b], false);
    const m = add(page, distance(P(1, 1)), [a, b]);
    page.setDecimals([m], 4);
    const p = add(page, parameter(3));
    page.setUnitOverride([p], 'cm');
    page.setAnimation([p], true, 2);

    const frag = captureFragment(page, [a, b, m, p])!;
    const out = installFragment(page, frag, P(0, 0));
    const made = land(frag, out);
    expect(page.labelOf(made.get(a)!)).toBe('甲');
    expect(page.styleOf(made.get(a)!).strokeColor).toBe(0xff0000ff);
    expect(page.styleOf(made.get(a)!).pointSize).toBe(7);
    expect(page.styleOf(made.get(a)!)).toEqual(page.styleOf(a));
    // 可见位是 flags 里的一个位（8.5）：隐藏的东西粘出来还得是隐藏的
    expect(out.ids.filter((id) => !(page.metaOf(id).flags & OBJ_FLAG.visible))).toEqual([made.get(b)]);
    const src = page.objectState(m)!.meta;
    expect(page.objectState(made.get(m)!)!.meta.unitOverride).toBe(src.unitOverride);
    expect(page.objectState(made.get(m)!)!.meta).toEqual(src);
    expect(page.objectState(made.get(p)!)!.meta.animated).toBe(true);
    expect(page.objectState(made.get(p)!)!.meta.animSpeed).toBe(2);
    expect(page.objectState(made.get(p)!)!.meta).toEqual(page.objectState(p)!.meta);
  });

  it('隐藏与锁定跟着复制，而粘出来的那批里锁定的不进选择集', () => {
    const page = newPage();
    const a = add(page, free(0, 0));
    const b = add(page, free(4, 0));
    page.setVisible([b], false);
    page.setLocked([a], true);
    const frag = captureFragment(page, [a, b])!;
    const out = installFragment(page, frag, P(0, 0));
    const made = land(frag, out);
    expect(page.isLocked(made.get(a)!)).toBe(true);
    expect(page.metaOf(made.get(b)!).flags & OBJ_FLAG.visible).toBe(0);
    // 2.12：锁定即不可选中，粘出来的那份也一样——选择集里只该有没锁定的那一格
    expect(out.ids.filter((id) => page.selection.includes(id))).toEqual([made.get(b)]);
  });

  it('自动标签撞车时改名（#99 的同一条收拾规则），手写标签原样保留', () => {
    const page = newPage();
    const a = add(page, free(0, 0));
    page.setLabel(a, 'A');
    const hand = add(page, free(1, 1));
    page.setLabel(hand, '起点');
    const frag = captureFragment(page, [a, hand])!;
    const out = installFragment(page, frag, P(9, 9));
    const made = land(frag, out);
    // 'A' 的形状对得上自动标签表，撞车就换下一个空位；'起点' 是用户打的字，重名也原样留着
    expect(page.labelOf(made.get(a)!)).toBe('B');
    expect(page.labelOf(made.get(hand)!)).toBe('起点');
  });

  it('选中位不带走：从文件里带着 selected 的 meta 粘出来是未选中的（8.5 的那一位是运行态）', () => {
    const page = newPage();
    const meta = defaultMeta();
    meta.flags = withFlag(meta.flags, OBJ_FLAG.selected, true);
    const made = page.paste(free(1, 1), [], meta);
    expect(made.ok).toBe(true);
    expect(page.objectState(made.id)!.meta.flags & OBJ_FLAG.selected).toBe(0);
  });

  it('退化过的原物粘出来仍是退化的：粘贴不夹带一份冻结的几何（3.3）', () => {
    const page = newPage();
    const c1 = add(page, circleCp(), [add(page, free(0, 0)), add(page, free(1, 0))]);
    const c2 = add(page, circleCp(), [add(page, free(5, 0)), add(page, free(6, 0))]);
    const x = add(page, { type: ObjType.INTERSECTION, value: { branch: 0 } }, [c1, c2]);
    expect(page.objectState(x)!.node.state).toBe('invalid');
    const frag = captureFragment(page, [x])!;
    const out = installFragment(page, frag, P(0, 0));
    const made = land(frag, out);
    const copy = made.get(x)!;
    expect(page.objectState(copy)!.node.state).toBe('invalid');
    expect(page.scene.geometryOf(copy)).toBeNull();
    expect(page.objectState(copy)!.node.degenerate).not.toBeNull();
    // 副本的父也是副本：指回旧圆的话，拖旧圆就会把这份新的「退化」治好，那是另一条链
    expect(page.scene.parentsOf(copy)).toEqual([made.get(c1), made.get(c2)]);
  });
});

describe('碎片可以跨页（2.11 的独立对象表 + 3.2 的页作用域 id）', () => {
  it('在页 1 复制、贴到页 2：两边各自从头编号，页 1 一个没动', () => {
    const doc = Document.blank({ size: SIZE });
    const one = doc.current;
    const { a, b, mid } = triangle(one);
    const frag = captureFragment(one, [mid])!;
    const two = doc.newPage();
    const out = installFragment(two, frag, P(0, 0));
    const made = land(frag, out);
    expect(sorted(out.ids)).toEqual([1, 2, 3]);
    expect(two.items()).toHaveLength(3);
    expect(one.items()).toHaveLength(4);
    expect(pt(one, a)).toEqual(P(0, 0));
    expect(pt(one, mid).x).toBeCloseTo((pt(one, a).x + pt(one, b).x) / 2, 12);
    // 页 2 上那一套是同一构造：中点仍是那两点的中点
    expect(pt(two, made.get(mid)!).x).toBeCloseTo((pt(two, made.get(a)!).x + pt(two, made.get(b)!).x) / 2, 12);
  });
});
