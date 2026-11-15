/**
 * 交互层测试的公共脚手架：一个把「外壳该干的活」压成最小闭环的 Harness。
 *
 * 为什么要这么厚一层：`ToolMachine` 只发 intent，真正的位置变化发生在 `Scene` 上，
 * 而 `HitTarget` 表又得按场景当前几何重建。测试如果每次都手抄这三步，
 * 抄错一次就得到一个「状态机没问题、其实上下文没同步」的假绿。
 *
 * 这一层现在套在 `Page` 上（第 9 节 #75）：命中表、选择集、锁定过滤、默认配色与标签、
 * 文本对象的命中矩形，全部出自浏览器外壳用的同一份代码。外壳写错一处映射，交互测试当场就红。
 * Harness 自己只剩「事件怎么发」与「观察什么」。
 *
 * 坐标一律走 `worldToScreen`，用例用世界坐标写：视口公式住在渲染层（7.1），
 * 交互测试不该在断言里重算一遍 `×40 再翻 y`。
 */

import type { Geometry } from '../../src/core/geometry/geometry';
import type { Vec2 } from '../../src/core/geometry/vec2';
import { screenToWorld, worldToScreen, type Viewport, type ViewSize } from '../../src/render/viewport';
import type { SnapOptions } from '../../src/render/snap';
import { ObjType } from '../../src/core/objects/types';
import type { Scene } from '../../src/core/objects/scene';
import type { ParameterParams, Params } from '../../src/core/objects/params';
import { Page } from '../../src/document/page';
import type { ScreenRect } from '../../src/render/hit';
import { TextCache, type GlyphBox } from '../../src/render/text';
import type { ApplyOutcome } from '../../src/interaction/apply';
import { click, key, type KeyInput, type PointerInput } from '../../src/interaction/events';
import type { ToolIntent } from '../../src/interaction/intents';
import { ToolMachine } from '../../src/interaction/machine';
import type { Tool, ToolContext, ToolDocs, ToolResult } from '../../src/interaction/tool';

export const SIZE: ViewSize = { width: 800, height: 600 };
export const SCALE = 40;

export const freePointParams = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
export const noParams = (type: ObjType): Params => ({ type, value: {} } as Params);

export const DEFAULT_DOCS: ToolDocs = { angleUnit: 'deg', decimals: 2 };

/** 吸附的三种常用口径。用例里重复写这四个字段会把「测的是吸附还是别的」弄混 */
export const NO_SNAP: SnapOptions = { enabled: false, toGrid: false, toObject: false, gridSpacing: 1 };
export const SNAP_GRID: SnapOptions = { enabled: true, toGrid: true, toObject: false, gridSpacing: 1 };
export const SNAP_OBJECT: SnapOptions = { enabled: true, toGrid: false, toObject: true, gridSpacing: 1 };

/**
 * 度量/标签文本的桩量法（与 `test/render/display.test.ts` 同一套数字）：等宽 0.6 em。
 * 文本对象的命中框因此取自 `textRectOf`，于是这个桩给的就是测试里真的点得着的那块矩形，
 * 不再是「以锚点为中心的 48×48 方块」那种与渲染层无关的假设。
 */
function stubText(): TextCache {
  const measurer = (content: string, _font: string, sizePx: number): GlyphBox => ({
    widthPx: content.length * sizePx * 0.6,
    ascentPx: sizePx * 0.8,
    descentPx: sizePx * 0.2
  });
  return new TextCache(measurer, 1);
}

export class Harness {
  readonly page: Page;
  private readonly text = stubText();
  snap: SnapOptions = { enabled: true, toGrid: false, toObject: true, gridSpacing: 1 };
  docs: ToolDocs = DEFAULT_DOCS;
  spaceDown = false;
  machine: ToolMachine;
  /** 最后一次 intent 应用的失败原因：用例要么断言它为 null，要么断言它是什么，不许忽略 */
  lastError: string | null = null;
  /** 记录发过的 intent，供「拖动中途不入栈」这类断言检查 */
  readonly sentIntents: ToolIntent[] = [];
  /**
   * 「intent 落地」这一步的可替换实现，默认 `page.apply`（交互测试不关心记账）。
   * M5 的撤销栈测试把它换成 `command/intents.ts` 那个：同一台状态机、同一套事件序列，
   * 长出来的才是真命令。之所以值得开这个口子——「拖动中途不入栈」要测的是**外壳的调用方式**，
   * 在 `test/command/` 里另抄一遍「事件怎么发」，抄错一处就得到一个假绿。
   */
  applyIntents: ((intents: readonly ToolIntent[]) => ApplyOutcome) | null = null;

  constructor(tool: Tool) {
    // flags 给 0：网格与坐标轴会带进一套默认吸附口径，而用例用 `snap` 字段显式声明测哪一种，不该再受页面位影响
    this.page = Page.blank({ size: SIZE, scale: SCALE, flags: 0 });
    this.machine = new ToolMachine(tool);
  }

