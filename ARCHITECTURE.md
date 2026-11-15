# ARCHITECTURE.md — 几何画板（重制版）实现说明

> 本文档记录 `agents.md` 要求「实现前先给出决策」的开放问题（第 13 章）、当前的分层与数据结构、
> 以及实现中遇到规范未覆盖细节时的具体裁决（第 9 节）。
> 代码注释里出现的「ARCHITECTURE.md 第 6 / 7 节」指向本文对应编号小节，勿改动编号。
> 交付物另见：`FORMAT.md`（`.gsb` 格式的字节级定稿，M3 已落地，本文第 7 章的每个缺口都在那里给出字段）、
> `LAYOUT.md`（UI 布局决策与理由，M4-G-3 已产出：骨架、每条区带的取舍、数值总表、动效口径、
> 以及第 9 节那份「哪些字段今天改了不生效」的诚实清单）。

---

## 1. 里程碑与当前状态

| 里程碑 | 内容 | 状态 |
|---|---|---|
| **M1** | 几何内核：向量代数、求交、路径参数化、依赖图与拓扑求值、退化状态机、测试 | **已完成** |
| **M2** | 度量/计算/表达式引擎（RPN）、变换像对象、轨迹与迭代 | **已完成**：M2-A 度量与多边形、M2-B 仿射矩阵与变换像对象、M2-C 参数与表达式引擎（`CALCULATION`）、M2-D 虚拟求值通道 + `LOCUS` + `ITERATION` |
| M3 | `.gsb` 读写器 + `FORMAT.md` + 往返测试 + 损坏容错 | **已完成**：M3-A 字节原语 + CRC32 + chunk 框架、M3-B 当时 34 个类型的 payload 编解码（含第 7 章全部追加方案）、M3-C 文档级读写与容错恢复、M3-D 往返与损坏测试、M3-E `FORMAT.md` 定稿 |
| M4 | 渲染层、交互状态机、UI 布局 + `LAYOUT.md` | **已完成**：M4-A 视口变换、M4-B 命中测试与吸附、M4-C 显示列表与文本排版缓存、M4-D Canvas2D 执行器、M4-E 工具状态机与参数槽位、**M4-F 浏览器外壳与真实渲染验证**、**M4-G-1 UI 层数据模型（`src/ui/`，含 4.1 可达性搜索）**、**M4-G-2 外壳接线（`src/shell` 消费 `UiAction`，面板/菜单/对话框/状态栏/快捷键/演示模式全通）**、**M4-G-3 `LAYOUT.md` 定稿 + 面板的浏览器验收（30 条 → 62 条断言常驻，M5-A 之后 76 条、M5-B 之后 93 条、M5-C 之后 114 条、M5-D 141 条、M5-E1 161 条、M5-E2 172 条、M6 两处缺口后 174 条、M6 写出侧后 185 条、M6 桌面壳后 190 条、M7 专业构造后 196 条、M8 预设工具后 203 条、M8b 后 209 条、M10 后 219 条）** |
| M5 | 命令与撤销栈、多页面、剪贴板、动画播放器与迭代表、构造参数行、`defaultDecimals` 落进 `DOCS` | **已完成**：**M5-A 命令层与撤销栈 ✅**（`src/command/` 五个文件 + 68 条断言 + 浏览器里的 Ctrl+Z/Ctrl+Shift+Z，验收 9 落地）、**M5-B 多页面 ✅**（`src/document/document.ts` 容器 + `src/command/pages.ts` 清单命令 + 标签栏 + 五种页面操作 + 跨页撤销，新增 42 例（容器 28 / 清单命令 14）+ 外壳动作 10 例 + 浏览器 17 条，#102–#109）、M5-C 剪贴板 ✅（`src/document/fragment.ts` + 外壳四条 + 21 例碎片账 + 8 例动作账 + 浏览器 21 条，#110–#115）、M5-D 动画播放器 ✅（`src/document/animation.ts` 统一时钟 + 外壳的 rAF 泵与改文档前的装回 + 面板那一组与「动画…」对话框，内核 46 例 / 外壳动作 7 例 / 面板 5 例 / 菜单 2 例 + 浏览器 27 条（累计 141 条），#116–#118）、**M5-E1 新建参数 + 画布滑块 ✅**（`tools.ts` 那条空签名的 `freePoint` + `display.sliderOf` 的轨道几何 + 第七相 `dragSlider` + 面板四格 `op:'param'`，九处测试共 43 例（显示 7 / 状态机 10 / 工具表 4 / 页 5 / 内核 range 3 / 面板 3 / 动作 4 / 落地 3 / 记账 4）+ 浏览器 20 条（累计 **161** 条），#119、#120）、**M5-E2 构造参数行 / 迭代表 / `defaultDecimals` 落盘 ✅**（`numFieldsOf`/`withNumField` 一张字段表 + 面板数字行 + `{kind:'object',op:'iterationSource'}` + `Scene.replaceDefinition` 原子替换 + 「迭代表…」对话框 + `DOCS` 尾部追加 u8 并升 `version_minor` 到 1，node 侧 **1307 例**、浏览器 **172 条**，#121–#123） |
| M6 | Electron 桌面壳与打包、`.gsb` 读写入口、PNG/SVG 导出与打印、偏好换 userData 下的 json（`prefs_store.ts` 单文件收口，#86） | **进行中**：① 两处格式缺口已收（#124 / #125）；② 写出侧已闭环（#126）；③ **桌面壳与读入侧已闭环**（#127）：`desktop/` 独立子包（Electron 45.2.3 只住这里，主项目仍零运行时依赖）复用同一份 `tools/devserver.mjs`，`BrowserWindow` 加载同一份 `web/index.html`；`<input type="file">` 打开 `.gsb` → `read()` → `Document.fromGsb()` 重建文档，userData 下的 `prefs.json` 换掉 localStorage，2.17 的 PDF 走 `printToPDF`。`npm run verify:desktop` 在 X server 上真的启动 Electron 跑 **8/8** 冒烟断言；当时 `verify:web` **196/196**、node 侧 **1380 例**（M8b 后 209/209、1459 例）。**剩余**：打印的页面尺寸与边距、自动保存 / 崩溃恢复 / 最近文件、内置模板——这些要先裁决会话状态的住处；应用打包已用零构建依赖的 `desktop/pack.mjs` 闭环（#128），产物自身 8/8 |
| M7 | 专业构造模块：高级三角形几何族（陪位中线 / 陪位点 / 等角共轭点 / 垂心 / 内心 / 外心） | **已完成**（#129）：`core/geometry/triangle.ts` 六个纯公式 + 六个 `ObjType`（0x0006–0x000a、0x0023，只追加不改既有编号）+ 六条工具；`ObjType` 42→**48**、`EVALUATORS` 35→**41**、`ALL_TOOLS` 37→**43**、空 payload 类型 17→**23**。当时 node 侧 **1380 例**、浏览器 **196 条**、Electron 与打包产物各 **8/8**（M8b 后 1459 例 / 209 条） |
| M8 | 预设工具扩展：近代欧式几何 / 竞赛构型（14 个构造） | **已完成**（#130）：`core/geometry/advanced.ts` 十四个纯公式 + 十四个 `ObjType`（0x0014–0x001a / 0x0024–0x0027 / 0x0033–0x0035，只追加）+ 十四条工具；`ObjType` 48→**62**、`EVALUATORS` 41→**55**、`ALL_TOOLS` 43→**57**、空 payload 类型 23→**37**。当时 node 侧 **1436 例**、浏览器 **203 条**、Electron 与打包产物各 **8/8**（M8b 后 1459 例 / 209 条）。`agents.md` 2.10 的 `TOLS` 自定义工具库（用户录制 / 命名 / 图标 / 排序 / 导入导出）仍是独立待办，不在本轮 |
| M8b | 旁切圆与 Brocard 点（3 个构造） | **已完成**（#131）：`geometry/advanced.ts` 补 `excircle` / `brocardFirst` / `brocardSecond` 三个纯公式 + 三个 `ObjType`（0x001b / 0x001c / 0x0036，只追加）+ 三条工具；**旁切圆沿用 `EXCENTER` 的「parents[0] 是所对顶点」约定，轮换即得三个旁切圆，不占三个编号**。`ObjType` 62→**65**、`EVALUATORS` 55→**58**、`ALL_TOOLS` 57→**60**、空 payload 类型 37→**40**。node 侧 **1459 例**、浏览器 **209 条**、Electron 与打包产物各 **8/8**。`TOLS` 自定义工具库仍是独立待办 |
| M9 | 需求变更：废止 4.1「两步可达」硬纪律 | **已完成**（#132）：按需求变更删除 `agents.md` 4.1 的「≤2 步」上限；`menu.ts` 删 `CAPABILITIES` / `REACH_LIMIT` / `reachableWithin` / `ReachViolation` / `violationText` / `stepsToTool` / `actionLabel` 整块守卫；`menu.test.ts` 改守「每个动作 / 每条工具至少一条可达路径」；`shot.mjs` 十几处「两步可达」文案改「菜单可达」（check 数与逻辑不变）；保留 `ALL_ENTRIES` / `minSteps` / `pathOf` / `labelOfActionKey` 基础设施（`chrome.ts` / `dialogs.ts` / `shortcuts.test.ts` 消费）。**分层菜单、工具文件夹、逐级展开的分类自此合法**，为参考原版的「工具语义分组」扫清障碍。node 侧 **1456 例**（`test:quick` 1454，减 3 条纪律断言）、浏览器 **209 条**、Electron 与打包产物各 **8/8**。三份文档与 `agents.md` 已同步；历史裁决里提到 4.1 的原文作为当时决策依据保留不篡改，由 §1 顶部统一声明覆盖 |
| M10 | `ALL_TOOLS` 工具语义分组与折叠（参考原版「工具文件夹」） | **已完成**（#133）：`ui/tool_groups.ts` 13 个语义组覆盖 60 条工具（纯数据、零依赖，不动 `Tool` 类型与 `machine.ts`）；`menu.ts` 按组投影，标题挂在每组第一项上（`groupId` / `groupTitle`），项数仍 ≡ 工具数、可达性基础设施零改动；`chrome.ts` 用 `div[data-group-head]`（刻意非 `<button>`，避免 `clickByText` 误命中）渲染可折叠分组，折叠态是会话内 `Set<groupId>`，跨菜单重建保持；`web/style.css` 组标题/折叠样式；顺手修了 `popNode` 里 `<hr>` append 到 `pop` 而非 `frag` 的既有 bug。node 侧 **1465 例**（`test:quick` 1463，新增 `tool_groups.test.ts` 9 例覆盖率守卫）、浏览器 **219 条**（`checkToolGroups()` 10 条）、Electron 与打包产物各 **8/8**。三份文档已同步；`FORMAT.md` 无字节改动。分组折叠态属会话、不持久化（登记在 `LAYOUT.md` §9） |

**里程碑编号与 `agents.md` 第 10 章的对应**（本文重排了顺序，映射必须写下来，否则「按此顺序推进」成了一条无法核对的要求）：

| 本文 | 内容 | `agents.md` 第 10 章 |
|---|---|---|
| M1 | 几何内核骨架 | M1 |
| M2 | 度量 / 表达式 / 变换 / 轨迹 / 迭代（全部内核侧） | M3 的构造集 + M4 + M5 |
| M3 | `.gsb` 读写与格式定稿 | M7 |
| M4 | 渲染管线、视口、命中测试、选择与拖动、工具状态机 | **M2** + M3 的交互部分 |
| M5 | 命令与撤销栈、多页面、Electron 壳、自动保存、导出与打印 | M2 的撤销栈 + M6 + M8 的多页面 + M9 + M10 的性能项 |

重排的理由只有一条：**本文的 M1/M2/M3 三个阶段都不需要 UI 就能验收**（第 3.1 节要求内核只由单元测试驱动，
13 章又要求格式与布局各自出一份定稿文档），把它们排在画布之前可以让「正确性」先于「可见性」定下来；
代价是 `agents.md` 的 M2「最小可用画布」被推后，前三个阶段交付的是可测试的库而不是可点的窗口。
用户选定的起步阶段是「M1 几何内核」，与此重排一致。M6 桌面壳、M7 专业构造模块、M8 预设工具扩展、M8b 旁切圆与 Brocard 点、M9 废止两步可达纪律、M10 工具语义分组与 `TOLS` 余项都是 M4/M5 之后的追加里程碑，不在上面的重排映射内。

> **需求变更（M9 / #132）：`agents.md` 4.1 的「两步可达」硬纪律已废止。**
> 原「十项常用能力必须在不超过两步操作内可达」的 ≤2 步上限，连同 `menu.ts` 的 `CAPABILITIES` 台账、
> `REACH_LIMIT`、`reachableWithin()` 强制检查与 `menu.test.ts` 的「不超过两步」断言，已按需求变更全部删除。
> 仍然成立的最低要求是「**界面上每个动作至少有一条可达路径**」（入口不许藏起来），但**不再限制点击步数**：
> 分层菜单、工具文件夹、逐级展开的分类（参考原版几何画板左侧「工具文件夹」18 类结构）自此合法。
> 可达性搜索（`ALL_ENTRIES` / `pathsFor` / `minSteps` / `pathOf` / `labelOfActionKey`）作为键位编辑器中文路径、
> 图标栏 / 状态栏 tooltip、#84 action key 一致性的基础设施保留，只是不再当纪律用。
> **阅读约定**：本文 §9 历史裁决、§11 各里程碑章节、`LAYOUT.md` 沿革里凡出现「4.1」「两步可达」
> 「`reachableWithin`」「`CAPABILITIES`」等字样，均为**当时的决策依据与验收记录**，原文保留不篡改；
> 一律以本声明为准，不再代表现行约束。现行口径见 `agents.md` 4.1（已改写）与 `LAYOUT.md` §11 第 5 条。

可验证事实（截至 M10 工具语义分组）：

- `npx tsc --noEmit` 无错误；`npm run typecheck:web` 无错误（后者才带 DOM lib，只查 `src/shell` 那一小块，见第 9 节 #64）；
  `npm test` → **1465 个测试全绿**（求交 34、路径 16、依赖图 18、对象求值 **76**、度量公式与求值 **55**、**三角形专业公式 19**、**高级几何公式 32**、
  仿射矩阵 25、变换 **39**、表达式词法与语法 45、计算与参数求值 19、轨迹 27、迭代 20、场景联动 37、数字格字段表 10、装回场景 `loadObjects` 10、
  **`.gsb` 字节层与 UTF-8 11、chunk 框架 22、payload 101、文档读写 42、往返与容错 72**、
  **渲染层：显示列表 64、Canvas 执行器 20、SVG 导出 15、命中测试 30、吸附 14、视口 15、主题与配色 9**、
  **文档层：`Page` 47、显示映射 21、多页容器 `Document` 29、剪贴板碎片 `fragment` 21、动画时钟 47**、
  **交互层：状态机 75、槽位判收 21、工具表不变量 37、intent 落地 15**、
  **命令层：最小快照 20、`commit` 15、撤销栈 14、清单命令 14、意图→命令 20、验收 9 往返 4**、
  **UI 层：菜单可达性 17、工具语义分组 9、快捷键表 11、属性面板与对象列表 45、界面偏好 18**、
  **外壳层：`applyAction` 逐条落地 66**（不建 DOM，用真 `Document` + 假 `ShellHost`，见 #84）、模糊测试 2）。
  其中模糊测试耗时约 122 s（10000 帧那轮 98 s、2000 帧那轮 24 s）；开发内循环用 `npm run test:quick`（跳过模糊测试，1463 例 / ~5 s）。
- **`npm run verify:web` → 浏览器里 219 条断言全绿**（M4-F 的全部理由 + M4-G-3 的面板验收 + M5-A 的撤销接线 + M5-B 的多页面 + M5-C 的剪贴板 + M5-D 的动画时钟 + M5-E1 的参数与滑块 + M5-E2 的构造参数行 / 迭代表 / 默认小数位落盘 + **M6 的弓形内部填充与可达性 + 写出侧（`.gsb` 保存 / SVG / PNG / 复制为图片）+ 读入侧与 Electron 桌面壳 + M7 的专业三角形构造 + M8 的预设工具扩展 + M8b 的旁切圆与 Brocard 点 + M10 的工具语义分组与折叠**，见第 3 节 `src/shell/` 与 `LAYOUT.md` 第 10 节）：
  起一个零依赖的开发服务器（Node 内置 `module.stripTypeScriptTypes` 现场转译 `.ts`）+ headless Chrome，
  用裸 CDP（Node 内置 `WebSocket`，没有 puppeteer）派发**真实 PointerEvent**，跑第 11 节的验收 1 与验收 2，
  断言读页内 `__app.report()`（文档状态 + 每层绘制操作数），截图另行人工核对。
  这一跑揪出了两个 node 侧 900 条断言都看不见的缺陷：Shift 加选的 intent 误带整个选择集（#80）、
  以及按下已选中成员时选择集塌成一个（#81）——两者都是「测试脚手架与外壳各写一份接线」才会漏的那类错。
  M4-G-3 把 30 条扩到 62 条，新增的三十条全部关于**界面本身**：六条区带都在、画布是主角（关系而不是绝对值）、
  面板那一行真能改到选中对象并且**再点一次能改回来**（#94）、折叠菜单可达且重新加载后仍在（验收 11）、
  浮层收进视口（#95）、区带关掉时轨道一起塌且齿轮能把人带回来（#96）、演示模式占满整窗、
  过渡时长 180ms 确实写在 CSS 变量里而不是 JS 里。三条只在这轮暴露的缺陷（#94 / #95 / #96）都是脚本先于代码正确的证据。
  M5-A 再加 14 条，全部关于**键盘到那本账的接线**：一次脚本驱动的拖动之后按 Ctrl+Z，顶点、三个中点、那条度量的读数
  必须各自回到开局那一份；状态栏说的是「已撤销 移动 A」而不是占位文案；**再按一次必须是「没有可撤销的一步」**——
  这一条是禁止事项 3 在浏览器里的可观察面：中间态进了栈，第二次按键就会把图形再挪回去一段。
  Ctrl+Shift+Z 走回拖动之后那一份，再往前则报「没有可重做的一步」（未来只有一份）。
  M5-B 再加 17 条（`checkPages()`，第 76–92 项），全部关于**只有两页以上才存在的那些事实**：
  标签栏的格数与高亮跟着清单走、副本继承原件的 13 个对象 id 而两页各自从 1 起（页作用域，3.2）、
  在副本上拖一笔之后切回原件那一页顶点纹丝不动（2.11 的「独立对象表」，这条是容器存在的全部理由）、
  **撤销一步会把画面跳到它发生的那一页**（#105，此刻看着的是页 1 而撤的是页 2 上那一笔）、
  撤掉「复制页面」再重做回来的是同一个页号 2 而不是新造一页（#103），而此后按 ＋ 拿到的是 3——
  那个用过的号没有退还（同一条纪律的另一面，node 侧的 `toBe(实例)` 断言只能证明内存里那一半）、
  最后一页删不掉且那句话由外壳说出、连点两次标签之后 `undoLabel()` 仍是「移动 A」（#108 的「翻页不是修改」）、
  改一次网格间距两页同时读到同一个 `DOCS` 对象（#102，引用判等）。
  M5-C 再加 21 条（`checkClipboard()`，第 93–113 项），全部关于**剪贴板这条看不见的路在界面上的投影**：
  真按键 Ctrl+C 之后文档一个格子没多、栈上一格没占、选择集原样（#110 的「复制不是修改」），而状态栏那句念得出
  「1 个对象连带 3 个前置」（#111 的上游闭包）；粘贴落点由真 CDP `mouseMoved` 喂进来、再由 `pastePoint()` 换算回去，
  脚本里因此没有第二份世界↔屏幕公式（#113 / 7.1），贴出来的中点与那两个顶点各在其左右 3 单位、引用指向贴出来的边而不是原件（#112）；
  撤掉再重贴拿到的是 `[18,19,20,21]` 而不是被人拿过的 14–17（3.2 的永不复用在剪贴板上同样成立）；
  Ctrl+X 之后级联没掉的那三个由状态栏点名，而贴回来的是四个**不含那条度量**——粘贴与撤销不等（#111）；
  换一次纸之后 `fragment()` 仍在、在新文档上照样贴得出来（#110 的可观察面）。
  这一轮还查出两条只有浏览器能看见的错：Ctrl+D 吃的是剪贴板而不是选择集（#115，node 侧 51 例查不到，
  因为那个夹具里两者是同一个对象），以及 `DepGraph` 增量路径把无父节点插到列表开头（#114，画布叠放与面板列表从此两套次序）。
- **`npm run verify:desktop` → Electron 里 8 条冒烟断言全绿**：`desktop/main.mjs` 起同一个
  `tools/devserver.mjs`（端口随机）并用 `BrowserWindow` 加载**同一份** `web/index.html`，断言在主进程内经
  `win.webContents.executeJavaScript` 跑，不连 CDP、不装 puppeteer。验的正是浏览器验收验不到的那几格：
  preload 注入 `window.desktop`、原生保存写盘、userData 下的 `prefs.json`、`printToPDF` 的 `%PDF` 字节。
- **`npm run pack:desktop` → 产出可直接运行的 Linux 可执行文件**：`desktop/pack.mjs` 复制已装好的
  `electron/dist`、换掉 `default_app.asar`、把源码摆进 `resources/app/`，二进制改名 `dsg-sketchpad`
  （ELF 64-bit，225 MB）。**用打出来的这个二进制本身**跑 `DSG_VERIFY=1` → 8/8 全绿，证明不是空壳；
  零构建依赖，主 `package.json` 仍未引入任何打包器（#128）。
- **交互层、命令层、应用层与 UI 层不 import 平台**：`grep -rnE "from '[^.]" src/command src/interaction src/document src/ui` 无结果——四者的每条 import 都是相对路径，
  只指向 `core/` 与 `render/`。加上 `events.ts` 自带一套平台中立的事件结构（#69），整台状态机、整个撤销栈、整个 `Page`、以及整套菜单/面板/快捷键/偏好数据模型因此跑在 node 里，
  没有 jsdom、没有 `PointerEvent`。这是 3.1「交互层可单测」唯一有意义的实现形式，也是 #75 能成立的前提；
  `src/ui/` 更进一步**编译在 `lib: ["ES2022"]` 的主配置下**（带 DOM 的 `tsconfig.web.json` 只是额外确认外壳能消费它），
  所以它连 `localStorage` 这个名字都写不出来：偏好只以「字符串进、`UiPrefs` 出」的纯函数形式暴露存储边界，真去读写在平台层（#86）。
- **工具是数据**：`ALL_TOOLS` **60** 条（M8b 之后），
  菜单上一条不漏（`orphanTools()` 恒空，新建参数自动落在「度量」菜单里，因为分组看的是 `target` 的编号段）；
  判收与相位都由表里的 `signature` / `behavior` 决定，`slots.ts` 的槽位判收 + `machine.ts` 的三条通路就够了。
  `machine.ts` 的代码里没有任何按工具 id 的比较，这一条由 `tools.test.ts` 用 `?raw` 读入源码、剥注释后扫描钉住（#70）。
- `.gsb` 的当前版本口径：`version_major = 1`、**`version_minor = 1`**（M5-E2）。第 7 章的每一项扩展都是 payload 尾部追加，
  旧读取器按 `payload_len` 跳过即可，因此不需要 bump major；但 `DOCS.default_decimals` 是第一个**旧读取器另存为时会静默丢掉**
  的追加字段，文件头必须如实声明它带着这一格，于是 minor 从 0 升到 1（`FORMAT.md` 第 2 / 20 / 21 节）。
  以后每落地一批追加字段或新 chunk 类型（`IMGS` / `TOLS`）再 +1。
- `npm run bench` → 单次拖动重算耗时（Node 24.19，Linux x64，纯内核，不含渲染；
  对象池自 M2-A 起含多边形与度量、自 M2-B 起含向量与四种变换、自 M2-C 起含 `PARAMETER` 与带真实引用的 `CALCULATION`）：

  | 对象数 | 平均 | p99 | p999 |
  |---|---|---|---|
  | 200 | 0.0105 ms（0.0099 / 0.0110） | 0.050 ms | 0.110 ms |
  | 1000 | 0.094 ms（0.0910 / 0.0979） | 0.316 ms | 0.705 ms |
  | 2000 | 0.198 ms（0.2032 / 0.1924） | 0.671 ms | 0.953 ms |

  括号里是两次独立运行的平均值，p99/p999 同样取两次平均；抖动来自 GC 与调度，
  单次 `max` 尖峰 1.3~4.1 ms 全是 GC 停顿，不是重算本身；2000 档两次相差 20%，正是这一档脏子树最大、采样期间 GC 次数最多的地方。
  相对 M2-B（0.0108 / 0.071 / 0.161 ms）：200 档持平，1000 档 M2-C 那轮是 +18%（0.084 ms）、本轮 +32%（0.094 ms）。
  这 14 个百分点**不能记在 M2-D 头上**：通用池子里没有新增任何对象类型（轨迹与迭代只进下面的验收 10 专组），
  而同一份代码两次独立运行的平均值本身就差 7%，所以多出的部分是 GC 与调度抖动，不是新代码——
  M2-C 那 +18% 与新增的每帧 RPN 栈机求值同批出现（一条表达式十几个 token，每个 token 一次 `switch` 加若干次栈读写），量级相符；
  **但尚未做「只关掉参数/计算对象」的对照跑**，所以归属仍是推断而非测量——若要坐实，需在同一依赖图上跑开关对照
  （记入第 11 节的 M4 前性能核对）。
  **M5-E2 之后重跑了一次单次采样**（Node 24.22，同样的池子）：200 / 1000 / 2000 档均值 0.0123 / 0.1066 / 0.2121 ms，
  验收 10 最坏帧 0.5568 ms，与上表同量级、差值落在已知的 GC 与调度抖动里。这一轮改的是格式、文档与界面层
  （`DOCS` 多 1 字节、面板多几行、对话框多一张卡），内核求值路径一行未动，因此不另立一组数字，上表仍是基准。
- **验收 10（1000 对象含 3 条轨迹、1 组 5 层迭代）实测**，同一个 1000 对象依赖图上三种拖动各测两次平均：

  | 拖动的是 | 平均 | p99 | p999 | 说明 |
  |---|---|---|---|---|
  | 轨迹驱动点 | 0.484 ms | 0.911 ms | 1.240 ms | 最坏帧：3 条轨迹各重采样 200 点，每点重算一整条下游子树 |
  | 迭代初象 | 0.082 ms | 0.178 ms | 0.456 ms | 5 层映射重放，每层 3 个中点 |
  | 与聚合几何无关的自由点 | 0.083 ms | 0.253 ms | 0.651 ms | 典型帧：脏集合根本不进轨迹 |

  判据取最坏的那条：**0.484 ms 占 16.6 ms 帧预算的 2.9%，p999 也只 1.24 ms**，剩下的预算全部留给渲染层。
  轨迹帧比典型帧贵 5.8 倍，贵得有理：一个采样点 = 一次虚拟求值，200 采样 × 3 条 = 600 次子树重算。
  这个数字随 `MAX_LOCUS_SAMPLES` 线性变化，是 M4 决定「拖动中是否降采样显示、松手再精算」的依据。
  `agents.md` 7.3 的目标是 1000 对象下 60fps（每帧 16.6 ms）；不含轨迹的普通拖动内核占 0.094 ms，即渲染层拥有 ~99.4% 的帧预算。
  注：`bench` 脚本用 `vitest bench --run`；去掉 `--run` 会进 DEV watch 模式常驻不退出，跑完不出结果。
- 模糊测试（`test/core/fuzz.test.ts`）实现了第 9 章的硬性要求：200 对象 / 10000 次随机拖动，
  断言不抛异常、无 NaN/Inf、不出现永久卡死的无效状态、增量重算与从零重算逐字段一致。
  M2-A 起，随机构造池覆盖多边形、三种内部对象与全部 8 种 `MEASURE_*`；M2-B 起覆盖 `TRANSFORM_IMAGE`；
  M2-C 起覆盖 `PARAMETER` 与 `CALCULATION`（表达式文本由被引用的真实对象 id 现场拼装，拖动循环每 7 帧扰动一次参数值），
  M2-D 起覆盖 `LOCUS`（驱动点取随机路径点、被追踪对象现场造一件依赖它的点/圆，采样数 8~48 且每 10 次约 1 次刻意越过
  `MAX_LOCUS_SAMPLES`）与 `ITERATION`（1~3 对初象/映象，30% 的组把深度交给随机 `PARAMETER`，深度值刻意可以超过 12），
  并用显式断言保证这四类对象确实被生成、且**至少各有一个求值成功**——否则「覆盖率」只是池子里的一个分支概率，
  采样与像链展开这两条管线一行都没跑。不变量检查同时校验 `measure.text` 里不出现 `NaN`/`Inf` 字样
  （文本是画布上唯一可见的数值，光查 `values` 不够），以及轨迹每条曲线的每个采样点、迭代每层每个映象都是有限坐标
  （聚合几何是上千个点，逐帧全扫会把「测不变量」测成「扫曲线」，因此逐点扫描每 20 帧一次，构造后与复原后各强制深扫一次）。

---

## 2. 第 13 章开放问题的决策

### 2.1 技术栈：TypeScript + Canvas2D，Electron 桌面壳（用户已选定交付形态）

理由：

- **精度**：内核要求全 f64，JS `number` 即 IEEE-754 double，无需类型转换层，也就没有「内核与宿主精度不一致」这一类 bug。
- **性能**：拖动延迟的主导项是内核重算，实测 1000 对象 0.094 ms、含 3 条轨迹的最坏帧 0.484 ms（见第 1 节）。Canvas2D 的绘制开销足以支撑千级对象，
  渲染层另需实现脏检测、文本位图缓存、轨迹降采样（7.3）。
- **离线**：全部功能无网络依赖（第 12 章禁止项）。Electron 自带运行时，不依赖系统浏览器版本。
- **桌面能力**：2.17 节要求的文件对话框、最近文件、自动保存/崩溃恢复、PNG/SVG/PDF 导出、打印，
  都只有 Node/Electron 主进程能干净地完成。
- **代价**：安装包体积（~90 MB）。可接受。

约束：**内核层不得 import 任何 Electron / DOM / Node 平台模块**（第 12 章）。
平台 API 只允许出现在 `src/io`（Node fs）与 `src/shell`（DOM）；`src/render` 连 DOM 都不 import，
它自己声明 `CanvasTarget` 这个结构子集，「真实上下文满足子集」由第二份 tsconfig 在编译期断言（#64）；
`src/document` 是应用层却不碰平台（#75）。`src/core` 内每一条 import 都是相对路径（第 3 节给出验证方法），
因此同一份 `core` 未来可直接跑在浏览器里。

### 2.2 布局最终方案

M4-G-1 定下**结构**、M4-G-2 把它开在浏览器里、M4-G-3 把像素与动效口径写成 `LAYOUT.md`（第 9 节「哪些字段今天改了不生效」是那份文档负责、本文只引用）：菜单栏（文件 / 编辑 / 显示 / 工具 / 构造 / 度量 / 变换 / 帮助）
+ 页面标签行 + 最左一条面板图标栏 + 左侧可折叠工具栏（**文字列 120 px**，#90）+ 中央画布 + 右侧「属性 / 对象列表」双停靠面板 + 状态栏。
就是 4.5 的参考布局——沿用它的理由不是「像几何画板」，而是这五条区带把「界面上有哪些可点的东西」摊平成了一份数据：
`src/ui/menu.ts` 把入口摊平成「菜单栏 / 工具栏 / 面板图标栏 / 页面标签 / 状态栏」五个面（原 4.1 曾把它当「两步可达」的度量对象，
该步数上限已废止，见 §1 顶部声明），`ALL_ENTRIES` 给每个动作记一条带点击深度的路径，供键位编辑器与 tooltip 查询。
「显示 → 网格图案 → 四种格」目前是 3 步（一个子菜单），这是「四个互斥项平铺会淹没那个菜单」的取舍，不是步数违规：
做进图标栏会让「显示」菜单失去它作为格线唯一口径的地位。
**`Ctrl+K` 命令面板不做**：它会是对同一张 `ALL_ENTRIES` 的第六种投影，不带来任何新的可达性，而键盘通道已由 4.6 的快捷键表承担（#86）。
内核不感知任何布局：`src/core` 中不出现坐标像素、面板尺寸、颜色常量。

### 2.3 表达式引擎：自研

`.gsb` 把 CALCULATION 固定为 RPN（8.7），引入解析库仍需「库 AST → RPN」的转换层，省不掉代码反而多一个依赖。
且需求范围小：只有 f64 标量、双目/单目运算与固定函数表。
方案：`src/core/expression/` = 递归下降解析器（产出带位置的 AST，供 UI 报错定位）→ 编译为 RPN token 序列（与 8.7 opcode 一一对应）→ 栈机求值。
除零、定义域外（`sqrt(-1)`、`log(0)`、`asin(2)`）返回 `err('undefined_expression')`，与几何退化共用同一 `Result` 通道。
角度/弧度制切换在求值层注入（函数表带 unit 参数），不改 RPN 编码。

M2-C 落地后补四条实现口径（细节见第 3 节、第 7.6 节与第 9 节 #26–#30）：

- **四段管线各自单一职责**：`lex`（源文本 → 词法 token）→ `parse`（→ 带 `index/line/col` 的 AST）→ `compile`（→ `ExprToken[]`）
  → `eval`（→ f64）。AST 是给 UI 用的（报错要能指到字符），`ExprToken[]` 才是文件里的东西，两者职责分开、互不迁就。
- **口径注入在两个边界上**：三角/反三角在 `applyUnOp/applyFunc` 处按 `angleUnit` 进出，引用 `MEASURE_ANGLE` 在
  `resolveRef` 处换算。RPN 字节与栈机内核都不带单位字段，所以同一份 `expr` 在两种口径下都能复用（口径属 params）。
- **除零沿用几何的相对判据**：`zeroDivisor(a,b) = isZero(b, max(|a|,|b|))`，与第 9 节 #18 的比值度量同一口径，
  因此 `6 / 1e-13` 判 `undefined_expression` 而 `1e-12 / 1e-12` 合法给出 1（禁止事项第 2 条：不许绝对容差）。
- **栈机对 token 流自卫**：token 流可以来自损坏的 `.gsb`（那条路径上没有解析器），因此下溢、栈溢出、
  `FUNC` 谎报参数个数、非有限字面量、越界常量 id、约不出单值这六种畸形都在 `evalRpn` 里返回 `Result`，不抛异常。
  opcode 与算子 id 的**取值范围**校验留给 M3 的解码器（唯一的字节边界），内核内部不做重复检查。

### 2.4 公式渲染：自研轻量排版

KaTeX 依赖 DOM 与字体资源文件，MathJax 体积更大且默认走在线/服务端；两者与「Canvas 上作为对象渲染 + 导出 PDF + 离线」三条要求都冲突。
方案：盒模型（horizontal/vertical list）排版引擎，支持 2.8 节列出的子集：分数、上下标、根号、希腊字母、积分/求和的上下限、
常用二元运算符间距。输出为「绘制指令列表」并按 `(文本内容, 字体, 字号, DPR)` 缓存到离屏 canvas（满足 7.3 的文本排版缓存要求）。

### 2.5 图像资源在 `.gsb` 中的存储：原始字节嵌入，不额外压缩

`IMGS` chunk 内每张图为 `格式魔数(4) + 原始字节`。
理由：位图本身已是 PNG/JPEG 压缩结果，二次 deflate 收益 <2% 却引入压缩器实现差异，会破坏「写入字节可复现」这一往返测试前提（第 9 章要求 write→read→逐字段相等）。
结构化 chunk（`PAGE`/`DOCS`）在 v1 同样不压缩——payload 小、便于逐 chunk 独立校验与损坏恢复（8.8）。
将来若需要压缩，占用 8.2 的保留位（bit4）表示「全部 chunk payload 为 DEFLATE」；
因为旧读取器无法「忽略」一个它不解压的 payload（会静默读出错乱字节），该 flag 必须与 `version_major` 一起提升（8.9）。

### 2.6 跨页对象引用：禁止

对象 id 的**唯一性作用域是单页**：一页 = 独立对象表（2.11），id 在该表内自增且不复用（3.2）。
不允许页面 B 的对象把页面 A 的对象列为 parent。
理由：跨页依赖使「拖动传播 + 撤销 + 页面删除」三者耦合（删一页会级联影响另一页，级联删除语义无法自洽），收益低。
若将来放开，`parents` 编码升级为 `(page_id: u32, obj_id: u32)` 二元组。这是**破坏性变更**（旧读取器会按 4 字节读父 id，
把页号当父 id 静默读错），因此必须提升 `version_major`，而不是 8.9 里「minor 只加字段」的那一档。

**撤销栈的页面作用域**（2.16 要求「能在多页面间正确工作」）：全局单一撤销栈，按时间顺序混合各页操作；
每条命令记录 `pageId`，撤销一条跨页命令时若目标页已被删除，则该命令连同其后所有该页命令一起丢弃（保证不会「撤销到不存在的页」）。

### 2.7 迭代与轨迹的性能上限

第 13 章 #7 问「深度、展开对象数的上限与超限提示策略」。答复：**两条独立闸门 + 越界即拒，不静默夹取**。

| 上限 | 值 | 在哪一层收口 | 超限表现 |
|---|---|---|---|
| 表达式源文本 | 4096 字符 | `expression/parse.ts` | `limit_exceeded / expr_source_too_long` |
| 表达式嵌套深度 | 64 | `expression/parse.ts`（先于 JS 调用栈爆掉） | `limit_exceeded / nested_too_deep` |
| RPN token 数 | 4096 | `expression/eval.ts`（编译期也查一次） | `limit_exceeded / expr_too_long` |
| 轨迹采样段数 | 2048 | `evaluate.ts` 的 `sampleInterval` | `limit_exceeded / locus_sample_count` |
| 轨迹单条曲线输出点数 | 2048 | `geometry/downsample.ts` 的 `simplifyCurve` | 不报错：按相对容差 RDP 逐级放宽压缩，最后才等间隔抽稀 |
| 成员圆折线段数 | 96 | `geometry/locus.ts` 的 `circlePolyline` | 纯显示精度，与求值正确性无关，无超限路径 |
| 迭代深度 | 12 | `evaluate.ts` 的 `iterationDepth`（常数与 PARAMETER 两条路共用同一判据） | `limit_exceeded / iteration_depth` |
| 迭代展开对象总数 | 20000（= depth × 每级映象数） | `evaluate.ts` 的 `iteration`，在采样**之前** | `limit_exceeded / iteration_expanded`，`detail` 带 `depth / perLevel / max` |

- **越界即拒、不夹取**（M2-D 对 M2 早期「clamp 到 [1,12]」草案的修正）：夹取会让用户以为画板按自己给的数字算了，
  而实际画出了另一回事。拒掉并把数值放进 `detail`，属性面板才能如实写出「深度 40 > 上限 12，请降低深度或减少初象数量」。
  唯一的夹取出现在**轨迹输出点数**上：那是显示精度而非语义，压缩后仍是同一条曲线。
- `MAX_ITER_OBJECTS` 是文件侧闸门：正常构造画不出 1667 对初象/映象，能从画板操作触发的超限只有深度那一关。
  它防的是 `.gsb` 里读来的病态迭代，检查排在采样之前，所以触发它不消耗任何映射时间
  （`iteration.test.ts` 用 3335 个父对象的迭代钉住这条：`limit_exceeded` 而不是把内存吃光）。
- 采样代价是 7.3「1000 对象 60fps」的主要风险项，因此 `MAX_LOCUS_SAMPLES` 直接决定单帧最坏耗时；
  实测 3 条轨迹各 200 采样的最坏帧 0.49 ms（第 1 节验收 10 表），预算 16.6 ms。

---

## 3. 分层与模块职责

`agents.md` 3.1 的六层里，M1–M3 落地了「几何内核」与「序列化层」两层；M4 已落地渲染层的数学与执行器、
交互层的状态机与工具表、M4-F 的应用层（`Page`）与浏览器外壳、M4-G-1 的 UI 层数据模型（`src/ui/`）、
M4-G-2 的外壳接线（`src/shell/actions.ts` 把 `UiAction` 折成 `Page` / machine 的公开调用）；
M5-A 在应用层之上加了「命令与撤销」这一格（`src/command/`，第 6 章那个 `Command` 接口 + 最小状态快照）；
M5-B 又在这一格里补了清单命令（`pages.ts`），并把应用层从「一页」升成「一摞页」（`document/document.ts`）；
M5-E2 把「数字格」做成一条贯穿内核 → 文档 → UI → 外壳的单一字段表，并把默认小数位从内存字段挪进 `DOCS`；
其余标注为对应的后续里程碑：

```
┌───────────────────────────────────────────────────────────┐
│ UI 层（M4-G-1 ✅ M5-E2 ✅） src/ui/    菜单/面板/快捷键/偏好，纯数据 │
│ 外壳（M4-F ✅ + M4-G-2 ✅ + M5-E2 ✅） src/shell/ DOM 接线 + dispatch + 验收装置 │
│ 命令层（M5-A ✅ M5-B ✅ M5-E2 ✅） src/command/ 快照 + 撤销栈 + 意图→命令 + 清单命令 │
│ 交互层（M4-E ✅）     src/interaction/ 第 3 节表 + 第 9 节 #69–#81 │
│ 应用层（M4-F ✅ + M5-B ✅） src/document/ Page + 显示映射 + 多页容器 #75–#76 │
│ 几何内核（M1 M2 ✅）  src/core/       第 3 节表 + 4–8 节    │
│ 序列化层（M3 ✅）     src/io/gsb/     第 3 节表 + FORMAT.md │
│ 渲染层（M4-A…D ✅）   src/render/     第 3 节表 + 第 9 节 #48–#68 │
└───────────────────────────────────────────────────────────┘
```

`src/core/` 当前文件与职责（每个文件只做一件事，依赖方向严格自上而下）：

| 文件 | 职责 | 依赖 |
|---|---|---|
| `result.ts` | 全内核唯一的失败词汇表 `Result<T>` / `DegenerateReason` | — |
| `geometry/vec2.ts` | f64 向量代数（add/sub/dot/cross/lerp/unit/fromAngle…） | — |
| `geometry/tolerance.ts` | 相对容差 `REL_EPS=1e-10`、`ANG_EPS=1e-9`、`near/isZero/eps`、角度归一 | — |
| `geometry/geometry.ts` | 求值后的 `Geometry` 联合类型（含 `locus` 多曲线与 `iteration` 分层两种聚合形状）+ `isLineish` 收窄 + `geometryEquals`（恢复一致性比对，递归进聚合形状）。**`ArcGeom` 带一个可选 `bow?: true` 标记**（第 7.4 节）：弓形内部与扇形内部共用同一条弧，`geometryEquals` 必须比这个标记，否则恢复判据会把两者误判为同一份几何 | vec2 |
| `geometry/path.ts` | 路径参数化：`pointAt`/`domainOf`/`inDomain`/`clampParam`/`paramOf`（世界点投影回参数） | geometry, vec2, tolerance, result |
| `geometry/intersect.ts` | 全部两两求交：线×线、线×圆、线×弧、圆×圆、圆×弧、弧×弧 + `footParam` | geometry, vec2, tolerance, result |
| `geometry/measure.ts` | 度量公式与文本格式化：鞋带面积/周长、夹角、弧长/扇形、圆、斜率、距离、`decimals` 夹取；**`bowArea = ½r²(θ − sinθ)` 与 `bowPerimeter = rθ + 2r·sin(θ/2)`**（第 7.4 节，θ > π 与 θ = 2π 同样成立） | geometry, path, vec2, tolerance, result |
| `geometry/triangle.ts` | **专业构造模块的几何原语**（#129）：`symmedianDir` / `symmedianPoint` / `isogonalConjugate` / `circumcenter` / `orthocenter` / `incenter` 六个纯函数。陪位中线用分点 BP:PC = AB²:AC² 的闭式解（不是「把中线关于角平分线反射」，后者要先归一化再处理平角）；等角共轭统一走重心坐标 (a²/u : b²/v : c²/w)，于是陪位点、垂心↔外心、重心↔陪位点共用一套公式。所有退化走 `Result`，判据是 `REL_EPS × 特征尺度` 而非绝对阈值 | #29 / #129 |
| `geometry/advanced.ts` | **M8 预设工具的几何原语**（#130）：十四个纯公式，分三族——三角形心（重心 / A 对旁心 / 葛尔刚 / 纳格尔 / 螺旋相似中心，后者用复数闭式解 `s=(cb−ad)/(b+c−a−d)`）、圆与线（外接 / 内切 / 九点圆、欧拉线、根轴、极线）、变换射影（调和共轭 `t_Q=t/(2t−1)`、反演 `r²/|OP|²`、西姆松线）。公式只认 `Vec2` / `CircleGeom` 与 `Result`，可脱离文档模型单测；`triangle.ts` 的 `triangle` / `weighted` / `finite` 导出复用。**西姆松线要求 P 在外接圆上**（`out_of_domain` 拒绝），故浏览器场景把 P 做成附着于 `CIRCUMCIRCLE` 的 `POINT_ON_PATH`，拖动顶点时它跟着圆走 | #29 / #129 / #130。**M8b 追加** `excircle`（r_A = 2Δ/(b+c−a)，parents[0] 为所对顶点）与 `brocardFirst` / `brocardSecond`（重心坐标 (a²c²:a²b²:b²c²) 与 (a²b²:b²c²:c²a²)，互为等角共轭） |
| `geometry/mat2x3.ts` | 2×3 仿射矩阵（行主序，与 `.gsb` 8.4 的 `matrix f64[6]` 同序）：构造式、`compose`/`around`、相似因子、朝向、弧的角度像映射、比值校验 | vec2, tolerance, result |
| `geometry/transform.ts` | 把矩阵作用到 `Geometry` 上得到变换像（点/线类/圆/弧/多边形/文本）+ 反射矩阵构造；弧的像**保留 `bow` 标记**（相似变换把弦映成弦） | geometry, mat2x3, vec2, tolerance, result |
| `geometry/locus.ts` | 圆族并集的边界：包络条件 `n·c′ = −r′` 的两支、无包络区段改由端点/最大成员圆承担、`circlePolyline` | vec2, tolerance |
| `geometry/downsample.ts` | Douglas–Peucker（相对容差）+ 逐级放宽 + 等间隔抽稀兜底，把折线压进点数预算（7.3 的「保留特征点」）；`cloudScale` 给出曲线的相对尺度 | vec2 |
| `graph/depGraph.ts` | 纯拓扑结构：父子邻接、缓存拓扑序、脏子树、环检测、级联 detach | result |
| `limits.ts` | 八条资源上限（第 2.7 节的表）：表达式源文本 4096 / RPN token 4096 / 嵌套深度 64、轨迹采样 2048 / 输出点 2048 / 相对容差 1e-5 / 放宽 12 轮 / 成员圆 96 段、迭代深度 12 / 展开总数 20000 | — |
| `expression/rpn.ts` | 8.7 的 opcode / 二元·一元算子 id / 函数 id / 常量 id 枚举与 `ExprToken`，**枚举值就是文件里的字节** | — |
| `expression/ast.ts` | 带位置（`index`/`line`/`col`）的中缀 AST 联合类型 + `RefRole`（`measure` / `param`） | — |
| `expression/lex.ts` | 源文本 → 词法 token：数字（含 `.5`、`1e-3`）、名字（小写折叠）、`#id`/`$id` 引用、算子；非法字符带下标报错 | result |
| `expression/funcs.ts` | 函数/常量表与算子语义：`resolveCall`（名字+实参个数 → 单目或多元）、定义域检查（相对判据的除零、负底非整数幂、反三角钳位） | rpn, geometry/tolerance, result |
| `expression/parse.ts` | 递归下降 + 优先级爬升 → AST：`^` 右结合、一元负号结合力低于 `^`；源长度与嵌套深度在此收口 | lex, ast, funcs, limits, result |
| `expression/compile.ts` | AST → RPN 序列（后序遍历），产物即 `.gsb` 里要写的字节序列 | ast, rpn, funcs, result |
| `expression/eval.ts` | RPN 栈机：只认 f64，引用交给 `RefResolver` 回调；token 上限在此收口 | rpn, funcs, limits, result |
| `objects/types.ts` | `ObjType` 枚举，**与 3.5 / `.gsb` 的 `type` 字段同一份编码**；**65 个成员**（M6 追加 `0x0054 BOW_INTERIOR`、M7 追加 0x0006–0x000a 与 0x0023、M8 追加 0x0014–0x001a / 0x0024–0x0027 / 0x0033–0x0035、M8b 追加 0x001b–0x001c / 0x0036，只追加不改既有语义） | — |
| `objects/params.ts` | 各类型的「构造定义私有数据」，与 8.4 各 payload 一一对应；**M5-E2 起另管「哪一型有哪几格可改的数」这一张唯一表**（`NumField` / `numFieldsOf` / `withNumField`，2.5 的参数四格 + 2.7 的采样 / 区间 / 深度），面板行、画布滑块、迭代表三条路认的是同一批键；**`AngleBisectorParams { branch }`**（第 7.1 节的尾部追加） | types, geometry/vec2, geometry/measure, expression/rpn, result |
| `objects/evaluate.ts` | 58 个纯求值器注册表 `EVALUATORS`：`(parents 几何, params, env, graph) → Result<Geometry>`；`env`（父 id/类型）只被 CALCULATION、LOCUS 与 ITERATION 使用（`Scene` 的 `NEEDS_PARENT_ENV` 决定要不要为这一帧构建它），
`graph`（`SampleGraph`）只被 LOCUS 与 ITERATION 使用。3.5 共 42 个类型，其余 7 个（`TEXT` `LABEL` `IMAGE` `ACTION_BUTTON` `CUSTOM_TOOL_INSTANCE` `COORD_SYSTEM` `GRID`）**尚无求值器**：`evaluate` 查不到即返回 `unsupported` + `evaluator_not_implemented`，走的是正常失败通道而不是抛异常 | geometry/*, graph（类型）, expression/eval, params, types, limits, result |
| `objects/scene.ts` | 内核门面：对象表 + 依赖图 + 状态机 + 脏传播 + 两个拖动入口 + **只读虚拟求值通道 `evalVirtual`**（实现 `SampleGraph`，轨迹采样与迭代展开共用，见第 5.5 节）+ **`replaceDefinition`**（M5-E2：parents 与 params 夹在同一次重算里一起换，迭代表换深度来源用） | graph, objects |
| `index.ts` | 对外 barrel（M2 起 UI/IO 只能从这里取内核符号，避免深层 import） | — |

`src/io/gsb/` 当前文件与职责（依赖方向：`doc → chunks/record → payload/expr → bytes/utf8/crc32 → model/fault`，
对内核只有一条边——`../../core/index`，`grep -rnE "from '[^.]" src` 在 `src/` 全树无结果）：

| 文件 | 职责 | 对应 `FORMAT.md` |
|---|---|---|
| `fault.ts` | io 自己的 `Fault` / `ReadReport`（**不复用内核 `Degenerate`**：失败的是字节流，不是几何方程） | 第 19 节 |
| `utf8.ts` | 手写 UTF-8 编解码：WHATWG「每个坏序列一个 U+FFFD」、孤立代理编码成 U+FFFD | 第 6 节 |
| `bytes.ts` | 小端定宽读写 + STR + `*Sat` 饱和 + `*Or` 缺省读法；**写越界抛、读越界粘性错误不抛** | 第 1、6、16 节 |
| `crc32.ts` | 反射 CRC32（`0xEDB88320`），零依赖 | 第 5 节 |
| `frame.ts` | 32 字节头 + chunk 走帧 + 四个推导值 + 宽松模式的分岔口；`VERSION_MINOR = 1`（M5-E2 的 `DOCS.default_decimals`） | 第 2–4 节 |
| `model.ts` | 文档模型（`GsbDocument` / `ObjectRecord` / `StyleRecord`…）、默认值、`classifyType`（判据取 `EVALUATORS`，不另立名单）；`DocsRecord` 多一格 `defaultDecimals`（u8，默认 2） | 第 7–12、18 节 |
| `chunks.ts` | META / DOCS / VIEW / PAGE 的 payload；PAGE 截断只停手不弃页；**`DOCS` 尾部追加 `default_decimals` u8，`decodeDocs` 用 `u8Or(2)` 兼容旧文件** | 第 7–9 节 |
| `record.ts` | OBJECT 记录 + STYLE；记录无总长前缀这条演进边界在此固化 | 第 10–12 节 |
| `payload.ts` | 58 个类型的 payload；第 7 章全部追加字段的编解码（含 `ANGLE_BISECTOR.branch` 的 `u16Or(0)` 与 `BOW_INTERIOR` 的空 payload） | 第 13 节 |
| `expr.ts` | 8.7 的 RPN 字节 + 求值层枚举收口 | 第 14–15 节 |
| `doc.ts` | `read()` / `write()`：两趟扫描取 DOCS、报告装配、opaque 保留、写出顺序 | 第 19–21 节 |
| `link.ts` | `PageRecord ↔ Scene`：`loadObjects` 是唯一入口，被丢对象清单在 `LinkedPage.dropped` | 第 18 节 |

**序列化层不认识几何真值**：它只搬运定义与缓存，`read()` 全程不碰内核（两层的失败域不同——
「字节读不出来」vs「对象装不进场景」）。装回场景后由 `Scene.loadObjects` 做一次 `recompute()`，
其结果与从零重算逐位相同（3.3），所以**文件里的缓存字段读入即丢**（第 9 节 #38）。

`src/render/` 当前文件与职责（M4 已完成；依赖方向 `display → text → theme`、`snap → hit → viewport → theme`，
对内核只走 `../core/…`，**不 import `io/`**——第 9 节 #51）：

| 文件 | 职责 | 钉住的本文裁决 |
|---|---|---|
| `theme.ts` | 全部像素量与配色的唯一来源（命中容差、光晕、虚线预览、网格配色与密度上限、内部填充与降级不透明度、色觉友好默认调色板、坐标系尺寸、**参数滑块的轨道长与拇指半径**）+ u32 RGBA ↔ CSS 串 | #48、#55、#59、#119、禁止事项 4 |
| `viewport.ts` | 7.1 的视口变换：world↔screen、y 翻转只此一处、`pxToWorld` 容差换算、锚点缩放、适应窗口、dpr | #49、#52 |
| `hit.ts` | 第 5 章的命中测试：四档优先级 + `z_order` + 距离排序，各类几何的最近点，参数 t 取内核 `paramOf`。`HitTarget.sliderPx` 把参数轨道一并带出（画上的轨与命中的轨是同一块矩形，状态机因此不必自己再量，#119）；**`insideBow()` 用角平分线方向的弦判据区分弓形与扇形内部**，θ > π 时同一条公式自动包含圆心 | #49、#119、#125 |
| `snap.ts` | 4.3 的吸附：网格无条件取整、对象按阈值、对象优先；只方形格 | #50 |
| `text.ts` | 7.3 的文本布局缓存：`TextCache.layout(content, style)` → 行盒与行宽，key 含 dpr、FIFO 上限、dpr 变更整张作废；量度本身是注入的 `TextMeasurer` 回调 | #62 |
| `display.ts` | 7.2 的显示列表：`Scene` 状态 + 视口 + 文档口径 → 扁平 `DrawOp[]`（按图层序，`Bucket` 结构保证高亮与预览恒在最上），含内部填充、降级、层级配色、单位后缀、网格与坐标系、自动标签、无限线裁剪、视口剔除、`sameDisplayFrame`。**参数滑块的几何只在这里算**（`sliderOf` 出轨道与拇指矩形、`sliderValueAt` 出像素 ↔ 数值；区间不在这里读 params，它是内核求值附带的 `MeasureGeom.range`，#119）；**`isInterior()` 认得 `BOW_INTERIOR`，`interiorPath`/`outlinePath` 对它画「弧 + 弦」而不是「两条半径 + 弧」** | #53–#63、#119、#125 |
| `canvas2d.ts` | 显示列表的 Canvas2D 执行器：**结构化**声明 `CanvasTarget`（不 import DOM），dpr 只从 `setTransform` 出场一次，逐条指令写全样式；另给 `makeCanvasMeasurer` 把真实上下文包成 `TextMeasurer` | #64–#68 |
| `svg.ts` | **SVG 导出后端**（M6，#63 预留的「换后端复用同一份列表就是白拿」）：`svgOf(ops, {width,height,background?})` 把 `fill`/`stroke`/`text` 翻成按 `DrawLayer` 分组的 `<g data-layer>`；路径段含 `arc` → SVG `A`（先补一段 `L` 到弧起点对齐 Canvas 的隐式连线、`sweep`/`large-arc` 标志、整圆拆两个半圆）；所有字符串 XML 转义（标签来自文档，不转义就是注入口），非有限数字整段跳过。纯字符串输出，归主 tsconfig（连 `document` 这个名字都写不出来） | #63 / #126 |

**渲染层不认识文档格式**：`snap.ts` 要的是 `SnapOptions{enabled,toGrid,toObject,gridSpacing}`，
不是 `DOCS` 的四个字段；`hit.ts` 要的是 `HitTarget{geometry,zOrder,filled,…}`，不是 `ObjectRecord`；
`display.ts` 要的是 `DisplayStyle` / `DisplayDocs`（颜色已是 u32、线型与点样式是渲染层自己的字符串联合），
不是 `STYLE` / `DOCS` 记录。
映射由应用层（M4-F 的 `src/document/`）做。于是格式加一个 snap 位不会波及渲染层，
渲染层改容差也不会波及格式——与第 9 节 #45「失败域各自归属」是同一条纪律的两个方向。

**渲染层不认识 DOM**：主 `tsconfig.json` 的 `lib` 只有 `ES2022`——这条既是 3.1 的纯度守卫（内核与渲染层拿不到
`document`），也是「显示列表与执行器都能用录制桩在 node 里钉死」的前提。`canvas2d.ts` 因此**自己声明**
`CanvasTarget`（`CanvasRenderingContext2D` 的结构子集）而不是引用 DOM 类型，桩与真实上下文喂同一个接口。
剩下的风险是「桩满足了，真浏览器未必满足」，它由 `src/shell/canvas_contract.ts` 在编译期收口：
那一小块 DOM 代码走第二份配置 `tsconfig.web.json`（`lib` 加 `DOM`，主配置 `exclude` 掉 `src/shell`），
`npm run typecheck:web` 检查 `CanvasRenderingContext2D extends CanvasTarget` 成立、且
`canvas.getContext('2d')` 能原样交给执行器。裁决见第 9 节 #64。

`src/interaction/` 当前文件与职责（M4-E 已落地；依赖方向 `machine → tools → slots`、`machine → apply → core/Scene`，
对内核与渲染层都只走相对路径，**没有任何平台 import**）：

| 文件 | 职责 | 钉住的本文裁决 |
|---|---|---|
| `events.ts` | 平台中立的事件结构：`PointerInput` / `WheelInput` / `KeyInput` / `CursorKind` 与三个构造辅助。DOM 的 `PointerEvent` 不进交互层，折成中立结构是外壳的活 | #69 |
| `slots.ts` | 第 5 章的槽位判收：`slotAccepts`（类型级）与 `slotRejectReason`（几何级，退化对象与「空白里变不出数」都在这里拒掉）、`nextSlot`、`describeSignature`（状态栏文案）、`implicitPointReason` | #70、#73 |
| `tool.ts` | 工具描述符 `Tool`、三条行为通路 `ToolBehavior`、每次事件重给的 `ToolContext`、`ToolResult`（九个字段的必填契约）、`ToolInput` 与 `SlotFilling`（含 `implicit`） | #70、#73 |
| `tools.ts` | 60 条工具的数据表（M6 的 `INTERIOR_TOOLS` 多一行弓形内部）：签名、`arity`、`paramsFactory`；`defaultPreview` 把「已装槽 + 悬停」当成最后一个父项喂给**内核**求值，`implicitFilling` 是空处落点的唯一判据。**空签名的 `freePoint` 是这张表的下界**（新建参数：一次点击即一整件事，`PARAMETER_DEFAULTS` 是那四格的唯一来源，#119） | #70、#72、#73、#119 |
| `intents.ts` | `ToolIntent`（用户做了什么）与 `ConstructionParent = number \| Vec2`（父项可以是「本次顺手新建的点的位置」）。`liveParam` / `endParam` 是滑块的两帧，与 `liveMove` / `endMove` 同一对：中间帧只改文档、松手那一帧才配记账（#119） | #72、#73、#119 |
| `machine.ts` | 唯一的状态机：`idle/collect/ready/dragPoint/dragSlider/boxSelect/pan` 七相、三条行为通路、拖动组、框选方向、锚点缩放与平移、Space 临时抓手、4.6 的快捷键。只发 intent，不改文档。`TYPE_LABELS` 在这里（撤销菜单与状态栏的中文名，**必须覆盖整个 `ObjType`**，#120） | #70–#73、#119、#120 |
| `apply.ts` | intent → `Scene` 的唯一通道：隐式自由点的先建与失败整批回滚、退化构造的 `ok:false` 上报、`liveMove` 与 `endMove` 的分界（进不进撤销栈由 `src/command/intents.ts` 判，M5-A ✅）。滑块的批次里**目标可能已经不在了**（撤销掉那一格、或换了页），这种情况只跳过这一条而不是让整批失败——一次指针抬起不该有能力弄坏文档（3.3） | #72、#73、#119 |

**交互层不认识 DOM，也不认识命令**：它收到的坐标已经是画布 CSS 像素、发出的东西只是「用户想做什么」，
视口公式住在 `render/viewport.ts`（7.1），撤销条目住在命令层（第 6 章，M5-A 的 `src/command/`）。
于是 3.1 要求的那台「可单测的状态机」是真的在 node 里跑：`test/interaction/helpers.ts` 的 Harness
**套在 `Page` 上**（M4-F 的裁决 #75），用例里只剩「点哪儿、期待什么」，而「按当前几何重建命中表、
应用 intent、写回视口、分配配色与标签」这一整套由外壳与脚手架**共用**的那份 `Page` 完成。
代价是脚手架不再能自由地简化：外壳少接一根线，交互测试当场就红——这正是这一节想要的效果。

`src/document/` 当前文件与职责（M4-F 落地的应用层，M5-B 起多页容器住在同一层；依赖 `core` + `render` + `io`，**不 import DOM**）：

| 文件 | 职责 | 钉住的本文裁决 |
|---|---|---|
| `page.ts` | 一页文档状态的唯一所有者：`Scene` + `Viewport` + 选择集 + 每对象显示 meta（配色游标、标签、flags）+ `apply()`/`add()` 两个变更入口；`targets()` 给命中表、`items()` 给显示列表。`rename()` 是页名唯一的写入口（改名走内容命令而不是清单命令，#108）。**`setNumField()` 是「可改数字格」唯一的写入口**：一格一个键、写**原始数**、非该型对象按身份跳过，画布滑块与面板共用内核 `withNumField`（#119 / M5-E2）。**`setIterationDepthSource()`**（M5-E2）把「深度由哪个参数控制」的 parents 与 params 一次装回（`Scene.replaceDefinition`）。**默认小数位不再是 `Caliber` 上一格独立的内存字段**：真值就是 `DocsRecord.defaultDecimals`，`Page.defaultDecimals` 只是它的夹取读出口，快照/撤销随 `docs` 一起走（#121） | #75、#98、#29、#119、#121 |
| `map.ts` | 文档记录 ↔ 渲染配置的映射：`PAGE_FLAG` 位与 `VIEW.grid_mode` 合成 `GridConfig`/`AxesConfig`（两者缺一不可）、`DOCS` → `SnapOptions`、`OBJ_FLAG` → `HitTarget.locked`、标签与配色默认值 | #51、#74、#76 |
| `document.ts` | **多页容器**（2.11）：页清单（次序 + 当前页 + 每一页的实例）、页号水位、**一份 `Caliber` 发给每一页**、画布尺寸扇出给所有页、`.gsb` 的整体装配与写回（`opaque` 那几条不解释的 chunk 原样带走）。五种页面操作（`newPage`/`duplicate`/`remove`/`move`/`gotoIndex`）都是「改一次清单」，命令由 `command/pages.ts` 记；容器**不写界面文案**，删不掉最后一页时返回 `false` 让外壳说话。**M5-E2：`fromGsb` 不再把 `defaultDecimals` 硬编回 2，`Caliber` 只剩那一份 `docs`，文件里的 u8 由此真正生效** | #102、#103、#106、#107、#121 |
| `fragment.ts` | **剪贴板上的一块碎片**（2.12 的复制 / 剪切 / 粘贴 / 原地复制，M5-C）：`captureFragment`（取**上游闭包**、按 `idsInDepOrder()` 拍成拓扑序、算出 `center`，`picked` 单独留着给状态栏那句「连带 N 个前置」用）、`installFragment`（粘贴与原地复制共用：换号 → 搬位置 → `page.paste` → 标签撞车收拾 → 选中新的一批，父没落地的格连带它的依赖者一起判 `dropped`）、`positionOf`（**「哪个字段是位置」这张表只有一份**：自由点看坐标、变换看字面中心、度量 / 参数 / 计算看锚点）、`duplicateTarget` + `DUPLICATE_OFFSET_PX`（按屏幕像素挪）。新对象由 `page.paste` 走 id 水位认领，所以碎片自己不需要带 id 段；这一层**不碰 `History`**，「一条命令」的形状归外壳 | #110、#111、#112、#113、#100 |
| `animation.ts` | **统一动画时钟**（2.15，M5-D）：① 词汇表与算术：`AnimLoop`（一次 / 循环 / 往返）、`AnimEase`（四条曲线，端点严格取 0 与 1）、`loopShape`/`easeCurve`/`trackValue`（`from + (to-from)·ease(loop(clock×倍率÷时长))`，**按区间绝对算，与对象此刻是多少无关**，否则「停止时装回」与「多轨共用一个时钟」都无从谈起）；② **驱动量判据只在这一处**（`animatableOf`）——2.15 那两句原话对应两种驱动：`PARAMETER` 的 `value`（区间取 `[min,max]`，`min>=max` 与非有限一律不给）与 `POINT_ON_PATH` 的 `t`（定义域取 `domainOf(宿主)`，直线 / 射线那种无限定义域不给：没有尽头就没有「走完一格」），其余对象（自由点是 2.9 的「移动」、度量与计算是求值出来的）给 null；`writeAnimValue` 写的是**原始数**，夹区间与吸附仍是求值口径的事（#29 的分工）；③ `Animator`——一个 `clock` + 一张 `configs`（会话）+ 一张 `baseline`（播放之前的原值），`start`/`pause`/`stop`/`toggle`/`advance`/`frames`/`rebase`/`halt`/`forget`。**这一层是纯的**：没有 DOM、没有 rAF、没有 `performance.now()`，时间由调用者递进来（外壳递墙钟差、测试递任意秒数），所以「播放三秒后参数落在哪」可以在 node 里逐帧核对（3.1 的同一条纪律）；`MAX_FRAME_SECONDS=0.25` 夹住每一帧，后台标签页回来那一下不该让画面抽一下；`advance` 只写 params、**一帧都不进撤销栈**（禁止事项 3 换了主语），全部 'once' 走完就自己 `stop()` | #116、#117、#118、#29 |

`src/command/` 当前文件与职责（M5-A 落地的命令层，agents.md 第 6 章；M5-B 加了 `pages.ts`。
依赖方向 `intents → edit → state`、`intents → drag_anchor → state`、`pages → edit`，
对文档只走 `../document/page` 与 `../document/document`（后者只是 `PageSet` 那个类型），**没有平台 import，也没有第二条修改文档的路**）：

| 文件 | 职责 | 钉住的本文裁决 |
|---|---|---|
| `state.ts` | 最小状态快照这一份数据本身：`Snapshot{page, objects}`、`affectedIds`（= 依赖闭包，「最小」二字的实现）、`capture`（只读、`Geometry` 存引用）、`install`（删除按逆拓扑序、装回按快照记录的父序、最后写页级字段）、`sameSnapshots`（params/geometry/degenerate 比引用、meta 比值 → 空操作免记账）、`touchedIds`。**M5-E2：`PageState` 不再单列 `defaultDecimals`，`sameDocs()` 比的是 `docs` 里那一格**——两份会漂移的账从根上少一份（#121） | #98、#100、#121 |
| `edit.ts` | `Command` 接口原样形状 + `commit()`：事前快照 → 跑 → 事后快照 → 等价就不记账 → `push`。**新对象靠 id 水位认领而不是靠调用方汇报**（画歪一笔时 `applyIntent` 报 `ok:false`，可那个退化对象照旧留在文档里，3.3 要求它有效过）；`EditCommand.do`/`undo` 都是赋值，`coalesceWith` 折出「最早事前 → 最新事后」那一格；重做之后 `relabelCollisions` 只收拾自动标签。**M5-B 把两个方向都改成收清单**（`PageSet`）而不是收 `Page`，并交出 `resolves(set)`：那一页没了就落不下去（#104） | #99、#100、#104 |
| `intents.ts` | 意图批次 → 命令（禁止事项 3 的唯一落点）：`stackable` 认 `construct` / `endMove` / `endSlide` / `endParam`——**拖一个滑块与拖一个端点在这张表里是同一件事**，所以中途一格不记、松手记一格、同一格连着拖两下并成一格、Esc 装回这四条只需要在这里说一次（#119）；表里认不出的批次直接应用、**一段记账都不做**；`describe` 是「撤销 移动 A」那一句的唯一生产者（第 6 章留给 `label` 的显示位）；混着 `select` 与 `live*` 的常态批次在这里分开判 | #72、#101、#119 |
| `drag_anchor.ts` | 拖动的事前快照：第一帧 `live*` 进来时拍下（含后代闭包），松手那一批交进 `commit` 当 `before`；没等到松手就换了别的事（Esc、点了别处、一个空批次）时**装回去**，因为那一段位移在栈上没有记录 | #101 |
| `pages.ts` | **清单命令**（2.11 的五种页面操作 + 第 207 行「页面操作也必须可撤销」）：一格 `ListState` = 页序 + 当前页 + **每一页的实例**，所以撤销「删除页面」装回的是同一页而不是新造的一页（#103，代价：那一页在栈消失前不回收）。`installList` 三步顺序不能换：按目标次序 attach（已在是挪、不在是从快照装回）→ **倒着**摘掉目标里没有的 → 最后写当前页。`resolves` 恒真（它落的正是「哪几页存在」）、`coalesceWith` 恒 null（「新建 3 个页面」折成一步会让人以为剩下两个是别处来的） | #103、#104、#108 |
| `history.ts` | 撤销栈本体（2.16）：`MAX_ENTRIES = 512` 从栈底丢最早的、`push` 清空未来、`undoLabel`/`redoLabel` 给菜单、**一条跨页的时间线**（每格记 `pageId`）。M5-B 起两个方向都收 `PageSet`：「落不落得下去」由命令自己回答（`resolves`），跳过并丢弃那一条判据因此只住在一处 | #98、#104 |

**这一层不判断几何、不重算任何东西**：撤销与重做都是「把某一格装回去」（#100），
所以 3.3 的「恢复逐位相同」在这里是靠引用同一对象成立的，不是靠求值器可逆——
反向操作那条路要求「参数回到原值 ⇒ 几何相同」，而撤销一条拖动时别的对象也可能已经变过，那个前提根本不成立。
两个缺陷是这一层的测试（`test/command/intents.test.ts`）在写出来当场揪出的，node 侧原有 1021 条断言都没碰到：
① 拖动撤销只回到上一帧（事前快照拍晚了）；② 没松手的那段拖动留下一个撤销不到的位移（空批次绕过了命令层）。
`ListState` 那一格与 `Snapshot` 是**两份不同形状的快照**，这不是冗余而是判据不同：前者要的是「哪几页存在、按什么次序、看着哪一页」，
把页内容整个抄一份既做不到（页里的 `Geometry` 是引用，复制就违背 #100），也没必要（页没了，它的内容命令自然作废，`History` 跳过那一格）。

`src/ui/`（M4-G-1）——**UI 层是纯数据，一个 DOM 节点都不生成**。它的全部职责是把「界面上有什么」摊平成可被测试搜索的结构，
外壳（M4-G-2 ✅）只负责把这些数据画出来并把点击折回 `UiAction`：

| 文件 | 职责 | 钉住的本文裁决 |
|---|---|---|
| `action.ts` | 唯一的动作词汇表 `UiAction`（工具 / 页面位 / 面板 / 视图 / 选择 / 对象 / 模式 / 页签 / 历史 / 对话框十类）+ `actionKey()`（只取「区分意图」的字段）+ `actionMatches()`；`PANEL_IDS`、`PAGE_FLAG_NAMES`、`GRID_MODE_NAMES` 均从下游表反推，不重抄。**M5-E2 给 `object` 加了 `op:'iterationSource'`（迭代表换深度来源）** | #84、#122 |
| `menu.ts` | 八个菜单（顺序即 4.5 菜单栏）+ **由 `ALL_TOOLS` 按 `ObjType` 段推导的工具项**（`TYPE_RANGES` / `menuIdOfTool` / `orphanTools`）+ 五面摊平 `ALL_ENTRIES` + 可达性查询基础设施（`pathsFor` / `minSteps` / `pathOf` / `labelOfActionKey`，无步数上限；原 4.1 的 `CAPABILITIES` / `reachableWithin()` 已随纪律废止删除）+ `contextMenuFor()` 右键分派 + `collectPending()` 台账 | #83、#70、#72。**M10** 工具项按 `ui/tool_groups.ts` 的语义分组投影，组内 (target,id) 序、组间分组表序，组标题挂每组首项的 `groupTitle`、每项带 `groupId`；不插入独立标题项，项数仍 ≡ 工具数 |
| `tool_groups.ts` | **M10 工具语义分组表**（#133）：13 个语义组（选择与点 / 线 / 圆 / 多边形 / 基础构造 / 三角形的心 / 三角形的线与圆 / 射影与反演 / 弧与内部 / 轨迹 / 度量 / 参数 / 变换）覆盖全部 60 条工具，每组声明所属菜单。**纯数据、零依赖**，按 `id` 引用工具表，不 import `menu.ts` / `tools.ts` 避免循环；`test/ui/tool_groups.test.ts` 用「覆盖恰好 60 条、组内菜单归属一致、组首项带 groupTitle」三道守卫逼着新增工具必须归类。折叠态不在这里（属 `Chrome` 的会话视图状态） | #70、#84、#133 |
| `panel.ts` | 属性面板分组与对象列表行：`traitsOf()` 按 `Geometry['kind']` **全函数分派**（新增几何种类会编译报错，而不是漏一批行），每行携带自己的 `ids` 而非当前选择集；布尔行携带 `'toggle'` 而不是 `on: !当前值`——行不知道也不该知道此刻的值是什么（#94）；口径字段留给对话框。**M5-D**：`animRows()` 把 2.15 那一组（报名 / 时长 / 循环 / 缓动 / 当前值 / 默认区间）也当数据投影，每行显式带上自己那一格的 id；`动画速度` 行显示的是**此刻生效的倍率**而不是文件里那个数——8.4 的 `anim_speed` 用 0 表达「没配过」，而 0 摆在 `min 0.1` 的输入框里看着就像坏了（#116）。**M5-E1**：`numberRows()` 那四行显示的是**求值之后**的数——payload 里躺着 3.4、行里读出来 3.5（步长 0.5），这一落差是 #29 的分工而不是显示 bug，测试就钉在这个落差上。**M5-E2**：`numberRows()` 接管全部「可改数字格」（2.5 的四格 + 2.7 的采样 / 区间 / 深度），有哪几格由内核 `numFieldsOf` 说、行不另数类型清单；`NUM_FIELD_LABELS` 的键是整个 `NumField` union，内核加一格而这里漏名字就编译红；**`iterationGroups()` 给「迭代表…」对话框供行**，与属性面板的深度行共用同一条 `op:'param'` 动作 | #2、#84、#87、#94、#116、#119、#122 |
| `shortcuts.ts` | 4.6 的默认键表：工具字母只取 `Tool.defaultShortcut`，其余键按 `actionKey` 给；`normalizeKeys()`（`Ctrl++` 这类尾随空段）、`isBindable()`、`shortcutCollisions()`、`unbindable()` | 4.6 / #86 |
| `prefs.ts` | 4.2 的界面偏好：版本 + 键名、`PANEL_SIZE_LIMITS`（本文唯一的面板像素量）、`sanitize()` 在存储边界上收口、`resetLayout()` 保留快捷键、`prefKeyPaths()` 供「与文档字段不相交」的断言。`dock` 与 `tools.height` 两项**持久化但今天不参与排版**，界面对此明说而不是留活控件（#97） | #85、#86 |

`src/shell/` 与 `tools/`（唯一允许碰 DOM / Node 平台的这一小块，走 `tsconfig.web.json`）：

| 文件 | 职责 |
|---|---|
| `app.ts` | DOM 事件 → `events.ts` 的中立结构 → 状态机 → `commitIntents`（**每一个事件都交过去，空批次也不例外**，见 #101）→ 显示列表 → Canvas2D；长按、双指折成一条 wheel、状态栏与错误行、`report()`（文档状态 + 每层绘制操作数 + `page{id,index,count,names}`，M5-B 起清单也要可断言）；`Escape` 的唯一去处；`dragAnchor` 与 `history` 两个字段是外壳唯一持有的账。**「这是第几页」只有容器一份账**：`page` 是 `docRef.current` 的读出口，`fitCanvas` 走 `setCanvasSize` 扇出，`undo`/`redo` 之后 `jump(step.pageId)` 把画面跳到它发生的那一页（#105）。M5-C 起外壳还持有**指针在哪**这一格：`onPointerMove` 与 `onPointerDown` 都写 `lastPointer`（一次触摸只有 down/up 没有 move，只接 move 会让手机上的 Ctrl+V 落在从未移动过的地方），`pastePoint()` 把它换算成世界点、`clientOfWorld()` 反向换算给验收脚本——**这一对公式在这里只有一份**，`report()`/`ui` 都读它（#113 / 7.1）。**M5-D** 起这里还多两样：① **时钟的泵**——`pumpAnim()` 用 `requestAnimationFrame` 量墙钟差、`tickAnim(dt)` 把这一帧递进 `anim.advance()`（放完「一次」那句说明在这里说，因为它同时是 `stop()` 唯一那个自动触发点）；② **改文档之前先装回**——`commit` / `commitPage` / `gotoPage` / `undo` / `redo` / `accept()`（工具落下的那一下）每一道入口的第一步都是 `freezeAnim()`，`resetPage()` 用的是它的加强版 `halt()`（装回 + 忘掉那本按 id 记的账），而 `jump()` 只管忘、不管装回——基线已经由上游那道闸处理过了；于是「动画不改变文件数据」（2.15）在界面上的落点不是播放时不写字（内核本来就不写），而是**任何一次真正的文档变更之前，画面已经交还给文档**；平移缩放不装回，因为它们不改文档（#98）。换页与换文档额外 `forget()`：账本是按页内 id 记的（#117）。**M5-E1** 起滑块这条通路也吃同一套：指针抬起前每一帧都过 `commitIntents`，而那一句之前就是 `freezeAnim()`（于是播放中抓滑块必然先把画面交还给文档），另外多一个 `sliderClientOf()`——它从 `page.targets()` 那张表出发，验收脚本读的轨道与画出来的是同一块（#119） |
| `host.ts` | `ShellHost` 接口：外壳交给界面层的全部能力（`run` / `commit` / `commitPage` / `gotoPage` / `doc` / `undo` / `redo` / `undoLabel` / `redoLabel` / `panelInput` / `setPrefs` / `setPresentation` / `notice` / `setTool` / `openDialog` / `refresh`，M5-C 加 `fragment` / `setFragment` / `pastePoint`，**M6 写出侧加只读的 `exports`**）。界面代码只认这几个字，因此面板可换 DOM 也可换假对象——`test/shell/actions.test.ts` 换的正是这个假对象，那里连 DOM 都没有，但 `commit` 与 `commitPage` 是真的（换成假的那这些测试就只是在测假账本）。`doc` 给出去是为了**读**清单（标签栏数格数、动作读 `index`），写清单一律走 `commitPage`；`gotoPage` 刻意与它分家，见 #108。剪贴板那三格是**会话状态的两个读写口 + 一个查询口**：`fragment`/`setFragment` 只在动作层用，`pastePoint` 是「指针此刻在世界上的哪儿」，换算住在 `app.ts` 而不是这里（#110 / #113）。**M6 读入侧再加 `openGsb(bytes, name?)`：换纸要清时间线、忘动画账，不是一格内容命令，刻意不进 `run`（#127，与 #126 同一条界线） |
| `actions.ts` | **M4-G-2 的 dispatch**：`applyAction(host, action)` 把五种投影（菜单 / 面板 / 右键 / 快捷键 / 图标栏）与对话框发来的同一个 `UiAction` 折成一次 `Page` / machine 公开调用（#84）；文档走这里、偏好走 `setPrefs`，两条通道不交叉（#86）。布尔语义在这里落地：`'toggle'` / `'toggleCollapse'` / `'fontFlag'` 都是**进来之后才读模型**，所以 DOM 新旧不影响对错（#94）。M5-A 把 `{kind:'history'}` 那一类接上了：撤掉了什么、或者「没有可撤销的一步」，两条都要说话，菜单上那句从 `undoLabel()` 取。M5-B 接上 `{kind:'page'}` 那一类（`applyPage`）：**两族动作落在两个不同的登记处**——新建 / 复制 / 删除 / 左移 / 右移走 `commitPage`（进栈），上一步 / 下一步 / 点标签走 `gotoPage`（不进栈，#108），改名走 `commit`（页名是内容）；不带名字的改名是把人送去对话框而不是就地猜一个名字，与 `mode:font` 同一条（#87）。M5-C 接上 `{kind:'selection'}` 的剪贴板四条（`applyClipboard`）：**复制一格都不占**（不改文档的操作若占了栈，Ctrl+Z 第一次按下去画面纹丝不动，用户以为撤销坏了）；**剪切是一条命令**，碎片在这里装好、删的却只有选中的那几格，级联由依赖图决定，而状态栏必须把「贴回来的是哪一批 / 撤回来的是哪一批」分开说清（#111）；**粘贴吃剪贴板、原地复制吃当前选择集**，两者共用 `installFragment` 而各取自己的碎片、各算自己的落点（#113 / #115）；四条每一支都吭一声，因为剪贴板是看不见的那一格。**M5-D** 接上 `{kind:'anim'}`（`applyAnim`）：**报名只认 `animatableOf` 给的那两种驱动量**——混合选择时滤掉其余并说清滤掉的原因，这里不再数一遍类型表，否则「什么能动画」就有了第二份账；**逐格配置（起点 / 终点 / 时长 / 循环 / 缓动 / 倍率）一条都不碰文档、也不占撤销栈**（#116），而 **「记录当前状态」是唯一那条走 `commit` 的路**：先取 `anim.frames()`，再让 `host.commit` 的第一句闸把基线装回去（于是那格的事前快照与动画无关），写进这一帧，`rebase()` 把记下来的这份认成新的「播放之前」，最后 `start()` 接着放——它不是暂停的别名（#118）；播放 / 暂停 / 停止 / 倍率每一支都要报告，因为时钟是界面外的一台机器，用户看不见它在不在走。**M5-E1** 接上 `{kind:'object',op:'param',field}`：四行各写自己那一格（值 / 最小值 / 最大值 / 步长），传的是**原始数**，撤销标签就是「最大值 5」那一句；没选中对象时它说「先选中对象」而不是静默什么都不做。**M5-E2** 把同一支扩到全部 `NumField`（采样段数 / 取样区间 / 迭代深度），并接上 `{kind:'object',op:'iterationSource'}`：把控件里的字符串折回参数 id 或 0，`Page` 收口合法性（不是参数 / 不存在 / 成环都整格跳过），一次 `host.commit` 把 parents 与 params 一起记进栈（#122） |
| `panel_input.ts` | 把 `Page` + 演示态收成 `panelInputOf()` 一份快照：面板与右键菜单都读它，不各自遍历文档。参数那四格（`value` / `min` / `max` / `step`，键表 `NUM_FIELD_LABELS` 在 `ui/panel.ts`）只有 `PARAMETER` 给得出，面板那四行因此出现或消失——判据在这里，不在行的渲染里（#119）。**M5-E2：`numbersOf()` 读内核 `numFieldsOf(type)` 抄出该型全部可改数字格**（值取 payload 原样，不取求值结果），`iterationOf()` 给迭代表供 `depthSource` / `initialCount`；深度由参数代管时那一格带 `readonlyReason`，面板据此画「带理由的只读行」而不是灰框（#122） |
| `chrome.ts` | 4.5 的界面外壳：菜单栏 / 图标栏 / 可折叠面板 / 标签页 / 状态栏。菜单与工具栏、图标栏与面板可见性都是 `src/ui` 数据的投影，不是第二份清单；**标签栏是页清单的投影**（`buildTabs` 每页一格 + 一个 ＋，`syncTabs` 只在 `order().join(',')` 真的变了时重建，`syncTitles` 每次重量页名 / `active` / `aria-current`；「第 N / M 页 · 页号 P」写进 `title` 而不是格子里——页号是不复用的，排查「撤销到哪一页去了」时只有它靠得住，#103）；点击标签只发 `{kind:'page',op:'goto'}`，不在这里改容器（#84 / #108）；`syncReadout` 给「px/单位 · 选中/总数 · 网格图案」（#91），指针读数走 `refreshReadout()` 只重写那一格（60 帧/秒的数字不该触发整栏重建）；`placePop()` 把浮层夹进视口、放不下就滚（#95）；`applyLayout()` 给三条区带挂/摘 `hidden` 并由 CSS `:has()` 让轨道一起塌（#96），图标栏常备那颗齿轮作为菜单栏关掉时的退路（#96）；面板像素只从 `UiPrefs` 出来写进 CSS 变量，拖动期间只改变量、松手才落盘（#86），`tools` 那条无人读取的 `--tools-h` 已删（#97） |
| `row_control.ts` | 一行属性 → 一个控件。`isEditingIn()` 是 #93 的焦点守卫：值已写进模型，但用户正在这个控件里打字时不重画。勾选框把行给的Action 原样发出、不自补 `on`（#94）；`disabled` 那格是「有这一行但此刻改不了」的唯一表达，文案说清为什么（#97）。**M5-E2：数字框的空输入折成 `null` 而不是 0**（取样区间两端「没填 = 用整条定义域」），字符串进动作、由外壳判哪几格收得到 null（#122） |
| `dialogs.ts` | 对话框层：卡片每次整张重建（界面上不存在「对话框里的值」这一份副本），可见性由 `render()` 自己开关；`toolOptions` / 各构造参数 / 标签 / 迭代都从这里进 `applyAction`。**M5-D 的「动画…」（`display:animate`）落地了**：`animateBody()` 的组直接取 `animationGroups(host.panelInput())`，与属性面板那一组**同一个来源**（对话框不发明对象，判据仍是 `animatableOf`）——播放器一组 + 每一格驱动量一组，不能当驱动的对象不开组；逐格配置只在这里、菜单上不平铺，因为对象有几格是运行时的事，平铺出去就是 N×6 项而 4.1 的两步可达按项数算（#87 给「网格间距」开的同一条口子）；卡尾那句话说明谁进文件谁属会话（#116）。「偏好设置…」是 4.2 的编辑器：区带三条勾选 + 每块面板显隐 / 折叠 / 停靠 / 宽高，`patch()` 从此刻的 `host.prefs` 起底而不是从建卡时那份（#94 的同一判据），停靠与工具栏高渲染成带理由的只读行（#97）。「重命名页面…」是 `{kind:'page',op:'rename'}` 不带值那一下的去处：一句话要打字，就地猜一个名字不如把他送到能打字的地方（与 `mode:font` 同一条）。**M5-E2 的「迭代表…」（`dialog:iterTable`）落地**：`iterBody()` 的行取 `iterationGroups(host.panelInput())`，与属性面板的深度行同一条 `op:'param'`；`help:iter` 不再是 `pending` 占位。同时给所有对话框控件收口一条 `run()`：先 `host.run` 再**强制** `render()`——`open()` 会把焦点落在第一个输入控件上，`refresh()` 的焦点守卫（#93）因此会跳过动作后的重画，而控件发出的 `change`/`click` 是一次已经做完的决定；少了这一下，迭代表把深度交给参数之后「迭代深度」仍显示成可编辑的数字框（浏览器验收第 168 条抓到的正是这个，#123）。**M6 写出侧**把 `save` / `saveAs` / `exportPng` / `copyImage` 四张卡片从「这一步还没有接通」换成真表单（文件名 / 格式 / 分辨率倍率），按钮从 `host.exports` 拿字节、交给 `exports.ts` 的平台动作；四张卡都不改文档、不进撤销栈（#126）。**M6 读入侧**把 `open` 也换成真卡片（常驻 `<input type="file">` → `readGsbFile` → `host.openGsb`）；导出卡片在桌面壳下多一颗「导出 PDF」，浏览器里不摆（#97 / #127） |
| `prefs_store.ts` | 4.2 的落盘：`localStorage` 只当字节袋，`sanitize()` 在读出口收口（#85）；「重置界面布局」走 `resetLayout()` 保留快捷键 |
| `exports.ts` | **M6 写出 / 读入的平台动作**（#126 / #127）：`gsbBytesOf` = `write(doc.toGsb(defaultMeta()))`、`svgTextOf` = `svgOf(frame)`、`pngBytesOf`（离屏 canvas 重放同一帧，`dpr = scale` 实现 2.17 的分辨率倍率）、`outputBytes`（**按 `desktopBridge()` 分叉**：Electron 走原生保存对话框写盘、浏览器走 `<a download>`，带 `seq` 探针让验收等异步 PNG 落地）、`readGsbFile`（File → 字节，两边共用 `<input type="file">`）、`pdfBytesOf`（只在桌面壳有 `printToPDF`）、`copyPng`。编码全是纯函数 / 现有来源，平台差异只在两个分叉点 | #86 / #110 / #126 / #127 |
| `desktop.ts` | **平台桥的形状与探测**（#127）：`DesktopBridge` 声明 preload 用 `contextBridge` 注入的四个方法（`saveFile` / `loadPrefs` / `savePrefs` / `printToPdf`），`desktopBridge()` 返回 `window.desktop ?? null`。不 import electron、不引用它的类型，主项目的 tsconfig 因此一行不用改；「打开」刻意不进桥（`<input type="file">` 两边都弹原生对话框） | #86 / #127 |
| `main.ts` | 装配点：按 id 取节点、读 URL 参数、起 `App`、挂 `window.__app`；只有这一个文件做全局 DOM 查找。**M6** 在 `window.desktop` 存在时把偏好 store 换成 userData 的 `prefs.json`（`desktopPrefsStore` shim），`prefs_store.ts` 一行未改（#86 / #127） |
| `scenarios.ts` | 第 11 节验收 1 / 验收 2 的可驱动场景：装配走 `Page.add`，**变化一律走真实 pointer 事件**；取景相机按画布宽度取整数比例（#92）。**M5-E2 加 `aggregate` 场景**：一条有效轨迹、一组有效迭代、一个可当深度来源的参数，两条聚合求值通路都不是空跑，供构造参数行 / 迭代表 / 默认小数位的浏览器断言用 |
| `canvas_contract.ts` | #64 的编译期契约（`CanvasRenderingContext2D` 满足 `CanvasTarget`） |
| `desktop/` | **Electron 桌面壳**（#127，独立 `package.json`，electron 45.2.3 只住这里）：`main.mjs` 用 `startServer(0)` 起同一份转译器再 `BrowserWindow.loadURL`，IPC 实现原生保存对话框 / userData 偏好 / `printToPDF`；`preload.mjs` 用 `contextBridge` 注入 `window.desktop`；`verify.mjs` 在主进程内用 `executeJavaScript` 跑 8 条冒烟断言（`npm run verify:desktop`，X server 上真启动）。root 下需 `--no-sandbox`，生产打包应去掉 | 2.17 / #86 / #127。**`pack.mjs`**（#128）复制 dist 成 `dist-desktop/dsg-sketchpad` 可执行文件，产物自身再跑一遍 8/8 |
| `../tools/devserver.mjs` | 零依赖静态服务器：Node 内置 `module.stripTypeScriptTypes` 现场转译 `.ts`，相对裸 specifier 改写成服务器绝对 URL |
| `../tools/shot.mjs` | 零依赖 CDP 驱动：headless Chrome + Node 内置 `WebSocket`/`fetch`，派发事件、读 `report()`、截图；**219 条断言**（M4-F 验收 1/2 + M4-G-3 界面 + M5-A `checkHistory` + M5-B `checkPages` 第 76–92 项 + M5-C `checkClipboard` 第 93–113 项 + M5-D `checkAnimation` 第 114–140 项 + M5-E1 `checkParameter` 第 141–160 项 + **M5-E2 + M6 的 `checkM5E2` 第 161–173 项** + **M6 写出侧 `checkM6Export` 第 174–184 项**：保存 / SVG / PNG / 复制为图片、台账空表、PDF 按钮按平台显隐 + **M6 读入侧 `checkM6Open` 第 185–189 项**：真实 File 注入、换纸与会话状态、损坏容错 + **M7 专业构造 `checkTriangle` 第 190–195 项**：六对象有效性、几何与公式一致、菜单可达、拖动联动 + **M8 预设工具 `checkAdvanced` 第 196–202 项**：十四对象有效性、三类几何与公式一致、菜单可达、拖动联动 + **M8b `checkM8b` 第 203–208 项**：三个新对象有效性、公式一致、菜单可达、拖动联动 + **M10 `checkToolGroups` 第 209–218 项**：构造菜单六个语义组标题 / 默认全展开 / 36 项不丢、点标题折叠该组且按钮仍在 DOM、折叠态跨菜单重建保持、深层工具仍可点、工具箱按组分区与折叠）。桌面壳另有 `desktop/verify.mjs` 的 8 条冒烟断言，跑在同一份页面上 |

**测试不许有自己的公式**：`tools.test.ts` 用 `?raw` 读入 `machine.ts` 源码、剥掉注释后扫描
「不存在按工具 id 的比较」——#70 是个架构承诺，不是一条只能靠 review 守住的口头约定。

**表达式层不认识几何**：`expression/eval.ts` 的引用取值是一个 `RefResolver = (id, role) => Result<number>` 回调，
由 `objects/evaluate.ts` 用父对象表实现。因此 `src/core/expression/` 的依赖只有 `result / tolerance / limits`，
可以脱离对象图单独测试（`expression.test.ts` 用一个桩回调跑完整条管线），也不会把 ObjType 拖进解析器。
「栈上的数 = 画布上显示的数」：角度量在 `resolveRef` 里按**本表达式**的口径换算，其余一律 f64（第 9 节 #26）。

**零平台依赖的验证方式**：`grep -rnE "from '[^.]" src/core` 无结果——`src/core` 里的每一条 import 都是相对路径且只指向 core 内部，
因此不存在 Electron / DOM / Node 模块混入的可能。所有测试直接 import `src/core/*` 驱动，无 DOM、无渲染。
同一条扫描对 `src/interaction` 与 `src/document` 也无结果（第 1 节），这是 3.1 把交互层排在内核之旁、却不许它碰平台的兑现方式。

2×3 仿射矩阵（`.gsb` 8.4 的 `matrix f64[6]`，行主序）在 **M1 故意不出现**：M1 没有任何消费者，留着就是死代码。
它在 M2-B 与 `TRANSFORM_IMAGE` 求值器同批落地，并遵循「矩阵只表达相似变换」这一裁决（第 7.5 节）。

---

## 4. 关键数据结构

```ts
// 失败词汇表：求值永不抛异常（第 12 章禁止项）
type DegenerateReason =
  | 'no_intersection' | 'coincident' | 'zero_radius' | 'out_of_domain'
  | 'collinear' | 'upstream_invalid' | 'missing_parent' | 'invalid_input'
  | 'undefined_expression' | 'limit_exceeded' | 'unsupported' | 'numeric';
type Result<T> = { ok: true; value: T } | { ok: false; error: Degenerate };
```

`invalid_input` 的用途值得单独说明：依赖图的结构性非法（父 id 不存在、成环、params 类型不匹配）**不是几何退化**，
不能记作 `missing_parent`（会误导属性面板显示「父对象丢失」）。因此这类失败一律 `invalid_input` + `detail` 携带机器可读原因。

```ts
// 求值结果（3.4），区别于「构造定义」= type + parents + params
type Geometry =
  | { kind: 'point'; p } | { kind: 'segment'|'ray'|'line'|'vector'; a; b }
  | { kind: 'circle'; center; r } | { kind: 'arc'; center; r; a0; a1 }
  | { kind: 'polygon'; pts; closed } | { kind: 'text'; anchor; text }
  | { kind: 'image'; quad } | { kind: 'locus'; curves: Vec2[][] }
  | { kind: 'iteration'; levels: Geometry[][] }
  | { kind: 'measure'; values; text; anchor } | { kind: 'button'; anchor; label };
```

- `locus.curves` 是**曲线数组**而不是单条折线：被追踪对象是圆时，「圆的轨迹」是这一族圆的**并集边界**，
  它可以是**多条互不相连**的曲线（上下两支包络 + 无包络区段的成员圆；`locus.test.ts` 的胶囊形用例给出 4 条）。
  每条曲线已经过 `simplifyCurve` 降采样，渲染层直接描点即可；`geometryEquals` 递归到点级，
  因此 3.3 的「恢复一致」对轨迹同样成立——采样必须是纯函数，任何隐藏状态都会在这里暴露。
- `iteration.levels[i]` 是第 `i+1` 次映射后的**映象集合**（按 parents 里映象的顺序对齐），
  `levels[0]` 是第一次映射的结果，初象本身不在 levels 里（它就是 parents 的前 `initialCount` 个对象，画一遍就够）。
  内核只存几何层级，「自动分级着色」的颜色由渲染层按 `level` 下标取（第 9 节 #13 的同一条口径）。

- `measure.values` 是**数组**而不是标量：2.5 的「点的坐标」一个对象承载两个数（x, y），
  单值度量长度为 1、坐标度量长度为 2。不设 `value` 便捷字段是为了避免两个字段互相漂移；
  需要标量的地方（`MEASURE_RATIO` 的输入、`CIRCLE_CR` 的半径、M2-C 的表达式引用）显式检查长度为 1，
  否则返回 `unsupported`——「坐标度量被当成一个数用」这类错误因此不可能静默发生。
- 角度量的 `values` **一律存弧度**（内核唯一的角度口径），`text` 才按 `params.angleUnit` 换算成 `60.00°`。
  这样 M2-C 的表达式引擎读到的数值与 `sin/cos` 的弧度上下文天然一致。

- 弧统一为 **从 `a0` 逆时针扫到 `a1`**；`span≈0` 与 `span≈2π` 都表示整圆，**内核不存在「空弧」**这一状态。
- **`ArcGeom` 上的 `bow?: true` 是「内部解释」标记，不是新 kind**（第 7.4 节）：裸弧、`SECTOR_INTERIOR`
  与 `BOW_INTERIOR` 三种对象求出来的都是同一条 `arc`，区别只在填充时另一条边界是两条半径还是弦。
  扇形没有标记（它是默认解释），弓形带标记；`geometryEquals` 把标记算进逐位比较，求值器新建而非原地改父几何。
- `Geometry` 全部字段 `readonly`，求值器只能新建对象，不能原地改父对象的几何——这是「恢复一致」成立的前提。

```ts
// 场景节点（scene.ts）
type ObjState = 'valid' | 'invalid' | 'stale';
interface ObjNode {
  readonly id: number;        // u32，页内自增且不复用
  params: Params;             // 构造定义私有数据
  parents: readonly number[];
  geometry: Geometry | null;  // invalid/stale 时冻结为上一次有效结果
  state: ObjState;
  degenerate: Degenerate | null;
}
```

`params`/`parents` 可变是刻意的：它们只能经 `Scene.setParams` / `Scene.setParents` 修改，这两个方法负责脏标记与重算。
直接改字段会绕过求值，属于内部约定，注释已标注。

---

## 5. 依赖图算法与求值传播

### 5.1 结构

`DepGraph` 只存拓扑关系（`parentMap` / `childMap` 两个 `Map<id, id[]>` 与缓存的 `order`），不存几何；
`Scene` 只存对象表与求值状态。二者分离使环检测可被单独测试（`test/core/graph.test.ts`，17 例）。

### 5.2 拓扑序：缓存 + 增量拼接 + 惰性重建

- `addNode`：若已有缓存序 `order`，新节点插在**其最晚父对象之后**
  （`at = max(order.indexOf(p))`，`order.splice(at+1, 0, id)`）。这是 O(n) 但无 Kahn 重跑，构造密集时省掉主要开销。
- `detachNode`：原位删除，序仍然有效。
- `setParents`：先做环检测（从新父集合出发沿 children 闭包能否回到自身），成功则 `order = null`，
  下次 `topo()` 触发 Kahn 重建，**按 id 升序入队**保证重建结果确定可复现（否则同一文件的两次载入可能得到不同绘制序）。
- Kahn 重建正常情况必定排空全部节点；若排不空（只可能是内部不变量被破坏），退化为「按 id 升序」而不是抛异常，
  保证求值仍能跑完并让属性面板暴露问题。

### 5.3 脏传播与重算

```
拖动 id → setParams → subtreeOf(id) 全部标脏 → 按缓存 topo() 遍历，只重算脏节点
```

- `movePoint(id, p)`：自由点入口（铁律 2）。
- `slideOnPath(id, worldPos)`：路径点入口，`paramOf` 投影 + `clampParam` 夹回定义域，再走 `setParams`。
- 每个父对象只被读取一次几何，每个节点每帧至多求值一次；实测代价见第 1 节表。

### 5.4 无效状态的传播规则

```ts
父不存在        → stale + missing_parent
父非 valid      → stale + upstream_invalid（**跳过求值**，几何冻结）
父几何为 null   → stale + upstream_invalid:no_geometry
自身求值失败    → invalid + 求值器给出的 reason（几何冻结）
```

「跳过求值」而非「用冻结几何继续求值」是必要的：冻结几何已与参数脱钩，继续算会产出**看似合理实则错误**的下游对象，
违反三原则中的「保持依赖关系正确」。代价是下游会连锁 stale，这正是期望表现（属性面板能显示「上游无效」而非孤立地显示一个错值）。

### 5.5 虚拟求值通道 `evalVirtual`（轨迹与迭代共用）

轨迹采样与迭代展开要做的是同一件事：**把某个叶子对象的 params 临时换成别的值，重算它下游的一小子树，
但不写回场景**。这两处若各写一份「按 id 递归求值」的实现，就会各有一套 stale 口径——3.3 的一致性要求只有一份实现能满足。
因此这条通道挂在依赖图上（`SampleGraph` 接口：`evalVirtual` / `node` / `dependsOn`，`Scene` 实现它）：

```
evalVirtual(targets, overrides):
  closure = targets 的祖先闭包                      // 只有这些节点可能影响结果
  影响区  = closure ∩ subtreeOf(被覆写者)            // 其余节点直接用缓存几何
  自拓扑序遍历：脏→ evaluateVirtual（父几何取自虚拟结果表）；不脏→ 取 node.geometry
```

- **只读**：不改 `node.geometry`、不改 `state`、不置脏标记。拖动一帧的代价仍是 O(脏子树)，
  不会因为「某对象挂了条轨迹」就退化成整图重算。
- **覆写只有两种**（`Override`）：`{kind:'params'}` 任意类型的 params 替换（轨迹的驱动点走这条），
  `{kind:'pos'}` 位置替换（迭代的初象走这条）。`pos` 只对被覆写为 **FREE_POINT / POINT_ON_PATH** 的节点有意义：
  前者直接写坐标，后者用 `paramOf` 把世界点投影回参数再 `clampParam`——与 `slideOnPath` 同一个口径，
  于是「迭代里覆写一个路径点」和「用户把它拖到那个位置」求出同一个 t。其余类型 → `unsupported / override_not_positionable`。
- **一次采样/展开的 plan 有单槽缓存**，键是 (targets, overridden ids)：轨迹的 2048 次采样与迭代的 12 次展开
  都在同一组目标上反复求值，拓扑与影响区只算一次。
- **不可重入**：`Scene.sampling` 标志使嵌套的 `evalVirtual` 返回 `unsupported / sample_not_reentrant`。
  当前**没有合法的构造能触发它**——聚合几何的 `kind` 是 `locus`/`iteration`，任何消费者在 kind 检查处就已拒绝，
  所以这条守卫是给共用通道本身的结构性保护（未来的动画驱动、轨迹的轨迹），不是死代码分支的测试对象。
- **求值失败按 3.3 上报，不中断采样**：轨迹把第一个失败采样记为 `firstError`，若一个可用采样都没有才整体上抛该错误；
  迭代把失败级截断（`levels` 只保留成功展开的层），但**第一级就失败**时不截断而是报错——那一层都没有，
  「截断」会伪装成一个合法的空迭代。

---

## 6. 路径参数化：对规范的刻意放宽

`agents.md` 2.1 表述为「附着在线段/射线/直线/圆/弧/多边形边界上，**以参数 t ∈ [0,1] 或角度存储**」。
但射线与无限直线上的点**无法**用 `[0,1]` 表达（射线上可以无限远，直线上可以负向）；
另外「整圆」在 `ArcGeom` 里以 `span≈0` 表示，它的参数域必须与圆一致。裁决如下（`path.ts` 的模块注释与本表同源）：

| 宿主 | 参数定义域 | `t` 的几何含义 |
|---|---|---|
| 线段 / 向量 | `[0, 1]` | `A + t·(B−A)` |
| 射线 | `[0, +∞)` | 同上（`t = 1` 处为 B） |
| 直线 | `(−∞, +∞)` | 同上 |
| 圆 | `[0, 1)` **环绕** | 角度 `t·2π`（自 +x 起逆时针） |
| 弧（普通） | `[0, 1]` | `a0 + t·sweep(a0,a1)`，`sweep` 恒为逆时针且落在 `[0, 2π)` |
| 弧（首尾同角 = 整圆） | `[0, 1)` **环绕** | 按整圆处理：`a0 + t·2π` |
| 多边形边界 | `[0, n]`（**环绕**，周期 n） | 第 `i` 条边由 `floor(t)` 选出，末边回到首顶点 |

- `.gsb` 的 `POINT_ON_PATH` payload 是 `t f64`（8.4），**天然容纳无界值，无需改格式**；读取器不得断言 `0 ≤ t ≤ 1`。
- 定义域与环绕性由 `domainOf(g)` 单一来源给出，UI 滑块、模糊测试、读文件校验共用它，避免多处硬编码 `[0,1]`。
- 「首尾同角 = 整圆」是第 4 节的 `ArcGeom` 约定（内核不存在空弧）。`path.ts` 必须与 `intersect.ts` 的角度域判定同一口径，
  否则整圆弧上的路径点会卡在起点不动——这条一致性由 `path.test.ts` 钉住。
- `clampParam`：线段/向量/普通弧夹回 `[0,1]`；射线夹回 `[0,∞)`；直线原样；圆与整圆弧按 `mod 1` 环绕。
  环绕分支用的是**周期 `max − min`**而不是硬编码 1，否则多边形边界（周期 n）的环绕会把点压回第一条边。
- 多边形边界的 `paramOf` 逐边做夹到 `[0,1]` 的最小二乘投影并取最近边，因此相邻顶点重合（零长度边）不会除零，
  路径点也永远留在边界上——拖动它不会脱离宿主（`path.test.ts` 与 `scene.test.ts` 各钉一条）。
- `paramOf`（世界点 → 参数）：线段/向量/弧在投影越出路径时返回**较近端点**的参数，射线负向夹回 `t = 0`，直线原样返回——
  这样鼠标把路径点拖出线段外时它「贴在线端」，符合 Sketchpad 手感，且拖动结果永远合法。

---

## 7. 规范缺口及其对格式的影响（七处）

> **M3-E 定稿说明**：下面七处的字段方案已全部落进 `FORMAT.md` 第 13 节，字节口径以 `FORMAT.md` 为准。
> 其中一处口径在定稿时**收紧**了：本节早前的草稿写「追加字段只 bump `version_minor`」，
> 而 8.9 给 minor 的语义是「有更多未知 chunk / 更长 payload 需要旧读取器忽略」——
> payload 尾部追加**本身就被 `payload_len` 定住所容纳**，旧读取器不需要任何新版本知识就能读，
> 因此 M3 时期 `version_minor` 恒为 `0`。
> **M5-E2 把这个数升到了 `1`**：`DOCS.default_decimals` 虽也是尾部追加，但旧读取器「打开再另存为」时会把
> 它 `drain()` 掉，文件头必须如实声明自己带着这一格（第 1 节的版本口径、`FORMAT.md` 第 2 / 20 / 21 节）。
> 这不是对上述收紧的推翻——payload 内的追加（含 M6 的 `ANGLE_BISECTOR.branch`）仍不 bump minor，
> 只有「另存为会丢字段」的那一类才需要让 minor 说真话。
> 另一条相关纪律：写出时**不沿用**文件头里读到的更大 minor，一律写本实现支持的版本——
> 尾部追加字段在旧版本重存时已被 `drain()` 丢弃，让 minor 说真话比保留它诚实（`FORMAT.md` 第 20、21 节）。

### 7.1 两线定义的角平分线需要 `branch`

2.3 要求角平分线支持「三点定义的角，**或两条线定义的角**」。两线相交给出两条互相垂直的平分线，
必须记录选了哪一条，而 8.4 中 `PERPENDICULAR/PARALLEL/ANGLE_BISECTOR` 的 payload 为空。

- **M1–M5 的内核行为**：三点形式完整实现；两线形式返回 `err('unsupported', { why: 'two_line_bisector_needs_branch' })`，
  **不猜测分支**（猜测会让拖动时两条平分线来回跳变，违反几何一致性）。
- **M6 已落地**（登记在 `FORMAT.md` 第 13.4 节）：在 `ANGLE_BISECTOR` payload **尾部追加** `branch u16`。
  依据 8.4 的前向兼容规则：旧文件 `payload_len` 不含新字段 → 读取时按默认 `branch = 0`（`u16Or(0)`，不记错误）；
  新文件 `payload_len` 变长 → 旧读取器按 `payload_len` 跳过剩余字节，仍能正常读取其余对象。
  因此该扩展**不需要** bump `version_major`，按上面的定稿说明也不需要 bump `version_minor`。
  求值器里两支分别是两条线单位方向之和 / 之差（彼此垂直），交点取 `intersect()` 的规范化第一个解；
  `branch` 越界（不是 0/1）按 `invalid_input/bisector_branch` 拒掉而不是夹取，三点形式不读这一格。
  工具 `angle-bisector` 的 `paramsFactory` 给 `branch: 0`，于是从 UI 构造的三点形式与旧文件逐位一致。

### 7.2 `ARC_3P` 的端点标签信息会丢失

2.3 的三点弧：p1 为起点、p2 过弧中、p3 为终点，且「从 p1 到 p3」的**方向是有语义的**（决定劣弧/优弧）。
内核的 `Geometry.arc` 统一表示为「从 `a0` 逆时针扫到 `a1`」（第 4 节），因此：

- 求值器先算外接圆，取 `start/end` 的归一化角，判断 p2 是否落在 `start→end` 的逆时针扫域内；
  落在则 `a0=start, a1=end`，否则交换首尾。这样**点集始终正确**（p2 一定在弧上）。
- 代价：`(p1,p2,p3)` 与 `(p3,p2,p1)` 得到**同一个** `Geometry.arc`（仅 `a0/a1` 赋值顺序不同、数值相同），
  「哪个端点是起点」这一标签信息不存储。
- `FORMAT.md` 裁决：`ARC_3P` 保持空 payload（8.4 不变）。起点方向**由 parents 顺序决定**，
  载入时按本节的规范化规则重建 `a0/a1` 即可完全确定，无需新增字段。
  UI 侧要改变弧的方向，正确操作是交换 parents（`setParents`），而不是改一个隐藏的 branch——这与 2.10「自定义工具」的参数顺序语义一致。

### 7.3 `MEASURE_*` 的 payload 缺位置与角度口径

2.5 明确「度量对象本身是画布上的可见对象（可拖动位置、可设置小数位数、可隐藏）」，
但 8.4 的 `MEASURE_*` payload 只有 `decimals u8` + `unit_override STR`——**没有位置字段**，
也没有 2.5 要求的「0°–180° 或 0°–360° 可配置」的开关。同一批缺口还牵连 `OBJECT` 记录头：它没有通用的 anchor 字段
（只有 `TEXT` 在自己的 payload 里带 `anchor_x/anchor_y`）。

裁决（已写入 `FORMAT.md` 第 13 节，均为**尾部追加**，依据 8.4 前向兼容规则）：

```
MEASURE_*（全部 8 种）:
  decimals u8
  unit_override STR
  anchor_x f64, anchor_y f64     ← 追加；旧文件缺失 → 默认 (0,0)，UI 首次放置时给落点

MEASURE_ANGLE 额外:
  angle_unit u8                  ← 0=度 1=弧度；旧文件缺失 → 取 DOCS.angle_unit
  full_circle u8                 ← 0=[0,π] 1=[0,2π)；旧文件缺失 → 默认 0
```

- `unit_override` 内核**不读**（`MeasureParams` 里没有该字段）：cm/px/无单位 是文档级显示口径（`DOCS.default_unit`），
  属渲染层。内核文本只保证「数值 + 角度后缀」，见第 9 节 #13。字段在 M3 落地时随读取器一起加入。
- 「角度存弧度、文本才换算」的规则见第 4 节，因此 `angle_unit` 只影响 `text`，不影响 `values`，
  切换单位**不会**改变依赖该度量的下游对象（避免一个显示设置引发全图重算）。

### 7.4 「弓形内部」没有类型编号（M6 已补号）

2.3 把「扇形内部、**弓形内部**、圆内部」并列为对象，但 3.5 的区域类型原本只有
`POLYGON_INTERIOR / CIRCLE_INTERIOR / SECTOR_INTERIOR`。弓形（弦与弧围成的区域）的面积 `½r²(θ − sinθ)`
当时没有可挂载的对象类型，因此 M2-A **不实现**弓形（此前 `measure.ts` 里写过的 `bowArea` 因无消费者已删除）。
M6 补上 `0x0054` 之后本节记录的是当时的缺口与现在的落地口径。

- 影响面：2.3 的该条子项在 M4 之前无法从 UI 构造，属于可见的功能缺口，不是内部不一致。
- **M6 已落地**：`3.5` 追加 `0x0054 BOW_INTERIOR  parents: [arc]`（编号只追加，符合 8.9 的「不改变既有语义」），
  空 payload；`bowArea(g) = ½r²(θ − sinθ)` 与 `bowPerimeter(g) = rθ + 2r·sin(θ/2)` 落在 `measure.ts`，
  `MEASURE_AREA` / `MEASURE_PERIMETER` 各多一个分支。`INTERIOR_TOOLS` 加一行工具，
  构造菜单里的「弓形内部」是工具表投影出来的（工具表 36 → 37 条，`TYPE_RANGES` 的 0x0051–53 扩到 0x0054）。
- **几何表示的关键裁决**：不给 `Geometry` 新增 `bow` kind，而是**复用 `ArcGeom` + 一个 `bow?: true` 标记**。
  理由是 `SECTOR_INTERIOR` 本来就把父对象 echo 成 `arc`——扇形与弓形的边界弧是同一条，
  差别只在「另一条边界是两条半径还是弦」。若新开 kind，`traitsOf` / `transformGeometry` / `path.ts` /
  `slots.ts` / `display.ts` 五处 `switch (g.kind)` 都要长一个分支，而它们对弓形的正确行为**本来就是把 arc 怎么处理就怎么处理**。
  标记让分叉只落在四个真正不同的地方：`MEASURE_AREA`/`MEASURE_PERIMETER` 的公式、
  `interiorPath`/`outlinePath` 的弦、`hit.ts` 的 `insideBow()`、`geometryEquals` 的逐位比较。
  代价是 `ArcGeom` 多一个可选字段，因此 `geometryEquals` 必须把它算进去，否则 3.3 的恢复判据会把
  扇形与弓形误判为同一份几何（测试专门钉住这一条）。
- `insideBow()` 的判据：点在圆内、落在弧的角域内，且 `(q−c)·u ≥ r·cos(θ/2)`（u 是角平分线方向）。
  θ > π 时 `cos(θ/2) < 0`，圆心本身也满足，优弓形包含圆心这一事实由同一条公式给出，不需要第二套分支。
- **注意**：8.9 的前向兼容只覆盖「未知 chunk」与「超长 payload」两种情况，**没有规定旧读取器遇到未知 `type` 编号时怎么办**。
  `OBJECT` 记录自带 `payload_len`，因此旧读取器可以整条跳过而不错位读后续字节，但被跳过对象的 children 会悬空。
  M3 已裁决（`FORMAT.md` 第 18 节，落地在 `model.classifyType` + `record.decodeRecord`）：
  **跳过该对象、保留其全部字节、依赖者按铁律 2 级联缺席、报告 `foreign_<why>` 与 `LinkedPage.dropped`**。
  既不「跳过即丢字节」（那会让未来的数据被今天一次另存为洗掉），也不「整页作废」（损失远大于一个对象）。
  本节的 `BOW_INTERIOR` 补号因此不需要任何格式层改动：旧读取器会把它当作 `unknown_type` 保留下来。

### 7.5 `TRANSFORM_IMAGE` 没有「变换」对象类型，8.4 的 matrix 是缓存而非定义

2.6 要求四种变换（平移/旋转/缩放/反射）且「变换作用于点、线类、圆、弧、多边形、文本——全部支持」，
3.5 把类型写成 `TRANSFORM_IMAGE parents: [source..., transform]`，8.4 的 payload 是
`transform_type u8` + `matrix f64[6]`。三处凑不出一个完整定义：**没有独立的变换对象类型**，
所以「transform」这个父对象只能是*提供参数的对象*（向量、角度度量、比值度量、镜像线/点）；
而 `matrix` 若是真值，就无法解释 2.6 的「按角度对象旋转」（矩阵里没有角度对象的引用）。

裁决（M2-B 定，已写入 `FORMAT.md` 第 13 节，均为尾部追加）：

```
TRANSFORM_IMAGE:
  transform_type u8        ← 8.4 既有：0=平移 1=旋转 2=缩放 3=反射
  matrix f64[6]            ← 8.4 既有：**缓存**，读取时可丢弃并重算（与 LOCUS 的 cached_polyline 同一口径）
  dx f64, dy f64           ← 追加：平移的直角字面增量（无向量父对象时生效）
  value f64                ← 追加：旋转弧度 / 缩放比值（无标量父对象时生效）
  center f64[2]            ← 追加：旋转与缩放的不动点中心（无点父对象时生效）
```

- **parents 布局固定为 `[source, ...args]`**：源永远是 `parents[0]`（内核一个对象只产出一个几何），
  多选由命令层（M5）展开成多个 `TRANSFORM_IMAGE`。args 的角色由**几何种类**唯一确定，不需要额外字段：
  点 = 中心/镜像点、度量 = 标量、向量 = 位移、线类 = 镜像轴。因此 8.4 的 `matrix` 与追加的四个字面值
  都能从「type + parents + 字面值」重现，读取端丢弃缓存矩阵不会丢信息。
- **只支持相似变换**（平移/旋转/缩放/反射及其组合）。剪切/一般仿射会把圆映成椭圆，而 3.4 的 `Geometry`
  里没有圆锥曲线可承载，硬做只能退化成多边形近似。因此 `mat2x3.ts` 的构造式全部保证线性部分是
  `s·R(θ)` 或 `s·R(φ)·F`，代码里不做「是否相似」的兜底校验（无消费者即不写）。
- **反射必须有镜像对象**：2.6 只给「关于点 / 关于直线」两种，0 个 args 无法确定镜像，判 `invalid_input/reflect_args`。
- **极坐标增量在内核之外**：2.6 的「按极坐标增量」与「按直角增量」在几何上等价，只是输入口径不同，
  因此内核只存 `dx/dy`；`(r, θ) → (r·cosθ, r·sinθ)` 的换算属 M5 的对话框（命令层），不进内核。
- **反向变换会镜像弧的遍历方向**：像弧作为**点集**正确，但 `pointAt(像, t) = apply(m, pointAt(原, 1−t))`
  （σ = −1 时）。为维持「从 a0 逆时针扫到 a1」的第 6 节约定，端点必须交换，`transform.test.ts` 用
  路径点等式钉住了这条性质。副作用：变换像弧上的 `POINT_ON_PATH` 参数是像自己的参数，
  与原弧上的 t 不构成同号关系——这是正确行为（每个对象拥有自己的参数），但用户若想要
  「原弧上那个点的像」，应当变换**那个点**而不是在新弧上取点。
- 像的不变式在 `transformGeometry` 里重新检查（有限性、端点可区分、半径 > 0）：
  极小比值 + 大坐标会让像的两个端点在 f64 里并成一点，这种情况判 `coincident/transform_collapsed`
  而不是画一条零长的「线」。

---

### 7.6 CALCULATION 缺位置与角度口径，PARAMETER 缺小数位；8.7 没给引用语法

3.5 写 `CALCULATION parents: [expr 中引用的对象]`、`PARAMETER parents: []`，2.5 要求
「任意表达式，引用已有度量值、参数、内置常量与函数」+「角度/弧度制切换」+「参数：滑块/动画，可设min/max/步长」。
但 8.4 的 payload 是 `CALCULATION: decimals u8, expr_len u32, expr` 与
`PARAMETER: value min max step animated anim_speed`，四处凑不齐一个完整定义：

1. CALCULATION 没有位置——2.5 要求计算结果同样是画布上可拖动的可见对象（`TEXT` 有 `anchor_x/anchor_y`，它没有）；
2. CALCULATION 没有角度口径——2.5 的制式切换必须在求值时生效，而 8.7 的 RPN 里根本没有「单位」这个概念；
3. PARAMETER 没有小数位——画布必须知道显示几位，8.4 只给了 value/min/max/step；
4. PARAMETER 也没有位置（它同样要在画布上显示成一个数）。

裁决（M2-C 定，已写入 `FORMAT.md` 第 13 节，全部**尾部追加**）：

```
CALCULATION:
  decimals u8          ← 8.4 既有
  expr_len u32         ← 8.4 既有
  expr u8[expr_len]    ← 8.4 既有（8.7 的 RPN 字节）
  anchor f64[2]        ← 追加
  angle_unit u8        ← 追加：0=度 1=弧度；旧文件缺字段时按 0（度）

PARAMETER:
  value f64, min f64, max f64, step f64, animated u8, anim_speed f64   ← 8.4 既有
  decimals u8          ← 追加；旧文件缺字段时按 2
  anchor f64[2]        ← 追加
```

- **`animated` / `anim_speed` 不进内核 Params**：与 `MEASURE_*` 的 `unit_override` 同一条口径
  （第 7.3 节）——无内核消费者的字段由序列化层按 8.4 写默认值，动画驱动属 2.15 / M5。
- **三个「角度口径」互不覆写**：`DOCS.angle_unit` 是文档默认（渲染层读），`MEASURE_ANGLE.params.angleUnit`
  是那个度量对象的显示口径（第 7.3 节），`CALCULATION.params.angleUnit` 是**这一个表达式**的解释口径。
  内核真值恒为弧度（第 4 节），因此 `values` 与 `PARAMETER` 的数值都不受任何口径影响。
- **8.7 只规定 `PUSH_MEASURE`/`PUSH_PARAM` 携带对象 id，没有规定源文本怎么写**。裁决：
  `#<id>` 引用度量值、`$<id>` 引用参数（两种写法对应两个 opcode，不能合并成一个符号）。
  id 是**页内对象 id**（3.2 且永不复用，第 9 节 #5），所以 M5 的对话框必须把用户键入的对象名
  （`l1`、`c2`）翻译成 id，并在删除后让引用自然失效；写进 `expr` 的字节始终是 id，不是名字。
- **引用不得越过依赖边界**：`expr` 里出现的每个 id 都必须在该对象的 `parents` 中，否则
  `missing_parent / expr_ref_not_parent`。这条规则让「拖动传播」与「删除级联」自动覆盖表达式，
  不需要表达式层再去查全局对象表（第 3 节：`expression/eval.ts` 完全不认识 ObjType）。
  M5 的计算器对话框负责**去重后**把引用的 id 收集成 parents（重复父对象会让 `DepGraph` 的入度与
  去重后的 childMap 口径打架，第 5.2 节）。
- **角色与类型必须匹配**：`$` 引用非 PARAMETER、`#` 引用 PARAMETER 都是结构错误
  → `invalid_input / expr_ref_role`；引用到的父对象若不是 `measure` 几何或不是标量，
  分别 `expr_ref_not_number` / `expr_ref_not_scalar`。宁可报错也不「猜一个值」，否则文本与画布会各说一套。

---

### 7.7 LOCUS 与 ITERATION：parents 布局没给、缓存字段装不下圆族边界

2.7 的原文是：轨迹 =「指定一个『驱动点』（必须是在某路径上的点）+ 一个『轨迹点』（依赖于驱动点的对象），采样驱动参数并绘制轨迹点的运动轨迹」，
迭代 =「定义『初象对象集合』→『映象对象集合』的映射，支持深度迭代（深度为常数或由参数对象控制），支持迭代产生的对象自动分级着色」。
3.5 给了 `LOCUS parents: [driver, traced]` 与 `ITERATION parents: [初象..., 映象...]`（**分组顺序与配对方式没说**），
8.4 给了 `sample_count / t_min / t_max / cached_polyline` 与 `depth / depth_source / initial_count / image_count`。
驱动点必须是路径点、轨迹点必须依赖驱动点这两条规范已经写明（内核照做，见第 9 节 #31/#32），凑不齐的是下面六处，
裁决如下（M2-D 定，已写入 `FORMAT.md` 第 13 节）：

**① 「圆的轨迹」在几何上是什么。** 2.7 把被追踪对象叫「轨迹**点**」，验收 3 追踪的却是一个**圆**（「以 C 为圆心过 A 作圆 → 对 C 生成该圆的轨迹」），
3.5 的 `traced` 也没限定种类。画板上那个图形既不是圆心的轨迹、也不是最后一个圆本身，
内核按**这一族圆的并集的边界**实现它：单参数圆族 `F_t: |x−c(t)|² = r(t)²` 的边界由包络给出——
记 `φ(t) = |x−c(t)|² − r(t)²`，令 `x = c + r·n`（`|n|=1`）代入 `∂φ/∂t = 0` 得 `n·c′ = −r′`，于是

```
k = −r′/|c′|,  s = √(1−k²),  n± = k·â ± s·b̂,  p± = c + r·n±     (â = c′/|c′|, b̂ = perp(â))
```

`|r′| > |c′|` 处 `s` 无实根 ⇒ 该处的圆整个被邻居吞掉，包络不存在，边界改由**该连续区段里半径最大的成员圆**承担；
落在族首/族尾的则用那一端的成员圆。**验收 3 恰好是这一类的极端**：圆心 C 在 AB 上匀速移动、半径 `|CA|` 同步增长，
`|r′| = |c′|` 处处成立 ⇒ 没有任何包络 ⇒ 并集边界就是「以 B 为圆心、`|AB|` 为半径」的那个大圆。
这不是实现的偷懒，是这一族圆的并集**真的**是一个圆盘——`locus.test.ts` 按这个结论钉住，
所以 M4 的渲染层画出来的轨迹与 2.7 的期望图形一致，而不是画出一个「不该存在的哑铃形」。

**② 差分不需要参数步长。** `k = −r′/|c′|` 是导数比值，等距采样下分子分母同时含 `Δt`、可约掉，
因此包络计算只用差分、不需要知道参数步长，也就不需要 `domainOf` 的周期信息参与（`locus.ts` 模块注释同源）。

**③ `cached_polyline` 装不下多分支边界，而且它是缓存不是定义。** 并集边界可能是多条互不相连的曲线（上/下包络 +
若干段成员圆，`locus.test.ts` 的胶囊形用例是 4 条），而 8.4 只有一段折线。与第 7.5 节把 `matrix` 定为缓存同一条口径：
**轨迹的定义是 `parents + 三个采样参数`，折线随时可以丢弃重算**。裁决是「8.4 字段保持原义 + 尾部追加其余曲线」，
旧读者只读第一条仍能画出（不完整的）轨迹：

```
LOCUS:
  sample_count u32, t_min f64, t_max f64                  ← 8.4 既有
  cached_polyline_len u32, cached_polyline f64[2*len]     ← 8.4 既有：只写**第一条**曲线；无缓存写 0
  cached_curve_count u16                                  ← 追加：其余曲线的条数，0 = 无追加字节
  { len u32, pts f64[2*len] } × cached_curve_count        ← 追加
```

**④ `t_min / t_max` 的「未指定」怎么编码。** 内核 `LocusParams` 用 `number | null`（null = 用宿主整个定义域），
f64 里没有 null。裁决：**用 ±INF 编码**——`t_min = −INF / t_max = +INF` 即 null。选它而不是 0/0 或哨小值，
因为 f64 的无穷是精确编码、永不可能与真实参数值混淆，而且语义自洽：无界宿主（直线）的定义域本来就是 ±INF，
写进去求值得到 `invalid_input / locus_domain_unbounded`，与内核要求「直线/射线上的轨迹必须显式给区间」是同一条规则，
读文件的用户看到的就是「你没给区间」而不是「区间被吞了」。
**翻译责任在读取器**：内核的 `number | null` 不接受 INF 当作「未指定」的别名（它会当成真实的无界区间去求值并报错），
所以 M3 的解码器必须先把 `t_min = −INF` / `t_max = +INF` 还原成 null，再交给 `Params`。

**⑤ `ITERATION.parents` 的两个集合怎么配对。** 3.5 只写 `[初象…, 映象…]`。裁决：**固定布局 `[初象 × initial_count,
映象 × initial_count, 深度参数?]`，两个集合按**下标一一对应**（第 `i` 个映象替代第 `i` 个初象）**，
深度参数存在时排最后**。只有一种对应方式能让映射自反馈（下一级把上一级映象的位置覆写到初象上），
任何「按类型猜配对」都会在初象与映象同类型时歧义。`image_count` 因此在内核里是**推导值** `= initial_count`：
写文件按推导值写，读文件发现 `image_count !== initial_count` 即视为 chunk 损坏（第 8 章的容错通道），不做「取较小者」的猜测。

**⑥ 「深度」的两条来源与 `depth_source = 0` 哨兵。** 8.4 用 `depth_source u32`，0 = 用 `depth` 字段，否则为 PARAMETER 的页内 id。
3.2 的 id 从 **1** 起自增且永不复用，所以 0 是安全哨兵。内核额外三条约束（都返回 `invalid_input`，不猜）：
提供深度的 PARAMETER **必须是最后一个父对象**（`iteration_depth_not_last_parent`——布局尾部唯一空位就是它，
出现两个深度源时「以谁为准」没有正确答案）、**必须确实是 PARAMETER 类型**（`iteration_depth_source_role`）、
求出的值**必须是整数**（`iteration_depth`：参数滑块给出 2.5 时不四舍五入成 3，因为「画半次迭代」没有定义）。

- **初象必须是可定位的点**（`FREE_POINT` / `POINT_ON_PATH`）：迭代的每一级都在覆写它的位置，
  覆写一个「由作图决定的点」（中点、交点）在语义上是伪造它的构造结果。映象必须是 `kind: 'point'` 的几何，
  且**至少有一个映象在依赖上真的用到某个初象**（`iteration_initial_unused`），否则用户会得到一组与初象无关的静止点。
- **失败级的处理**：第 `k` 级映象求值失败时截断到 `k−1` 级并标 valid（拖动穿过退化位置不该让整条迭代链消失，
  这是 3.3「冻结上一次有效结果」在层级结构上的形态）；**唯独第一级就失败**时整体报错——
  截断到 0 级会伪装成一个合法的空迭代。两种处理都在 `iteration.test.ts` 里各钉一条。
- **「迭代产生的对象自动分级着色」不进内核**：`levels` 的下标就是「级」，配色由渲染层按级号取（agents.md 2.7 明文要求的那个特性）。
  与第 9 节 #13「单位后缀不进内核」同一条口径——着色是显示口径，不是几何事实；因此 `geometryEquals` 比的是层级几何，
  M3 的往返测试也不必比配色。
- **轨迹与迭代都不写回场景**：采样与展开只经第 5.5 节的只读虚拟通道，`Scene` 里任何节点的 `geometry`/`state` 都不动，
  因此「迭代展开 12 层」不会在依赖图上产生 12 层脏标记，撤销栈也不会被展开过程污染（第 12 章禁止项 3）。

---

## 8. 数值约定

- **相对容差**：`|a−b| ≤ REL_EPS · scale`，`REL_EPS = 1e-10`。禁止 `Number.EPSILON` 这类绝对容差（第 12 章）。
  审计方式：`grep -rn "1e-\|Number.EPSILON\|0\.0000" src` 只应命中四个**无量纲**常量
  （`REL_EPS`、`ANG_EPS`、`intersect.ts` 的 `PARAM_TOL = 1e-9`（比较归一化路径参数，不是长度）、
  `limits.ts` 的 `LOCUS_RDP_RATIO = 1e-5`（降采样容差，用的尺度是曲线自身的大小，见 `downsample.ts` 的 `cloudScale`）；
  命中的其余行是注释文字里的量级举例）。判据是「这个数字有没有量纲」：有量纲的容差不允许出现在源码里。
- **量纲**（易错点，写进注释也写进这里）：长度判据的 `scale` 取特征长度；
  叉积/二次判别式这类长度² 判据的 `scale` 取**特征长度的平方**。
  角度判据用 `ANG_EPS = 1e-9`（弧度无量纲，且要吸收 `atan2` 的额外误差）。
- **数值稳定公式**：
  - 线×线：参数方程 / 齐次坐标求解，**不用斜率**，因此竖直直线无奇异。
  - 圆×线：稳定二次根对 `q = −(B + sign(B)·√disc)`，两根为 `q/A` 与 `C/q`，避免大数相减抵消。
  - 圆×圆：`h² = (r1 − a)(r1 + a)` 代替 `r1² − a²`，避免 `r1 ≈ a` 时的有效位丢失。
  - 三点圆（外心）：由 `|u| = |u−a| = |u−b|` 得 2×2 线性方程组，Cramer 解
    `ux = (|a|²·b.y − |b|²·a.y) / d`，`uy = (|b|²·a.x − |a|²·b.x) / d`。
    （这个公式曾写反分量，导致 3-4-5 直角三角形外心偏差 3.5；现由 `objects.test.ts` 钉住。）
  - 多边形面积（鞋带公式）：求和**必须含末→首的闭合边**。漏掉该项的公式在「一个顶点在原点」的样本上仍然给出正确值，
    因此 M2-A 的单测最初全绿；直到场景测试把三角形整体平移才暴露（面积差 3.75）。
    现由 `measure.test.ts` 的「面积对整体平移不变」用例钉住——这条性质才是鞋带公式的正确性判据，而不是单个数值。
- **多解分支的稳定性**：`intersect` 的命中点按 `(x, y)` **字典序**排序后返回，`branch` 即该序的索引。
  分支索引只有在两解「相遇并消失」（相切）时才可能互换，而相切本身就是退化时刻——此时返回单解并标 `tangent`。
- **恢复一致性**：`INTERSECTION` 在所选分支消失时返回 `err('no_intersection', { why: 'branch_vanished' })`，
  **不会自动降级到另一支**（降级会让对象悄悄改变身份，违反三原则）；用户通过设置 `branch` 显式切换。
- **`limit_exceeded` 的两类消费者**：表达式的三条上限（第 9 节 #30）与轨迹/迭代的五条闸门（第 2.7 节）已经占用这个 reason，
  2.14 的视口缩放阈值检查（M4）届时共用同一通道；`detail` 里必须带 `why` 与越界数值，UI 才能写出「深度 40 > 上限 12」而不是「出错了」。

---

## 9. 规范未覆盖细节的裁决记录

按结尾要求「按保持几何精确性、保持依赖关系正确、保持撤销可逆三原则自行决策并记录」：

| # | 问题 | 裁决 | 依据 |
|---|---|---|---|
| 1 | 无效对象能否作为新构造的输入？ | `Scene.isUsableInput(id)` = `state === 'valid'`；交互层据此禁用构造。内核本身也在 `evaluateNode` 拒绝（stale） | 3.3「无效对象不能作为后续构造的输入」 |
| 2 | 从未有效过的对象的几何？ | `geometry = null`（不是伪造一个默认值）。渲染层须容忍 `null` | 3.3 只承诺「保留上一次有效几何」，从未有效则无 |
| 3 | `setParams` 使对象变无效时，操作本身算成功吗？ | **算成功**，返回 `ok(id)`；「拖动到无解位置」是合法用户操作，不是 API 失败。失败原因在 `node.degenerate` | 三原则 + 2.16 撤销要求（能撤销才算可逆） |
| 4 | 删除一个被依赖的对象？ | 级联删除整个子树，返回被删 id 列表供撤销快照重建 | 铁律 2；不留悬空引用 |
| 5 | id 会复用吗？ | 永不复用（`nextId` 只增）。撤销恢复对象时用**新 id**，旧 id 的引用随之消亡，避免「同 id 不同对象」的歧义 | 3.2 |
| 6 | 拖动路径点时宿主已退化？ | `slideOnPath` 返回 `err('upstream_invalid')`，参数不变，不产生 NaN 位置 | 3.3 |
| 7 | 角平分线在两射线反向共线（平角）时？ | `lenSq(u+v) ≤ REL_EPS²` → `err('collinear', { why: 'straight_angle' })`。用无量纲量判据，尺度无关 | 3.4 相对容差 |
| 8 | 垂足落在线段/射线的定义域外？ | `footParam` 求参数后用 `domainOf` 检查，越界 → `err('out_of_domain')`（3.3 把「垂足跑出定义域」明确列为退化）；宿主是无限直线时总有解，不做域检查 | 3.3 / 2.2 |
| 9 | 环检测放在哪一层？ | `DepGraph`（纯结构），与几何求值无关，因此可独立测试并复用给 M3 的文件校验 | 3.1 分层 |
| 10 | 内核为何自带 `geometryEquals`？ | 撤销栈要做「受影响对象的最小状态快照」比较（第 6 章），比较逻辑属内核，不给 UI 重写一遍。它用**逐位精确相等**而非相对容差：恢复一致性的要求本身就是位级的，判等也不是几何谓词 | 3.3 / 第 6 章 |
| 11 | `pointAt` 收到非路径几何（如度量对象、文本）时？ | 返回 `{NaN, NaN}` 作为**编程错误信号**，但两个生产调用点都先用 `domainOf` 过滤，且求值器统一经 `pt()` 的有限性兜底（非有限 → `err('numeric')`），NaN 不可能进入对象几何或渲染。多边形边界自 M2-A 起是合法宿主，不再走这条分支 | 3.3「不得返回 NaN」 |
| 12 | 度量结果如何承载「多值」（坐标）与文本？ | `Geometry.measure = {values: number[], text, anchor}`。**不设 `value` 便捷字段**，避免两个字段互相漂移；需要标量的地方（`MEASURE_RATIO` 输入、`CIRCLE_CR` 半径）显式要求 `values.length === 1`，否则 `unsupported`。`values` 存真值、`text` 按 `decimals` 取整，两者分属「几何事实」与「显示口径」 | 2.5 / 3.3 |
| 13 | 内核要不要管显示单位（cm / px）？ | 不管。长度与面积的内核文本只有数值，单位由渲染层按 `DOCS.default_unit` 追加；**角度例外**：`°` 后缀进文本，因为 `angle_unit` 在 `values` 里恒为弧度，不进文本就会丢失口径信息 | 8.4（DOCS）/ 2.5 |
| 14 | 「扇形内部」和「弧」、「圆内部」和「圆」用不同几何吗？ | 不新增类型：内部对象的求值结果**就是宿主的边界几何**（`echoBoundary`）。填充是 `STYLE.fill_color` 的渲染口径。代价是对弧求 `MEASURE_AREA` 与对扇形内部求面积给出同一个答案（都是 `½r²θ`），这恰好是期望语义 | 2.3 / 2.4 / 3.4 |
| 15 | 弧的「长度」和「周长」分别是什么？ | `MEASURE_LENGTH(弧) = rθ`（仅曲线）；`MEASURE_PERIMETER(弧) = rθ + 2r`（封闭扇形边界）。圆反过来：`MEASURE_LENGTH(圆)` 返回 `unsupported / circle_use_perimeter`，因为圆的「长度」这个词在 2.5 里属于周长 | 2.5 |
| 16 | 退化多边形（共线顶点、相邻顶点重合）算无效吗？ | **不算**。`POLYGON` 只拒绝 `n < 3`（结构错误 → `invalid_input`）与非有限顶点（`numeric`）；共线时面积为 0 是鞋带公式的确定值。拒绝会让拖动穿过共线位置的瞬间对象反复 valid/invalid 抖动，属性面板闪烁 | 三原则 / 3.3 |
| 17 | 面积取正还是取有向？ | 度量取 `|shoelace|`：顶点顺/逆时针不应改变用户看到的面积。有向值只在内核内部使用，`Geometry.polygon.closed` 保留闭合语义供渲染 | 2.5 |
| 18 | 比值度量的分母「为 0」怎么判？ | 相对判据 `|d| ≤ REL_EPS · max(|n|, |d|)` → `err('undefined_expression', { why: 'zero_divisor' })`。用无量纲尺度，因此 `1e-13 / 6` 判为除零、而 `1e-12 / 1e-12` 合法给出 1（禁止事项第 2 条：不许用绝对容差） | 3.4 / 3.3 |
| 19 | 两线定义的角（`MEASURE_ANGLE` 的 parents 是两条线）？ | 与 7.1 的角平分线同一缺口：两线相交有 4 个角（两对对顶角），不猜分支，返回 `unsupported / two_line_angle_needs_branch`。三点形式与「弧的圆心角」形式已实现 | 2.5 / 第 7.1 节 |
| 20 | 缩放比值（无量纲）的「为 0」用什么尺度判？ | `checkRatio` 用 `isZero(k, 1)`：比值没有可比照的坐标尺度，它的自然单位 1 就是尺度。因此 `1e-12` 判为 0（`invalid_input / ratio_is_zero`）、`1e-6` 合法给出像。写绝对容差会撞上禁止事项第 2 条 | 3.4 / 第 8 节 |
| 21 | 变换像的几何种类是什么，要不要「像」这一层包装？ | 不包装：`transformGeometry` 直接返回变换后的源种类（点/线类/圆/弧/多边形/文本）。因此「像的像」天然可组合（`scene.test.ts` 用两次 π/4 旋转 = 一次 π/2 钉住），3.4 的 `Geometry` 无需扩字段。代价是像与源在几何上同形，「像不是自由对象」（铁律 2）只能由 `ObjType.TRANSFORM_IMAGE` 标记 + `Scene.movePoint` 只认自由点/路径点来保证 | 2.6 / 3.4 / 铁律 2 |
| 22 | 哪些源不许被变换？ | 度量、轨迹、位图、按钮 → `unsupported / transform_source_kind`。2.6 的可变换清单只列了点、线类、圆、弧、多边形、文本；度量的 `text` 属显示口径（#12），平移它得到的文本与原值自相矛盾——用户要的是平移源几何后**重新度量** | 2.6 |
| 23 | `matrix f64[6]` 的索引顺序与复合方向？ | 行主序 `[a, b, tx, c, d, ty]`，即 `x' = a·x + b·y + tx`；`compose(outer, inner)` = 先 `inner` 后 `outer`。`.gsb` 按同一顺序直写，读写字节级对齐（第 7.5 节把 matrix 定为缓存，顺序仍需固定以便写出） | 8.4 |
| 24 | 旋转角为负或大于 2π 时要先折叠吗？ | 不折叠。点/线类的像经 `cos/sin` 天然正确；弧的像经 `angleMap` 的 `atan2` 折回 `(−π, π]`，得到的是同一**点集**。预先折叠会让拖动穿过 2π 边界时角度出现 ±2π 跳变，下游依赖跟着抖 | 3.4 / 第 6 节 |
| 25 | 「关于点反射」算保向还是反向？ | 保向（σ = +1）：`reflectAboutPoint = around(p, scaling(−1))` 就是 π 旋转，`det > 0`，因此弧端点**不**交换、遍历方向不变。只有线反射 σ = −1 才反转（第 7.5 节） | 2.6 / 第 6 节 |
| 26 | 表达式栈上的角度数是弧度还是度？ | **本表达式的口径说了算**：`PUSH_MEASURE` 取到 `MEASURE_ANGLE` 的 `values[0]`（恒为弧度）后按 `CALCULATION.params.angleUnit` 换算，因此「栈上的数 = 画布上看到的数」，`sin(30)` 在度制下就是 0.5。内核其余地方一律弧度，`values` 永不被改写（第 4 节） | 2.5「角度/弧度制切换」/ 8.7 |
| 27 | CALCULATION 的文本带不带单位后缀？ | 不带。表达式结果的量纲内核不可知（`#长度 * 2` 是 cm 还是 px 内核不知道），`°` / `cm` 由渲染层按 `DOCS` 追加，与 #13 同一条规则。因此验收 5 的「180.00°」在内核里文本就是 `180.00` | 2.5 / 8.4 |
| 28 | 表达式的语法边界（隐式乘法、`mod`、两参反正切、把常量当函数）？ | 一律显式：`2pi` 报错而不猜意图；`^` 右结合且一元负号结合力低于它（`-2^2 = -4`、`(-2)^2 = 4`）；`%` 与 `mod` 同义（8.7 只有一个 mod）；两参反正切在源文本里写 `atan(y, x)`，编译成 `FUNC ATAN2`（8.7 的 FUNC 表列的是 atan2，函数名表列的是 atan），`atan2` 不是合法名字；常量 `pi`/`π`/`e` 不带括号，`pi(1)` 判 `not_a_function` | 2.5 / 8.7 |
| 29 | 参数的步长与区间怎么配合？ | 求值口径固定为「夹进 `[min,max]` → 吸附到 `min + k·step`（k 四舍五入）→ 再夹一次」。`step = 0` 为无级；`step` 不整除区间时，最靠近 `max` 的格点才是实际可达上界（`min=0,max=10,step=3` 只能到 9）。UI 滑块因此可以只管给原始数，不必自己对齐格点 | 2.5 |
| 30 | 三条表达式上限各在哪一层收口？ | 一处一个：源文本长度与嵌套深度在 `parse`（深度超限返回 `limit_exceeded`，而不是让 JS 爆栈——第 12 章禁止抛异常），token 数在 `evalRpn`（token 流可能来自损坏的 `.gsb`，那条路径上没有 parse/compile）。`compile` 不重复检查，避免同一个约束出现两个口径 | 第 5 节 / 8.8 / 第 12 章 |
| 31 | 轨迹的驱动者为什么必须是路径点，自由点不行？ | 2.7 已经明文规定「驱动点（必须是在某路径上的点）」，这条只是说明它为什么无法放宽：自由点没有可扫的参数轴，采样要给「驱动参数从 `t_min` 走到 `t_max`」，只有 `POINT_ON_PATH` 携带这样一个参数。对自由点采样的语义是「沿哪条路径走」，那是用户在作图时没给过的信息，内核不许编造 → `invalid_input / locus_driver_not_on_path`。宿主是驱动点的父对象，依赖图无环 ⇒ 宿主不随驱动点变化，采样区间的语义才稳定 | 2.7（明文）/ 第 6 节 |
| 32 | 被追踪对象必须依赖驱动点吗？ | 2.7 明文要求「轨迹点（**依赖于驱动点的对象**）」，内核把它变成结构检查：`graph.dependsOn(traced, driver)` 为假时轨迹是一个定点，画它没有意义且会让人以为作图坏了 → `invalid_input / locus_traced_independent`，属性面板提示「被追踪对象不依赖驱动点」。规范没说的是**能追踪哪些种类**：内核只认 `point` 与 `circle`，其余 `unsupported / locus_traced_kind`（线/多边形轨迹属 M4 之后的扩展，见 #36） | 2.7（明文）/ 第 7.7 节① |
| 33 | 轨迹采样部分失败算失败吗？ | **不算**。丢掉塌掉的采样段、保留其余曲线并标 valid；一条可用曲线都凑不出来时才把**第一个**采样错误原样上报（`locus_no_valid_sample` 只在错误为空时出现）。理由同 3.3：拖动穿过退化位置不该让整条轨迹消失。代价是「轨迹的曲线数」会随拖动变化，渲染层因此不能假设固定条数 | 3.3 / 第 7.7 节 |
| 34 | 降采样用等间隔抽稀还是别的？ | Douglas–Peucker，**特征点优先保留**：等间隔抽稀会把尖角抹成圆折，而 RDP 合并的是直线段。容差是**相对**的（曲线自身尺度 × `LOCUS_RDP_RATIO`，12 轮逐级翻倍），撞不上第 12 章禁止事项第 2 条；只在点数真超预算时才跑，未超预算的采样一个点都不动（否则「拖动时轨迹形状随容差呼吸」） | 7.3 / 第 12 章 |
| 35 | 迭代的每一级要不要生成真实对象？ | **不生成**。`levels[i]` 是求值结果里的 `Geometry`，不是场景节点：1000 对象的画板点一下迭代就能变成 12000 个对象，id 空间、撤销栈、序列化、依赖图全部被展开量污染，而 2.7 的迭代在用户眼里本来就是**一个**对象。代价是「迭代层级上的子对象」不能作为其它构造的输入——这与几何画板的实际行为一致 | 2.7 / 3.2 / 第 12 章禁止项 3 |
| 36 | 「轨迹的轨迹」「迭代的像」这类聚合几何嵌套支持吗？ | 暂不支持，且**不是靠专门的守卫实现的**：聚合几何的 `kind` 是 `locus`/`iteration`，任何消费者在 kind 检查处就拒绝（变换 → `transform_source_kind`、路径宿主 → `host_not_a_path`、迭代映象 → `iteration_image_not_point`）。第 5.5 节的 `sample_not_reentrant` 因此当前不可达，留着是给共用通道本身的结构性保护，不为它写测试 | 第 5.5 节 |
| 37 | 迭代展开出的层级如何保证「恢复一致」？ | 展开是**纯函数**：每级只经只读虚拟通道求值，不读冻结几何、不写回状态，因此 `recomputeFromScratch()` 与拖动增量重算给出逐位相同的 `levels`（`geometryEquals` 递归到层内每个点）。这条是 3.3 对聚合几何的直译，也是 `iteration.test.ts`「同一构造两次建立必相等」用例存在的理由 | 3.3 |
| 38 | 文件里的缓存字段（`TRANSFORM_IMAGE.matrix`、`LOCUS.cached_polyline`）信不信？ | **写出信、读入丢**。写出必须调用与求值同一个 `transformMatrix` / 同一份 `curves`（同源），否则「打开 → 另存为」会长出另一套字节；读入时真值由 `parents + 定义字段` 重算，任何缓存值都可能来自一个已经变了的定义。探测器就是往返测试的第 ④ 条：**再写一次字节必须逐位相同** | 3.3 / 第 7.5 / 7.7 节 |
| 39 | OBJECT 记录没有总长前缀，将来怎么加字段？ | 三条通道：payload 尾部追加（`payload_len` 定界）、8.5 的保留 flag 位（bit6–15）、新 chunk 类型。代价是**记录头与 STYLE 的宽度和顺序永久冻结**——游标能推到 `payload_len` 靠的就是「定宽 + STR 长度前缀」逐个相加，中间插字段会把后面所有字段整体挪位，新旧文件无法共存 | 8.4 / 8.9 / `FORMAT.md` 第 10 节 |
| 40 | 枚举越界在哪一层收口？ | 按**「错了会不会算错几何」**二分，不按「是不是枚举」。求值层枚举（`transform_type`、角度口径、RPN opcode/binop/unop/func/arity/const、引用的 id ≥ 1、`ITERATION` 两计数）在解码器收口，越界即对象降级；显示层枚举（`line_style`/`point_style`/`font_flags`/`grid_mode`/颜色/保留位）**只警告不改数据**。判据只有一处（`payload.ts` + `expr.ts`），符合 #30 | 8.4 / 8.7 / `FORMAT.md` 第 15 节 |
| 41 | 旧读取器遇到未知 `type` 编号怎么办？（8.9 没规定） | 三种情形统一成 `foreign`：`unknown_type`（没编过号）、`not_implemented`（编了号但没求值器）、`bad_payload`（定义解不出来）。共同处理是**逐字节保留 payload、依赖者级联缺席、明确报告、重新保存原样回盘**。取中间档的理由：「跳过并丢字节」会让未来的数据被今天一次另存为洗掉，「整页作废」的损失远大于一个对象。「已实现」的判据直接取 `EVALUATORS`，格式层不另立名单（否则 M8 补 TEXT 时两张表会漂移） | 第 7.4 节 / 8.9 / `FORMAT.md` 第 18 节 |
| 42 | CRC32 到底覆盖哪些字节？不符能不能拒读？ | 覆盖 chunk 序列**全部字节，含对齐填充，不含 32 字节头**。选「含填充」是为了让写入端不必排除尾部零，且读取端校验到的正是它接下来要解析的区间。**不符不拒读**：8.8 明写进入宽松模式，一个字节写坏就拒开整个文件不宽容；CRC 的价值是告诉用户「这份文件可疑」 | 8.8 / `FORMAT.md` 第 5 节 |
| 43 | 写出遇到放不进字段宽度的数怎么办？ | 不对称且刻意：定宽写入**抛 `RangeError`**（只可能来自我们自己的代码传错参数，第 12 章禁止的是**求值**抛异常，序列化层不在范围），而 `*Sat` 系列**饱和**到最近合法值。用饱和的字段是 `decimals`/`branch`/`sample_count`/`depth`/`initial_count`——「保存绝不炸」；其中只有 `decimals` 可证明饱和不丢定义（内核 `clampDecimals` 本来就把 300 与 255 都夹到 15）。`f64` 写入不拒绝 NaN/±INF：±INF 是 7.7④ 的「未指定」编码，NaN 读回来求值失败正是期望行为 | 第 12 章 / 3.3 / `FORMAT.md` 第 16 节 |
| 44 | `version_minor` 为什么一直是 0？写出时沿用文件的值吗？ | 不沿用，**一律写本实现支持的版本**。因为尾部追加字段在「旧版本打开新版本再保存」时已被 `drain()` 丢弃，沿用更大的 minor 号等于让文件头宣称它带着那些字段（这是本格式**唯一已知的信息损失**，`FORMAT.md` 第 21 节如实记下）。所有扩展都是 payload 追加 ⇒ 旧读取器天然能读 ⇒ minor 无需动；落地新 chunk 类型（`IMGS`/`TOLS`）时才 +1 | 8.9 / `FORMAT.md` 第 2、20、21 节 |
| 45 | 被丢对象的清单归 `ReadReport` 还是装配层？ | 归 **`LinkedPage.dropped`**（`{pageId, id, why}`）。`read()` 全程不碰内核，无从知道谁能装进 `Scene`；把这份清单塞进 `ReadReport` 就会诱使 `read()` 去查依赖图，出现两个口径。曾经存在过一个从未被填充的 `ReadReport.droppedObjects`，M3-E 核对 `FORMAT.md` 时发现并删除 | 3.1 / #30 |
| 46 | `flags`/`chunk_count`/`total_size`/`crc`/`page_count`/`image_count` 这些数谁说了算？ | 全部**推导**（`FORMAT.md` 第 4 节列了六处），写出按内容重算，读出不符只警告：`flags_mismatch`、`page_count_mismatch`。唯一例外是 `image_count`：它与 `initial_count` 不等即判 `iteration_counts_mismatch` 并降级，因为「两个集合等长」是迭代映射能自反馈的前提，**取较小者那种猜测会让下一级覆写到错误的初象上** | 8.2 / 第 7.7 节⑤ / #30 |
| 47 | `MEASURE_ANGLE` 的缺省角度口径要靠 `DOCS.angle_unit`，可 8.3 没保证 DOCS 排在 PAGE 之前 | `read()` 做**两趟扫描**：先 `chunks.find` 定位 META 与 DOCS 建好 `DecodeCtx`，再解页面。单趟按序解会让「DOCS 排在后面」的文件里所有角度度量悄悄换成度——这是静默的数据改写，比多扫一遍贵得少 | 8.3 / 第 7.3 节 |
| 48 | STYLE 的 `line_width` / `point_size` / `font_size` 是世界单位还是像素？ | **CSS 像素**。7.1 明文「线宽以屏幕像素为单位（用户设置 2px 就是 2px，缩放时线宽不变），点的显示大小同理」，字号没有理由走另一套。因此渲染层拿到这三个数直接当像素用，`viewport` 不参与换算；反过来**点的世界坐标必须精确**（7.1 后半句），显示半径再小也不改变 `FREE_POINT` 的 x/y。副作用：这三个 f32 与 8.4 的字段一一对应，读写不需要任何单位转换 | 7.1 / 8.4 |
| 49 | 命中容差按屏幕像素算，是不是第 12 章禁止的「绝对容差」？ | 不是。禁止事项 2 禁的是用固定小数判**几何关系**（相切、共线、交点存在）——那些判据换个数据尺度就会变质。命中判的是「鼠标近到足以点着」，属显示口径，**完全不参与求值**：把容差放宽到 100px 也不会让一个圆多出第二个解。实现上容差住在 `theme.HIT_TOL_PX`，经 `pxToWorld` 随缩放换算，与 8.4 的 `eps = 1e-10 * scale` 是两套各自成立的尺度，谁也不借用谁 | 第 5 章 / 第 12 章 #2 / 8.3 |
| 50 | 吸附的两条规则怎么分？网格吸附要不要设阈值？网格与对象同时命中怎么办？ | 网格**无条件取整**（打开它就是要落格点，再加距离阈值会变成「离格点远一点就飘」，那是抖动不是吸附）；对象**只在阈值内**生效（贴到现成的点/线是刻意操作）。两者都可用时**对象优先**：共点是更强的意图，而格点几乎处处存在，让网格先命中等于取消对象吸附。吸附只认「点」和「曲线」两档，区域内部与文本没有「贴上去」的几何含义。方形格以外的三种 `grid_mode` 暂不吸附（8.4 只给了一个显示位，没有对应的吸附参数，不猜） | 4.3 / 8.4 / 第 5 章 |
| 51 | 渲染层能不能直接 import `io/gsb/model.ts` 的 `DocsRecord` / `StyleRecord`？ | **不能**。渲染层只认自己声明的窄接口（`SnapOptions`、`HitTarget`），由应用层做映射。理由与 #45 是同一条纪律的两个方向：格式加一个 snap 位不该波及渲染层，渲染层改容差口径也不该波及格式；真共用的只有 `ObjType` / `Geometry` 这类内核符号（经 `src/core/index`） | 3.1 / #45 |
| 52 | 缩放的边界与退化情形？「1:1」到底是什么？ | `1:1` 按 7.1 的公式就是 **1 世界单位 = 1 CSS 像素**（不是「1cm = 1px」，规范没给物理尺寸）。`fitTo`（Ctrl+0）撞进边界：**没有跨度就不发明缩放**——单点、空场景、零宽零高的盒子都保持当前 scale 只做居中平移，否则同一个场景连按两次「适应窗口」会跳变。scale 夹在 `1e-4..1e5`（下限让上千单位的轨迹能整体放进屏幕，上限让 1px 的世界步长不至于小于 double 的有效位），越界一律夹住而不是拒绝，因为滚轮到底时返回不自洽的视口比返回失败更糟 | 7.1 / 4.6 |
| 53 | 显示层里哪些量是像素？`label_offset` 的 y 朝哪边为正？ | 一律 **CSS 像素**：线宽、点半径、字号、`label_offset`、选中光晕与手柄、虚线图案、网格与轴线宽、箭头长度、刻度长度——只有世界几何过 `viewport`。`label_offset` 的 y 以**向下为正**（8.4 的缺省 `(6, -6)` 读作「右 6、上 6」）：它是给标签在屏幕上摆位用的量，翻转一次会让文档里那个「−6」解释成向下，而所有画板惯例都是标签挂在点的右上方。`text` 指令给后端的 y 是**行盒上边**、x 按 `align` 取左/中/右，基线与字重是后端的事（M4-D 的 Canvas 后端负责 `textBaseline = 'top'`） | 7.1 / 8.4 / #48 |
| 54 | 度量文本的单位后缀谁来追加？`unit_override`（自由 STR）与 `DOCS.default_unit` 谁说了算？ | `unit_override` **非空就替换单位基串**（cm / px / 空），空则回落 `DOCS.default_unit`；`²` 仍由显示层追加——它记的是「这是面积」这一事实，不是用户手打的单位。后缀矩阵：长度 / 距离 / 周长 → 基串；面积 → 基串 + `²`；角度**不追加**（`°` 已进内核文本，见 #13）；坐标、斜率、比值、计算、参数**无量纲**，一律空。副作用：`default_unit = none` 时面积也是空（没有基串就没有 `²`），这是「用户明确说了不带单位」的正确读法而不是疏漏 | 2.5 / 8.4 / #13 / #27 |
| 55 | 三种内部对象（`POLYGON_INTERIOR` / `CIRCLE_INTERIOR` / `SECTOR_INTERIOR`）怎么画？`fill_color` 是全透明时怎么办？ | **淡填充 + 一圈边界**，两条指令都在 `interior` 层。边界不能省：填充与边界在文件里是两个对象（内部对象的父对象），只画填充会让用户删掉圆之后飘着一块没有来源的面。`fill_color` 的 a 通道为 0 时回落到**描边色 × `INTERIOR_FILL_ALPHA`（0.18）**，因为 8.4 的 `defaultStyle()` 缺省就是全透明，按字面执行会让「作图 → 内部」这条 2.4 的基本操作在画布上什么都看不见。普通多边形正相反：**给了不透明填充色才填充**，且 `closed = false` 一律不填充——未闭合的边界不围成区域，拿鞋带公式硬封一条边是在替用户编造几何 | 2.4 / 8.4 / #14 |
| 56 | `invalid` / `stale` 对象在画布上怎么标出来？ | **只降不透明度**（`INVALID_ALPHA = 0.4`），不加红叉、不换警示色，stale 与 invalid 同值。三条理由：①3.3 承诺的是「冻结几何仍可渲染」，改颜色以外的形状标记等于再造一份几何事实；②红色与蓝色已被选中、悬停、预览占用（`theme.UI`），再叠一层「出错红」会让用户读错哪一个是当前目标；③报错文本的归属是属性面板（`node.degenerate.why`），那是文字而不是像素。两者同值是因为「我无解」与「我父无解」在画布上用户分不出来，规范也没要求分 | 3.3 / 2.16 / 第 5 章 |
| 57 | 2.7 的「迭代自动分级着色」，颜色存在哪一层？ | 存在**显示口径**：`Geometry.iteration.levels` 里没有颜色字段（3.4 的 Geometry 不带样式，#35 的展开产物同理），`display.ts` 按 `DEFAULT_PALETTE[level % 8]` 给每层统一取 Okabe–Ito 色觉友好八色（`theme.ts`，禁止事项 4 要求它集中在一处）。代价是「把第 3 层单独改成红色」要等 M6 的层级样式表；好处是调色板换色不触碰求值与文件——否则 `.gsb` 里会多出一个既非定义也非缓存的第三种字段 | 2.7 / 3.4 / #35 |
| 58 | 度量数字与标签共用 `DOCS.default_font`，拖动时数字宽度变化会让文本框抖动 | 度量文本走 `MEASURE_FONT`（等宽栈），用户 `TEXT` 对象与自动标签走 `default_font`。这是纯显示选择，**不写回 `STYLE.font_name`**，因此文件里仍是用户选的那个字体；等宽解决的是「12.34」与「1.00」宽度不同导致每帧重排，规范 2.5 只说「显示数值」，没有承诺字体 | 2.5 / 7.3 / 8.4 |
| 59 | 网格与刻度的密度上限（7.3 的性能要求） | 三档。①屏幕间距 = 间距 × scale < `GRID_MIN_STEP_PX`（2px）时**整层网格不画**（不是「隔 n 格画一条」：那会让网格的视觉间距随缩放跳变，拖动缩放时成片闪烁）；②单轴条数按可见范围算出来后夹到 `GRID_MAX_LINES`（2000），三族线各自的条数都夹，因此对角线族与极坐标环同一条口径；③坐标轴刻度数字另设 `AXIS_NUMBER_MIN_STEP_PX`（24px）——数字要能读，比线的密度先一步饱和。刻度还额外要求 `boxContainsPoint` 才发指令：可见范围按两轴的最大 reach 算，不判就会多出一串落在画布外的字 | 7.3 / 2.11 / 4.6 |
| 60 | 无限直线、射线、向量画到哪里为止？剔除边界取多大？ | 用 `clipLineToBox`（slab 法）与**可见框外扩 `CULL_MARGIN_PX = 64px`** 求交，只发一段屏幕线段；方向分量恰为 0 时当场定边界，不引入容差（第 12 章禁止事项 2）。不画「世界坐标到 ±1e6」有两个实际代价：虚线图案会被巨大长度摊薄成看着像实线，而 `worldToScreen` 的减法在 1e15 量级先失去精度。对象级剔除用同一条 margin：贴着视口边缘的对象若被裁掉，拖动时会出现「东西凭空消失」，宁可多画 64px 也不要让用户看见对象进出视口时闪一下 | 4.4 / 7.1 / 第 6 章 / 第 12 章 #2 |
| 61 | 7.3 的「场景变化才重绘」，比较什么才算变化？ | 比较**输入**：`sameDisplayFrame(a, b)` 逐字段比视口、文档口径、底色、网格 / 坐标系配置、选择集与悬停 id、预览、以及每个对象的 `{id, type, geometry, state, style, label, unitOverride}`；不比输出 `DrawOp[]`。理由：要比指令就得先建指令，而重建正是想省掉的那件事。输入相等 ⇒ `buildDisplayList` 是纯函数 ⇒ 输出必相等；反向不成立（不同输入可以给出同一串指令，那种保守正是多余的重绘）。`measure.text` 是几何的一部分，因此数值变化天然会体现在这里 | 7.3 / 3.1 / 3.3 |
| 62 | `measureText` 是 Canvas 上较慢的调用，文本布局缓存怎么 key、什么时候作废？ | key = `dpr \0 font \0 content`（三段用 NUL 连接，因为字体串可以含空格与引号而内容串可以含任何用户文本），值 = 行盒 / 行宽 / ascent / descent / 总尺寸。上限 600 条，满了按**插入序 FIFO** 逐出（网格刻度数字与度量文本是两条无界来源：一次「适应窗口」能造出上百个不同的数字串，LRU 要为它们多带一个访问戳）。dpr 变化时**整张作废**而不是让 dpr 并存两份：换屏之后旧 dpr 的条目永不再命中，留着只是占用上限。渲染层自己不做量度——`TextMeasurer` 由后端注入，于是 `text.ts` 能在 node 环境用桩测试（3.1「渲染层的数学也要能在没有渲染器时验证」） | 7.3 / 3.1 |
| 63 | `DrawOp` 要不要给点标记、箭头、扇形、手柄各设一种指令？`IMAGE` / `ACTION_BUTTON` 画什么？ | 不设，只留 `fill` / `stroke` / `text` 三种指令与四种路径段（move / line / close / arc），点标记、向量箭头、扇形边界、选择手柄、吸附十字都在 `display.ts` 里展开成路径，后端只按数组序执行。理由与 #51 / #30 是同一条纪律：显示口径的判定只此一处，后端可以换（M5 若要 SVG / PDF 导出复用同一份列表就是白拿）。`IMAGE` 与 `ACTION_BUTTON` **一条指令都不产生，也不画占位框**——它们没有求值器因而没有几何（#2），画个假框等于让用户以为对象是好的；这条缺口记在第 11 节，属 M6 / M8 的落地项而不是渲染层的疏漏 | 7.2 / 3.1 / #2 / #51 |
| 64 | 渲染层不 import DOM，靠什么保证「录制桩过了 = 真浏览器也过」？ | 靠**第二份 tsconfig**，不靠约定。主配置的 `lib` 只有 `ES2022`（3.1 的纯度守卫顺带把渲染层也挡在 DOM 外），于是 `canvas2d.ts` 只能自己声明 `CanvasTarget` 这个结构子集；子集写宽了桩照样满足而真实上下文不满足，这件事在主配置里检查不到。补法：`src/shell/canvas_contract.ts` 在 `lib` 含 `DOM` 的 `tsconfig.web.json` 下断言 `CanvasRenderingContext2D extends CanvasTarget` 并把 `getContext('2d')` 的返回值赋给 `CanvasTarget`——`npm run typecheck:web` 一红就说明子集写错了，不必等 M4-F 打开浏览器。`fillStyle` / `strokeStyle` 声明成 `unknown` 正是这条断言逼出来的（真实类型是 `string | CanvasGradient | CanvasPattern`，写成 `string` 就不满足），后端对它们只写不读 | 3.1 / 7.2 |
| 65 | DPR 在执行器里出场几次？`measureText` 要不要按 dpr 折算？ | **一次**：`setTransform(dpr, 0, 0, dpr, 0, 0)`，之后路径、线宽、虚线图案、字号一律写 CSS 像素，缩放由变换负责——逐条指令乘 dpr 的写法漏一处就是高倍屏上的错位（`viewport.ts` 用 `worldToDevice` 防同一个问题，这里是同一招换个位置）。`measureText` 反过来：**不受 CTM 影响**，量回的就是 `ctx.font` 里那个字号的排版本身，所以适配函数不除 dpr；`TextLayout` 存的是 CSS 像素，`TextCache` 的 dpr 那一维因此是保守而不是必需（见 #62）。非法 dpr 退到 1 而不是写出 `setTransform(NaN,…)`——那会让整帧坐标全变 NaN 而 canvas 不报错 | 7.1 / 7.3 / #48 |
| 66 | 执行器要不要对显示列表里的非法数值自卫？ | 要，且理由不是「内核可能出错」（3.3 保证求值不产 NaN），而是**输入可以来自损坏的 `.gsb`**：STYLE 的三个 f32 与几何的 f64 都可能写进 NaN / 负数，`display.ts` 只兜住了线宽、点半径与字号。三条各自的原因：①**负半径夹成 0**——Canvas 对 `arc` 负半径**抛 `IndexSizeError`**，一条坏指令能把整帧渲染打断，这撞第 12 章禁止事项 6；②**非有限的坐标与角度跳过那一段**——Canvas 对 NaN 是静默吞掉，但吞的是「那一段」还是「那一条」在不同实现上并不一致，跳清楚比赌一致便宜；③**线宽与 alpha 就地夹**——Canvas 对 `lineWidth ≤ 0` 与非法 `globalAlpha` 的处理是**保持上一次设置**，即静默状态污染，那会让后面的每条指令都读到上一条的样式。执行器因此不信任输入，但只补「Canvas 自己会坏」的那三类，显示口径仍然只在 `display.ts` | 3.3 / 第 12 章 #6 / 8.4 |
| 67 | 文本的基线与对齐谁来算？ | 后端算基线、Canvas 算对齐。`TextLayout` 的 y 是**行盒上边**（#53），落笔点是 `y + ascentPx + i·lineHeightPx` 且 `textBaseline = 'alphabetic'`；不用 `'top'` 是因为那个「上边」量的是 em 盒，与度量出来的字体 ascent 对不同字体会差几个像素，而差值的可见后果就是标签与度量数字在字体切换时上下跳。对齐整串交给 `ctx.textAlign`（每行按自己的宽度对齐），与 `display.ts` 画下划线时用的行宽是同一个缓存值——两处若各算一次，多行居中时下划线就会与文字错开半个字 | 7.1 / 7.3 / 2.13 |
| 68 | 线端头（`lineCap`）取什么？ | **实线 `round`、虚线 `butt`**。实线的两条子路径相接处（箭头的两根斜线、多边形的角）用平头会留针尖缝，圆头盖掉且不改变几何（命中测试走内核距离，不看笔头）。虚线必须平头：圆头把每一段两端各撑开 `lineWidth / 2`，`[2, 3]` 的点线就长成连成一串的圆点，画出来的图案不再等于 8.4 那个 `line_style` 编号的意思 | 8.4 / 7.1 / 第 5 章 |
| 69 | 交互层的事件用 DOM 的 `PointerEvent` 还是自己声明？ | **自己声明**（`events.ts` 的 `PointerInput` / `WheelInput` / `KeyInput`）。5 的接口写的是 `onPointerDown(ctx, ev: PointerEvent)`，照做就意味着：状态机的每条分支都要构造 DOM 对象，而主 `tsconfig` 的 `lib` 只有 `ES2022`（3.1 的纯度守卫），带 DOM 类型的模块根本进不了 node 测试。中立结构只有三个小字段差：坐标（画布 CSS 像素，原点左上）、修饰键、按钮。外壳折成它们时只做「取坐标、取修饰键、取按钮」三件事，没有可出错的余地；世界坐标由状态机自己经 `viewport.screenToWorld` 换算，工具层拿到的永远是屏幕数——7.1 的视口公式因此只住在一处 | 3.1 / 5 / 7.1 |
| 70 | 「工具是数据」到什么程度？状态机允许给某个工具开 `if` 吗？ | **不允许，且这一条是可检查的**。5 同章既要求「显式状态机」又建议「通用状态机自动累积满足签名的参数」，取交集就是「一台机器 + 一张表」：`machine.ts` 按 `phase` 与 `behavior` 分支，`slots` 通路只读 `signature` / `arity` / `paramsFactory`。三条行为通路覆盖了规范里的所有工具形态——选择（不产几何）、点（当场落一个点，两形态由 `onPathTarget` 表达）、槽位（凑齐即构造）；轨迹的两条附加条件也不特判：驱动点必须是路径点由槽位 `requires:'onPath'` 判收，被追踪者必须依赖驱动点由内核 `locus_traced_independent` 报（只有依赖图知道后者，状态机不知道）。可验证形式：`tools.test.ts` 以 `?raw` 读入 `machine.ts`，剥注释后断言代码里不存在任何按工具 id 的比较，且三条 `case` 齐全。新增一个工具 = 往表里加一行 | 5 / 3.1 / 第 9 章 |
| 71 | 框选的方向语义？无界对象怎么进框？ | **左→右 = 只选完全含入的，右→左 = 选相交的**（几何画板与多数 CAD 的惯例，2.12 只写了「框选」没写方向，这里补上并记录）。判定是把屏幕框折成世界包围盒后比 `boundsOf`：射线与直线**没有包围盒可言**，含入框永远选不中它们，因此这两类只有交叉框能选中——这是规范里「相交」这个词的实际承担者，不是随手开的例外。容差 `BOX_TOL_PX = 4` 经 `pxToWorld` 换算，与命中容差同源：贴着框边的点「看得见却进不了框」是最容易被当成 bug 的组合。方向取按下点与**松手点**，不是最后一次 move——松手即框定，那才是用户看到的最终框。选择集按 id 升序输出：`targets` 是依赖序，同一批独立对象的先后只是实现细节，而「选中 3 个」在两次相同操作上必须写成同一个数组 | 2.12 / 第 5 章 / #49 / 第 12 章 #2 |
| 72 | 状态机直接改文档，还是发「意图」？ | **发意图**（`ToolIntent`），由 `apply.ts` 落 `Scene`。第 6 章的 `Command` 要求可撤销、可重做、可合并（起始状态快照 + `coalesceWith`），那属 M5，而状态机在 M4 就要能被测试；叫 `Command` 就会诱使人在交互层里建撤销条目。分开的硬好处是禁止事项 3 有了落地形式：拖动中途每帧发 `liveMove`（直接应用、不入栈），松手那一帧才发一条带 `from` 的 `endMove`（M5 给它配 `MoveCommand`）。「一次事件里连发多个 intent 时后面的看不到前面的结果」也是同一条纪律：需要串联的多对象操作属命令层的一次命令，不在交互层拼第二套状态。选择集因此**不进文档**（4.2 的用户偏好与文档数据分离） | 5 / 6 / 第 12 章 #3 / 4.2 |
| 73 | 4.3 要求悬停预览「实时预览将要生成的对象」，可用户点的是空白处，那里还没有对象——这个落点算不算参数？ | **算**，且必须算：预览已经把空处落点当成下一个父项画出来了（`pendingFilling` → `implicitFilling`），点击若拒绝它，预览就成了装饰，而这正是 4.3 反对的那种界面。实现：空处落点装成一个**隐式自由点**（`SlotFilling.implicit` 带世界坐标、`id = PENDING_ID`），`construct` 的父项类型因此是 `ConstructionParent = number \| Vec2`——带 `Vec2` 的那一格由 `apply.ts` 在建构造对象**之前**先建进文档。三个后果各自都有理由：①**同一个判据两处用**（预览与点击都走 `implicitPointReason`），不会出现「预览画得出来、点下去没反应」；②**同生同灭**：画歪了（两次落点重合 ⇒ `coincident`）时 `fail()` 把本次顺手建的点 `Scene.remove` 级联删掉，屏幕上一个对象都不留、状态栏报原因，这是禁止事项 6「不许半途而废」的最小心兑现，完整的命令级原子回滚仍属 M5；③**收不到点的槽仍然只报文案**：`scalar`（比值、旋转角）与 `onPath`（轨迹驱动点）在空白处拒绝——画布上凭空变不出一个数。`PENDING_ID` 只活在预览里，永不进 `Scene` | 4.3 / 3.1 / 第 12 章 #6 |
| 74 | 「锁定后不可拖动、不可选中」（2.12）在交互层要不要一条分支？ | **点选与拖动通路不写分支**：锁定是 `HitTarget.locked` 一个字段（外壳从 8.5 的 `OBJ_FLAG.locked` 映射而来，#51），`hitCandidates` 在生成命中表时就把它剔掉了（`hit.ts:94`）。对状态机而言「锁定的对象」与「那里什么都没有」是同一个输入，于是按下自然落进「空白处」那一支——判据只住一处，不会出现「渲染层画灰了但还拖得动」这种两层各说一套的状态。**框选通路要自己过滤**（`boxSelectIds`）：那条通路走的是包围盒包含判定，压根不经过 `hitTest`，不补一刀就会把锁定对象框进选择集。两处读的都是同一个 `locked` 字段，不是两套口径 | 2.12 / 8.5 / 第 5 章 / #51 |
| 75 | 「一页文档的状态」归谁：外壳自己攒，还是测试脚手架自己攒？ | **归 `src/document/page.ts` 的 `Page`，两边共用**。选择集、每对象配色游标与标签、`flags`、视口、命中表（`targets()`）、显示列表条目（`items()`）都只由它给出；`App`（浏览器）与 `Harness`（vitest）各自只做「把事件折成中立结构」和「把结果写回 DOM」这两件平台事。理由：M4-E 之前脚手架自己攒了一份等价逻辑，于是 900 条 node 断言证明不了外壳接对了线——浏览器验收第一次跑就揪出两处这类分叉（#80、#81）。代价是脚手架失去了「为测试简化」的自由，这正是想要的 | 3.1 / #72 / 第 11 节验收 |
| 76 | `VIEW.origin`（8.4 的持久字段）与运行时 `Viewport.origin` 是一个量还是两个？ | **一个量**：`Page.viewport = makeViewport(viewportOriginOf(view), scale, size, dpr)`，`setViewport()` 立刻用 `viewOfViewport` 把 scale/origin 写回 `view`。若两份各存，「缩放平移后保存再打开」就会跳位；`size`/`dpr` 是运行时（窗口尺寸），不进 `view`，因此不持久化也不参与文件字节 | 8.4 / 7.1 |
| 77 | 触控板捏合、双指拖动、鼠标滚轮怎么折进状态机的**一条** `onWheel`？ | 折成同一格输入：`ctrlKey/metaKey + wheel` = 缩放（浏览器把两指捏合报成带 ctrl 的 wheel，这是唯一可靠的判据，不为手势另立通路）；`shift + wheel` = 横向平移（浏览器自己就把横向滚轮折成 deltaY+shift）；普通 wheel = 平移。真·双指 PointerEvent 则折成**倍率 = 两指距离比、平移 = 中点位移**这两个数，倍率单帧夹在 `[0.25, 4]`——手指抖一下不该让画面跳两级。缩放以指针为锚点（4.3） | 4.3 / #69 |
| 78 | 4.3 的「可构造目标高亮」由谁判：外壳重算一遍，还是状态机给？ | **状态机给**：`ToolResult.hoverId`（`number \| null`），由 `computeHover` 产出——也就是「点下去会不会被接受」用的那同一个函数。选择工具例外（它没有「接受」的概念），命中即描。外壳只描这一个 id，不再自己 hitTest。于是不会出现「描成可以点、点下去没反应」这种两层各说一套的高亮 | 4.3 / 第 5 章 / #75 |
| 79 | 一次没有任何 intent 的事件批次（普通松手）要不要清掉上一次的失败原因？ | **不清**。`intents.length === 0` 时不碰 `lastError`。那一行文案的用途是回答「刚才为什么没画出来」，如果随后一次空松手就把它擦掉，用户读完之前字就没了。外壳 `accept()` 与 `Harness.consume()` 同守这一条（#75 的另一面：规则也要共用） | 4.3 / 3.3 |
| 80 | Shift 加选时 `select` intent 该带哪些 id？ | **只带被点的那一个 id**（`ids: [hit.id]`, `mode: 'toggle'`）。`Page.applySelect` 的 toggle 是对**整个 ids** 逐个取反，把当前选择集连同新 id 一起交进去等于把已选中的全部抹掉，「Shift 加选」于是退化成「换成这一个」。浏览器验收 2 第一次就撞在这上面：整组拖动只剩圆心，圆的半径被改成 5。`test/interaction/machine.test.ts` 补了一条用例钉住（此前的组拖用例都用 setter 直接塞选择集，绕过了这条通路） | 2.12 / #75 |
| 81 | 按下**已在选择集里**的成员要不要改选择集？ | **不改**（只有 `!wasSelected` 才发 intent）。2.12 要求「拖动整组选中对象」，而拖动组取自按下之前的选择集；若这次按下把选择塌成那一个，就出现「拖的是旧的那一组、选中的只剩这一个」两套账——第二次拖动只拖走圆心，半径当场被改坏（与 #80 是同一场景的两半）。**已知缺口**：Shift 点已选中成员应当减选，2.12 没要求，暂未实现（记入第 11 节） | 2.12 / #75 / #80 |
| 82 | 浏览器验收装置能不能引入 puppeteer / 打包器？ | **不能**。第 13 章要求全程离线、依赖只有 `typescript` 与 `vitest` 两个，加一个 puppeteer 就带来一个下载 Chrome 的后置脚本。落地形式：`tools/devserver.mjs` 用 Node 内置 `module.stripTypeScriptTypes(…, { mode: 'transform' })` 现场转译（`'strip'` 不行，`export enum` 必须降级成 const 对象），`tools/shot.mjs` 用 Node 内置 `WebSocket` + `fetch` 裸跑 CDP，Chrome 用 `--remote-debugging-port=0` 把端口写进 `DevToolsActivePort`。代价是 300 行管道代码，收益是「真实浏览器」这件事本身进了 `npm run` | 第 13 章 / 第 11 节 / #64 |
| 83 | 4.1 的「十项能力两步内可达」里有几项功能本身要到 M5/M6 才落地（页面切换、动画播放、导入图片…），入口算不算可达？ | **两件事分开记**。4.1 数的是**界面步数**：`buildSurfaces()` 把菜单栏 / 图标栏 / 工具面板 / 标签页 / 状态栏摊平成带点击深度的条目，`reachableWithin(2)` 在 `ALL_ENTRIES` 上给每项能力找最短路径，超了就是违规——这件事与实现进度无关，也**必须**与实现进度无关，否则「界面留好了」和「功能做到了」会被混成一个勾。功能完成度另由 `collectPending()` 的台账管：每条占位项带 `pending` 归属说明，测试把台账逐字钉住，新增占位项必须同步改测试。于是「入口齐了、实现未到」既不会被虚报成完成，也不会因为功能缺位就把入口从菜单里删掉——删掉反而真的违反 4.1 | 4.1 / 第 11 节 |
| 84 | 菜单、属性面板、右键菜单、快捷键各有一套入口，变更文档的调用点会不会散落？ | 全部收敛到一份 **`UiAction` 判别联合**（`src/ui/action.ts`）：五项 UI 表面只是它的五种投影，`actionKey()` 取「区分意图」的那几个字段做键，`actionMatches()` 给可达性搜索用。面板的每条行、右键的每条项、每张快捷键都携带同一个 `UiAction`，外壳只需要一个 dispatch。这条不只图省事：`menuActionKeys()` 断言右键菜单不得出现菜单里没有的 action key，`panel.test.ts` 断言页面级行携带的 key 必须在 `ALL_ENTRIES` 里存在——**面板里从此不可能藏一个只有它能触发的操作**（#72 在 UI 侧的延伸） | 4.1 / 4.3 / #72 |
| 85 | 面板尺寸限制用一套全局 min/max 还是分档？ | **分档**（`PANEL_SIZE_LIMITS` 按 `PanelId` 给四元组）。左侧工具栏是 52 px 的图标列，若与属性面板共用一个 `minWidth = 160`，`sanitize(defaultPrefs())` 就会把默认布局改宽，「幂等」这条立刻破——而幂等是「存进去读出来再存一次不漂移」的唯一保障。像素量因此只出现在 `src/ui/` 这一处，业务逻辑里没有（禁止事项 4） | 4.2 / 禁止事项 4 |
| 86 | 界面偏好放哪儿、和文档数据怎么隔离？「重置界面布局」重置什么？ | 偏好（三块面板的可见 / 折叠 / 停靠 / 尺寸、菜单栏标签页状态栏的显隐、快捷键表）属 `src/ui/prefs.ts`，带 `version` 与 `PREFS_STORAGE_KEY`，在存储边界上 `sanitize()`：垃圾进默认值出、越界钳取、未知字段与未知面板 id 丢弃、陈旧快捷键键丢弃、`''` 视为**用户主动解绑**予以保留。文档一个字节都不带这些（4.2 的「与文档数据分离」）。隔离不靠约定：`prefKeyPaths()` 摊平所有键路径，测试拿文档字段名黑名单求交，交集非空即红。「重置界面布局」只还原布局三项，**保留用户自定义的快捷键**——那是键位肌肉记忆，不是布局 | 4.2 / 第 13 章 |
| 87 | 网格间距、角度制、默认小数位这类「口径」字段进属性面板还是对话框？ | **对话框**（`文档属性…` / `对象属性…`，`{kind:'dialog'}` action）。面板是「改选中对象的外观」，口径是「改整页的度量约定」，混在一栏会让人以为小数位是逐对象样式。更重要的是 #72 的不变量：面板的每条行都得能在菜单里找到同一个 action key，而把三个数值输入塞进菜单会得到一串没有意义的项。代价是这两项各多一步（对话框内输入），4.1 的十项能力不含它们，不受影响 | 4.1 / 4.5 / #72 |
| 88 | 「锁定整页」与逐对象锁定是什么关系？解锁整页要不要把对象逐个解锁？ | **叠加闸，不改写逐对象的位**。判据只有一条 `Page.isLocked(id)` = 自身 `OBJ_FLAG.locked` ∨ 页面位 `PAGE_FLAG.pageLocked`，命中表与 `selectable()` 都读它，所以「锁着」在画布上、在选择集里、在面板里是同一个数。反向的写法（开整页锁时把每个对象的锁位置真）看着更简单，代价是不可撤销：一次页面级操作抹掉 N 个对象级决定，「解锁整页」会把用户原本单独锁着的那些对象一起解锁。开合整页锁都走 `dropLockedFromSelection()`，与 `setLocked` 共用同一条退出规则（2.12）。**已知代价**：整页锁着时面板里逐对象的锁行显示的是*有效*锁位，看不出「这一个本来没锁」——缓解是状态栏那句「已锁定整页：对象不可选中、不可拖动」，逐对象显示本来状态要等 M5 的 meta 行 | 2.12 / 8.5 / 4.5 |
| 89 | 吸附的总开关与「吸到什么」两个子位，界面该给几条动作、开一个是否要带上另一个？ | **三条**（`snap` / `snapGrid` / `snapObject`），因为 `DOCS` 里就是三个独立字段；合成一条就没法把「只吸格点」这个 2.9 明写要的落点表达出来。可达性按子位各自算：子项若只出现在总开关打开之后的第二层，4.1 的两步预算就不够，所以两个子位与总开关平铺在同一菜单。`setSnapFlags` 两条规则**不对称**：单开子位顺手把总开关带上（否则用户点完看到的是「什么都没变」，比任何文案都像 bug）；关总开关**不洗子位**（那是「临时不用吸附、等下还要开回来」，洗掉就得重新设置一遍）。三位的提示文案分开写，共用一句会让人以为自己刚关的不是那个 | 2.9 / 4.1 / 8.4 |
| 90 | 左侧工具栏是图标列还是文字列？默认宽度多少？ | **文字列，默认 120 px**（`DEFAULT_PANEL_LAYOUT.tools.width`）。没有图标资源，而工具名是「圆（圆心与圆上一点）」这种六到十个字的中文：52 px 的图标列宽会把一个名字排成八行，截图上看不出那是工具栏。#85 的分档论证不受影响——默认值照样落在自己的 `minWidth..maxWidth` 里，`sanitize(defaultPrefs())` 仍然幂等；变的只是那个数。列里只放「工具」菜单的那十项（#83 的同步：菜单与工具栏同一批项），构造 / 度量 / 变换工具在各自菜单里一步可达，不必挤进这一列 | 4.5 / #85 / #83 |
| 91 | 状态栏的缩放显示成百分比还是别的？ | **`N px/单位`，不用百分比**。#52 把「1:1」定成 1 世界单位 = 1 CSS 像素，而空白页的默认取景是 40 px/单位（`DEFAULT_SCALE`：按 7.1 的公式取 1.0 的话画布上什么都看不清）——于是默认视图按百分比读就是 4000%，一个用户不会相信、也没法跟任何别的东西对齐的数。px/单位 是量纲相除的直接结果，不需要另立一个「100%」的定义；按 Ctrl+1 之后这一格显示 1 px/单位，与菜单那句「1:1」当场对上 | 4.5 / #52 / 7.1 |
| 92 | 浏览器验收的相机为什么按画布尺寸算缩放，还要取整数？ | 显示列表按视口裁剪（`expandBox(pxToWorld(vp, CULL_MARGIN_PX))`），而画布宽度由面板布局决定（4.2 可改、可折叠）。写死 40 px/单位时，把工具栏从 52 加宽到 120 就让第二个圆的半径点掉出裁剪框，「降级的那两个点还在不在 point 层」这种**图层计数**断言跟着界面偏好翻脸——测试在测布局。改成 `frame(app, spanX)`：比例取 `min(40, 画布宽/spanX, 画布高/12)` 再 `floor` 成整数，因为验收 2 断言圆心**精确**落在 (12,0)，而 `dragWorld` 走 world→screen→world 一个往返，非整数比例会给这一来回留下 1e-16 的尾数 | 第 11 节 / 4.2 / #52 |
| 93 | 面板与对话框每轮同步都整块重建，输入焦点与 Esc 归谁？ | 重建照旧（DOM 是模型的投影，不另存一份界面状态），但重建前先问 `isEditingIn(el)`：焦点落在这一容器的 `input`/`textarea`/`select` 里就跳过本轮。否则「在面板里打字」每敲一键面板重建一次、光标丢失，而 `<input type="color">` 的原生取色器会被直接关掉——它正是靠连续的 `input` 事件工作的，取色途中一重建就断。`Dialogs` 把「抢焦点」只留在 `open()`（用户主动打开才该搬走光标），`refresh()` 只重建不抢。Esc 只有 App 一个监听者，三段退路：关浮层 → 关对话框 → 中止当前构造；`Chrome` 里那条 window keydown 删掉了，两处各监听一次的后果是「浮层关了、构造也断了」的双重执行 | 4.3 / 4.6 / #75 / #84 |
| 94 | 面板与对话框里的布尔行，动作该写 `on: !当前值` 还是 `'toggle'`？ | **一律 `'toggle'`，由外壳现读现翻**。`ObjectOp` 的 `visible` / `locked` / `labelVisible` 接受 `on: 'toggle'`，`PanelOp` 新增 `'toggleCollapse'`，字体两行新增 `'fontFlag'`（带 `bit: 'bold' \| 'italic'`）。把「这一帧读到的值」烤进行动，就给了同一个值第二个来源，而 #93 恰恰让 DOM 可能变旧：勾选框点完仍持有焦点 → 该区域跳过重建 → 再点一次发的还是那条烤住的 `on: false`。于是**「开关」退化成单向按钮**，且只在用户手快的时候出现——浏览器验收第一次跑到「再点一次恢复可见」就撞红了。同类事故一共三处（面板的显隐/锁定/标签三行与批量行、粗体斜体、偏好设置对话框的「折叠成图标栏」与 `patch()` 拿旧 `layout` 做底），修法是同一条：值只有一个来源（模型），控件只说「翻」，`applyObject` / `applyPanel` 读此刻的模型决定翻成什么。这与 `mode` 类布尔行早已采用的口径一致，这一轮把剩下的行统一到同一口径上 | 4.1 / 4.5 / #93 / #84 |
| 95 | 浮层（菜单弹出 / 右键菜单）超出视口时怎么办？ | **夹进视口，夹不下就自己滚**。`chrome.ts` 的 `placePop()` 先解除 `hidden`、测量真实尺寸，再把 `left/top` 夹在 `[POP_EDGE_PX, 视口尺寸 - 自身尺寸 - POP_EDGE_PX]`，超出可用高度时给 `max-height` + `overflow-y: auto`；验收脚本的 `clickByText()` 相应加 `scrollIntoView({block:'nearest'})`。起因是一条只有真窗口才能撞到的事实：headless `--window-size=1000,700` 的 `innerHeight` 是 **613**（窗口装饰也算高度），而「显示」菜单有 23 项、597 px 高——贴着菜单栏底部弹出时最后几项画在屏幕外。**鼠标够不着的菜单项等于没有这一项**，4.1 那句「两步可达」在那台机器上就成了假话。视口高度属运行环境，既不许写死在 CSS 里，也不许写死在脚本里：脚本把它量出来打印进断言第 43 条 | 4.1 / 4.5 / #82 |
| 96 | 区带被关掉之后要留空槽吗？关掉菜单栏的人怎么回来？ | **轨道一起塌，并留一条不依赖菜单栏的路**。两处缺陷：① `chrome.ts:applyLayout()` 从没给 `#strip` 挂 `hidden`，于是「状态栏」那一格偏好是死的（能勾、勾了没反应）；② 光挂 `hidden` 不够——元素不显示了，网格那一行还留着 30 / 28 / 26 px 的空槽，CSS 注释里那句「不留空槽」当时是假的。落法：三条 `#app:has(> .menubar.hidden) { --menu-h: 0px }` 之类的规则让轨道跟着子元素塌，`applyLayout` 补上 `strip.classList.toggle('hidden', ...)`。③ 关掉菜单栏就把「偏好设置…」与「重置界面布局」一起关掉了——**关得掉、回不来**。图标栏因此常备一颗齿轮，显隐仍由 CSS 的 `:has()` 决定，代码里不问菜单栏状态（同一个值不留两个来源）；验收从齿轮真开一次对话框、把两条勾回来（第 46 / 47 条） | 4.2 / 4.5 / #86 / #95 |
| 97 | 界面上一格「改了没反应」的字段该怎么处理？4.4 的对象创建动画为什么没做？ | **要么实现，要么让它自己说清楚，不许留着骗**。两处今天不参与排版：`panels[*].dock`（区带重排还没做，`--tools-w` 之类只有左右两个落点）、`panels.tools.height`（工具箱占满画布那一行，CSS 里根本没有读 `--tools-h` 的规则——`dragResize` 那一支是死代码）。落法：两格都渲染成 `rowControl` 的 `disabled` 分支那种**带理由的只读行**（`data-row` 键保持稳定，验收第 40 条同时断言「属性面板的高仍是输入框」，防止把有效的也一起灰掉），`--tools-h` 那条写入删掉；值仍然留在偏好里，将来补实现时不改存储形状。一个能选、选完布局不动的下拉框比少一格控件坏得多：用户会以为已经改好了，然后去别处找真正的设置。**同一条判据决定了 4.4 的「对象创建 120ms 缩放淡入」不在今天做**：显示列表是文档状态的纯函数，7.3 的最小重绘靠「两条快照相等就不重画」工作，动画要往里放一个时钟。真要做时的口径已定——**只动 alpha 不动几何**（`scale` 若进 DrawOp，命中测试、`report()` 的逐位比对、以及「拖回后逐位恢复」那条 3.3 硬要求都会跟着抖），动画表住在渲染层、120ms 后清空，第 1 节「两侧不共享常量」的边界仍然成立。这份清单的家是 `LAYOUT.md` 第 9 节 | 4.2 / 4.4 / #85 / #86 |
| 98 | 快照里到底存什么？视口、配色光标、选择集这些跟着走的算不算文档状态？ | **视口与配色光标不进快照，选择集也不进**。`PageState` 只有 name / docs / flags / defaultDecimals / gridMode / bgColor：`viewport` 的 `size`/`dpr` 是画布的几何、`origin`/`scale` 是用户在你看不见的时候平移缩放出来的，撤销一条拖动不该把相机一起搬回按下之前——用户的直觉是「图形回去了」，不是「窗口也跟着跑了」。8.4 的 `VIEW.scale`/`origin` 同样不进（落盘字段与运行时字段在此分家，与 #51 同一条纪律）。配色光标 `colorCursor` **单调递增、永不回退**，与 id 同一条纪律（3.2）：重做装回的是原对象连它原本的颜色，撤销之后再新建必须拿到**新**一种配色，否则「新对象踩进旧对象的显示数据」会以配色的形式复现。选择集根本不是文档状态（4.2 的「界面自己记账」），但**对象没了就必须从选择集里掉出去**，这一条由 `Page.restoreObject` 就地收口，外壳与面板都不必再判一次（否则撤销一次新建之后，选择集里留着一个不存在的 id，下一次构造就把它当父项送进内核） | 第 6 章 / 3.2 / 4.2 / #51 |
| 99 | 重做一次新建时，自动标签撞车怎么办？手写的名字要不要跟着改？ | **只收拾自动标签那一种形状**：`/^[A-Z](?:′{1,3})?$/`（A、A′、A″、A‴）。撤销一次新建会空出一个字母，随后新建的点会拿走它；再重做，装回来的那一格与后来那个就成了两个 A——画面上看不见的重复，而 2.1 的自动命名整个前提就是「每个点一个名字」。`Page.relabelCollisions(added)` 只在 `EditCommand.do` 里对**这次重做才出现的格子**改名，判据取自动标签的形状：对不上的一律当作用户自己打的字（2.13 不要求名字唯一），重做一次把人家手写的「焦点」改成「B」是不该有的副作用。空操作的重做不改名（`sameSnapshots` 已经把那一格免掉了）；改名之后允许出现两个「焦点」，这是用户的选择而不是系统的疏漏 | 2.1 / 2.13 / 第 6 章 |
| 100 | 撤销是「反向执行一次修改」还是「装回一格状态」？新对象怎么被认领？ | **装回状态**（`install`），不做反向操作。反向操作要赌求值器可逆：3.3 只保证「参数回到原值 ⇒ 几何逐位相同」，而撤销一条拖动时**别的对象也可能已经变过**，那个前提根本不成立；赌输的画面是「撤销之后有个对象悄悄换了位置」。装回之后「撤销后长什么样」是一次赋值，与求值器无关；快照存的是 `Geometry` 的引用（内核各处都把它当不可变值），所以既不复制、也就不可能复制错。新增对象由 **id 水位认领**：`commit` 记下调用前的 `lastId`，跑完之后水位之上冒出来的那几个 id 就是这次新建的——`spec.ids` / `roots` 都写不出它们，因为调用时它们还不存在。之所以不能改成「让调用方汇报」，是因为有一类修改自己不说新增：画歪一笔时 `applyIntent` 报 `ok:false`，可那个退化对象照旧留在文档里（3.3 要它有效过、要后代冻结得住），**让它可撤销比让它闭嘴重要**。`install` 的两段顺序由依赖边的性质决定：删除按逆拓扑序（`detachNode` 只清父那一侧的 child 列表，孩子后走就会留下一条指着空父的边），装回按拓扑序（`addNode` 要求父已在图里） | 3.2 / 3.3 / 第 6 章 |
| 101 | 拖动中间态不入栈（禁止事项 3），那「按下之前」那一格谁来记？没等到松手就换了别的事怎么办？ | **命令层记，而且事件每来一次都要问它一次**。（1）`liveMove` 那一帧必须立刻改文档（画面得跟着手走），所以等松手那一批再拍事前快照，拍到的正是拖到一半的样子——撤销只回到上一帧，看起来像「按了没反应」。`DragAnchor` 在第一帧拍下闭包（被拖点及其全部后代），松手那一批把它当 `before` 交进 `commit`；`EditSpec.before` 这个口子的唯一合法用户就是它，`EditPlan`（外壳那份登记单）刻意去掉了这个字段。（2）**`intent.from` 故意不给命令层用**：它是机器自己算位移要的「按下那一刻的位置」，不是一段历史。拿它反推「按下之前那一格」等于重新求值一遍整棵子树，与 #100 直接冲突，而且 `POINT_ON_PATH` 的参数 `t` 会因此不再逐位相同（一个点的位置不等于一段历史）。（3）**每一个事件都走 `commitIntents`，空批次也不例外**：空批次是信息，它意味着手上那段拖动没有以松手收场（Esc、点了别处、按下即松开的一次点击）。这时起点不是扔掉而是**装回去**——那一段位移在栈上没有记录，留在文档里就是一笔撤销不到的暗账，2.16「所有修改型操作可撤销」正好在这一格落空。反面做法是在外壳里另写一份「这段拖动算不算结束了」的判断，那同一句规则就住进了两个地方。这两条都是 `test/command/intents.test.ts` 写出来当场暴露的缺陷，先前 1021 条断言没有一条碰到 | 禁止事项 3 / 2.16 / #72 / #100 |
| 102 | 口径（`DOCS`）每页一份还是整份文档一份？ | **整份文档一份**：`Document` 持有唯一的 `Caliber`，`Page.blank({ caliber })` 把**同一个对象**发给每一页。判据在格式里而不在审美里——8.3 的 `PAGE` chunk 根本没有 docs 字段，一个文件只有一个 `DOCS`；若运行时按页各存一份，保存时就得挑一份写回去，其余各页的口径在文件里静默蒸发。附带一条纪律：`setPageState` 必须**逐字段赋值**（`Object.assign`），不许换引用——换了引用那一页就脱离共享，而 `toGsb()` 写回的仍是容器那一个对象。检验方式是引用判等而不是深判等：`expect(doc.page(2).docs).toBe(doc.page(1).docs)`，浏览器那一条见 `tools/shot.mjs` 第 92 项（改一次网格间距，两页同时读到 21） | 8.3 / 8.4 / #98 |
| 103 | 页号能不能复用？撤销「删除页面」回来的是新造的一页还是原来那一页？ | **永不复用；装回的是命令扣着的同一个 `Page` 实例**。页号与对象 id 同一条纪律（3.2），水位只增不减。为什么不新造：新造意味着页号必须倒退或换号，而那一页里的对象 id、foreign 字节、视口、口径引用全得照着快照重来一遍——`toRecord()`/`fromRecord()` 那一趟是给 `duplicate` 用的（#107），撤销不必再走一次，因为实例本来就在手上。**代价写明白**：被删掉的那一页在撤销栈消失之前不会回收，一格 `ListState` 扣着一整页对象，上限就是第 6 章的 `MAX_ENTRIES = 512`。浏览器侧钉住了这一条的形状：撤掉一次复制之后再新建，拿到的是页号 3 而不是刚被撤掉的 2 | 3.2 / 2.16 / #100 |
| 104 | `Command` 该收 `Page` 还是收清单？「那一页还在不在」这个判断放哪儿？ | **收清单（`PageSet`），判据由每条命令自己回答（`resolves(set)`）**。第一版收的是 `Page`，`History` 另拿一个 `PageLookup` 问「这页还在不在」，不在就跳过——在 M5-A 那是对的（只有一页，永远不会不在）。多页之后冒出两件事：① 页面操作改的是**清单本身**，`Page` 参数表达不了，硬塞就得再发明一种命令形状，于是「跳过并丢弃」这条判据会在两个地方各写一遍；② 内容命令在页没了的时候要作废，而这恰好是各命令自己的事——`EditCommand.resolves` 查页，`ListCommand.resolves` 恒真（它落的正是「哪几页存在」）。落法：`Command.do/undo(set)`，`History.move` 一处判据、一处跳过 | 第 6 章 / 2.16 / #103 |
| 105 | 撤销一步之后，画面停在哪一页？ | **跳到这一步发生的那一页**（`App.jump(step.pageId)`），切不过去就不动。命令本来就带 `pageId`，`HistoryStep` 把它交给外壳。用户按的是「撤销刚才那一步」，而那一步发生在哪一页正是他已经忘了的事；留在当前页看到的画面是「按了撤销，这里什么都没变」——与 4.1 明令禁止的静默按钮同一种坏。切不过去（那一页刚好被后面那一步删掉）由 `setCurrent` 返回 false 收口：此时容器自己的焦点才是对的账，硬搬会把焦点指到一个不在清单里的页号上 | 2.16 / 4.1 / #104 |
| 106 | 最后一页允许删除吗？ | **不允许，但那句话由外壳说**。`Document.remove` 在清单只剩一页时返回 `false`，`actions.ts` 的 `delete` 分支先查 `pageCount <= 1` 并给出「文档至少要保留一页…」。8.3 的 `PAGE`「可重复，至少一个」是格式底线：一份没有页的文件打开之后画布无处可画。不抛错是因为删除来自菜单与标签上的 ✕，用户要的是「为什么删不掉」而不是一条异常（第 12 章禁止事项 6）；不静默是因为 #97「要么实现，要么让它自己说清楚」；而容器不写文案是因为它不该知道界面上那句话怎么说（3.1 的依赖方向）。附带一条：这一格不进撤销栈，「撤销删除」因此永远不必处理「把空文档撤回来」那种状态 | 8.3 / 第 12 章 / #97 |
| 107 | 复制页面怎么走？副本的对象 id 与原件相同还是顺延？ | **走 `toRecord()` / `fromRecord()` 那一趟，不拷内部结构**。那一套连 foreign 字节、缓存字段、依赖边次序、meta 与选择位一起搬，且 FORMAT 侧已有逐字节的往返测试；自己攒一份浅拷贝只会得到第二套「看着一样、重存时不一样」的实现。代价是这页的对象要重新求值一次，而 3.3 保证「参数相同 ⇒ 几何逐位相同」，所以代价只是时间。**页号是新给的（#103），页内 id 与原件同号**——id 是页作用域的（3.2），两页同号是这一层的设计而不是冲突；`duplicate` 若改用「全书顺延」反而会破坏「每一页是一本独立的对象表」那条（2.11）。浏览器第 78 项断言副本的 13 个对象 id 与原件一字不差 | 3.2 / 3.3 / 8.3 / #103 |
| 108 | 翻页（上一页 / 下一页 / 点标签）要不要进撤销栈？ | **不进**。改清单的那五样（新建、复制、删除、左移、右移）走 `commitPage`，重命名走 `commit`（页名住在 `PageState` 里，是内容不是清单），而 `prev` / `next` / `goto` 走 `gotoPage`——它一次 `setCurrent` 而已，不产生命令。判据与 #98「视口不是文档内容」是同一条：看着哪一页与平移缩放一样属于「你现在站在哪儿」，不属于「文档里有什么」。反面后果很具体：把切页记进栈，用户按 Ctrl+Z 时会先撤掉五次翻页才撤到那条构造——**他按的是撤销，不是倒带**。而 #105 已经把「撤销会跨页搬画面」这件事消化掉了，切页本身再可撤销就与它直接冲突（撤「切到页 1」会把画面搬回页 2）。浏览器第 82 项钉的就是这一格：连点两次标签之后 `undoLabel()` 仍是「移动 A」 | 2.16 / #98 / #105 |
| 109 | 2.11 明写的「页面缩略图」为什么 M5-B 没做？ | **记成欠账，不藏**。缩略图要的是「这一页画出来长什么样」，而今天唯一的出口是把 `DisplayList` 画到一块真 canvas 上；给 N 页各画一张小图会当场引入两个新问题——**什么算变脏**（拖动中？撤销后？切页时？）与 **8.3 的 `THMB` 要不要落盘**（不存就得每次开文件重画，存就要定基准尺寸，而像素比对的基准还没定，第 12 节「截图的自动比对」那一格欠着）。这两条都不影响页面操作与跨页撤销的正确性，却都会影响验收的可重复性，所以 M5-B 交的是清单、五种页面操作、跨页撤销与标签栏；`THMB` 字节今天由 `Document.opaque` 原样带着（读进不解释、写回不改动），将来缩略图落在「渲染层产出、容器只存字节」这一条路上，不必改 8.3 的形状 | 2.11 / 8.3 / 第 7 节 |
| 110 | 剪贴板算文档内容还是算会话状态？要不要接系统剪贴板？ | **会话状态，而且只在内存里**。三条判据：① 8.3 没有承载它的 chunk，禁止事项 5 不许另发明一种格式，于是「保存剪贴板」在格式里根本没有落点；② 撤销栈倒的是**文档**，不是「用户此刻手上拿着什么」——与 #98 把视口、#108 把「看着哪一页」留在栈外是同一条纪律，把剪贴板也倒回去会让 Ctrl+Z 悄悄改掉下一次 Ctrl+V 的结果；③ 系统剪贴板的三种通用格式（文本 / 图片 / 文件路径）装不下一份带依赖边与 id 引用的结构化对象，硬塞等于在应用外面再造一个私有格式。可观察的那一半由 `resetPage()` 钉住：换一次纸，文档重建、栈清空，`fragment()` 仍然给得出刚剪切的那四个格子。`ShellHost` 因此只暴露 `fragment()` / `setFragment()` 两个口子，动作层拿它读写，别处不知情。**「复制为图片」是另一件事**：那要的确是 PNG 字节，与系统剪贴板完全对路，归 M6 的导出（与「文件 › 导出图片」共用一个编码器） | 2.12 / 8.3 / 禁止事项 5 / #98 / #108 |
| 111 | 复制一个中点，剪贴板里是一个对象还是四个？剪切又删掉几个？ | **复制带走上游闭包（四个），剪切只删选中的那一格（连同它的依赖者一起没）**。闭包朝上不是风格：`Scene.add` 直接拒绝缺父的入图，一个孤立的中点连重建的可能都没有，粘出来的若是「一格 + 三条断边」，用户拿到的是一件贴不出来的东西。朝下则完全不该带：把依赖中点的那两条中位边也复制一份，粘贴就凭空多出三个用户没要的对象。**两个方向不对称的后果必须说出口**——剪掉 M 之后，靠它活着的那三个（两条中位边与那条度量）跟着没，而剪贴板里只有 M 及其三个前置，于是「Ctrl+V 贴回来的」与「Ctrl+Z 撤回来的」不是同一批东西。状态栏因此点名：`已剪切 1 个对象（剪贴板里连带 3 个前置对象），另有 3 个靠它们活着的对象跟着没——Ctrl+V 只贴得回剪切的那几个，要它们回来得按 Ctrl+Z`。让用户以为粘贴能救回级联掉的对象，比少一句文案坏得多 | 2.12 / 3.2 / 4.1 / #100 |
| 112 | id 重映射发生在复制时还是落地时？哪些 payload 里也藏着 id？ | **落地时**（`installFragment`），碎片里保留原 id，因为 `from → new` 这张表就是要 remap 的键；复制时就换号会让同一块剪贴板贴两次得到两套互不相干的键，第二次无从引用。碎片 `cells` 按拓扑序排列（`captureFragment` 拿 `idsInDepOrder()` 过滤，自己不再排一次），于是装回去单趟即可：前一格的父若没落地，`map.has(p)` 查不到就当场判 `dropped`，而它的依赖者下一格同样查不到——级联不需要额外的遍历。**全代码库 payload 里带 id 的只有两处**：`CALCULATION` 的逆波兰序列（8.7 的 `PUSH_MEASURE` / `PUSH_PARAM`）与 `ITERATION` 的深度参数来源（7.4，`0` 是常数深度、不是 id，因此不换）。两处的格式规定都是「那个 id 必须同时是父对象」，所以「父都落地了吗」这一道检查顺带覆盖了它们，不必各数一遍；加第三种带 id 的 payload 时必须同时改 `port()`，`test/document/fragment.test.ts` 有一条对照断言守着这件事（把 CALCULATION 的表达式里那个 id 换成新号，仍指回原件即红） | 2.12 / 3.2 / 8.7 / 7.4 |
| 113 | 粘贴落在哪儿、原地复制挪多少？为什么「哪个字段是位置」只能有一张表？ | **粘贴落在指针处，原地复制落在原物右下 20 屏幕像素处，两者共用同一个 `installFragment(page, frag, at)`，差别只在 `at` 怎么算**。落点是「碎片中心该去的那个世界坐标」而不是包围盒左上：拖动过的图形，中心才是用户眼里的位置。指针那一格只有一份换算（`App.pastePoint()` 把视口点交回 `worldOf`，7.1）——脚本里没有第二条公式，浏览器验收因此能用真 CDP `mouseMoved` 从窗口坐标反推。位移按**屏幕像素**定而不是世界量：缩到 1:200 时世界偏移会把副本推到画面外，缩到 40:1 时两份严丝合缝地叠着看不出区别，而这一功能的全部意义是「让用户看得见自己复制出了第二份」。**位置字段这张表（`positionOf`）每格最多一个**：自由点看坐标、变换看字面中心、度量 / 参数 / 计算看锚点；偏移量 `d` 与中心 `centerOf` 都读它。各数一遍迟早有一处漏掉某个类型，副本就会歪一半（锚点跟着走而几何不跟，或反过来）。只由线段 / 圆这类「自己没有位置」的格组成的碎片，中心退回原点，`d = at - 0` 照样自洽 | 2.12 / 7.1 / #52 |
| 114 | 「同层按 id 升序」在增量路径上翻了脸：没有父对象的新节点该插缓存的开头还是末尾？ | **末尾**（`DepGraph.addNode` 的 `at < 0` 那一支）。`topo()` 从头算那一趟以 id 升序取就绪集（`test/core/graph.test.ts` 明写「同层按 id 升序」），而 id 单调递增，所以「追加到末尾」正是那一条在增量路径上的样子；旧写法把无父节点插到索引 0，缓存一建立之后每画一个新独立点都跳到显示列表最前面。画布叠放按 (zOrder, id) 排（`render/display.ts`），面板列表按依赖序排（`Page.items()` → `idsInDepOrder()`），两边因此给出两套次序——而这两套次序都自称「对象的顺序」。修法只碰增量那一支，从头算的 `topo()` 一个字没改；爆炸半径靠整套套件确认（1173 例里唯一被改动到的是 `gsb_roundtrip` 验收 7 那条「拖一个有依赖者的自由点」，它原先用 `find()` 取第一个候选，而候选是哪个对象取决于列表次序——改成按 id 升序遍历、退化就把点挪回并要求 `invalidIds()` 为空，断言的意图回到 3.3 上，不再顺手测列表次序）。**顺带划一条界**：拓扑序不是唯一次序，凡是要钉「哪一些格子」而不是「排成哪一序」的断言都按 id 排序后比。撤销一次剪切是按快照把牵连掉的那几格重新挂回图上，增量插入得到的合法拓扑序与当初从头搭那一趟可以差一个尾巴（`11` 与 `10,13` 之间没有依赖边），这不是缺陷 | 3.2 / 第 5 节 / 2.11 / #100 |
| 115 | 「原地复制」复制的是剪贴板里那块碎片，还是当前选中的那几个？ | **当前选择集，而且它不许改剪贴板**。2.12 把两条分开写：粘贴 = 把剪贴板放到指针下，原地复制 = 把选中的东西在原地复制一份。写成吃剪贴板会同时坏两件事——用户复制甲、另选乙、按 Ctrl+D 得到的却是甲（画面上「按了个没反应的键」，4.1 明令禁止的那一种）；而如果 Ctrl+D 反手把选择集复制进剪贴板，用户下一次 Ctrl+V 贴出来的就不是他 Ctrl+C 的那一批了。落法是两条共用 `installFragment` 而**各取自己的碎片**：粘贴读 `host.fragment()`，原地复制现取 `captureFragment(page, [...page.selection])`，落点分别是 `pastePoint()` 与 `duplicateTarget(frag, page.scale)`。这条是浏览器验收查出来、node 侧那 51 例没查出来的：外壳测试里复制与原地复制拿的是同一个对象，两种来源在那个夹具上等价。补的那一例先复制 A、再选 B、按 Ctrl+D，断言副本跟着 B 走而 `clip.frag` 仍是 A 那一格（引用判等） | 2.12 / 4.1 / #111 / #113 |
| 116 | 动画的哪些配置进 `.gsb`，哪些只活在这次会话里？ | **进文件的只有 `meta.animated`（报名）与 `meta.animSpeed`（对象自带倍率）——8.4 的 `PARAMETER` payload 本来就有这两位，M5-D 不给文件格式添字段**；单次时长、循环模式、缓动、起点 / 终点、全局倍率一律属会话（`Animator.configs`）。三条理由：① 2.15 要的是播放器不是配置编辑器，而 `from`/`to` 是用户当场试出来的区间，不是构造的一部分——跟着文件走会让同一个 `.gsb` 在别人机器上以莫名其妙的区间动起来；② 添字段就是改 `FORMAT.md` 第 13 节那张 payload 表，而 8.4 那张表是规范给的（3.5「enum 就是 `.gsb` 类型」是同一条纪律：文件格式不是我们的实现细节）；③ 参数的 `value`/`min`/`max`/`step` 本来就在文件里，所以回来之后区间退回「对象自己的区间」是**自愈**而不是坏数据。代价要说清：重开文件得重新配一遍时长，因此对话框底部那一行明写谁随 `.gsb` 保存、谁属会话，而不是让它看起来像丢了。顺带一条同源的口径：面板与对话框显示的是**此刻生效的倍率**（`AnimState.speed`），不是文件里那个数——8.4 用 `anim_speed = 0` 表达「没配过」，而 0 摆在 `min 0.1` 的输入框里看着就像坏了 | 2.15 / 8.4 / FORMAT.md 第 13 节 / #110 |
| 117 | 换页（或换整份文档）时，正在放的动画怎么办？ | **装回排在页操作之前，忘掉配置排在页操作之后**（`App.gotoPage`：`freezeAnim()` → `docRef.gotoIndex()` → 切成功了才 `anim.forget()`）。反过来就是写错对象：`stop()` 写的是「当时那一页」的 params，页切过去之后再装回，写到的是新页上同号的那个对象（3.2 的 id 只在页内唯一，#108 说的是同一件事的另一面）。而「切到本来就在看的那一页」是**失败**（`gotoIndex` 返 `false`），失败不该顺手抹掉用户配好的那几格，所以 `forget()` 只能排在成功之后。`Animator` 因此把 `stop` 与 `forget` 分成两个方法，另给一个 `halt()` = 两者连做（`resetPage()` 换整份文档用的就是它）——分家是为了让外壳能把页操作夹在中间。撤销是第三种情形：`freezeAnim()` 只装回，`jump()` 再按「这一步发生在哪一页」决定要不要 `forget()`，撤销一条构造不该连带清掉动画配置 | 2.11 / 2.15 / 3.2 / #105 / #108 |
| 118 | 「记录当前状态」是暂停的别名吗？记完之后播放从哪儿继续？ | **不是别名；它是唯一那条改文档的动画动作，而且记完接着放**。四步：① 取 `anim.frames()`（此刻正在放的这些格的驱动量）；② `host.commit({label:'记录动画状态（N 个驱动量）', ids})`——`App.commit` 的第一句就是 `freezeAnim()`，于是那一格的**事前快照与动画无关**，撤销它退回的是「播放之前」，不是「记录之前那一帧」；③ 写帧值（`writeAnimValue`，只写原始数，夹区间与吸附仍归求值口径，#29）；④ `anim.rebase()` 把刚记下的这份认成新的基线，再 `anim.start()` 继续放。`rebase` 不可省：不重拍基线，用户按下停止会得到旧位置，可他刚刚才说过「这一帧我要留住」。另一头，「一次」放完自己 `stop()` 也走同一条装回路，外壳把出口写进那句话里（要留住最后一帧就先记录、再停止）——不这么做，用户看到的是「动完了却弹回去」，正是 4.1 禁止的那种「以为程序坏了」 | 2.15 / 禁止事项 3 / #29 / #116 |
| 119 | 「新建参数」在画布上是怎么落下来的？滑块那截轨道归谁量？ | **它是一条 `behavior:'freePoint'`、`signature: []` 的工具，画布上按下的那一点（吸附后）就是它的锚，四格走默认（值 1 / 区间 -10..10 / 级 0.5，小数位跟 `DOCS` 的默认小数位走）；不弹对话框**。三条依据：① 规范只说了这个对象「可拖动滑块改变数值的独立变量，带最小值/最大值/步长」（2.5），**从没规定它怎么被创建**，于是创建方式只能从既有机制里选。2.3 那段「参数槽位机制」要的是「每个工具声明类型签名，通用状态机自动累积、凑齐即构造」，而参数一个槽都没有——把它声明成**空签名的 `freePoint`** 就是那条通路的下界（一次点击即一整件事，与点工具同类），状态机因此只看见「无槽的 freePoint」，代码里没有 `if (tool.id === 'parameter')`（#70）；菜单那一项也是自动长出来的（`ui/menu.ts` 按 `target` 的类型族分组排序，新增一行工具表不改菜单）。② #87 那条判据：对话框是留给「必须打字」的输入的。四格里只有数值与区间真的需要打字，而那四格在属性面板上一直在（选中即可改，面板与画布滑块走的是同一条 `op:'param'` 通道）；位置反过来——它没有合理默认，只能由画布给。弹一张卡等于把三格有默认的摆在必经之路上，再让唯一没默认的那一格留在原地。③ 锚取的是**吸附之后**的落点（`anchorFor`，与 4.3 的落点规则同源），否则开着吸附放一个参数，它会跟旁边那个点差半个格。**滑块的几何只在 `display.sliderOf` 算一次**（轨道长 `SLIDER_TRACK_PX`、拇指半径、像素 ↔ 数值的映射 `sliderValueAt`），轨道矩形随 `HitTarget.sliderPx` 带出去给状态机与外壳，区间随 `MeasureGeom.range` 带出去：状态机因此**不读 params**、验收脚本也不再量一遍——一个数字只算一次，别处不许重算（与 #29 是同一类分工，只是这一次分的是「几何」而不是「数值」；#30 那句「一条约束只允许一个口径」是它的原型）。不这么做会出这样的错：视口一变，画上的轨与命中的轨分家，用户把指针拖到轨道尽头而拇指不动——正是 4.1 说的「看着像坏了」。写值方向同 #29：拖动与面板交的都是**原始数**，夹区间与吸附到 `min + k·step` 归内核求值口径 | 2.3 / 2.5 / 4.3 / #29 / #30 / #70 / #87 |
| 120 | 类型显示名表（`TYPE_LABELS`）漏了几个类型算 bug 吗？ | **算，而且必须由测试兜住**：这张表原先漏了九个类型（`CALCULATION` / `PARAMETER` / `TEXT` / `LABEL` / `IMAGE` / `ACTION_BUTTON` / `CUSTOM_TOOL_INSTANCE` / `COORD_SYSTEM` / `GRID`，`ObjType` 当时共 41 个成员，M6 补号后 42 个），它们的共同点是**没有对应的工具**，于是当初照着工具表填表就填漏了。后果出现在撤销菜单与状态栏上：放一个参数进画布，撤销菜单写着「构造对象 0x81」——浏览器验收第一次真的把参数点出来就撞见了它（M5-E1）。补全之后加了一条**枚举全遍历**断言：`ObjType` 每个成员的名字都不得仍是十六进制回退值，新增类型漏名字的代价由测试付一次，不由用户每次碰见付一次。判据是 4.1 那句「用户不该看见实现细节」：十六进制类型码是给开发者看的（`FORMAT.md` 第 13 节就按它组织），出现在用户的撤销菜单里就是把内部账本摊在桌面上 | 4.1 / 2.1 / 3.5 / #79 |
| 121 | `defaultDecimals` 落进 `DOCS` 之后，运行时还要不要留一份独立的内存字段？ | **不要；`DocsRecord.defaultDecimals` 是唯一真值**，`Page.defaultDecimals` 只是它的夹取读出口。原先 `Caliber` 上有 `docs` 与 `defaultDecimals` 两格，若只把后者「顺手也写进 docs」就会得到两处可分别改动的数——面板改一格、撤销装回另一格，正是 #97 那类「改了、有反应、重开之后没了」的更坏版本。落法：① `DOCS` 尾部追加 `default_decimals u8`（不改任何既有字段的顺序与宽度，`decodeDocs` 用 `u8Or(2)`，旧文件缺字节是合法情形不是损坏）；② **`version_minor` 0 → 1**——旧读取器虽能按 `payload_len` 跳过这一字节，另存为时却会 `drain()` 掉它，文件头必须如实声明它带着这一格（`FORMAT.md` 第 2 / 20 / 21 节）；③ `Caliber` 只剩 `docs`，`PageState` 去掉单列的 `defaultDecimals`，`sameDocs()` 比的是 `docs` 里那一格，`setPageState` 的 `Object.assign` 一并装回；④ `Document.fromGsb` 不再把 2 硬编回去。全程一条纪律：**能由 DOCS 推出来的数不做第二份记录**，撤销与重开读的是同一格 | 2.5 / 8.4 / 3.2 / #30 / #98 / FORMAT.md 第 8、21 节 |
| 122 | 迭代表改「深度由哪个参数控制」，为什么要新开一个内核 API 而不是两次 `setParents` / `replaceParams`？ | **因为两次调用之间夹着一个必然失效的中态**。`ITERATION` 的 parents 布局是 `[初象 × n, 映象 × n, 深度参数?]`，求值器钉死「深度参数必须是最后一项」且 `params.depthSource` 必须与它一致；先换 parents 会让常数深度的配置多出一个父项（`iteration_sets_unbalanced`），先换 params 会让引用找不到父项（`depth_source_not_parent`），那一帧的几何白算一遍还可能把错误码递到状态栏。于是 `Scene.replaceDefinition(id, params, parents)` 把两处赋值夹在同一次脏传播里、图结构校验失败则整批不动。上层形状：`op:'iterationSource'` → `Page.setIterationDepthSource`（按 `initialCount` 取前 `2n` 个父项，追加 / 摘掉末尾，非法来源整格跳过）→ 一次 `host.commit`。「有哪几格可改的数」也不另立清单：`NumField` / `numFieldsOf` / `withNumField` 一张表管 2.5 的四格与 2.7 的采样 / 区间 / 深度，面板行、画布滑块、撤轮换的标签、迭代表认的是同一批键；`NUM_FIELD_LABELS` 的键是整个 union，内核加一格而 UI 漏名字就编译红 | 2.7 / 2.5 / 3.3 / #29 / #30 / #119 |
| 123 | 对话框里的控件改了一个值，卡片为什么必须强制重画一次？ | **`open()` 把焦点落在第一个输入控件上，而 `refresh()` 的焦点守卫（#93）见焦点还在卡片里就跳过重画**。那道闸要挡的是「时钟每帧重画」与「用户正在这个控件里打字」，可控件发出的 `change`/`click` 是一次**已经做完**的决定。少了这一下，迭代表把深度交给参数之后「迭代深度」仍显示成可编辑的数字框，而模型里它已是只读——浏览器验收第 168 条第一次跑就抓到了：脚本改完来源，DOM 上那一行仍是旧控件。修法是给 `Dialogs` 收口一条 `run(action)`：先 `host.run`（动作仍只有这一个出口）再 `render()`；所有 `rowControl` 的回调都改走它，`refresh()` 的守卫原样保留给周期性与打字中途的重画。判据与 #84 同源：**一个意图只有一种表达**，而「界面上摆出来的值」必须跟着模型走，不能因为焦点在哪儿就停在过去 | 4.1 / #84 / #93 / #94 |
| 124 | 两线角平分线的 `branch` 该放进 params、extras，还是让求值器猜一支？ | **放进 `Params`，payload 尾部追加 `branch u16`**（第 7.1 节）。三条依据：① 猜分支是 3.3 的直接反例——两线相交给出两条互相垂直的平分线，拖动时按角度排序挑一支会让图形在两条线之间来回跳；② `PayloadExtras` 是「内核不读、只搬运」的通道（`unit_override` / `animated` 那一类），而求值器必须读这一格才能决定方向，放 extras 就等于让内核去读一个它不该读的字段；③ 8.4 的前向兼容只允许尾部追加，`u16Or(0)` 让旧文件的空 payload 合法地退回 0 而不是记 `truncated`。解码与写出的分工因此和所有其他追加字段一致：`INTERSECTION.branch` 是 8.4 既有字段用 `r.u16()`，`ANGLE_BISECTOR.branch` 是追加字段用 `r.u16Or(0)`。越界值按 `invalid_input/bisector_branch` 拒掉而不是夹取（与轨迹/迭代的「越界即拒」同一条纪律）；三点形式不读这一格，`paramsFactory` 给 0，UI 构造出来的对象与 M1 以来的字节逐位一致 | 2.3 / 3.3 / 8.4 / 第 7.1 节 / FORMAT.md 13.4 |
| 125 | 「弓形内部」要不要给 `Geometry` 新开一个 `bow` kind？ | **不要；复用 `ArcGeom` 加一个 `bow?: true` 标记**。第一反应是新开 kind，但 `SECTOR_INTERIOR` 本来就把父对象 `echoBoundary` 成 `arc`——扇形、弓形、裸弧三者的边界弧是同一条，只有「另一条边界」不同。新开 kind 的代价是 `traitsOf`（穷尽 switch）、`transformGeometry`、`path.ts` 的三处 switch、`slots.ts`、`machine.ts`、`display.ts` 五处以上都要长一个分支，而它们对弓形的正确行为**本来就是把 arc 怎么处理就怎么处理**；一处漏了就是编译红，一处写错就是静默的几何错误。标记方案让分叉只落在四个真正不同的地方：面积/周长公式、`interiorPath`/`outlinePath` 的弦、`hit.ts` 的 `insideBow()`、`geometryEquals` 的逐位比较（最后一条尤其不能漏，否则 3.3 会把扇形与弓形当成同一份几何）。`insideBow()` 用 `(q−c)·u ≥ r·cos(θ/2)` 一条公式同时覆盖劣弓形与优弓形：θ > π 时 cos 为负，圆心自动落入。类型补号 0x0054 走「只追加」通道，旧读取器按第 18 节裁决跳过并**保留字节**，因此不需要任何格式层改动 | 2.3 / 3.3 / 3.4 / 第 7.4 节 / FORMAT.md 13.4 |
| 126 | 「保存 / 导出图片 / 复制为图片」该在 `run(UiAction)` 里加一类动作，还是让对话框直接调平台层？ | **都不改文档，所以不进 `run`；对话框直接调 `ShellHost.exports` 拿字节，再由 `exports.ts` 做平台动作**。三条依据：① #84 的纪律是「改文档只经 `run`」，而保存 / 导出 / 复制为图片**只读当前状态**，硬加一类 `UiAction` 会把「不进撤销栈」伪装成一条命令，且 `applyAction` 里要长出第二套平台判断（纯 node 的假宿主没有 Blob / canvas / clipboard）；② 数据出口做成 `ShellHost` 上一个只读的 `exports` 口子，界面仍然只认宿主、拿不到 `Page` 的写方法，与 `doc` / `panelInput` / `fragment` 同一条边界；③ 编码与平台分开：`svg.ts` 归主 tsconfig（`lib` 只有 ES2022）、`exports.ts` 只在 `tsconfig.web.json` 下编译，于是「SVG 逐字符可单测」与「PNG 只能在浏览器里验」各自落在能验的那一侧。刻意**不给 `exports` 加写文档的口子**：打开要重建整份 `Document`、清时间线、忘动画账（`App.resetPage()`），与写出侧不是一件事，混在一起界面迟早绕过 `run`。headless 没有下载目录，所以 `downloadBytes` 记一笔带 `seq` 的 `lastDownload`，`App.report()` 原样带出——验收因此能等异步 PNG 落地、在页内 `read()`/`write()` 装回核逐字节相等，而不必钩 CDP 的下载事件 | #84 / #86 / #110 / 2.17 |
| 127 | Electron 壳该怎么接，才不把主项目拖进打包链、也不长第二份 UI？ | **独立 `desktop/` 子包 + 复用同一份 devserver + 只注入四个平台方法**。四条依据：① 主 `package.json` 至今只有 typescript 与 vitest 两个 devDependencies，把 electron 加进 dependencies 会推翻「离线、零构建依赖」这条底座；放进 `desktop/package.json` 后，浏览器形态 `npm test` / `verify:web` 一个字节都不用改。② 壳**不碰 `file://`**：`web/index.html` 用 ES module + 绝对路径，`file://` 会被 CORS 挡；`desktop/main.mjs` 直接 `import { startServer } from '../tools/devserver.mjs'`（为此给 devserver 加了主模块守卫，直接跑时行为不变），端口随机，`loadURL` 到它——两边加载的是**同一份转译字节**，不是壳里抄的第二套。③ 平台能力压到 `DesktopBridge` 四个方法；偏好用 shim 包成 `prefs_store.ts` 认识的 `getItem`/`setItem`，那份代码一行不改（#86 的兑现）。「打开」**不分叉**：`<input type="file">` 在 Chromium 与 Electron 里都弹原生对话框，两边共用 `read()` → `Document.fromGsb()`，不在主进程再实现一遍 `showOpenDialog`。④ `openGsb` 不进 `run(UiAction)`：换纸要 `anim.halt()`、清时间线、忘动画账、清手势，是「换一份文档」而不是「改一格内容」，混进动作层会让撤销栈出现一条装不回去的步骤（#126 的同一条界线）。root 下 Chromium 拒绝不带 `--no-sandbox` 启动且这道闸在进程早期就查过，只能由启动命令传；生产打包应去掉 | 3.1 / 8 / 2.17 / #84 / #86 / #126 |
| 128 | 打包该引入 electron-packager / electron-builder，还是自己摆目录？ | **自己摆**（#128）。三条依据：① 主项目至今零运行时依赖、零构建器，加一层打包器就多一个要下载、要版本对齐、要读懂隐式行为的东西；而 Electron 认的布局本来就是 `<app>/<binary>` + `resources/app/{package.json, 源码}`，`desktop/pack.mjs` 一次 `cp` 就能摆出来。② 运行期目录与源码树同形，`tools/devserver.mjs` 的 `ROOT`、`desktop/main.mjs` 的 `../tools/devserver.mjs` 与 `./preload.mjs` 都不用改一个字——壳里没有第二套路径口径。③ 产物必须自证：`DSG_VERIFY=1 ./dist-desktop/dsg-sketchpad --no-sandbox` 用**打出来的二进制本身**跑 8 条冒烟（8/8），而不是拿源码目录再跑一遍充数。`--no-sandbox` 只在 root 开发机需要，生产分发应去掉 | 第 13 章 / #86 / #127 |
| 129 | 加一批专业几何构造，为什么不开新的 `Geometry` kind、也不做 2.10 的「自定义工具库」？ | **开六个 `ObjType` + 工具，几何公式单独一层；2.10 的工具库是另一块（M8）**。四条依据：① 六个新对象求出的都是已有的 `point` / `line`，`geometryEquals`、`transformGeometry`、`hit.ts`、`display.ts`、`traitsOf` 全都不必动——新开 kind 会让这些 `switch (g.kind)` 各长一个分支，而它们对「一个心」的正确行为本来就和普通点一样（与 #125 复用 `ArcGeom` 的裁决同构）。② 几何口径放 `geometry/triangle.ts`，求值器只做「取父点 → 调公式 → 包 `Geometry`」；五个三点构造共用一个 `trianglePointEvaluator` 骨架，不写出五份略有不同的取数逻辑。公式本身可脱离 `Scene` / `Params` 单测，还能用「中线反射」与「分点公式」两套独立口径互证。③ 编号只追加（0x0006–0x000a、0x0023），`version_minor` 不动、定宽字段不动，`classifyType` 从 `EVALUATORS` 自动跟上；两条覆盖率守卫（探针集合 / 夹具集合 === 求值器全键）会把漏接的 codec 立刻逼红。④ 2.10 的「选中一组对象 → 创建自定义工具 → 工具库命名/图标/排序/导入导出」是一整套会话状态与 `TOLS` chunk，不是「作陪位中线」这条构造的同义词；本轮先把专业构造做成内置类型，工具库留作独立一轮。「更多」的方向：Brocard 点 / 九点圆 / Euler 线 / 旁心 / 重心（现在可由两个中点组合） | 3.3 / 3.5 / 8.9 / 2.10 / #29 / #125 |
| 130 | 要覆盖「近代欧式几何 / 联赛二试作图题」，该加哪些预设构造？这些构造为什么还是「内置类型」而不是 2.10 的用户自定义工具？ | **先补十四个内置构造，`TOLS` 自定义工具库另作一轮**。四条依据：① 覆盖度：近代三角形几何（五心、Gergonne/Nagel、等角共轭、螺旋相似、Simson、九点圆、Euler 线）与联赛二试（根轴、极线、调和点列、反演）各有一条开箱即用的构造，且它们互相可组合——外接圆 + 圆上点 + 西姆松线、两圆 + 根轴 + 极线正是常见题设。② 与 M7 同一条纪律：新对象求出的仍是已有 `point` / `circle` / `line`，`geometryEquals` / `transformGeometry` / `hit.ts` / `display.ts` 一行不动；公式集中在 `geometry/advanced.ts`，求值器用 `advancedPointEvaluator` 统一「取 N 个父点 → 调公式 → 包成 Geometry」骨架，十四个类型没有十四份取数逻辑。③ 编号只追加：0x0010–13 已被线类占用，点段顺延到 0x0014 起（第一次分配撞上 SEGMENT/RAY，被 TS 的「对象字面量重复键」当场挡下，见本节）；`version_minor` 不动，十四个类型全是空 payload，走 8.4 前向兼容。④ 2.10 的自定义工具库是「选中一组对象 → 录成工具 → 命名/缩略图/排序/导入导出 + `TOLS` chunk」的一整套会话状态，与「作一条陪位中线」不是同义词；先让预设构造足够密，再谈让用户自己录。**当时仍未做**（M8b 已补 Brocard 点与旁切圆）：Brocard 点、Fermat 点、Miquel 点、完全四边形的 Newton/Gauss 线、旁切圆 | 3.5 / 8.9 / 2.10 / #29 / #129 |
| 131 | 三个旁切圆与两个 Brocard 点，该占五个 `ObjType` 还是三个？ | **三个**。两条依据：① 三个旁切圆是**同一个构造在三种 parents 次序下的三个实例**——`EXCENTER` 早已立下「parents[0] 是所对顶点，轮换即换哪一个」的约定（2.10 的参数顺序语义），旁切圆与旁心共用 `I_A = (−a:b:c)`，只有半径公式不同；给 A/B/C 对各发一个号，等于把同一份几何代码复制三遍并逼 `TYPE_RANGES` 多一段。于是 `EXCIRCLE` one type + 一条工具，工具槽 0 的角色明写「所对顶点 A」，重排 parents 得另两个——单测里三个圆心 (−2,2) / (3,−3) / (6,6) 与半径 2 / 3 / 6 逐一钉住。② 两个 Brocard 点**必须两个编号**：Ω₁ 与 Ω₂ 是同一个三角形上两个不同且互为等角共轭的点，不是同一构造换次序（轮换 vertices 只把 Ω₁ 映成 Ω₁），没有「parents 顺序」这把钥匙可用。三点共线 / 顶点重合一律走 `Result`；等边三角形上二者与五心重合，是公式的连续极限而非退化特判。单测用两套独立口径互证：定义角 ∠Ω₁AB = ∠Ω₁BC = ∠Ω₁CA（cot ω = (a²+b²+c²)/4Δ）、与 `isogonalConjugate` 互化、以及 Brocard 圆 ∠OΩK = 90°（O 外心、K 陪位点）。三个类型全是空 payload、`version_minor` 不动 | 2.10 / 3.5 / 8.9 / #29 / #129 / #130 |
| 132 | 用户要求删除 `agents.md` 4.1 的「两步可达」硬纪律。删到什么程度？可达性搜索还要不要留？ | **删「≤2 步」上限及其全部强制检查，保留可达性查询基础设施**。四条依据：① 该上限已从源头（`agents.md` 4.1「必须」）派生出 `menu.ts` 的 `CAPABILITIES` 十项台账 / `REACH_LIMIT=2` / `reachableWithin()` / `ReachViolation` / `violationText` / `stepsToTool` / `actionLabel` 一整套守卫，以及 `menu.test.ts` 的「全部达标 / 反向对照 / 每条工具 ≤2 步 / 三层深仅两组例外」断言、`shot.mjs` 十几处「两步可达」文案、三份文档 70+ 处引用——只删规格文字而留着代码守卫，等于纪律还活着，做分层菜单时测试会先红。于是整块守卫删除，测试改守「每个动作 / 每条工具至少一条可达路径」，验收文案中性化为「菜单可达」（`check` 数与逻辑不变，仍 209 条）。② `ALL_ENTRIES` / `buildEntries()` / `pathsFor` / `minSteps` / `pathOf` / `labelOfActionKey` **不是纪律**：`chrome.ts` 用 `pathOf` 给图标栏 / 状态栏写 tooltip、`dialogs.ts` 用 `labelOfActionKey` 给键位编辑器显示「编辑 › 撤销」这类中文路径、`shortcuts.test.ts` 用 `ALL_ENTRIES` 断言「每条绑定对应界面上真实存在的动作」、`menu.test.ts` 用 `menuActionKeys` 守 #84 的 action key 一致性。删了它们，键位编辑器就只会显示 action key。保留它们，但去掉「≤2」这道闸。③ 保留的最低要求是「入口不许藏起来」——`menu.test.ts` 现在断言 `ALL_TOOLS` 每条工具 `minSteps(...) !== null`、入口面覆盖全部工具、`collectPending()` 占位项仍可达。分层菜单、工具文件夹、逐级展开的分类（参考原版几何画板左侧「工具文件夹」18 类）自此合法，为「工具语义分组」扫清障碍。④ **历史不篡改**：§9 各历史裁决、§11 各里程碑章节里提到 4.1 / `reachableWithin` 的原文是当时的决策依据，逐条改写会把决策台账改写成事后之明，故一律保留，由 §1 顶部统一声明「以废止为准」覆盖；只把 §1 / §2 / §3 / §10 这些**描述当前状态与模块职责**的地方改准，把 `LAYOUT.md` §11 第 5 条这类**还在指导后续开发**的操作指引改掉 | 4.1 / 4.5 / #83 / #84 / #70 |
| 133 | 60 条工具一字排开的菜单要按语义分组并可折叠，分组信息放哪一层、标题怎么进菜单、折叠态存在哪？ | **分组表放 `ui/` 纯数据层，标题挂每组首项，折叠态是会话内视图状态**。四条依据：① 分组是**呈现口径**不是工具行为——放进 `Tool` 类型会让 `interaction/tools.ts` 与 `machine.ts` 长出一个与判收无关的字段，而 #70 的纪律是「工具是数据、状态机是代码，判收只看签名」。于是新建 `ui/tool_groups.ts`（零依赖，按 id 引用工具表），`menu.ts` 单向 import 它，不产生循环。② **不插入独立「标题项」**：`MenuItem` 加可选 `groupId` / `groupTitle`，标题挂在每组第一项上。若插一个没有 action 的空条目，「菜单项数 ≡ 工具数」「每项一条可达路径」（`ALL_ENTRIES` / #84）全要开特例，而这两句正是可达性查询与键位编辑器的底座。组界分隔由标题承担，`separatorBefore` 只留给文件/编辑等静态菜单。③ 组标题**刻意用 `div[data-group-head]` 而非 `<button>`**：验收脚本 `clickByText` 按 `#pop button` 找按钮，标题若是按钮，点「三角形的心」就会误命中标题而不是工具；`div` + `role="button"` + `tabindex` 既能键盘操作又避开按钮集合。④ 折叠态存 `Chrome` 的一个 `Set<groupId>`（会话内，跨菜单重建保持），**不进撤销栈、不改文档、不进 `UiPrefs`、不进 `.gsb`**——与 #116 动画配置同一条界线：这是「这一会儿我想少看几行」的临时视图状态，不是布局配置；登记在 `LAYOUT.md` §9 诚实清单。顺手修了 `popNode` 里 `<hr>` append 到 `this.dom.pop`（随后被 `replaceChildren` 冲掉）的既有 bug：分隔线以前根本没渲染出来，分组改造正好需要它进 `frag`。**分组表是手写而 `ALL_TOOLS` 会一直长**，故 `tool_groups.test.ts` 用覆盖率守卫钉住「60 条恰好各归一组、组内菜单归属 = `menuIdOfTool`、组不跨菜单、组首项带 groupTitle」——M7/M8/M8b 每轮加工具都会先撞红，而不是让新工具悄悄落进「其它」兜底组 | 4.1(#83) / #70 / #84 / #116 / #132 |

---

## 10. 测试 ↔ 验收场景映射

`agents.md` 第 11 章 12 条验收标准，当前覆盖到的层级（「浏览器级」= `npm run verify:web`，见第 9 节 #82）：

| 验收 | 覆盖 | 位置 |
|---|---|---|
| 1 基础联动（中位三角形实时跟随） | ✅ 内核级 + 交互级 + **浏览器级** | `test/core/scene.test.ts`「验收 1」；`test/interaction/machine.test.ts`「拖动自由点时子树跟着走（验收 1 的交互形式）」——一次 `drag` 事件产生中途 `liveMove` + 松手一条 `endMove`，子树在每帧都跟着走且拖动中途不留撤销素材（禁止事项 3 的可执行形式）。浏览器里那一遍由 `tools/shot.mjs` 的 `medial` 场景跑：派发**真实 PointerEvent** 把顶点 A 从 (0,0) 拖到 (2,3)，断言两个相邻中点各走位移的一半（`1, 1.5`，精确到 1e-9）、BC 的中点**一动不动**（依赖图没有过度传播）、无降级、度量对象仍在、图层计数里网格/坐标轴/标签/度量文本各就各位，另截图人工核对 |
| 2 退化恢复（两圆分离→交点无效→拖回精确恢复） | ✅ 内核级 + **浏览器级** | `test/core/scene.test.ts`「验收 2」+ `fuzz.test.ts` 的全场景复原。浏览器那一遍用 2.12 的**整组拖动**把第二个圆平移 +8（圆心与半径点一起走，半径恒为 3，否则测的就不是「相离」而是圆自己缩了），断言两个交点 `state='invalid'`、几何**不是 null**（3.3 冻结在最后有效值）、`isUsableInput=false` 却仍进命中表并被淡画（`point` 层操作数不掉）、再拉开一截时冻结位置一个字节都不动、拖回后与最初逐位相同且回到 valid。这一跑暴露了 #80 与 #81 两个只有真事件才能撞到的缺陷 |
| 3 轨迹 | ✅ 内核级 | `test/core/locus.test.ts`「验收 3」（3 例）：C 在 AB 上、以 C 为圆心过 A 作圆，对 C 取该圆的轨迹 ⇒ 边界是**以 B 为圆心、`|AB|` 为半径的圆**（这一族 `|r′| = |c′|` 处处无包络，裁决见第 7.7 节①）；拖动 A、B 后形状实时正确且与从零重算逐位一致。同文件另 24 例覆盖点的轨迹、包络上下两支、部分采样落空、三条上限、状态机（invalid 冻结 / stale 传播）、`rdp`/`simplifyTo`/`circleFamilyCurves` 纯函数 |
| 4 迭代 | ✅ 内核级 | `test/core/iteration.test.ts`「验收 4」（2 例）：三角形初象 + 三条中点映象 + depth 5，逐级与测试里独立写的参考中点映射**逐位一致**；改变初始三角形形状实时更新、复原后与从零重算一致、层级收敛到重心（第 5 级最远点距重心 `= (√125/3)/32`，用位似比而不是容差验证）。同文件另 18 例覆盖 parents 布局校验、初象/映象角色、深度两条来源与两条上限、失败级截断与第一级报错、展开纯函数性 |
| 5 度量联动（三内角求和恒为 180°） | ✅ 内核级 | `test/core/scene.test.ts`「验收 5」：三个 `MEASURE_ANGLE` + 一个 `CALCULATION` 求和，任意拖动顶点文本始终是 `180.00`（度制口径见第 9 节 #26，`°` 由渲染层追加见 #27）；父对象退化时求和转 stale 并冻结文本、拖回后与从零重算逐位一致；另有度量同步、分母归零后恢复原值 + `measure.test.ts` 49 例 + `calc.test.ts` 16 例 + `expression.test.ts` 45 例 |
| 6 变换（向量平移多边形） | ✅ 内核级 | `test/core/scene.test.ts`「验收 6」（三角形三顶点同步、原型不动、拖动驱动点实时跟随、与从零重算逐字段一致）+ `transform.test.ts` 38 例、`mat2x3.test.ts` 25 例 |
| 7 文件往返 | ✅ 格式级 | `test/io/gsb_roundtrip.test.ts`「验收 7」：两页各 30+ 件、**共 74 个混合对象**（35 个已实现类型全用上，含轨迹折线、迭代展开、变换矩阵这类缓存字段）保存 → 打开 → 四条总断言：报告干净、`GsbDocument` 逐字段相等、场景快照逐字段相等且 id 恰为 1..N、**再写一次字节逐位相同**。同文件「验收 8」另有一页 **60+ 对象**的单机版并当场拖动一个有多个孩子的自由点后往返（「拖动中间态不入栈」那条在应用层由 `test/command/intents.test.ts` 钉，见上一行）。容器侧那一半 M5-B 已接上：`test/document/document.test.ts` 里「逐字节往返」那一例把**三页文档**写出去再读回来，断言页号、名字、每页对象与 `DOCS` 全在；同文件「文件里一页都没有」那一例断言损坏到这份上也开得开（补一页空的，8.3 的「至少一个」）。`duplicate` 那两例还钉住了 foreign 字节跟着复制走（#107 选这条路的理由）。「保存 → 关闭 → 打开」的**文件入口**（对话框与真实磁盘）属 M6，格式与容器两层已把它的正确性钉死 |
| 8 损坏容错 | ✅ 格式级 | `test/io/gsb_roundtrip.test.ts`「验收 8」+ `gsb_frame.test.ts` / `gsb_doc.test.ts`：**逐字节破坏**三类真实场景——页尾截断（第 2 页损失、第 1 页逐字段复原、`page_truncated` 带 `pageId` 与缺失条数）、伪造 label 长度（游标错位，用 `ByteWriter.str()` 探针证明改的确实是那个字段；同页其余对象与 docs/meta 全部保住、`object_overrun {field:'label'}`）、翻转一个**对齐填充**字节（`crc_mismatch` 而 opaque payload 一字未变，证明 CRC 覆盖填充）。此外还有 CRC 不符宽松解析、`ENDC`/`chunk_count` 走帧、重复 META/DOCS、未知 chunk 与 foreign 对象的字节保真。**「明确提示」的文案属 UI（M6）**，格式层给出的是 `ReadReport` 的 `faults` / `warnings` 与 `LinkedPage.dropped`（`FORMAT.md` 第 19 节的完整矩阵） |
| 9 撤销 | ✅ 内核级 + 应用级 + **浏览器级** | 应用级 `test/command/`（**83 例** = M5-A 的 68 + M5-B 的 15）：`state.test.ts` 20 例管快照本身（`affectedIds` 的闭包、`install` 的两段顺序、`sameSnapshots` 的引用判等），`edit.test.ts` 15 例管 `commit` 那一格（新建的 id 水位认领、空操作免记、`coalesceKey` 合并、`spec.before` 那条拖动口子、**那一页不在清单里时两个方向都不动别的页** #104），`history.test.ts` 14 例管栈（跨页一条时间线、512 上限、指不到页的条目就地丢弃、`undoLabel()` 的文案），`pages.test.ts` 14 例管**清单那一半**（`installList` 的三步顺序、目标里没有的那几页被摘掉、**撤销删除装回的是同一个 `Page` 实例** #103、没真的改变就不占一格、清单命令不与任何命令合并、#104 的跳过并丢弃之后下面的格子照常撤），`intents.test.ts` 那 16 例管**意图 → 命令**这一路（拖动整段只占一格、撤销回到**按下之前**而不是上一帧、没松手就换事时起点装回、禁止事项 3）。容器与页面动作的另一半账在 `test/document/document.test.ts` 28 例（页号水位、口径共享、五种页面操作与字节往返）与 `test/shell/actions.test.ts`（M5-B 那 10 例：`applyPage` 每一支落到哪个登记处、#106 那句话、#108 的两族分界）。`roundtrip.test.ts` 4 例就是这一条验收：十种操作各十轮 = 栈上正好 100 格 → 撤销 100 次逐位回到开局 → 重做 100 次逐位回到收场，且往返之后每一格的 `geometry` **仍是同一个对象**（证明撤销是装回状态、不是重新求值，#100）。浏览器那一遍分两段：`checkHistory()` **14 条**（`medial` 场景真拖动 → Ctrl+Z → 顶点与三个中点连同那条度量读数一起回去 → Ctrl+Shift+Z 一起回来；空栈按 Ctrl+Z 给的是「没有可撤销的一步」而不是沉默，4.1 的失败要解释），`checkPages()` **17 条**（第 76–92 项：跨页撤销跳到那一步发生的那一页 #105、撤掉复制再重做回来的是同一个页号 #103、此后新建拿到 3 而不是退还的 2、连点两次标签 `undoLabel()` 不变 #108），M5-C 再加 `checkClipboard()` **22 条**（第 93–113 项：Ctrl+C 之后栈上一格没占、Ctrl+V 的一整套四个在同一格里、撤掉重贴拿到的是新号而不是退还的 14–17、Ctrl+X 那一条命令删两级而贴回来的少一个、剪贴板熬过换纸）。剪贴板本身的账在 `test/document/fragment.test.ts` **21 例**（上游闭包 / 换号 / 位置的搬运 / 显示数据与选择集 / 跨页），动作层那四条的账在 `test/shell/actions.test.ts` 的 **M5-C 那 8 例**（复制不占栈、粘贴落点与撤销、剪切一格与级联点名、原地复制吃选择集、跨页） |
| 10 性能 1000 对象 60fps | ✅ 内核级 | `bench/drag.bench.ts`：混合池自 M2-A 起含多边形与度量、自 M2-B 起含向量与四种变换、自 M2-C 起含参数与计算；M2-D 起另设**验收 10 专组**——987 个混合对象 + 3 条 200 采样轨迹 + 1 组 5 层迭代 = 恰好 1000 个对象，三种拖动（轨迹驱动点 / 迭代初象 / 无关自由点）分别对应最坏帧、迭代帧、典型帧，数字见第 1 节两张表（最坏帧平均 0.484 ms，占帧预算 2.9%） |
| 11 布局持久化 | ✅ UI 级 + **浏览器级** | `test/ui/prefs.test.ts` 18 例：默认值 ≡ 4.5 参考布局、`sanitize()` 幂等且逐面板钳取、`resetLayout()` 只还原布局不动快捷键、折叠 ≠ 隐藏、**`prefKeyPaths()` 与文档字段名交集为空**（#86）。浏览器侧 `src/shell/prefs_store.ts` 在折叠 / 隐藏 / 拖完分隔条时写 `localStorage`（拖动过程中只改 CSS 变量，一次拖动几百条 `pointermove` 不该把偏好文件写成日志），启动时 `loadPrefs` → `parsePrefs` 收口：坏值整份退回默认。存储载体换 userData 下的 json 也只改这一个文件。M4-G-3 把这一条从「手动 CDP 探针核对过」升级成常驻断言（`LAYOUT.md` 第 10 节）：偏好设置两步翻折叠 → 画布 566→686 px（第 41 条）、**重新加载页面后仍是折叠的**（第 42 条 = 这条验收的「重启应用」）、显示 › 重置界面布局真的还原并吭出「布局已重置」（第 44 条）、关掉状态栏与菜单栏时轨道一起塌且画布补回那一段高（第 45 条，#96）、从齿轮进偏好设置把两条勾回来（第 46–47 条）、无效字段渲染成带理由的只读行而有效的仍是输入框（第 40 条，#97） |
| 12 演示模式 | ✅ UI 级 + **浏览器级** | 显示菜单「进入演示模式」+ 面板「演示模式」开关 + `F5` 绑定，同一个 `{kind:'mode',mode:'presentation'}` action（#84，且这一项本身是 `'toggle'`：写成 `on: true` 就进得去出不来，#94）；`chrome.ts` 在 `#app` 上挂/摘 `presentation` 类，CSS 隐藏菜单栏 / 标签页 / 图标栏 / 面板 / 状态栏 / 分隔条并让网格塌成 `"stage"` 一格，`Esc` 由 `app.ts` 单点退出（#93）。面板输入快照把演示态算进去，因此演示中属性面板与右键菜单同步变只读。浏览器断言第 55–56 条量的是「菜单栏不再占位、画布宽 = 窗口宽（1000 / 1000 px）」与「Esc 后区带都回来」 |
| + 2.5 参数与滑块（第 11 章之外，随 M5 交付） | ✅ 内核级 + 交互级 + 应用级 + **浏览器级** | 内核级 `test/core/calc.test.ts` 的 range **3 例**（区间是求值结果的一部分、只换区间的两个度量不相等）+ `test/document/page.test.ts` **5 例**（`setNumField` 一格一个键且不改动别的格、非参数对象按身份跳过、原始 3.4 与求值 2 并存、区间写坏时 3.3 把值与区间一起冻住、命中表带 `sliderPx` 且落在命中框里）+ `test/render/display.test.ts` **7 例**（轨道在文本行下方且长度是屏幕定值、机头停在**求值后**的值上、命中框包住文本行与整条轨道、`sliderValueAt` 只换算不夹取）。交互级 `test/interaction/machine.test.ts` **10 例**（零签名工具在落点造出参数、状态栏说清去哪儿改这个数、吸附后的落点、中间帧 `liveParam` 松手 `endParam`、拖出两端得 `min`/`max`、按下即松开算选中而不是拖动、改了区间轨道跟着变、拖动不改锚点）+ `test/interaction/tools.test.ts` **4 例**（全表只有 `select` 与它是空签名、默认四格、小数位跟 `DOCS` 走且夹到 `MAX_DECIMALS`）+ `test/interaction/apply.test.ts` **3 例**（原始数入 payload 而画布显示 3.5、live+end 同值幂等、目标没了不弄坏整批）。应用级 `test/ui/panel.test.ts` **3 例** + `test/shell/actions.test.ts` **4 例**（撤销标签「最大值 5」、没选中时说一句话而不是静默）+ `test/command/intents.test.ts` **4 例**（中途零格、松手一格、同一滑块两次并一格、两个滑块两格、Esc 装回）+ `typeLabel` 的枚举全遍历 **1 例**（#120）。浏览器级 `checkParameter()` **20 条**（第 141–160 项）：菜单里真有那一条、点画布真落一个参数、拇指拖到两端分别得到 min 与 max、中途不入栈而松手入栈、Ctrl+Z 退回按下之前、面板那四行读出来的是求值后的数 |
| + 2.15 动画时钟（第 11 章之外，随 M5 交付） | ✅ 内核级 + 应用级 + **浏览器级** | 内核级 `test/document/animation.test.ts` **46 例**：相位算术（`loopShape` 三种循环各自的端点、`easeCurve` 四条曲线的单调与端点、`trackValue` 的绝对性）、两种驱动量各自的可动画判据与区间、`Animator` 的 start/pause/stop/toggle/rebase/halt/forget 逐条、多轨共用一个 clock、倍率乘在增量上、一帧都不进栈（`repaints` 与栈格数一起断言）、空表视为走完。应用级 `test/shell/actions.test.ts` 的 M5-D **7 例**（报名滤掉不能驱动的、播放不改文档、停止装回并说话、非法倍率退回默认、记录走 commit 且撤销退回播放之前、改文档前先装回、换页 forget）+ `test/ui/panel.test.ts` **5 例** + `test/ui/menu.test.ts` **2 例**（`F4` 与那五项的菜单可达）。浏览器级 `checkAnimation()` **27 条**（第 114–140 项，`animate` 场景 12 步）：那一下真点击出来的 `POINT_ON_PATH` 就是驱动量、暂停 200 ms 之后画面纹丝不动（证明 rAF 真的摘掉了）、放完「一次」自己停并把话说明白、播放中拖端点会先装回再改文档、几十帧之后 Ctrl+Z 撤的是用户自己那一步、换页回来清单还在而配置已忘 |
| + 2.7 构造参数行 / 迭代表 / 默认小数位（第 11 章之外，M5-E2） | ✅ 内核级 + 应用级 + 格式级 + **浏览器级** | 内核级 `test/core/numfields.test.ts` **10 例**（哪一型有哪几格只由 `numFieldsOf` 说、写只写不算、可空的只有区间两端、非有限数与字段/类型不匹配一律不写、只动被点名那一格）+ `test/core/scene.test.ts` **2 例**（`replaceDefinition` 一次换掉 t 与宿主路径后几何按新定义重算；未知 id / 类型不符 / 父项不存在 / 成环四种校验失败整批不动）。应用级 `test/document/page.test.ts` **7 例**（`setNumField` 一格一键、`setIterationDepthSource` 常数↔参数互换 / 换参数 / 非法来源跳过 / 混合选择只改其中的迭代、默认小数位写进 DOCS）+ `test/ui/panel.test.ts` **5 例**（`iterationGroups` 只给 ITERATION 开组、深度行与属性面板同源、来源下拉是本页参数投影、代管后转只读、来源指向已删参数时补一个说得清的选项）+ `test/shell/actions.test.ts` **1 例**（`iterationSource` 动作进栈、坏值只报错不改文档）+ `test/document/document.test.ts` **1 例**（`defaultDecimals` 走完字节往返、撤销装回、页面状态不再单列一份）+ `test/ui/menu.test.ts`（`help:iter` 从 pending 台账移除）。格式级 `test/io/gsb_doc.test.ts`（`DOCS` 往返带追加字段、旧文件缺字节按 2 缺省、再往后的字节 drain）、`test/io/gsb_roundtrip.test.ts` 的 `DOCS` 夹具改用非默认 4 位，把这一格纳入「逐字段 `toEqual`」。浏览器级 `checkM5E2()` **13 条**（第 161–173 项，`aggregate` 场景）：轨迹 / 迭代 / 参数都装成有效对象、三格构造参数进面板且改一格读得回、迭代表菜单开出且一组三行、**走真实下拉框换深度来源后父项与 params 同步**、深度行随即变成带理由的只读行、默认小数位写进 DOCS 且 Ctrl+Z 一起装回 |
| + 2.2 两线角平分线 / 2.3 弓形内部（第 11 章之外，M6） | ✅ 内核级 + 格式级 + 渲染级 + **浏览器级** | 内核级 `test/core/objects.test.ts` **3 例**（branch 0/1 给出两条互相垂直且同过交点的平分线、挪动交点时选中的那一支不跳变、越界按 `invalid_input` 拒且三点形式不读 branch；原有的三点/平角/退化三例照旧）+ `test/core/measure.test.ts` **6 例**（`bowArea` 在直角弓形 / 半圆 / 优弓形 / 整圆四个尺度、与扇形面积之差恰为圆心三角形；`bowPerimeter` 的弦长；求值器给 arc 打标记且非 arc 父对象 `unsupported`；`MEASURE_AREA`/`MEASURE_PERIMETER` 按标记分叉；`geometryEquals` 把标记算进逐位比较）+ `test/core/transform.test.ts` **1 例**（平移 / 旋转 / 反射的像都保留 bow）+ `test/render/hit.test.ts` **2 例**（劣弓形圆心侧不算、优弓形自动包含圆心）+ `test/render/display.test.ts` **1 例**（填充路径从弧起点起笔、用弦闭合而不是从圆心画两条半径）。格式级 `test/io/gsb_payload.test.ts` **2 例**（branch 写 2 字节、旧文件 0 字节按 `u16Or(0)` 读回 0；饱和写不回绕），另有两条**覆盖率守卫**自动逼出的 fixture：`gsb_roundtrip` / `gsb_payload` 的「探针集合 === `EVALUATORS` 全键」对表（当时 35 个类型一个不漏，M7 后 41 个）、验收 7 场景把扇形与弓形并列装进同一页。浏览器级 `checkM5E2()` 第 171–172 条：`aggregate` 场景装配出带 bow 标记的有效弓形且 `interior` 图层真的画了填充与边界、构造菜单里「弓形内部」菜单可达（`INTERIOR_TOOLS` 的投影而不是手抄菜单项） |
| + 2.17 写出侧：保存 / SVG / PNG / 复制为图片（第 11 章之外，M6） | ✅ 渲染级 + UI 级 + **浏览器级** | 渲染级 `test/render/svg.test.ts` **15 例**：空帧仍是合法 SVG、三种指令各出各的元素并按 `DrawLayer` 分组、路径 `move`/`line`/`close`/`arc` 全覆盖（起点连线、`sweep`/`large-arc`、整圆拆两个半圆）、虚线平头与实线圆头、**标签与颜色里的 XML 特殊字符全部转义**、非有限坐标与负半径整段跳过、文本逐行 tspan 的基线与对齐。UI 级 `test/ui/menu.test.ts` **1 例**（台账空表，五个入口仍可达）。浏览器级 `checkM6Export()` **11 条**（第 174–184 项）：导出图片菜单开出真对话框、PNG 签名与 IHDR 宽高 == 画布 CSS 尺寸、2× 倍率宽高各翻倍、SVG 的 mime / viewBox / 分层与 path、SVG 图层集合等于这一帧真画了东西的层、`.gsb` 保存后 `read()` 装回页数 / 对象数 / 零 fault 一致、**`write(read(bytes))` 逐字节相等**、复制为图片有明确反馈、台账空表、浏览器里不摆 PDF 按钮（#97）、整段无未捕获错误 |
| + 2.17 桌面壳与读入侧（第 11 章之外，M6） | ✅ **Electron 级** + **浏览器级** | Electron 级 `desktop/verify.mjs` **8 条**（主进程内 `executeJavaScript`）：窗口加载同一份 `web/index.html` 且 `__app` 挂载、preload 在 `contextIsolation` 下注入 `window.desktop`、打开 `.gsb` 后对象数 / 页数不变、偏好落 `userData/prefs.json` 且是合法 JSON、`printToPDF` 产出 `%PDF` 字节、原生保存路径写出 `GSKB` 头且长度一致、桌面壳里出现「导出 PDF」按钮、整段无未捕获错误。浏览器级 `checkM6Open()` **5 条**（第 185–189 项）：打开…菜单开出真对话框（标题 + 常驻 file input）、真实 File 注入后对象数不变且改过的页名进了新文档、换纸清时间线但会话剪贴板仍在（#110）、损坏字节转成「打不开」且文档原样保留、整段无未捕获错误。**打包产物**（#128）：`npm run pack:desktop` 产出 ELF 64-bit 的 `dist-desktop/dsg-sketchpad`（225 MB），用它自身跑 `DSG_VERIFY=1` → **8/8** |
| + 专业三角形构造（M7） | ✅ 内核级 + 格式级 + 交互级 + **浏览器级** | 内核级 `test/core/triangle.test.ts` **19 例**：直角三角形各心的已知值、陪位中线用「分点公式 ↔ 中线反射」两套独立口径互证、锐角三角形外心等距 / 垂心两组垂直 / 内心等距、等边三角形五心重合、等角共轭的对合性与重心↔陪位点 / 垂心↔外心两对关系、共线 / 重合 / 边上点 / 大坐标退化。`test/core/objects.test.ts` **8 例**（求值器接线、父对象类型拒绝、四点缺一报 `missing_parent`）。格式级 `gsb_payload` / `gsb_roundtrip` 两条覆盖率守卫各加 6 个空 payload fixture（共 **23** 个空类型）。交互级 `test/interaction/tools.test.ts` **1 例**（六工具 target / 点数 / 角色唯一，等角共轭是唯一四槽工具）。浏览器级 `checkTriangle()` **6 条**（第 190–195 项）：`triangle` 场景装配六个有效对象、几何与页内动态载入的 `triangle.ts` 公式一致、构造菜单六项菜单可达（工具表投影）、真实 pointer 拖动顶点 B 后陪位点 / 垂心 / 外心同步重算、整段无未捕获错误 |
| + M8 预设工具扩展（近代欧式几何 / 竞赛构型） | ✅ 内核级 + 格式级 + 交互级 + **浏览器级** | 内核级 `test/core/advanced.test.ts` **21 例**：直角三角形的闭式已知值（重心 / 旁心 / 葛尔刚 / 纳格尔 / 三圆 / 欧拉线）、几何性质交叉核对（九点圆过三边中点、根轴上两圆幂相等、极线方程、交比 = −1、反演与调和共轭的对合性、螺旋相似中心、西姆松线三垂足共线）、共线 / 同心圆 / 极点落在圆心 / 纯平移等退化。`test/core/objects.test.ts` **6 例**（求值器接线、输出 kind、圆槽与点槽父对象、四点缺一报 `missing_parent`）。格式级两条覆盖率守卫各加 14 个空 payload fixture（共 **37** 个空类型）。交互级 `test/interaction/tools.test.ts` **1 例**（十四工具 target / 槽 kinds 一一对应，含 `circle` 槽与四槽）。浏览器级 `checkAdvanced()` **7 条**（第 196–202 项）：`advanced` 场景十四个有效对象、点/线/圆三类几何与页内 `advanced.ts` 公式一致、构造菜单十四项菜单可达、真实 pointer 拖动 B 后十四个同步重算且仍有效（外接圆上的附着点跟着圆走，Simson 前提仍成立）、整段无未捕获错误 |
| + M8b 旁切圆与 Brocard 点 | ✅ 内核级 + 格式级 + 交互级 + **浏览器级** | 内核级 `test/core/advanced.test.ts` **11 例**：3-4-5 直角 △ 的 A 对旁切圆闭式值 (6,6)/r=6、重排 parents 得 B/C 对 (−2,2)/2 与 (3,−3)/3、圆心与 `excenter` 逐位一致、1/r = 1/r_A + 1/r_B + 1/r_C；Ω₁=(900/769,432/769) 与 Ω₂=(576/769,1200/769)、互为等角共轭、两组定义角各自相等且同为 ω（cot ω = 50/24）、Brocard 圆 ∠OΩK = 90°、等边三角形上两点重合于重心、共线退化。`test/core/objects.test.ts` **5 例**（求值器接线、输出 kind、父对象非点拒绝、缺父点 / 共线）。格式级两条覆盖率守卫各加 3 个空 payload fixture（共 **40** 个空类型）。交互级 `test/interaction/tools.test.ts` **1 例**（三工具 target / 三点槽 / 角色文案，旁切圆槽 0 明写「所对顶点」）。浏览器级 `checkM8b()` **6 条**（第 203–208 项）：`advanced` 场景三个有效对象、几何与页内 `advanced.ts` 公式一致、构造菜单三项菜单可达、真实 pointer 拖动 B 后三个同步重算且仍有效、整段无未捕获错误 |
| + M10 工具语义分组与折叠 | ✅ UI 级 + **浏览器级** | UI 级 `test/ui/tool_groups.test.ts` **9 例**：分组表 id 唯一 / label 与 members 非空、members 无重复、恰好覆盖 `ALL_TOOLS` 60 条（含未归类返回 null）、组内每个工具的 `menuIdOfTool` = 组声明的 menu（组不跨菜单）、`groupsOfMenu` 顺序与非工具菜单空表、每个菜单项 groupId = 分组表、每组首项 groupTitle = 组 label 且组内其余项不带、同组连续且组序 = 分组表、无「其它」兜底组、分组字段不破坏「项数 ≡ 工具数 / label ≡ Tool.label」。浏览器级 `checkToolGroups()` **10 条**（第 209–218 项）：构造菜单六个语义组标题文案对表、组标题非 `<button>` 且默认全展开、36 个工具项一个不少、点标题折叠该组（body 收起 / 箭头变 / 其余组不动 / 按钮仍在 DOM）、折叠态跨菜单重建保持、再点恢复、深层工具「重心」仍切得过去、工具箱四个组标题、工具箱组标题也能折叠、整段无未捕获错误 |

第 9 章三条硬性测试要求：

- **每个几何构造有单元测试且覆盖退化输入** → `objects.test.ts` 54 例（含共线三点、重合两点、零半径、平角、弧域外等退化路径）
  + `measure.test.ts` 49 例（顶点不足、非点父对象、宿主类型不符、竖直线斜率、分母为零、坐标度量当半径用、payload 类型不符、非有限值兜底）
  + `mat2x3.test.ts` 25 例（索引布局、复合顺序与不可交换性、四种构造式的不动点/半径/角度性质、相似因子与朝向、`checkRatio` 的零与非法比值、逐位判等）
  + `transform.test.ts` 38 例（六种源种类逐一 + 四种不可变换源、矩阵含 NaN、极小比值在大坐标下塌缩成 `coincident`、
  反射弧端点交换与扫掠保持、`zero_radius` 下溢、四种变换的 args 组合与全部报错分支、镜像线端点选谁不影响结果）。
- **表达式引擎与计算/参数对象（2.5 的计算器）** → `expression.test.ts` 45 例 + `calc.test.ts` 16 例。前者测纯管线
  （词法的 `.5`/`1e-3`/`2e` 拆分、优先级与右结合、`#`/`$` 两种引用、8.7 的 opcode 与算子编号逐个钉死、
  栈机对畸形 token 流的五种自卫、三条上限各自的 `why`）；后者测「对象图 ↔ 表达式」的接缝
  （引用越过 parents、角色与类型不符、非标量引用、角度口径换算、payload 校验与夹取、除零/定义域/溢出原样上报）。
- **每个对象类型有 `.gsb` 往返测试** → M3 已落地，`test/io/` 共 **248 例**（另有装配级联 10 例在 `test/core/scene_load.test.ts`）：
  `gsb_roundtrip.test.ts` 48 例里有一组**由 `EVALUATORS` 注册表驱动**的 35 个 fixture，每个类型跑完整四条总断言，
  并有一条覆盖率守卫断言「fixture 覆盖的类型集合 == `Object.keys(EVALUATORS)`」——新增求值器而忘记加往返用例会立刻红。
  `gsb_payload.test.ts` 75 例给每个类型一对「完整字节 / 截断到追加字段之前」的用例，这条对偶正是
  「8.4 既有字段读不出来 = 损坏」与「尾部读不出来 = 旧文件」那条分界（`FORMAT.md` 第 13 节通则 2）。
- **随机拖动模糊测试（200 对象 / 10000 次）** → `fuzz.test.ts`，两个种子（`0x5eed` 10000 帧、`0xc0ffee` 2000 帧）。
  自 M2-B 起构造池含 `TRANSFORM_IMAGE`（四种 kind 随机、args 随机取点/度量/向量/线类），自 M2-C 起含
  `PARAMETER` 与 `CALCULATION`（表达式文本随机生成，走完整 parse→compile→eval 管线；每 7 帧扰动一次参数值），
  自 M2-D 起含 `LOCUS` 与 `ITERATION`（驱动点取随机路径点、被追踪对象现场造一件依赖它的点或圆；初象取随机自由点、
  映象现场造中点，30% 的组把深度交给随机参数对象），因此也随机生成退化像、退化表达式结果、采样落空的轨迹与截断的迭代。
  构造完成后有覆盖面守卫：这四类对象必须各出现过、且**至少各有一个求值成功**，否则这一轮模糊测试没碰到对应管线的代码。
  该测试同时充当 3.3「恢复后的值必须与从零重算完全一致」的证明：每 250 帧比对一次增量与全量快照，
  结束时把所有驱动点拖回原位，要求 `states()` 与初始逐字段相等、初始有效对象的几何与初始逐字段相等。

---

## 11. 后续计划

**M2-A（已完成）**：`geometry/measure.ts` 公式层 + 文本格式化、`POLYGON` 与三种内部对象、8 个 `MEASURE_*` 求值器、
多边形边界作为路径宿主、模糊测试覆盖新类型、`bench` 混合池加入度量。

**M2-B（已完成）**：`geometry/mat2x3.ts`（相似受限的 2×3 仿射矩阵，与 8.4 的 `matrix f64[6]` 同序）、
`geometry/transform.ts`（`transformGeometry` + 关于线反射）、`TRANSFORM_IMAGE` 求值器与 `TransformParams`、
验收场景 6 的内核级测试、模糊测试与 `bench` 混合池加入变换与向量。缺口裁决见第 7.5 节，新增裁决见第 9 节 #20–#25。

**M2-C（已完成）**：`src/core/expression/`（`lex` → `parse` → `compile` → `eval`，2.3 的三段管线，
`rpn.ts` 的枚举值即 8.7 的字节）、`limits.ts` 的第一批消费者（源文本 4096 / token 4096 / 深度 64，见第 9 节 #30）、
`CALCULATION` 与 `PARAMETER` 两个求值器及其 Params、`Scene.evaluateNode` 为表达式准备的 `ParentEnv`
（第 3 节：当时只有 CALCULATION 需要父 id/类型，其余类型不白建数组；M2-D 起 `NEEDS_PARENT_ENV` 加入 LOCUS 与 ITERATION）、验收 5 的三内角求和、
模糊测试与 `bench` 混合池加入参数与计算。缺口裁决见第 7.6 节，新增裁决见第 9 节 #26–#30。
2.5 的「参数滑块范围」在内核侧闭环（夹取 + 步长吸附，见 #29）；滑块本体当时留给后续，
直到 M5-E1 才在画布上落地（轨道与面板四格同源，见 #119）；
`CIRCLE_CR` 的「半径来自度量值」自 M2-A 起已经可用（`radiusFrom` 接受 point 或单值 measure）。

**M2-D（已完成）**：`Scene.evalVirtual` 只读虚拟求值通道与 `SampleGraph` 接口（第 5.5 节，轨迹与迭代共用一条通道，
plan 单槽缓存、覆写只两种、不可重入守卫）、`geometry/locus.ts`（圆族并集边界的包络条件 `n·c′ = −r′` 两支 + 无包络区段的成员圆）、
`geometry/downsample.ts`（相对容差 Douglas–Peucker + 逐级放宽 + 抽稀兜底）、`LOCUS` 与 `ITERATION` 两个求值器及其 Params、
`limits.ts` 的第二批消费者（轨迹四条、迭代两条，全部「越界即拒」，见第 2.7 节）、验收场景 3 与 4 的内核级测试
（`locus.test.ts` 27 例、`iteration.test.ts` 20 例）、模糊测试覆盖两类聚合几何并加「必须各有一个求值成功」的覆盖面守卫、
`bench` 新增验收 10 专组（1000 对象含 3 条轨迹 + 1 组 5 层迭代，最坏帧 0.484 ms）。
缺口裁决见第 7.7 节，新增裁决见第 9 节 #31–#37。修掉的一处真 bug：`rdp` 的偏离距离曾按 `p·d` 算（只在弦从原点出发时正确），
现按 `(p−a)·d`，由「整体平移后共线点仍能合掉」的用例钉住。

**M3-A（已完成）**：`io/gsb/bytes.ts`（定宽读写原语：写侧越界即 `RangeError`，读侧只粘 `truncated` / `str_overrun`
两个标志、坏值一律返零、后续读取照常推进，见第 9 节 #43）、`utf8.ts`（手写 UTF-8 编解码，无 `@types/node` 也能跑：每个坏序列产一个 U+FFFD、
孤立代理同样替换，第 6 节钉死）、`crc32.ts`（0xEDB88320 反序表，覆盖整个 chunk 区含填充、不含文件头）、
`frame.ts`（走帧：`ENDC` 提前收尾、帧长越界的 `chunk_overrun`、EOF 处残缺填充只 `drain()` 不算断帧）。
这一层只认字节，不认几何。新增测试 `test/io/gsb_utf8.test.ts`（11 例）与 `gsb_frame.test.ts`（22 例）。

**M3-B（已完成）**：`io/gsb/expr.ts`（8.7 的 RPN 直存直取，opcode / binop / unop / func / arity / const 逐项校验，
越界即 `foreign(bad_payload)` 而不是 `report.faults`，见第 9 节 #41）、`payload.ts`（当时已注册 34 个类型的逐类型编解码：
17 个空 payload 类型、`MEASURE_*` 的 `17 + STR`、`TRANSFORM_IMAGE` 的 89 字节定长缓存矩阵、
`LOCUS` 的 `24 + 16·n₀ + 2 + Σ(4 + 16·nᵢ)` 缓存折线、`ITERATION` 的 16 字节 + `image_count` 推导值）、
`record.ts`（OBJECT 记录：58 字节定长头 + 变长 label 与 `font_name`，**没有总长前缀**，第 9 节 #39）、
`model.ts`（`classifyType` 的三分类与 `ForeignObject` 的字节保留）。第 7 章的追加方案在此全部落到具体字节上，
`gsb_payload.test.ts` 75 例按「完整 / 截断到追加字段之前」成对钉住每个类型的每一个追加字段。

**M3-C（已完成）**：`io/gsb/chunks.ts` 与 `doc.ts`（META / DOCS / PAGE / VIEW 四个 chunk 的读写，
`read()` 两趟：先定位 META 与 DOCS 再解 PAGE，因为 8.3 只保证 META 在最前而 `DOCS.angle_unit` 是解码上下文，
第 9 节 #47）、`fault.ts`（`FaultReason` 独立于内核 `Degenerate` 的两套词汇，3.1 的分层不允许 `io/` 借用求值失败的语义词）、
`link.ts`（`Scene ⇄ 文件` 的装配与卸载：`unlinkPage` 保持原页面顺序、外来记录原字节回填、新增交互对象追加到页尾；
被丢对象的清单只归 `LinkedPage.dropped`，见第 9 节 #45）。
`gsb_doc.test.ts` 42 例覆盖文档级字段、`docs_angle_unit_bad` 这类「合法但可疑」的告警通道，以及四个推导值的一致性。

**M3-D（已完成）**：`gsb_roundtrip.test.ts` 48 例——每个 `EVALUATORS` 键一条夹具（表末一条守卫要求夹具集与注册表键集
逐项相等，M8 加求值器时这里会立刻报缺），共用一条 `expectRoundtripClean`：夹具本身无无效对象 → 写出 → 读回，
再逐项断言四条总量级等式（`faults` 与 `warnings` 皆空、`GsbDocument` 逐字段相等、场景快照逐字段相等且 id 恰为 1..N、
**再写一次字节逐位相同**，第 17 节的缓存字段正是靠第四条兜住「同源」）。
验收第 10 章的 7「文件往返」与 8「损坏容错」升到格式级：两页共 74 个对象 + 单页 60+ 个对象含一次拖动后重存；
截尾、伪造 label 长度、翻转填充位 CRC 三类损坏各有一组用例，逐条要求「报到哪个 reason、丢到哪一层、其余数据照读」。

**M3-E（已完成）**：`FORMAT.md` 24 节定稿——8.1–8.10 逐字段 + 本项目全部格式裁决（推导值清单、CRC 覆盖范围、
枚举校验分工、缓存 / 定义分野、写出规则、兼容边界、尺寸账与一份逐字节可核的 404 字节样例，最小合法文件 184 字节）。
写文档时揪出并删掉两处死 API：`ReadReport.droppedObjects`（`read()` 不碰内核，无从知道谁能装进场景，真正的清单在 `link.ts`）
与 `token_count_mismatch`（表达式帧长自洽，永远不会独立触发这条）。第 1 节的 `version_minor` 口径同时收紧：
追加字段不需要版本号让步，因此 minor 恒为 0 且**写出时永不继承更大的值**（第 20 / 21 节）。
新增裁决见第 9 节 #38–#47，§3 的分层表补上 `src/io/gsb/` 十二个模块各自钉住的 `FORMAT.md` 节。

**M4-A（已完成）**：`src/render/viewport.ts`——7.1 的视口变换纯函数层（world↔screen、y 翻转只此一处、
`pxToWorld` 把像素容差换进世界、`zoomAtScreen` 锚点缩放、`fitTo` 适应窗口、`oneToOne`、`deviceWidth/Height` 与
`worldToDevice` 的 dpr 出口）。缩放界限与「没有跨度就不发明缩放」是裁决 #52；「命中容差以像素计不算绝对容差」是 #49。15 例。

**M4-B（已完成）**：`theme.ts`（全部像素量与配色的唯一来源，禁止事项 4 的落点）+ `hit.ts`（第 5 章四档优先级 +
`z_order` + 距离排序，参数 t 直接取内核 `paramOf`，不在渲染层重算）+ `snap.ts`（4.3 的网格 / 对象双规则与对象优先）。
裁决 #48（STYLE 的三个 f32 是 CSS 像素）、#50（吸附两条规则的分工、只方形格吸附）、#51（渲染层不 import `io/`，
`SnapOptions` / `HitTarget` 是渲染层自己的窄接口，映射归应用层）。51 例（hit 28 / snap 14 / theme 9）。

**M4-C（已完成）**：`display.ts` + `text.ts`——`Scene` 状态 + 视口 + 文档口径 → 扁平 `DrawOp[]`。三件事值得单列：
①7.2 的图层序是**结构性**保证（`Bucket` 按层收集、按 `LAYER_ORDER` 摊平），「高亮与预览永远在最上层」不是排序约定；
②所有显示判定集中在这一层——内部对象的淡填充与边界、`invalid`/`stale` 的降级、迭代层级配色、单位后缀矩阵、
网格与刻度的密度守卫、无限线的视口裁剪、剔除边界、`sameDisplayFrame` 的输入级变化检测，裁决 #53–#63；
③`text.ts` 的布局缓存把 `measureText` 变成可注入回调，于是这一层的 122 例全部跑在 node 环境（无 jsdom、无 Canvas），
是 3.1「渲染层的数学也要能在没有渲染器时验证」的正面实现。56 例。

M4-C 没有做的事（各自有归属）：Canvas2D 执行器属 M4-D；`STYLE` / `DOCS` → `DisplayStyle` / `DisplayDocs` 的映射层
属 M4-F 的 `src/document/`（#51 的另一半）；下面「尚未做」第 1 条的表达式归属对照**仍未跑**，M4-C 先开工了——
它原是「渲染层每帧预算」的参考而不是阻塞项，真实预算等 M4-D 有执行器之后用 `bench` 量，届时再补这张表。

**M4-D（已完成）**：`canvas2d.ts`——把 `DrawOp[]` 执行到 2D 上下文，加 `src/shell/canvas_contract.ts` +
`tsconfig.web.json`（`npm run typecheck:web`）。执行器不 import DOM：它自己声明 `CanvasTarget` 结构子集，
于是 20 例全部跑在录制桩上（无 jsdom），而「真实上下文满足这个子集」改由含 DOM 的第二份配置在编译期断言——
这是本轮最值得记的一步，因为它把「桩过了但浏览器过不去」这个 M4-F 才会展开的风险提前到了一个 `tsc` 调用里。
dpr 只从 `setTransform` 出场一次（同一份显示列表在 dpr 1 与 dpr 3 下产生逐位相同的调用序列，有测试钉住）；
`measureText` 与 CTM 无关这一事实同时修正了 `text.ts` 里「按 dpr 折算」的旧注释与 #62 的理由。
裁决 #64–#68（DOM 边界与第二份配置、dpr 出场次数、执行器对损坏 f32 的三类自卫、文本基线与对齐的分工、`lineCap` 的虚实分工）。
M4-D 没做的事：真实浏览器里的一次绘制（属 M4-F，届时用 headless Chrome 截图核对验收 1 / 2），以及帧预算实测（同样等外壳起来）。

**M4-E（已完成）**：`src/interaction/` 七个模块（`events` / `slots` / `tool` / `tools` / `intents` / `machine` / `apply`，共 2070 行）
——「一台机器 + 一张表」：`machine.ts` 的七相状态机（`idle`/`collect`/`ready`/`dragPoint`/`dragSlider`/`boxSelect`/`pan`）按 `behavior` 分三条通路，
`tools.ts` 当时的 36 条工具数据表给出每个画布工具的签名、`arity`、`paramsFactory` 与提交时机。
4.3 的五条要求各自有了可执行的落点：**光标语义**（`ToolResult.cursor` 是必填字段，`not-allowed` 由槽位判收给出而非按 id 硬编码）、
**悬停预览**（`defaultPreview` 把「已装槽 + 悬停对象或落点」当最后一个父项喂给内核求值，因此预览与实际结果共用同一份公式，
输出直接接 M4-C 已备好的 `PreviewState`：半透明 + 虚线 + 吸附十字 + 框选橡皮筋，`display.ts` 的 `preview` 层）、
**可构造目标高亮**（`hoverAcceptable` 与点击装槽走的是同一个 `slotRejectReason`，判据不分家）、
**吸附指示**（`snapPoint` 的 marker 随结果透出）、**缩放/平移**（`WheelInput` 折成「以屏幕某点为锚的倍率」与「屏幕位移」两个数，
平移的锚用按下那一刻的视口，外壳晚一帧同步也不会漂）。2.12 的「整组拖动选中对象」「框选 + Shift 加选」「锁定不可选中」也在这轮闭环（#74）。
新增裁决见第 9 节 #69–#74。测试 **127 例**（状态机 64 / 槽位判收 21 / 工具表不变量 30 / intent 落地 12），
全部跑在 node 里：`test/interaction/helpers.ts` 的 Harness 只做外壳该做的三件事（重建 `HitTarget` 表、应用 intent 回 `Scene`、换回视口），
用例里只留「点哪儿、期待什么」；`tools.test.ts` 更进一步把 #70 变成一条可执行检查（`?raw` 读入 `machine.ts`、剥注释后扫有无按工具 id 的比较）。
**这一轮修掉的四个真 bug** 都值得记下来，因为它们全是「状态机没问题、其实上下文没同步」那一类：
① `handleUp` 先把 `this.drag` 置空再去读它算终点 ⇒ 松手永不发 `endMove`，点停在最后一次 mid move 的位置；
② 框选用最后一次 move 的位置而非松手位置 ⇒ 快速点击拖动时选中的对象比屏幕上看到的框少；
③ 组拖在非 Shift 时把整组塌成 `[hit.id]` ⇒ 2.12 的「拖动整组选中对象」从未生效；
④ 框选结果按 `targets`（依赖序）吐出 ⇒ 同一操作两次得到两个不同的数组，断言只能靠排序巧合通过。
四条都是**改写测试时暴露的**，不是靠 review 看出来的——这是 3.1 要求状态机可单测的实际收益。

M4-E 没做的事（各自有归属，不是疏漏）：

1. **没有画布工具的类型**：`TEXT` / `LABEL` / `IMAGE` / `ACTION_BUTTON` / `CUSTOM_TOOL_INSTANCE` / `COORD_SYSTEM` / `GRID`
   在内核里没有求值器（#2、#63），给它们做工具只会造出一个永久 invalid 的对象；`CALCULATION` / `PARAMETER` / `ITERATION`
   的签名要对话框与表达式编辑器，属 M4-G 的面板工作。
2. **轨迹的画布预览恒为空**：采样要走依赖图（每帧最多 2048 次虚拟求值），近似一条预览曲线比不画更坏（2.7 的代价，`LOCUS.preview`）。
   区间与采样数是 `locus_domain_unbounded` 的唯一出路（射线/直线作宿主时无界），那是属性面板的编辑项（4.1 第 5 条），画布工具不猜。
3. ~~**退化构造的原子回滚只做了一半**：本次顺手新建的隐式自由点会随失败整批删除（#73），
   但**用已有对象作父项**的构造失败时，invalid 节点按 3.3 留在文档里（冻结、可恢复、可在画布上降级显示）——
   「这一笔没画出来，按 Ctrl+Z 回到上一笔」要等 M5 的命令层。~~ → **M5-A 已闭合**：`commit` 按 id 水位认领新格子，
   所以那个留下来的退化对象照样进快照、照样撤得回去（「让它可撤销比让它闭嘴重要」，见第 9 节 #100 与下面 M5-A 一节）。
4. **状态栏会说谎**：`tryCommit` 在发出 intent 的那一刻就写「已构造」，而退化与否要到 `applyIntent` 返回才知道。
   改写状态的职责刻意留给外壳（M4-F）：状态机不改文档，因此也不该知道文档接受了没有。
5. **长按上下文菜单**（4.3 最后一条）没有落地：要定时器、菜单 UI 与命中表配合，属 M4-F/G。
   「无拖拽惯性」这条则是天然满足——拖动每一帧直接落位，没有任何动画层。

**M4-F（已完成）**：`src/document/`（`page.ts` + `map.ts`，47 例）+ `src/shell/`（`app.ts` / `main.ts` / `scenarios.ts`）
+ `web/`（`index.html` + `style.css`）+ `tools/`（`devserver.mjs` + `shot.mjs`）+ `package.json` 的 `dev:web` / `verify:web`。
这一轮的**全部理由**是让第 11 节的验收 1 与验收 2 在真实浏览器里跑一遍，而它确实抓出了两个 node 侧 900 条断言抓不到的缺陷（#80、#81）——
理由因此不是「多一层保险」，是「少一层就看不见这类错」。四件事值得单列：

1. **`Page` 成为文档层状态的唯一所有者**（#75）：命中表、显示条目、选择集、配色游标、标签、`OBJ_FLAG`/`DOCS`/`VIEW` 到
   `HitTarget`/`SnapOptions`/`GridConfig` 的映射（#51 的另一半）都在这里，浏览器外壳与 `test/interaction/helpers.ts` 共用同一份。
   Harness 因此被改写为套在 `Page` 上（旧版自己攒 Scene + Viewport + 命中表的那 267 行删掉了），128 例交互测试全绿——
   从此外壳少接一根线，交互测试当场就红。`VIEW.origin ≡ Viewport.origin` 是 #76。
2. **4.3 的最后一格补齐**：`ToolResult.hoverId`（#78）。M4-E 已经让「能不能点」与「要不要描边」共用 `computeHover`，
   但结果里没把这个 id 带出来，外壳只能自己再 hitTest 一遍——那正是「描成可以点、点下去没反应」的成因。
   滚轮 / 触控板捏合 / 双指拖动折成**一条** `onWheel`（#77）；长按（500 ms + 10 px 抖动门限）折成一次右击，菜单本体留给 M4-G。
3. **状态栏会说谎那条（M4-E 缺口 4）在这里闭环**：`applyIntent` 的 `ok:false` 由外壳的 `explain()` 译成人话进 `#error` 行，
   空批次不清空它（#79）——「为什么刚才没画出来」这句话至少留在屏幕上。
4. **零依赖的浏览器管线**（#82）：`stripTypeScriptTypes` 现场转译 + 裸 CDP，没有 puppeteer、没有打包器、不联网。
   断言读 `__app.report()`（文档状态 + 每层绘制操作数），截图另行人工核对；两者都要，因为「状态对了」与「画面对了」是两件事。
   30 条断言全绿，其中三条专管「开关开了但没画」那一类分叉：网格与坐标轴确实进了显示列表、标签与度量文本分属两层、
   降级对象仍在 `point` 层被淡画（淡画 ≠ 不画，操作数不掉）。

M4-F 没做的事（各自有归属，不是疏漏）：

1. ~~**`PAGE_FLAG.pageLocked`（8.5 的 bit2，整页锁定）没有消费者**~~ → **M4-G-2 已闭合**：裁决为 #88 的叠加闸，
   判据 `Page.isLocked(id)` = 每对象位 ∨ 页面位，命中表与选择过滤共用这一条，因此「锁着」在画布、选择集、面板里是同一个数。
2. ~~**`Page.defaultDecimals` 是内存字段**~~ → **M5-E2 已闭合**：`DOCS` 尾部追加 `default_decimals u8` + `version_minor` +1（第 21 节那条通道，不改定宽字段）；`Caliber` 上那格独立的内存字段随之删除，真值只有 `DocsRecord.defaultDecimals` 一份，`PageState` 与 `sameDocs` 跟着收到同一处（#121）。逐对象的小数位仍在各自 payload 里，不受影响。
3. ~~**长按只到「折成右击」为止**，上下文菜单本体、属性面板、工具选项对话框属 M4-G~~ → **M4-G-2 已闭合**：
   三者都开在浏览器里了。仍缺的是**轨迹采样区间**没有编辑入口：无界宿主（直线 / 射线）因此只能报
   `locus_domain_unbounded`（内核侧行为正确，缺的是界面上那一格），归 M5 的构造参数行（见下面 M4-G-2 遗留第 4 条）。
4. **帧预算还没实测**：`verify:web` 断言的是状态与图层计数，不是每帧耗时。第 1 节「尚未做」第 1 条（表达式归属对照）与
   M4-C 遗留的「渲染层每帧预算」两张表仍待跑，需要有面板与真实文件之后一起量。

**M4-G-1（已完成）**：`src/ui/`（`action.ts` / `menu.ts` / `panel.ts` / `shortcuts.ts` / `prefs.ts`，67 例：菜单与可达性 18、
快捷键 10、面板 21、偏好 18）——**只做数据模型，一个 DOM 节点都不生成**。这一轮的出发点是：4.1 的「两步可达」、
4.2 的「布局持久化且与文档分离」、4.6 的「快捷键可配置」这三句话都能写成断言，但前提是界面本身是数据；
先把界面摊平成可搜索的表，外壳剩下的活就只是画出来。四件事值得单列：

1. **菜单是工具表的投影，不是一份清单**：当时的 36 条工具按构造出的 `ObjType` 落在哪一段编号，决定它进
   「工具 / 构造 / 度量 / 变换」哪个菜单（`TYPE_RANGES`）；`orphanTools()` 与「工具项个数 ≡ `ALL_TOOLS` 个数」「项文案 ≡ `Tool.label`」
   三条断言把「加了工具忘了加菜单」这类真会发生、而单测照样全绿的事故钉死（#70 在 UI 侧的延伸）。
   类型中文名 `typeLabel` 也从交互层取，面板的类型列与菜单不各抄一份。
2. **4.1 成了一次搜索**（#83）：五个面摊平成 `ALL_ENTRIES`（每条带 `clicks` 与 `via` 文案序列，键盘通道不计入步数），
   十项能力各给一个 pattern，`reachableWithin(2)` 报出所有超标项连同其最短路径文案。同时钉一条**反向对照**：
   `reachableWithin(1)` 必须报红——一个恒返回空的检查和一个真在工作的检查，在布局达标时看起来一模一样。
   三块面板经图标栏 1 步可达，唯一的 3 步项是「显示 → 网格图案 → 四种格」（取舍见 2.2）。
   未实现的功能不进可达性口径，进 `collectPending()` 台账（15 条，逐条连归属里程碑一起钉住；
   「占位项自己也必须在两步内」是台账的第二条断言——占位不是把它藏起来的理由）。
3. **一份词汇表，五种投影**（#84）：菜单项、面板行、右键项、快捷键、图标栏携带同一个 `UiAction`，外壳只需一个 dispatch。
   不变量是「面板与右键里不得出现菜单中没有的 action key」——`menuActionKeys()` 与 `panel.test.ts` 各查一边。
   属性行按 `Geometry['kind']` **全函数**分派（`traitsOf`），新增几何种类时编译器会要求表态，而不是留下一个静默少几行的面板；
   每条对象行带自己的 `ids`、永不带当前选择集（#80 那一类错误在面板侧的预防）；对象列表过滤 `geometry === null`（3.3 / #2）。
4. **4.2 与 4.6 的边界是纯函数**（#85、#86）：`prefs.ts` 在存储边界上 `sanitize()`——垃圾进默认值出、越界钳取、未知键丢弃；
   尺寸限制按面板分档，且「默认布局对自己的限制幂等」是一条常驻测试。与文档数据分离由 `prefKeyPaths()` ∩ 文档字段名 = ∅ 守着，不靠 review。
   快捷键表的工具字母只来自 `Tool.defaultShortcut`，其余按 `actionKey` 给；`shortcutCollisions()` / `unbindable()` 对用户改过的表同样可跑，
   菜单上的键串提示由 `hintsFor(表)` 反查生成，不印第二份。

M4-G-1 没做的事（各自有归属，不是疏漏）：

1. ~~**`src/shell` 还没消费这份模型**~~ → **M4-G-2 已闭合**，见下面 M4-G-2 那一段。
2. ~~**长按仍只到「折成右击」为止**~~ → **M4-G-2 已闭合**：`contextMenuFor()` 的五项内容由 `chrome.ts` 的那个浮层渲染，
   与菜单弹出共用一个容器（同一时刻只可能开着一个）；点浮层外任意处收起，`Esc` 由 `app.ts` 的三段退路接管（#93）。
3. ~~**`PAGE_FLAG.pageLocked` 与逐对象 `OBJ_FLAG.locked` 谁是真的仍未裁决**~~ → **已裁决为 #88（叠加闸）**：
   `Page` 的 `isLocked()` 是 `每对象位 || 整页位`，置整页锁时把已选中的锁定对象逐出选择集（`page.ts`）。
4. ~~**`LAYOUT.md` 尚未产出**~~ → **M4-G-3 已闭合**：4.5 的像素区带、4.4 的动效时长（面板 180 ms 写了；
   对象创建 120 ms 那半条**决定不做在今天**，理由与将来落地的口径见 #97 与 `LAYOUT.md` 第 6 节），
   以及「属性面板两步可达且真能改到选中对象」的浏览器断言（第 34–37 条）都已落地。

**M4-G-2（已完成）**：`src/shell/` 的接线层（`host.ts` / `actions.ts` / `chrome.ts` / `row_control.ts` / `dialogs.ts` /
`panel_input.ts` / `prefs_store.ts`，另 `test/shell/actions.test.ts` 31 例）——把 M4-G-1 那份纯数据模型开在浏览器里，
**外壳不新增一条界面规则**：能改什么、在哪一步、禁用文案长什么样，全部在 `src/ui` 里已经定完，外壳只负责「收到 action、动模型、重画」。
六件事值得单列：

1. **一个 dispatch，五种投影**（#84 的兑现）：菜单项、面板行、右键项、快捷键、图标栏按钮回调都只调 `host.run(action)`，
   落点是 `applyAction(host, action)` 这一个函数。因此「加了菜单项忘了接线」在结构上不可能发生——没有第二处可忘；
   未接线的 action 一律留下一条「待 Mx」的 notice，`UNSILENT` 表把这条承诺钉成 31 例里的一例：新加一个 `UiAction`
   而忘了在 `applyAction` 里表态，测试会当场报出哪条既没生效也没吭声。
2. **两条通道严格分开**（#86 的兑现）：改文档走 `applyAction` → `Page`，改界面走 `host.setPrefs` → `localStorage`，
   面板上的「锁定整页」与「面板宽度」长得一样、去的地方不同。测试直接断言这一点：`panel:*` 一条 `setPrefs` 都不漏进文档，
   `flag:*` 一次 `setPrefs` 都不触发。
3. **对话框没有第二份值**：卡片每次从模型整张重建，`refresh()` 前先问 `isEditingIn()`（#93）——用户正在打字的那个控件
   不被重画覆盖，焦点因此不会在输入第二个字符时丢掉。`#dialogs` 的 `hidden` 由 `render()` 自己开关：
   一张空遮罩若仍可见，就会吃掉整块画布的点击，而这个 bug 在单测里看不见。
4. **锁定的语义是叠加闸**（#88）：整页锁定不改写逐对象的位，判据只有一条 `Page.isLocked(id)` = 自身位 ∨ 页面位，
   于是「锁着」在画布上、在选择过滤里、在面板里是同一个数；反向的写法（解锁整页时逐个清位）会把用户单独锁着的 N 个对象
   一起解锁，一次页面级操作抹掉 N 个对象级决定，撤销都救不回来。已知的一处含糊：整页锁开着时面板的「锁定」行显示的是
   **生效值**（全部为「是」），看不出谁本来就没锁——缓解手段是那条状态栏提示，彻底的做法要等 M5 的元数据行。
   这处显示口径的分叉是接线时才显形的，M4-F 与 M4-G-1 各自都跑不到。
5. **吸附的三个位不对称**（#89）：`snap` / `snapGrid` / `snapObject` 各写 `DOCS` 的一个独立字段，所以是三条动作而不是两条；
   关总开关**不动**两个目标位（notice 明写「两个吸附目标保持原样」），三条的文案也分开生成——
   关掉总开关与关掉「吸到格点」是两件不同的事，共用一句会让人以为操作没生效。
   这一条也是接线时才撞到的：数据模型里它们只是三个 flag，浏览器里它们是两次点击之间用户能看到的那句话。
6. **可配置快捷键真的生效**（4.6）：`comboOf()` / `normalizeKeys()` 把用户表折成查找，改过绑定后菜单上的键串提示、
   实际拦截、`unbindable()` 的黑名单读的都是同一份表；`Esc` 归 `App` 单点处理（#93），对话框与演示模式各让一步，
   不存在两个 handler 抢同一个键。

另外三处是「只在真浏览器里才会知道」的量：工具箱文字列 120 px（#90，中文两字加内边距的下限，窄了就折行）、
状态栏报 **px/单位** 而不是百分比（#91，#52 把 1:1 定成 1 世界单位 = 1 CSS 像素，默认 40 px/单位会显示成 4000%）、
验收相机的比例按画布宽度取整（#92，`dragWorld` 走 world→screen→world 的往返，小数比例会让「圆心精确落在 (12,0)」这条断言漂掉）。
最后一个是接线本身带出的回归：把图标栏与工具箱加宽会缩小画布，而显示列表按视口裁剪（`CULL_MARGIN_PX`），
于是 M4-F 验收 2 那条「降级对象仍被淡画」因为一个点被裁掉而变红——**布局改动能量化地影响渲染断言**，这是它第一次被观察到。

M4-G-2 没做的事：

1. ~~**删除 / 复制 / 剪切的撤销条目**（`object:delete` 已生效但不可撤销，4.1 第 6 项）：属 M5 的命令栈。~~
   → **M5-A 已闭合删除那一半**：`applyAction` 的 `delete` 分支走 `host.commit({ label:'删除 N 个对象', roots })`——
   `roots` 而不是 `ids`，因为 `Scene.remove` 按依赖图级联，快照必须把那些靠它活着的孩子一起圈进来
   （级联删除的装回与 meta 归还在 `state.test.ts` 钉住）。
   复制 / 剪切的**粘贴**仍是 M5-C：那之前先得有剪贴板。
2. **多页面只是外壳**：标签栏画出「当前页名（第 N 页）」与一个 ＋ 按钮，`{kind:'page'}` 七条 op
   （new / duplicate / delete / rename / prev / next / goto）都到位，但都落到一条「多页面在 M5 落地」的 notice——
   今天文档里本来就只有一页，`Page` 尚无多页容器。新建 / 重命名 / 删除页面的对话框、「一文件多页」的落盘都属 M5。
3. ~~**面板的浏览器验收与 `LAYOUT.md`**~~ → **M4-G-3 已闭合**：4.5 的像素区带与 4.4 的动效口径写进 `LAYOUT.md`，
   「两步可达且真能改到选中对象」的 CDP 断言进了 `tools/shot.mjs`（30 条 → 62 条，见第 1 节）。
   这一轮新暴露的三条缺陷 #94 / #95 / #96 全部是「node 侧全绿、浏览器里才现形」那类，正是这条遗留项存在的理由。
4. **构造参数（非样式）在面板里还不可改**：属性面板给的是样式、标签、层级、锁定、度量精度这些**每对象 meta** 的行，
   而 `LOCUS` 的 `sampleCount` / `tMin` / `tMax` 与 `ITERATION` 的 `depth` 这些**在 payload 里**的构造参数还没有行——
   于是无界宿主（直线 / 射线）上的轨迹只能报 `locus_domain_unbounded`（内核侧正确，缺的是界面那一格）。
   这一条的后半（「面板真能改到选中对象」的 CDP 断言）已由 M4-G-3 落地，见验收第 34–37 条；
   补行本身归 M5：难的不是加行，是同时把「改了确实进 payload、保存重开还在」钉住，而那要有读写。
5. **`.gsb` 的读写入口**：文件菜单九项全部 dispatch 到位，未接通的（打开 / 保存 / 另存为 / 导出图片）开出的是
   「这一步还没有接通」那张卡片，写明归属里程碑——一个会说「等 M6」的按钮，坏不到哪里去。
   **写出侧（保存 / 另存为 / 导出图片）已在 M6 用浏览器原生能力闭环**（#126）：保存走 `write()` 下载字节、
   SVG 与 PNG 导出走同一帧 `DrawOp[]`，浏览器验收里就能验 `write(read(bytes))` 逐字节相等；
   「打开」随后也在 M6 桌面壳那一轮闭环（#127）：`<input type="file">` → `read()` → `Document.fromGsb()`，
   与自动保存 / 崩溃恢复 / 最近文件不同——那几项仍属后续，要先裁决会话状态的住处。

**M4-G-3（已完成）**：`LAYOUT.md` 定稿 + 面板的浏览器验收（`tools/shot.mjs` 30 条 → **62 条**）——
这一轮的活是把 4.5 的「参考布局」变成一份可核对的设计文档，以及**把这些年在浏览器里手动探针核对过的事写成常驻断言**。
先说结论：**这一轮新增的三十条断言揪出三个真缺陷**，与 M4-F 那两条（#80 / #81）是同一个性质——
node 侧一千条断言全绿，浏览器里界面在骗人：

1. **开关退化成单向按钮**（#94）：验收第 37 条「再点一次恢复可见」当场红。根因不在面板那一行，而在两轮的裁决打架——
   #93 让「用户正在这个控件里打字时跳过重建」，于是勾选框点完仍持有焦点、DOM 仍是旧的，
   而那一行把 `on: !当前值` **烤**进了动作里：第二次、第三次点都是同一个烤住的值。
   同一类事故在这个项目里还有两处（粗体/斜体、偏好设置对话框的「折叠成图标栏」与 `patch()` 拿旧 `layout` 做底），
   修法是同一条：值只有一个来源（模型），控件只说「翻」，`applyObject` / `applyPanel` 读此刻的模型翻成什么。
2. **浮层可以画在屏幕外**（#95）：`--window-size=1000,700` 的 `innerHeight` 实测是 **613**（窗口装饰也算高度），
   「显示」菜单 23 项 597 px，贴底弹出时最后几项鼠标够不着——**够不着的菜单项等于没有这一项**，
   而它正是 4.1「重置界面布局两步可达」那条退路。这条还顺带暴露了验收装置自己的一个假绿：
   探针按几何位置命中元素时按 700 算，于是它「看得见」那几项而用户点不到；
   `placePop()` 夹进视口 + `clickByText()` 补 `scrollIntoView` 与零尺寸守卫之后，脚本与被测界面第一次对上。
3. **「关掉一条区带」只完成了一半**（#96）：`chrome.statusbar` 是个**死偏好**（`applyLayout()` 从没给 `#strip` 挂类），
   而 CSS 注释里那句「不留空槽」在 `hidden` 之后并不成立——网格仍留着 30 / 28 / 26 px 的空槽。
   两处一起修：三条 `:has()` 规则让轨道跟着塌、`applyLayout` 补 `strip`；再往深一层是**关得掉、回不来**：
   「偏好设置…」与「重置界面布局」都住在菜单栏里，菜单栏一关就没有反悔的路，于是图标栏常备一颗齿轮，
   显隐仍由 CSS 决定（代码里不问菜单栏状态，同一个值不留两个来源）。

顺带清掉的两处「改了没反应的控件」（#97）：`panels[*].dock` 与 `panels.tools.height`——
前者需要区带重排才有效果，后者根本没有 CSS 消费者（`dragResize` 里那条 `--tools-h` 是死代码）。
两格改成 `rowControl` 的 `disabled` 分支那种**带理由的只读行**（`data-row` 键保持稳定，验收第 40 条同时断言
「属性面板的高仍是输入框」，防止把有效的也一起灰掉），值仍留在偏好里，将来补实现时不改存储形状。
另有一条**故意不做**写在 `LAYOUT.md` 第 6 节：4.4 的「对象创建 120ms 缩放淡入」会把时钟塞进显示列表，
而 7.3 的最小重绘靠「两条快照相等就不重画」工作；真做时只动 alpha 不动几何，理由与判据都在 #97。

装置本身也补了两件公共设施，因为它们此前各自是隐性的：**`settle()`**（等 240 ms + 两帧 rAF）——
`getBoundingClientRect()` 读的是插值中间态，动效 180 ms 时代码不加等待就会把「正在动」读成「没动」，
本轮两次误红都出在这里；**断言写关系而不写绝对值**（「stage 比 dock 宽」、「折叠后至少 +100 px」、
「画布高度补回 40 px 以上」），只有过渡时长 180 ms 逐字钉，因为那是设计决定而不是环境量。

M4-G-3 没做的事（各自有归属，不是疏漏）：

1. **区带重排**（`dock` 的真正实现）与**工具栏高度的消费者**：`LAYOUT.md` 第 9 节的清单，归属界面后续轮。
2. **分隔条的键盘通路**：`role="separator"` 但没有 `tabindex`，方向键改不了宽度（今天的键盘路是偏好对话框里的数字框）。
   补齐要同时给 `aria-valuenow/min/max`，只加 `tabindex` 会让屏幕阅读器念出一个没有状态的滑块。
3. **4.4 的对象创建淡入**：见 #97 的口径（只动 alpha），落地时归渲染层，需要有真实文件与面板一起量帧预算。
4. **截图的自动比对**：浏览器断言（本轮 62 条，M5-A 之后 76 条、M5-B 之后 93 条、M5-C 之后 114 条）全部关于状态与几何，「画面对不对」仍靠人看 `/tmp/dsg-shots` 那几张图。
   像素比对基线要有可信的参考图与容差（字体渲染随平台变），属 M6 打包时一起决定。

**M5-A（已完成）**：`src/command/`（`state.ts` / `edit.ts` / `intents.ts` / `drag_anchor.ts` / `history.ts`，五个文件）
+ `test/command/`（**68 例**）+ 浏览器里的 Ctrl+Z / Ctrl+Shift+Z（`tools/shot.mjs:checkHistory()` 14 条，断言总数 62 → **76**）
+ `src/shell/app.ts` 的 `accept()` 改走命令层。这一轮的出发点是把第 6 章那句「两个方向都是装回一格快照」真的执行到底：
撤销的实现一旦写成「反向执行一次修改」，它就在赌求值器可逆，而那个前提在有别的对象也变过的时候不成立（#100）。
四件事值得单列：

1. **快照只存被这次修改影响到的格子**，存的是 `Geometry` 的引用而不是副本（内核各处把它当不可变值），
   于是 `install` 是赋值而非重算——重做之后的画面与当初逐位相同，**且不是因为重新求值求对了**（#98 的视口不进快照、
   #100 的引用同一性，`roundtrip.test.ts` 用「往返之后每一格的 `geometry` 仍是同一个对象」把它钉成一条断言）。
   删除按逆拓扑序、装回按拓扑序，两段顺序由 `detachNode` / `addNode` 各自的前置条件决定，不是风格。
2. **新对象由 id 水位认领，不由调用方汇报**：`commit` 记下跑之前的 `lastId`，水位之上冒出来的就是这次新建的。
   这条不是省事——有一类修改自己不说新增：画歪一笔时 `applyIntent` 报 `ok:false`，可那个退化对象照旧留在文档里
   （3.3 要它有效过、要后代冻结得住）。**让它可撤销比让它闭嘴重要**，M4-E 遗留的第 3 条「原子回滚只做了一半」正是在这里闭合。
3. **拖动那一格的事前状态必须在第一帧拍下**（#101，`drag_anchor.ts`）。`liveMove` 当场改文档（画面得跟着手走），
   松手时再拍就拍到拖到一半的样子，后果是「按了 Ctrl+Z，它只退回上一帧」——看起来像按键没反应。
   配套的第二条更容易漏：**每一个事件都要问一次命令层，空批次也不例外**，因为空批次意味着手上那段拖动没有以松手收场
   （Esc、点了别处、按下即松开）。这时起点不是扔掉而是**装回去**：那一段位移在栈上没有记录，
   留在文档里就是一笔撤销不到的暗账，2.16「所有修改型操作可撤销」恰好在这一格落空。
   外壳里因此不留第二份「这段拖动算不算结束了」的判断。
4. **撤销栈只有一条时间线**，条目带 `pageId`；指着不存在的页的条目跳过并丢弃（M5-B 起才有第二页可指）。
   连续同类修改按 `coalesceKey` 折成一格（2.16 的连续滑块拖动），上限 512 格——「无限步数」这句话的兑现形式是内存上限，不是数组长度。

**这一轮写的每一个测试都先撞出一个真缺陷**，值得逐个记名字：① 撤销一次拖动只回到上一帧（`DragAnchor` 修）；
② 中途换事时那段位移留在文档里、撤销够不着（空批次进命令层 + 装回起点修）；③ `test/command/history.test.ts` 的
夹具在 `noUncheckedIndexedAccess` 下暴露 18 处 `Page | undefined`，说明此前的页面夹具是「数组凑出来的」而不是「一页一页造的」；
④ `test/shell/actions.test.ts` 里三条断言仍在期待 M4 的占位文案（「撤销/重做要到 M5 落地」），接上线之后它们必须改口——
`{kind:'history'}` 从此有两句真话：撤掉了什么，以及「没有可撤销的一步」（4.1 的失败要解释，空栈也不许沉默）。

M5-A 没做的事（各自有归属，不是疏漏）：

1. **跨页撤销要在 M5-B 之后才测得动**：`History` 已经是「一条带 `pageId` 的时间线，指着缺失页的条目跳过并丢弃」，
   `history.test.ts` 也拿两页钉过，但外壳的 `resetPage()` 今天仍然**整条清栈**——它只有一页纸，留着旧页的命令就是留着撤不动的命令。
   「切页时该清栈还是该继续走同一条时间线」这个裁决等 M5-B 有真的第二页可切时再下，届时 `PageLookup` 是判据。
   外壳的 `{kind:'page'}` 那一句占位文案也还挂在 `actions.ts` 上，等 M5-B 换掉。
   → **M5-B 已闭合**：答案是一条时间线（切页不产生命令，所以「清不清」这个问题本身不成立，#108），
   `PageLookup` 被 `Command.resolves(set)` 取代（判据归每条命令，#104），撤销之后由 `App.jump()` 跳到那一步发生的那一页（#105），
   `resetPage()` 那条清栈留着——它现在清的是**整份文档**，换文件就是换时间线；`actions.ts` 的占位文案换成了 `applyPage`。
2. **撤销栈不进文件**：8.3 的 `HIST` chunk 注明「通常不保存」，栈因此是内存里的一本账，`.gsb` 里一个字节都不占。
   真要持久化时走「新 chunk 类型 + `version_minor` +1」那条通道（`FORMAT.md` 第 21 节），不改既有字段；
   「打开一份文档之后能不能撤回到打开之前」这句要等 M6 的文件入口落地才有意义，届时一并裁决。
3. **面板没有撤销历史视图**（「编辑」菜单只有上一步 / 下一步两句）：2.16 的「无限步数」在数据上是 512，
   在界面上只露出栈顶那一格。列出整条历史是 UI 的后续轮，不是命令层缺口。

**M5-B（已完成）**：`src/document/document.ts`（多页容器）+ `src/command/pages.ts`（清单命令）
+ `test/command/`（**83 例**，M5-A 的 68 + `pages.test.ts` 14 + `edit.test.ts` 因 #104 补的 1）
+ `test/document/document.test.ts`（**28 例**）+ `test/shell/actions.test.ts` 的 M5-B 一组（**10 例**，总数 33 → 43）
+ 浏览器里的两页（`tools/shot.mjs:checkPages()` **17 条**，断言总数 76 → **93**）。
外壳侧的接线是 `host.ts` 的三条新方法（`doc` / `commitPage` / `gotoPage`）、`app.ts` 的 `docRef` 与 `jump()`、
`actions.ts` 的 `applyPage`、`chrome.ts` 的标签栏、`dialogs.ts` 的「重命名页面…」、`ui/action.ts` 与 `ui/menu.ts` 的词汇表。

这一轮的出发点只有一句：**2.11 要的那三样「独立」，`Page` 早就各自有了，缺的是「谁记得有几页」**。
没有容器，标签栏就得自己攒一份页序、外壳得自己攒一份当前页、而撤销栈根本表达不了「删掉的那一页又被撤回来」——
第 207 行把「页面操作」明列进修改型操作，2.16 又要求撤销栈跨页工作，那本账只能有一处。四件事值得单列：

1. **清单快照扣的是 `Page` 实例，不是它的记录**（#103）。撤销「删除页面」要装回同一页，因为页号永不复用（3.2）：
   新造一页意味着页号必须倒退或换号，而那一页里的对象 id、foreign 字节、视口、口径引用全得照着快照重来一遍。
   `toRecord()`/`fromRecord()` 那一趟是 `duplicate` 的路（#107），撤销不必再走一次——实例本来就在命令手里。
   **代价写在 `pages.ts` 的头上**：被删掉的那一页在撤销栈消失之前不会回收，上限就是 `MAX_ENTRIES = 512`。
2. **`Command` 从收 `Page` 改成收 `PageSet`，判据交回每条命令自己**（#104）。M5-A 那一版由 `History` 拿 `PageLookup`
   去问「这页还在不在」，只有一页时那一句永远为真所以无害；多页之后①页面操作改的是清单本身，`Page` 参数表达不了，
   ②「跳过并丢弃」会在两处各写一遍。于是 `do/undo(set)` + `resolves(set)`：`EditCommand` 查页，`ListCommand` 恒真
   （它落的正是「哪几页存在」）。反面做法是给清单命令另立一种命令形状，那条判据立刻变成两份。
3. **两族动作落在两个不同的登记处**（#108）：`commitPage`（新建 / 复制 / 删除 / 左移 / 右移，进栈）与
   `gotoPage`（上一步 / 下一步 / 点标签，不进栈），重命名走普通 `commit`（页名住在 `PageState` 里，是内容不是清单）。
   判据与 #98「视口不是文档内容」是同一条——看着哪一页属于「你现在站在哪儿」。反面后果很具体：
   把切页记进栈，用户按 Ctrl+Z 时会先撤掉五次翻页才撤到那条构造，**他按的是撤销，不是倒带**。
   与之配套的是 `App.jump(step.pageId)`：撤销一步把画面跳到它发生的那一页（#105），切不过去就不动。
4. **一份 `DOCS`、一块画布**（#102）：容器持有唯一的 `Caliber` 发给每一页，`setPageState` 因此必须逐字段赋值而不许换引用；
   `setCanvasSize` 对**每一页**都调，只调当前页会让别的页带着旧的裁剪框，切回去时显示列表少画一片（7.1 的裁剪按视口算）。
   判据在格式里：8.3 的 `PAGE` chunk 根本没有 docs 字段，若运行时各存一份，保存时就得挑一份写回去，其余静默丢失。

**这一轮的三条测试失败里有两条是真缺陷、一条是假绿**，最后那条最值得记名字：
① 我按「`newPage(2)` 里的 2 是页号」写了断言，实际它是**落点格子**，页号由水位自增得来（3 而不是 4）；
② 我按「焦点跟着格子走」写了删除那页之后的期望，实际容器的规则是**当前页被删才落到右边那页**，删左邻时页不变、格子号左移；
③ `duplicate` 那条「副本的记录与原件逐字段相同」是**假绿**——`duplicate()` 会把焦点搬到副本上，
于是我写的 `doc.current.toRecord()` 读的是副本自己的记录，那条断言拿到的是同一个对象的两次序列化，永远成立。
改成在复制之前先存 `const before = src.toRecord()` 之后它才真的开始测东西。
③ 的形状（断言读的是哪一个对象，而不是读错了值）是这一轮唯一「测试通过了却没测」的缺陷，
那一轮之前的 1089 条 node 断言没有一条碰到它——今天它由 `test/document/document.test.ts` 与浏览器第 78 条一起钉住。

M5-B 没做的事（各自有归属，不是疏漏）：

1. **页面缩略图**（2.11 明列的第六项）：见 #109。欠的是「什么算变脏」与「`THMB` 要不要落盘」两个裁决，
   今天 `THMB` 字节由 `Document.opaque` 原样带着，读进不解释、写回不改动。
2. **标签拖拽排序**：2.11 的「排序」今天是两条菜单项（页面左移 / 右移）+ 两端各一句「已经在最左 / 最右」，
   次序改动可撤销；鼠标拖着标签换位置归界面后续轮（与 `LAYOUT.md` 第 9 节的区带重排同一批）。
3. **跨页引用**：`agents.md` 第 13 章那条开放问题仍未裁决。今天的对象 id 是**页作用域**的（3.2），
   跨页引用在内核里没有词汇可以表达，`DepGraph` 的边也不跨 `Scene`；真要开这条口要先定格式表达（8.3 的 PAGE 边界），属 M6 之后。
4. **页面操作没有面板入口**：对象列表那一栏不摆页面（4.1 的十项能力不含它，菜单 + 标签栏两步可达已覆盖），
   `＋` 与标签点击是唯一两个界面按钮。
5. **撤销栈仍不进文件**（沿 M5-A 第 2 条）：`ListCommand` 扣着的页实例因此也只是内存账，`HIST` 那条通道未动。

**M5-C（已完成）**：`src/document/fragment.ts`（一块碎片：`captureFragment` / `installFragment` / `positionOf` / `duplicateTarget` / `DUPLICATE_OFFSET_PX`）
+ 外壳那三条口子（`host.ts` 的 `fragment` / `setFragment` / `pastePoint`，`app.ts` 的 `lastPointer` 与那一对手↔世界换算）
+ `actions.ts` 的 `applyClipboard`（2.12 的四条，全部吭一声）+ `ui/menu.ts` 编辑菜单的剪贴板项与 `ui/shortcuts.ts` 的 Ctrl+C/X/V/D 四个键
  （2.12 的第六项「复制为图片」按 #97 占位并自己说清没接，见下面「没做的事」第 2 条）
+ `test/document/fragment.test.ts`（**21 例**）+ `test/shell/actions.test.ts` 的 M5-C 一组（**8 例**，本文件总数 43 → 51）
+ `test/ui/shortcuts.test.ts` 的一条键表断言 + `test/core/graph.test.ts` 因 #114 补的一例（17 → 18）
+ 浏览器里的 `checkClipboard()`（**21 条**，第 93–113 项）。

2.12 那一行把四条并列，可它们要的三样东西各不相同：**复制**不该改文档，**剪切**该改的只有选中的那几格，
**粘贴与原地复制**共用一条装回路而各算各的落点。于是一开始的问题不是「怎么写四个函数」，
而是这三样分别落在哪一层——碎片归应用层（它只认 `Page` 与 `Params`）、命令归外壳那一次 `commit`、
落点归界面（只有 `App` 知道指针在哪儿）。往回退一步的写法是把四条都塞进 `Scene`，那会让内核认得「剪贴板」这个东西，
而 3.1 的判据恰恰是内核不认识任何界面概念。

这一轮值得单列的四件事：

1. **碎片装的是上游闭包，剪切删的却不是它**（#111）。这两条不对称，而且必须分开说出口：
   `Scene.add` 直接拒绝缺父的入图，所以一个孤立的中点连重建的可能都没有，复制不带端点就等于复制一件贴不出来的东西；
   而剪切若把闭包一起删，「剪掉一个中点」就会连带没掉用户没碰过的那两个顶点。反面后果落在界面上：
   剪 M 之后两条中位边与那条度量级联没掉，可剪贴板里只有 M 及其三个前置，**Ctrl+V 贴回来的与 Ctrl+Z 撤回来的不是同一批东西**。
   状态栏因此点名（`另有 3 个靠它们活着的对象跟着没——Ctrl+V 只贴得回剪切的那几个，要它们回来得按 Ctrl+Z`）。
   让用户以为粘贴能救回级联掉的对象，比少一句文案坏得多。
2. **剪贴板是会话状态**（#110）：不进 `.gsb`（8.3 没有承载它的 chunk，禁止事项 5 也不许另立格式）、
   不进撤销栈（与 #98 把视口、#108 把「看着哪一页」留在栈外是同一条纪律）、不接系统剪贴板（结构化对象塞进文本 / 图片 / 文件那三种通用格式，
   等于在应用外面再造一份私有格式）。可观察的那一半由 `resetPage()` 钉住：换一次纸、栈也清了，`fragment()` 仍给得出刚剪切的那四个格子。
   **「复制为图片」不在这一轮**：那要的确是 PNG 字节，与系统剪贴板完全对路，归 M6 的导出（与「文件 › 导出图片」共用一个编码器）。
3. **换号在落地那一刻，位置只有一张表**（#112 / #113）。碎片里保留原 id，因为 `from → new` 这张表就是要 remap 的键；
   复制时就换号会让同一块剪贴板贴两次得到两套互不相干的键，第二次无从引用。payload 里带 id 的全代码库只有两处
   （8.7 的 `CALCULATION` 序列与 7.4 的 `ITERATION.depthSource`），两处的格式规定都是「那个 id 必须同时是父对象」，
   于是「父都落地了吗」这一道检查顺带覆盖了它们。位置的搬运读 `positionOf` 这张表（自由点看坐标、变换看字面中心、
   度量 / 参数 / 计算看锚点）：偏移与中心各数一遍的话，副本会歪一半（锚点跟着走而几何不跟）。
   原地复制的位移按**屏幕像素**定（`DUPLICATE_OFFSET_PX = 20`）而不是世界量，否则缩到 1:200 时副本跑出画面、缩到 40:1 时两份叠着看不出区别。
4. **两条只有真浏览器才撞得出来的缺陷**，形状恰好相反：
   ① `DepGraph.addNode` 在增量路径上把无父节点插到列表开头，而 `topo()` 从头算那一趟承诺「同层按 id 升序」（#114）——
   **同一句承诺在两条代码路径上只兑现了一半**，后果是画布叠放（按 id）与面板列表（按依赖序）给出两套次序。
   ② `applyClipboard` 让原地复制去读 `host.fragment()`，也就是**读剪贴板而不是读选择集**（#115）——
   node 侧那 51 例查不到它，因为夹具里「复制的那批」与「选中的那批」正好是同一个对象，两种来源在那个夹具上等价。
   补的那一例先复制 A、再选 B、按 Ctrl+D，断言副本跟着 B 走而 `clip.frag` 仍是 A 那一格（引用判等）。
   与 #114 一起被顺带改到的还有 `gsb_roundtrip` 验收 7 那条拖动用例：它原先用 `find()` 取第一个候选，
   而候选是哪个对象取决于列表次序——按 id 升序遍历并要求「退化就把点挪回、`invalidIds()` 为空」之后，
   断言的意图回到 3.3 上，不再顺手测列表次序（**拓扑序不唯一**这件事也由此划了界：凡是要钉「哪一些格子」的断言都排序后比）。

M5-C 没做的事（各自有归属，不是疏漏）：

1. **不接系统剪贴板**（#110）：跨应用粘贴今天做不到，`Ctrl+C` 的内容出了这个窗口就不存在。
   要做时的形状已经定了——序列化成 8.3 那套字节（`Page` 现成有 `toGsb` 那条路）再走文本通道，而不是另发明一种「剪贴板格式」。
2. ~~**「复制为图片」与「文件 › 导出图片」**：同一个 PNG 编码器，归 M6~~ → **M6 写出侧已闭合**（#126）：
   两者共用 `pngBytesOf`，前者写系统剪贴板、后者下载字节，都没改文档、没进撤销栈；`test/ui/menu.test.ts`
   的台账断言换成「四项已摘但四入口仍两步内可达」，悄悄变回永久灰项或偷偷删掉都会红。
   放编辑菜单而不是文件菜单，仍是因为用户按的是「把选中的东西复制一份、只是复制出来的是字节」。
3. **剪贴板只有一格**：多次 Ctrl+C 之后旧内容没了。多格历史（clipboard board）在 `agents.md` 里没有要求，
   要做得先裁决「第几格」在界面上怎么露出来，属后续轮。
4. **粘贴落点在触摸设备上取的是按下那一点**（`onPointerDown` 也写 `lastPointer`）：
   长按拖出上下文菜单式的落点选择器不是 2.12 要的东西，今天「贴到指针处」在触屏上就是贴到手指按下的地方。

**M5-D（已完成）**：`src/document/animation.ts`（词汇表与算术 `AnimLoop` / `AnimEase` / `loopShape` / `easeCurve` / `trackValue`、驱动量判据 `animatableOf` + `writeAnimValue`、`Animator` 那台纯机器：一个 `clock` + `configs`（会话）+ `baseline`）
+ `src/shell/app.ts` 的泵与那道闸（`pumpAnim` 排 rAF、`tickAnim(dt)` 递墙钟差、`freezeAnim()` 挂在 `commit` / `commitPage` / `gotoPage` / `undo` / `redo` / `accept` 每一道入口的第一句、`resetPage` 用 `halt()`、`stepAnim(seconds)` 给验收装置走同一台泵）
+ `src/shell/actions.ts` 的 `applyAnim`（播放 / 暂停 / toggle / 停止 / 倍率 / **记录当前状态** + 逐格配置六条）与 `{kind:'object',op:'animation'}` 那条报名
+ `src/ui/panel.ts` 的 `animRows` / `animGlobalRows` / `animationGroups`、`src/ui/menu.ts` 显示菜单的动画五项与「动画…」（`F4` = 播放 / 暂停，`ui/shortcuts.ts` 里那个剩下的空白位）、`src/shell/dialogs.ts` 的 `animateBody`
+ `test/document/animation.test.ts`（**46 例**）+ `test/shell/actions.test.ts` 的 M5-D 一组（**7 例**，本文件总数 53 → 60，M5-E1 之后 64）+ `test/ui/panel.test.ts` 的动画两组（**5 例**，本文件总数 M5-E1 之后 35）+ `test/ui/menu.test.ts` 的两条可达性（**2 例**）
+ 浏览器里的 `checkAnimation()`（**27 条**，断言总数 114 → **141**，走 `animate` 场景那 12 步）与三张截图（`animate-1-playing` / `animate-2-after-undo` / `animate-3-dialog`）。

2.15 那一行六个要求，难的不是算术而是**它跟文档之间的关系**：「动画不改变文件数据」这句话在架构上有两个可能的落点——播放时不写字（内核层面，`advance` 只写 params、一帧都不进栈），或者改文档之前先把画面交还给文档（外壳层面，那道闸）。两个都做，而且必须都做：只做前一个，用户在播放中拖一下端点，那一帧的驱动量就跟着落进撤销栈成为基线，此后「停止并回到播放之前」回到的是一个动过的地方；只做后一个，播放本身就在写文档。**统一时钟**（「可同时运行多个动画」）由此不是性能要求而是正确性要求：两条轨道若各自计时，「停止」就没有一个共同的「播放之前」可装回，`clock` 必须是同一个 `clock`，各轨道只带自己的 `speed` 与 `duration`。

算术那一条也是裁决出来的，不是抄来的：帧值 `from + (to-from)·ease(loop(clock×倍率÷时长))` 是**按区间绝对算**的，与对象此刻是多少无关。写成「在当前值上叠加增量」看着更自然，但那样两条轨道共用不了一个时钟（各自的增量取决于各自的起点，`clock` 归零也回不去），而且 `stop()` 装回基线时会在基线上再加一次偏移——「回到播放之前」变成「回到播放之前 + 一段位移」。倍率同理乘在**增量**上（`clock += dt×rate`），所以播放中途改倍率不会把已走过的相位倒退。

M5-D 没做的事（各自有归属，不是疏漏）：

1. **~~`PARAMETER` 至今没有创建入口~~（M5-E1 已做，见下面那一节）**：当时浏览器里唯一能点出来的驱动量是 `POINT_ON_PATH`（点工具按在路径上，2.1 的「对象上的点」），`animate` 场景与那 27 条断言跑的都是这一种；「让指定参数在区间内往返」那半句在 node 侧 47 例里逐帧核过（`test/document/animation.ts` 的 PARAMETER 组），但界面上还没有路径能点出来——这条不是测试偷懒，是入口缺失本身。做的时候发现规范**没有**要求对话框（要求的是 2.5 那一行「独立变量对象 + 可拖动滑块」），入口形态因此成了一条裁决（#119）。
2. **~~参数对象上没有拖拽滑块~~（M5-E1 已做）**：当时改参数值只有面板那一行数字，2.5 要的「可拖动滑块改变数值」在界面上不成立。它与新建入口一并做是对的——滑块的区间与步长就是新建时那三格，分开做会把同一份数据摆到两处量（#119）。
3. **动画不进 `.gsb` 的配置只有一处出口**：#116 把时长 / 循环 / 缓动 / 倍率判成会话，因此 `FORMAT.md` 第 24 节没有为动画新增字段，`DOCS` 里也没有——重开文件得重新配。若后续要留这份偏好，落点是 `prefs`（界面/会话偏好，#86 那条通道）而不是文档格式，这一条要先裁决再做。
4. **没有「动画按钮」对象**：2.17 的自定义工具按钮、8.4 的 `ACTION_BUTTON` 都还没接（`COORD_SYSTEM` / `TEXT` / `LABEL` 同批），所以「在画布上放一颗播放 / 暂停按钮」今天只能靠菜单与面板那五项。归 M6 之后的轮次。
5. ~~**「迭代表…」仍是占位**~~ → **M5-E2 已闭合**：`ui/menu.ts` 的 `help:iter` 去掉 `pending`，`dialogs.ts` 的 `iterBody()` 落地（行取 `iterationGroups`，深度来源下拉列本页参数），`op:'iterationSource'` + `Scene.replaceDefinition` 把 parents 与 `depthSource` 一次装回（#122）。M5-E1 先补的参数创建入口正是这一格能选到人而不是选到空列表的前提。

**M5-E1（已完成）**：`src/interaction/tools.ts` 的 `PARAMETER` 那一行（`behavior:'freePoint'` + **空签名** + `PARAMETER_DEFAULTS`，工具表 35 → **36 条**，菜单与图标栏一行代码没改就长出了这一项）
+ `src/core/objects/evaluate.ts` 把区间随求值结果一起出去（`MeasureGeom.range`；3.3 的冻结口径管着它，区间写坏了轨道停在坏之前那一版）
+ `src/render/display.ts` 的 `sliderOf` / `sliderValueAt`（轨道与拇指的几何**只在这一处**算，`SLIDER_TRACK_PX` 与配色在 `theme.ts`）+ `src/render/hit.ts` 的 `sliderPx`
+ `src/interaction/tool.ts` 的第七相 `dragSlider`（`ToolPhase` 现在是 `idle/collect/ready/dragPoint/dragSlider/boxSelect/pan`）+ `machine.ts` 的按下分派（参数的命中框里按下 = 改这个数，不是挪这个对象）
+ 两条写值通路汇到同一处：画布滑块是 `intents.ts` 的 `liveParam` / `endParam` → `apply.ts` → 内核 `withNumField`；面板那四行是 `ui/panel.ts` 的 `numberRows`（标签表 `NUM_FIELD_LABELS`）→ `ui/action.ts` 的 `{kind:'object',op:'param',field}` → `shell/actions.ts` → `page.setNumField`（一格一个键）。两边写的都是**原始数**，夹区间与吸附仍归求值口径（#29）。（这四个名字在 M5-E1 时是 `withParamField` / `paramRows` / `PARAM_FIELD_LABELS` / `setParamField`，M5-E2 把同一条通路扩到全部 `NumField` 后统一更名；本文按当前符号写，免得读者按旧名字去查一个不存在的函数。）
+ `src/command/intents.ts` 的 `endParam`：`stackable` / `dragIds` / `describe` / `coalesceKey` 四张表各加一行，**与拖一个点同一套账**（禁止事项 3 换了主语还是那一条）
+ `machine.ts` 的 `TYPE_LABELS` 补全九个漏网的类型（#120，浏览器验收撞出来的，不是 node 撞出来的）
+ 测试九处：`test/render/display.test.ts` 滑块 **7 例**、`test/interaction/machine.test.ts` 新建 **4** + 拖动 **5** + `typeLabel` 全枚举 **1**、`test/interaction/tools.test.ts` **4 例**、`test/document/page.test.ts` `setNumField` **4 例** + 命中表带 `sliderPx` **1 例**、`test/core/calc.test.ts` range **3 例**、`test/ui/panel.test.ts` **3 例**、`test/shell/actions.test.ts` **4 例**、`test/interaction/apply.test.ts` **3 例**、`test/command/intents.test.ts` **4 例**；当时 node 侧共 **45 个文件 / 1277 例**（M5-E2 后为 45 个文件 / 1305 例，含 fuzz 46 文件 / 1307 例；M6 两处缺口后 46 文件 / 1324 例；M6 写出侧后 47 文件 / 1340 例）
+ 浏览器里的 `checkParameter()`（**20 条**，断言总数 141 → **161**）与两张截图（`parameter-0-thumb-at-max` / `parameter-1-panel-rows`）。

这一轮要的从来不是「能不能拖一个数」，而是**同一个数在五处露脸时谁说了算**，于是九处测试其实是同一句话的九种问法。数值方向：payload 里存 **3.4**、画布与面板显示 **3.5**（步长 0.5），这条落差在 shell / ui / document / core 四层各钉了一次，每次都钉的是「这一层不夹取」——`setNumField` 存原始数、`numberRows` 投影求值后的数、`actions` 报的是显示出来的那个字符串、内核 `parameterValue` 是唯一做夹取与吸附的地方（#29）。几何方向：轨道矩形与区间一次算好随命中表带出来，状态机不读 `params`、验收脚本不重算（#119）；外壳给浏览器的 `sliderClientOf()` 也是从 `page.targets()` 那张表出发，再用唯一那一对 `clientOf` / `clientOfWorld` 换算——**验收脚本犯的坐标错也算这一条**（第一版把世界坐标直接当屏幕坐标点，点了个空）。账本方向：拖滑块与拖端点走同一张 `stackable` 表，所以「中途一格不记、松手记一格、同一个滑块连着拖两下并成一格、两个滑块是两格、Esc 装回且不留痕」这五句只需要在 `test/command/intents.test.ts` 里说一次，参数是白捡的（#101 那句「命令层记，而且事件每来一次都要问它一次」本来就按 intent 种类算账，不按类型表算）。

也正因为这一轮第一次把 `PARAMETER` 摆到真浏览器里，它抓到了一个 node 侧**结构上抓不到**的错：撤销菜单写着「构造对象 0x81」。`TYPE_LABELS` 是照着工具表填的，而参数、文本、按钮、坐标系这九个类型没有工具，于是单元测试里那句 `expect(undoLabel()).toContain('构造')` 一直绿——大家读的都是自己那层的返回值，只有真正把鼠标点下去的那一次会读到 DOM 上那行字。补全 + 一条遍历整个 `ObjType` 的断言（当时 42 个成员、M7 后 48 个，谁的中文名仍是十六进制回退值就红），见 #120。

M5-E1 没做的事（各自有归属，不是疏漏）：

1. ~~**构造参数行还没做**~~ → **M5-E2 已闭合**：`LOCUS` 的 `sampleCount` / `tMin` / `tMax` 与 `ITERATION` 的 `depth` 现在都能从属性面板改，`locus_domain_unbounded`（直线 / 射线上的驱动点做轨迹）在界面上第一次有了出口（给取样区间填上两端）；三格与参数四格共用 `NumField` 一张表（#122）。
2. ~~**`defaultDecimals` 还没落进 `DOCS`**~~ → **M5-E2 已闭合**：`DOCS` 尾部追加 u8、`version_minor` 升 1，`Caliber` 上那份独立的内存字段删掉（#121）。
3. **播放中抓滑块这件事只有代码保证、没有断言**：`App` 的 `commitIntents` 第一句那道闸（`freezeAnim`）会先把画面交还给文档，于是拖动必然赢、基线必然先装回；但这条路径没有测试钉住（要同时接起 `Animator` + 状态机 + 外壳，node 侧目前这三样分在三个测试文件里）。归下一轮补。
4. **轨道只有两端有刻度、拖动时不另弹数值气泡**：区间端点看得见（`SLIDER_TICK_PX` 那两根短线），但中间没有格点刻度，也没有跟着手走的浮层——拇指旁边那行读数就是这个对象的显示文本（2.5 的「可见对象」），再弹一个是第二份账。规范只说到「可拖动滑块改变数值」为止，中间刻度要做成什么样没有依据，先按最小可用交付；真要做，落点也得先是裁决（它归 `theme` 还是归对象属性）。

（有一条看着像没做、其实已经闭环：参数的「显示名称」走的是通用标签通路——`Page.displayNameOf` 有标签用标签，否则「参数 #id」，2.13 那条「显示名称与内部 ID 分离」不是给每个类型开一格名字，而是这一处。）

**M5-E2（已完成）**：三件事其实是同一句话的三种问法——「哪一格数由谁说了算」。

- **一张字段表**：`core/objects/params.ts` 的 `NumField` / `numFieldsOf` / `isNullableNumField` / `withNumField` 把 2.5 的参数四格与 2.7 的 `sampleCount` / `tMin` / `tMax` / `depth` 收进同一张 `NUM_FIELDS`。写入只经 `withNumField`（**写只写、不算**：夹区间、吸附步长、越界判失效全在求值口径，#29），非有限数与「这一型没有这一格」一律返回 null 不写。面板行（`ui/panel.ts` 的 `numberRows` + `NUM_FIELD_LABELS`）、画布滑块（`apply.ts`）、撤销标签（`shell/actions.ts`）认的是同一批键；`panel_input.ts` 的 `numbersOf` 读 `numFieldsOf` 抄值，不另数类型清单。于是「轨迹有没有采样段数这一行」只有一个答案的地方，且 `readonlyReason` 让「深度由参数代管」显示成带理由的只读行而不是灰框。
- **迭代表**：`ui/menu.ts` 的 `help:iter` 去掉 `pending`，`shell/dialogs.ts` 的 `iterBody()` 按 `iterationGroups(host.panelInput())` 一组一格迭代（深度 / 深度来源 / 初象与映象），来源下拉是本页 `PARAMETER` 对象的投影。换「深度由谁控制」是 `op:'iterationSource'` → `Page.setIterationDepthSource` → **`Scene.replaceDefinition`**：parents 的 `[初象 × n, 映象 × n, 深度参数?]` 与 `params.depthSource` 夹在同一次重算里一起换，校验失败整批不动（#122）。`version_minor` 不改、`ObjType` 不改、格式不加字段——这一轮动的只有内存里的构造定义。
- **`defaultDecimals` 落盘**：`DOCS` 尾部追加 `default_decimals u8`（`encodeDocs` 写、`decodeDocs` 用 `u8Or(2)` 兼容旧文件），`VERSION_MINOR` 0 → 1；`DocsRecord.defaultDecimals` 成为唯一真值，`Caliber` 与 `PageState` 里那两格重复字段删除，`sameDocs()` 比的是 `docs` 里那一格（#121）。`FORMAT.md` 第 2 / 8 / 20 / 21 / 22 节连同逐字节示例一起重写（示例的 CRC、DOCS `length` 与 `0x7b` 那个字节都由 `write()` 重新产出核对过）。

测试与验收（M5-E2 收盘时的计数；当时累计 1459 例 / 209 条，M9 废止纪律后 1456 例 / 209 条）：node 侧 **1307 例**（新增 `numfields` 10、`scene` 的 `replaceDefinition` 2、`page` 7、`panel` 5、`document` 1、`actions` 1，另有既有文件因字段表改写而补的断言）、浏览器 **172 条**（`checkM5E2()` 11 条，`aggregate` 场景把轨迹 / 迭代 / 参数都装成有效对象，走真实下拉框验「控件 → UiAction → 文档 → 卡片重画」整条链，第 168 条抓出的对话框刷新问题见 #123）。`npm test` 含模糊测试 180 s、`bench` 与上轮同量级（内核求值路径一行未动）。

M5-E2 没做的事（各自有归属，不是疏漏）：

1. **播放中抓滑块仍只有代码保证、没有断言**（M5-E1 遗留第 3 条，原样带过来）：要同时接起 `Animator` + 状态机 + 外壳，node 侧这三样分在三个测试文件里。归 M6 之后的轮次。
2. **中间刻度与拖动数值气泡**（M5-E1 遗留第 4 条，原样带过来）：规范只说到「可拖动滑块改变数值」，要做先得裁决它归 `theme` 还是归对象属性。
3. **迭代表的「初象 / 映象」仍是只读报告**：改集合等于重建迭代（parents 布局与 `initialCount` 一起变），不是改一格数；迭代的构造入口在「变换」菜单的工具里，这张表按 2.7 只管「深度为常数或由参数控制」这一句。
4. **`defaultDecimals` 的旧版本兼容**：minor 0 的读取器会跳过这一字节，另存为时它会退回 2——这是 `FORMAT.md` 第 21 节明写的信息损失，不是 bug；要保住那一格得由新读取器打开并重存。

**M6（本轮已完成的两处格式缺口）**：这一轮不碰 Electron 壳（需引入外部依赖、headless 环境验不了 GUI），
把 `FORMAT.md` 第 24 节里两处真正的「规范有、实现没有」收掉。两处都不改既有字节，而是
「payload 尾部追加 / 只追加编号」，所以 `version_minor` 仍停在 1（第 7 章开头的定稿说明）：

- **两线角平分线的 `branch`**（2.3 / 第 7.1 节 / #124）：`ANGLE_BISECTOR` payload 尾部追加 `branch u16`，
  旧文件按 `u16Or(0)` 退回 0 而不是记 `truncated`；求值器两支是两条线单位方向之和 / 之差（彼此垂直），
  越界按 `invalid_input/bisector_branch` 拒掉而不是夹取。三点形式不读这一格，`paramsFactory` 给 0，
  UI 构造出来的对象与 M1 以来的字节逐位一致。
- **弓形内部 `BOW_INTERIOR` 0x0054**（2.3 / 第 7.4 节 / #125）：空 payload、`parents: [arc]`；
  `bowArea = ½r²(θ − sinθ)` 与 `bowPerimeter = rθ + 2r·sin(θ/2)` 落在 `measure.ts`，
  `MEASURE_AREA` / `MEASURE_PERIMETER` 各多一个分支。关键裁决是**不新开 `Geometry` kind**，
  复用 `ArcGeom` 加 `bow?: true` 标记，让分叉只落在公式、`interiorPath`/`outlinePath` 的弦、
  `hit.ts` 的 `insideBow()`、`geometryEquals` 四处；`INTERIOR_TOOLS` 加一行，构造菜单的「弓形内部」
  是工具表投影（36 → 37 条，`TYPE_RANGES` 的 0x0051–53 扩到 0x0054）。
- **顺带更正三处过时文档**：第 7 章开头「`version_minor` 恒为 0」补上 M5-E2 升 1 的说明；
  `FORMAT.md` 第 24 节里 `unit_override` 消费者其实 M4 已闭环；本清单第 3 条两处欠账标记为已闭合。

计数（M6 两处格式缺口收盘时）：`ObjType` 41 → **42**、`EVALUATORS` / payload 编解码 34 → **35**、`ALL_TOOLS` 36 → **37**；
当时 node 侧 **1324 例**（`test:quick` 1322）、浏览器 **174 条**、`typecheck` / `typecheck:web` 干净、
`npm test` 含模糊测试 136 s、`bench` 最坏帧 0.481 ms（1000 对象 60 fps 的帧预算没被新增几何种类破坏）。

**M6 写出侧（已完成）**：把文件菜单里四个 `pending` 收掉，全程零依赖、headless 可验。
桌面壳、读入侧与 PDF 随后在同一里程碑闭环（见下一节）；打包、打印参数、自动保存仍未做。

- **SVG 后端**（2.17「矢量，保留对象结构」 / #63）：`render/svg.ts` 的 `svgOf()` 与 `canvas2d.ts` 吃同一份
  `DrawOp[]`，按 `DrawLayer` 分 `<g data-layer>`；`arc` 段转 SVG `A` 时先补一段 `L` 到弧起点（Canvas 会隐式连过去），
  整圆拆两个半圆。所有字符串 XML 转义——标签文本来自文档，不转义就是注入口。归主 tsconfig，纯字符串输出，node 里逐字符可测。
- **平台动作**：`shell/exports.ts` 收口 `gsbBytesOf`（= `write(doc.toGsb(defaultMeta()))`）、`svgTextOf`、
  `pngBytesOf`（离屏 canvas 重放同一帧，把倍率当 `dpr` 传，于是 2× 只改分辨率而不改路径）、`downloadBytes`、
  `copyPng`。`ShellHost` 上只加一个**只读**的 `exports` 口子（#126），界面拿不到写文档的方法。
- **对话框**：`save` / `saveAs` / `exportPng` / `copyImage` 四张卡从「这一步还没有接通」换成真表单；
  `open` 随后在桌面壳那一轮换成常驻 `<input type="file">`（#127），文件菜单至此五项全部接通、台账空表。
- **验收**：浏览器里真的把下载字节 `read()` 装回、再 `write()` 写回核逐字节相等，核 PNG 的 IHDR 宽高与 2× 倍率，
  核 SVG 的图层集合等于这一帧真画了东西的层。`test/render/svg.test.ts` 15 例 + 台账 1 例 + 浏览器 11 条。

计数（写出侧收盘时）：node 侧 **1340 例**（`test:quick` 1338）、浏览器 **185 条**、`typecheck` / `typecheck:web` 干净、
`bench` 最坏帧 0.470 ms（导出与桌面壳只读，不碰求值路径，与上轮同量级）。

**M6 桌面壳与读入侧（已完成）**：把 Electron 真的跑起来，并把「打开」也收掉，文件菜单五项全部接通。

- **独立子包**（#127）：`desktop/package.json` 单独装 electron 45.2.3（225 MB 二进制），主 `package.json`
  仍只有 typescript 与 vitest 两个 devDependencies。`desktop/main.mjs` 复用 `tools/devserver.mjs` 的
  `startServer(0)`，随机端口 + `BrowserWindow.loadURL`，加载的是**同一份** `web/index.html`；
  `preload.mjs` 用 `contextBridge` 注入 `window.desktop`（四个方法）；`verify.mjs` 在主进程内用
  `executeJavaScript` 跑断言，不连 CDP、不装 puppeteer。root 下必须命令行传 `--no-sandbox`。
- **读入侧**：`App.openGsb(bytes, name?)` = `read()` → `Document.fromGsb()` → 换掉 `docRef`。
  清理清单与 `resetPage()` 逐条同形（先 `anim.halt()` 再替换，之后清时间线 / 拖动锚点 / 手势），
  会话剪贴板 `clipRef` 刻意不清（#110）。`OpenResult` 把页数 / 对象数 / dropped / faults / warnings
  结构化地放进 `report().open`，界面只负责说清；损坏字节走 `read()` 的硬错误通道，转成一句「打不开」，
  文档原样保留。浏览器与 Electron 共用一个 `<input type="file">`，共用一个 `read()`。
- **平台差异只有两处**：`outputBytes()`（Electron 原生保存对话框写盘 / 浏览器 `<a download>`）与
  `pdfBytesOf()`（只有桌面壳有 `printToPDF`）。偏好经 `desktopPrefsStore` shim 落到 `userData/prefs.json`，
  `prefs_store.ts` 一行未改（#86）。「导出 PDF」按钮只在桌面壳出现——按 #97，没有的平台不摆死按钮。
- **打包**（#128）：`desktop/pack.mjs` 不引入 electron-packager / electron-builder，直接复制
  `electron/dist` → `dist-desktop/`，把 `default_app.asar` 换成 `resources/app/`（`src/` + `web/` +
  `tools/` + `desktop/*.mjs` + 一份只声明 `main` 的 `package.json`），二进制改名 `dsg-sketchpad`
  （ELF 64-bit，225 MB）。运行期目录与源码树同形，devserver 的 `ROOT` 与各相对 import 一个字不用改。
  **用产物本身**跑 `DSG_VERIFY=1 ./dist-desktop/dsg-sketchpad --no-sandbox` → 8/8，验的不是源码而是打出来的文件。

- **验收**：`npm run verify:desktop` 在 X server 上真启动 Electron，**8/8**；`verify:web` 新增
  `checkM6Open()` **5 条**（真实 File 注入、页名换纸、时间线 / 剪贴板、损坏容错），当时累计 **190/190**（M8 后 203/203）。

计数（M6 桌面壳收盘时）：node 侧 **1340 例**（`test:quick` 1338，本轮没有新增 node 测试文件——DOM 相关的都落在两套浏览器级验收里）、
浏览器 **190 条**（当时累计，M8b 后 209 条）、Electron 冒烟 **8/8**（源码形态与打包产物各跑一遍）、`typecheck` / `typecheck:web` 干净、
`bench` 最坏帧 0.470 ms（同一量级）。

**M7 专业构造模块（已完成）**：以「作陪位中线」为首例，补上一组高级三角形几何构造。
用户说的「更多专业模块」按**内置构造**理解；2.10 那套「用户录制自定义工具库」属 M8，仍是独立一轮。

- **六个新类型**：`SYMMEDIAN` 0x0023（陪位中线，输出无限直线）、`SYMMEDIAN_POINT` 0x0006（陪位点 / Lemoine 点）、
  `ISOGONAL_CONJUGATE` 0x0007（等角共轭点，四槽）、`ORTHOCENTER` 0x0008、`INCENTER` 0x0009、
  `CIRCUMCENTER` 0x000a。全部只追加编号，payload 为空，几何完全由 parents 决定。
- **公式层**：`core/geometry/triangle.ts` 六个纯函数。陪位中线用 BP:PC = AB²:AC² 的**分点闭式解**，
  与「中线关于内角平分线反射」在单测里互证；等角共轭统一用重心坐标 (a²/u : b²/v : c²/w)，
  于是陪位点、垂心↔外心、重心↔陪位点共用一套公式而不是三个特例。退化（共线 / 顶点重合 / P 落在边上）
  一律走 `Result`，不产出 NaN 几何。
- **接线**：`ObjType` 42→48、`EVALUATORS` 35→41、`ALL_TOOLS` 37→43、空 payload 类型 17→23；
  `TYPE_LABELS` 补六个中文名，`TYPE_RANGES` 把点段扩到 0x000a、线类段扩到 0x0023，
  六条工具因此自动出现在「构造」菜单两步内（`orphanTools()` 恒空）。
- **验收**：node 侧新增 27 例（公式 19 + 求值器 8），格式两条覆盖率守卫各加 6 个 fixture，
  交互 1 例；浏览器 `triangle` 场景 + `checkTriangle()` 6 条（含真实 pointer 拖动后的依赖图联动），
  当时累计 **196/196**（M8b 后 209/209）。

计数（M7 收盘时）：node 侧 **1380 例**（`test:quick` 1378）、浏览器 **196 条**、Electron 与打包产物各 **8/8**，
`typecheck` / `typecheck:web` 干净。当时的可扩展方向：Brocard 点 / 九点圆 / Euler 线 / 旁心 / 重心，
以及 2.10 的自定义工具库——其中九点圆 / Euler 线由 M8 补上、Brocard 点由 M8b 补上，均复用了本模块的重心坐标口径；自定义工具库仍待裁决会话状态住处。

**M8 预设工具扩展（已完成）**：把「近代欧式几何 / 高联二试以下作图题」的常见构型做成开箱即用的预设构造。

- **十四个新类型**（只追加编号）：点段 0x0014–0x001a（重心 / A 对旁心 / 葛尔刚点 / 纳格尔点 / 调和共轭点 / 反演点 / 螺旋相似中心）、
  线类 0x0024–0x0027（欧拉线 / 西姆松线 / 根轴 / 极线）、圆段 0x0033–0x0035（外接圆 / 内切圆 / 九点圆）。
  全部空 payload，`version_minor` 保持 1。
- **公式层** `core/geometry/advanced.ts`：十四个纯函数，复用 `triangle.ts` 导出的 `triangle` / `weighted` / `finite`。
  螺旋相似中心用复数闭式解、西姆松线要求 P 在外接圆上（`out_of_domain` 拒绝）、根轴 / 极线都归到
  `LineSpec{a,b}` 一种输出形态。所有退化走 `Result`。
- **接线**：`ObjType` 48→62、`EVALUATORS` 41→55、`ALL_TOOLS` 43→57、空 payload 类型 23→37；
  `TYPE_RANGES` 新增 0x0014–0x001a 与 0x0033–0x0035 两段、线类段扩到 0x0027，十四条工具自动落在「构造」菜单两步内。
  第一次把点段编到 0x0010 起，与 `SEGMENT`/`RAY` 撞号，被 TS 的「对象字面量重复键」当场挡下并顺延——
  这正是 8.9「只追加」要求存在的原因。
- **验收**：`advanced` 场景把西姆松线的 P 做成附着在 `CIRCUMCIRCLE` 上的 `POINT_ON_PATH`，
  拖动顶点时 P 跟着外接圆走，Simson 定理的前提不被破坏；浏览器 `checkAdvanced()` 7 条，当时累计 **203/203**（M8b 后 209/209）。

计数（M8 收盘时）：node 侧 **1436 例**（`test:quick` 1434）、浏览器 **203 条**、Electron 与打包产物各 **8/8**，
`typecheck` / `typecheck:web` 干净。**当时仍是独立待办**：`agents.md` 2.10 的 `TOLS` 自定义工具库
（用户录制 / 命名 / 缩略图 / 排序 / 导入导出）、Brocard 点 / Fermat 点 / Miquel 点 / 旁切圆——其中 Brocard 点与旁切圆已由 M8b 闭环（#131）。

**M8b 旁切圆与 Brocard 点（已完成）**：把 #130 未做清单里最靠前的两项收掉，仍走「内置类型 + 纯公式 + 工具表投影」那条路。

- **三个新类型**：`EXCIRCLE` 0x0036、`BROCARD_FIRST` 0x001b、`BROCARD_SECOND` 0x001c。全部空 payload，
  `version_minor` 保持 1。关键裁决是**旁切圆只占一个编号**：`I_A = (−a:b:c)` 与 `excenter` 同源，
  `r_A = 2Δ/(b+c−a)`；parents[0] 是「所对顶点」，轮换即得 B/C 对旁切圆，与 2.10 的参数顺序语义一致。
  两个 Brocard 点则必须各占一个号——它们是同一三角形上互为等角共轭的两个不同点，没有「换次序」这把钥匙。
- **公式层**：`geometry/advanced.ts` 追加三个纯函数。Ω₁ = (a²c²:a²b²:b²c²)、Ω₂ = (a²b²:b²c²:c²a²)，
  用 `sideSquares` 的边长平方循环乘积，与陪位点 K = (a²:b²:c²) 同源；等边三角形上三者权重全等，
  两点重合于重心。退化（共线 / 顶点重合 / 权重和趋零）走 `Result`。
- **验收的独立口径**：定义角 ∠Ω₁AB = ∠Ω₁BC = ∠Ω₁CA = ω（cot ω = (a²+b²+c²)/4Δ）、
  与 `isogonalConjugate` 互化、Brocard 圆 ∠OΩK = 90°（外接圆心 O 与陪位点 K 为直径端点）——
  三套互不依赖的性质同时成立，不是把公式抄进测试。
- **接线**：`ObjType` 62→65、`EVALUATORS` 55→58、`ALL_TOOLS` 57→60、空 payload 类型 37→40；
  `TYPE_RANGES` 点段 hi 扩到 0x001c、圆段 hi 扩到 0x0036，三条工具自动落在「构造」菜单两步内。

计数（M8b 收盘时）：node 侧 **1459 例**（`test:quick` 1457，含模糊测试 162 s）、浏览器 **209 条**、Electron 与打包产物各 **8/8**，
`typecheck` / `typecheck:web` 干净、`bench` 最坏帧 mean 0.541 ms（新增三个纯公式不进求值热路径，与上轮同量级）。**仍是独立待办**：`agents.md` 2.10 的 `TOLS` 自定义工具库、
Fermat 点 / Miquel 点 / 旁切圆的相关点（Mittenpunkt / Spieker 心等）、完全四边形的 Newton / Gauss 线。

**M9 需求变更：废止 4.1「两步可达」硬纪律（已完成）**：按用户要求删除 `agents.md` 4.1 的
「十项能力必须在不超过两步操作内可达」上限，为参考原版几何画板的「工具文件夹 / 工具语义分组」分层结构扫清障碍
（那条结构天然是三级菜单，会被 ≤2 步卡住）。

- **规格层**：`agents.md` 第 45 行「唯一必须遵守的是…能力可达性约束」去掉该绑定；4.1 整节改写为
  「两步上限已废止」说明，保留章节号以维持 4.2 / 4.3 编号与全库引用。
- **代码层**：`menu.ts` 整块删除 `Capability` / `CAPABILITIES` / `REACH_LIMIT` / `ReachViolation` /
  `reachableWithin` / `violationText` / `stepsToTool` / `actionLabel`（617 → 536 行）。保留 `ALL_ENTRIES` /
  `buildEntries` / `pathsFor` / `minSteps` / `pathOf` / `labelOfActionKey`——它们被 `chrome.ts`、`dialogs.ts`、
  `shortcuts.test.ts` 真实消费，是查询基础设施而非纪律。`display:snapGrid` 那条引用 `REACH_LIMIT` 的注释改挂 #72。
- **测试层**：`menu.test.ts` 删「十项能力对表 / 全部达标 / 反向对照 / 三层深仅两组例外」四条纪律断言，
  改为守「每条工具至少一条可达路径」「入口面覆盖全部工具」（19 → 17 例）；`collectPending()` 两条断言从
  `≤ REACH_LIMIT` 改 `not.toBeNull()`。node 侧 1459 → **1456 例**（`test:quick` 1457 → 1454）。
- **验收层**：`shot.mjs` 十几处「两步可达 / 两步开出 / 两步之内」文案中性化为「菜单可达 / 菜单开出」，
  `check` 数与断言逻辑一字未改，仍 **209 条**。
- **文档层**：§1 顶部加统一废止声明（历史裁决 / §11 各章节里出现 4.1、两步可达、`reachableWithin` 的原文
  作为当时决策依据保留不篡改，一律以该声明为准）；§1 计数、§2 分层引言、§3 模块职责表 `menu.ts` / `shot.mjs` 行、
  §10 验收映射文案改准；`LAYOUT.md` §3.1 三条理由 / §11 第 5 条操作指引 / §10 矩阵文案同步；`FORMAT.md` 无纪律引用，未动。

计数（M9 收盘时；M10 分组后为 1465 例 / 219 条）：`typecheck` / `typecheck:web` 干净、`npm test` **1456/1456**（含 fuzz 153 s）、`verify:web` **209/209**、
`verify:desktop` 与打包产物各 **8/8**、`bench` 最坏帧 mean 0.545 ms（只删 UI 层守卫，不碰求值热路径，与 M8b 的 0.541 ms 同量级）、
重新 `pack:desktop` 让可执行文件含本次改动。
**本轮只删纪律，不实现分组**：工具语义分组本身（给 `ALL_TOOLS` 加分类元数据、菜单与工具箱按组加分区标题与折叠）
留给了紧接的 M10，已在该节闭环。

**M10 工具语义分组与折叠（已完成）**：参考原版几何画板左侧「工具文件夹」18 类编号分类的精神，
把 M7/M8/M8b 一路长到 **60 条**的扁平 `ALL_TOOLS` 按几何语义成组、可折叠。M9 废止「两步可达」
正是为此扫清障碍（分层/分组/逐级展开自此合法，步数不再受限）。

- **分组表** `ui/tool_groups.ts`：13 个语义组，每组 `{id, label, menu, members}`，零依赖、按 id 引用工具表。
  同菜单的组相邻、组不跨菜单（「圆工具」在工具菜单、「三角形的圆」在构造菜单，刻意分开）。
- **菜单投影** `menu.ts`：`toolItems()` 按「分组表顺序 → 组内 (target,id)」输出；`MenuItem` 加
  `groupId` / 可选 `groupTitle`，标题挂每组第一项，**不插入独立项**——于是项数 ≡ 工具数、
  label ≡ Tool.label、`ALL_ENTRIES` 可达性查询一字未改，17 例菜单测试零改动全绿。
- **渲染** `chrome.ts`：菜单浮层与左侧工具箱都按组包 `div[data-group]`（标题 `data-group-head`、
  组体 `data-group-body`），标题可点击/键盘折叠。标题**不是 `<button>`**，避免 `clickByText` 误命中。
  折叠态是 `Chrome` 的会话内 `Set<groupId>`，跨菜单重建保持，默认全展开（既有 209 条断言看到老样子）。
- **折叠态不持久化**：登记在 `LAYOUT.md` §9——不进撤销栈 / 文档 / `UiPrefs` / `.gsb`，
  与 #116 动画配置同一条界线；重开应用回到全展开。
- **顺带修 bug**：`popNode` 原把 `separatorBefore` 的 `<hr>` append 到 `this.dom.pop`，随后被
  `replaceChildren(frag)` 冲掉，分隔线其实从未渲染；改挂 `frag` 后组界分隔才真正生效。

计数：node 侧 **1465 例**（`test:quick` 1463，新增 9 例覆盖率守卫）、浏览器 **219 条**（新增 10 条）、
Electron 与打包产物各 **8/8**、`typecheck` / `typecheck:web` 干净、`bench` 最坏帧 mean 0.506 ms
（只加 UI 呈现层，不碰求值热路径，与 M9 的 0.545 ms 同量级）、重新 `pack:desktop` 含本次改动。

尚未做（M3 之内已经闭环，以下属后续里程碑）：


1. 拖动基线的表达式归属对照（见第 1 节）：在同一依赖图上跑「含 / 不含 `PARAMETER` + `CALCULATION`」两遍，
   把 M2-C 引入的 +18% 坐实成测量值。渲染层开工（M4）前完成，届时才有「每帧总预算」的真实判据。
2. 轨迹在拖动过程中是否降采样显示、松手再精算（M4 的帧预算分配问题；M2-D 的数据：200 采样 × 3 条 = 0.484 ms，
   线性可推 2048 采样的上限情形 ≈ 4.9 ms，仍能跑，但会吃掉 30% 预算）。
3. M4/M5 打开的格式欠账（`FORMAT.md` 第 24 节逐条列了字段与既定口径，都不需要改既有字节）：
   `IMGS` / `TOLS` / `THMB` 三个 chunk 与 7 个未实现类型（`TEXT` `LABEL` `IMAGE` `ACTION_BUTTON`
   `CUSTOM_TOOL_INSTANCE` `COORD_SYSTEM` `GRID`）——今天它们走 `foreign` 通道，**字节保留、重存不丢**，
   所以补齐时只是把 `EVALUATORS` 与 payload 编解码加上去，`classifyType` 的名单会自动跟上；
   `PAGE.flags` 三个显示位的真值来源与 `COORD_SYSTEM` / `GRID` 的口径重叠（谁是真值需在落地时裁决）。
   ~~`ANGLE_BISECTOR.branch` 与 `BOW_INTERIOR` 发号~~ **M6 已闭合**（第 7.1 / 7.4 节、#124 / #125）；
   ~~`MEASURE_*.unit_override` 与 `DOCS.default_unit` 的数字格式化消费者~~ **M4 已闭环**
   （`display.ts` 的 `unitSuffixFor()` 按 `item.unitOverride` 优先、否则取 `DOCS.lengthUnit`；
   `FORMAT.md` 第 24 节那一格此前是过时的待办，M6 更正）。
4. `HIST` chunk：8.3 已注明「通常不保存」，撤销栈属内存（第 12 章禁止拖动中途入栈）。
   M5-A 已经把撤销做到内存这一层，这一条**仍是欠账而不是已闭**：真要持久化时走新 chunk 类型 + `version_minor` +1 这条通道。
5. ~~**「打开」与重建文档**（M6 下一段）~~ → **M6 桌面壳已闭环**（#127）：`App.openGsb()` 复用
   `read()` → `Document.fromGsb()`，浏览器与 Electron 共用 `<input type="file">`。
   **仍属后续的桌面能力**：2.17 的打印参数（页面尺寸 / 边距 /
   是否显示网格）、自动保存与崩溃恢复、最近文件列表、内置模板。前两项要引入打包链或裁决打印口径，
   后三项要先裁决「会话状态住在哪儿」——与 8.3 里 `HIST` 默认不写是同一类问题。应用打包已闭环（#128）。
