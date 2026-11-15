/**
 * 动画层（2.15，M5-D）的单测。
 *
 * 这一层是**纯的**：时间由调用者递进来，没有 rAF、没有 `performance.now()`（`animation.ts` 头第 1 条）。
 * 正因为纯，「播放三秒之后那个参数该落在区间哪一处」这种断言可以在 node 里逐帧核对——
 * 换成 rAF 驱动就只能等到真时间过去，而那既慢又不可复现。
 *
 * 钉住的四类事：
 * ① **时钟的数学**：相位折算（一次 / 循环 / 往返）与缓动曲线的端点、单调性；
 * ② **驱动量判据只有一处**（#116）：2.15 的两种驱动（参数、路径上的点）之外一律不给区间，
 *    无限定义域（直线、射线）也不给——没有尽头就没有「走完一格」；
 * ③ **一帧都不进撤销栈**（禁止事项 3 换了主语）：`advance` 只写 params，停止就装回；
 * ④ **统一时钟**：多条轨道共用一个 `clock`，各自的时长与倍率只改自己那一格的相位。
 */

import { describe, expect, it } from 'vitest';
import { ObjType } from '../../src/core/objects/types';
import { RpnOp } from '../../src/core/expression/rpn';
import type { Params } from '../../src/core/objects/params';
import { Page } from '../../src/document/page';
import {
  ANIM_DURATION,
  ANIM_EASES,
  ANIM_LOOPS,
  ANIM_RATE_PRESETS,
  Animator,
  MAX_FRAME_SECONDS,
  animatableOf,
  easeCurve,
  loopShape,
  trackDone,
  trackValue,
  writeAnimValue,
  type AnimConfig,
  type AnimEase,
  type AnimLoop
} from '../../src/document/animation';

const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const path = (type: ObjType): Params => ({ type, value: {} } as Params);
const onPath = (t: number): Params => ({ type: ObjType.POINT_ON_PATH, value: { t } } as Params);
/** `min:0 / max:2`、起点 1：三个数分开，才知道「区间」与「原值」在实现里没有被混用 */
const param = (min = 0, max = 2, value = 1): Params => ({
  type: ObjType.PARAMETER,
  value: { value, min, max, step: 0, decimals: 2, anchor: { x: 0, y: 0 } }
} as Params);

const newPage = (): Page => Page.blank({ size: { width: 800, height: 600 }, scale: 40 });

/** 一条计算（常数 3）。它的值是求值出来的——写它等于往文档里伪造一个假数 */
const calculation = (): Params => ({
  type: ObjType.CALCULATION,
  value: { decimals: 2, anchor: { x: 0, y: 0 }, angleUnit: 'rad', expr: [{ op: RpnOp.PUSH_NUMBER, value: 3 }] }
});

/** 一条线段与它上面的一个点（有限定义域 [0,1]）。返回这两个 id */
function withOnPath(page: Page): { seg: number; spot: number } {
  const a = page.add(free(0, 0), []).id;
  const b = page.add(free(4, 0), []).id;
  const seg = page.add(path(ObjType.SEGMENT), [a, b]).id;
  const spot = page.add(onPath(0.25), [seg]).id;
  return { seg, spot };
}

/** 参数此刻的原始数（不是求值后夹过的那一个——#29 的分工） */
function valueOf(page: Page, id: number): number {
  return (page.scene.node(id)?.params.value as { value: number }).value;
}
function tOf(page: Page, id: number): number {
  return (page.scene.node(id)?.params.value as { t: number }).t;
}

/**
 * 假外壳：只记三件事——重画被调了几次、播放状态变了几次、`page()` 现在给的是哪一页。
 * 换页要能换，因为 `Animator` 拿的是函数而不是值（`AnimatorHooks.page` 的那条注释）。
 */
function rig(page: Page) {
  const state = { page, repaints: 0, plays: <boolean[]>[] };
  const anim = new Animator({
    page: () => state.page,
    repaint: () => {
      state.repaints += 1;
    },
    onPlay: (playing) => state.plays.push(playing)
  });
  return { anim, state };
}

