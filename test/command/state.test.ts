/**
 * 最小状态快照（agents.md 第 6 章第 463 条、裁决 #100）。
 *
 * 这一层是整套撤销机制的地基，所以钉的全是「装回去之后到底是不是原样」：
 * - **装回的是引用，不是重算**：撤销的正确性不取决于求值器是否可逆（#100 的核心理由），
 *   断言方式是 `toBe`——重新求值必然产出新对象，引用对上就证明根本没算。
 * - **键集合是依赖闭包**：不在闭包里的对象连快照都不进，于是它在这之后被人改过也照样留着
 *   （「撤销只回滚这一步」的准确含义）。
 * - **顺序**：删按逆拓扑、装按拓扑，这两条由 `DepGraph` 的边维护方式决定，错了就得到一张算不出拓扑序的图。
 * - **`viewport` 与配色游标不在内**（#98）：撤销一条构造不该把用户的平移缩放一起退回。
 */

import { describe, expect, it } from 'vitest';
import { ObjType } from '../../src/core/objects/types';
import type { Params } from '../../src/core/objects/params';
import type { Vec2 } from '../../src/core/geometry/vec2';
import { Page } from '../../src/document/page';
import { GRID_MODE } from '../../src/io/gsb/model';
import { affectedIds, capture, install, sameSnapshots, touchedIds } from '../../src/command/state';

const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const noParams = (type: ObjType): Params => ({ type, value: {} } as Params);
const newPage = () => Page.blank({ size: { width: 800, height: 600 }, scale: 40 });

const add = (page: Page, params: Params, parents: readonly number[] = []): number => {
  const r = page.add(params, parents);
  expect(r.ok).toBe(true);
  return r.id;
};

/**
 * `A—B` 线段、挂在它上面的点、`A`+`B` 的中点，再加一个与谁都不相干的 `C`。
 * 中点特意**不**以线段为父（内核的中点签名收两点）：级联于是只跟着真实的依赖边走，
 * 删掉线段能带走线上的点却带不走中点——这正是「闭包」与「看起来相关的东西」的区别。
 */
function fixture() {
  const page = newPage();
  const A = add(page, free(0, 0));
  const B = add(page, free(4, 0));
  const seg = add(page, noParams(ObjType.SEGMENT), [A, B]);
  const onSeg = add(page, { type: ObjType.POINT_ON_PATH, value: { t: 0.5 } }, [seg]);
  const mid = add(page, noParams(ObjType.MIDPOINT), [A, B]);
  const C = add(page, free(9, 7));
  return { page, A, B, seg, onSeg, mid, C };
}

const sorted = (ids: readonly number[]): number[] => [...ids].sort((x, y) => x - y);

const move = (page: Page, id: number, from: Vec2, to: Vec2): void => {
  expect(page.apply([{ kind: 'endMove', id, from, to }]).ok).toBe(true);
};

const geom = (page: Page, id: number) => page.scene.node(id)?.geometry ?? null;
const state = (page: Page, id: number) => page.scene.node(id)?.state ?? null;

describe('受影响集合：「最小」= 依赖闭包', () => {
  it('根自身与它的全部后代，别的对象一格都不进', () => {
    const { page, A, seg, onSeg, mid, C } = fixture();
    expect(sorted(affectedIds(page, [A]))).toEqual(sorted([A, seg, onSeg, mid]));
    expect(affectedIds(page, [A])).not.toContain(C);
  });

  it('给出去的是拓扑序：父一定排在子之前（装回时 `addNode` 才有条可挂）', () => {
    const { page, A, seg, onSeg } = fixture();
    const order = affectedIds(page, [A]);
    expect(order.indexOf(A)).toBeLessThan(order.indexOf(seg));
    expect(order.indexOf(seg)).toBeLessThan(order.indexOf(onSeg));
  });

  it('两个根共享后代时不重复计数', () => {
    const { page, A, B, seg, onSeg, mid } = fixture();
    expect(sorted(affectedIds(page, [A, B]))).toEqual(sorted([A, B, seg, onSeg, mid]));
  });

  it('不在图里的根被忽略而不是报错（撤销的一条命令可能撞上已经没了的对象）', () => {
    const { page } = fixture();
    expect(affectedIds(page, [9999])).toEqual([]);
  });
});

