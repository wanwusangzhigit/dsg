/**
 * 参数槽位的种类与判收（内部规范 5 的「参数槽位机制」）。
 *
 * 5 给的签名例子是「线段 = [Point, Point]」「垂线 = [Point, Line]」，这里把它落到**内核的真实口径**上：
 * 槽位种类不是按 UI 的说法发明的，而是逐一对应 `evaluate.ts` 里那些 `asPoint` / `hostLineish` /
 * `radiusFrom` / `centeredOperands` 检查。理由很直接——签名写宽了，用户在画布上点了半天才被告知
 * 「这个对象不能用」；写窄了，合法的构造被禁掉。两者都是交互层的 bug，而判据只应有一份。
 *
 * 这一层不做命中，也不做吸附：它只回答「这个对象的几何能不能装进这个槽位」。
 */

import type { Geometry } from '../core/geometry/geometry';
import { isLineish } from '../core/geometry/geometry';
import type { Vec2 } from '../core/geometry/vec2';
import { domainOf } from '../core/geometry/path';
import { ObjType } from '../core/objects/types';

/**
 * 槽位种类。命名跟着 `Geometry['kind']` 走，不跟着对象类型走：
 * 「线」这个槽收的是 segment / ray / line / vector 四种几何，而它们在 3.5 里是四个不同的 ObjType。
 *
 * 后面那批名字别扭的种类（`finiteCurve` / `radius` / `shape` / `region` / `vector`）是从内核的
 * 拒绝分支里逆向出来的，不是审美选择：`MEASURE_LENGTH` 拿到射线就报 `length_needs_finite_curve`，
 * `CIRCLE_CR` 的第二参数只过 `radiusFrom`，`TRANSFORM_IMAGE` 的平移只认 `kind === 'vector'`
 * （拿线段当平移向量会被拒）。槽位比内核宽 = 用户在画布上点完才知道不行；比内核窄 = 合法构造被禁。
 */
export type SlotKind =
  | 'point'
  | 'line'
  | 'curve'
  | 'circle'
  | 'arc'
  | 'polygon'
  | 'region'
  | 'path'
  | 'scalar'
  | 'radius'
  | 'finiteCurve'
  /** 截取长度的来源：有限曲线、单值度量，或两个点里的第一个 */
  | 'lengthInput'
  | 'vector'
  | 'shape'
  | 'mirror'
  | 'lineOrPoint'
  | 'pointOrCircle'
  | 'text';

/**
 * 一个槽位：种类 + 给状态栏与属性面板看的名字（「顶点」「角内一点」这类角色名，因为同一类型在不同签名里角色不同）
 */
export interface Slot {
  readonly kind: SlotKind;
  readonly role: string;
  /** true = 变长槽：这个槽位可以重复装满多个对象（多边形、迭代初象）。必须排在签名末尾 */
  readonly variadic?: boolean;
  /** 变长槽的最少装填个数（多边形 3）。缺省 1 */
  readonly min?: number;
  /**
   * true = 这个槽可以不填。它与「能否提交」无关——提交条件由工具的 `arity` 给（见 tool.ts），
   * 因为中点的「一条线段」与「两个点」两种形态没法用槽位个数表达。
   */
  readonly optional?: boolean;
  /** 额外的结构条件：`closed` = 多边形必须闭合，`onPath` = 必须是路径上的点（轨迹驱动者） */
  readonly requires?: 'closed' | 'onPath';
}

