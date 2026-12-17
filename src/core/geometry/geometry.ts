import type { Vec2 } from './vec2';

/**
 * 求值后的几何表示（区别于「构造定义」，见 内部规范 3.4）。
 * 构造定义 = 对象类型 + parents + params，求值结果 = 下面的 Geometry。
 */
export type LineishKind = 'segment' | 'ray' | 'line' | 'vector';

export interface PointGeom {
  readonly kind: 'point';
  readonly p: Vec2;
}

export interface LineishGeom {
  readonly kind: LineishKind;
  readonly a: Vec2;
  readonly b: Vec2;
}

export interface CircleGeom {
  readonly kind: 'circle';
  readonly center: Vec2;
  readonly r: number;
}

/** 弧：从 a0 逆时针扫到 a1（弧度）。span 为 0 或 2π 都表示整圆，不表示空弧。 */
export interface ArcGeom {
  readonly kind: 'arc';
  readonly center: Vec2;
  readonly r: number;
  readonly a0: number;
  readonly a1: number;
  /**
   * 「弓形内部」（2.3 / 第 7.4 节）与「扇形内部」共用这一份弧几何：
   * 扇形由两条半径围成，弓形由**弦**围成，因此填充路径、命中区域与面积公式不同，
   * 但边界的弧是同一条。用标记而不是新 kind，是为了让所有按 `kind` 分派的地方
   * （路径、槽位、变换、图层）继续把它当 arc 处理，只在四个真正不同的地方分叉。
   * `true` 只在 BOW_INTERIOR 的求值器里出现；裸弧与扇形内部没有这个字段。
   */
  readonly bow?: true;
}

export interface PolygonGeom {
  readonly kind: 'polygon';
  readonly pts: Vec2[];
  readonly closed: boolean;
}

export interface TextGeom {
  readonly kind: 'text';
  readonly anchor: Vec2;
  readonly text: string;
}

/** 自由笔迹：世界坐标的点集 + 线宽（世界单位）+ u32 RGBA 颜色 */
export interface InkGeom {
  readonly kind: 'ink';
  readonly points: readonly Vec2[];
  readonly color: number;
  readonly width: number;
}

export interface ImageGeom {
  readonly kind: 'image';
  readonly quad: [Vec2, Vec2, Vec2, Vec2];
  /** SVG 图片的 data URL；从旧文件读到的位图可能没有来源，此时渲染层跳过这一张 */
  readonly src?: string;
}

/**
 * 轨迹（2.7）。一条轨迹由若干条折线曲线组成：
 * 被追踪的是点 → 恰好 1 条曲线；被追踪的是圆 → 曲线是这一族圆的**并集边界**
 * （包络两支 + 端点成员圆），裁决见 ARCHITECTURE.md 第 7.7 节。
 * 闭合曲线（整圆轨迹、端点成员圆）以「首尾同点」表达，不另设 closed 标志。
 */
export interface LocusGeom {
  readonly kind: 'locus';
  readonly curves: readonly (readonly Vec2[])[];
}

/**
 * 迭代（2.7）。levels[i] 是第 i+1 次映射后的映象对象集合，按 parents 里映象的顺序对齐；
 * 「自动分级着色」由渲染层按 level 下标取色，内核不存颜色。
 */
export interface IterationGeom {
  readonly kind: 'iteration';
  readonly levels: readonly (readonly Geometry[])[];
}

/**
 * 度量对象的求值结果：数值 + 展示文本 + 画布锚点（2.5「度量对象本身是画布上的可见对象」）。
 * `values` 存**未取整的真值**，`text` 按 params.decimals 取整；角度一律存弧度。
 * 单值度量长度为 1，坐标度量长度为 2（x, y）。
 * 长度/面积的单位后缀不在内核里（cm/px/无单位 是 DOCS.default_unit 的显示口径，由渲染层追加）。
 *
 * `range` 只有 `PARAMETER` 带（2.5）：它是「这个数可以拖」的那份记录，渲染层照着它画轨道、
 * 交互层照着它把指针位置换算回数值。放这里而不是放渲染层，是因为区间与 min/max 同一个真值——
 * 让画布自己从 params 读一遍，就是第二个口径（#30）。度量没有区间，因此不带这个字段。
 */
export interface MeasureRange {
  readonly min: number;
  readonly max: number;
}

export interface MeasureGeom {
  readonly kind: 'measure';
  readonly values: readonly number[];
  readonly text: string;
  readonly anchor: Vec2;
  readonly range?: MeasureRange | null;
}

export interface ButtonGeom {
  readonly kind: 'button';
  readonly anchor: Vec2;
  readonly label: string;
}

/**
 * 坐标系（2.11）。与页面级 `AxesConfig` 的区别是：它是文档里的对象，
 * 因此可以有任意多组、随文档保存、可被单独选中删除。
 * 坐标映射：world = origin + unit · R(rotation) · (x, y)。
 */
