import { bench, describe, expect } from 'vitest';
import { Scene } from '../src/core/objects/scene';
import { ObjType } from '../src/core/objects/types';
import type { Params, TransformKind } from '../src/core/objects/params';
import type { Vec2 } from '../src/core/geometry/vec2';
import { compile } from '../src/core/expression/compile';
import { parse } from '../src/core/expression/parse';
import type { ExprToken } from '../src/core/expression/rpn';

/**
 * 拖动重算的性能基线（agents.md 7.3：1000 对象规模下 60fps，即每帧预算 16.6ms）。
 * 只测内核的重算，渲染层尚未实现；用 `npm run bench` 运行，不进默认测试集。
 */

/**
 * 轨迹采样数取 200：既远高于「看不出折线感」所需的密度，又留足余量不碰 MAX_LOCUS_SAMPLES，
 * 是渲染层真会用到的量级——基准要测的是真实帧代价，不是上限。
 */
const LOCUS_SAMPLES = 200;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 60 个自由点 + 派生对象铺到 target 个，形成深度混合的依赖图。
 * 池子里既有几何（线/圆/弧/多边形/变换像），也有 M2-A 的度量、M2-B 的像与 M2-C 的参数/计算，
 * 因为 60fps 的判据是「一整帧脏集合的重算」，只测几何会低估表达式的代价。
 */
