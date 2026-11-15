/**
 * 剪贴板上的一块对象碎片（2.12 的复制 / 剪切 / 粘贴 / 原地复制，M5-C）。
 *
 * **碎片装的是上游闭包，不是选中集**（#111）：一个中点没有父对象就重建不出来——
 * `Scene.add` 直接拒绝缺父的入图。于是复制一个中点会连它的两个端点一起带走，
 * 粘出来的是一份还能拖着走的同构造，那才是 2.12 那条「复制」要的东西。
 * 剪切不一样：它删的仍然只有选中的那几格，级联由依赖图说了算，与闭包无关。
 *
 * **碎片是内存里的一份会话状态**（#110）：不接系统剪贴板、不进 `.gsb`、撤销也不把它倒回去。
 * 对象碎片是带依赖边与 id 引用的结构化数据，塞进系统剪贴板那三种格式（文本 / 图片 / 文件）
 * 里的任何一种都等于另发明一种格式，而禁止事项 5 刚刚说过不许换格式。
 * 「复制为图片」要的确是 PNG 字节，那是另一件事，归 M6 的导出（与「文件 › 导出图片」共用一个编码器）。
 *
 * **id 只在装回去时重映射**（#112）：碎片里保留原来的 id，因为那是重映射表的键。
 * 全代码库里 payload 带着 id 的只有两处——`CALCULATION` 的逆波兰序列（8.7）与
 * `ITERATION` 的深度参数来源，两处都规定「那个 id 必须同时是父对象」，
 * 于是下面「父都落地了吗」这一道检查顺带覆盖了它们，不必各数一遍。
 * 加第三种带 id 的 payload 时必须同时改 `port()`，`test/document/fragment.test.ts` 有一条对照断言守着这件事。
 */

import { RpnOp, type ExprToken } from '../core/expression/rpn';
import type { Vec2 } from '../core/geometry/vec2';
import type { Params } from '../core/objects/params';
import { ObjType } from '../core/objects/types';
import type { ObjectState, Page } from './page';

/** 碎片的一格。`from` = 复制时它在那一页上的 id；落地时它拿的是新号（3.2 永不复用） */
export interface FragmentCell {
  readonly from: number;
  readonly state: ObjectState;
}

/** 一次复制的产物 */
export interface Fragment {
  /** 按依赖序：每一格的父都排在它前面，所以装回去不必多轮扫描 */
  readonly cells: readonly FragmentCell[];
  /** 选中集里实际还在页上的格数。状态栏那句「复制 3 个对象（连带 5 个前置对象）」要用这两个数 */
  readonly picked: number;
  /** 碎片自己的中心（世界坐标）。粘贴把它对准落点，副本才不会与原物严丝合缝地叠在一起（#113） */
  readonly center: Vec2;
}

export interface PasteOutcome {
  /** 装出来的新 id，按依赖序 */
  readonly ids: readonly number[];
  /** 没装出来的格。`why` 是给用户看的一句话，状态栏直接念 */
  readonly dropped: readonly { readonly from: number; readonly why: string }[];
}

/**
 * 取上游闭包并拍成碎片。返回 null = 这一份复制没有意义（什么都没选中，或选中的已经不在了）。
 *
 * 两遍走图是有道理的：第一遍收闭包（不必管次序，重复由 `need` 挡住），
 * 第二遍按 `idsInDepOrder()` 过滤，于是碎片的次序天然就是拓扑序，这里不用自己再排一次。
 */
export function captureFragment(page: Page, ids: readonly number[]): Fragment | null {
  const need = new Set<number>();
  let frontier = [...ids];
  while (frontier.length > 0) {
    const next: number[] = [];
    for (const id of frontier) {
      if (need.has(id)) continue;
      const state = page.objectState(id);
      if (state === null) continue;
      need.add(id);
      for (const p of state.node.parents) next.push(p);
    }
    frontier = next;
  }
  if (need.size === 0) return null;

  const cells: FragmentCell[] = [];
  for (const id of page.scene.idsInDepOrder()) {
    if (!need.has(id)) continue;
    const state = page.objectState(id);
    if (state !== null) cells.push({ from: id, state });
  }
  return { cells, picked: ids.filter((id) => page.scene.has(id)).length, center: centerOf(cells) };
}

/**
 * 把一块碎片装进某一页（粘贴与原地复制共用这一条路，差别只在 `at` 怎么算）。
 *
 * 落点 `at` 是「碎片中心该去的那个世界坐标」，不是左上角：拖动过的图形其中心才是用户眼里的位置。
 * 装不进去的格会带走它的依赖者——下一格的父查不到，于是同一句检查会把它也判掉，级联不需要额外的遍历。
 */
export function installFragment(page: Page, frag: Fragment, at: Vec2): PasteOutcome {
  const d: Vec2 = { x: at.x - frag.center.x, y: at.y - frag.center.y };
  const map = new Map<number, number>();
  const ids: number[] = [];
  const dropped: { from: number; why: string }[] = [];

  for (const cell of frag.cells) {
    const parents = cell.state.node.parents;
    const missing = parents.find((p) => !map.has(p));
    if (missing !== undefined) {
      dropped.push({ from: cell.from, why: `它依赖的第 ${missing} 号没装出来` });
      continue;
    }
    const made = page.paste(port(cell.state.node.params, map, d), parents.map((p) => remapOf(map, p)), cell.state.meta);
    if (!made.ok) {
      dropped.push({ from: cell.from, why: '这一页不收它（依赖成环或父对象不对）' });
      continue;
    }
    map.set(cell.from, made.id);
    ids.push(made.id);
  }
  // 标签是与原物同一份，粘出来就是两个 A：#99 那条收拾规则在这里同样成立，且不必另写一份
  page.relabelCollisions(ids);
  page.select(ids, 'replace');
  return { ids, dropped };
}

