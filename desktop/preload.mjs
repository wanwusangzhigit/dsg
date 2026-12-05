/**
 * Electron 的 preload（M6）。`contextIsolation: true` 下唯一允许碰 Node 的一层，
 * 用 `contextBridge` 暴露一个**很小的** `window.desktop`，界面代码因此不知道背后是 Electron。
 *
 * `loadPrefs` 必须同步（`prefs_store.ts` 的 `getItem` 是同步的），走 `sendSync` + 同步 fs；
 * 其余三件是异步的，走 `invoke`。字节用 `Uint8Array` 直接过结构化克隆，不自己编解码。
 */
import { contextBridge, ipcRenderer } from 'electron';

/**
 * 原生菜单 → 页面。回调保存在 preload 的隔离世界里，页面只拿到 `onCommand` 这个注册口。
 * 主进程发来的是短命令名（`open` / `save` / `undo` / `presentation` …），
 * 由 `src/shell/main.ts` 映射到与页面菜单同一套 `UiAction`。
 */
const commandListeners = new Set();
ipcRenderer.on('desktop:command', (_e, command) => {
  for (const cb of commandListeners) {
    try {
      cb(command);
    } catch {
      /* 单个菜单动作失败不该带崩整个壳 */
    }
  }
});

contextBridge.exposeInMainWorld('desktop', {
  saveFile: (name, bytes) => ipcRenderer.invoke('desktop:saveFile', { name, bytes }),
  loadPrefs: () => ipcRenderer.sendSync('desktop:loadPrefs'),
  savePrefs: (raw) => ipcRenderer.send('desktop:savePrefs', raw),
  printToPdf: () => ipcRenderer.invoke('desktop:printToPdf'),
  onCommand: (cb) => {
    commandListeners.add(cb);
  },
  /** 进入/退出演示：主进程另开一个全屏演示窗口，编辑窗口不动 */
  presentation: (on) => ipcRenderer.send('desktop:presentation', { on }),
  /** 演示窗口开/关状态 + 画面同步通道名 */
  onPresentationState: (cb) => {
    ipcRenderer.on('desktop:presentation-state', (_e, state) => {
      try {
        cb(state);
      } catch {
        /* 单个回调失败不该带崩窗口 */
      }
    });
  },
  closePresentation: () => ipcRenderer.send('desktop:presentation-close')
});
