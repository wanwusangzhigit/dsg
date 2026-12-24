/**
 * 外壳内部的接缝（M4-G-2）。
 *
 * `chrome.ts` / `dialogs.ts` / `actions.ts` 三块都不直接抓 `App`——它们只认这个接口。
 * 理由不是抽象洁癖，而是两条具体的：
 * 1. `app.ts` 已经装着指针、手势、绘制流水线，再塞进菜单与面板的构建就会没人能读完（外壳的第一条要求是薄）；
 * 2. 界面侧任何一处想改文档，都必须经过 `run(UiAction)`（#84）。若它们能直接拿到 `Page` 的写方法，
 *    「菜单里有的操作面板上也能做」这条不变量就只能靠 review 守——而 review 守不住的东西我们已经有过教训（#80、#81）。
 */

import type { EditPlan } from '../command/edit';
import type { HistoryStep } from '../command/history';
import type { Document } from '../document/document';
import type { Animator } from '../document/animation';
import type { Fragment } from '../document/fragment';
import type { Page } from '../document/page';
import type { Vec2 } from '../core/geometry/vec2';
import type { UiAction } from '../ui/action';
import type { PanelInput } from '../ui/panel';
import type { UiPrefs } from '../ui/prefs';
import type { TextFormat } from '../ui/text_format';

/**
 * 写出侧的数据出口（M6，#126）。界面只从这里拿字节 / 字符串，触发下载、写剪贴板由 `exports.ts` 的平台动作做。
 *
 * 刻意**不给「写文档」的口子**：保存 / 导出都是只读当前状态，而「打开」要重建整份 `Document`、
 * 清时间线、忘掉动画账（`App.resetPage()` 那条路），归 M6 下一段。把它们混在一个接口里，
 * 界面迟早会绕过 `run` 直接改文档（#84 的教训）。
 */
export interface ExportData {
  /** 下载用的基本名（不含扩展名） */
  name(): string;
  /** 当前文档的 `.gsb` 字节 */
  gsb(): Uint8Array;
  /** 当前这一帧的 SVG 文本（与画布吃的是同一份 `DrawOp[]`） */
  svg(): string;
  /** 当前这一帧的 PNG 字节，`scale` 是 2.17 的「可设分辨率倍率」 */
  png(scale: number): Promise<Uint8Array>;
}

/**
 * 打开一份 `.gsb` 的结果（M6）。刻意**不是** `UiAction`：换纸要清时间线、忘动画账、重建状态机，
 * 不是「改一格内容」的命令，混进 `applyAction` 会让撤销栈里出现一条装不回去的步骤（#126）。
 * 里面每个数都从 `read()` 的报告与 `Document.fromGsb()` 的装配结果来，界面只负责把它们说清楚。
 */
export interface OpenResult {
  readonly ok: boolean;
  readonly pages: number;
  readonly objects: number;
  readonly dropped: number;
  readonly faults: number;
  readonly warnings: readonly string[];
  readonly message: string;
}

