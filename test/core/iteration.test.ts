import { describe, it, expect } from 'vitest';
import { Scene } from '../../src/core/objects/scene';
import { ObjType } from '../../src/core/objects/types';
import { geometryEquals } from '../../src/core/geometry/geometry';
import type { Geometry, IterationGeom, PointGeom } from '../../src/core/geometry/geometry';
import type { Params } from '../../src/core/objects/params';
import type { Vec2 } from '../../src/core/geometry/vec2';
import type { Degenerate, DegenerateReason } from '../../src/core/result';
import { MAX_ITER_DEPTH, MAX_ITER_OBJECTS } from '../../src/core/limits';
import { evaluate } from '../../src/core/objects/evaluate';
import { expectNear, expectOk, expectVec, P, whyOf } from './helpers';

const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const noP = (type: ObjType): Params => ({ type, value: {} } as Params);
const iter = (depth: number, initialCount: number, depthSource = 0): Params => ({
  type: ObjType.ITERATION,
  value: { depth, depthSource, initialCount }
});
const rotate = (rad: number): Params => ({
  type: ObjType.TRANSFORM_IMAGE,
  value: { kind: 'rotate', dx: 0, dy: 0, value: rad, center: P(0, 0) }
});
const dilate = (k: number, center: Vec2): Params => ({
  type: ObjType.TRANSFORM_IMAGE,
  value: { kind: 'dilate', dx: 0, dy: 0, value: k, center }
});
const param = (value: number, min: number, max: number, step: number): Params => ({
  type: ObjType.PARAMETER,
  value: { value, min, max, step, decimals: 0, anchor: P(0, 0) }
});

const addPoint = (s: Scene, x: number, y: number): number => expectOk(s.add(free(x, y))).id;
const addMid = (s: Scene, a: number, b: number): number => expectOk(s.add(noP(ObjType.MIDPOINT), [a, b])).id;

/** 迭代同样只在场景里才有意义（要按 id 重走映象的来路），失败断言读节点的 degenerate */
const degOf = (s: Scene, id: number): Degenerate => {
  const node = s.node(id);
  const d = node?.degenerate ?? null;
  if (d === null) throw new Error(`对象 ${id} 期望失败，实际 state=${node?.state}`);
  return d;
};

function expectIterFail(s: Scene, p: Params, parents: readonly number[], reason: DegenerateReason): Degenerate {
  const id = expectOk(s.add(p, parents)).id;
  const e = degOf(s, id);
  expect(e.reason).toBe(reason);
  expect(s.node(id)?.geometry).toBeNull();
  return e;
}

const iterOf = (s: Scene, id: number): IterationGeom => {
  const g = s.geometryOf(id);
  if (g === null || g.kind !== 'iteration') {
    throw new Error(`对象 ${id} 不是迭代：${g === null ? `null（${JSON.stringify(degOf(s, id))}）` : g.kind}`);
  }
  return g;
};

const p0 = (g: Geometry): Vec2 => (g as PointGeom).p;

describe('ITERATION 前提', () => {
  it('脱离场景单独求值 → sample_graph_required', () => {
    const r = evaluate(ObjType.ITERATION, [{ kind: 'point', p: P(1, 0) }, { kind: 'point', p: P(0, 1) }], iter(3, 1));
    if (r.ok) throw new Error('期望退化，实际 ok');
    expect(r.error.reason).toBe('invalid_input');
    expect(whyOf(r.error)).toBe('sample_graph_required');
  });

  it('两个集合不等长 → iteration_sets_unbalanced（映射无法自反馈）', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const m = addMid(s, A, B);
    const e = expectIterFail(s, iter(3, 2), [A, B, m], 'invalid_input');
    expect(whyOf(e)).toBe('iteration_sets_unbalanced');
  });

  it('初象不是可定位的点 → iteration_initial_not_positionable', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const m = addMid(s, A, B);
    const e = expectIterFail(s, iter(3, 1), [ab, m], 'invalid_input');
    expect(whyOf(e)).toBe('iteration_initial_not_positionable');
  });

  it('映象不是点 → iteration_image_not_point（点—点对应才能自反馈）', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const ab = expectOk(s.add(noP(ObjType.SEGMENT), [A, B])).id;
    const e = expectIterFail(s, iter(3, 1), [A, ab], 'unsupported');
    expect(whyOf(e)).toBe('iteration_image_not_point');
  });

  it('初象没参与任何映象的构造 → iteration_initial_unused', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const X = addPoint(s, 1, 1);
    const Y = addPoint(s, 3, 2);
    const m = addMid(s, X, Y);
    const e = expectIterFail(s, iter(3, 1), [A, m], 'invalid_input');
    expect(whyOf(e)).toBe('iteration_initial_unused');
  });

  it('集合内部重复 → iteration_duplicate_object（覆写按 id 建表，重复项会互相顶掉）', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const m1 = addMid(s, A, B);
    const m2 = addMid(s, B, A);
    const e = expectIterFail(s, iter(3, 2), [A, A, m1, m2], 'invalid_input');
    expect(whyOf(e)).toBe('iteration_duplicate_object');
  });

  it('initialCount 非正或非整数 → iteration_initial_count', () => {
    for (const bad of [0, 1.5]) {
      const s = new Scene();
      const A = addPoint(s, 0, 0);
      const B = addPoint(s, 4, 0);
      const m = addMid(s, A, B);
      const e = expectIterFail(s, iter(3, bad), [A, m], 'invalid_input');
      expect(whyOf(e)).toBe('iteration_initial_count');
    }
  });
});

