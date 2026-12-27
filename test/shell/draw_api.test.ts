/**
 * 代码作图 API 的单测（`src/shell/draw_api.ts`）。
 *
 * 这一层不做几何计算，它只负责三件事，所以钉的也是这三件：
 * ① **翻译对不对**——每个函数把父项按内核的 parents 顺序摆好，params 用对的类型；
 * ② **拒绝要说人话**——父项不在、退化、种类不对、内核拒绝，四种都要在提交前/后给出一句能读的错；
 * ③ **失败不脏文档**——内核拒绝时不能让页面里留下半个对象，也不能凭空多一条撤销。
 *
 * 假宿主记录每一次 `commit` 与 `addOrFault` 的入参，因此断言的是「递交给内核的东西」，
 * 而不是「画出来像不像」——后者归 geometry 单测与浏览器验收。
 */

import { describe, expect, it } from 'vitest';
import type { Geometry } from '../../src/core/geometry/geometry';
import type { Params } from '../../src/core/objects/params';
import { ObjType } from '../../src/core/objects/types';
import { ok, type Result } from '../../src/core/result';
import { createDrawingApi, type DrawHost } from '../../src/shell/draw_api';

interface Fault {
  readonly reason: string;
  readonly detail?: Record<string, unknown>;
}

const P = (x = 0, y = 0): Geometry => ({ kind: 'point', p: { x, y } });

class FakeHost implements DrawHost {
  readonly calls: { params: Params; parents: readonly number[] }[] = [];
  readonly commits: string[] = [];
  readonly removed: number[][] = [];
  readonly nodes = new Map<number, { params: { type: ObjType } }>();
  readonly geoms = new Map<number, Geometry | null>();
  private next = 100;
  refreshed = 0;
  /** 非 null 时 addOrFault 直接拒绝（模拟内核不接受的构造） */
  reject: Fault | null = null;

  readonly page = {
    addOrFault: (params: Params, parents: readonly number[] = []): Result<number> => {
      if (this.reject !== null) return { ok: false, error: this.reject } as Result<number>;
      const id = this.next++;
      this.calls.push({ params, parents });
      this.nodes.set(id, { params });
      this.geoms.set(id, P());
      return ok(id);
    },
    remove: (ids: readonly number[]): void => {
      this.removed.push([...ids]);
      for (const id of ids) {
        this.nodes.delete(id);
        this.geoms.delete(id);
      }
    },
    scene: {
      node: (id: number) => this.nodes.get(id),
      geometryOf: (id: number) => this.geoms.get(id) ?? null
    }
  };

  commit<R>(plan: { readonly label: string; readonly roots?: readonly number[] }, run: () => R): R {
    this.commits.push(plan.label);
    return run();
  }

  refresh(): void {
    this.refreshed += 1;
  }

  /** 造一个已有对象（当作先前画好的点/线） */
  seed(id: number, geometry: Geometry | null = P()): number {
    this.nodes.set(id, { params: { type: ObjType.FREE_POINT } });
    this.geoms.set(id, geometry);
    return id;
  }
}

const A = 1;
const B = 2;

function seeded(): { host: FakeHost; api: ReturnType<typeof createDrawingApi> } {
  const host = new FakeHost();
  host.seed(A);
  host.seed(B);
  return { host, api: createDrawingApi(host) };
}