function buildScene(target: number): { scene: Scene; freeIds: number[]; circles: number[] } {
  const rnd = mulberry32(0x9e3779b9);
  const scene = new Scene();
  const points: number[] = [];
  const lines: number[] = [];
  const circles: number[] = [];
  const arcs: number[] = [];
  const polygons: number[] = [];
  const vectors: number[] = [];
  const scalars: number[] = [];
  const paramIds: number[] = [];
  const freeIds: number[] = [];
  const pos = (): Vec2 => ({ x: (rnd() * 2 - 1) * 1e3, y: (rnd() * 2 - 1) * 1e3 });
  const noP = (type: ObjType): Params => ({ type, value: {} } as Params);
  const mP = (type: ObjType): Params => ({ type, value: { decimals: 2, anchor: pos() } } as Params);
  const tP = (kind: TransformKind): Params =>
    ({
      type: ObjType.TRANSFORM_IMAGE,
      value: { kind, dx: pos().x / 100, dy: pos().y / 100, value: 0.5 + rnd() * 2, center: pos() }
    }) as Params;
  const rpn = (src: string): readonly ExprToken[] => {
    const ast = parse(src);
    if (!ast.ok) throw new Error(`基准表达式无法解析：${src}`);
    const t = compile(ast.value);
    if (!t.ok) throw new Error(`基准表达式无法编译：${src}`);
    return t.value;
  };
  const paramP = (): Params => {
    const min = -100 + Math.floor(rnd() * 100);
    return {
      type: ObjType.PARAMETER,
      value: { value: min + rnd() * 200, min, max: min + 200, step: rnd() < 0.5 ? 0 : 0.5, decimals: 2, anchor: pos() }
    } as Params;
  };
  // 计算对象在拖动时必须重算 RPN，所以它是这份基准里「表达式代价」的唯一来源
  const addCalc = (): ReturnType<Scene['add']> => {
    const a = scalars.length > 0 ? scalars[Math.floor(rnd() * scalars.length)]! : undefined;
    const b = a === undefined ? undefined : scalars[Math.floor(rnd() * scalars.length)]!;
    const p = paramIds.length > 0 && rnd() < 0.4 ? paramIds[Math.floor(rnd() * paramIds.length)]! : undefined;
    const pRef = p === undefined ? '2' : `$${p}`;
    const src =
      a === undefined ? 'sqrt(2) + 3 * pi' : `sqrt(abs(#${a}) + #${b ?? a} * #${b ?? a}) / ${pRef}`;
    const parents: number[] = [];
    for (const x of [a, b, p]) if (x !== undefined && !parents.includes(x)) parents.push(x);
    return scene.add(
      {
        type: ObjType.CALCULATION,
        value: { decimals: 2, anchor: pos(), angleUnit: rnd() < 0.5 ? 'deg' : 'rad', expr: rpn(src) }
      } as Params,
      parents
    );
  };
  const track = (id: number): void => {
    const g = scene.geometryOf(id);
    if (g === null) return;
    if (scene.node(id)?.params.type === ObjType.PARAMETER) paramIds.push(id);
    if (g.kind === 'point') points.push(id);
    else if (g.kind === 'circle') circles.push(id);
    else if (g.kind === 'arc') arcs.push(id);
    else if (g.kind === 'polygon') polygons.push(id);
    else if (g.kind === 'vector') vectors.push(id);
    // 标量池：度量、参数、计算结果都可能是表达式与变换的数值源
    else if (g.kind === 'measure') {
      if (g.values.length === 1) scalars.push(id);
    } else lines.push(id);
  };
  while (scene.objectCount < target) {
    if (points.length < 60 || points.length % 8 === 0) {
      const r = scene.add({ type: ObjType.FREE_POINT, value: { x: pos().x, y: pos().y } });
      if (!r.ok) break;
      points.push(r.value.id);
      freeIds.push(r.value.id);
      continue;
    }
    const k = Math.floor(rnd() * 14);
    const p = () => points[Math.floor(rnd() * points.length)]!;
    const l = () => (lines.length > 0 ? lines[Math.floor(rnd() * lines.length)]! : p());
    const c = () => (circles.length > 0 ? circles[Math.floor(rnd() * circles.length)]! : p());
    const g = () => {
      const pool = [...lines, ...arcs, ...circles];
      return pool.length > 0 ? pool[Math.floor(rnd() * pool.length)]! : p();
    };
    const r =
      k === 0
        ? scene.add(noP(ObjType.SEGMENT), [p(), p()])
        : k === 1
          ? scene.add(noP(ObjType.MIDPOINT), [p(), p()])
          : k === 2
            ? scene.add(noP(ObjType.CIRCLE_CP), [p(), p()])
            : k === 3
              ? scene.add(noP(ObjType.PERPENDICULAR), [p(), l()])
              : k === 4
                ? scene.add({ type: ObjType.ARC_ON_CIRCLE, value: { t0: rnd(), t1: rnd() } }, [c()])
                : k === 5
                  ? scene.add(
                      noP(ObjType.POLYGON),
                      Array.from({ length: 3 + Math.floor(rnd() * 3) }, p)
                    )
                  : k === 6
                    ? scene.add(mP(ObjType.MEASURE_LENGTH), [g()])
                    : k === 7
                      ? scene.add(
                          mP(ObjType.MEASURE_AREA),
                          polygons.length > 0 ? [polygons[Math.floor(rnd() * polygons.length)]!] : [c()]
                        )
                      : k === 8
                        ? scene.add(mP(ObjType.MEASURE_PERIMETER), [l()])
                        : k === 9
                          ? scene.add(noP(ObjType.VECTOR), [p(), p()])
                          : k === 10
                            ? scene.add(tP('translate'), [
                                polygons.length > 0 && rnd() < 0.5
                                  ? polygons[Math.floor(rnd() * polygons.length)]!
                                  : g(),
                                vectors.length > 0 ? vectors[Math.floor(rnd() * vectors.length)]! : p()
                              ])
                            : k === 11
                              ? scene.add(paramP())
                              : k === 12
                                ? addCalc()
                                : scene.add(tP(rnd() < 0.4 ? 'reflect' : rnd() < 0.7 ? 'rotate' : 'dilate'), [
                                    g(),
                                    rnd() < 0.5 ? p() : l()
                                  ]);
    if (r.ok) track(r.value.id);
  }
  return { scene, freeIds, circles };
}

/**
 * 验收 10 的口径：1000 个对象里含 3 条轨迹与 1 组 5 层迭代。
 * 轨迹是这份基准里唯一「一次拖动要重跑整条采样链」的对象，迭代是唯一的「一次拖动重放 depth 次映射」，
 * 所以基准分别测三种拖动：拖轨迹驱动点（最坏帧）、拖迭代初象、拖与聚合几何无关的点（典型帧）。
 */
