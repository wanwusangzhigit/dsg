/**
 * 动画（agents.md 2.15，M5-D）。
 *
 * **形状**：一个时钟 + 一张「哪些格子在动、动到哪算走完一格」的表；每一帧把表里的数写进那些格子的
 * params，不碰撤销栈、不碰文件。
 *
 * 三条分层决定：
 *
 * 1. **这一层是纯的**：没有 DOM、没有 rAF、没有 `performance.now()`。时间的唯一来源是调用者递进来的
 *    增量（外壳递墙钟差，测试递它想要的任意秒数）。把 rAF 焊进来，`advance()` 就没法在 node 里逐帧
 *    验证了，而「播放 3 秒后参数该落在区间哪一处」这类断言恰恰必须可验证（3.1 的同一条纪律）。
 * 2. **驱动量只有两种**，就是 2.15 那两句原话：「让指定驱动点沿路径运动」= `POINT_ON_PATH` 的 `t`，
 *    「让指定参数在区间内往返或循环运动」= `PARAMETER` 的 `value`。自由点没有路径可沿，动画它就成了
 *    2.9 按钮的「移动」；度量 / 计算的值是求值出来的，写它等于伪造一个假数。`animatableOf` 对这一切
 *    以外的情形一律给 null，判据只在这一处。
 * 3. **时长 / 缓动 / 循环模式 / 全局倍率是会话状态**，与剪贴板同档（#110）。8.4 的 PARAMETER payload
 *    里只有 `animated` 与 `anim_speed` 两个位，2.15 要的另外三样在格式里没有字段；补齐要给每个可动画
 *    类型各追加一份动画配置（`POINT_ON_PATH` 连 payload 都是空的），代价大于收益：动画配置说的是
 *    「这次想怎么看」，不是「这页纸上画了什么」。文件里保住的是**谁参与动画**与**它自己的倍率**。
 *
 * 「动画不改变文件数据」那条（2.15 最后一句）的兑现方式是**装回**：播放开始时记下每个驱动量的原值，
 * 停止（以及任何一次文档变更，见 `src/shell/app.ts` 的那道闸）就把原值写回去。中途一帧都不进撤销栈——
 * 那是禁止事项 3 的同一句话，只不过把「一次拖动」换成了「一次播放」。
 */

import { clampParam, domainOf } from '../core/geometry/path';
import type { ParameterParams, PointOnPathParams } from '../core/objects/params';
import { ObjType } from '../core/objects/types';
import type { Page } from './page';

/* ------------------------------------------------------------------ 词汇表 */

/** 循环模式（2.15 的「一次 / 循环 / 往返」） */
export type AnimLoop = 'once' | 'loop' | 'bounce';
/** 缓动（2.15 的「缓动曲线」。四条都是 u 的单调函数，端点严格取 0 与 1） */
export type AnimEase = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut';
/** 驱动量的种类 */
export type AnimDriver = 'parameter' | 'path';

export const ANIM_LOOPS: readonly { readonly value: AnimLoop; readonly label: string }[] = [
  { value: 'once', label: '一次' },
  { value: 'loop', label: '循环' },
  { value: 'bounce', label: '往返' }
];

export const ANIM_EASES: readonly { readonly value: AnimEase; readonly label: string }[] = [
  { value: 'linear', label: '匀速' },
  { value: 'easeIn', label: '加速' },
  { value: 'easeOut', label: '减速' },
  { value: 'easeInOut', label: '先加速后减速' }
];

/** 全局倍率的预设（2.15 的「速度倍率」）。菜单与对话框都从这一张表投影，键串不在两处各写一遍 */
export const ANIM_RATE_PRESETS: readonly number[] = [0.25, 0.5, 1, 2, 4];

/** 三个输入框的值域。界面上的 `min`/`max` 与这里必须是同一个数（禁止事项 4 的同一口径） */
export const ANIM_DURATION = { min: 0.5, max: 60, step: 0.5, def: 4 } as const;
export const ANIM_RATE = { min: 0.1, max: 8, def: 1 } as const;

/**
 * 单帧最多推进的秒数。后台标签页回来时墙钟差可能是几十秒，不夹一下的话每一圈 '一次' 都会在这一帧
 * 结束、而 '循环' 会跳到完全无关的相位——用户看到的是「画面突然抽了一下」。
 */