describe('作图：父项与 params 的翻译', () => {
  it('point 用世界坐标建自由点，并刷新一次', () => {
    const host = new FakeHost();
    const api = createDrawingApi(host);
    const id = api.point(1.5, -2);
    expect(id).toBeGreaterThan(0);
    expect(host.calls[0]!.params).toEqual({ type: ObjType.FREE_POINT, value: { x: 1.5, y: -2 } });
    expect(host.calls[0]!.parents).toEqual([]);
    expect(host.commits).toEqual(['点']);
    expect(host.refreshed).toBe(1);
  });

  it('pointOnPath：路径上的点，t 缺省 0.5，父项是路径', () => {
    const host = new FakeHost();
    const seg = host.seed(1, { kind: 'segment', a: { x: 0, y: 0 }, b: { x: 4, y: 0 } });
    const api = createDrawingApi(host);
    api.pointOnPath(seg);
    api.pointOnPath(seg, 0.25);
    expect(host.calls[0]!.params).toEqual({ type: ObjType.POINT_ON_PATH, value: { t: 0.5 } });
    expect(host.calls[0]!.parents).toEqual([seg]);
    expect(host.calls[1]!.params).toEqual({ type: ObjType.POINT_ON_PATH, value: { t: 0.25 } });
    // 点不是路径：拒绝
    const free = host.seed(2);
    expect(() => api.pointOnPath(free)).toThrow(/需要线段/);
  });

  it('线段 / 射线 / 直线 / 向量：两个点，顺序照传', () => {    const { host, api } = seeded();
    api.segment(A, B);
    api.ray(B, A);
    api.line(A, B);
    api.vector(B, A);
    expect(host.calls.map((c) => [c.params.type, c.parents])).toEqual([
      [ObjType.SEGMENT, [A, B]],
      [ObjType.RAY, [B, A]],
      [ObjType.LINE, [A, B]],
      [ObjType.VECTOR, [B, A]]
    ]);
  });

  it('圆：圆心 + 圆上点；带半径来源时第二父项原样交给内核', () => {
    const { host, api } = seeded();
    api.circle(A, B);
    api.circleWithRadius(A, B);
    expect(host.calls[0]!.params.type).toBe(ObjType.CIRCLE_CP);
    expect(host.calls[1]!.params.type).toBe(ObjType.CIRCLE_CR);
    expect(host.calls[1]!.parents).toEqual([A, B]);
  });

  it('中点 / 垂线 / 垂足 / 平行 / 交点', () => {
    const { host, api } = seeded();
    const line = host.seed(3, { kind: 'line', a: { x: 0, y: 0 }, b: { x: 1, y: 0 } });
    api.midpoint(A, B);
    api.perpendicular(A, line);
    api.perpendicularFoot(A, line);
    api.parallel(A, line);
    api.intersection(line, line, 1);
    expect(host.calls.map((c) => c.params.type)).toEqual([
      ObjType.MIDPOINT,
      ObjType.PERPENDICULAR,
      ObjType.PERP_FOOT,
      ObjType.PARALLEL,
      ObjType.INTERSECTION
    ]);
    expect(host.calls[4]!.params).toEqual({ type: ObjType.INTERSECTION, value: { branch: 1 } });
  });

  it('多边形至少三点；文字带锚点', () => {
    const { host, api } = seeded();
    const C = host.seed(4);
    api.polygon(A, B, C);
    api.text(3, -4, '你好');
    expect(host.calls[0]!.params.type).toBe(ObjType.POLYGON);
    expect(host.calls[0]!.parents).toEqual([A, B, C]);
    expect(host.calls[1]!.params).toEqual({ type: ObjType.TEXT, value: { text: '你好', anchor: { x: 3, y: -4 } } });
  });

  it('轨迹：默认 128 段、区间全空；options 原样透传', () => {
    const host = new FakeHost();
    const driver = host.seed(1);
    host.nodes.set(driver, { params: { type: ObjType.POINT_ON_PATH } });
    const traced = host.seed(2);
    const api = createDrawingApi(host);
    api.locus(driver, traced);
    api.locus(driver, traced, { sampleCount: 40, tMin: 0.2, tMax: 0.8 });
    expect(host.calls[0]!.params).toEqual({ type: ObjType.LOCUS, value: { sampleCount: 128, tMin: null, tMax: null } });
    expect(host.calls[1]!.params).toEqual({ type: ObjType.LOCUS, value: { sampleCount: 40, tMin: 0.2, tMax: 0.8 } });
  });
});

describe('作图：拒绝路径（提交前）', () => {
  it('父项不在当前页：报出 id 与角色，不提交', () => {
    const { host, api } = seeded();
    expect(() => api.segment(999, B)).toThrow(/#999/);
    expect(host.calls).toHaveLength(0);
    expect(host.commits).toHaveLength(0);
  });

  it('父项几何无效（退化）：同样不提交', () => {
    const host = new FakeHost();
    host.seed(1, null);
    host.seed(2);
    const api = createDrawingApi(host);
    expect(() => api.segment(1, 2)).toThrow(/无效/);
    expect(host.calls).toHaveLength(0);
  });

  it('种类不对：说清「需要点 / 线段」，而不是只说失败', () => {
    const host = new FakeHost();
    const a = host.seed(1);
    const line = host.seed(2, { kind: 'line', a: { x: 0, y: 0 }, b: { x: 1, y: 0 } });
    const api = createDrawingApi(host);
    expect(() => api.segment(a, line)).toThrow(/需要点/);
    expect(() => api.perpendicular(a, a)).toThrow(/需要线段/);
  });

  it('轨迹驱动点必须是「对象上的点」', () => {
    const host = new FakeHost();
    const free = host.seed(1);
    const traced = host.seed(2);
    const api = createDrawingApi(host);
    expect(() => api.locus(free, traced)).toThrow(/对象上的点/);
    expect(host.calls).toHaveLength(0);
  });

  it('多边形少于三点、非有限坐标、空文字都拒绝', () => {
    const { api } = seeded();
    expect(() => api.polygon(A, B)).toThrow(/3 个顶点/);
    expect(() => api.point(Number.NaN, 0)).toThrow(/有限数/);
    expect(() => api.text(0, 0, '')).toThrow(/不能为空/);
  });
});

describe('作图：内核拒绝（提交时）', () => {
  it('把 reason 带进错误里，且文档没有被改动', () => {
    const { host, api } = seeded();
    host.reject = { reason: 'invalid_input', detail: { why: 'test' } };
    expect(() => api.segment(A, B)).toThrow(/invalid_input/);
    expect(host.calls).toHaveLength(0);
    // 提交发生过一次（外壳要拍快照），但没有任何对象落地
    expect(host.nodes.size).toBe(2);
  });
});

describe('作图：删除与读回', () => {
  it('remove 走 commit 并级联交给页面；对象不在时报错', () => {
    const host = new FakeHost();
    const a = host.seed(1);
    const api = createDrawingApi(host);
    api.remove(a);
    expect(host.removed).toEqual([[a]]);
    expect(host.commits).toEqual(['删除 #1']);
    expect(() => api.remove(999)).toThrow(/不在当前页/);
  });

  it('geometryOf 原样透传（不存在或退化时是 null）', () => {
    const host = new FakeHost();
    const a = host.seed(1, P(2, 3));
    const gone = host.seed(2, null);
    const api = createDrawingApi(host);
    expect(api.geometryOf(a)).toEqual(P(2, 3));
    expect(api.geometryOf(gone)).toBeNull();
    expect(api.geometryOf(999)).toBeNull();
  });
});