describe('常数深度展开', () => {
  it('绕原点每次转 60°、深度 5 ⇒ 第 i 级是转过 (i+1)·60° 的那个点', () => {
    const s = new Scene();
    const A = addPoint(s, 1, 0);
    const A1 = expectOk(s.add(rotate(Math.PI / 3), [A])).id;
    const id = expectOk(s.add(iter(5, 1), [A, A1])).id;
    const l = iterOf(s, id);
    expect(l.levels.length).toBe(5);
    for (let k = 0; k < 5; k++) {
      expect(l.levels[k]!.length).toBe(1);
      const ang = ((k + 1) * Math.PI) / 3;
      expectVec(p0(l.levels[k]![0]!), { x: Math.cos(ang), y: Math.sin(ang) }, 1e-12);
    }
  });

  it('深度 1 ⇒ 只有一级，就是当前的映象对象', () => {
    const s = new Scene();
    const A = addPoint(s, 1, 0);
    const A1 = expectOk(s.add(rotate(Math.PI / 3), [A])).id;
    const id = expectOk(s.add(iter(1, 1), [A, A1])).id;
    const l = iterOf(s, id);
    expect(l.levels.length).toBe(1);
    expectVec(p0(l.levels[0]![0]!), { x: 0.5, y: Math.sqrt(0.75) }, 1e-12);
  });

  it('采样不写回场景：对象数与初象的几何都不变', () => {
    const s = new Scene();
    const A = addPoint(s, 1, 0);
    const A1 = expectOk(s.add(rotate(Math.PI / 3), [A])).id;
    const before = s.objectCount;
    const geoA = s.geometryOf(A);
    const id = expectOk(s.add(iter(4, 1), [A, A1])).id;
    expect(s.objectCount).toBe(before + 1);
    expect(geometryEquals(s.geometryOf(A), geoA)).toBe(true);
    expect(s.node(id)?.state).toBe('valid');
  });
});

describe('验收 4：三角形迭代 5 层', () => {
  const triangle = (): { s: Scene; A: number; B: number; C: number; id: number } => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 6, 0);
    const C = addPoint(s, 2, 5);
    // 映象集合按下标对应：A↦AB 中点、B↦BC 中点、C↦CA 中点，即中点三角形那一步映射
    const m1 = addMid(s, A, B);
    const m2 = addMid(s, B, C);
    const m3 = addMid(s, C, A);
    const id = expectOk(s.add(iter(5, 3), [A, B, C, m1, m2, m3])).id;
    return { s, A, B, C, id };
  };

  /** 参考实现：把映射直接写在测试里，与内核的逐级展开对照 */
  const refLevels = (v: Vec2[], depth: number): Vec2[][] => {
    const out: Vec2[][] = [];
    let cur = v;
    for (let k = 0; k < depth; k++) {
      cur = [
        { x: (cur[0]!.x + cur[1]!.x) / 2, y: (cur[0]!.y + cur[1]!.y) / 2 },
        { x: (cur[1]!.x + cur[2]!.x) / 2, y: (cur[1]!.y + cur[2]!.y) / 2 },
        { x: (cur[2]!.x + cur[0]!.x) / 2, y: (cur[2]!.y + cur[0]!.y) / 2 }
      ];
      out.push(cur);
    }
    return out;
  };

  it('5 层逐级收缩，每层 3 个点且与参考映射逐位一致', () => {
    const { s, id } = triangle();
    const l = iterOf(s, id);
    expect(l.levels.length).toBe(5);
    const want = refLevels([P(0, 0), P(6, 0), P(2, 5)], 5);
    for (let k = 0; k < 5; k++) {
      expect(l.levels[k]!.length).toBe(3);
      for (let i = 0; i < 3; i++) expectVec(p0(l.levels[k]![i]!), want[k]![i]!, 1e-12);
    }
    // mid(v0,v1) − G = −(v2 − G)/2，所以中点映射作为点集是围绕重心 G 的 1/2 位似：
    // 第 5 级离重心的最远距离 = 初值最远顶点距离 / 2^5 = (√125/3)/32 ≈ 0.1165，容差取在它之上
    const g = { x: 8 / 3, y: 5 / 3 };
    for (const g0 of l.levels[4]!) expectNear(Math.hypot(p0(g0).x - g.x, p0(g0).y - g.y), 0, 0.15);
  });

  it('改变初始三角形形状，迭代图形实时更新且与从零重算逐位一致', () => {
    const { s, A, id } = triangle();
    const before = iterOf(s, id);
    expectOk(s.movePoint(A, P(-3, 4)));
    const after = iterOf(s, id);
    // 第一级就跟着动：A↦AB 中点随 A 走
    expectVec(p0(after.levels[0]![0]!), { x: 1.5, y: 2 }, 1e-12);
    expect(geometryEquals(before, after)).toBe(false);
    const want = refLevels([P(-3, 4), P(6, 0), P(2, 5)], 5);
    for (let k = 0; k < 5; k++) for (let i = 0; i < 3; i++) expectVec(p0(after.levels[k]![i]!), want[k]![i]!, 1e-12);
    s.recomputeFromScratch();
    expect(geometryEquals(s.geometryOf(id), after)).toBe(true);
  });
});

