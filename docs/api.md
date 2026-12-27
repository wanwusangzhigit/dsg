# 代码作图 API

本站导出一个稳定的 ES 模块 `/api.js`，可以在同源页面或浏览器控制台里**用代码作图**：建点、连线、画圆、作交点与轨迹，也能把 SVG 作为图片插入画布。代码创建的对象与手画的对象完全一样——可选中、可拖动、可撤销、随 `.dsg` 保存、随 SVG / PNG 导出。

- 入口模块：`https://dsg-pro.pages.dev/api.js`（本地开发：`http://127.0.0.1:5173/api.js`）
- 全局对象：`window.sketchpad`（方法与模块导出一致）
- 浏览器用法要求调用发生在**本站编辑器页面**内：第三方页面单独 `import` 会抛「没有找到画板」。
- 不打开网页也能作图：Node / VS Code 里用 `createSketch()`，见 [在 Node / VS Code 中作图](#在-node--vs-code-中作图)。

## 目录

- [快速开始](#快速开始)
- [在 Node / VS Code 中作图](#在-node--vs-code-中作图)
- [坐标与单位](#坐标与单位)
- [通用约定](#通用约定)
- [函数参考](#函数参考)
- [轨迹](#轨迹)
- [组合示例](#组合示例)
- [currentApp()](#currentapp)
- [限制与常见问题](#限制与常见问题)

## 快速开始

```html
<script type="module">
  import { point, segment, circle } from '/api.js';

  const A = point(0, 0);        // 自由点，返回对象 id
  const B = point(4, 0);
  const C = point(0, 3);

  segment(A, B);                // 线段 AB
  segment(B, C);
  segment(C, A);
  circle(A, B);                 // 以 A 为圆心、过 B 的圆
</script>
```

控制台里可以直接用全局对象，无需 import：

```js
const A = sketchpad.point(0, 0);
const B = sketchpad.point(4, 0);
sketchpad.segment(A, B);
sketchpad.geometryOf(B);       // { kind: 'point', p: { x: 4, y: 0 } }
```

每次调用都会立刻重绘画布，并往撤销栈压入一条记录（`Ctrl+Z` 可撤）。

## 在 Node / VS Code 中作图

不需要打开网页：`createSketch()` 在 Node 里建一个无界面的画板，函数名与浏览器一一对应，导出走同一条渲染链。

### 安装

```bash
npm install dsgpad
```

在仓库里开发时先 `npm ci && npm run build:pkg`，再从 `./dist/index.js` 引入。

### 最小脚本（triangle.mjs）

```js
import { writeFileSync } from 'node:fs';
import { createSketch } from 'dsgpad';

const s = createSketch({ width: 800, height: 600 });

const A = s.point(0, 0);
const B = s.point(4, 0);
const C = s.point(0, 3);

s.segment(A, B); s.segment(B, C); s.segment(C, A);

const M = s.midpoint(A, B);
s.circle(M, A);

writeFileSync('triangle.svg', s.svg());       // SVG 文本
writeFileSync('triangle.dsg', s.bytes());     // 普通 .dsg 文档
```

```bash
node triangle.mjs
```

### 导出 PNG

```js
import { readFileSync, writeFileSync } from 'node:fs';
import { renderPng } from 'dsgpad/png';

writeFileSync('triangle.png', renderPng(readFileSync('triangle.dsg'), { scale: 2 }));
```

`dsgpad/png` 依赖可选原生包 `@napi-rs/canvas`；只画 SVG / `.dsg` 时不需要它。

### 在 VS Code 里

- 包带 `.d.ts`，`import { createSketch } from 'dsgpad'` 直接有补全与类型检查。
- `.mjs` 用 `node triangle.mjs`；TypeScript 用 `tsx triangle.ts`（或 `node --experimental-strip-types`）。
- 想边写边看：每次运行写出 `triangle.svg`，用 VS Code 的 SVG 预览打开；也可以在 `package.json` 里加 `"draw": "node triangle.mjs"`。
- `s.document` 是底层文档，页数、样式、多页操作都从那里进。

### 与浏览器 API 的差别

| 项 | 浏览器 `/api.js` | Node `createSketch()` |
| --- | --- | --- |
| 入口 | `import … from '/api.js'` 或 `sketchpad.*` | `createSketch()` 返回同一组函数 |
| 撤销 | 有（每次构造一条记录） | 无（脚本里没有撤销） |
| 导出 | 画布导出 / `currentApp()` | `svg()`、`bytes()`、`renderPng()` |
| 坐标 | 当前页的世界坐标 | 新建文档的世界坐标 |

其余完全一致：父项要求、中文错误文案、轨迹语义、几何求值都是同一套实现。

## 坐标与单位

- 所有坐标都是**世界坐标**，单位与画布一致（不是屏幕像素，也不随缩放变化）。
- 画布原点由当前页的视图决定；`point(0, 0)` 是视图原点所在的世界位置。默认视图下向上为 +y。
- 长度参数（如轨迹采样区间）也是世界单位；无单位后缀。
- 需要在屏幕上定位时，可用 `currentApp().page.viewport` 换算（见 [currentApp()](#currentapp)）。

## 通用约定

### 返回值

| 函数类别 | 返回 |
| --- | --- |
| 构造类（`point` / `segment` / `circle` / `midpoint` / `intersection` / `locus` …） | 新对象的 `number` id |
| `geometryOf(id)` | 当前几何对象，或 `null` |
| `remove(id)` / 其它 | `void` |

父项一律用 **id** 引用；id 在文档内自增、永不复用。

### 错误

所有失败都抛 `Error`，消息是可读的中文，形如：

```text
作图：线段端点需要点，但 #8 是直线
作图：轨迹的驱动点必须是「对象上的点」（先用点工具在路径上作点），自由点没有可采样的参数
作图：交点没有作成，内核拒绝了这次构造（invalid_input：{"why":"no_intersection"}）
```

失败时**文档保持原样**：不会留下半个对象，也不会多一条撤销记录。

### 撤销、保存与导出

- 每次构造/删除都通过外壳的 `commit` 落账，因此 `Ctrl+Z` 与「编辑 › 撤销」照常可用。
- 对象是普通文档对象，`文件 › 保存` 会把它们写进 `.dsg`；重新打开后依赖关系仍然有效。
- 导出 SVG / PNG 与手画对象同一条渲染链，不需要额外登记。

## 函数参考

### 点与线

| 函数 | 说明 | 父项要求 |
| --- | --- | --- |
| `point(x, y)` | 自由点 | — |
| `pointOnPath(path, t = 0.5)` | 路径上的点（可沿路径拖动），`t` 是归一化位置 | 一条路径（线段/射线/直线/圆/弧） |
| `segment(a, b)` | 线段 | 两个点 |
| `ray(a, b)` | 射线：起点 `a`，过 `b` | 两个点 |
| `line(a, b)` | 直线：过 `a`、`b` | 两个点 |
| `vector(a, b)` | 向量：从 `a` 到 `b` | 两个点 |

```js
const A = point(0, 0);
const B = point(4, 0);
segment(A, B);
ray(A, B);
line(A, B);
vector(A, B);

// 在线段上作点：t = 0 起点、1 终点
const P = pointOnPath(segment(A, B), 0.3);
```

### 圆

| 函数 | 说明 | 父项要求 |
| --- | --- | --- |
| `circle(center, through)` | 圆心 + 圆上一点 | 两个点 |
| `circleWithRadius(center, radiusSource)` | 圆心 + 半径来源 | 圆心是点；半径来源可以是点、参数或长度度量 |

```js
const O = point(0, 0);
const P = point(2, 0);
circle(O, P);                 // 半径 = |OP| = 2
circleWithRadius(O, P);       // 半径由 P 的位置给出（拖动 P 改变半径）
```

### 构造

| 函数 | 说明 | 父项要求 |
| --- | --- | --- |
| `midpoint(a, b)` | 中点 | 两个点 |
| `intersection(a, b, branch = 0)` | 交点；`branch` 是第几个解（0 起） | 两条路径（线段/射线/直线/圆/弧） |
| `perpendicular(at, of)` | 过 `at` 作 `of` 的垂线 | 点 + 线（线段/射线/直线） |
| `perpendicularFoot(at, of)` | 垂足（点） | 点 + 线 |
| `parallel(at, of)` | 过 `at` 作 `of` 的平行线 | 点 + 线 |
| `polygon(...vertices)` | 多边形（≥ 3 个顶点，按顺序闭合） | 多个点 |
| `text(x, y, content)` | 文字（世界坐标锚点） | — |

```js
const A = point(0, 0);
const B = point(4, 0);
const C = point(0, 3);

const M = midpoint(A, B);
const h = perpendicular(C, segment(A, B));
const foot = perpendicularFoot(C, segment(A, B));
const tri = polygon(A, B, C);          // 三角形
text(1, 1, '△ABC');
```

交点顺序：`intersection` 的 `branch` 从 0 开始，指内核给出的第几个解。两圆相交时通常是 0 / 1；无解时抛 `invalid_input`。

### 轨迹

```ts
locus(driver: number, traced: number, options?: {
  sampleCount?: number;   // 采样段数，默认 128，须为 ≥ 1 的整数
  tMin?: number | null;   // 取样起点；null/不传 = 宿主路径定义域起点
  tMax?: number | null;   // 取样终点；null/不传 = 宿主路径定义域终点
}): number
```

- `driver` 必须是 **「对象上的点」**（`POINT_ON_PATH`）：用 `pointOnPath` 作出来，或先点工具在路径上点一下。
- `traced` 必须**依赖** `driver`，且求值结果是点或圆（点的轨迹、圆族的并集边界）。
- 无界宿主（射线/直线）没有自然区间，必须显式给 `tMin`/`tMax`，否则内核报 `locus_domain_unbounded`。

## 轨迹

经典用法：驱动点 `P` 在路径上运动，追踪由它构造出来的 `M`。

```js
const A = point(0, 0);
const B = point(4, 0);
const seg = segment(A, B);

const P = pointOnPath(seg, 0.3);   // 沿 AB 可拖动的点
const M = midpoint(P, A);          // 依赖 P 的点

locus(P, M, { sampleCount: 200 }); // M 的轨迹
```

`P` 在画布上拖动时，轨迹会实时重算；属性面板里可以随时改采样段数与取样区间。

## 组合示例

### 三角形与外接圆

```js
const A = point(-2, -1);
const B = point(3, -1);
const C = point(0, 3);

segment(A, B); segment(B, C); segment(C, A);

// 外接圆：两条中垂线的交点作圆心，再以它为圆心过 A 作圆
const mAB = midpoint(A, B);
const mBC = midpoint(B, C);
const pAB = perpendicular(mAB, segment(A, B));
const pBC = perpendicular(mBC, segment(B, C));
const O = intersection(pAB, pBC);
circle(O, A);
```

拖动 `A` / `B` / `C`，外接圆会实时跟随——与手画的构造没有区别。

### 插入 SVG 图片

```js
import { insertSvg } from '/api.js';

await insertSvg(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50">' +
    '<rect width="100" height="50" fill="#4a90d9"/></svg>',
  { x: 0, y: 0, width: 4 }
);
```

`x/y` 是图片中心的世界坐标；只给 `width` 或 `height` 时按 `viewBox` 保持比例。图片同样是文档对象，可选中、可保存。

## currentApp()

`currentApp()` 返回当前画板实例，用于读取文档或导出：

```js
const app = currentApp();

app.page.items();                  // 当前页的对象列表（id / 类型 / 几何）
app.page.scene.geometryOf(id);     // 与 geometryOf(id) 等价
app.presentationSvg();             // 当前画面的 SVG 字符串（无选择框与悬停标记）
app.refresh();                     // 需要时手动同步一次
```

`geometryOf(id)` 的返回形状随对象类型变化（`point` / `segment` / `circle` / `locus` …），字段定义见 [FORMAT.md](../FORMAT.md) 与 `src/core/geometry/geometry.ts`。

## 限制与常见问题

**浏览器模块必须在编辑器页面里调用。**
`/api.js` 不自己起画板，只从 `window.sketchpad` 取当前实例；在第三方页面 import 会抛「没有找到画板」。
要在任意 Node 脚本 / VS Code 里作图，用 `createSketch()`（见上文），它自己建文档，不依赖页面。

**父项必须存在且当前有效。**
删除的对象、退化（如两圆相离导致无交点）的对象不能作父项，API 会报「不在当前页」或「当前无效」。

**驱动点不能是自由点。**
轨迹需要可采样的路径参数 `t`，只有「对象上的点」有；自由点没有。

**代码构造的对象能不能再被代码引用？**
可以。所有构造都返回 id，直接把这个 id 传给下一个函数即可；删除父项会级联删除依赖它的孩子。

**缩放会影响坐标吗？**
不会。坐标是世界坐标；缩放只改变世界到屏幕的映射。用 `point(0, 0)` 建的点在缩放后仍是同一个世界位置。

**一次调用画多少东西？**
一个函数建一个对象。批量作图写成多个调用即可；每次调用各占一条撤销记录（`Ctrl+Z` 逐步回退）。

**与手画对象混用有问题吗？**
没有。代码对象与手画对象共用同一套求值、样式、选择与保存链路，可以互为父项。