describe('缓动曲线', () => {
  it('四条曲线都严格过两端（起点不动、终点到位）', () => {
    for (const { value } of ANIM_EASES) {
      expect(easeCurve(value, 0), value).toBe(0);
      expect(easeCurve(value, 1), value).toBe(1);
    }
  });

  it('每条都单调不减（动画不许倒退着走，除非用户把区间反着填）', () => {
    for (const { value } of ANIM_EASES) {
      let prev = -1;
      for (let i = 0; i <= 100; i++) {
        const y = easeCurve(value, i / 100);
        expect(y >= prev, `${value} 在 ${i / 100}`).toBe(true);
        prev = y;
      }
    }
  });

  it('匀速就是恒等；加速在前半程慢、减速在前半程快、S 形两头都慢', () => {
    expect(easeCurve('linear', 0.25)).toBe(0.25);
    expect(easeCurve('easeIn', 0.5)).toBe(0.25);
    expect(easeCurve('easeOut', 0.5)).toBe(0.75);
    expect(easeCurve('easeInOut', 0.5)).toBe(0.5);
    expect(easeCurve('easeInOut', 0.25)).toBeLessThan(0.25);
    expect(easeCurve('easeInOut', 0.75)).toBeGreaterThan(0.75);
  });

  it('输入夹进 [0,1]：界面上给出的越界相位不会算出越界的值', () => {
    expect(easeCurve('easeIn', -3)).toBe(0);
    expect(easeCurve('easeIn', 7)).toBe(1);
  });
});

describe('循环模式（2.15 的一次 / 循环 / 往返）', () => {
  it('一次：走不完就停在终点，倒着来也停在起点', () => {
    expect(loopShape('once', 0)).toBe(0);
    expect(loopShape('once', 0.4)).toBe(0.4);
    expect(loopShape('once', 1)).toBe(1);
    expect(loopShape('once', 1.7)).toBe(1);
    expect(loopShape('once', -0.5)).toBe(0);
  });

  it('循环：取小数部分，绕多少圈都回到起点', () => {
    expect(loopShape('loop', 0)).toBe(0);
    expect(loopShape('loop', 0.25)).toBe(0.25);
    expect(loopShape('loop', 1)).toBe(0);
    expect(loopShape('loop', 1.75)).toBe(0.75);
    expect(loopShape('loop', 3.5)).toBe(0.5);
  });

  it('往返：两格一周期，第二格是倒着回去的', () => {
    for (const [p, want] of [[0, 0], [0.5, 0.5], [1, 1], [1.5, 0.5], [2, 0], [2.5, 0.5]] as const) {
      expect(loopShape('bounce', p), String(p)).toBe(want);
    }
  });

  it('非有限数退回起点（NaN 进轨道就会把那条轨道永久停在 NaN 上）', () => {
    for (const { value } of ANIM_LOOPS) {
      expect(loopShape(value, Number.NaN), value).toBe(0);
      expect(loopShape(value, Number.POSITIVE_INFINITY), value).toBe(0);
    }
  });

  it('三种模式在 p=0 时都是起点：暂停后重播不会跳一格', () => {
    for (const { value } of ANIM_LOOPS) expect(loopShape(value, 0), value).toBe(0);
  });
});

describe('轨道的值', () => {
  const track = (over: Partial<{ duration: number; loop: AnimLoop; ease: AnimEase; from: number; to: number; speed: number }>) => ({
    id: 1,
    driver: 'parameter' as const,
    from: 0,
    to: 10,
    duration: 4,
    loop: 'loop' as AnimLoop,
    ease: 'linear' as AnimEase,
    speed: 1,
    ...over
  });

  it('时长决定走完整格要几秒，对象自带倍率按比例缩', () => {
    expect(trackValue(track({}), 0)).toBe(0);
    expect(trackValue(track({}), 1)).toBe(2.5);
    expect(trackValue(track({}), 4)).toBe(0);
    expect(trackValue(track({ speed: 2 }), 1)).toBe(5);
    expect(trackValue(track({ duration: 1 }), 0.5)).toBe(5);
  });

  it('区间可以反着填：从 10 走到 0 是一条合法的路', () => {
    expect(trackValue(track({ from: 10, to: 0 }), 1)).toBe(7.5);
  });

  it('时长为 0 或负数时退回默认时长，而不是除出 Infinity', () => {
    const fallback = trackValue(track({ duration: ANIM_DURATION.def }), 1);
    expect(trackValue(track({ duration: 0 }), 1)).toBe(fallback);
    expect(trackValue(track({ duration: -4 }), 1)).toBe(fallback);
  });

  it('倍率为 0 时按 1 处理（0 是「没配过」而不是「冻住」）', () => {
    expect(trackValue(track({ speed: 0 }), 1)).toBe(trackValue(track({ speed: 1 }), 1));
  });

  it('一次模式下走完就钉在终点，之后多久都不动', () => {
    expect(trackValue(track({ loop: 'once' }), 4)).toBe(10);
    expect(trackValue(track({ loop: 'once' }), 400)).toBe(10);
    expect(trackDone(track({ loop: 'once' }), 4)).toBe(true);
    expect(trackDone(track({ loop: 'once' }), 3.9)).toBe(false);
  });

  it('循环与往返永远走不完——那是它们的定义', () => {
    for (const loop of ['loop', 'bounce'] as const) {
      expect(trackDone(track({ loop }), 1e6), loop).toBe(false);
    }
  });
});