export interface ShellHost {
  /** 只读用途：命中表、id、名字。改文档一律走 `run` */
  readonly page: Page;
  /**
   * 多页面容器（2.11）。给出去是为了**读**清单：有几页、按什么次序、看着哪一页。
   * 与 `readonly page` 同一条纪律——拿到容器不等于改得到文档，
   * 页面操作仍须走 `commitPage`（撤销栈因此不会被界面绕开）。
   */
  readonly doc: Document;
  readonly prefs: UiPrefs;
  /** 演示模式是界面状态，不是文档内容（不进 `.gsb`，也不进偏好） */
  readonly presentation: boolean;
  /** 本地演示或桌面端独立演示窗口，任一开启都为 true（菜单勾选 / F5 切换用） */
  readonly presentationActive: boolean;
  /** n 等分工具的份数（会话设置）：工具表通过 `ToolDocs.divisions` 读它 */
  readonly divisions: number;
  /** 改 n 等分的份数。夹回 [2,20] 由实现负责，界面只提交用户填的数字 */
  setDivisions(n: number): void;
  /** 唯一的行为入口：菜单项、面板行、右键项、快捷键、对话框确定按钮全部折到这里 */
  run(action: UiAction): void;
  /**
   * 4.5：用对象列表的一行代替在画布上点那个对象——用着工具时点清单里的圆，
   * 与在画布上点这个圆是同一件事（槽位判定同源）。返回 false = 当前工具不吃对象
   * （选择、点、抓手），调用方仍把这一行当「切换选择」。
   */
  useObject(id: number): boolean;
  /**
   * 文件 › 新建画板：换一份空白文档（与「打开另一份文件」同一条换纸路径），
   * 对象、页面、撤销栈与动画账都不保留。
   */
  newDocument(): void;
  /**
   * 一次显式保存真的写出去了：外壳据此把这份文档记进「最近」并清掉未保存草稿。
   * 打开与新建不走这里（它们本来就要换整份 `Document`）。
   */
  saved(name: string, bytes: Uint8Array): void;
  /**
   * 改文档的那条登记处（内部规范 第 6 章）。`actions.ts` 里每一处写操作都包在这一句里：
   * 前后快照由命令层拍，界面侧只负责说清「动了哪些格子」和「这一笔叫什么名字」。
   *
   * 撤销栈本身**不在接口上**：界面能问的只有「栈顶那一句是什么」与「走一格」，
   * 拿到栈就能往里 push 的话，`run` 不再是唯一入口这件事只剩口头承诺。
   */
  commit<R>(plan: EditPlan<R>, mutate: () => R): R;
  /**
   * 一次**页面**操作（第 207 行把「页面操作」明列进修改型操作）。
   * 与 `commit` 分开是因为两件事的快照不是同一份东西：那一头拍的是页内的格子，这一头拍的是页的清单
   * （`src/command/pages.ts`）。`run` 返回「这一步涉及哪一页」，撤销之后外壳跳到它（#105）。
   */
  commitPage(label: string, run: () => number): void;
  /**
   * 切到清单里第 `at` 页。刻意**不**走 `commitPage`：切页改的是「看着哪一页」，
   * 与缩放同类而不是与构造同类（#98 的那条界线），进栈会让「撤销刚才那一步」先撤掉五次翻页。
   */
  gotoPage(at: number): boolean;
  /** 撤销 / 重做一格。返回 null = 没有可走的了（栈跳过找不到页面的那格之后仍然为空） */
  undo(): HistoryStep | null;
  redo(): HistoryStep | null;
  /** 给「编辑 → 撤销 构造中点」那两句（第 6 章 `label` 的显示位）。空栈返回 null */
  undoLabel(): string | null;
  redoLabel(): string | null;
  /**
   * 会话内剪贴板（M5-C，#110）：读它、换它。它是**外壳持有的一格**而不是模块级单例——
   * 于是界面的假 host 能换成另一份而不用改代码。三个不是的规定都跟着这条：不进 `.gsb`、
   * 不进撤销栈（撤销剪切撤的是删除，不是把碎片倒回去）、切页与新建文档都不清。
   */
  fragment(): Fragment | null;
  setFragment(frag: Fragment | null): void;
  /**
   * 粘贴的落点（世界坐标）：画布上最后一次指针位置换算出来的那个点，从没进过画布就退回视图中心。
   * 由外壳算而不是由动作层猜——「指针现在在哪」是外壳的事（状态栏那句读的也是它，#95 同源）。
   */
  pastePoint(): Vec2;
  /**
   * 动画播放器（2.15，M5-D）。给出去是为了**读状态与发控制**，不是为了改文档：
   * 逐帧写驱动量走的是播放器内部的 `writeAnimValue`，一条 `commit` 都不过——那是禁止事项 3 的
   * 同一句话换了主语（「一次播放」代替「一次拖动」），而 2.15 的「动画不改变文件数据」要求
   * 界面上也找不到第二条写文档的路。#84 那条「界面只经 `run` 改文档」在这里没有被绕过：
   * `run({kind:'anim'})` 是唯一入口，播放器只是它操作的那台机器。
   */
  readonly anim: Animator;
  /** 面板与对象列表要读的那本账，从 `Page` 现取（外壳不另存一份对象状态） */
  panelInput(): PanelInput;
  /** 只换偏好并落盘：布局类动作走这条，不碰文档（4.2 的分离） */
  setPrefs(next: UiPrefs): void;
  /** 演示模式开关（隐藏菜单栏 / 面板 / 状态栏） */
  setPresentation(on: boolean): void;
  /**
   * 请求退出演示模式。有演示期间的改动就先弹「保存 / 不保存 / 取消」，没有则直接退出。
   * 所有退出入口（菜单、F5、Esc、白板上的按钮）都必须走这里，不能直接 `setPresentation(false)`。
   */
  requestExitPresentation(): void;
  /** 三选一的落点：保存 = 保留改动退出；不保存 = 回滚到进入演示时的检查点；取消 = 留在演示 */
  confirmExitPresentation(choice: 'save' | 'discard' | 'cancel'): void;
  /** 白板工具（编辑与演示共用）：画笔 / 橡皮 / 文字 / 选择 */
  setBoardMode(mode: 'select' | 'pen' | 'eraser' | 'text'): void;
  /** 打开就地文字 / 公式编辑器（不弹模态框）。`id` 省略 = 在 `point` 新建，给了 = 改那一条文本 */
  openTextDialog(point: Vec2, id?: number): void;
  /** 编辑器确定后的落点：新建或更新文本对象（坐标是世界坐标） */
  commitText(point: Vec2, text: string, id?: number, format?: TextFormat): void;
  /** 新手教学（首页「新手」板块与「帮助」菜单）：开始 / 结束。分步推进由教学卡片自己管 */
  startTutorial(): void;
  stopTutorial(): void;
  /** 状态栏提示行：尚未接入的动作走这条，而不是静默（4.3 的「出错要能继续工作」） */
  notice(text: string): void;
  /** 换工具。`toolId` 查不到时由实现决定退到哪里，界面层不猜 */
  setTool(toolId: string): void;
  /** 打开对话框（4.1 的「文档属性 / 对象属性 / 快捷键」那几步的落点） */
  openDialog(
    which: string,
    args?: { readonly ids?: readonly number[]; readonly point?: Vec2; readonly id?: number; readonly text?: string }
  ): void;
  /** 一次界面状态变化之后请求重画 + 面板同步 */
  refresh(): void;
  /** 写出侧的数据出口（M6）。见上面的 `ExportData`：只读，不含「打开」 */
  readonly exports: ExportData;
  /** 打开一份 `.gsb` 字节并重建整份文档（M6）。返回可报告的结果，不是静默替换 */
  openGsb(bytes: Uint8Array, name?: string): OpenResult;
}
