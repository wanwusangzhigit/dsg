/**
 * 代码作图 API（`/api.js` 的作图部分）。
 *
 * 这一层只做三件事：
 * 1. 把「点一个、画一条」的中文意图翻成内核的 `Params` + 父项 id（3.5 的类型表）；
 * 2. 在提交前把父项检查一遍，用一句人话说明「为什么这样画不出来」；
 * 3. 通过外壳的 `commit` 落到文档里，于是代码画出来的东西和手画的一样能撤销、能保存。
 *
 * 它不碰 DOM，也不持有画板：`createDrawingApi(host)` 接收一个最小宿主（App 结构上满足），
 * 单测可以塞一个假宿主，浏览器里则由 `api.ts` 把 `window.sketchpad.app` 递进来。
 */

import type { Geometry } from '../core/geometry/geometry';
import type { Params } from '../core/objects/params';
import type { Result } from '../core/result';
import { ObjType } from '../core/objects/types';

/** 轨迹的采样选项：段数缺省 128；区间缺省 = 宿主路径的整条定义域 */
export interface LocusOptions {
  readonly sampleCount?: number;
  readonly tMin?: number | null;
  readonly tMax?: number | null;
}

/** 作图 API 需要宿主提供的最小面（`App` 与测试里的假宿主都满足） */
export interface DrawHost {
  readonly page: {
    addOrFault(params: Params, parents?: readonly number[]): Result<number>;
    remove(ids: readonly number[]): void;
    readonly scene: {
      node(id: number): { readonly params?: { readonly type?: ObjType } } | undefined;
      geometryOf(id: number): Geometry | null;
    };
  };
  commit<R>(plan: { readonly label: string; readonly roots?: readonly number[] }, run: () => R): R;
  refresh(): void;
}

export interface DrawingApi {
  /** 自由点：世界坐标 */
  point(x: number, y: number): number;
  /** 路径上的点（可沿路径拖动）：`t` 是路径参数上的归一化位置，缺省 0.5 */
  pointOnPath(path: number, t?: number): number;
  segment(a: number, b: number): number;
  ray(a: number, b: number): number;
  line(a: number, b: number): number;
  vector(a: number, b: number): number;
  /** 圆：圆心 + 圆上一点 */
  circle(center: number, through: number): number;
  /** 圆：圆心 + 半径来源（点、参数或长度度量） */
  circleWithRadius(center: number, radius: number): number;
  midpoint(a: number, b: number): number;
  /** 两对象的交点；`branch` 是第几个解（0 起） */
  intersection(a: number, b: number, branch?: number): number;
  /** 过一点作某条线（线段/射线/直线）的垂线 */
  perpendicular(at: number, of: number): number;
  /** 过一点作某条线的垂足（点） */
  perpendicularFoot(at: number, of: number): number;
  parallel(at: number, of: number): number;
  polygon(...vertices: number[]): number;
  text(x: number, y: number, content: string): number;
  locus(driver: number, traced: number, options?: LocusOptions): number;
  /** 删除一个对象（级联删除依赖它的孩子），进撤销栈 */
  remove(id: number): void;
  /** 读回某个对象当前的几何；对象不存在或退化时返回 null */
  geometryOf(id: number): Geometry | null;
}

const LINE_LIKE = ['segment', 'ray', 'line'] as const;
const PATH_LIKE = ['segment', 'ray', 'line', 'circle', 'arc'] as const;

function labelOfKind(kind: string): string {
  switch (kind) {
    case 'point':
      return '点';
    case 'segment':
      return '线段';
    case 'ray':
      return '射线';
    case 'line':
      return '直线';
    case 'vector':
      return '向量';
    case 'circle':
      return '圆';
    case 'arc':
      return '弧';
    case 'polygon':
      return '多边形';
    case 'text':
      return '文字';
    case 'measure':
      return '度量';
    case 'locus':
      return '轨迹';
    default:
      return kind;
  }
}

