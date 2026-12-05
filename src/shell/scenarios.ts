/**
 * 演示场景（M4-F 的验收装置）。
 *
 * 存在的理由只有一条：ARCHITECTURE 第 11 节说「M4 的验收要在真实浏览器里跑一遍」，
 * 而 `test/` 里的 900 条断言跑在 node 的无 canvas 环境里，证明不了「像素真的出来了、
 * DOM 事件真的接上了」。这里给的就是 headless Chrome 可以逐步驱动的那条路：
 * 装配（`build`）留在内存里，**变化一律走 `app.dragWorld`**——也就是真实 pointer 事件，
 * 于是「拖动中位三角形跟随」这件事被验证的是整条链，不是链上某一段。
 *
 * 场景只用公开入口（`Page.add` 装配 + 状态机的事件），不塞任何仅供测试使用的后门逻辑。
 */

import { ObjType } from '../core/objects/types';
import type { Vec2 } from '../core/geometry/vec2';
import type { Params } from '../core/objects/params';
import { PAGE_FLAG } from '../document/map';
import { GRID_MODE } from '../io/gsb/model';
import type { App } from './app';

const P = (x: number, y: number): Vec2 => ({ x, y });
const freePoint = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const bare = (type: ObjType): Params => ({ type, value: {} } as Params);
const measure = (type: ObjType, x: number, y: number): Params => ({ type, value: { decimals: 2, anchor: P(x, y) } } as Params);

/** 验收 1 的图：三角形 + 三边中点 + 中点连成的中位三角形，再配一条中位线的长度度量 */
function buildMedial(app: App): void {
  const a = must(app.page.add(freePoint(0, 0)));
  const b = must(app.page.add(freePoint(6, 0)));
  const c = must(app.page.add(freePoint(2, 4)));
  const ab = must(app.page.add(bare(ObjType.SEGMENT), [a, b]));
  const bc = must(app.page.add(bare(ObjType.SEGMENT), [b, c]));
  const ca = must(app.page.add(bare(ObjType.SEGMENT), [c, a]));
  const m = must(app.page.add(bare(ObjType.MIDPOINT), [ab]));
  const n = must(app.page.add(bare(ObjType.MIDPOINT), [bc]));
  const q = must(app.page.add(bare(ObjType.MIDPOINT), [ca]));
  const mn = must(app.page.add(bare(ObjType.SEGMENT), [m, n]));
  must(app.page.add(bare(ObjType.SEGMENT), [n, q]));
  must(app.page.add(bare(ObjType.SEGMENT), [q, m]));
  must(app.page.add(measure(ObjType.MEASURE_LENGTH, 3.4, 0.6), [mn]));
}

/**
 * 验收 2 的图：两个半径 3 的圆，圆心相距 4 → 两个交点。
 *
 * 半径由**独立的一个点**定义（8.4 的 CIRCLE_CP = 圆心 + 圆上一点），所以只拖圆心会把圆同时改小，
 * 那不是「两圆相离」。于是场景用 2.12 的整组拖动：同时选中圆心与半径点，一起平移。
 */
function buildCircles(app: App): void {
  const o1 = must(app.page.add(freePoint(0, 0)));
  const r1 = must(app.page.add(freePoint(3, 0)));
  const c1 = must(app.page.add(bare(ObjType.CIRCLE_CP), [o1, r1]));
  const o2 = must(app.page.add(freePoint(4, 0)));
  const r2 = must(app.page.add(freePoint(7, 0)));
  const c2 = must(app.page.add(bare(ObjType.CIRCLE_CP), [o2, r2]));
  must(app.page.add({ type: ObjType.INTERSECTION, value: { branch: 0 } } as Params, [c1, c2]));
  must(app.page.add({ type: ObjType.INTERSECTION, value: { branch: 1 } } as Params, [c1, c2]));
}

