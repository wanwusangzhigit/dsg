/**
 * 意图 → 命令（agents.md 5 与 6 的接缝，第 12 章禁止事项 3 的唯一落点）。
 *
 * 这里刻意分成两种写法：
 * - **事件序列要紧的地方**（拖动中途 vs 松手）跑在 `test/interaction/helpers.ts` 那台真状态机上，
 *   只把「intent 落地」那一步换成 `commitIntents`。另抄一遍「事件怎么发」只能证明抄的那份没问题。
 * - **标签与判据**是纯函数，直接喂意图列表，不必绕一圈鼠标事件。
 *
 * 钉住的一句话：`liveMove` 这一帧**画面要跟着手走、栈上一格都不许加**。
 * 只做前一半是「撤销能回到起点但拖动没反馈」，只做后一半就是规范明令禁止的那本烂账。
 * 还有第二句：一段拖动若没等到松手（Esc、点了别处、一个空批次），那一点位移必须**装回去**——
 * 它在栈上没有记录，留在文档里就是一笔撤销不到的暗账（2.16）。
 */

import { describe, expect, it } from 'vitest';
import { ObjType } from '../../src/core/objects/types';
import type { Params } from '../../src/core/objects/params';
import { Page } from '../../src/document/page';
import type { ToolIntent } from '../../src/interaction/intents';
import type { ApplyOutcome } from '../../src/interaction/apply';
import { toolOrThrow } from '../../src/interaction/tools';
import { addParam, atScreen, Harness, midY, NO_SNAP, numOf, trackOf, W } from '../interaction/helpers';
import { commitIntents, stackable } from '../../src/command/intents';
import { DragAnchor } from '../../src/command/drag_anchor';
import { History } from '../../src/command/history';
import { SLIDER_TRACK_PX } from '../../src/render/theme';
import { setOf } from './page_set';

const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const noParams = (type: ObjType): Params => ({ type, value: {} } as Params);
const onPath = (t: number): Params => ({ type: ObjType.POINT_ON_PATH, value: { t } } as Params);
const newPage = () => Page.blank({ size: { width: 800, height: 600 }, scale: 40 });

const construct = (type: ObjType, parents: readonly (number | { x: number; y: number })[]): ToolIntent => ({
  kind: 'construct',
  type,
  parents,
  params: noParams(type)
});

/** 一个装了撤销栈的交互现场：外壳的 `accept()` 干的就是这一行 */
function wired(tool: string): { h: Harness; history: History; page: Page } {
  const h = new Harness(toolOrThrow(tool));
  h.snap = NO_SNAP;
  const history = new History();
  const anchor = new DragAnchor();
  h.applyIntents = (intents) => commitIntents(h.page, history, intents, anchor);
  return { h, history, page: h.page };
}

/** 点的当前位置（拖动是否真的跟着手走的判据） */
const at = (page: Page, id: number): { x: number; y: number } => {
  const g = page.scene.geometryOf(id);
  if (g === null || g.kind !== 'point') throw new Error(`#${id} 不是点`);
  return g.p;
};

const kindsOf = (h: Harness, kind: ToolIntent['kind']): number => h.sentIntents.filter((i) => i.kind === kind).length;

