/**
 * 作图样例（首页「作图样例」板块与 /examples 页面共用）。
 *
 * 样例来自 n.wanwusangzhi.top/circle/raw 中「圆与圆相切」的几种典型作图：
 * 三圆根轴共点、两圆公切线、三圆的内 Soddy 圆，以及把圆写成两条函数曲线的坐标法。
 * 每一条都只用文档层公开的 `Page.add` 装配，不使用任何仅供展示的后门；
 * 于是样例打开后就是一份普通文档，可以拖点、撤销、另存。
 *
 * 卡片 DOM 在 `examples.ts`；本模块只产出数据与装配函数（不碰 DOM），
 * 因此可以在 node 里直接对「拖动后关系是否依旧」做单测。
 */

import { compileFunctionSource } from '../core/expression/function';
import { ObjType } from '../core/objects/types';
import type { Params } from '../core/objects/params';
import type { Vec2 } from '../core/geometry/vec2';
import type { Page } from '../document/page';

export interface ExampleDef {
  readonly id: string;
  readonly title: string;
  readonly tag: string;
  readonly blurb: string;
  /** 做法：样例页完整卡片里按顺序列出，说明每一步用了哪个构造 */
  readonly steps: readonly string[];
  /** 卡片缩略图（静态 SVG 片段，只用 currentColor 描边） */
  readonly thumb: string;
  build(page: Page): void;
}

const P = (x: number, y: number): Vec2 => ({ x, y });
const freePoint = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const bare = (type: ObjType): Params => ({ type, value: {} } as Params);
const intersectParams = (branch: number): Params => ({ type: ObjType.INTERSECTION, value: { branch } } as Params);
const commonTangentParams = (branch: number): Params => ({ type: ObjType.COMMON_TANGENT, value: { branch } } as Params);
const tangentParams = (branch: number): Params => ({ type: ObjType.TANGENT_LINE, value: { branch } } as Params);
const onPathParams = (t: number): Params => ({ type: ObjType.POINT_ON_PATH, value: { t } } as Params);

/** 装配失败（参数非法）在样例里是代码错误：直接抛，不要留一个半成品页面 */
function must(made: { id: number; ok: boolean }): number {
  if (!made.ok) throw new Error('样例装配失败：参数不合法');
  return made.id;
}

function point(page: Page, x: number, y: number): number {
  return must(page.add(freePoint(x, y)));
}

/** 圆的三个部件：圆对象、圆心、圆上一点。需要「半径长度」或隐藏辅助点时用完整版 */
interface CircleParts {
  readonly id: number;
  readonly center: number;
  readonly rim: number;
}

function circleParts(page: Page, cx: number, cy: number, r: number): CircleParts {
  const center = point(page, cx, cy);
  const rim = point(page, cx + r, cy);
  page.setLabel(rim, '');
  const id = must(page.add(bare(ObjType.CIRCLE_CP), [center, rim]));
  return { id, center, rim };
}

/**
 * 圆 = 圆心点 + 圆上一点（8.4 的 CIRCLE_CP），这样样例里的圆可以拖着改半径。
 * 半径点的自动标签会让图变吵，装配后抹掉；圆心保留自动字母。
 */
function circle(page: Page, cx: number, cy: number, r: number): number {
  return circleParts(page, cx, cy, r).id;
}

function lineOf(page: Page, a: number, b: number): number {
  return must(page.add(bare(ObjType.LINE), [a, b]));
}

function intersection(page: Page, a: number, b: number, branch: number): number {
  return must(page.add(intersectParams(branch), [a, b]));
}

function functionOf(page: Page, host: number | null, source: string, xMin: number, xMax: number): void {
  const built = compileFunctionSource(source);
  if (!built.ok) throw new Error(`样例表达式「${source}」编译失败`);
  must(
    page.add(
      {
        type: ObjType.FUNCTION,
        value: { source, expr: built.value, xMin, xMax, sampleCount: 512 }
      },
      host === null ? [] : [host]
    )
  );
}