describe('驱动量判据（判据只在这一处，#116）', () => {
  it('参数：区间是它自己的 [min,max]，原值与倍率一起报出来', () => {
    const page = newPage();
    const p = page.add(param(-1, 5, 2), []).id;
    page.setAnimation([p], true, 3);
    expect(animatableOf(page, p)).toEqual({ driver: 'parameter', from: -1, to: 5, current: 2, speed: 3 });
  });

  it('区间坏掉的参数不动画：min ≥ max 与非有限数都算数据问题', () => {
    const page = newPage();
    const bad = page.add(param(2, 2, 1), []).id;
    const wide = page.add(param(0, Number.POSITIVE_INFINITY, 1), []).id;
    expect(animatableOf(page, bad)).toBeNull();
    expect(animatableOf(page, wide)).toBeNull();
  });

  it('路径上的点：区间是宿主曲线参数定义域；线段与圆都是 [0,1]', () => {
    const page = newPage();
    const { spot } = withOnPath(page);
    expect(animatableOf(page, spot)?.driver).toBe('path');
    expect(animatableOf(page, spot)?.from).toBe(0);
    expect(animatableOf(page, spot)?.to).toBe(1);
    const a = page.add(free(0, 0), []).id;
    const r = page.add(free(2, 0), []).id;
    const circle = page.add(path(ObjType.CIRCLE_CP), [a, r]).id;
    const onCircle = page.add(onPath(0.1), [circle]).id;
    expect(animatableOf(page, onCircle)).toMatchObject({ driver: 'path', from: 0, to: 1 });
  });

  it('直线与射线的定义域是无限的：没有尽头就没有区间可填', () => {
    for (const kind of [ObjType.LINE, ObjType.RAY] as const) {
      const page = newPage();
      const a = page.add(free(0, 0), []).id;
      const b = page.add(free(4, 0), []).id;
      const road = page.add(path(kind), [a, b]).id;
      const spot = page.add(onPath(0.5), [road]).id;
      expect(animatableOf(page, spot), String(kind)).toBeNull();
    }
  });

  it('其余一切都不当驱动：派生点是求出来的、度量与计算是求出来的、自由点是 2.9 的「移动」', () => {
    const page = newPage();
    const a = page.add(free(1, 2), []).id;
    const b = page.add(free(4, 6), []).id;
    const seg = page.add(path(ObjType.SEGMENT), [a, b]).id;
    // 中点也是点，但它的位置由两个端点算出来：能动的那种点只有「落在一条路径上」的那一种（`POINT_ON_PATH`）
    const mid = page.add(path(ObjType.MIDPOINT), [seg]).id;
    const m = page.add({ type: ObjType.MEASURE_DISTANCE, value: { decimals: 2, anchor: { x: 0, y: 0 } } } as Params, [a, b]).id;
    const calc = page.add(calculation(), []).id;
    for (const id of [a, b, mid, m, calc]) expect(animatableOf(page, id), String(id)).toBeNull();
    // 不存在的 id 也是 null（撤销撤掉了这一格时，轨道自己就从表里掉出去）
    expect(animatableOf(page, 9999)).toBeNull();
  });
});