/**
 * 两个场景共用的取景：世界 (-2,5) 落在画布左上，40 px/单位。
 * 顺手把网格与坐标轴打开、间距收到 1 单位——截图里因此看得见网格与刻度数字，
 * 于是 `emitGrid`/`emitAxes` 在真实浏览器里也被验了一遍，而不只是画了几条几何线。
 *
 * 网格要开两处：PAGE bit0 是「显示开关」，`VIEW.grid_mode` 是「图案」，`map.ts` 的规则是两者缺一不可
 * （`defaultView()` 的 grid_mode 是 0，只置 bit0 得到的就是只有坐标轴、没有格线的图）
 *
 * `spanX` 是这组场景要在横向上看全多少个世界单位。缩放由它**与画布实际宽度**共同决定，而不是写死 40：
 * 面板宽度属界面偏好（4.2），验收的相机不该跟着它一起变来变去——圆那组要看到 x≈22，画布一窄就得收比例，
 * 否则半径点被视口裁掉，「降级的点还在不在 point 层」就没法用图层计数来判了。
 */
function frame(app: App, spanX = 10): void {
  app.page.setCaliber({ gridSpacing: 1 });
  app.page.view = { ...app.page.view, gridMode: GRID_MODE.square };
  app.page.flags = PAGE_FLAG.showGrid | PAGE_FLAG.showAxes;
  const vp = app.page.viewport;
  // 取整数比例：验收 2 断言的是「圆心精确落在 (12,0)」，而 `dragWorld` 走的是 world→screen→world 的往返。
  // 非整数的 px/单位会让这一来一回带上 1e-16 的尾数，把「整组拖动」的对错变成浮点噪声的问题
  const scale = Math.floor(Math.min(40, vp.size.width / spanX, vp.size.height / 12));
  app.page.setViewport({ ...vp, origin: P(-2, 5), scale });
}

/**
 * 验收 3 的图（M5-D 动画）：一条长 8 的线段，横着占到 x∈[0,8]。
 *
 * 驱动点**不在这里装配**，它是第 1 步用点工具真点出来的：2.15 要的两种驱动量里，
 * 参数到现在还没有创建入口（那是 M5-E 的活），浏览器里唯一能点出来的是 2.1 那句「对象上的点」。
 * 于是这一组跑的是整条链——点出一格 `POINT_ON_PATH`、报名、时钟写它、改文档时装回——
 * 而不是只验播放器本身。
 */
function buildAnimate(app: App): void {
  frame(app, 10);
  const a = must(app.page.add(freePoint(0, 0)));
  const b = must(app.page.add(freePoint(8, 0)));
  must(app.page.add(bare(ObjType.SEGMENT), [a, b]));
}

/**
 * 这一步之前那一步的产物只能回来找：驱动点的号是第 1 次点击决定的，场景步骤之间不传值
 * （`ScenarioStep` 的签名里只有 `app`，传值就等于给验收装置开后门）。
 */
function driverId(app: App): number {
  const spot = app.page.items().find((it) => it.type === ObjType.POINT_ON_PATH);
  if (spot === undefined) throw new Error('场景「animate」的驱动点不见了：第 1 步那一下没点在线段上');
  return spot.id;
}

/**
 * 截取长度与作等角：射线 AX、来源线段 BC（长度 3）、已知角 ∠PQR = 90°。
 * 装配后应得到 D=(3,0)（AD = BC = 3）与从 A 出发、与 AX 成 90° 的射线。
 */
function buildCutAngle(app: App): void {
  const a = must(app.page.add(freePoint(0, 0)));
  const x = must(app.page.add(freePoint(6, 0)));
  const ax = must(app.page.add(bare(ObjType.RAY), [a, x]));
  const b = must(app.page.add(freePoint(1, 1)));
  const c = must(app.page.add(freePoint(4, 1)));
  const bc = must(app.page.add(bare(ObjType.SEGMENT), [b, c]));
  must(app.page.add(bare(ObjType.CUT_POINT), [ax, bc]));
  const p = must(app.page.add(freePoint(0, 3)));
  const q = must(app.page.add(freePoint(2, 3)));
  const r = must(app.page.add(freePoint(2, 4.5)));
  must(app.page.add({ type: ObjType.EQUAL_ANGLE_RAY, value: { branch: 0 } } as Params, [p, q, r, ax]));
}