/**
 * 样例统一口径：**不画页面网格与坐标轴**。
 * 它们是编辑时的辅助线，会在几何图后面铺满整屏；样例要展示的是构造本身。
 * 这只是显示位，对象与依赖一条不动——拖动圆心，根轴、切线与根心仍按原做法重算。
 * 「圆是两条函数曲线」那条的轴与网格来自它自己的坐标系对象，因此不受这里影响。
 */
function prepare(page: Page): void {
  page.flags = 0;
}

/* ------------------------------------------------------------ 四个作图 */

/**
 * 三圆根心：两两相交的三圆，三条根轴（公共弦）交于同一点。
 * 根轴 = 两圆两个交点的连线；这里的「共点」是拖不坏的，直到某个圆被拖到不再相交。
 */
function buildRadicalCenter(page: Page): void {
  prepare(page);
  const c1 = circle(page, -1, -1, 3.2);
  const c2 = circle(page, 4, -1, 2.4);
  const c3 = circle(page, 1.5, 3, 2.6);

  const axes: number[] = [];
  for (const [a, b] of [
    [c1, c2],
    [c2, c3],
    [c3, c1]
  ] as const) {
    const p = intersection(page, a, b, 0);
    const q = intersection(page, a, b, 1);
    axes.push(lineOf(page, p, q));
  }
  // 前两条根轴的交点就是根心；第三条按根轴定理必然也过它
  intersection(page, axes[0]!, axes[1]!, 0);
}

/** 两圆公切线：两条外公切线 + 两条内公切线（外离时四种都存在） */
function buildCommonTangents(page: Page): void {
  prepare(page);
  const c1 = circle(page, 0, 0, 2);
  const c2 = circle(page, 5.5, 1, 1.2);
  for (const branch of [0, 1, 2, 3]) {
    must(page.add(commonTangentParams(branch), [c1, c2]));
  }
}

/**
 * 三圆的内 Soddy 圆（动态做法）：三个等半径 R 的圆两两外切。
 *
 * 半径都等于 R 时，与三圆都相切的圆的圆心到三个圆心等距，因此就是三角形 ABC 的**外心** O；
 * 半径 = OA − R。于是尺规做法是：
 *   外心 O → 射线 A→O → 在射线上从 A 截取长度 R 得切点 T → 以 O 为心、过 T 作圆。
 * 圆的半径由一个隐藏的参数对象统一给出（CIRCLE_CR），所以拖动 A/B/C 时半径恒为 R，
 * 外心、切点与 Soddy 圆一起重算；射线、截取用的定长线段只是辅助线，装配后隐藏。
 */
function buildSoddy(page: Page): void {
  prepare(page);
  const R = 2;
  const h = R * Math.sqrt(3); // 等边三角形的高：边长 2R = 4
  // 三个圆共用同一个半径参数：拖动圆心不会把半径一起改小，等圆这个前提始终成立
  const radiusValue = must(
    page.add({
      type: ObjType.PARAMETER,
      value: { value: R, min: 0, max: 20, step: 0, decimals: 2, anchor: P(0, 1) }
    })
  );
  const aCenter = point(page, 0, 0);
  const bCenter = point(page, 2 * R, 0);
  const cCenter = point(page, R, h);
  for (const center of [aCenter, bCenter, cCenter]) {
    must(page.add(bare(ObjType.CIRCLE_CR), [center, radiusValue]));
  }

  const o = must(page.add(bare(ObjType.CIRCUMCENTER), [aCenter, bCenter, cCenter]));
  const ray = must(page.add(bare(ObjType.RAY), [aCenter, o]));
  // 截取长度需要一个「长度来源」：一条独立的定长线段，连同两个端点一起隐藏
  const from = point(page, -1, 1);
  const to = point(page, 1, 1);
  for (const id of [from, to]) page.setLabel(id, '');
  const ruler = must(page.add(bare(ObjType.SEGMENT), [from, to]));
  const touch = must(page.add(bare(ObjType.CUT_POINT), [ray, ruler]));
  const inner = must(page.add(bare(ObjType.CIRCLE_CP), [o, touch]));
  page.setLabel(inner, 's');
  // 辅助物：半径参数、射线、定长线段及其端点都不画；外心与切点保留，能看出圆是怎么贴上去的
  page.setVisible([radiusValue], false);
  page.setVisible([ray], false);
  page.setVisible([ruler, from, to], false);
}