function attachAggregates(scene: Scene, freeIds: number[], circles: number[]): { drivers: number[]; aggs: number[] } {
  const drivers: number[] = [];
  const aggs: number[] = [];
  for (let i = 0; i < 3; i++) {
    // 驱动点必须是路径点：宿主取已有圆，定义域有界，采样区间就是整圆
    const host = circles[(i * 37) % circles.length]!;
    const dp = scene.add({ type: ObjType.POINT_ON_PATH, value: { t: 0.5 + i } }, [host]);
    if (!dp.ok) throw new Error(`基准轨迹驱动点创建失败 #${i}`);
    drivers.push(dp.value.id);
    // 被追踪对象：以驱动点为圆心、过一个固定点的圆——正是验收 3 那一族圆
    const through = freeIds[(i * 61 + 7) % freeIds.length]!;
    const fam = scene.add({ type: ObjType.CIRCLE_CP, value: {} } as Params, [dp.value.id, through]);
    if (!fam.ok) throw new Error(`基准轨迹被追踪圆创建失败 #${i}`);
    const locus = scene.add(
      { type: ObjType.LOCUS, value: { sampleCount: LOCUS_SAMPLES, tMin: null, tMax: null } },
      [dp.value.id, fam.value.id]
    );
    if (!locus.ok) throw new Error(`基准轨迹创建失败 #${i}`);
    aggs.push(locus.value.id);
    // 前提检查：轨迹求不出几何的话，这条基准测的就是失败路径而不是采样代价
    expect(scene.node(locus.value.id)?.state, `基准轨迹 ${locus.value.id} 必须有效`).toBe('valid');
  }
  // 5 层迭代：3 个自由点为初象，映象是它们的两两中点（下标一一对应，映射自反馈）
  const initials = freeIds.slice(0, 3);
  const images: number[] = [];
  for (let i = 0; i < 3; i++) {
    const r = scene.add({ type: ObjType.MIDPOINT, value: {} } as Params, [initials[i]!, initials[(i + 1) % 3]!]);
    if (!r.ok) throw new Error('基准迭代映象创建失败');
    images.push(r.value.id);
  }
  const iter = scene.add({ type: ObjType.ITERATION, value: { depth: 5, depthSource: 0, initialCount: 3 } }, [
    ...initials,
    ...images
  ]);
  if (!iter.ok) throw new Error('基准迭代创建失败');
  aggs.push(iter.value.id);
  expect(scene.node(iter.value.id)?.state, '基准迭代必须有效').toBe('valid');
  return { drivers, aggs };
}

for (const size of [200, 1000, 2000]) {
  const { scene, freeIds } = buildScene(size);
  expect(freeIds.length).toBeGreaterThan(0);
  let i = 0;
  const rnd = mulberry32(0x2f683b8);
  describe(`依赖图规模 ${size}`, () => {
    bench('单次拖动重算', () => {
      const id = freeIds[i % freeIds.length]!;
      i++;
      scene.movePoint(id, { x: (rnd() * 2 - 1) * 1e3, y: (rnd() * 2 - 1) * 1e3 });
    });
  });
}

/**
 * 验收 10：1000 个对象（含 3 条轨迹、1 组 5 层迭代）拖动时保持 60fps。
 * 三条曲线分别对应「最坏帧」「迭代帧」「典型帧」——60fps 的判据取最坏的那条。
 */
{
  const built = buildScene(987);
  const { drivers, aggs } = attachAggregates(built.scene, built.freeIds, built.circles);
  expect(built.scene.objectCount, '验收 10 的对象规模').toBe(1000);
  // 「典型帧」必须是脏集合碰不到聚合几何的那类拖动：按依赖关系筛出来，而不是猜一个下标
  const unrelated = built.freeIds.filter((id) => aggs.every((agg) => !built.scene.dependsOn(agg, id)));
  expect(unrelated.length, '必须存在与聚合几何无关的自由点').toBeGreaterThan(0);
  const rnd = mulberry32(0x1b87359);
  const pos = (): Vec2 => ({ x: (rnd() * 2 - 1) * 1e3, y: (rnd() * 2 - 1) * 1e3 });
  const at = (ids: number[], i: number): number => ids[i % ids.length]!;
  let n = 0;
  describe('验收 10：1000 对象含 3 条轨迹 + 1 组 5 层迭代', () => {
    bench('拖动轨迹驱动点（最坏帧：3 条轨迹各重采样 200 点）', () => {
      n++;
      built.scene.slideOnPath(at(drivers, n), pos());
    });
    bench('拖动迭代初象（5 层映射重放）', () => {
      n++;
      built.scene.movePoint(built.freeIds[n % 3]!, pos());
    });
    bench('拖动无关自由点（典型帧）', () => {
      n++;
      built.scene.movePoint(at(unrelated, n), pos());
    });
  });
}