  get scene(): Scene {
    return this.page.scene;
  }

  get vp(): Viewport {
    return this.page.viewport;
  }

  /** 状态机给出的新视口（平移、缩放）也从这条道写回，与真实外壳同一条路径 */
  set vp(viewport: Viewport) {
    this.page.setViewport(viewport);
  }

  get selection(): number[] {
    return this.page.selection;
  }

  /** 用例里的直接赋值等价于「外壳把选择集设为这些」：走 `Page.select` 才吃得到锁定过滤（2.12） */
  set selection(ids: readonly number[]) {
    this.page.select(ids, 'replace');
  }

  ctx(): ToolContext {
    return {
      scene: this.page.scene,
      vp: this.page.viewport,
      targets: this.page.targets(this.text),
      snap: this.snap,
      selection: this.page.selection,
      spaceDown: this.spaceDown,
      docs: this.docs
    };
  }

  /** 锁定是文档层的位（2.12）：命中表带着它，`hitCandidates` 据此剔除候选 */
  lock(...ids: readonly number[]): void {
    this.page.setLocked(ids, true);
  }

  unlock(...ids: readonly number[]): void {
    this.page.setLocked(ids, false);
  }

  /** 世界点 → 画布 CSS 像素（外壳收到的坐标就是这一对） */
  px(world: Vec2): Vec2 {
    return worldToScreen(this.page.viewport, world);
  }

  private pointer(phase: 'down' | 'move' | 'up', world: Vec2, over: Partial<PointerInput> = {}): PointerInput {
    const p = this.px(world);
    return click(p.x, p.y, phase, over);
  }

  /** 一次完整点击（down + up），中间没有 move：这等价于用户的「点一下」 */
  tap(world: Vec2, over: Partial<PointerInput> = {}): ToolResult {
    const down = this.down(world, over);
    const up = this.up(world, over);
    return up.intents.length === 0 && down.intents.length > 0 ? down : up;
  }

  /** 按下不松：框选、拖动、平移的中间态只能在这里观察（`tap` 会把它们压成一次事件） */
  down(world: Vec2, over: Partial<PointerInput> = {}): ToolResult {
    return this.send(this.pointer('down', world, over));
  }

  up(world: Vec2, over: Partial<PointerInput> = {}): ToolResult {
    return this.send(this.pointer('up', world, over));
  }

  /** 拖一次：按下、走几步、松开。返回松手那次事件的结果 */
  drag(from: Vec2, to: Vec2, over: Partial<PointerInput> = {}): ToolResult {
    this.send(this.pointer('down', from, over));
    const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    this.send(this.pointer('move', mid, { ...over, button: 'none' }));
    return this.send(this.pointer('up', to, { ...over, button: 'none' }));
  }

  moveTo(world: Vec2, over: Partial<PointerInput> = {}): ToolResult {
    return this.send(this.pointer('move', world, over));
  }

  /**
   * 直接给屏幕像素的 move：测「外壳中途改了视口」这类场景时，
   * 用世界坐标写会把「换算」也变成被测对象的一部分，看不清到底是谁在漂。
   */
  movePx(px: Vec2, over: Partial<PointerInput> = {}): ToolResult {
    return this.send(click(px.x, px.y, 'move', over));
  }

  /**
   * 中键拖一次（4.6 的平移）。按下必须是 middle，松开后按钮回到 none，与真实浏览器一致。
   *
   * 轨迹点先换算成像素再发事件：平移会把视口本身挪走，之后再调 `px()` 就等于
   * 「拿已经动过的坐标系去描述剩下的路程」，位移被算两遍，测出来的漂移是假的。
   */
  middleDrag(from: Vec2, to: Vec2): ToolResult {
    const a = this.px(from);
    const b = this.px(to);
    this.send(this.pointer('down', from, { button: 'middle' }));
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    this.send(click(mid.x, mid.y, 'move', { button: 'none' }));
    this.send(click(b.x, b.y, 'move', { button: 'none' }));
    return this.send(click(b.x, b.y, 'up', { button: 'none' }));
  }

  /** 滚轮/触控板：外壳折成「以屏幕某点为锚的倍率」与「屏幕位移」两个数（4.3），世界坐标写法在这里换算 */
  wheel(anchorWorld: Vec2, zoomFactor: number, panPx: Vec2 = { x: 0, y: 0 }): ToolResult {
    const p = this.px(anchorWorld);
    return this.wheelPx(p, zoomFactor, panPx);
  }

  wheelPx(anchorPx: Vec2, zoomFactor: number, panPx: Vec2 = { x: 0, y: 0 }): ToolResult {
    return this.consume(
      this.machine.onWheel(this.ctx(), { x: anchorPx.x, y: anchorPx.y, zoomFactor, panPx, shift: false, ctrl: false })
    );
  }

  press(k: string, over: Partial<KeyInput> = {}): ToolResult {
    const ctx = this.ctx();
    const r = this.machine.onKey(ctx, key(k, over));
    return this.consume(r);
  }

