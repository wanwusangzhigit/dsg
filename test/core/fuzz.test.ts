import { describe, it, expect } from 'vitest';
import { Scene } from '../../src/core/objects/scene';
import { ObjType } from '../../src/core/objects/types';
import { geometryEquals } from '../../src/core/geometry/geometry';
import type { Geometry } from '../../src/core/geometry/geometry';
import type { Vec2 } from '../../src/core/geometry/vec2';
import type { Params, ParameterParams } from '../../src/core/objects/params';
import { clampParam, domainOf } from '../../src/core/geometry/path';
import { MAX_ITER_DEPTH, MAX_LOCUS_SAMPLES } from '../../src/core/limits';
import { compile } from '../../src/core/expression/compile';
import { parse } from '../../src/core/expression/parse';

/**
 * 随机拖动模糊测试（agents.md 第 9 章硬性要求）：
 * 随机创建 200 个对象、随机拖动 10000 次（其间周期性扰动参数），要求
 *   ① 不崩溃（内核不抛异常）
 *   ② 不产生 NaN/Inf
 *   ③ 不出现永久卡死的无效状态（拖回原位必须完全恢复）
 *   ④ 增量重算与从零重算逐字段一致
 *
 * M2-C 之后池子里多了 PARAMETER 与 CALCULATION：表达式的随机文本走完整的
 * parse → compile → evalRpn 管线，所以「随机生成的文本让解析器抛异常」也在本测试的覆盖面内。
 * M2-D 之后多了 LOCUS 与 ITERATION：这两种聚合几何每帧都要沿虚拟通道重采样/重展开，
 * 于是「采样出 NaN」「展开塌成无限循环」「采样代价把拖动拖出预算」也由同一套不变量兜住。
 */

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LINEISH = [ObjType.SEGMENT, ObjType.RAY, ObjType.LINE, ObjType.VECTOR];

/** 参与随机抽取的度量类型（M2-A 全部求值器） */
const MEASURE_TYPES = [
  ObjType.MEASURE_LENGTH,
  ObjType.MEASURE_DISTANCE,
  ObjType.MEASURE_ANGLE,
  ObjType.MEASURE_AREA,
  ObjType.MEASURE_PERIMETER,
  ObjType.MEASURE_COORD,
  ObjType.MEASURE_SLOPE,
  ObjType.MEASURE_RATIO
];

/** 表达式随机生成的算子表（2.5 的函数清单，全部走 8.7 的 UNOP/单目形式） */
const BIN_OPS = ['+', '-', '*', '/', '^', 'mod'];
const UNARY_FUNCS = ['sin', 'cos', 'tan', 'asin', 'acos', 'abs', 'sqrt', 'ln', 'log', 'exp', 'round', 'floor', 'ceil', 'sgn'];

class Fuzz {
  readonly rnd: () => number;
  readonly points: number[] = [];
  readonly lineish: number[] = [];
  readonly circles: number[] = [];
  readonly arcs: number[] = [];
  readonly polygons: number[] = [];
  readonly measures: number[] = [];
  readonly vectors: number[] = [];
  /** 恰好一个数值的对象（度量、参数、计算结果）：表达式 `#id` 只能引用这些 */
  readonly scalars: number[] = [];
  /** PARAMETER 的 id：表达式 `$id` 只能引用这些 */
  readonly paramIds: number[] = [];
  readonly freeIds: number[] = [];
  readonly pathIds: number[] = [];
  /** LOCUS / ITERATION 的 id：聚合几何不进任何构造池（它们的几何不是点/线/圆，不能当父对象用） */
  readonly aggregates: number[] = [];
  readonly home = new Map<number, Vec2>();
  readonly homeT = new Map<number, number>();
  /** 参数的初始 payload：拖动循环里会被扰动（2.5 的动画驱动走同一条 setParams 路径），最后必须还原 */
  readonly homeParam = new Map<number, ParameterParams>();
  readonly scene = new Scene();

  constructor(seed: number) {
    this.rnd = mulberry32(seed);
  }

  /** 随机滑动一个路径上的点；宿主已退化时滑动被 Result 拒绝，返回 false */
  slideRandomPathPoint(): boolean {
    const id = this.pick(this.pathIds);
    if (id === undefined) return false;
    return this.scene.slideOnPath(id, this.samplePos()).ok;
  }