export const MAX_FRAME_SECONDS = 0.25;

/** 一格动画的可调配置。`from`/`to` 允许反向（区间端点是用户给的，不是算出来的） */
export interface AnimConfig {
  readonly duration: number;
  readonly loop: AnimLoop;
  readonly ease: AnimEase;
  readonly from: number;
  readonly to: number;
}

/** 时钟算出来的一格值 */
export interface AnimFrame {
  readonly id: number;
  readonly value: number;
}

/** 一个驱动对象在动画里的全部账（界面读这一格，不自己算） */
export interface AnimState extends AnimConfig {
  readonly id: number;
  readonly driver: AnimDriver;
  /** 8.4 的 `anim_speed`：这一格自带的倍率。它进文件，`duration` 不进（本文件头第 3 条） */
  readonly speed: number;
  /** 此刻时钟给出来的值 */
  readonly value: number;
  /** `meta.animated`：这一格是否已经报名参与动画 */
  readonly marked: boolean;
  /** 天然区间（参数的 [min,max]、路径的定义域）。用户把 `from`/`to` 改坏了时，对话框里「回填默认」用的就是它 */
  readonly naturalFrom: number;
  readonly naturalTo: number;
}

/** 内部用的完整轨道（`AnimState` 去掉界面字段、加上 id） */
interface Track {
  readonly id: number;
  readonly driver: AnimDriver;
  readonly from: number;
  readonly to: number;
  readonly duration: number;
  readonly loop: AnimLoop;
  readonly ease: AnimEase;
  readonly speed: number;
}

/* ------------------------------------------------------------------ 时钟的数学 */

/** u ∈ [0,1] 上的缓动曲线。输入先夹进 [0,1]：界面上的循环相位本来就该在这个区间里，夹一下只是自卫 */
export function easeCurve(ease: AnimEase, u: number): number {
  const x = Math.min(1, Math.max(0, u));
  switch (ease) {
    case 'linear':
      return x;
    case 'easeIn':
      return x * x;
    case 'easeOut':
      return 1 - (1 - x) * (1 - x);
    case 'easeInOut':
      return x < 0.5 ? 2 * x * x : 1 - (2 - 2 * x) * (2 - 2 * x) / 2;
  }
}

/**
 * 把「已经走了几格」（`p = 时钟 × 倍率 ÷ 时长`，可以大于 1）折回 [0,1] 的那个相位。
 * '一次' 夹在 1 不动，'循环' 取小数部分，'往返' 用两格一周期的三角波。
 */
export function loopShape(loop: AnimLoop, p: number): number {
  if (!Number.isFinite(p) || p <= 0) return 0;
  if (loop === 'once') return Math.min(1, p);
  const q = p % 1;
  if (loop === 'loop') return q;
  const r = p % 2;
  return r < 1 ? r : 2 - r;
}

/** 时钟在 `clock` 这一秒时，这条轨道该写进 params 的那个数 */
export function trackValue(track: Track, clock: number): number {
  const span = track.duration > 0 ? track.duration : ANIM_DURATION.def;
  const p = (clock * (track.speed > 0 ? track.speed : 1)) / span;
  return track.from + (track.to - track.from) * easeCurve(track.ease, loopShape(track.loop, p));
}

/** '一次' 走完了没有。其余两种模式永远走不完（那是它们的定义，不是实现偷懒） */
export function trackDone(track: Track, clock: number): boolean {
  if (track.loop !== 'once') return false;
  const span = track.duration > 0 ? track.duration : ANIM_DURATION.def;
  return (clock * (track.speed > 0 ? track.speed : 1)) / span >= 1;
}

/* -------------------------------------------------------------- 驱动量那张表 */

