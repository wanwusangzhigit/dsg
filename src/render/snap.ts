/**
 * 吸附（agents.md 4.3「吸附指示」+ 8.4 DOCS 的 snap_* 三标志）。
 *
 * **不 import `io/`**：这里要的是「一组吸附口径」，不是「`.gsb` 的某个字段」。
 * 文档层（`src/document/`）负责把 `DOCS.snapEnabled/snapToGrid/snapToObject/gridSpacing` 映射成 `SnapOptions`，
 * 于是格式演进（新增第 4 个 snap 位）不会波及渲染层，反过来渲染层想改容差也不必动格式。
 *
 * **两条不同的吸附规则**（裁决登记在 ARCHITECTURE 第 9 节）：
 * - 网格吸附是**无条件取整**：用户打开「吸附到网格」就是要落在格点上，再套一层距离阈值
 *   会出现「离格点远一点就飘」的行为，那不是吸附而是抖动。
 * - 对象吸附是**距离阈值内才生效**：贴到已有对象上显然是刻意操作，离得远就不该改用户给的坐标。
 * - 两者都命中时**对象优先**：能贴到现成的点/线上是更强的意图（作图要的是「共点」而不是「整数坐标」），
 *   而网格点几乎处处都有，永远会让对象吸附失去机会。
 *
 * 网格只实现方形格（`gridSpacing > 0`）；三角格与极坐标格的吸附语义在 8.4 里没有对应参数
 * （只有一个 `grid_mode` 显示位），等 M4-G 真把三种格子的绘制口径定下来再补，此处不猜。
 */

import type { Vec2 } from '../core/geometry/vec2';
import type { Hit, HitTarget } from './hit';
import { hitCandidates } from './hit';
import { worldToScreen, type Viewport } from './viewport';
import { HIT_TOL_PX } from './theme';

export interface SnapOptions {
  readonly enabled: boolean;
  readonly toGrid: boolean;
  readonly toObject: boolean;
  /** 世界单位。<= 0 或非有限值视为「没有网格可吸」 */
  readonly gridSpacing: number;
  /** 网格原点，默认世界原点 */
  readonly gridOrigin?: Vec2;
  /** 对象吸附的像素容差，默认 `HIT_TOL_PX` */
  readonly objectTolPx?: number;
}

export type SnapKind = 'none' | 'grid' | 'object';

export interface SnapResult {
  /** 吸附后的世界坐标（未吸附时就是输入值） */
  readonly world: Vec2;
  readonly kind: SnapKind;
  /** 吸附指示标记的位置（4.3）；`none` 时为 null */
  readonly marker: Vec2 | null;
  /** 吸附到的对象 id（网格为 null） */
  readonly objectId: number | null;
  /** 吸附到曲线上的参数 t，供「在对象上作点」直接用 */
  readonly param: number | null;
  /** 被吸附挪动的距离（世界单位），0 表示原样返回 */
  readonly shift: number;
}

const NO_SNAP = (world: Vec2): SnapResult => ({ world, kind: 'none', marker: null, objectId: null, param: null, shift: 0 });

export function snapPoint(
  vp: Viewport,
  raw: Vec2,
  opts: SnapOptions,
  targets: readonly HitTarget[]
): SnapResult {
  if (!opts.enabled) return NO_SNAP(raw);

  if (opts.toObject) {
    const tolPx = opts.objectTolPx ?? HIT_TOL_PX;
    const hits = hitCandidates(vp, targets, screenOf(vp, raw), tolPx);
    const snapTo = pickObjectSnap(hits);
    if (snapTo !== null) {
      return {
        world: snapTo.nearestWorld,
        kind: 'object',
        marker: snapTo.nearestWorld,
        objectId: snapTo.id,
        param: snapTo.param,
        shift: distWorld(raw, snapTo.nearestWorld)
      };
    }
  }

  if (opts.toGrid && Number.isFinite(opts.gridSpacing) && opts.gridSpacing > 0) {
    const snapped = snapToGrid(raw, opts.gridSpacing, opts.gridOrigin ?? { x: 0, y: 0 });
    return {
      world: snapped,
      kind: 'grid',
      marker: snapped,
      objectId: null,
      param: null,
      shift: distWorld(raw, snapped)
    };
  }

  return NO_SNAP(raw);
}

/**
 * 对象吸附只在「点」与「曲线」两档里挑，借用命中测试的排序结果取第一个：
 * 贴着一个点又贴着一条线时吸到点上（作图的人要的是共点）；
 * 区域内部与文本不作为吸附目标——那两类没有「贴上去」的几何含义。
 */
function pickObjectSnap(hits: readonly Hit[]): Hit | null {
  for (const h of hits) {
    if (h.priority === 'point' || h.priority === 'curve') return h;
  }
  return null;
}

export function snapToGrid(p: Vec2, spacing: number, origin: Vec2 = { x: 0, y: 0 }): Vec2 {
  if (!Number.isFinite(spacing) || spacing <= 0) return p;
  const kx = Math.round((p.x - origin.x) / spacing);
  const ky = Math.round((p.y - origin.y) / spacing);
  return { x: origin.x + kx * spacing, y: origin.y + ky * spacing };
}

/** 世界点 → 命中测试要的屏幕像素（只经由 `viewport.worldToScreen`，本文件不自己写 y 翻转） */
function screenOf(vp: Viewport, world: Vec2): Vec2 {
  return worldToScreen(vp, world);
}

function distWorld(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