/* ------------------------------------------------------------------ 位置的搬运 */

/**
 * 「原地复制」的位移，按**屏幕像素**定（#113）。
 * 定成世界量的话，缩到 1:200 时副本会跑出画面、缩到 40:1 时两份严丝合缝地叠着看不出区别——
 * 而这条功能的全部意义是「让用户看得见自己复制出了第二份」。按像素定就与缩放无关。
 */
export const DUPLICATE_OFFSET_PX = 20;

/** 原地复制的落点：碎片中心沿屏幕右下挪 `DUPLICATE_OFFSET_PX` 那么多像素（世界 y 轴朝上，所以是减） */
export function duplicateTarget(frag: Fragment, scale: number): Vec2 {
  const step = DUPLICATE_OFFSET_PX / scale;
  return { x: frag.center.x + step, y: frag.center.y - step };
}

/**
 * 一格里**那个是位置的字段**。每格最多一个：自由点看坐标、变换看字面中心、
 * 度量 / 参数 / 计算看锚点。偏移与中心计算共用这张表——两处各数一遍迟早有一处漏掉某个类型，
 * 副本就会歪一半（锚点跟着走而几何不跟，或反过来）。
 *
 * `moveTo` 造的是一**份新的** params：粘贴出来的对象与原对象各拿各的构造定义，
 * 共享引用就等于让一次就地修改顶穿两份账（内核不许就地改，这里也不给它开先例）。
 */
function positionOf(params: Params): { readonly at: Vec2; readonly moveTo: (d: Vec2) => Params } | null {
  switch (params.type) {
    case ObjType.FREE_POINT: {
      const v = params.value;
      return { at: v, moveTo: (d) => ({ type: ObjType.FREE_POINT, value: { x: v.x + d.x, y: v.y + d.y } }) };
    }
    case ObjType.TRANSFORM_IMAGE: {
      const c = params.value.center;
      return {
        at: c,
        moveTo: (d) => ({ type: ObjType.TRANSFORM_IMAGE, value: { ...params.value, center: { x: c.x + d.x, y: c.y + d.y } } })
      };
    }
    case ObjType.CALCULATION: {
      const a = params.value.anchor;
      return { at: a, moveTo: (d) => ({ type: ObjType.CALCULATION, value: { ...params.value, anchor: { x: a.x + d.x, y: a.y + d.y } } }) };
    }
    case ObjType.PARAMETER: {
      const a = params.value.anchor;
      return { at: a, moveTo: (d) => ({ type: ObjType.PARAMETER, value: { ...params.value, anchor: { x: a.x + d.x, y: a.y + d.y } } }) };
    }
    case ObjType.MEASURE_ANGLE: {
      const a = params.value.anchor;
      return { at: a, moveTo: (d) => ({ type: ObjType.MEASURE_ANGLE, value: { ...params.value, anchor: { x: a.x + d.x, y: a.y + d.y } } }) };
    }
    case ObjType.MEASURE_LENGTH:
    case ObjType.MEASURE_DISTANCE:
    case ObjType.MEASURE_AREA:
    case ObjType.MEASURE_PERIMETER:
    case ObjType.MEASURE_COORD:
    case ObjType.MEASURE_SLOPE:
    case ObjType.MEASURE_RATIO: {
      const a = params.value.anchor;
      return { at: a, moveTo: (d) => ({ type: params.type, value: { ...params.value, anchor: { x: a.x + d.x, y: a.y + d.y } } }) };
    }
    default:
      return null;
  }
}

function centerOf(cells: readonly FragmentCell[]): Vec2 {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const cell of cells) {
    const spot = positionOf(cell.state.node.params);
    if (spot === null) continue;
    minX = Math.min(minX, spot.at.x);
    maxX = Math.max(maxX, spot.at.x);
    minY = Math.min(minY, spot.at.y);
    maxY = Math.max(maxY, spot.at.y);
  }
  // 一块只由线段 / 圆这类「自己没有位置」的格组成的碎片，中心退回原点：偏移照样自洽（delta = at - 0）
  if (!Number.isFinite(minX)) return { x: 0, y: 0 };
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

/* ------------------------------------------------------------------ id 的重映射 */

/**
 * 查不到就原样交回：调它的地方已经先确认过「父都落地了」，而 payload 里的 id 按 8.7 与 7.4
 * 必定是某个父对象，所以这一支走不到。写成全函数是为了这里不抛（禁止事项 6 的精神）。
 */
function remapOf(map: ReadonlyMap<number, number>, id: number): number {
  return map.get(id) ?? id;
}

function portToken(token: ExprToken, map: ReadonlyMap<number, number>): ExprToken {
  if (token.op === RpnOp.PUSH_MEASURE || token.op === RpnOp.PUSH_PARAM) return { op: token.op, id: remapOf(map, token.id) };
  return token;
}

/** 落地那一格该有的构造定义：位置搬过去（#113），id 引用改指新号（#112） */
function port(params: Params, map: ReadonlyMap<number, number>, d: Vec2): Params {
  const spot = positionOf(params);
  const moved = spot === null ? params : spot.moveTo(d);
  switch (moved.type) {
    case ObjType.CALCULATION:
      return { type: ObjType.CALCULATION, value: { ...moved.value, expr: moved.value.expr.map((t) => portToken(t, map)) } };
    case ObjType.ITERATION: {
      // 深度参数「必须是最后一个父对象」（7.4），0 = 用常数深度，那不是 id，不必换
      const src = moved.value.depthSource;
      return { type: ObjType.ITERATION, value: { ...moved.value, depthSource: src === 0 ? 0 : remapOf(map, src) } };
    }
    default:
      return moved;
  }
}