describe('capture / install：撤销是赋值', () => {
  it('装回事前快照后，几何拿回的是同一个对象——根本没有重新求值', () => {
    const { page, A, seg, mid } = fixture();
    const before = capture(page, affectedIds(page, [A]));
    const gA = before.objects.get(A)!.node.geometry;
    const gMid = before.objects.get(mid)!.node.geometry;

    move(page, A, { x: 0, y: 0 }, { x: 6, y: 2 });
    expect(geom(page, mid)).not.toBe(gMid);
    const after = capture(page, affectedIds(page, [A]));

    install(page, before, after);
    expect(geom(page, A)).toBe(gA);
    expect(geom(page, mid)).toBe(gMid);
    expect(geom(page, seg)).toBe(before.objects.get(seg)!.node.geometry);
  });

  it('状态与退化原因也逐字装回（3.3 的「曾经无效」不能靠重算猜回来）', () => {
    const page = newPage();
    const A = add(page, free(0, 0));
    const B = add(page, free(0, 0));
    const seg = add(page, noParams(ObjType.SEGMENT), [A, B]);
    const before = capture(page, [seg]);
    expect(state(page, seg)).toBe('invalid');
    expect(before.objects.get(seg)!.node.degenerate).not.toBeNull();

    move(page, B, { x: 0, y: 0 }, { x: 4, y: 0 });
    expect(state(page, seg)).toBe('valid');
    install(page, before, capture(page, [seg]));
    expect(state(page, seg)).toBe('invalid');
    expect(page.scene.node(seg)!.degenerate).toBe(before.objects.get(seg)!.node.degenerate);
  });

  it('快照存的是 meta 的副本：事后就地改写碰不到它', () => {
    const { page, A } = fixture();
    const snap = capture(page, [A]);
    const meta = snap.objects.get(A)!.meta;
    const { label, lineWidth, flags } = { label: meta.label, lineWidth: meta.style.lineWidth, flags: meta.flags };

    page.setLabel(A, '甲');
    page.setStyle(A, { lineWidth: 9 });
    page.setVisible([A], false);
    page.setLocked([A], true);

    expect(meta.label).toBe(label);
    expect(meta.style.lineWidth).toBe(lineWidth);
    expect(meta.flags).toBe(flags);
    // 反方向也要成立：装回快照不能把这份副本的引用交回文档，否则下一次改写就顺着引用改了栈里那格
    install(page, snap, snap);
    expect(page.meta.get(A)).not.toBe(meta);
    page.setLabel(A, '乙');
    expect(meta.label).toBe(label);
  });

  it('闭包外的对象连快照都不进，所以它后来被人改过也不会被撤销抹掉', () => {
    const { page, A, C } = fixture();
    const before = capture(page, affectedIds(page, [A]));
    move(page, A, { x: 0, y: 0 }, { x: 1, y: 1 });
    move(page, C, { x: 9, y: 7 }, { x: 2, y: 3 });
    const gC = geom(page, C);
    const after = capture(page, affectedIds(page, [A]));
    expect(before.objects.has(C)).toBe(false);
    expect(after.objects.has(C)).toBe(false);

    install(page, before, after);
    expect(geom(page, A)).toBe(before.objects.get(A)!.node.geometry);
    expect(geom(page, C)).toBe(gC);
  });

  it('快照里没有的格子就是「当时这一格没有对象」：新建与删除共用一套机制', () => {
    const page = newPage();
    const A = add(page, free(1, 1));
    expect(capture(page, [A, 4242]).objects.has(4242)).toBe(false);
    expect(capture(page, [A]).objects.size).toBe(1);
  });
});

describe('install 的两段顺序', () => {
  it('删除按逆拓扑序走：孩子先出门，父的 child 列表才不会留下断边', () => {
    const { page, A, B, seg, onSeg, mid, C } = fixture();
    const before = capture(page, affectedIds(page, [A]));
    page.remove([seg]);
    // 级联只跟着依赖边：线上的点走了，中点不受牵连（它的父是那两个点，不是线段）
    expect(page.scene.has(onSeg)).toBe(false);
    expect(page.scene.has(mid)).toBe(true);
    const after = capture(page, affectedIds(page, [A]));

    install(page, before, after);
    expect(page.scene.has(seg)).toBe(true);
    expect(page.scene.parentsOf(onSeg)).toEqual([seg]);
    // 快照之外的格子一张都不动：`B` 与不相干的 `C` 都还在原地
    expect(sorted(page.scene.idsInDepOrder())).toEqual(sorted([A, B, C, seg, onSeg, mid]));

    install(page, after, before);
    expect(page.scene.has(seg)).toBe(false);
    expect(page.scene.has(onSeg)).toBe(false);
    // 图仍然是可拓扑排序的：断边会在这里以「少一格」或死循环的形式暴露
    expect(sorted(page.scene.idsInDepOrder())).toEqual(sorted([A, B, C, mid]));
  });

  it('装回按拓扑序：父先到图里，`addNode` 才有条可挂', () => {
    const { page, A, seg, onSeg, mid } = fixture();
    const after = capture(page, affectedIds(page, [A]));
    page.remove([seg]);
    const before = capture(page, affectedIds(page, [A]));
    expect(before.objects.has(onSeg)).toBe(false);

    install(page, after, before);
    expect(state(page, onSeg)).toBe('valid');
    expect(geom(page, onSeg)).toBe(after.objects.get(onSeg)!.node.geometry);
    expect(geom(page, mid)).toBe(after.objects.get(mid)!.node.geometry);
  });

  it('级联删除把 meta 一起收走，装回也一起带回来（配色与标签不许残留）', () => {
    const page = newPage();
    const A = add(page, free(0, 0));
    const B = add(page, free(4, 0));
    const before = capture(page, affectedIds(page, [A, B]));

    const seg = add(page, noParams(ObjType.SEGMENT), [A, B]);
    const onSeg = add(page, { type: ObjType.POINT_ON_PATH, value: { t: 0.25 } }, [seg]);
    page.setLabel(onSeg, 'P');
    page.setStyle(onSeg, { lineWidth: 7 });
    const after = capture(page, affectedIds(page, [A, B]));

    page.remove([seg]);
    expect(page.scene.has(onSeg)).toBe(false);
    expect(page.meta.has(onSeg)).toBe(false);

    install(page, after, before);
    expect(page.labelOf(onSeg)).toBe('P');
    expect(page.styleOf(onSeg).lineWidth).toBe(7);

    install(page, before, after);
    expect(page.scene.has(seg)).toBe(false);
    expect(page.meta.has(onSeg)).toBe(false);
  });
});