  /** 扰动一个参数的值：计算器/比值/变换都把它当数据源，这条路径与拖动点同级 */
  perturbRandomParameter(): boolean {
    const id = this.pick(this.paramIds);
    if (id === undefined) return false;
    const node = this.scene.node(id);
    if (node === undefined) return false;
    const params = node.params;
    if (params.type !== ObjType.PARAMETER) return false;
    return this.scene.setParams(id, ObjType.PARAMETER, { ...params.value, value: this.samplePos().x }).ok;
  }

  get curves(): number[] {
    return [...this.lineish, ...this.circles, ...this.arcs];
  }

  /** 可承载路径点的宿主：曲线 + 多边形边界（2.1 的完整覆盖面） */
  get pathHosts(): number[] {
    return [...this.curves, ...this.polygons];
  }

  pick<T>(arr: readonly T[]): T | undefined {
    if (arr.length === 0) return undefined;
    return arr[Math.floor(this.rnd() * arr.length)];
  }

  /** 位置样本：常规量级、极大量级、极小量级、以及复用已有点坐标（制造重合退化） */
  samplePos(): Vec2 {
    const r = this.rnd();
    const existing = this.pick(this.points);
    if (r < 0.12 && existing !== undefined) {
      const g = this.scene.geometryOf(existing);
      if (g !== null && g.kind === 'point') return { x: g.p.x, y: g.p.y };
    }
    const mag = r < 0.86 ? 1e3 : r < 0.94 ? 1e7 : 1e-4;
    return { x: (this.rnd() * 2 - 1) * mag, y: (this.rnd() * 2 - 1) * mag };
  }

  addPoint(): void {
    const p = this.samplePos();
    const res = this.scene.add({ type: ObjType.FREE_POINT, value: { x: p.x, y: p.y } }, []);
    if (!res.ok) return;
    this.points.push(res.value.id);
    this.freeIds.push(res.value.id);
    this.home.set(res.value.id, p);
  }

  track(id: number, g: Geometry | null): void {
    if (g === null) return;
    if (g.kind === 'point') this.points.push(id);
    else if (g.kind === 'segment' || g.kind === 'ray' || g.kind === 'line' || g.kind === 'vector') this.lineish.push(id);
    else if (g.kind === 'circle') this.circles.push(id);
    else if (g.kind === 'arc') this.arcs.push(id);
    else if (g.kind === 'polygon') this.polygons.push(id);
    else if (g.kind === 'measure') {
      this.measures.push(id);
      // MEASURE_COORD 是二维的，表达式引用它会被求值器拒绝；那里只收标量
      if (g.values.length === 1) this.scalars.push(id);
    }
    // 向量同时进两个池：既是线类（可做斜率/平行线的父对象），也是平移的唯一合法位移源
    if (g.kind === 'vector') this.vectors.push(id);
  }

  /** 取 n 个互不相同的 id：重复父对象会让依赖图的入度与去重后的 childMap 口径打架 */
  distinctIds(pool: readonly number[], n: number): number[] {
    const out: number[] = [];
    for (let k = 0; k < n * 6 && out.length < n; k++) {
      const id = this.pick(pool);
      if (id !== undefined && !out.includes(id)) out.push(id);
    }
    return out;
  }

  /**
   * 随机表达式源文本（叶子 = 数值引用或字面量，内部节点 = 算子/函数）。
   * 引用一定来自本次的 parents，所以「引用越过依赖边界」这种必然无效的对象不会出现；
   * 字面量偶尔给 0、函数偶尔开平方/对数，是为了**主动**制造 undefined_expression 路径。
   */
  exprSource(mrefs: readonly number[], prefs: readonly number[], depth: number): string {
    const leaf = (): string => {
      const r = this.rnd();
      if (r < 0.3) {
        const id = this.pick(mrefs);
        if (id !== undefined) return `#${id}`;
      }
      if (r < 0.45) {
        const id = this.pick(prefs);
        if (id !== undefined) return `$${id}`;
      }
      if (r < 0.55) return this.pick(['0', '1', '-1', '2', '0.5', 'pi', 'e'])!;
      const v = (this.rnd() * 8 - 4) * (this.rnd() < 0.1 ? 1e3 : 1);
      return this.rnd() < 0.5 ? v.toFixed(3) : String(Math.trunc(v * 100) / 100);
    };
    if (depth <= 0) return leaf();
    const k = this.rnd();
    if (k < 0.4) {
      const op = this.pick(BIN_OPS)!;
      return `(${this.exprSource(mrefs, prefs, depth - 1)} ${op} ${this.exprSource(mrefs, prefs, depth - 1)})`;
    }
    if (k < 0.75) {
      const f = this.pick(UNARY_FUNCS)!;
      return `${f}(${this.exprSource(mrefs, prefs, depth - 1)})`;
    }
    const a = this.exprSource(mrefs, prefs, depth - 1);
    const b = this.exprSource(mrefs, prefs, depth - 1);
    return k < 0.88 ? `min(${a}, ${b})` : `max(${a}, ${leaf()}, ${b})`;
  }