describe('深度由参数对象控制（2.7）', () => {
  const withParam = (value: number): { s: Scene; id: number; pid: number } => {
    const s = new Scene();
    const A = addPoint(s, 1, 0);
    const A1 = expectOk(s.add(rotate(Math.PI / 3), [A])).id;
    const pid = expectOk(s.add(param(value, 1, 20, 1))).id;
    const id = expectOk(s.add(iter(0, 1, pid), [A, A1, pid])).id;
    return { s, id, pid };
  };

  it('参数值 3 ⇒ 展开 3 级；把参数拖到 6 ⇒ 实时变 6 级', () => {
    const { s, id, pid } = withParam(3);
    expect(iterOf(s, id).levels.length).toBe(3);
    expectOk(s.setParams(pid, ObjType.PARAMETER, { value: 6, min: 1, max: 20, step: 1, decimals: 0, anchor: P(0, 0) }));
    const l = iterOf(s, id);
    expect(l.levels.length).toBe(6);
    const ang = (6 * Math.PI) / 3;
    expectVec(p0(l.levels[5]![0]!), { x: Math.cos(ang), y: Math.sin(ang) }, 1e-12);
  });

  it('深度参数必须是最后一个父对象、且真的是 PARAMETER', () => {
    const s = new Scene();
    const A = addPoint(s, 1, 0);
    const pid = expectOk(s.add(param(3, 1, 20, 1))).id;
    const A1 = expectOk(s.add(rotate(Math.PI / 3), [A])).id;
    // 参数夹在两个集合中间：布局要求它排最后
    const e1 = expectIterFail(s, iter(0, 1, pid), [A, pid, A1], 'invalid_input');
    expect(whyOf(e1)).toBe('iteration_depth_not_last_parent');

    const s2 = new Scene();
    const a = addPoint(s2, 1, 0);
    const a1 = expectOk(s2.add(rotate(Math.PI / 3), [a])).id;
    const e2 = expectIterFail(s2, iter(0, 1, a1), [a, a1], 'invalid_input');
    expect(whyOf(e2)).toBe('iteration_depth_source_role');
  });

  it('参数给出非整数或超上限的深度 → 显式报错而不是夹住', () => {
    const s = new Scene();
    const A = addPoint(s, 1, 0);
    const A1 = expectOk(s.add(rotate(Math.PI / 3), [A])).id;
    const pid = expectOk(s.add(param(2.5, 0, 20, 0))).id;
    const e = expectIterFail(s, iter(0, 1, pid), [A, A1, pid], 'invalid_input');
    expect(whyOf(e)).toBe('iteration_depth');

    const s2 = new Scene();
    const a = addPoint(s2, 1, 0);
    const a1 = expectOk(s2.add(rotate(Math.PI / 3), [a])).id;
    const p2 = expectOk(s2.add(param(MAX_ITER_DEPTH + 1, 1, 40, 1))).id;
    const e2 = expectIterFail(s2, iter(0, 1, p2), [a, a1, p2], 'limit_exceeded');
    expect(whyOf(e2)).toBe('iteration_depth');
  });

  it('常数深度同样受 MAX_ITER_DEPTH 约束', () => {
    const s = new Scene();
    const A = addPoint(s, 1, 0);
    const A1 = expectOk(s.add(rotate(Math.PI / 3), [A])).id;
    const e = expectIterFail(s, iter(MAX_ITER_DEPTH + 1, 1), [A, A1], 'limit_exceeded');
    expect(whyOf(e)).toBe('iteration_depth');
  });
});

