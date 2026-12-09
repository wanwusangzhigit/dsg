/**
 * 作图样例（首页「作图样例」板块与 /examples 页面共用）。
 *
 * 样例来自 n.wanwusangzhi.top/circle/raw 中「圆与圆相切」的几种典型作图：
 * 三圆根轴共点、两圆公切线、三圆的内 Soddy 圆，以及把圆写成两条函数曲线的坐标法。
 * 每一条都只用文档层公开的 `Page.add` 装配，不使用任何仅供展示的后门；
 * 于是样例打开后就是一份普通文档，可以拖点、撤销、另存。
 *
 * 页面本身只负责渲染卡片；「点卡片 → 换纸并装配 → 取景」由 `main.ts` 走 `App` 的公开入口完成。
 */

import { compileFunctionSource } from '../core/expression/function';
import { ObjType } from '../core/objects/types';
import type { Params } from '../core/objects/params';
import type { Vec2 } from '../core/geometry/vec2';
import { PAGE_FLAG } from '../document/map';
import { GRID_MODE } from '../io/gsb/model';
import type { App } from './app';

export interface ExampleDef {
  readonly id: string;
  readonly title: string;
  readonly tag: string;
  readonly blurb: string;
  /** 卡片缩略图（静态 SVG 片段，只用 currentColor 描边） */
  readonly thumb: string;
  build(app: App): void;
}

const P = (x: number, y: number): Vec2 => ({ x, y });
const freePoint = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const bare = (type: ObjType): Params => ({ type, value: {} } as Params);
const intersectParams = (branch: number): Params => ({ type: ObjType.INTERSECTION, value: { branch } } as Params);
const commonTangentParams = (branch: number): Params => ({ type: ObjType.COMMON_TANGENT, value: { branch } } as Params);

/** 装配失败（参数非法）在样例里是代码错误：直接抛，不要留一个半成品页面 */
function must(made: { id: number; ok: boolean }): number {
  if (!made.ok) throw new Error('样例装配失败：参数不合法');
  return made.id;
}

function point(app: App, x: number, y: number): number {
  return must(app.page.add(freePoint(x, y)));
}

/**
 * 圆 = 圆心点 + 圆上一点（8.4 的 CIRCLE_CP），这样样例里的圆可以拖着改半径。
 * 半径点的自动标签会让图变吵，装配后抹掉；圆心保留自动字母。
 */
function circle(app: App, cx: number, cy: number, r: number): number {
  const center = point(app, cx, cy);
  const rim = point(app, cx + r, cy);
  app.page.setLabel(rim, '');
  return must(app.page.add(bare(ObjType.CIRCLE_CP), [center, rim]));
}

function lineOf(app: App, a: number, b: number): number {
  return must(app.page.add(bare(ObjType.LINE), [a, b]));
}

function intersection(app: App, a: number, b: number, branch: number): number {
  return must(app.page.add(intersectParams(branch), [a, b]));
}

function functionOf(app: App, host: number | null, source: string, xMin: number, xMax: number): void {
  const built = compileFunctionSource(source);
  if (!built.ok) throw new Error(`样例表达式「${source}」编译失败`);
  must(
    app.page.add(
      {
        type: ObjType.FUNCTION,
        value: { source, expr: built.value, xMin, xMax, sampleCount: 512 }
      },
      host === null ? [] : [host]
    )
  );
}

/** 样例统一取景口径：一单位一格、开网格与坐标轴；取景交给调用方（`zoomFit`） */
function prepare(app: App): void {
  app.page.setCaliber({ gridSpacing: 1 });
  app.page.view = { ...app.page.view, gridMode: GRID_MODE.square };
  app.page.flags = PAGE_FLAG.showGrid | PAGE_FLAG.showAxes;
}

/* ------------------------------------------------------------ 四个作图 */

/**
 * 三圆根心：两两相交的三圆，三条根轴（公共弦）交于同一点。
 * 根轴 = 两圆两个交点的连线；这里的「共点」是拖不坏的，直到某个圆被拖到不再相交。
 */
function buildRadicalCenter(app: App): void {
  prepare(app);
  const c1 = circle(app, -1, -1, 3.2);
  const c2 = circle(app, 4, -1, 2.4);
  const c3 = circle(app, 1.5, 3, 2.6);

  const axes: number[] = [];
  for (const [a, b] of [
    [c1, c2],
    [c2, c3],
    [c3, c1]
  ] as const) {
    const p = intersection(app, a, b, 0);
    const q = intersection(app, a, b, 1);
    axes.push(lineOf(app, p, q));
  }
  // 前两条根轴的交点就是根心；第三条按根轴定理必然也过它
  intersection(app, axes[0]!, axes[1]!, 0);
}

/** 两圆公切线：两条外公切线 + 两条内公切线（外离时四种都存在） */
function buildCommonTangents(app: App): void {
  prepare(app);
  const c1 = circle(app, 0, 0, 2);
  const c2 = circle(app, 5.5, 1, 1.2);
  for (const branch of [0, 1, 2, 3]) {
    must(app.page.add(commonTangentParams(branch), [c1, c2]));
  }
}

/**
 * 三圆的内 Soddy 圆：三个半径 R=2 的圆两两外切，与三者都内切的圆半径为
 * r = R / (3 + 2√3) = R(2√3 − 3)/3 ≈ 0.155R，圆心在三个圆心的重心。
 */