/** 一个对象能当驱动用时它的天然区间与原值；不能时给 null（判据只在这里，界面不自己猜） */
export function animatableOf(page: Page, id: number): { driver: AnimDriver; from: number; to: number; current: number; speed: number } | null {
  const node = page.scene.node(id);
  if (node === undefined) return null;
  const speed = page.metaOf(id).animSpeed;
  if (node.params.type === ObjType.PARAMETER) {
    const v = node.params.value as ParameterParams;
    // 区间得是真的：`min >= max` 的参数对象求值本身就是 `param_range_ordered`（#29），动画它没有意义
    if (!Number.isFinite(v.min) || !Number.isFinite(v.max) || v.min >= v.max) return null;
    if (!Number.isFinite(v.value)) return null;
    return { driver: 'parameter', from: v.min, to: v.max, current: v.value, speed };
  }
  if (node.params.type === ObjType.POINT_ON_PATH) {
    const hostId = node.parents[0];
    const host = hostId === undefined ? undefined : page.scene.node(hostId)?.geometry;
    const d = host === undefined || host === null ? null : domainOf(host);
    // 直线与射线的定义域是无限的：没有尽头就没有「走完一圈」，区间也无从填（`to` 会是 Infinity）
    if (d === null || !Number.isFinite(d.min) || !Number.isFinite(d.max)) return null;
    const t = (node.params.value as PointOnPathParams).t;
    if (!Number.isFinite(t)) return null;
    return { driver: 'path', from: d.min, to: d.max, current: t, speed };
  }
  return null;
}

/**
 * 写一个驱动量。返回 false = 这一格现在不能动画（对象被删了、宿主换成了直线、撤销撤掉了它）。
 * 调用方逐帧忽略这个 false 是有道理的：下一帧的 `tracks()` 会现读现算，格子自己就从表里掉出去。
 */
export function writeAnimValue(page: Page, id: number, value: number): boolean {
  const spot = animatableOf(page, id);
  if (spot === null || !Number.isFinite(value)) return false;
  const node = page.scene.node(id);
  if (node === undefined) return false;
  if (spot.driver === 'parameter') {
    const v = node.params.value as ParameterParams;
    // 写的是原始数：夹进区间与吸附到步长格点是求值口径的事（#29），在这儿先算一遍就成了两套真值
    return page.scene.replaceParams(id, { type: ObjType.PARAMETER, value: { ...v, value } }).ok;
  }
  const hostGeom = node.parents[0] === undefined ? undefined : page.scene.node(node.parents[0]!)?.geometry;
  const t = hostGeom === undefined || hostGeom === null ? value : clampParam(hostGeom, value);
  return page.scene.setParams(id, ObjType.POINT_ON_PATH, { t }).ok;
}

/** 页面上报过名（`meta.animated`）的对象，按依赖序。依赖序不是求值要求，是为了界面列出来的次序稳定 */
function markedIds(page: Page): readonly number[] {
  const out: number[] = [];
  for (const id of page.scene.idsInDepOrder()) if (page.metaOf(id).animated) out.push(id);
  return out;
}

/* -------------------------------------------------------------------- 播放器 */

export interface AnimatorHooks {
  /** **现在**看着的那一页。给函数而不是给值：切页之后帧不能再往旧页写（旧页的对象在新页里根本不存在） */
  readonly page: () => Page;
  /** 写完一帧之后要重画。外壳递 `invalidate`，测试数它被调了几次 */
  readonly repaint: () => void;
  /** 播放状态变了（外壳据此起停 rAF，测试据此查「放完一轮自己会停」） */
  readonly onPlay: (playing: boolean) => void;
}

/** `start()` 的三种结果：起来了 / 没人报名 / 报了名但都动画不了 */
export type AnimStart =
  | { readonly ok: true; readonly tracks: number }
  | { readonly ok: false; readonly why: 'nobody' | 'unusable' };

/**
 * 统一时钟（2.15 第一句）。一个 `clock` 数配一张表：多条轨道同时走，各自的时长与倍率只改变
 * 「这一秒算到第几相位」，不改变时钟本身——所以「暂停后再播」不会让某一条轨道单独跳。
 */
export class Animator {
  private readonly configs = new Map<number, Partial<AnimConfig>>();
  /** 播放之前那些驱动量的原值（停止时装回去）。与 `configs` 分开：原值属文档，配置属会话 */
  private readonly baseline = new Map<number, number>();
  private clock = 0;
  private isPlaying = false;
  private rate: number = ANIM_RATE.def;

  constructor(private readonly hooks: AnimatorHooks) {}

