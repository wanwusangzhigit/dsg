# 几何画板（重制版）

一个在浏览器里运行的动态几何环境：点、线、圆都是可拖动的真实构造，拖动任意自由点，依赖它的图形会实时重算。项目同时提供 Node 侧的 `.dsg` 渲染出口，可把同一份文档导出为 SVG / PNG。

## 功能概览

- **动态几何**：自由点、线段、射线、直线、圆、圆弧、多边形、交点、中点、垂足、切线、极线、根轴等构造对象。
- **真实拖动**：拖动顶点后，外接圆、圆心、交点等依赖对象同步更新。
- **度量与变换**：长度、角度、面积、坐标、斜率、计算器；平移、旋转、缩放、对称、反演等。
- **演示模式**：全屏演示、白板笔批注、激光笔。
- **新手教学**：在真实画布上分步引导，完成任务才进入下一步。
- **条件作图**：输入若干几何条件，自动生成满足条件的图形（详见下文）。
- **导入导出**：`.dsg` 文档、SVG、PNG；Node API 与命令行渲染。

## 快速开始

要求 Node.js >= 20。

```bash
npm install
npm run dev:web
# 打开 http://127.0.0.1:5173/web/index.html
```

常用脚本：

```bash
npm run typecheck        # 主工程类型检查
npm run typecheck:web    # Web 外壳类型检查
npm run test:quick       # 单元测试（跳过 fuzz）
npm run test             # 全量测试
npm run build:pkg        # dist/：Node 包与类型声明
npm run build:web        # dist-web/：可部署的静态站点
```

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

## CI

GitHub Actions 工作流见 [.github/workflows/ci.yml](.github/workflows/ci.yml)，在 `push` / `pull_request` 到 `master` 以及手动触发时运行：

| Job | 内容 | 产物 |
| --- | --- | --- |
| `web` | 类型检查、单元测试、`build:web` | `dsg-web-dist.tar.gz`（`dist-web/` 静态站点） |
| `desktop` | Linux Electron 打包、Xvfb 冒烟验证 | `dsg-desktop-linux-x64.tar.gz` + SHA256 |
| `desktop-win` | 交叉下载 Windows Electron、打包 | `dsg-desktop-win-x64.zip` + SHA256 |

本地也可以直接产出：

```bash
npm run pack:desktop       # dist-desktop/（Linux x64）
npm run pack:desktop:win   # dist-desktop-win/（Windows x64）
```

Linux 包用 `pack.mjs` 复用本机 Electron 发行版；Windows 包用 `pack-win.mjs` 通过 `@electron/get` 下载 `electron-v*-win32-x64.zip` 后套壳，不需要 Wine。macOS 打包尚未实现。所有 CI 产物保留 14 天，可在 Actions 运行详情页下载；Windows 包目前未做代码签名，首次运行可能触发 SmartScreen 提示。

## 部署到静态托管

先构建静态站点：

```bash
npm run build:web
```

产物在 `dist-web/`，可部署到任意静态托管。以 Cloudflare Pages 为例：

```bash
export CLOUDFLARE_ACCOUNT_ID=...
export CLOUDFLARE_API_TOKEN=...
npx wrangler pages deploy dist-web --project-name <project-name> --branch main
```

凭据只通过环境变量传入，不要写进仓库。`dist-web/` 构建会给模块和样式 URL 加构建版本号，避免静态资源缓存导致「HTML 已更新、JS 还是旧的」。

## 目录结构

```text
src/
  core/         几何内核：对象、求值、路径、交点、序列化
  document/     页面与文档状态
  command/      命令、撤销栈、拖拽
  interaction/  工具与状态机
  render/       Canvas / SVG 渲染
  ui/           工具栏、菜单、属性面板
  shell/        浏览器外壳、欢迎页、条件作图、教程
  io/           .dsg 读写
web/            页面入口、样式、KaTeX 资源
desktop/        Electron 外壳
test/           单元 / 集成 / 渲染测试
tools/          开发服务器、静态构建、截图工具
bin/            dsg-render 命令行
examples/       示例文档与脚本
```

更多设计细节见 [ARCHITECTURE.md](ARCHITECTURE.md)、[FORMAT.md](FORMAT.md)、[LAYOUT.md](LAYOUT.md)。

## 测试

```bash
npm run typecheck
npm run typecheck:web
npm run test:quick
```

测试覆盖几何内核、命令与撤销、`.dsg` 读写、渲染、UI 规则以及条件作图生成器。

## 安全说明

- 仓库不包含任何 API Token、账号 ID、私钥或本地部署状态。
- `.env`、`*.pem`、`*.key`、`.wrangler/` 等已在 `.gitignore` 中排除。
- 部署凭据请使用 CI 的加密变量或本地环境变量，不要提交到 Git。
