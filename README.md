# 几何画板（重制版）

[![CI](https://github.com/wanwusangzhigit/dsg/actions/workflows/ci.yml/badge.svg)](https://github.com/wanwusangzhigit/dsg/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-informational)](https://nodejs.org)
[![License](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)
[![在线体验](https://img.shields.io/badge/demo-dsg--pro.pages.dev-4a90d9)](https://dsg-pro.pages.dev)

一个在浏览器里运行的动态几何环境：点、线、圆都是**可拖动的真实构造**，拖动任意自由点，依赖它的图形会实时重算。同一份文档也能在 Node 侧渲染为 SVG / PNG，并打包成 Electron 桌面应用。

> [在线体验](https://dsg-pro.pages.dev) · [作图样例](https://dsg-pro.pages.dev/examples/) · [快速开始](#快速开始) · [代码 API](#代码-api用代码作图)

## 特性

| 方向 | 能力 |
| --- | --- |
| 几何内核 | 点、线段、射线、直线、圆、圆弧、多边形；交点、中点、垂足、切线、极线、根轴；三角形心、反演、螺旋相似等专业构造 |
| 度量与变换 | 长度、角度、面积、坐标、斜率、计算器；平移、旋转、缩放、对称、反演 |
| 动态构造 | 依赖图驱动求值：拖动后外接圆、交点、中位线等依赖对象同步更新；退化时降级而不是崩溃 |
| 作图工具 | 选择 / 点 / 线 / 圆 / 多边形 / 文字 / 度量 / 变换 / 笔迹；吸附、框选、快捷键、右键菜单；用着工具时可点右侧对象列表代替在画布上点选 |
| 演示 | 全屏演示、白板笔批注与橡皮、激光笔；桌面端支持多显示器投影镜像 |
| 教学与题目 | 新手教学分步引导；条件作图自动求解；内置作图样例，打开即可拖动验证 |
| 文档 | `.dsg` 文档读写、多页、撤销重做、未保存缓存、导入导出 SVG / PNG / PDF |
| 扩展 | 浏览器内 `/api.js` 代码作图（点 / 线 / 圆 / 交点 / 轨迹 / 插入 SVG）；Node 渲染 API 与 `dsg-render` 命令行 |

## 快速开始

要求 Node.js >= 20。

```bash
npm ci
npm run dev:web
# 打开 http://127.0.0.1:5173/web/index.html
```

常用脚本：

| 命令 | 作用 |
| --- | --- |
| `npm run dev:web` | 本地开发服务器（仅监听 127.0.0.1） |
| `npm run typecheck` / `typecheck:web` | 内核 / Web 外壳类型检查 |
| `npm run test:quick` | 单元测试（跳过 fuzz） |
| `npm run test` | 全量测试 |
| `npm run build:pkg` | `dist/`：Node 包与类型声明 |
| `npm run build:web` | `dist-web/`：可部署的静态站点 |
| `npm run verify:web` | 无头浏览器验收（需本机 Chrome） |

## 作图样例

首页「作图样例」板块与 `/examples` 页面共用同一批样例。每条样例都只用文档层公开的 `Page.add` 装配，打开后就是一份普通文档，可以继续拖点、撤销、另存。

- 三圆根轴共点
- 两圆的四条公切线
- 三圆的内 Soddy 圆（外心动态构造，拖动后仍精确相切）
- 圆是两条函数曲线（坐标法）
- 过圆外一点作切线
- 圆与直线相切

## 代码 API：用代码作图

站点导出一个稳定的 ES 模块 `/api.js`：可以在同源页面或浏览器控制台里直接作图（点、线、圆、交点、轨迹），也能把 SVG 作为图片插入画布。完整参考见 [docs/api.md](docs/api.md)。

```js
import { point, pointOnPath, segment, midpoint, locus } from '/api.js';

const A = point(0, 0);
const B = point(4, 0);
const P = pointOnPath(segment(A, B), 0.3);
const M = midpoint(P, A);

locus(P, M, { sampleCount: 200 });   // M 随 P 运动的轨迹
```

每次调用返回对象 id，父项按 id 引用；代码创建的对象与手画的完全一样，可选中、可拖动、可撤销、随 `.dsg` 保存。控制台里也可以直接用 `sketchpad.point(...)` 等全局方法。

不打开网页也能作图：Node / VS Code 里用 `createSketch()`，同一套函数名，导出 SVG / PNG / `.dsg`：

```js
import { writeFileSync } from 'node:fs';
import { createSketch } from 'dsgpad';

const s = createSketch({ width: 800, height: 600 });
const A = s.point(0, 0);
const B = s.point(4, 0);
s.segment(A, B);
writeFileSync('ab.svg', s.svg());
```

### 插入 SVG

```js
import { insertSvg, currentApp } from '/api.js';

const id = await insertSvg(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50">' +
    '<rect width="100" height="50" fill="#4a90d9"/></svg>',
  { x: 0, y: 0, width: 4 }
);
console.log(currentApp().page.scene.geometryOf(id)?.kind); // image
```

`insertSvg(svg, options?)` 的参数：

| 字段 | 含义 |
| --- | --- |
| `x` / `y` | 图片中心的世界坐标；缺省为当前视口中心 |
| `width` / `height` | 世界长度；只给一边时按 SVG `viewBox` 比例补另一边，都不给时宽 4 |

返回新对象 id 的 `Promise`。浏览器控制台里也可以直接 `await sketchpad.insertSvg(svg, { width: 3 })`。

该模块依赖页面上的画板实例，因此只在**本站页面**内有效；在第三方页面单独 import 会提示找不到画板。完整说明见 [docs/api.md](docs/api.md)。

## 条件作图

首页「开始」区点击 **新建作图题目**，逐条添加条件后点「生成图形」。对象命名约定：

- 点用大写字母：`A`、`B`、`C`；
- 圆用小写字母：`a`、`b`；
- 线段写成两个端点：`AB`；
- 角写成三个点：`ABC`（中间点是顶点）。

支持的条件：

| 分类 | 条件 |
| --- | --- |
| 圆与圆 | 相切（内切 / 外切）、相交、相离 |
| 线段 | 等长、定长、平行、垂直、中点 |
| 点与路径 | 点在线段上、点在直线上、点在圆上、点在三角形内 |
| 圆与角 | 四点共圆、正三角形、两角相等、定角 |

生成策略是混合的：

- **动态约束**：中点、共线、点在路径上、共圆、等长、平行、垂直、等角等会直接固化成构造关系，拖动后仍然成立。
- **数值示例**：圆相切 / 相交 / 相离、定长、定角等没有现成尺规构造器的条件，由数值求解器生成一组满足条件的图形；拖动后可能变化，状态栏会明确提示。
- 动态方案遇到退化或条件冲突时，会自动退回全数值方案；仍失败会提示检查矛盾条件，不会留下半成品。

### 经典示例：正三角形内一点

条件：

1. `△ABC` 是正三角形；
2. `PA = 3`；
3. `PB = 4`；
4. `PC = 5`；
5. `P` 在 `△ABC` 内。

在浮层里点「载入示例：正三角形内一点」即可一次填好。生成结果满足 `∠APB ≈ 150°`。

示例文件：

- [examples/正三角形内一点.svg](examples/正三角形内一点.svg)
- [examples/正三角形内一点.dsg](examples/正三角形内一点.dsg)

## Node 渲染 API

```js
import { renderSvg, renderFrame, loadDocument } from 'dsg-sketchpad';

const svg = renderSvg(gsbBytes);
const frame = renderFrame(gsbBytes, { width: 1200 });
```

```js
import { renderPng } from 'dsg-sketchpad/png';

const png = renderPng(gsbBytes, { scale: 2 });
```

命令行：

```bash
npx dsg-render demo.dsg                 # → demo.svg
npx dsg-render demo.dsg -f png -s 2     # → demo.png（两倍分辨率）
cat demo.dsg | npx dsg-render - --width 1200 -o - > demo.svg
```

完整选项见 `npx dsg-render --help`。

## 桌面端与多显示器演示

```bash
npm run dev:desktop        # 开发模式启动 Electron
npm run pack:desktop       # dist-desktop/（Linux x64）
npm run pack:desktop:win   # dist-desktop-win/（Windows x64）
```

多显示器：

1. `演示 → 演示显示器` 选择投影所在显示器（默认「自动（另一块屏）」）。
2. 按 `F5` 或菜单「进入 / 退出演示」：**编辑窗口留在原显示器继续可编辑**，目标显示器另开一个全屏演示窗口。
3. 演示窗口是当前画布的实时镜像：编辑、拖点、翻页、缩放都会同步过去；选择框、悬停、构造预览不会出现在投影上。
4. 在演示窗口按 `Esc` / `F5` 只关闭演示窗口，编辑窗口不受影响。只有一块显示器时，演示窗口会暂时盖住编辑窗口。

## 部署到静态托管

```bash
npm run build:web
```

产物在 `dist-web/`，可部署到任意静态托管。以 Cloudflare Pages 为例：

```bash
export CLOUDFLARE_ACCOUNT_ID=...
export CLOUDFLARE_API_TOKEN=...
npx wrangler pages deploy dist-web --project-name <project-name> --branch main
```

凭据只通过环境变量传入，不要写进仓库。构建会给模块和样式 URL 加版本号，避免静态资源缓存导致「HTML 已更新、JS 还是旧的」。

## 项目结构

```text
src/
  core/         几何内核：对象、求值、路径、交点、序列化
  document/     页面与文档状态
  command/      命令、撤销栈、拖拽
  interaction/  工具与状态机
  render/       Canvas / SVG 渲染
  ui/           工具栏、菜单、属性面板
  shell/        浏览器外壳、欢迎页、样例、条件作图、代码 API
  io/           .dsg 读写
web/            页面入口、样式、KaTeX 资源
desktop/        Electron 外壳
test/           单元 / 集成 / 渲染测试
tools/          开发服务器、静态构建、截图工具
bin/            dsg-render 命令行
examples/       示例文档与脚本
```

设计细节见 [ARCHITECTURE.md](ARCHITECTURE.md)、[FORMAT.md](FORMAT.md)、[LAYOUT.md](LAYOUT.md)。

## 测试与 CI

```bash
npm run typecheck
npm run typecheck:web
npm run test:quick
```

测试覆盖几何内核、命令与撤销、`.dsg` 读写、渲染、UI 规则以及条件作图生成器。

GitHub Actions 工作流见 [.github/workflows/ci.yml](.github/workflows/ci.yml)，在 `push` / `pull_request` 到 `master` 以及手动触发时运行：

| Job | 内容 | 产物 |
| --- | --- | --- |
| `web` | 类型检查、单元测试、`build:web` | `dsg-web-dist.tar.gz`（`dist-web/` 静态站点） |
| `desktop` | Linux Electron 打包、Xvfb 冒烟验证 | `dsg-desktop-linux-x64.tar.gz` + SHA256 |
| `desktop-win` | 交叉下载 Windows Electron、打包 | `dsg-desktop-win-x64.zip` + SHA256 |

Linux 包复用本机 Electron 发行版；Windows 包通过 `@electron/get` 下载 `electron-v*-win32-x64.zip` 后套壳，不需要 Wine。macOS 打包尚未实现。CI 产物保留 14 天；Windows 包未做代码签名，首次运行可能触发 SmartScreen 提示。

## 安全说明

- 仓库不包含 API Token、账号 ID、私钥或本地部署状态，提交历史中也没有这类内容。
- `.env`、`*.pem`、`*.key`、`.wrangler/`、构建产物等已在 `.gitignore` 中排除。
- 部署凭据请使用 CI 的加密变量或本地环境变量，不要提交到 Git。

## 许可证

本项目以 **GNU Affero General Public License v3.0**（AGPL-3.0）发布，许可证全文见 [LICENSE](LICENSE)。

AGPL-3.0 与 GPL-3.0 的关键区别在第 13 条：如果修改后的程序通过网络向用户提供服务，也必须向这些用户提供对应的源代码。因此把本站（或它的修改版）部署成在线服务时，需要公开你实际运行的那份源码。