describe('禁止事项 3：拖动中间态不入栈', () => {
  it('按下与拖动的那几帧一合格都不加，松手那一下才有一条', () => {
    const { h, history, page } = wired('select');
    const A = page.add(free(0, 0)).id;

    h.down(W(0, 0));
    expect(history.depth).toBe(0);

    h.moveTo(W(1, 1));
    expect(kindsOf(h, 'liveMove')).toBe(1);
    expect(history.depth).toBe(0);
    // 画面跟着手走：这一帧确实改了文档，只是没记账
    expect(at(page, A)).toEqual({ x: 1, y: 1 });

    h.up(W(2, 2));
    expect(kindsOf(h, 'endMove')).toBe(1);
    expect(history.depth).toBe(1);
    expect(history.undoLabel()).toBe('移动 A');
    expect(at(page, A)).toEqual({ x: 2, y: 2 });

    history.undo(setOf(page));
    expect(at(page, A)).toEqual({ x: 0, y: 0 });
  });

  it('来回拖同一个点两次也只占一格（合并的是键，不是标签）', () => {
    const { h, history, page } = wired('select');
    const A = page.add(free(0, 0)).id;

    h.drag(W(0, 0), W(3, 0));
    h.drag(W(3, 0), W(3, 4));
    expect(history.depth).toBe(1);

    history.undo(setOf(page));
    // 折成一格之后，撤销回到的是**这两段拖动之前**的位置，而不是第二段的起点
    expect(at(page, A)).toEqual({ x: 0, y: 0 });

    history.redo(setOf(page));
    expect(at(page, A)).toEqual({ x: 3, y: 4 });
  });

  it('拖好几帧再松手：撤销回到按下那一刻，而不是上一帧（事前快照拍在拖动开始处）', () => {
    const { h, history, page } = wired('select');
    const A = page.add(free(0, 0)).id;
    const B = page.add(free(4, 0)).id;
    const S = page.add(noParams(ObjType.SEGMENT), [A, B]).id;

    const startA = page.scene.node(A)!.params;
    const startS = page.scene.node(S)!.geometry;

    h.down(W(0, 0));
    for (const p of [W(0.5, 0), W(1, 0.5), W(1.5, 1), W(2, 2)]) h.moveTo(p);
    expect(kindsOf(h, 'liveMove')).toBe(4);
    expect(history.depth).toBe(0);

    h.up(W(6, 3));
    expect(history.depth).toBe(1);
    expect(at(page, A)).toEqual({ x: 6, y: 3 });

    history.undo(setOf(page));
    expect(at(page, A)).toEqual({ x: 0, y: 0 });
    // 拍下的是第一帧之前的那一格：装回来连引用都是同一个（四帧 live 谁都没进过栈）
    expect(page.scene.node(A)!.params).toBe(startA);
    expect(page.scene.node(S)!.geometry).toBe(startS);
  });

  it('拖动没松手就换了一件事（按 Esc）：起点装回，栈上不会留下半条命令', () => {
    const { h, history, page } = wired('select');
    const A = page.add(free(0, 0)).id;

    h.down(W(0, 0));
    h.moveTo(W(2, 1));
    expect(at(page, A)).toEqual({ x: 2, y: 1 });
    expect(history.depth).toBe(0);

    // Esc 那一批里没有拖动意图：手上那段的起点必须有个下场。扔掉它 = 留下一次撤销不到的位移
    // （2.16「所有修改型操作可撤销」在这一格就空了），所以「取消一段拖动」等于什么都没发生
    h.press('Escape');
    expect(at(page, A)).toEqual({ x: 0, y: 0 });
    expect(history.depth).toBe(0);

    h.down(W(0, 0));
    h.moveTo(W(1, 0));
    h.up(W(3, 4));
    expect(history.depth).toBe(1);
    expect(at(page, A)).toEqual({ x: 3, y: 4 });

    // 第二次用的是它自己的起点，不是上一段遗留的那一格
    history.undo(setOf(page));
    expect(at(page, A)).toEqual({ x: 0, y: 0 });
  });

  it('一组点一起拖：那不是「同一件事的继续」，两次拖动各占一格', () => {
    const { h, history, page } = wired('select');
    const A = page.add(free(0, 0)).id;
    const B = page.add(free(4, 0)).id;
    page.select([A, B]);

    h.drag(W(0, 0), W(1, 0));
    expect(history.depth).toBe(1);
    expect(history.undoLabel()).toBe('移动 A、移动 B 等 2 项');

    h.drag(W(1, 0), W(2, 0));
    expect(history.depth).toBe(2);
  });

  it('路径点上松手发的是 endSlide：同样进栈，同样撤销得回去', () => {
    const { h, history, page } = wired('select');
    const A = page.add(free(0, 0)).id;
    const B = page.add(free(4, 0)).id;
    const S = page.add(noParams(ObjType.SEGMENT), [A, B]).id;
    const P = page.add(onPath(0.5), [S]).id;
    const before = page.scene.node(P)!.params;

    h.drag(W(2, 0), W(3, 0));
    expect(kindsOf(h, 'liveSlide')).toBe(1);
    expect(kindsOf(h, 'endSlide')).toBe(1);
    expect(history.depth).toBe(1);
    expect(history.undoLabel()).toBe(`移动 ${page.displayNameOf(P)}`);
    expect(page.scene.node(P)!.params).not.toBe(before);

    history.undo(setOf(page));
    // 装回的是同一个 params 对象：撤销没有把 t 重新算一遍
    expect(page.scene.node(P)!.params).toBe(before);
  });

  it('纯选择变更不进栈（选择集不是文档状态）', () => {
    const { h, history, page } = wired('select');
    const A = page.add(free(0, 0)).id;

    h.tap(W(0, 0));
    expect(kindsOf(h, 'select')).toBeGreaterThan(0);
    expect(history.depth).toBe(0);
    expect(page.selection).toEqual([A]);

    h.tap(W(20, 12));
    expect(history.depth).toBe(0);
  });

  it('撤销一次构造：对象消失，而它的编号就此作废（3.2 的永不复用）', () => {
    const { h, history, page } = wired('point');
    h.tap(W(1, 1));
    const first = page.scene.lastId;
    expect(history.undoLabel()).toBe('构造自由点');

    history.undo(setOf(page));
    expect(page.scene.has(first)).toBe(false);

    h.tap(W(5, 5));
    expect(page.scene.lastId).toBe(first + 1);
    expect(page.scene.has(first)).toBe(false);
  });
});