/**
 * n 等分：线段 (−4,0)→(4,0) 的三等分点，以及 ∠ABC = 90° 的两条三等分射线。
 * 两个工具都是「一槽 → 多对象」，场景只负责把对象摆进页面，份数写在各自的 payload 里。
 */
function buildDivide(app: App): void {
  const a = must(app.page.add(freePoint(-4, 0)));
  const b = must(app.page.add(freePoint(4, 0)));
  const ab = must(app.page.add(bare(ObjType.SEGMENT), [a, b]));
  must(app.page.add({ type: ObjType.DIVIDE_POINT, value: { n: 3, k: 1 } } as Params, [ab]));
  must(app.page.add({ type: ObjType.DIVIDE_POINT, value: { n: 3, k: 2 } } as Params, [ab]));
  const arm = must(app.page.add(freePoint(2, 2)));
  const vertex = must(app.page.add(freePoint(0, 2)));
  const upper = must(app.page.add(freePoint(0, 4)));
  must(app.page.add({ type: ObjType.DIVIDE_RAY, value: { n: 3, k: 1, branch: 0 } } as Params, [arm, vertex, upper]));
  must(app.page.add({ type: ObjType.DIVIDE_RAY, value: { n: 3, k: 2, branch: 0 } } as Params, [arm, vertex, upper]));
}

/**
 * 验收 4 的图（M5-E2 构造参数行 / 迭代表）：一条轨迹、一组迭代、一个可当深度来源的参数。
 *
 * 装配仍然只用 `Page.add`，但这里刻意把两件**聚合几何**都造成有效的：
 * 轨迹的被追踪点是「A → 驱动点」这条线段的中点（确实依赖驱动点），迭代的映象也是它
 * （确实依赖初象 A），于是两条求值通路都不是空跑。面板与迭代表要改的正是这几个 payload 字段，
 * 场景本身不替它们预置任何「已经改好」的状态。
 */
function buildAggregate(app: App): void {
  frame(app, 10);
  const a = must(app.page.add(freePoint(0, 0)));
  const b = must(app.page.add(freePoint(6, 0)));
  const seg = must(app.page.add(bare(ObjType.SEGMENT), [a, b]));
  const driver = must(app.page.add({ type: ObjType.POINT_ON_PATH, value: { t: 0.5 } } as Params, [seg]));
  const arm = must(app.page.add(bare(ObjType.SEGMENT), [a, driver]));
  const traced = must(app.page.add(bare(ObjType.MIDPOINT), [arm]));
  must(app.page.add({ type: ObjType.LOCUS, value: { sampleCount: 100, tMin: null, tMax: null } } as Params, [driver, traced]));
  must(app.page.add({ type: ObjType.ITERATION, value: { depth: 3, depthSource: 0, initialCount: 1 } } as Params, [a, traced]));
  must(app.page.add({ type: ObjType.PARAMETER, value: { value: 3, min: 1, max: 6, step: 1, decimals: 0, anchor: P(0, -3) } } as Params));
  // 圆 → 弧 → 弓形内部：三种「内部」里只有弓形的面积与填充路径与扇形不同（第 7.4 节）
  const circ = must(app.page.add(bare(ObjType.CIRCLE_CP), [a, b]));
  const arc = must(app.page.add({ type: ObjType.ARC_ON_CIRCLE, value: { t0: 0.1, t1: 0.6 } } as Params, [circ]));
  must(app.page.add(bare(ObjType.BOW_INTERIOR), [arc]));
}

/**
 * 专业构造模块的验收场景：直角 △ABC 上装配六个新对象，另放一个自由点 P 供等角共轭。
 * 所有对象都依赖那三个顶点，所以第 1 步用真实 pointer 事件拖动 A 时，六个心/线必须一起重算。
 */