/**
 * 坐标法看圆：在插入的坐标系里画 y = ±√(4−x²)，两条曲线合起来就是 x²+y²=4。
 * 坐标系是对象，改它的原点/单位等同一次整体变换。
 */
function buildCircleAsFunction(page: Page): void {
  prepare(page);
  const coord = must(
    page.add({
      type: ObjType.COORD_SYSTEM,
      value: {
        origin: P(0, 0),
        unit: 1,
        rotation: 0,
        bounded: true,
        xMin: -3,
        xMax: 3,
        yMin: -3,
        yMax: 3,
        showGrid: true,
        gridStep: 1
      }
    })
  );
  functionOf(page, coord, 'sqrt(4 - x^2)', -2, 2);
  functionOf(page, coord, '-sqrt(4 - x^2)', -2, 2);
}

/**
 * 过圆外一点作两条切线：切线用 TANGENT_LINE，两个切点是切线与圆的交点。
 * 拖动 P 或圆，切线分支与切点都会重算。
 */
function buildTangentsFromPoint(page: Page): void {
  prepare(page);
  const c = circle(page, 0, 0, 2.4);
  const p = point(page, 6, 1.6);
  for (const branch of [0, 1]) {
    const line = must(page.add(tangentParams(branch), [p, c]));
    intersection(page, line, c, 0);
  }
}

/**
 * 圆与直线相切：直线上取一点 T，过 T 作垂线，在垂线上截取半径 r 得圆心 O，
 * 以 O 为心、过 T 作圆。T 沿直线滑动时，圆始终在 T 处与直线相切。
 */
function buildCircleTangentToLine(page: Page): void {
  prepare(page);
  const a = point(page, -5, -1.5);
  const b = point(page, 5, -1.5);
  const line = must(page.add(bare(ObjType.LINE), [a, b]));
  const t = must(page.add(onPathParams(0.55), [line]));
  const perp = must(page.add(bare(ObjType.PERPENDICULAR), [t, line]));
  const q = must(page.add(onPathParams(0.9), [perp]));
  const ray = must(page.add(bare(ObjType.RAY), [t, q]));

  // 半径 r = 2：一条独立的定长线段当「尺子」，连同端点一起隐藏
  const from = point(page, -1, 2);
  const to = point(page, 1, 2);
  for (const id of [from, to]) page.setLabel(id, '');
  const ruler = must(page.add(bare(ObjType.SEGMENT), [from, to]));
  const o = must(page.add(bare(ObjType.CUT_POINT), [ray, ruler]));
  const c = must(page.add(bare(ObjType.CIRCLE_CP), [o, t]));
  page.setLabel(c, 'c');

  // 辅助物：垂线、射线、尺子及其端点、圆心 O 都不画；T 与直线保留
  page.setVisible([perp], false);
  page.setVisible([q, ray], false);
  page.setVisible([ruler, from, to], false);
  page.setVisible([o], false);
}