describe('页级快照：哪些字段属于文档，哪些属于观看方式', () => {
  it('视口（缩放、平移原点）不在快照里——撤销一条构造不该把用户的平移一起退回（#98）', () => {
    const { page, A } = fixture();
    const before = capture(page, [A]);
    page.setViewport({ ...page.viewport, origin: { x: 3, y: 2 }, scale: 120 });
    const after = capture(page, [A]);

    install(page, before, after);
    expect(page.scale).toBe(120);
    expect(page.view.scale).toBe(120);
    expect(page.viewport.origin).toEqual({ x: 3, y: 2 });
  });

  it('网格图案、底色、页标志、口径都在快照里：它们是文档内容', () => {
    const { page, A } = fixture();
    const before = capture(page, [A]);
    page.setGridMode(GRID_MODE.polar);
    page.setPageFlag('showAxes', !page.pageFlag('showAxes'));
    page.setCaliber({ gridSpacing: 3, decimals: 5 });
    const after = capture(page, [A]);
    expect(sameSnapshots(before, after)).toBe(false);

    install(page, before, after);
    expect(page.view.gridMode).toBe(before.page.gridMode);
    expect(page.flags).toBe(before.page.flags);
    expect(page.docs.gridSpacing).toBe(before.page.docs.gridSpacing);
    expect(page.docs.defaultDecimals).toBe(before.page.docs.defaultDecimals);
  });

  it('页名跟着走（重命名一页之后撤销，名字退回）', () => {
    const { page, A } = fixture();
    const before = capture(page, [A]);
    page.name = '第二页';
    install(page, before, capture(page, [A]));
    expect(page.name).toBe(before.page.name);
  });
});

describe('sameSnapshots：什么时候算「什么都没改」', () => {
  it('没有改动 ⇒ 等价（`commit` 据此不把空操作记成一格）', () => {
    const { page, A } = fixture();
    const a = capture(page, [A]);
    const b = capture(page, [A]);
    expect(sameSnapshots(a, b)).toBe(true);
  });

  it('键集合不同就不等价', () => {
    const { page, A, B } = fixture();
    expect(sameSnapshots(capture(page, [A]), capture(page, [A, B]))).toBe(false);
  });

  it('params 与 meta 的改动都算改动', () => {
    const { page, A } = fixture();
    const before = capture(page, [A]);
    move(page, A, { x: 0, y: 0 }, { x: 0, y: 0.001 });
    expect(sameSnapshots(before, capture(page, [A]))).toBe(false);

    const still = capture(page, [A]);
    page.setLabel(A, `${still.objects.get(A)!.meta.label}x`);
    expect(sameSnapshots(still, capture(page, [A]))).toBe(false);
  });

  it('值没变但换了引用也算变：宁可多一格没人反应的台阶，不静默丢掉一次真改动', () => {
    const { page, A } = fixture();
    const before = capture(page, [A]);
    // 同一个坐标再写一遍：`replaceParams` 造的是新对象，引用不同 ⇒ 记成一格（快照注释里的取舍）
    move(page, A, { x: 0, y: 0 }, { x: 0, y: 0 });
    expect(geom(page, A)).not.toBe(before.objects.get(A)!.node.geometry);
    expect(sameSnapshots(before, capture(page, [A]))).toBe(false);
  });

  it('touchedIds 是两个方向的并集：一边有另一边没有的，正是被建出来或被删掉的那些', () => {
    const { page, A, B } = fixture();
    const only = capture(page, [A]);
    const both = capture(page, [A, B]);
    expect(touchedIds(only, both).sort((x, y) => x - y)).toEqual([A, B]);
    expect(touchedIds(both, only).sort((x, y) => x - y)).toEqual([A, B]);
    expect(touchedIds(only, only)).toEqual([A]);
  });
});