function buildSoddy(app: App): void {
  prepare(app);
  const R = 2;
  const h = R * Math.sqrt(3); // 等边三角形的高：边长 2R = 4
  circle(app, 0, 0, R);
  circle(app, 2 * R, 0, R);
  circle(app, R, h, R);
  const r = R / (3 + 2 * Math.sqrt(3));
  const inner = circle(app, R, h / 3, r);
  app.page.setLabel(inner, 's');
}

/**
 * 坐标法看圆：在插入的坐标系里画 y = ±√(4−x²)，两条曲线合起来就是 x²+y²=4。
 * 坐标系是对象，改它的原点/单位等同一次整体变换。
 */
function buildCircleAsFunction(app: App): void {
  prepare(app);
  const coord = must(
    app.page.add({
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
  functionOf(app, coord, 'sqrt(4 - x^2)', -2, 2);
  functionOf(app, coord, '-sqrt(4 - x^2)', -2, 2);
}

export const EXAMPLES: readonly ExampleDef[] = [
  {
    id: 'radical-center',
    title: '三圆根心',
    tag: '根轴 · 共点',
    blurb: '三个两两相交的圆，三条根轴（公共弦）必交于一点。拖动圆心或半径点，交点仍然重合。',
    thumb:
      '<svg viewBox="0 0 120 80" aria-hidden="true"><circle cx="42" cy="46" r="24"/><circle cx="74" cy="46" r="19"/><circle cx="58" cy="28" r="20"/><path d="M22 64 92 30"/><path d="M28 22 90 58"/><path d="M40 12 78 70"/></svg>',
    build: buildRadicalCenter
  },
  {
    id: 'common-tangents',
    title: '两圆四公切线',
    tag: '公切线 · 相切',
    blurb: '两分离圆的两条外公切线与两条内公切线。文中“两相切圆的根轴就是过切点的公切线”的直观图。',
    thumb:
      '<svg viewBox="0 0 120 80" aria-hidden="true"><circle cx="35" cy="44" r="17"/><circle cx="87" cy="38" r="11"/><path d="M8 31 108 22"/><path d="M10 63 106 52"/><path d="M20 16 104 60"/><path d="M22 72 102 18"/></svg>',
    build: buildCommonTangents
  },
  {
    id: 'soddy-circle',
    title: '三圆的内 Soddy 圆',
    tag: '阿波罗尼斯 · 二次求根',
    blurb: '三个等圆两两外切时，与三圆都内切的圆半径 r = R(2√3−3)/3。对应文中固定切型后解二次方程的直接解。',
    thumb:
      '<svg viewBox="0 0 120 80" aria-hidden="true"><circle cx="42" cy="50" r="19"/><circle cx="78" cy="50" r="19"/><circle cx="60" cy="20" r="19"/><circle cx="60" cy="40" r="3.4"/></svg>',
    build: buildSoddy
  },
  {
    id: 'circle-as-function',
    title: '圆是两条函数曲线',
    tag: '坐标系 · 函数图像',
    blurb: 'x²+y²=4 拆成 y = ±√(4−x²)，在新的坐标系对象里绘制；移动或缩放坐标系，圆整体跟着走。',
    thumb:
      '<svg viewBox="0 0 120 80" aria-hidden="true"><path d="M8 40h104M60 6v68"/><path d="M35 40a25 25 0 0 1 50 0"/><path d="M35 40a25 25 0 0 0 50 0"/></svg>',
    build: buildCircleAsFunction
  }
];

/* -------------------------------------------------------------- 卡片渲染 */

export interface CardOptions {
  readonly compact: boolean;
  onOpen(example: ExampleDef): void;
}

function card(example: ExampleDef, opts: CardOptions): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = opts.compact ? 'example-card example-card-compact' : 'example-card';
  button.dataset['example'] = example.id;
  button.innerHTML = `
    <span class="example-thumb">${example.thumb}</span>
    <span class="example-meta">
      <span class="example-tag">${example.tag}</span>
      <span class="example-title">${example.title}</span>
      ${opts.compact ? '' : `<span class="example-blurb">${example.blurb}</span>`}
      <span class="example-open">打开这个作图 →</span>
    </span>`;
  button.addEventListener('click', () => opts.onOpen(example));
  return button;
}

/** 首页板块与 /examples 页面共用：同一份 `EXAMPLES`，只换紧凑/完整两种卡片 */
export function renderExampleCards(box: HTMLElement, opts: CardOptions): void {
  box.replaceChildren(...EXAMPLES.map((example) => card(example, opts)));
}

export interface ExamplesHandle {
  show(): void;
  hide(): void;
  isOpen(): boolean;
}

/** /examples 页面：填充卡片并把「返回首页」留在页面头部的链接上（整页导航，不走应用状态） */
export function mountExamples(root: HTMLElement, onOpen: (example: ExampleDef) => void): ExamplesHandle {
  const grid = root.querySelector<HTMLElement>('#examples-grid');
  if (grid === null) throw new Error('样例页的 DOM 不完整：检查 web/index.html 的 #examples 段');
  renderExampleCards(grid, { compact: false, onOpen });
  return {
    show: () => {
      root.hidden = false;
    },
    hide: () => {
      root.hidden = true;
    },
    isOpen: () => !root.hidden
  };
}