describe('写驱动量', () => {
  it('参数写的是原始数：夹进区间是求值口径的事，不在这里先算一遍（#29）', () => {
    const page = newPage();
    const p = page.add(param(0, 2, 1), []).id;
    expect(writeAnimValue(page, p, 9)).toBe(true);
    expect(valueOf(page, p)).toBe(9);
    // 求值给出的几何却是夹过的：文档里存 9，画面上按 2 处理，两处各按各的口径负责
    expect(page.scene.node(p)?.geometry).not.toBeNull();
  });

  it('路径上的点先夹回定义域：t 越界时内核会直接判这个对象无效', () => {
    const page = newPage();
    const { spot } = withOnPath(page);
    expect(writeAnimValue(page, spot, 1.75)).toBe(true);
    expect(tOf(page, spot)).toBeLessThanOrEqual(1);
    expect(page.scene.node(spot)?.geometry).not.toBeNull();
  });

  it('不能动画的格子、非有限的数、不存在的 id 都返回 false 而不是抛（禁止事项 6）', () => {
    const page = newPage();
    const a = page.add(free(0, 0), []).id;
    const { spot } = withOnPath(page);
    expect(writeAnimValue(page, a, 0.5)).toBe(false);
    expect(writeAnimValue(page, spot, Number.NaN)).toBe(false);
    expect(writeAnimValue(page, 9999, 0.5)).toBe(false);
  });
});

describe('播放器：起停与那一格基线', () => {
  it('没人报名与报了名都动画不了，是两句话', () => {
    const page = newPage();
    const { anim } = rig(page);
    expect(anim.start()).toEqual({ ok: false, why: 'nobody' });
    // 直接写 meta 报名一个自由点（动作层拦得住，容器层拦不住：文件里读来这样一个位也要能走下去）
    const a = page.add(free(1, 1), []).id;
    page.setAnimation([a], true);
    expect(anim.start()).toEqual({ ok: false, why: 'unusable' });
    expect(anim.playing).toBe(false);
  });

  it('起播记下原值，播放中逐帧写文档，停止就装回（2.15 最后一句）', () => {
    const page = newPage();
    const { spot } = withOnPath(page);
    const p = page.add(param(0, 2, 1), []).id;
    page.setAnimation([spot, p], true);
    const { anim, state } = rig(page);
    expect(anim.start()).toEqual({ ok: true, tracks: 2 });
    expect(state.plays).toEqual([true]);
    expect(anim.restorable).toBe(true);
    expect(anim.advance(0.25)).toBe(2);
    // 帧值是**按区间绝对算出来的**（`from + (to-from)·相位`）：点的第一格落在 0 而不是「0.25 再加一点」。
    // 只有「绝对」才谈得上停止时装回（基线那份），也只有「绝对」两条轨道才共用得了一个时钟。
    expect([tOf(page, spot), valueOf(page, p)]).toEqual([0.0625, 0.125]);
    expect(state.repaints).toBe(1);
    anim.stop();
    expect([tOf(page, spot), valueOf(page, p)]).toEqual([0.25, 1]);
    expect([anim.playing, anim.restorable, anim.elapsed]).toEqual([false, false, 0]);
    expect(state.plays).toEqual([true, false]);
  });

  it('不在播放时一个字节都不写：暂停、起步、停止之后都是 0 格', () => {
    const page = newPage();
    const { spot } = withOnPath(page);
    page.setAnimation([spot], true);
    const { anim, state } = rig(page);
    expect([anim.advance(0.5), state.repaints]).toEqual([0, 0]);
    // 起播那一格也不写：它只拍基线，第一格要等第一次 advance——否则「留在原地再暂停」会被起播改掉位置
    anim.start();
    anim.pause();
    expect([anim.advance(0.5), tOf(page, spot), state.repaints]).toEqual([0, 0.25, 0]);
    anim.stop();
    expect(anim.advance(0.5)).toBe(0);
    expect([tOf(page, spot), state.repaints]).toEqual([0.25, 0]);
  });

  it('墙钟增量夹在 MAX_FRAME_SECONDS：后台标签页回来那一下不该让画面抽一下', () => {
    const page = newPage();
    const { spot } = withOnPath(page);
    page.setAnimation([spot], true);
    const { anim } = rig(page);
    anim.start();
    anim.advance(30);
    expect(anim.elapsed).toBe(MAX_FRAME_SECONDS);
    // 负数与 0 也不推进（rAF 偶尔会给同一时刻发两帧）
    anim.advance(-1);
    expect(anim.elapsed).toBe(MAX_FRAME_SECONDS);
  });

  it('暂停留在原地，再播接着走：那份「播放之前」从头到尾只有一份', () => {
    const page = newPage();
    const p = page.add(param(0, 4, 1), []).id;
    page.setAnimation([p], true);
    const { anim } = rig(page);
    anim.start();
    anim.advance(MAX_FRAME_SECONDS);
    const half = valueOf(page, p);
    anim.pause();
    anim.start();
    anim.advance(MAX_FRAME_SECONDS);
    expect(valueOf(page, p)).toBeGreaterThan(half);
    anim.stop();
    expect(valueOf(page, p)).toBe(1);
  });

  it('"一次" 全部走完就自己停，画面交还给文档（不留 rAF 空转）', () => {
    const page = newPage();
    const p = page.add(param(0, 4, 1), []).id;
    page.setAnimation([p], true);
    const { anim, state } = rig(page);
    anim.patch(p, { loop: 'once', duration: 1 });
    anim.start();
    for (let i = 0; i < 8 && anim.playing; i++) anim.advance(0.2);
    expect(anim.playing).toBe(false);
    // 走完用的是 `stop()`，所以终点那一帧不留在那里：不在播放时，文档必须等于它自己（2.15 最后一句）。
    // 想留住最后一帧的用户走的是「记录当前状态」——那是同一个出口，只是显式（#118）。外壳把这句话说明白。
    expect(valueOf(page, p)).toBe(1);
    expect(anim.elapsed).toBe(0);
    expect(state.plays).toEqual([true, false]);
  });

  it('"循环" 永不自己停，哪怕已经绕了很多圈', () => {
    const page = newPage();
    const p = page.add(param(0, 4, 1), []).id;
    page.setAnimation([p], true);
    const { anim } = rig(page);
    anim.patch(p, { loop: 'loop', duration: 1 });
    anim.start();
    for (let i = 0; i < 40; i++) anim.advance(MAX_FRAME_SECONDS);
    expect(anim.playing).toBe(true);
  });
});