  /** 可被变换的图形（2.6 的清单：点、线类、圆、弧、多边形） */
  get transformSources(): number[] {
    return [...this.points, ...this.curves, ...this.polygons];
  }

  /** 有面积/周长语义的对象 */
  get regions(): number[] {
    return [...this.polygons, ...this.circles, ...this.arcs];
  }

  add(kind: string): void {
    const s = this.scene;
    const noP = (type: ObjType): Params => ({ type, value: {} } as Params);
    const pp = () => this.pick(this.points);
    const ls = () => this.pick(this.lineish);
    const cc = () => this.pick(this.circles);
    const cv = () => this.pick(this.curves);
    let id = -1;

    switch (kind) {
      case 'midpoint': {
        const a = pp();
        const b = pp();
        if (a === undefined || b === undefined) return;
        const res = s.add(noP(ObjType.MIDPOINT), [a, b]);
        if (!res.ok) return;
        id = res.value.id;
        break;
      }
      case 'lineish': {
        const a = pp();
        const b = pp();
        if (a === undefined || b === undefined) return;
        const type = this.pick(LINEISH)!;
        const res = s.add(noP(type), [a, b]);
        if (!res.ok) return;
        id = res.value.id;
        break;
      }
      case 'perp_foot': {
        const a = pp();
        const b = ls();
        if (a === undefined || b === undefined) return;
        const res = s.add(noP(ObjType.PERP_FOOT), [a, b]);
        if (!res.ok) return;
        id = res.value.id;
        break;
      }
      case 'perpendicular':
      case 'parallel': {
        const a = pp();
        const b = ls();
        if (a === undefined || b === undefined) return;
        const res = s.add(noP(kind === 'perpendicular' ? ObjType.PERPENDICULAR : ObjType.PARALLEL), [a, b]);
        if (!res.ok) return;
        id = res.value.id;
        break;
      }
      case 'bisector': {
        const a = pp();
        const b = pp();
        const c = pp();
        if (a === undefined || b === undefined || c === undefined) return;
        const res = s.add({ type: ObjType.ANGLE_BISECTOR, value: { branch: 0 } }, [a, b, c]);
        if (!res.ok) return;
        id = res.value.id;
        break;
      }
      case 'circle_cp': {
        const a = pp();
        const b = pp();
        if (a === undefined || b === undefined) return;
        const res = s.add(noP(ObjType.CIRCLE_CP), [a, b]);
        if (!res.ok) return;
        id = res.value.id;
        break;
      }
      case 'circle_cr': {
        const a = pp();
        const b = pp();
        if (a === undefined || b === undefined) return;
        const res = s.add(noP(ObjType.CIRCLE_CR), [a, b]);
        if (!res.ok) return;
        id = res.value.id;
        break;
      }
      case 'circle_3p':
      case 'arc_3p': {
        const a = pp();
        const b = pp();
        const c = pp();
        if (a === undefined || b === undefined || c === undefined) return;
        const res = s.add(noP(kind === 'circle_3p' ? ObjType.CIRCLE_3P : ObjType.ARC_3P), [a, b, c]);
        if (!res.ok) return;
        id = res.value.id;
        break;
      }
      case 'arc_on_circle': {
        const c = cc();
        if (c === undefined) return;
        const t0 = this.rnd();
        const t1 = this.rnd();
        const res = s.add({ type: ObjType.ARC_ON_CIRCLE, value: { t0, t1 } }, [c]);
        if (!res.ok) return;
        id = res.value.id;
        break;
      }
      case 'intersection': {
        const a = cv();
        const b = cv();
        if (a === undefined || b === undefined) return;
        const res = s.add({ type: ObjType.INTERSECTION, value: { branch: this.rnd() < 0.5 ? 0 : 1 } }, [a, b]);
        if (!res.ok) return;
        id = res.value.id;
        break;
      }
      case 'point_on_path': {
        const host = this.pick(this.pathHosts);
        if (host === undefined) return;
        const g = s.geometryOf(host);
        if (g === null) return;
        const d = domainOf(g);
        if (d === null) return;
        // 环绕型宿主（圆 / 整圆弧 / 多边形边界）的定义域是 [0, max)，按 max−min 的周期取样本，
        // 不能一律取 [0,1)——那样多边形边界上的点永远只走在第一条边上
        let t =
          Number.isFinite(d.min) && Number.isFinite(d.max)
            ? d.min + this.rnd() * (d.max - d.min)
            : d.min + this.rnd() * 4 - 2;
        t = clampParam(g, t);
        const res = s.add({ type: ObjType.POINT_ON_PATH, value: { t } }, [host]);
        if (!res.ok) return;
        id = res.value.id;
        this.pathIds.push(id);
        this.homeT.set(id, t);
        break;
      }
      case 'polygon': {
        const n = 3 + Math.floor(this.rnd() * 4);
        const ids: number[] = [];
        for (let i = 0; i < n; i++) {
          const p = pp();
          if (p === undefined) return;
          ids.push(p);
        }
        const res = s.add(noP(ObjType.POLYGON), ids);
        if (!res.ok) return;
        id = res.value.id;
        break;
      }
      case 'interior': {
        const host = this.pick(this.regions);
        if (host === undefined) return;
        const g = s.geometryOf(host);
        if (g === null) return;
        const type =
          g.kind === 'polygon' ? ObjType.POLYGON_INTERIOR : g.kind === 'circle' ? ObjType.CIRCLE_INTERIOR : ObjType.SECTOR_INTERIOR;
        const res = s.add(noP(type), [host]);
        if (!res.ok) return;
        id = res.value.id;
        break;
      }
      case 'measure': {
        // decimals 故意越界（99）以覆盖夹取；锚点走同一条采样通道，保证与几何同样的量级压力
        const mp = (type: ObjType): Params => ({
          type,
          value: { decimals: this.rnd() < 0.15 ? 99 : Math.floor(this.rnd() * 6), anchor: this.samplePos() }
        } as Params);
        const region = () => this.pick(this.regions);
        const measureType = this.pick(MEASURE_TYPES)!;
        let res: ReturnType<Scene['add']>;
        if (measureType === ObjType.MEASURE_DISTANCE) {
          const a = pp();
          const b = pp();
          if (a === undefined || b === undefined) return;
          res = s.add(mp(measureType), [a, b]);
        } else if (measureType === ObjType.MEASURE_ANGLE) {
          const host = this.rnd() < 0.3 ? this.pick(this.arcs) : undefined;
          const params = {
            type: ObjType.MEASURE_ANGLE,
            value: {
              decimals: Math.floor(this.rnd() * 6),
              anchor: this.samplePos(),
              angleUnit: this.rnd() < 0.5 ? 'deg' : 'rad',
              fullCircle: this.rnd() < 0.5
            }
          } as Params;
          if (host !== undefined) {
            res = s.add(params, [host]);
          } else {
            const a = pp();
            const b = pp();
            const c = pp();
            if (a === undefined || b === undefined || c === undefined) return;
            res = s.add(params, [a, b, c]);
          }
        } else if (measureType === ObjType.MEASURE_COORD) {
          const a = pp();
          if (a === undefined) return;
          res = s.add(mp(measureType), [a]);
        } else if (measureType === ObjType.MEASURE_SLOPE) {
          const a = ls();
          if (a === undefined) return;
          res = s.add(mp(measureType), [a]);
        } else if (measureType === ObjType.MEASURE_RATIO) {
          const a = this.pick(this.measures);
          const b = this.pick(this.measures);
          if (a === undefined || b === undefined) return;
          res = s.add(mp(measureType), [a, b]);
        } else if (measureType === ObjType.MEASURE_LENGTH) {
          const host = this.pick([...this.lineish, ...this.arcs, ...this.circles]);
          if (host === undefined) return;
          res = s.add(mp(measureType), [host]);
        } else {
          const host = region();
          if (host === undefined) return;
          res = s.add(mp(measureType), [host]);
        }
        if (!res.ok) return;
        id = res.value.id;
        break;
      }
      case 'transform': {
        // 2.6 的四种变换：字面值与父对象引用混合出现，父对象自身可能已退化（像应走 stale/invalid）
        const kind = this.pick(['translate', 'rotate', 'dilate', 'reflect'] as const)!;
        const src = this.pick(this.transformSources);
        if (src === undefined) return;
        const args: number[] = [];
        if (kind === 'translate') {
          const v = this.pick(this.vectors);
          if (v === undefined) return;
          args.push(v);
        } else if (kind === 'reflect') {
          const mirror = this.pick([...this.lineish, ...this.points]);
          if (mirror === undefined) return;
          args.push(mirror);
        } else {
          const mode = Math.floor(this.rnd() * 3);
          if (mode >= 1) {
            const m = this.pick(this.measures);
            if (m !== undefined) args.push(m);
          }
          if (mode === 2) {
            const c = this.pick(this.points);
            if (c !== undefined) args.push(c);
          }
        }
        // value 允许正好取到 0：缩放比值为 0 必须被拒（invalid_input），不能产出塌缩的像
        const mag = this.rnd() < 0.15 ? 0 : (this.rnd() * 2 - 1) * 4;
        const delta = (): number => {
          const p = this.samplePos();
          return this.rnd() < 0.5 ? p.x : p.y;
        };
        const params = {
          type: ObjType.TRANSFORM_IMAGE,
          value: { kind, dx: delta(), dy: delta(), value: mag, center: this.samplePos() }
        } as Params;
        const res = s.add(params, [src, ...args]);
        if (!res.ok) return;
        id = res.value.id;
        break;
      }
      case 'parameter': {
        // 区间一定有序且有限：min>max 属于 payload 损坏，是 M3 解码器的容错课题，不是动态行为
        const min = (this.rnd() * 2 - 1) * 100;
        const max = min + this.pick([0.5, 2, 10, 1e6])!;
        const step = this.rnd() < 0.4 ? 0 : this.pick([0.1, 0.5, 1, 3])!;
        // value 刻意可以落在区间外（求值必须夹回来），decimals 刻意可以越界（必须夹到 15）
        const value = min - 10 + this.rnd() * (max - min + 20);
        const decimals = this.rnd() < 0.15 ? 99 : Math.floor(this.rnd() * 5);
        const anchor = this.samplePos();
        const res = s.add({ type: ObjType.PARAMETER, value: { value, min, max, step, decimals, anchor } }, []);
        if (!res.ok) return;
        id = res.value.id;
        this.paramIds.push(id);
        this.homeParam.set(id, { value, min, max, step, decimals, anchor });
        break;
      }
      case 'calc': {
        // 引用全部来自本次的 parents，所以「引用越过依赖边界」这种必然无效的对象不会被生成
        const mrefs = this.distinctIds(this.scalars, this.rnd() < 0.2 ? 0 : 1 + Math.floor(this.rnd() * 3));
        const prefs = this.distinctIds(this.paramIds, this.rnd() < 0.4 ? 0 : 1 + Math.floor(this.rnd() * 2));
        if (mrefs.length + prefs.length === 0) return;
        const src = this.exprSource(mrefs, prefs, 1 + Math.floor(this.rnd() * 3));
        const ast = parse(src);
        const tokens = ast.ok ? compile(ast.value) : ast;
        // 生成的文本不合法就跳过这一件对象：池子只贡献合法构造，非法文本由 expression.test.ts 专测
        if (!tokens.ok) return;
        const res = s.add(
          {
            type: ObjType.CALCULATION,
            value: {
              decimals: this.rnd() < 0.15 ? 99 : Math.floor(this.rnd() * 5),
              anchor: this.samplePos(),
              angleUnit: this.rnd() < 0.5 ? 'deg' : 'rad',
              expr: tokens.value
            }
          },
          [...mrefs, ...prefs]
        );
        if (!res.ok) return;
        id = res.value.id;
        break;
      }
      case 'locus': {
        // 驱动点必须是路径点（2.7 的「按驱动参数扫出来」）；被追踪对象必须依赖它，
        // 所以现场造一件以驱动点为父的点/圆，否则 locus_traced_independent 会让对象必然无效
        const driver = this.pick(this.pathIds);
        const anchor = this.pick(this.freeIds);
        if (driver === undefined || anchor === undefined) return;
        const tracedRes =
          this.rnd() < 0.5 ? s.add(noP(ObjType.MIDPOINT), [driver, anchor]) : s.add(noP(ObjType.CIRCLE_CP), [driver, anchor]);
        if (!tracedRes.ok) return;
        const traced = tracedRes.value.id;
        this.track(traced, s.geometryOf(traced));
        // 无界宿主（直线/射线）没有自然区间：显式给一段，否则只能报 locus_domain_unbounded
        const hostId = s.parentsOf(driver)[0];
        const host = hostId === undefined ? null : s.geometryOf(hostId);
        const d = host === null ? null : domainOf(host);
        const res = s.add(
          {
            type: ObjType.LOCUS,
            value: {
              // 采样数压在小量级：这一轮测的是不变量，代价压力交给 bench；越界值留给 limit_exceeded 路径
              sampleCount: this.rnd() < 0.1 ? MAX_LOCUS_SAMPLES + 1 : 8 + Math.floor(this.rnd() * 40),
              tMin: d === null ? 0 : Number.isFinite(d.min) ? d.min : -1,
              tMax: d === null ? 1 : Number.isFinite(d.max) ? d.max : 1
            }
          },
          [driver, traced]
        );
        if (!res.ok) return;
        id = res.value.id;
        this.aggregates.push(id);
        break;
      }
      case 'iteration': {
        // parents 布局 [初象 × n, 映象 × n, 深度参数?]：初象只能取自由点（能被覆写位置），
        // 映象现场造一件依赖初象的中点，否则 iteration_initial_unused 直接判死
        const n = 1 + Math.floor(this.rnd() * 3);
        const initials = this.distinctIds(this.freeIds, n);
        if (initials.length !== n) return;
        const images: number[] = [];
        for (let i = 0; i < n; i++) {
          const anchor = this.pick(this.points);
          if (anchor === undefined) return;
          const r = s.add(noP(ObjType.MIDPOINT), [initials[i]!, anchor]);
          if (!r.ok) return;
          images.push(r.value.id);
          this.track(r.value.id, s.geometryOf(r.value.id));
        }
        // 深度改由参数对象提供时，参数值几乎总是小数 ⇒ iteration_depth 拒绝，这正是要压的那条路径
        const dp = this.rnd() < 0.3 ? this.pick(this.paramIds) : undefined;
        const parents = dp === undefined ? [...initials, ...images] : [...initials, ...images, dp];
        const res = s.add(
          {
            type: ObjType.ITERATION,
            value: { depth: 1 + Math.floor(this.rnd() * (MAX_ITER_DEPTH + 2)), depthSource: dp ?? 0, initialCount: n }
          },
          parents
        );
        if (!res.ok) return;
        id = res.value.id;
        this.aggregates.push(id);
        break;
      }
      default:
        return;
    }
    if (id >= 0) this.track(id, s.geometryOf(id));
  }
}

