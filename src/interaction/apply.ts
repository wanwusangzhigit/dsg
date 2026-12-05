/**
 * intent → 文档变更（内部规范 3.1 的分界线：状态机只说「要做什么」，这里才有人动 `Scene`）。
 *
 * 单独成文件是为了 M5 的接入点只有一处：撤销栈要包住的正是这个函数
 * （`liveMove`/`liveSlide` 直接应用、不入栈；`endMove`/`endSlide` 才配一条 `MoveCommand`，
 * 这是禁止事项 3「拖动过程中不产生撤销条目」的落地形式，见 ARCHITECTURE.md 第 9 节 #72）。
 *
 * `construct` 的退化处理（3.3）：`Scene.add` 会照常入库并把节点标成 invalid（这是格式往返与
 * 后代级联冻结的要求），但**外壳必须知道这一笔画歪了**——否则用户点了两下，屏幕上什么都没出现，
 * 也没有任何解释。所以这里把节点上的退化原因原样报成 `ok:false`，由调用方决定提示还是回滚
 * （ch.6 的完整命令级回滚在 M5 实现；本次顺手建出的隐式点已经在 `fail` 里收回去了）。
 */

import type { Degenerate, Result } from '../core/result';
import type { Vec2 } from '../core/geometry/vec2';
import type { Params } from '../core/objects/params';
import { withNumField } from '../core/objects/params';
import { ObjType } from '../core/objects/types';
import type { Scene } from '../core/objects/scene';
import type { ToolIntent } from './intents';

export type ApplyOutcome = { readonly ok: true; readonly ids: readonly number[] } | { readonly ok: false; readonly error: Degenerate };

const NOTHING: ApplyOutcome = { ok: true, ids: [] };

const freePointAt = (p: Vec2): Params => ({ type: ObjType.FREE_POINT, value: { x: p.x, y: p.y } });

/**
 * `shared` 只在一批意图之间传递：n 等分这类「一槽 → 多对象」的工具让多个对象引用**同一个**
 * 隐式父点对象，若每个 `construct` 各建一次，用户点一下空处就会多出几份重复的点。
 * 按 `Vec2` 的引用去重而不是按坐标：两个不同槽落在同一点仍然应该是两个点。
 */
export function applyIntent(scene: Scene, intent: ToolIntent, shared?: Map<Vec2, number>): ApplyOutcome {
  switch (intent.kind) {
    case 'construct': {
      // 父项里的坐标 = 用户在空白处落的隐式点：它只为了这次构造而存在，所以在这里、且只在这里进文档
      const implicit: number[] = [];
      const parents: number[] = [];
      for (const p of intent.parents) {
        if (typeof p === 'number') {
          parents.push(p);
          continue;
        }
        const cached = shared?.get(p);
        if (cached !== undefined) {
          parents.push(cached);
          continue;
        }
        const made = scene.add(freePointAt(p), []);
        if (!made.ok) return fail(scene, implicit, made.error);
        shared?.set(p, made.value.id);
        implicit.push(made.value.id);
        parents.push(made.value.id);
      }
      const r = scene.add(intent.params, parents);
      if (!r.ok) return fail(scene, implicit, r.error);
      const node = r.value.node;
      if (node.state === 'invalid') {
        return fail(scene, implicit, node.degenerate ?? { reason: 'numeric', detail: { why: 'no_geometry' } });
      }
      return { ok: true, ids: [...implicit, r.value.id] };
    }
    case 'liveMove':
    case 'endMove':
      return one(scene.movePoint(intent.id, intent.to), intent.id);
    case 'liveSlide':
    case 'endSlide':
      return one(scene.slideOnPath(intent.id, intent.to), intent.id);
    case 'liveParam':
    case 'endParam': {
      // 滑块的写入与属性面板共用 `withNumField`（内核里唯一改那几格数字的地方），
      // 夹区间与吸附留给求值：这里若先算一遍，屏幕上那个数与面板那一格就是两套真值（#29）
      const node = scene.node(intent.id);
      if (node === undefined) return NOTHING;
      const next = withNumField(node.params, 'value', intent.value);
      if (next === null) return NOTHING;
      return one(scene.replaceParams(intent.id, next), intent.id);
    }
    case 'select':
      // 选择集不是文档状态：外壳与面板自己记账（4.2 的「用户偏好与文档数据分离」同源）
      return NOTHING;
  }
}

export function applyIntents(scene: Scene, intents: readonly ToolIntent[]): ApplyOutcome {
  const ids: number[] = [];
  const shared = new Map<Vec2, number>();
  for (const intent of intents) {
    const r = applyIntent(scene, intent, shared);
    if (!r.ok) return r;
    ids.push(...r.ids);
  }
  return { ok: true, ids };
}

/** `endMove` 重复应用是幂等的（`movePoint` 只写 params），所以拖动结束时再落一次位置不危险 */
function one(r: Result<number>, id: number): ApplyOutcome {
  return r.ok ? { ok: true, ids: [id] } : { ok: false, error: r.error };
}

/**
 * 构造失败时把这次顺手建出的隐式点撤掉（ch.6 的「失败必须原子回滚」在这一层能做的部分）。
 *
 * `Scene.remove` 按依赖图级联：那个没建成的对象以隐式点为父，于是也跟着消失，
 * 文档回到点击之前的样子——用户没点过的东西不该因为一次画歪的落点留在场景里。
 * 全用已有对象时没有可回滚的，按 3.3 让 invalid 节点留在文档中（它看得见、能恢复、后代冻结）。
 * 删除结果不检查：这些 id 是本次调用刚建出来的，不可能在途中被别人删掉。
 */
function fail(scene: Scene, implicit: readonly number[], error: Degenerate): ApplyOutcome {
  for (const id of implicit) scene.remove(id);
  return { ok: false, error };
}