export const EXAMPLES: readonly ExampleDef[] = [
  {
    id: 'radical-center',
    title: '三圆根心',
    tag: '根轴 · 共点',
    blurb: '三个两两相交的圆，三条根轴（公共弦）必交于一点。拖动圆心或半径点，交点仍然重合。',
    steps: ['画三个两两相交的圆', '取每对圆的两个交点，连成公共弦（根轴）', '三条根轴交于同一点：根心'],
    thumb:
      '<svg viewBox="0 0 120 80" aria-hidden="true"><circle cx="42" cy="46" r="24"/><circle cx="74" cy="46" r="19"/><circle cx="58" cy="28" r="20"/><path d="M22 64 92 30"/><path d="M28 22 90 58"/><path d="M40 12 78 70"/></svg>',
    build: buildRadicalCenter
  },
  {
    id: 'common-tangents',
    title: '两圆四公切线',
    tag: '公切线 · 相切',
    blurb: '两分离圆的两条外公切线与两条内公切线。文中“两相切圆的根轴就是过切点的公切线”的直观图。',
    steps: ['画两个外离的圆', '作两条外公切线（branch 0/1）', '作两条内公切线（branch 2/3）'],
    thumb:
      '<svg viewBox="0 0 120 80" aria-hidden="true"><circle cx="35" cy="44" r="17"/><circle cx="87" cy="38" r="11"/><path d="M8 31 108 22"/><path d="M10 63 106 52"/><path d="M20 16 104 60"/><path d="M22 72 102 18"/></svg>',
    build: buildCommonTangents
  },
  {
    id: 'soddy-circle',
    title: '三圆的内 Soddy 圆',
    tag: '阿波罗尼斯 · 动态外心',
    blurb: '三个等圆两两外切：圆心到三个圆心的外心距离减去 R，就是内切圆半径。拖动 A/B/C，外心、切点与圆一起重算。',
    steps: ['画三个等圆（共用一个半径参数 R）并两两外切', '作三个圆心的外心 O', '在射线 A→O 上从 A 截取长度 R，得切点 T', '以 O 为心、过 T 作圆'],
    thumb:
      '<svg viewBox="0 0 120 80" aria-hidden="true"><circle cx="42" cy="50" r="19"/><circle cx="78" cy="50" r="19"/><circle cx="60" cy="20" r="19"/><circle cx="60" cy="40" r="3.4"/></svg>',
    build: buildSoddy
  },
  {
    id: 'circle-as-function',
    title: '圆是两条函数曲线',
    tag: '坐标系 · 函数图像',
    blurb: 'x²+y²=4 拆成 y = ±√(4−x²)，在新的坐标系对象里绘制；移动或缩放坐标系，圆整体跟着走。',
    steps: ['插入一组坐标系对象', '作函数 y = √(4−x²)', '作函数 y = −√(4−x²)', '两条曲线合起来就是圆 x²+y²=4'],
    thumb:
      '<svg viewBox="0 0 120 80" aria-hidden="true"><path d="M8 40h104M60 6v68"/><path d="M35 40a25 25 0 0 1 50 0"/><path d="M35 40a25 25 0 0 0 50 0"/></svg>',
    build: buildCircleAsFunction
  },
  {
    id: 'tangents-from-point',
    title: '过圆外一点作切线',
    tag: '切线 · 两解',
    blurb: '从圆外一点 P 向圆作两条切线，切点由切线分支决定。拖动 P 或圆，两条切线始终与圆相切。',
    steps: ['画圆与圆外一点 P', '过 P 作圆的两条切线（branch 0/1）', '切线与圆的交点就是切点'],
    thumb:
      '<svg viewBox="0 0 120 80" aria-hidden="true"><circle cx="45" cy="43" r="20"/><path d="M100 27 26 33"/><path d="M100 27 37 60"/><circle cx="100" cy="27" r="2.5"/><circle cx="26" cy="33" r="1.8"/><circle cx="37" cy="60" r="1.8"/></svg>',
    build: buildTangentsFromPoint
  },
  {
    id: 'circle-tangent-line',
    title: '圆与直线相切',
    tag: '相切 · 截取半径',
    blurb: '直线上取切点 T，过 T 作垂线并截取半径 r 得圆心 O。沿直线拖动 T，圆始终在 T 处与直线相切。',
    steps: ['画一条直线，在线上取一点 T', '过 T 作直线的垂线', '在垂线上截取半径 r，得到圆心 O', '以 O 为心、过 T 作圆'],
    thumb:
      '<svg viewBox="0 0 120 80" aria-hidden="true"><path d="M8 60h104"/><circle cx="60" cy="31" r="29"/><circle cx="60" cy="60" r="2.5"/><path d="M60 60V22" stroke-dasharray="3 3"/></svg>',
    build: buildCircleTangentToLine
  }
];