function buildTriangle(app: App): void {
  frame(app, 8);
  const a = must(app.page.add(freePoint(0, 0)));
  const b = must(app.page.add(freePoint(4, 0)));
  const c = must(app.page.add(freePoint(0, 3)));
  const p = must(app.page.add(freePoint(1.2, 1)));
  must(app.page.add(bare(ObjType.SYMMEDIAN), [a, b, c]));
  must(app.page.add(bare(ObjType.SYMMEDIAN_POINT), [a, b, c]));
  must(app.page.add(bare(ObjType.ISOGONAL_CONJUGATE), [a, b, c, p]));
  must(app.page.add(bare(ObjType.ORTHOCENTER), [a, b, c]));
  must(app.page.add(bare(ObjType.INCENTER), [a, b, c]));
  must(app.page.add(bare(ObjType.CIRCUMCENTER), [a, b, c]));
}

/**
 * M8 预设工具扩展的验收场景：直角 △ABC 上装配十四个高级构造。
 *
 * 西姆松线的 P 刻意做成**附着在外接圆上的点**（`POINT_ON_PATH` 的父对象是 `CIRCUMCIRCLE`），
 * 而不是一个坐标写死的自由点：第 1 步拖动 B 会改变外接圆，附着点跟着圆走，Simson 定理
 * 的前提才仍然成立。这正是「构造是依赖关系而不是一组坐标」在浏览器里可验证的那一面。
 */
function buildAdvanced(app: App): void {
  frame(app, 10);
  const a = must(app.page.add(freePoint(0, 0)));
  const b = must(app.page.add(freePoint(4, 0)));
  const c = must(app.page.add(freePoint(0, 3)));
  const p = must(app.page.add(freePoint(1, 0)));
  const d = must(app.page.add(freePoint(4, 4)));
  const cc = must(app.page.add(bare(ObjType.CIRCUMCIRCLE), [a, b, c]));
  const on = must(app.page.add({ type: ObjType.POINT_ON_PATH, value: { t: 0 } } as Params, [cc]));
  const c1 = must(app.page.add(bare(ObjType.CIRCLE_CP), [a, b]));
  const c2 = must(app.page.add(bare(ObjType.CIRCLE_CP), [c, d]));

  must(app.page.add(bare(ObjType.CENTROID), [a, b, c]));
  must(app.page.add(bare(ObjType.EXCENTER), [a, b, c]));
  must(app.page.add(bare(ObjType.GERGONNE_POINT), [a, b, c]));
  must(app.page.add(bare(ObjType.NAGEL_POINT), [a, b, c]));
  must(app.page.add(bare(ObjType.HARMONIC_CONJUGATE), [a, b, p]));
  must(app.page.add(bare(ObjType.INVERSE_POINT), [a, b, d]));
  must(app.page.add(bare(ObjType.SPIRAL_CENTER), [a, b, c, d]));
  must(app.page.add(bare(ObjType.INCIRCLE), [a, b, c]));
  must(app.page.add(bare(ObjType.NINE_POINT_CIRCLE), [a, b, c]));
  must(app.page.add(bare(ObjType.EULER_LINE), [a, b, c]));
  must(app.page.add(bare(ObjType.SIMSON_LINE), [a, b, c, on]));
  must(app.page.add(bare(ObjType.RADICAL_AXIS), [c1, c2]));
  must(app.page.add(bare(ObjType.POLAR_LINE), [c1, d]));
  // M8b：旁切圆（A 对）与两个 Brocard 点，都挂在 A/B/C 上，拖动 B 后一起重算
  must(app.page.add(bare(ObjType.EXCIRCLE), [a, b, c]));
  must(app.page.add(bare(ObjType.BROCARD_FIRST), [a, b, c]));
  must(app.page.add(bare(ObjType.BROCARD_SECOND), [a, b, c]));
  // 外接圆 cc 本身就是十四个里的一个，不必再复制一件
}

export type ScenarioStep = (app: App) => void;

