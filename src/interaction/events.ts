/**
 * 平台中立的事件结构（agents.md 5 的 `Tool` 接口所缺的那一块）。
 *
 * 规范写的是 `onPointerDown(ctx, ev: PointerEvent)`，但 DOM 的 `PointerEvent` 不能进交互层：
 * 3.1 要求状态机可单测，而带 DOM 类型的模块只能跑在浏览器里（主 tsconfig 的 `lib` 也根本没有 DOM）。
 * 于是这里给出**结构等价**的中立事件——外壳（M4-F）负责把真实事件折成这三个小对象，
 * 折的动作只有三件事：取坐标、取修饰键、取按钮。裁决见 ARCHITECTURE.md 第 9 节 #69。
 *
 * **坐标一律是画布内的 CSS 像素**，原点在画布左上角：世界坐标由状态机自己用 `viewport.screenToWorld`
 * 换算——7.1 的视口公式只住在 `render/viewport.ts`，工具层拿到的永远是屏幕数，不许自己减原点、除缩放。
 */

import type { Vec2 } from '../core/geometry/vec2';

export type PointerPhase = 'down' | 'move' | 'up';

/** 物理按钮。`'none'` 只出现在 `move` 相位（鼠标悬停移动时没有任何键按下） */
export type PointerButton = 'left' | 'right' | 'middle' | 'none';

export interface PointerInput {
  readonly phase: PointerPhase;
  /** 画布内 CSS 像素 */
  readonly x: number;
  readonly y: number;
  readonly button: PointerButton;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  /** macOS 的 ⌘。与 ctrl 分开是因为「撤销」在两边是两个键（4.6 的快捷键表可配置） */
  readonly meta: boolean;
}

/**
 * 4.3 的「双指缩放 / 平移」：外壳把 `wheel`（含 ctrlKey 的滚轮即 pinch-zoom）折成这一条，
 * 交互层只看到「以屏幕某点为锚、按一个倍率缩放」或「按屏幕位移平移」。
 */
export interface WheelInput {
  readonly x: number;
  readonly y: number;
  /** 缩放档：`deltaY` 的符号折算成的倍率（>1 放大）。平移用的是 `panPx`，两者不同时出现 */
  readonly zoomFactor: number;
  readonly panPx: Vec2;
  readonly shift: boolean;
  readonly ctrl: boolean;
}

/** 键盘事件。`key` 用 DOM 的原值（`'Escape'` / `'Enter'` / `'Delete'` / `'v'` / `'='`…），不做二次编码 */
export interface KeyInput {
  readonly key: string;
  readonly code: string;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
  readonly repeat: boolean;
}

/** 4.3 的光标语义：工具 × 悬停目标决定光标 */
export type CursorKind =
  | 'default'
  | 'crosshair'
  | 'pointer'
  | 'grab'
  | 'grabbing'
  | 'move'
  /** 参数滑块（2.5）：横向拖动改数值，光标要说的是「只有左右有用」 */
  | 'ew-resize'
  | 'text'
  | 'not-allowed';

export function pointerAt(x: number, y: number, phase: PointerPhase, button: PointerButton = 'none'): PointerInput {
  return { phase, x, y, button, shift: false, ctrl: false, alt: false, meta: false };
}

/** 测试与外壳都从这里造事件：默认的「左键、无修饰键」比八个布尔参数更难写错 */
export function click(x: number, y: number, phase: PointerPhase, over: Partial<PointerInput> = {}): PointerInput {
  return { ...pointerAt(x, y, phase, 'left'), ...over };
}

export function key(keyName: string, over: Partial<KeyInput> = {}): KeyInput {
  return { key: keyName, code: '', shift: false, ctrl: false, alt: false, meta: false, repeat: false, ...over };
}