  get playing(): boolean {
    return this.isPlaying;
  }

  get speedRate(): number {
    return this.rate;
  }

  /** 已经走了多少秒（验收装置断言相位时用；界面上不显示） */
  get elapsed(): number {
    return this.clock;
  }

  /** 换倍率。非有限数与越界值一律夹住：这一格来自菜单和输入框，两处都可能给出没法用的数 */
  setRate(x: number): void {
    this.rate = Number.isFinite(x) ? Math.min(ANIM_RATE.max, Math.max(ANIM_RATE.min, x)) : ANIM_RATE.def;
  }

  /** 默认配置：区间取这一格的天然区间，时长与模式取全局默认。每次现算，所以「没配过」与「配回默认」是同一个数 */
  defaultConfig(id: number): AnimConfig | null {
    const spot = animatableOf(this.hooks.page(), id);
    if (spot === null) return null;
    return { duration: ANIM_DURATION.def, loop: 'loop', ease: 'linear', from: spot.from, to: spot.to };
  }

  configOf(id: number): AnimConfig | null {
    const base = this.defaultConfig(id);
    if (base === null) return null;
    const over = this.configs.get(id);
    return over === undefined ? base : { ...base, ...over };
  }

  /**
   * 改一格配置。只收「这一格现在用得上」的字段：输入框里打了一半的字符串会变成 NaN，
   * 而 NaN 进轨道就等于把那条轨道永久停在 NaN 上（画布上的点会直接消失）。
   */
  patch(id: number, cfg: Partial<AnimConfig>): void {
    const base = this.configOf(id);
    if (base === null) return;
    const next: AnimConfig = {
      duration: pick(cfg.duration, base.duration, ANIM_DURATION.min, ANIM_DURATION.max),
      loop: cfg.loop !== undefined && ANIM_LOOPS.some((o) => o.value === cfg.loop) ? cfg.loop : base.loop,
      ease: cfg.ease !== undefined && ANIM_EASES.some((o) => o.value === cfg.ease) ? cfg.ease : base.ease,
      from: pick(cfg.from, base.from),
      to: pick(cfg.to, base.to)
    };
    this.configs.set(id, next);
  }

  /** 把这一格的区间退回天然区间（对话框里那个「按对象自己的区间」） */
  resetRange(id: number): void {
    const cfg = this.configOf(id);
    const spot = animatableOf(this.hooks.page(), id);
    if (cfg === null || spot === null) return;
    this.configs.set(id, { ...cfg, from: spot.from, to: spot.to });
  }

  /** 当前在动的格子（报名 ∧ 能动画） */
  tracks(): readonly Track[] {
    const page = this.hooks.page();
    const out: Track[] = [];
    for (const id of markedIds(page)) {
      const spot = animatableOf(page, id);
      const cfg = this.configOf(id);
      if (spot === null || cfg === null) continue;
      out.push({ id, driver: spot.driver, speed: spot.speed > 0 ? spot.speed : 1, ...cfg });
    }
    return out;
  }

  /** 界面要的那本账：任何可动画的格子都有一格（哪怕还没报名），面板与「动画…」对话框都读它 */
  stateOf(id: number): AnimState | null {
    const page = this.hooks.page();
    const spot = animatableOf(page, id);
    const cfg = this.configOf(id);
    if (spot === null || cfg === null) return null;
    return { ...cfg, id, driver: spot.driver, speed: spot.speed > 0 ? spot.speed : 1, value: spot.current, marked: page.metaOf(id).animated, naturalFrom: spot.from, naturalTo: spot.to };
  }

  /** 所有可动画的格子的 id（对话框列表用） */
  animatableIds(): readonly number[] {
    const page = this.hooks.page();
    return page.scene.idsInDepOrder().filter((id) => animatableOf(page, id) !== null);
  }

  frames(): readonly AnimFrame[] {
    return this.tracks().map((t) => ({ id: t.id, value: trackValue(t, this.clock) }));
  }

