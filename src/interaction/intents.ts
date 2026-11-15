/**
 * 工具产生的**意图**（agents.md 5 的「每次鼠标事件返回下一个状态与产生的命令」）。
 *
 * 这里刻意不叫 `Command`：第 6 章的 `Command` 是「可撤销、可重做、可合并」的对象，那需要起始状态快照与
 * `coalesceWith`，属 M5；而状态机在 M4 就要能被测试。所以交互层只描述**用户做了什么**，
 * 由应用层把它包成命令（`applyIntent` 是这一对之间的唯一通道）。这样分还有一个硬好处：
 * 拖动中途的 `liveMove` 天生不进撤销栈（第 12 章禁止事项 3），因为撤销条目只在 `endMove` 上构造。
 */

import type { Vec2 } from '../core/geometry/vec2';
import type { Params } from '../core/objects/params';
import type { ObjType } from '../core/objects/types';

export type ToolIntent =
  /** 参数槽凑齐 → 新造一个对象。`parents` 的顺序就是签名的顺序（内核的父序是定义的一部分） */
  | { readonly kind: 'construct'; readonly type: ObjType; readonly parents: readonly ConstructionParent[]; readonly params: Params }
  /** 拖动过程中的每一帧：立刻改场景，但不入撤销栈 */
  | { readonly kind: 'liveMove'; readonly id: number; readonly to: Vec2 }
  /**
   * 松手那一帧：整段拖动到此结束（ch.6 的「起始状态 → 结束状态」）。
   * `from` 是给「按位移重算起点」那种做法准备的，命令层**不用它**：一个点的位置不等于一段历史，
   * 子孙对象在起点那一刻的几何只能从当时拍下的快照里拿（`command/drag_anchor.ts`），
   * 从 `from` 反推要重新求值，而 3.3 的保证是「参数回到原值 ⇒ 几何相同」，不是「几何能从位置复原」。
   * 留着这个字段是因为状态机自己要用它算位移（`drag.points[].from`），也是调试时最想看的那个数。
   */
  | { readonly kind: 'endMove'; readonly id: number; readonly from: Vec2; readonly to: Vec2 }
  | { readonly kind: 'liveSlide'; readonly id: number; readonly to: Vec2 }
  /**
   * 拖动参数滑块的一帧（2.5）。与 `liveMove` 同一套分工：中间帧只改文档、不进撤销栈，
   * 松手那一帧的 `endParam` 才配一条条目（禁止事项 3）。
   * 带的是**原始值**而不是夹好的值：夹区间与吸附步长是求值口径（#29），这里再算一遍就是第二个真值。
   */
  | { readonly kind: 'liveParam'; readonly id: number; readonly value: number }
  /** 滑块松手：`from` 是按下那一刻的原始值，撤销条目用快照，这个数只给状态栏与调试看 */
  | { readonly kind: 'endParam'; readonly id: number; readonly from: number; readonly value: number }
  /** 路径点松手：与 `endMove` 同一套道理，起点位置只是参考，撤销用的是快照 */
  | { readonly kind: 'endSlide'; readonly id: number; readonly from: Vec2; readonly to: Vec2 }
  | { readonly kind: 'select'; readonly ids: readonly number[]; readonly mode: SelectionMode };

export type SelectionMode = 'replace' | 'toggle' | 'addToBox';

/**
 * 一个父项：已有对象 id，或**本次构造顺手新建的自由点位置**（用户在空白处落的那个点）。
 *
 * 为什么让 intent 带坐标而不是让状态机先建点：状态机不改文档（3.1 的分界线），
 * 而隐式点又必须与构造对象同生同灭——点两下画歪了（两点重合）时应当一个对象都不留下。
 * 于是「建点」这件事由 `apply.ts` 在唯一入口处做，失败就整批回滚（第 9 节 #73）。
 */
export type ConstructionParent = number | Vec2;
