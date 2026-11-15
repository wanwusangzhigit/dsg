/**
 * DOM 侧的**编译期契约**（M4-D）。
 *
 * 主 `tsconfig.json` 的 `lib` 只有 ES2022——那既是 3.1 的纯度守卫（内核与渲染层拿不到 DOM），
 * 也是渲染层能录制测试的前提。代价是「`render/canvas2d.ts` 的结构子集到底能不能容纳真实的
 * `CanvasRenderingContext2D`」这件事在主配置里根本检查不到：桩满足了接口，真浏览器未必。
 *
 * 于是这一小块 DOM 代码单独走 `tsconfig.web.json`（`lib` 加 DOM，`npm run typecheck:web`），
 * 它唯一的作用就是让那条兼容性在编译期成立或失败，而不必等到 M4-F 打开浏览器。
 * 这里没有运行期逻辑：外壳（M4-F）拿到的就是 `canvas.getContext('2d')` 的原物。
 */

import type { CanvasTarget } from '../render/canvas2d';

/** 真实上下文必须能直接当 `CanvasTarget` 用（结构化子集，不需要适配层） */
export type ContextIsTarget = CanvasRenderingContext2D extends CanvasTarget ? true : false;

/** 上面那个条件类型必须为真——不成立时这一行直接编译报错（`true` 赋不进 `false`），而不是留下一个没人读的别名 */
export const contractHolds: ContextIsTarget = true;

/** 取上下文这一步也过一遍类型检查：返回类型不匹配时这里就红，而不是留给运行期 */
export function canvasTarget(canvas: HTMLCanvasElement): CanvasTarget | null {
  const ctx = canvas.getContext('2d');
  return ctx === null ? null : ctx;
}