/** 这个几何能不能装进这个槽 */
export function slotAccepts(kind: SlotKind, g: Geometry): boolean {
  switch (kind) {
    case 'point':
      return g.kind === 'point';
    case 'line':
      return isLineish(g);
    case 'curve':
      // 不含多边形：边界是折线，求交与路径另有口径，`intersect` 不接受它
      return isLineish(g) || g.kind === 'circle' || g.kind === 'arc';
    case 'circle':
      return g.kind === 'circle';
    case 'arc':
      return g.kind === 'arc';
    case 'polygon':
      return g.kind === 'polygon';
    case 'region':
      // 面积/周长的三个可选宿主；`*_INTERIOR` 求值后就是它的边界几何，所以内部对象也能装进来且答案一致
      return g.kind === 'polygon' || g.kind === 'circle' || g.kind === 'arc';
    case 'finiteCurve':
      // 长度不能问射线和直线（无限长），也不能问圆（该用周长）
      return g.kind === 'segment' || g.kind === 'vector' || g.kind === 'arc';
    case 'lengthInput':
      // 截取长度：线段/向量/弧的长度、单值长度度量，或两个点（第一点，收完还要第二点）
      return (
        g.kind === 'segment' ||
        g.kind === 'vector' ||
        g.kind === 'arc' ||
        g.kind === 'point' ||
        (g.kind === 'measure' && g.values.length === 1)
      );
    case 'path':
      return domainOf(g) !== null;
    case 'scalar':
      return g.kind === 'measure' && g.values.length === 1;
    case 'radius':
      // 圆(圆心,半径)：半径可以是一个点（几何距离）或一个单值度量（数值半径）
      return g.kind === 'point' || (g.kind === 'measure' && g.values.length === 1);
    case 'vector':
      // 平移向量：内核只认 kind === 'vector'，线段会被拒
      return g.kind === 'vector';
    case 'shape':
      return g.kind === 'point' || isLineish(g) || g.kind === 'circle' || g.kind === 'arc' || g.kind === 'polygon' || g.kind === 'text';
    case 'mirror':
      // 反射轴：中心对称（点）或轴对称（线类），圆与弧不能当镜像
      return g.kind === 'point' || isLineish(g);
    case 'lineOrPoint':
      // 中点的两种形态：一条线段，或者两个点里的第一个
      return g.kind === 'point' || isLineish(g);
    case 'pointOrCircle':
      // 轨迹的被追踪对象：内核只画得出点轨迹与圆族并集边界
      return g.kind === 'point' || g.kind === 'circle';
    case 'text':
      return g.kind === 'text';
  }
}

/**
 * `requires` 的那两条附加条件；不满足时槽位不收，报出的 `why` 给状态栏。
 * 「路径上的点」没法从几何看出来（`PointGeom` 只有坐标），所以调用方要把对象类型一并传进来——
 * 这条判据的真值在 3.5 的类型上，不在 3.4 的几何上。
 */
export function slotRejectReason(slot: Slot, g: Geometry, type: ObjType): string | null {
  if (!slotAccepts(slot.kind, g)) return 'slot_kind';
  if (slot.requires === 'closed' && !(g.kind === 'polygon' && g.closed)) return 'polygon_not_closed';
  if (slot.requires === 'onPath' && !isOnPathPoint(g, type)) return 'driver_not_on_path';
  return null;
}

/** 点是否「在某条路径上」：几何只带坐标，路径身份是 `POINT_ON_PATH` 这个类型给的 */
export function isOnPathPoint(g: Geometry, type: ObjType): boolean {
  return g.kind === 'point' && type === ObjType.POINT_ON_PATH;
}

/**
 * 「空处落点」能不能装进这个槽。落点一旦成立就是一个自由点，所以类型写死成 `FREE_POINT`
 * 再走同一个 `slotRejectReason`：预览与实际构造、点击已有对象与点击空白，判据只有一份
 * （4.3 不许两套，否则「预览画得出来、点下去没反应」）。
 * `requires:'onPath'`（轨迹驱动者）与 `scalar`（比值、旋转角）这类槽天然拒绝——空白里变不出一个数。
 */
export function implicitPointReason(slot: Slot, p: Vec2): string | null {
  return slotRejectReason(slot, { kind: 'point', p }, ObjType.FREE_POINT);
}

/**
 * 下一个待填的槽（4.3 的高亮判据与预览的「下一个参数」都用它）。
 * 末尾是变长槽时**永远**返回它：多边形画到第 10 个顶点仍然「还差一个顶点」，
 * 因为停止条件是 Enter 而不是数数（见 tools.ts 的 POLYGON）。
 */
export function nextSlot(signature: readonly Slot[], filledCount: number): Slot | null {
  const last = signature.at(-1);
  if (last?.variadic === true && filledCount >= signature.length - 1) return last;
  return signature[filledCount] ?? null;
}

/**
 * 状态栏文案（4.5 的「提示」）：「已选 1 个 · 还需 1 个：端点」这一类。
 * 必填计数不含 `optional` 槽（中点的第二点可以不填），也不为变长槽报「还需几个」——
 * 变长槽的停止条件是按 Enter，不是数数。
 */
export function describeSignature(signature: readonly Slot[], filled: readonly unknown[]): string {
  const next = signature[filled.length];
  if (next === undefined) {
    const last = signature.at(-1);
    if (last?.variadic === true) return `已选 ${filled.length} 个，可继续追加${last.role}，按 Enter 完成`;
    return '参数齐备，按 Enter 或再点击完成构造';
  }
  const remaining = signature.slice(filled.length).filter((s) => s.optional !== true);
  const need = remaining.length > 0 ? `还需 ${remaining.length} 个：${remaining.map((s) => s.role).join('、')}` : `还缺${next.role}`;
  return filled.length === 0 ? need : `已选 ${filled.length} 个 · ${need}`;
}