describe('展开规模上限（13 #7 的第二条闸门）', () => {
  it('深度合法但展开总数超限 → limit_exceeded，而不是把内存吃光', () => {
    // 12 × 1667 = 20004 > MAX_ITER_OBJECTS：深度这一关过了，规模这一关拦住。
    // 正常构造画不出 1667 对初象/映象，这条防的是从 .gsb 读来的病态迭代（M3 的容错面），
    // 所以断言的是「拒绝并给出 limit_exceeded」，而不是「慢但能算完」
    const s = new Scene();
    const n = 1667;
    const initials: number[] = [];
    for (let i = 0; i < n; i++) initials.push(addPoint(s, i, (i % 97) / 7));
    const images: number[] = [];
    for (let i = 0; i < n; i++) images.push(addMid(s, initials[i]!, initials[(i + 1) % n]!));
    const e = expectIterFail(s, iter(MAX_ITER_DEPTH, n), [...initials, ...images], 'limit_exceeded');
    expect(whyOf(e)).toBe('iteration_expanded');
    expect(e.detail?.['max']).toBe(MAX_ITER_OBJECTS);
    expect(e.detail?.['perLevel']).toBe(n);
  });
});

describe('迭代的终止与失败', () => {
  it('两个映象重合 ⇒ 下一级的直线退化：第一级就走不通时报错误', () => {
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 4, 0);
    const ab = expectOk(s.add(noP(ObjType.LINE), [A, B])).id;
    const P0 = addPoint(s, 2, 3);
    const P1 = addPoint(s, 2, -4);
    // 两个垂足同为 (2,0)：级本身有效，但它们作为下一级的初象时直线塌了
    const F = expectOk(s.add(noP(ObjType.PERP_FOOT), [P0, ab])).id;
    const G = expectOk(s.add(noP(ObjType.PERP_FOOT), [P1, ab])).id;
    const e = expectIterFail(s, iter(4, 2), [A, B, F, G], 'upstream_invalid');
    expect(e.detail?.['cause']).toBe('coincident');
  });

  it('映射自然终止 ⇒ 停在失败那一级，已展开的级照常输出（对象仍 valid）', () => {
    // 圆心被 dilate 钉在 x=1 上、半径每级满足 r² = r′² − 1：从 r²=3.5 起第 3 级起就与 y 轴相离
    const s = new Scene();
    const A = addPoint(s, 0, 0);
    const B = addPoint(s, 2 * Math.sqrt(3.5), 0);
    const X = P(2, 0);
    const Ap = expectOk(s.add(dilate(0.5, X), [A])).id;
    const Bp = expectOk(s.add(dilate(0.5, X), [B])).id;
    const cir = expectOk(s.add(noP(ObjType.CIRCLE_CP), [Ap, Bp])).id;
    const axis = expectOk(s.add(noP(ObjType.LINE), [addPoint(s, 0, -5), addPoint(s, 0, 5)])).id;
    const J0 = expectOk(s.add({ type: ObjType.INTERSECTION, value: { branch: 0 } }, [cir, axis])).id;
    const J1 = expectOk(s.add({ type: ObjType.INTERSECTION, value: { branch: 1 } }, [cir, axis])).id;
    const id = expectOk(s.add(iter(8, 2), [A, B, J0, J1])).id;
    const l = iterOf(s, id);
    // 第 0/1/2 级能算，第 3 级的圆与 y 轴相离 ⇒ 只留 3 级
    expect(l.levels.length).toBe(3);
    expect(s.node(id)?.state).toBe('valid');
    for (const level of l.levels) for (const g of level) expectNear(p0(g).x, 0, 1e-9);
  });

  it('迭代是依赖图 + params 的纯函数：同构造两次结果逐位一致', () => {
    const build = (): IterationGeom => {
      const s = new Scene();
      const A = addPoint(s, 0, 0);
      const B = addPoint(s, 6, 0);
      const C = addPoint(s, 2, 5);
      const m1 = addMid(s, A, B);
      const m2 = addMid(s, B, C);
      const m3 = addMid(s, C, A);
      return iterOf(s, expectOk(s.add(iter(4, 3), [A, B, C, m1, m2, m3])).id);
    };
    expect(geometryEquals(build(), build())).toBe(true);
  });
});