describe('统一时钟与逐格配置', () => {
  it('两条轨道共用一个时钟：各自的时长只改自己那一格的相位（2.15 第一句）', () => {
    const page = newPage();
    const p1 = page.add(param(0, 10, 0), []).id;
    const p2 = page.add(param(0, 10, 0), []).id;
    page.setAnimation([p1, p2], true);
    const { anim } = rig(page);
    anim.patch(p1, { duration: 1 });
    anim.patch(p2, { duration: 4 });
    anim.start();
    anim.advance(0.25);
    expect([valueOf(page, p1), valueOf(page, p2)]).toEqual([2.5, 0.625]);
    // 倍率是整体的：改它两条一起变快，谁也不单独跳
    // 倍率乘在**增量**上（`clock += dt × rate`）：已经攒下的那段按当时的倍率算完了，新倍率只管之后。
    // 所以改倍率那一刀不跳相位——先攒了 0.25 秒，再按 2 倍走 0.25 秒，时钟读数是 0.75 而不是 0.5
    anim.setRate(2);
    anim.advance(0.25);
    expect([valueOf(page, p1), valueOf(page, p2)]).toEqual([7.5, 1.875]);
  });

  it('对象自带的倍率与全局倍率相乘（8.4 那个位与 2.15 那个倍率各有其事）', () => {
    const page = newPage();
    const p = page.add(param(0, 10, 0), []).id;
    page.setAnimation([p], true, 2);
    const { anim } = rig(page);
    anim.patch(p, { duration: 4 });
    anim.setRate(2);
    anim.start();
    anim.advance(0.25);
    // clock = 0.25×2 = 0.5；相位 = 0.5×2/4 = 0.25
    expect(valueOf(page, p)).toBeCloseTo(2.5, 12);
  });

  it('倍率只夹数：非有限与越界都落回可用区间，而不是把播放弄坏', () => {
    const { anim } = rig(newPage());
    expect(anim.speedRate).toBe(1);
    anim.setRate(3);
    expect(anim.speedRate).toBe(3);
    anim.setRate(Number.NaN);
    expect(anim.speedRate).toBe(1);
    anim.setRate(1e6);
    expect(anim.speedRate).toBe(8);
    anim.setRate(0);
    expect(anim.speedRate).toBe(0.1);
  });

  it('默认配置每次现算：没配过与配回默认是同一个数', () => {
    const page = newPage();
    const p = page.add(param(0, 2, 1), []).id;
    const { anim } = rig(page);
    const base = anim.configOf(p);
    expect(base).toEqual({ duration: ANIM_DURATION.def, loop: 'loop', ease: 'linear', from: 0, to: 2 });
    anim.patch(p, { duration: 9 });
    expect(anim.configOf(p)?.duration).toBe(9);
    anim.patch(p, base as AnimConfig);
    expect(anim.configOf(p)).toEqual(base);
  });

  it('不能动画的格子没有配置可言：configOf / defaultConfig / stateOf 一律 null', () => {
    const page = newPage();
    const a = page.add(free(0, 0), []).id;
    const { anim } = rig(page);
    expect([anim.defaultConfig(a), anim.configOf(a), anim.stateOf(a)]).toEqual([null, null, null]);
    anim.patch(a, { duration: 3 });
    expect(anim.configOf(a)).toBeNull();
  });

  it('输入框里打了一半的字符串不会进轨道：坏数一律退回上一格', () => {
    const page = newPage();
    const p = page.add(param(0, 2, 1), []).id;
    const { anim } = rig(page);
    anim.patch(p, { duration: 6 });
    anim.patch(p, { duration: Number.NaN });
    expect(anim.configOf(p)?.duration).toBe(6);
    anim.patch(p, { loop: 'sideways' as AnimLoop });
    anim.patch(p, { ease: 'magic' as AnimEase });
    expect(anim.configOf(p)).toMatchObject({ loop: 'loop', ease: 'linear' });
    // 越界的时长夹到值域两端（与界面上的 min/max 同一个数，禁止事项 4）
    anim.patch(p, { duration: 1000 });
    expect(anim.configOf(p)?.duration).toBe(ANIM_DURATION.max);
    anim.patch(p, { duration: 0 });
    expect(anim.configOf(p)?.duration).toBe(ANIM_DURATION.min);
  });

  it('stateOf 报的是文档里的当前值，不是时钟算出来的那一格（暂停在中途时两者不同）', () => {
    const page = newPage();
    const p = page.add(param(0, 4, 1), []).id;
    page.setAnimation([p], true);
    const { anim } = rig(page);
    anim.start();
    anim.advance(MAX_FRAME_SECONDS);
    anim.pause();
    const moved = valueOf(page, p);
    expect(moved).not.toBe(1);
    expect(anim.stateOf(p)?.value).toBe(moved);
    expect(anim.stateOf(p)?.marked).toBe(true);
    expect(anim.stateOf(p)?.naturalFrom).toBe(0);
    expect(anim.stateOf(p)?.naturalTo).toBe(4);
  });

  it('起点 / 终点反着填是合法的：区间端点是用户给的，不是算出来的', () => {
    const page = newPage();
    const p = page.add(param(0, 10, 0), []).id;
    page.setAnimation([p], true);
    const { anim } = rig(page);
    anim.patch(p, { from: 10, to: 0, duration: 1, ease: 'linear' });
    anim.start();
    anim.advance(0.25);
    expect(valueOf(page, p)).toBe(7.5);
  });

  it('resetRange 退回宿主给的定义域，而不是写死的 0..1', () => {
    const page = newPage();
    const p = page.add(param(-5, 5, 0), []).id;
    const { anim } = rig(page);
    anim.patch(p, { from: 1, to: 2 });
    anim.resetRange(p);
    expect(anim.configOf(p)).toMatchObject({ from: -5, to: 5 });
  });

  it('animatableIds 与 tracks()：报名与可动画的交集才在表上，按依赖序', () => {
    const page = newPage();
    const p1 = page.add(param(0, 2, 1), []).id;
    const a = page.add(free(0, 0), []).id;
    const { spot } = withOnPath(page);
    page.setAnimation([spot, p1], true);
    const { anim } = rig(page);
    expect(anim.animatableIds()).toEqual([p1, spot]);
    expect(anim.tracks().map((t) => t.id)).toEqual([p1, spot]);
    // 自由点报名与否都不进表（判据在 `animatableOf` 一处）
    page.setAnimation([a], true);
    expect(anim.tracks().map((t) => t.id)).toEqual([p1, spot]);
    expect(anim.frames().length).toBe(2);
  });

  it('对象在播放中被删掉：轨道自己就掉出去，不写它也不抛（禁止事项 6）', () => {
    const page = newPage();
    const p = page.add(param(0, 4, 1), []).id;
    page.setAnimation([p], true);
    const { anim } = rig(page);
    anim.start();
    anim.advance(MAX_FRAME_SECONDS);
    page.remove([p]);
    expect(anim.tracks().length).toBe(0);
    // 全空的表 ⇒ 「一次」的判定视为走完 ⇒ 播放自己收场
    anim.advance(MAX_FRAME_SECONDS);
    expect(anim.playing).toBe(false);
  });
});