const CONSTRUCTORS = [
  'midpoint',
  'lineish',
  'lineish',
  'perp_foot',
  'perpendicular',
  'parallel',
  'bisector',
  'circle_cp',
  'circle_cp',
  'circle_cr',
  'circle_3p',
  'arc_3p',
  'arc_on_circle',
  'intersection',
  'intersection',
  'point_on_path',
  'polygon',
  'polygon',
  'interior',
  'measure',
  'measure',
  'measure',
  'transform',
  'transform',
  'transform',
  'parameter',
  'calc',
  'calc',
  'locus',
  'locus',
  'iteration',
  'iteration'
] as const;

function checkInvariants(f: Fuzz, frame: number, deepScan: boolean): void {
  const s = f.scene;
  for (const id of s.idsInDepOrder()) {
    const node = s.node(id);
    if (node === undefined) continue;
    if (node.geometry !== null) {
      const bad = (p: Vec2): boolean => !Number.isFinite(p.x) || !Number.isFinite(p.y);
      const g = node.geometry;
      switch (g.kind) {
        case 'point':
          expect(bad(g.p), `#${frame} 对象 ${id} 出现非有限坐标`).toBe(false);
          break;
        case 'segment':
        case 'ray':
        case 'line':
        case 'vector':
          expect(bad(g.a) || bad(g.b), `#${frame} 对象 ${id} 出现非有限坐标`).toBe(false);
          break;
        case 'circle':
        case 'arc':
          expect(bad(g.center) || !Number.isFinite(g.r), `#${frame} 对象 ${id} 出现非有限几何`).toBe(false);
          expect(g.r > 0, `#${frame} 对象 ${id} 半径应为正`).toBe(true);
          break;
        case 'polygon':
          expect(g.pts.length >= 3, `#${frame} 对象 ${id} 多边形顶点少于 3`).toBe(true);
          expect(g.pts.some(bad), `#${frame} 对象 ${id} 出现非有限顶点`).toBe(false);
          break;
        case 'measure':
          // 文本也要查：NaN 一旦流进 toFixed 会变成 "NaN"，肉眼在画布上才看得见
          expect(g.values.length > 0, `#${frame} 对象 ${id} 度量无值`).toBe(true);
          expect(g.values.every((v) => Number.isFinite(v)), `#${frame} 对象 ${id} 度量值非有限`).toBe(true);
          expect(/nan|inf/i.test(g.text), `#${frame} 对象 ${id} 文本含非法数值：${g.text}`).toBe(false);
          expect(bad(g.anchor), `#${frame} 对象 ${id} 锚点非有限`).toBe(false);
          break;
        case 'locus':
          // 轨迹曲线是上千点的采样结果：逐帧全扫会把「测不变量」测成「扫曲线」，
          // 所以逐点检查只安排在深扫帧，其余帧仍然过下面的状态一致性
          if (deepScan) {
            expect(g.curves.length > 0, `#${frame} 对象 ${id} 轨迹无曲线`).toBe(true);
            for (const c of g.curves) {
              expect(c.length >= 2, `#${frame} 对象 ${id} 轨迹曲线少于 2 点`).toBe(true);
              expect(c.some(bad), `#${frame} 对象 ${id} 轨迹点出现非有限坐标`).toBe(false);
            }
          }
          break;
        case 'iteration':
          if (deepScan) {
            expect(g.levels.length > 0, `#${frame} 对象 ${id} 迭代无层级`).toBe(true);
            for (const lv of g.levels) {
              for (const member of lv) {
                expect(member.kind, `#${frame} 对象 ${id} 迭代层级只能是点`).toBe('point');
                if (member.kind === 'point') expect(bad(member.p), `#${frame} 对象 ${id} 迭代点出现非有限坐标`).toBe(false);
              }
            }
          }
          break;
        default:
          break;
      }
    }
    // 状态一致性：valid 必须有几何、必须有 degenerate=null；非 valid 必须有原因
    if (node.state === 'valid') {
      expect(node.geometry, `#${frame} valid 对象 ${id} 必须有几何`).not.toBeNull();
      expect(node.degenerate, `#${frame} valid 对象 ${id} 不应带退化原因`).toBeNull();
    } else {
      expect(node.degenerate, `#${frame} ${node.state} 对象 ${id} 必须给出原因`).not.toBeNull();
    }
    // valid 的父对象必须都 valid（否则 stale 判定漏了）
    if (node.state === 'valid') {
      for (const p of node.parents) expect(s.node(p)?.state, `#${frame} 对象 ${id} 的父 ${p} 应 valid`).toBe('valid');
    }
  }
}