export interface CoordGeom {
  readonly kind: 'coord';
  readonly origin: Vec2;
  readonly unit: number;
  readonly rotation: number;
  readonly bounded: boolean;
  readonly xMin: number;
  readonly xMax: number;
  readonly yMin: number;
  readonly yMax: number;
  readonly showGrid: boolean;
  readonly gridStep: number;
}

export type Geometry =
  | PointGeom
  | LineishGeom
  | CircleGeom
  | ArcGeom
  | PolygonGeom
  | TextGeom
  | InkGeom
  | ImageGeom
  | LocusGeom
  | IterationGeom
  | MeasureGeom
  | ButtonGeom
  | CoordGeom;

export function isLineish(g: Geometry): g is LineishGeom {
  return g.kind === 'segment' || g.kind === 'ray' || g.kind === 'line' || g.kind === 'vector';
}

/** 用于「恢复后必须与从零重算完全一致」的逐字段比较 */
export function geometryEquals(x: Geometry | null, y: Geometry | null): boolean {
  if (x === null || y === null) return x === y;
  if (x.kind !== y.kind) return false;
  switch (x.kind) {
    case 'point': {
      const o = y as PointGeom;
      return x.p.x === o.p.x && x.p.y === o.p.y;
    }
    case 'segment':
    case 'ray':
    case 'line':
    case 'vector': {
      const o = y as LineishGeom;
      return x.a.x === o.a.x && x.a.y === o.a.y && x.b.x === o.b.x && x.b.y === o.b.y;
    }
    case 'circle': {
      const o = y as CircleGeom;
      return x.center.x === o.center.x && x.center.y === o.center.y && x.r === o.r;
    }
    case 'arc': {
      const o = y as ArcGeom;
      return (
        x.center.x === o.center.x && x.center.y === o.center.y && x.r === o.r && x.a0 === o.a0 && x.a1 === o.a1 &&
        x.bow === o.bow
      );
    }
    case 'polygon': {
      const o = y as PolygonGeom;
      if (x.closed !== o.closed || x.pts.length !== o.pts.length) return false;
      return x.pts.every((p, i) => p.x === o.pts[i]!.x && p.y === o.pts[i]!.y);
    }
    case 'locus': {
      const o = y as LocusGeom;
      if (x.curves.length !== o.curves.length) return false;
      return x.curves.every(
        (c, i) => c.length === o.curves[i]!.length && c.every((p, j) => p.x === o.curves[i]![j]!.x && p.y === o.curves[i]![j]!.y)
      );
    }
    case 'iteration': {
      const o = y as IterationGeom;
      if (x.levels.length !== o.levels.length) return false;
      return x.levels.every(
        (lv, i) => lv.length === o.levels[i]!.length && lv.every((g, j) => geometryEquals(g, o.levels[i]![j]!))
      );
    }
    case 'image': {
      const o = y as ImageGeom;
      if (x.src !== o.src) return false;
      return x.quad.every((p, i) => p.x === o.quad[i]!.x && p.y === o.quad[i]!.y);
    }
    case 'text': {
      const o = y as TextGeom;
      return x.text === o.text && x.anchor.x === o.anchor.x && x.anchor.y === o.anchor.y;
    }
    case 'ink': {
      const o = y as InkGeom;
      if (x.color !== o.color || x.width !== o.width || x.points.length !== o.points.length) return false;
      return x.points.every((p, i) => p.x === o.points[i]!.x && p.y === o.points[i]!.y);
    }
    case 'button': {
      const o = y as ButtonGeom;
      return x.label === o.label && x.anchor.x === o.anchor.x && x.anchor.y === o.anchor.y;
    }
    case 'coord': {
      const o = y as CoordGeom;
      return (
        x.origin.x === o.origin.x && x.origin.y === o.origin.y && x.unit === o.unit &&
        x.rotation === o.rotation && x.bounded === o.bounded &&
        x.xMin === o.xMin && x.xMax === o.xMax && x.yMin === o.yMin && x.yMax === o.yMax &&
        x.showGrid === o.showGrid && x.gridStep === o.gridStep
      );
    }
    case 'measure': {
      const o = y as MeasureGeom;
      if (x.text !== o.text || x.values.length !== o.values.length) return false;
      if (x.anchor.x !== o.anchor.x || x.anchor.y !== o.anchor.y) return false;
      // 区间变了也要重画：轨道两端跟着 min/max 走，判等不看它就会省掉一次刷新
      if ((x.range?.min ?? null) !== (o.range?.min ?? null)) return false;
      if ((x.range?.max ?? null) !== (o.range?.max ?? null)) return false;
      return x.values.every((v, i) => v === o.values[i]);
    }
  }
}