describe('参数滑块（2.5）：拖的是数值，记账口径与拖一个点一模一样', () => {
  /**
   * 这一格值得单独钉：滑块走的是 `replaceParams`，与拖点的 `setPoint` 不是同一条落地通路。
   * 「拖动中间态不入栈」若只在拖点上验证过，换一条通路就得重新保证一次——
   * 尤其是撤销装回的是**按下之前那份 params 对象本身**，数值没有被重算，
   * 于是「夹取/吸附只在 `parameterValue` 一处」这条口径不会因为一次撤销而多算一遍（#29）。
   */
  it('中间帧一格不加，松手那一笔才记账；撤销装回的是按下之前那份参数', () => {
    const { h, history, page } = wired('select');
    const id = addParam(h, { min: 0, max: 10 });
    const before = page.scene.node(id)!.params;

    const track = trackOf(h, id);
    h.down(atScreen(h, track.x, midY(track)));
    expect(history.depth).toBe(0);

    h.moveTo(atScreen(h, track.x + SLIDER_TRACK_PX * 0.25, midY(track)));
    expect(kindsOf(h, 'liveParam')).toBe(1);
    expect(kindsOf(h, 'endParam')).toBe(0);
    expect(history.depth).toBe(0);
    // 画面跟着手走：这一帧确实改了文档，只是没记账
    expect(numOf(h, id)).toBeCloseTo(2.5, 6);

    h.up(atScreen(h, track.x + SLIDER_TRACK_PX * 0.25, midY(track)));
    expect(kindsOf(h, 'endParam')).toBe(1);
    expect(history.depth).toBe(1);
    expect(history.undoLabel()).toBe(`调整滑块 ${page.displayNameOf(id)}`);

    history.undo(setOf(page));
    expect(page.scene.node(id)!.params).toBe(before);
    expect(numOf(h, id)).toBeCloseTo(1, 6);

    history.redo(setOf(page));
    expect(numOf(h, id)).toBeCloseTo(2.5, 6);
  });

  it('来回拖同一个滑块两次只占一格，而撤销回到的是第一段之前', () => {
    const { h, history, page } = wired('select');
    const id = addParam(h, { min: 0, max: 100 });
    const track = trackOf(h, id);

    const slide = (fromPx: number, toPx: number): void => {
      h.down(atScreen(h, track.x + fromPx, midY(track)));
      h.moveTo(atScreen(h, track.x + toPx, midY(track)));
      h.up(atScreen(h, track.x + toPx, midY(track)));
    };

    slide(SLIDER_TRACK_PX, SLIDER_TRACK_PX / 2);
    expect(history.depth).toBe(1);
    expect(numOf(h, id)).toBeCloseTo(50, 4);

    // 合并的键是 `param:${id}`：同一个滑块的下一段，不是新的一件事
    slide(SLIDER_TRACK_PX / 2, 0);
    expect(history.depth).toBe(1);
    expect(numOf(h, id)).toBeCloseTo(0, 4);

    history.undo(setOf(page));
    // 装回的是**第一次按下之前**的那个 1，不是第二段的起点 50（事前快照只拍一次）
    expect(numOf(h, id)).toBeCloseTo(1, 6);
  });

  it('两个滑块各拖一段：那是两件事，两格', () => {
    const { h, history, page } = wired('select');
    const A = addParam(h, { min: 0, max: 10 });
    const B = addParam(h, { min: 0, max: 10, value: 0, anchor: { x: -3, y: -3 } });

    const slide = (id: number, toPx: number): void => {
      const track = trackOf(h, id);
      h.down(atScreen(h, track.x, midY(track)));
      h.moveTo(atScreen(h, track.x + toPx, midY(track)));
      h.up(atScreen(h, track.x + toPx, midY(track)));
    };

    slide(A, SLIDER_TRACK_PX);
    slide(B, SLIDER_TRACK_PX / 2);
    expect(history.depth).toBe(2);
    expect(numOf(h, A)).toBeCloseTo(10, 6);
    expect(numOf(h, B)).toBeCloseTo(5, 6);

    history.undo(setOf(page));
    expect(numOf(h, B)).toBeCloseTo(0, 6);
    expect(numOf(h, A)).toBeCloseTo(10, 6);
  });

  it('没等到松手就按 Esc：数值装回按下之前，栈上不会留下半条命令', () => {
    const { h, history } = wired('select');
    const id = addParam(h, { min: 0, max: 10 });
    const track = trackOf(h, id);

    h.down(atScreen(h, track.x, midY(track)));
    h.moveTo(atScreen(h, track.x + SLIDER_TRACK_PX, midY(track)));
    expect(numOf(h, id)).toBeCloseTo(10, 6);
    expect(history.depth).toBe(0);

    // 这半格的位移在栈上没有记录，留在文档里就是一笔撤销不到的暗账（2.16）
    h.press('Escape');
    expect(numOf(h, id)).toBeCloseTo(1, 6);
    expect(history.depth).toBe(0);
  });
});