function countType(s: Scene, t: ObjType): number {
  let n = 0;
  for (const id of s.idsInDepOrder()) if (s.node(id)?.params.type === t) n++;
  return n;
}

function runFuzz(seed: number, objects: number, drags: number): Fuzz {
  const f = new Fuzz(seed);
  for (let i = 0; i < 8; i++) f.addPoint();
  while (f.scene.objectCount < objects) {
    const kind = f.pick([...CONSTRUCTORS, 'free_point'])!;
    if (kind === 'free_point') f.addPoint();
    else f.add(kind);
  }
  // 覆盖面守卫：表达式两类对象必须真的被生成过，否则这一轮模糊测试根本没碰到 M2-C 的代码
  expect(countType(f.scene, ObjType.PARAMETER), '必须生成 PARAMETER').toBeGreaterThan(0);
  const calcs = f.scene.idsInDepOrder().filter((id) => f.scene.node(id)?.params.type === ObjType.CALCULATION);
  expect(calcs.length, '必须生成 CALCULATION').toBeGreaterThan(0);
  expect(calcs.some((id) => f.scene.parentsOf(id).length > 0), '必须有带真实引用的 CALCULATION').toBe(true);
  // 聚合几何同理：只有 valid 的轨迹/迭代才真的跑过采样与像链展开，光「生成了对象」不算
  const loci = f.scene.idsInDepOrder().filter((id) => f.scene.node(id)?.params.type === ObjType.LOCUS);
  const iters = f.scene.idsInDepOrder().filter((id) => f.scene.node(id)?.params.type === ObjType.ITERATION);
  expect(loci.length, '必须生成 LOCUS').toBeGreaterThan(0);
  expect(iters.length, '必须生成 ITERATION').toBeGreaterThan(0);
  expect(loci.some((id) => f.scene.node(id)?.state === 'valid'), '必须有求值成功的 LOCUS（否则采样管线没被踩过）').toBe(true);
  expect(iters.some((id) => f.scene.node(id)?.state === 'valid'), '必须有求值成功的 ITERATION（否则像链展开没被踩过）').toBe(true);
  const homeSnapshot = f.scene.snapshot();
  const homeStates = f.scene.states();
  // 建完先深扫一次：下面每 20 帧才深扫，构造期就埋下的非有限坐标必须当场被抓到
  checkInvariants(f, -1, true);

  let invalidSeen = 0;
  let comparisons = 0;
  for (let frame = 0; frame < drags; frame++) {
    // 每 7 帧扰动一次参数，其余按 2/3 拖自由点、1/3 拖路径点（2.12 的两种拖动 + 2.5 的参数都要覆盖）
    if (frame % 7 === 3 && f.perturbRandomParameter()) {
      // 参数变更与拖动点走的是同一条 setParams → 脏传播路径，区别只在驱动者是谁
    } else if (frame % 3 === 2 && f.slideRandomPathPoint()) {
      // 宿主自身可能已退化，滑动允许失败（失败必须走 Result 而非异常）
    } else {
      const id = f.pick(f.freeIds);
      if (id === undefined) break;
      const moved = f.scene.movePoint(id, f.samplePos());
      expect(moved.ok, `#${frame} 拖动自由点 ${id} 必须成功`).toBe(true);
    }
    checkInvariants(f, frame, frame % 20 === 0);
    invalidSeen += f.scene.invalidIds().length > 0 ? 1 : 0;
    // 周期性比对增量与全量重算
    if (frame % 250 === 0) {
      const inc = f.scene.snapshot();
      const st = f.scene.states();
      f.scene.recomputeFromScratch();
      const diffs = collectDiffs(f, inc, st, frame);
      expect(diffs, `#${frame} 增量重算与从零重算不一致`).toEqual([]);
      comparisons++;
    }
  }

  // ③ 不得永久卡死：全部驱动对象回到初始位置，有效对象必须与初始逐字段一致
  for (const [id, p] of f.home) expectOk(f.scene.movePoint(id, p));
  for (const [id, t] of f.homeT) expectOk(f.scene.setParams(id, ObjType.POINT_ON_PATH, { t }));
  for (const [id, p] of f.homeParam) expectOk(f.scene.setParams(id, ObjType.PARAMETER, p));
  const back = f.scene.snapshot();
  const stNow = f.scene.states();
  expect(stNow, '复原后的有效性必须与初始一致').toEqual(homeStates);
  let restoredChecked = 0;
  for (const [id, g] of homeSnapshot) {
    if (homeStates.get(id) !== 'valid') continue; // 初始即无效的对象几何本就不存在
    expect(stNow.get(id), `复原后对象 ${id} 应为 valid`).toBe('valid');
    expect(geometryEquals(g, back.get(id) ?? null), `复原后对象 ${id} 与初始不一致`).toBe(true);
    restoredChecked++;
  }
  expect(restoredChecked, '必须有可比对的有效对象').toBeGreaterThan(0);
  // 初始即无效、复原后转为有效的聚合几何不在上面的比对范围内，靠深扫补上
  checkInvariants(f, -1, true);
  expect(invalidSeen, '随机拖动必须真的踩过退化路径，否则测试是空的').toBeGreaterThan(0);
  expect(comparisons).toBeGreaterThan(0);
  return f;
}