describe('帧、记录与换页', () => {
  it('frames() 就是 advance 会写出去的那一批数（「记录当前状态」吃的正是它）', () => {
    const page = newPage();
    const p = page.add(param(0, 10, 0), []).id;
    page.setAnimation([p], true);
    const { anim } = rig(page);
    anim.patch(p, { duration: 1, loop: 'once' });
    anim.start();
    anim.advance(0.1);
    const want = anim.frames();
    expect(want).toEqual([{ id: p, value: 1 }]);
    anim.advance(0.2);
    const held = anim.frames();
    for (const f of held) writeAnimValue(page, f.id, f.value);
    expect(valueOf(page, p)).toBeCloseTo(3, 12);
  });

  it('rebase 把此刻认成新的「播放之前」：停止不会把刚记录的那一笔抹掉', () => {
    const page = newPage();
    const p = page.add(param(0, 4, 1), []).id;
    page.setAnimation([p], true);
    const { anim } = rig(page);
    anim.start();
    anim.advance(MAX_FRAME_SECONDS);
    const recorded = valueOf(page, p);
    expect(recorded).not.toBe(1);
    anim.rebase();
    anim.advance(MAX_FRAME_SECONDS);
    anim.stop();
    expect(valueOf(page, p)).toBe(recorded);
    expect(anim.restorable).toBe(false);
  });

  it('停止之后下一次播放拍的是此刻的原值（拖完再播不会翻回拖动前）', () => {
    const page = newPage();
    const p = page.add(param(0, 4, 1), []).id;
    page.setAnimation([p], true);
    const { anim } = rig(page);
    anim.start();
    anim.advance(MAX_FRAME_SECONDS);
    anim.stop();
    // 用户在这之后自己把参数改了（走文档的公开入口，与动画无关）
    page.scene.replaceParams(p, { type: ObjType.PARAMETER, value: { value: 3, min: 0, max: 4, step: 0, decimals: 2, anchor: { x: 0, y: 0 } } });
    anim.start();
    anim.advance(MAX_FRAME_SECONDS);
    // 帧值按区间绝对算（`from + (to-from)·相位`），与此刻文档里是多少无关：拖到 3 再播，第一格照样从 from 起步。
    // 「重拍基线」管的不是这一格，而是**停止时装回哪一个数**——那才是「拖完再播不会翻回拖动前」的那句
    expect(valueOf(page, p)).toBe(0.25);
    anim.stop();
    expect(valueOf(page, p)).toBe(3);
    expect(anim.restorable).toBe(false);
  });

  it('halt 连会话配置一起忘掉：换页之后同号是另一个对象（#117）', () => {
    const first = newPage();
    const p = first.add(param(0, 4, 1), []).id;
    first.setAnimation([p], true);
    const { anim } = rig(first);
    anim.patch(p, { duration: 9, loop: 'bounce' });
    expect(anim.configOf(p)?.duration).toBe(9);
    anim.halt();
    expect(anim.configOf(p)?.duration).toBe(ANIM_DURATION.def);
  });

  it('播放中换了页：帧不再往旧页写，那一页的账就此了结', () => {
    const first = newPage();
    const p = first.add(param(0, 4, 1), []).id;
    first.setAnimation([p], true);
    const made = rig(first);
    const { anim, state } = made;
    anim.start();
    anim.advance(MAX_FRAME_SECONDS);
    const second = newPage();
    const q = second.add(param(0, 4, 1), []).id;
    second.setAnimation([q], true);
    // 换页那道闸：先装回旧页，再忘掉配置（顺序反了就写到旧页同号的对象上）
    anim.stop();
    state.page = second;
    expect(valueOf(first, p)).toBe(1);
    expect(valueOf(second, q)).toBe(1);
    anim.start();
    anim.advance(MAX_FRAME_SECONDS);
    expect(valueOf(first, p)).toBe(1);
    expect(valueOf(second, q)).not.toBe(1);
  });

  it('倍率预设是 0.25 到 4 五档，且默认那一档在表里（菜单与对话框从同一张表投影）', () => {
    expect(ANIM_RATE_PRESETS).toEqual([0.25, 0.5, 1, 2, 4]);
    expect(ANIM_RATE_PRESETS).toContain(1);
  });
});