export interface Scenario {
  readonly name: string;
  readonly build: (app: App) => void;
  readonly steps: readonly ScenarioStep[];
}

export const SCENARIOS: ReadonlyMap<string, Scenario> = new Map<string, Scenario>([
  [
    'medial',
    {
      name: 'medial',
      build: (app) => {
        frame(app);
        buildMedial(app);
      },
      steps: [
        // 1：顶点 A 拖到 (2,3)。中点走一半，中位三角形跟着变形——这一段全程是真实 pointer 事件
        (app) => {
          app.setToolById('select');
          app.dragWorld(P(0, 0), P(2, 3));
        }
      ]
    }
  ],
  [
    'circles',
    {
      name: 'circles',
      build: (app) => {
        // 24 个单位：整组拖动把第二个圆推到 x=16（半径点 19），相机看不全的话图层计数会跟着裁剪变
        frame(app, 24);
        buildCircles(app);
      },
      steps: [
        // 1：整组平移 +8（先点圆心、再 Shift 点半径点，然后拖圆心）→ 两圆相离 → 交点降级
        (app) => {
          app.setToolById('select');
          app.tapWorld(P(4, 0));
          app.tapWorld(P(7, 0), true);
          app.dragWorld(P(4, 0), P(12, 0));
        },
        // 2：再拉开一截。降级对象的位置必须**不再改变**——这就是 3.3 的「冻结」可观察的那一面
        (app) => {
          app.dragWorld(P(12, 0), P(16, 0));
        },
        // 3：拖回原位。交点必须逐位恢复到最初那一组坐标（3.3 的「恢复精确」）
        (app) => {
          app.dragWorld(P(16, 0), P(4, 0));
        }
      ]
    }
  ],
  [
    'animate',
    {
      name: 'animate',
      build: buildAnimate,
      steps: [
        // 1：点工具落在线段上那一下 → `POINT_ON_PATH`，t = 6/8 = 0.75（2.1 的「对象上的点」是浏览器里驱动量的唯一入口）
        (app) => {
          app.setToolById('point');
          app.tapWorld(P(6, 0));
        },
        // 2：报名（面板上那一行的动作）+ 单次时长配成 1 秒 + 播放 + 走 0.25 秒 ⇒ 相位 0.25 ⇒ 点滑到 x=2
        (app) => {
          const spot = driverId(app);
          app.run({ kind: 'object', op: 'animation', ids: [spot], on: true });
          app.run({ kind: 'anim', op: 'duration', id: spot, value: 1 });
          app.run({ kind: 'anim', op: 'play' });
          app.stepAnim(0.25);
        },
        // 3：暂停。「停下来留在原地」之后时钟一格都不写，这一步留给验收装置在真帧之间重读同一个数
        (app) => {
          app.run({ kind: 'anim', op: 'pause' });
        },
        // 4：再播（不重拍基线、时钟不归零）走一格，然后停止 ⇒ 装回的必须是那一下点击的 0.75
        (app) => {
          app.run({ kind: 'anim', op: 'play' });
          app.stepAnim(0.125);
          app.run({ kind: 'anim', op: 'stop' });
        },
        // 5：从头播、走 0.25 秒、「记录当前状态」把这一帧写进文档，并且**接着放**（它不是暂停的别名，#118）
        (app) => {
          app.run({ kind: 'anim', op: 'play' });
          app.stepAnim(0.25);
          app.run({ kind: 'anim', op: 'record' });
        },
        // 6：先停、再撤掉那一笔 ⇒ 驱动量回到「记录之前」那个数（0.75），而不是留在被记录的中间帧上
        (app) => {
          app.run({ kind: 'anim', op: 'stop' });
          app.run({ kind: 'history', op: 'undo' });
        },
        // 7：改成「一次」放到头 ⇒ 自己停，画面交还文档（那句说明由外壳的 `tickAnim` 说出来）
        (app) => {
          app.run({ kind: 'anim', op: 'loop', id: driverId(app), value: 'once' });
          app.run({ kind: 'anim', op: 'play' });
          app.stepAnim(1.2);
        },
        // 8：还在放的时候拖端点 A ⇒ 先装回再改文档，驱动量随后跟着新线段走（3.3 的实时更新照旧）
        (app) => {
          app.run({ kind: 'anim', op: 'play' });
          app.stepAnim(0.25);
          app.setToolById('select');
          app.dragWorld(P(0, 0), P(0, 2));
        },
        // 9：把时长配成 2 秒。这一格属会话，不进文件（#116）
        (app) => {
          app.run({ kind: 'anim', op: 'duration', id: driverId(app), value: 2 });
        },
        // 10：换一页再换回来 ⇒ 会话那本账跟着页翻过去了（id 是页内的，同号在另一页是另一个对象，#117），
        //     而「谁报名」在文档里，回来还在
        (app) => {
          app.run({ kind: 'page', op: 'new' });
          app.run({ kind: 'page', op: 'prev' });
        },
        // 11：播 1.5 秒（几十帧）之后 Ctrl+Z ⇒ 撤掉的必须是用户自己那一步（第 10 步的「新建页面」），
        //     而不是某一帧：那几十帧没占栈，清单少一格，而第 8 步那下拖动还原样压在栈里（禁止事项 3）
        (app) => {
          app.run({ kind: 'anim', op: 'play' });
          app.stepAnim(1.5);
          app.run({ kind: 'history', op: 'undo' });
        },
        // 12：再撤一步才轮到那下拖动：A 回到 (0,0)。两笔用户步骤各占一格，中间那些帧一格都没占
        (app) => {
          app.run({ kind: 'history', op: 'undo' });
        }
      ]
    }
  ],
  [
    'advanced',
    {
      name: 'advanced',
      build: buildAdvanced,
      steps: [
        // 1：顶点 B 从 (4,0) 拖到 (5,0)。十四个构造全挂在 A/B/C（或它们的派生圆）上，必须一起重算；
        // 西姆松线的 P 附着在外接圆上，会跟着圆走，所以拖动后 Simson 前提仍成立
        (app) => {
          app.setToolById('select');
          app.dragWorld(P(4, 0), P(5, 0));
        }
      ]
    }
  ],
  [
    'triangle',
    {
      name: 'triangle',
      build: buildTriangle,
      steps: [
        // 1：顶点 B 从 (4,0) 拖到 (5,0)。六个专业构造全部挂在 A/B/C 上，必须一起重算。
        // 选 B 不选 A，是因为直角三角形的垂心恰好与 A 重合，命中测试会在同一点上挑到不可拖动的派生点
        (app) => {
          app.setToolById('select');
          app.dragWorld(P(4, 0), P(5, 0));
        }
      ]
    }
  ],
  [
    'cut-angle',
    {
      name: 'cut-angle',
      build: (app) => {
        frame(app, 10);
        buildCutAngle(app);
      },
      steps: [
        // 1：把来源线段 BC 的端点 C 从 (4,1) 拖到 (5,1) → 长度 3 变 4，截取点 D 从 (3,0) 跟到 (4,0)
        (app) => {
          app.setToolById('select');
          app.dragWorld(P(4, 1), P(5, 1));
        }
      ]
    }
  ],
  [
    'divide',
    {
      name: 'divide',
      build: (app) => {
        frame(app, 10);
        buildDivide(app);
      },
      steps: [
        // 1：把线段右端从 (4,0) 拖到 (8,0)：长度 8 → 12，三等分点从 ±4/3 跟到 0 / 4
        (app) => {
          app.setToolById('select');
          app.dragWorld(P(4, 0), P(8, 0));
        }
      ]
    }
  ],
  [
    'aggregate',
    {
      name: 'aggregate',
      build: buildAggregate,
      steps: []
    }
  ]
]);

function must(r: { id: number; ok: boolean }): number {
  if (!r.ok) throw new Error('装配场景失败：内核拒绝了一个对象');
  return r.id;
}