function expectOk(r: { ok: boolean }): void {
  expect(r.ok).toBe(true);
}

/**
 * 逐字段比对增量快照与从零重算快照，返回不一致对象的诊断串。
 * 只比对 valid 对象：非 valid 对象的几何按 3.3 冻结为「上一次有效结果」，
 * 而从零重算没有历史，几何为 null，这两者本就应该不同。
 */
function collectDiffs(f: Fuzz, inc: Map<number, Geometry | null>, st: Map<number, string>, frame: number): string[] {
  const out: string[] = [];
  for (const [oid, g] of inc) {
    if (st.get(oid) !== 'valid') continue;
    const fresh = f.scene.geometryOf(oid);
    if (!geometryEquals(g, fresh)) {
      out.push(
        `#${frame} 对象 ${oid}(${f.scene.node(oid)?.params.type}) 比对前状态=${st.get(oid)} ` +
          `增量=${JSON.stringify(g)} 从零=${JSON.stringify(fresh)}`
      );
    }
  }
  return out;
}

describe('随机拖动模糊测试', () => {
  it('200 个对象 + 10000 次随机拖动：不崩溃、无 NaN、可完全复原', () => {
    const f = runFuzz(0x5eed, 200, 10000);
    expect(f.scene.objectCount).toBe(200);
  }, 300000);

  it('换一个随机种子再跑一遍（不同构造序列）', () => {
    const f = runFuzz(0xc0ffee, 200, 2000);
    expect(f.scene.objectCount).toBe(200);
  }, 120000);
});