  /** 起播。已经在放就只是继续（时钟不动、基线不重拍：暂停中途那份「播放之前」仍然是那一份） */
  start(): AnimStart {
    const page = this.hooks.page();
    const marked = markedIds(page);
    if (marked.length === 0) return { ok: false, why: 'nobody' };
    const tracks = this.tracks();
    if (tracks.length === 0) return { ok: false, why: 'unusable' };
    if (!this.isPlaying) {
      for (const t of tracks) {
        if (this.baseline.has(t.id)) continue;
        const spot = animatableOf(page, t.id);
        if (spot !== null) this.baseline.set(t.id, spot.current);
      }
      this.setPlaying(true);
    }
    return { ok: true, tracks: tracks.length };
  }

  /** 暂停：留在原地。值不回退，因为用户下一步大概还是「继续」 */
  pause(): void {
    this.setPlaying(false);
  }

  toggle(): AnimStart | 'paused' {
    if (this.isPlaying) {
      this.pause();
      return 'paused';
    }
    return this.start();
  }

  /**
   * 停止 = 回到播放之前（2.15 最后一句）。基线写回去、时钟归零、基线清空：
   * 下一次播放拍的是**此刻**的原值，所以「拖完再播」不会把拖动前的位置翻回来。
   *
   * 命令层的那道闸用的也是这一条（`App.commit` 之前先 stop）：装回之后文档就是「未动画」的状态，
   * 事前快照因此与动画无关，撤销撤掉的是用户那一步而不是某一帧（第 9 节 #118）。
   */
  stop(): void {
    this.restore();
    this.clock = 0;
    this.baseline.clear();
    this.setPlaying(false);
  }

  /** 换页与换文档：停止并忘掉会话配置（id 是页内的，另一页上同号是另一个对象） */
  halt(): void {
    this.stop();
    this.forget();
  }

  /**
   * 只忘掉会话配置，不动播放状态与基线。
   * 分开是因为外壳那道闸的顺序有讲究：装回必须发生在**换页之前**（`stop()` 写的是当时那一页），
   * 而「是否真的换了页」只有换过之后才知道。两者合成一个 `halt` 就没法把它们排在两侧。
   */
  forget(): void {
    this.configs.clear();
  }

  /**
   * 「记录当前状态」（2.15 最后一句的显式出口）之后调它：把此刻的值认成新的基线。
   * 记下来的值已经在文档里了（提交那一步写的就是它），所以这里不写、只记账。
   */
  rebase(): void {
    const page = this.hooks.page();
    this.baseline.clear();
    for (const t of this.tracks()) {
      const spot = animatableOf(page, t.id);
      if (spot !== null) this.baseline.set(t.id, spot.current);
    }
  }

  /** 有没有要装回的位置（`stop` 该不该说「回到播放之前」）。暂停在中途也算有：那份原值还在记着 */
  get restorable(): boolean {
    return this.baseline.size > 0;
  }

  /**
   * 推进一个墙钟增量（秒）。返回真正写进文档的格数；暂停态与非正的增量都是 0——
   * 这一句就是「动画不改变文件数据」的实现：不在播放就没有任何写入。
   */
  advance(dtWall: number): number {
    if (!this.isPlaying || !(dtWall > 0)) return 0;
    this.clock += Math.min(dtWall, MAX_FRAME_SECONDS) * this.rate;
    const page = this.hooks.page();
    let wrote = 0;
    for (const t of this.tracks()) {
      if (writeAnimValue(page, t.id, trackValue(t, this.clock))) wrote++;
    }
    if (wrote > 0) this.hooks.repaint();
    // 「一次」全部走完就自己停：留着 rAF 空转，用户看不出它还在放，而 CPU 知道
    if (this.tracks().every((t) => trackDone(t, this.clock))) this.stop();
    return wrote;
  }

  private restore(): void {
    const page = this.hooks.page();
    for (const [id, value] of this.baseline) writeAnimValue(page, id, value);
  }

  private setPlaying(next: boolean): void {
    if (this.isPlaying === next) return;
    this.isPlaying = next;
    this.hooks.onPlay(next);
  }
}

/** 输入框里可能什么都能打出来：非有限数退回 `fallback`，给了范围的再夹一刀 */
function pick(x: number | undefined, fallback: number, min?: number, max?: number): number {
  if (x === undefined || !Number.isFinite(x)) return fallback;
  if (min !== undefined && x < min) return min;
  if (max !== undefined && x > max) return max;
  return x;
}