/** 内核的失败对象 → 一句能读的话（reason 保留原文，便于对照 FORMAT/架构文档查） */
function whyFailed(fault: unknown): string {
  if (fault === null || typeof fault !== 'object') return '内核拒绝了这次构造';
  const f = fault as { reason?: unknown; detail?: unknown };
  const reason = typeof f.reason === 'string' ? f.reason : 'unknown';
  const detail = f.detail === undefined ? '' : `：${JSON.stringify(f.detail)}`;
  return `内核拒绝了这次构造（${reason}${detail}）`;
}

export function createDrawingApi(host: DrawHost): DrawingApi {
  const geomOf = (id: number): Geometry | null => host.page.scene.geometryOf(id);

  /** 父对象必须存在且有有效几何：退化/删掉的对象在屏幕上可能还看得见，但它不能当参数（3.3） */
  function need(id: number, role: string, kinds?: readonly string[]): Geometry {
    if (host.page.scene.node(id) === undefined) {
      throw new Error(`作图：${role}引用的对象 #${id} 不在当前页`);
    }
    const g = geomOf(id);
    if (g === null) {
      throw new Error(`作图：${role}引用的对象 #${id} 当前无效（退化或上游失效），不能作参数`);
    }
    if (kinds !== undefined && !kinds.includes(g.kind)) {
      throw new Error(`作图：${role}需要${kinds.map(labelOfKind).join(' / ')}，但 #${id} 是${labelOfKind(g.kind)}`);
    }
    return g;
  }

  function needFinite(value: number, what: string): void {
    if (!Number.isFinite(value)) throw new Error(`作图：${what}要一个有限数，收到 ${String(value)}`);
  }

  /** 提交一次构造：失败时文档保持原样（`Scene.add` 失败不插节点），并把原因抛给调用方 */
  function make(label: string, params: Params, parents: readonly number[] = []): number {
    let fault: unknown = null;
    let made = -1;
    host.commit({ label }, () => {
      const r = host.page.addOrFault(params, [...parents]);
      if (!r.ok) {
        fault = r.error;
        return -1;
      }
      made = r.value;
      return made;
    });
    if (made < 0) throw new Error(`作图：${label}没有作成，${whyFailed(fault)}`);
    host.refresh();
    return made;
  }

  const api: DrawingApi = {
    point(x: number, y: number): number {
      needFinite(x, '点的 x 坐标');
      needFinite(y, '点的 y 坐标');
      return make('点', { type: ObjType.FREE_POINT, value: { x, y } });
    },

    pointOnPath(path: number, t = 0.5): number {
      need(path, '路径', PATH_LIKE);
      needFinite(t, '点在路径上的位置 t');
      return make('对象上的点', { type: ObjType.POINT_ON_PATH, value: { t } }, [path]);
    },

    segment(a: number, b: number): number {
      need(a, '线段端点', ['point']);
      need(b, '线段端点', ['point']);
      return make('线段', { type: ObjType.SEGMENT, value: {} }, [a, b]);
    },

    ray(a: number, b: number): number {
      need(a, '射线起点', ['point']);
      need(b, '射线方向点', ['point']);
      return make('射线', { type: ObjType.RAY, value: {} }, [a, b]);
    },

    line(a: number, b: number): number {
      need(a, '直线上的点', ['point']);
      need(b, '直线上的点', ['point']);
      return make('直线', { type: ObjType.LINE, value: {} }, [a, b]);
    },

    vector(a: number, b: number): number {
      need(a, '向量起点', ['point']);
      need(b, '向量终点', ['point']);
      return make('向量', { type: ObjType.VECTOR, value: {} }, [a, b]);
    },

    circle(center: number, through: number): number {
      need(center, '圆心', ['point']);
      need(through, '圆上一点', ['point']);
      return make('圆', { type: ObjType.CIRCLE_CP, value: {} }, [center, through]);
    },

    circleWithRadius(center: number, radius: number): number {
      need(center, '圆心', ['point']);
      // 半径来源可以是点、参数或长度度量：后两者没有「点」的几何，所以这里只查存在性
      if (host.page.scene.node(radius) === undefined) {
        throw new Error(`作图：半径来源引用的对象 #${radius} 不在当前页`);
      }
      return make('圆', { type: ObjType.CIRCLE_CR, value: {} }, [center, radius]);
    },

    midpoint(a: number, b: number): number {
      need(a, '中点端点', ['point']);
      need(b, '中点端点', ['point']);
      return make('中点', { type: ObjType.MIDPOINT, value: {} }, [a, b]);
    },

    intersection(a: number, b: number, branch = 0): number {
      need(a, '交点对象', PATH_LIKE);
      need(b, '交点对象', PATH_LIKE);
      if (!Number.isInteger(branch) || branch < 0) throw new Error('作图：intersection 的 branch 要从 0 起的整数');
      return make('交点', { type: ObjType.INTERSECTION, value: { branch } }, [a, b]);
    },

    perpendicular(at: number, of: number): number {
      need(at, '垂线经过点', ['point']);
      need(of, '垂线所垂直的线', LINE_LIKE);
      return make('垂线', { type: ObjType.PERPENDICULAR, value: {} }, [at, of]);
    },

    perpendicularFoot(at: number, of: number): number {
      need(at, '垂足来源点', ['point']);
      need(of, '垂足所在的线', LINE_LIKE);
      return make('垂足', { type: ObjType.PERP_FOOT, value: {} }, [at, of]);
    },

    parallel(at: number, of: number): number {
      need(at, '平行线经过点', ['point']);
      need(of, '平行线所平行的线', LINE_LIKE);
      return make('平行线', { type: ObjType.PARALLEL, value: {} }, [at, of]);
    },

    polygon(...vertices: number[]): number {
      if (vertices.length < 3) throw new Error('作图：多边形至少需要 3 个顶点');
      for (const id of vertices) need(id, '多边形顶点', ['point']);
      return make('多边形', { type: ObjType.POLYGON, value: {} }, vertices);
    },

    text(x: number, y: number, content: string): number {
      needFinite(x, '文字的 x 坐标');
      needFinite(y, '文字的 y 坐标');
      if (typeof content !== 'string' || content === '') throw new Error('作图：文字内容不能为空');
      return make('文字', { type: ObjType.TEXT, value: { text: content, anchor: { x, y } } });
    },

    locus(driver: number, traced: number, options: LocusOptions = {}): number {
      need(driver, '轨迹驱动点', ['point']);
      need(traced, '被追踪对象', ['point', 'circle']);
      // 驱动点必须挂在某条路径上（2.7）：只有 POINT_ON_PATH 有可采样的参数 t
      if (host.page.scene.node(driver)?.params?.type !== ObjType.POINT_ON_PATH) {
        throw new Error('作图：轨迹的驱动点必须是「对象上的点」（先用点工具在路径上作点），自由点没有可采样的参数');
      }
      const sampleCount = options.sampleCount ?? 128;
      if (!Number.isInteger(sampleCount) || sampleCount < 1) throw new Error('作图：采样段数要是 ≥ 1 的整数');
      const tMin = options.tMin ?? null;
      const tMax = options.tMax ?? null;
      if (tMin !== null) needFinite(tMin, '取样起点');
      if (tMax !== null) needFinite(tMax, '取样终点');
      return make('轨迹', { type: ObjType.LOCUS, value: { sampleCount, tMin, tMax } }, [driver, traced]);
    },

    remove(id: number): void {
      if (host.page.scene.node(id) === undefined) throw new Error(`作图：对象 #${id} 不在当前页`);
      host.commit({ label: `删除 #${id}`, roots: [id] }, () => host.page.remove([id]));
      host.refresh();
    },

    geometryOf(id: number): Geometry | null {
      return geomOf(id);
    }
  };

  return api;
}