/**
 * 手喂意图批次的地方不需要拖动起点：这些批次里没有 `live*` 帧，起点必然是空的。
 * 每次给一个新的 `DragAnchor`，用例之间就不共享那格可变状态。
 */
const feed = (page: Page, history: History, intents: readonly ToolIntent[]): ApplyOutcome =>
  commitIntents(page, history, intents, new DragAnchor());

describe('stackable：什么才配进栈', () => {
  it('只有 construct 与 endMove、endSlide、endParam 这四种', () => {
    const move = (id: number): ToolIntent => ({ kind: 'liveMove', id, to: { x: 0, y: 0 } });
    expect(stackable([move(1)])).toBe(false);
    expect(stackable([{ kind: 'liveSlide', id: 1, to: { x: 0, y: 0 } }])).toBe(false);
    // 滑块那一通路同样是「中间态不算一件事」：判据取自 kind，不是取自对象种类
    expect(stackable([{ kind: 'liveParam', id: 1, value: 2 }])).toBe(false);
    expect(stackable([{ kind: 'endParam', id: 1, from: 1, value: 2 }])).toBe(true);
    expect(stackable([{ kind: 'select', ids: [1], mode: 'replace' }])).toBe(false);
    expect(stackable([construct(ObjType.FREE_POINT, [])])).toBe(true);
    expect(stackable([{ kind: 'endMove', id: 1, from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }])).toBe(true);
    expect(stackable([{ kind: 'endSlide', id: 1, from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }])).toBe(true);
  });

  it('混着选择变更的一批照旧进栈：判据是「有没有」，不是「只有没有别的」', () => {
    expect(stackable([{ kind: 'select', ids: [1], mode: 'replace' }, { kind: 'endMove', id: 1, from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }])).toBe(true);
  });

  it('空批次什么都不做，也不留命令', () => {
    const page = newPage();
    const history = new History();
    expect(stackable([])).toBe(false);
    expect(feed(page, history, []).ok).toBe(true);
    expect(history.depth).toBe(0);
  });
});

describe('撤销菜单上那一句（第 6 章留给 `label` 的显示位）', () => {
  /** 两个点的一页纸：标签按 2.1 走 A、B，构造与拖动都有现成的名字可报 */
  function twoPoints() {
    const page = newPage();
    const history = new History();
    const A = page.add(free(0, 0)).id;
    const B = page.add(free(4, 0)).id;
    return { page, history, A, B };
  }

  it('构造报类型名', () => {
    const { page, history, A, B } = twoPoints();
    feed(page, history, [construct(ObjType.MIDPOINT, [A, B])]);
    expect(history.undoLabel()).toBe('构造中点');
  });

  it('拖动报对象的显示名', () => {
    const { page, history, A } = twoPoints();
    feed(page, history, [{ kind: 'endMove', id: A, from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }]);
    expect(history.undoLabel()).toBe('移动 A');
  });

  it('一次事件干了两件事：列前两个再说总数，而不是在一格里塞八个名字', () => {
    const page = newPage();
    const history = new History();
    const A = page.add(free(0, 0)).id;
    const B = page.add(free(4, 0)).id;
    feed(page, history, [
      { kind: 'endMove', id: A, from: { x: 0, y: 0 }, to: { x: 1, y: 1 } },
      { kind: 'endMove', id: B, from: { x: 4, y: 0 }, to: { x: 5, y: 1 } }
    ]);
    expect(history.undoLabel()).toBe('移动 A、移动 B 等 2 项');
    expect(history.depth).toBe(1);
  });

  it('重复的名字不列两遍（同一次拖动里两个对象撞成同名是可能的）', () => {
    const page = newPage();
    const history = new History();
    const A = page.add(free(0, 0)).id;
    const B = page.add(free(4, 0)).id;
    page.setLabel(B, 'A');
    feed(page, history, [
      { kind: 'endMove', id: A, from: { x: 0, y: 0 }, to: { x: 1, y: 1 } },
      { kind: 'endMove', id: B, from: { x: 4, y: 0 }, to: { x: 5, y: 1 } }
    ]);
    expect(history.undoLabel()).toBe('移动 A');
  });

  it('意图的返回值原样交回调用方：命令层不参与成败判断', () => {
    const page = newPage();
    const history = new History();
    const A = page.add(free(0, 0)).id;
    const out = feed(page, history, [{ kind: 'endMove', id: A, from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }]);
    expect(out).toEqual({ ok: true, ids: [A] });
  });
});