  useTool(tool: Tool): ToolResult {
    this.machine = new ToolMachine(tool);
    return this.consume(this.machine.reset(this.ctx()));
  }

  private send(ev: PointerInput): ToolResult {
    const ctx = this.ctx();
    const r =
      ev.phase === 'down' ? this.machine.onPointerDown(ctx, ev) : ev.phase === 'move' ? this.machine.onPointerMove(ctx, ev) : this.machine.onPointerUp(ctx, ev);
    return this.consume(r);
  }

  /** 外壳每帧做的事：应用 intent、同步选择集与视口。测试因此能观察「构造之后」的真实几何 */
  private consume(r: ToolResult): ToolResult {
    for (const intent of r.intents) this.sentIntents.push(intent);
    // 每一个事件都过一遍落地这一步，**空批次也不例外**：M5 的命令层靠「这一批里有没有拖动意图」判断
    // 一段拖动是开始了还是被打断了，跳过空批次就等于把打断这件事藏起来（`command/drag_anchor.ts`）。
    // 而空批次不改写 lastError：一次点击常常是「按下就发完了、松手什么都不发」，
    // 若把这一路的失败原因抹成 null，状态栏就在用户面前撒谎（4.1「失败要解释」）。外壳必须同一条规则。
    const out: ApplyOutcome = this.applyIntents === null ? this.page.apply(r.intents) : this.applyIntents(r.intents);
    if (r.intents.length > 0) this.lastError = out.ok ? null : `${out.error.reason}:${String(out.error.detail?.['why'] ?? '')}`;
    if (r.viewport !== null) this.page.setViewport(r.viewport);
    return r;
  }

  pointOf(id: number): Vec2 {
    const g = this.scene.geometryOf(id);
    if (g === null || g.kind !== 'point') throw new Error(`#${id} 不是点`);
    return g.p;
  }

  geomOf(id: number): Geometry {
    const g = this.scene.geometryOf(id);
    if (g === null) throw new Error(`#${id} 没有几何`);
    return g;
  }

  /** 最近一次构造出的对象 id（新对象会被选中，所以就是选择集最后一个） */
  lastConstructed(): number {
    const id = this.page.selection.at(-1);
    if (id === undefined) throw new Error('没有新构造的对象');
    return id;
  }
}

/** 世界坐标好读的写法：`W(2, 1)` 直接给 harness 当点击目标 */
export const W = (x: number, y: number): Vec2 => ({ x, y });

export const near = (a: number, b: number, tol = 1e-6): boolean => Math.abs(a - b) <= tol;

export function nearVec(a: Vec2, b: Vec2, tol = 1e-6): boolean {
  return near(a.x, b.x, tol) && near(a.y, b.y, tol);
}

export function intentsOfKind(r: ToolResult, kind: ToolIntent['kind']): ToolIntent[] {
  return r.intents.filter((i) => i.kind === kind);
}

/** 只用于断言「这次事件什么都没发」，比 `expect(r.intents.length).toBe(0)` 少打几个字 */
export function noIntents(r: ToolResult): void {
  if (r.intents.length !== 0) throw new Error(`不该产生 intent，实际有 ${JSON.stringify(r.intents)}`);
}

/* ------------------------------------------------------------- 参数与滑块（2.5） */

/**
 * 参数对象的公共读法。放在这一层是因为「滑块在屏幕的哪儿」只有命中表知道：
 * 测试若自己按 `SLIDER_TRACK_PX` 排一遍版，排版改一处就红一片，而红的地方不在被改的那一层（#30）。
 */

export const param = (over: Partial<ParameterParams> = {}): Params => ({
  type: ObjType.PARAMETER,
  value: { value: 1, min: -10, max: 10, step: 0.5, decimals: 2, anchor: { x: 2, y: 3 }, ...over }
});

export const addParam = (h: Harness, over: Partial<ParameterParams> = {}): number => h.page.add(param(over)).id;

/** 参数对象在屏幕上的轨道：命中表带着它，用例因此不必自己量一遍排版 */
export function trackOf(h: Harness, id: number): ScreenRect {
  const track = h.ctx().targets.find((x) => x.id === id)?.sliderPx;
  if (track === undefined) throw new Error(`#${id} 的命中目标没有滑块矩形`);
  return track;
}

/** 屏幕点 → 世界点：`down`/`moveTo` 收的是世界坐标，而滑块是屏幕上的东西 */
export const atScreen = (h: Harness, x: number, y: number): Vec2 => screenToWorld(h.vp, { x, y });

/** 轨道的中线：拖动必须落在这条线上，落在别处测的就不是「按住滑块」这件事 */
export const midY = (track: ScreenRect): number => track.y + track.height / 2;

/** 参数此刻求出来的那个数——画布上显示的是它，机头停的也是它 */
export function numOf(h: Harness, id: number): number {
  const g = h.geomOf(id);
  if (g.kind !== 'measure') throw new Error(`#${id} 不是度量：${g.kind}`);
  return g.values[0] ?? Number.NaN;
}
