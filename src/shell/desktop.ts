/**
 * Electron 桌面桥（M6）。
 *
 * `desktop/preload.mjs` 用 `contextBridge` 把这几个方法挂到 `window.desktop`；普通浏览器里没有它，
 * 探测函数就返回 `null`。这一层只**声明形状与探测**，不 import electron、不引用它的类型——主项目因此
 * 不需要 electron 的 `.d.ts`，`tsconfig.web.json` 也不用为桌面壳改一行。这是 #86「换存储载体只改
 * 一个文件」那条边界的延伸：平台能力以一个小接口注入，界面代码不知道背后是谁。
 *
 * 「打开 `.gsb`」刻意不在这里：`<input type="file">` 在 Chromium 与 Electron 里都会弹系统文件对话框，
 * 共用同一个 DOM 入口比在 preload 里再实现一遍 `dialog.showOpenDialog` 少一份账。这里只收浏览器
 * 做不了或做不好的三件事：**写回指定路径**、**userData 下的偏好**、**打印成 PDF**（2.17）。
 */

export interface DesktopBridge {
  /** 原生保存对话框 → 写盘（`.gsb` / PNG / SVG / PDF 共用）；用户取消返回 false */
  saveFile(name: string, bytes: Uint8Array): Promise<boolean>;
  /** `userData/prefs.json` 的原文；不存在返回 null（坏值由 `parsePrefs` 在读入侧收口，与浏览器同一条） */
  loadPrefs(): string | null;
  /** 写 `userData/prefs.json`。写失败静默，不该让画布停止响应（#86） */
  savePrefs(raw: string): void;
  /** 2.17 的 PDF 导出：把当前窗口打印成 PDF 字节；取消或失败返回 null */
  printToPdf(): Promise<Uint8Array | null>;
  /** 原生菜单 → 页内动作（`new-document` / `open` / `save` / `undo` / `presentation` …） */
  onCommand?(cb: (command: string) => void): void;
  /**
   * 告诉桌面主进程「进入 / 退出演示」。主进程会另开一个全屏演示窗口到选定的显示器，
   * 编辑窗口留在原地继续编辑——这是浏览器做不到、也不需要知道的多显示器能力。
   */
  presentation?(on: boolean): void;
  /** 主进程通知演示窗口已开/关，并给出画面同步用的 BroadcastChannel 名 */
  onPresentationState?(cb: (state: { active: boolean; channel?: string }) => void): void;
  /** 演示窗口内退出（Esc / F5）；主进程只允许关闭真正的演示窗口 */
  closePresentation?(): void;
}

declare global {
  interface Window {
    readonly desktop?: DesktopBridge;
  }
}

/** 只在 DOM 侧调用。返回 null = 现在跑在普通浏览器里（或 node 测试里没有 window） */
export function desktopBridge(): DesktopBridge | null {
  return typeof window === 'undefined' ? null : window.desktop ?? null;
}
