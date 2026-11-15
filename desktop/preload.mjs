/**
 * Electron 的 preload（M6）。`contextIsolation: true` 下唯一允许碰 Node 的一层，
 * 用 `contextBridge` 暴露一个**很小的** `window.desktop`，界面代码因此不知道背后是 Electron。
 *
 * `loadPrefs` 必须同步（`prefs_store.ts` 的 `getItem` 是同步的），走 `sendSync` + 同步 fs；
 * 其余三件是异步的，走 `invoke`。字节用 `Uint8Array` 直接过结构化克隆，不自己编解码。
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('desktop', {
  saveFile: (name, bytes) => ipcRenderer.invoke('desktop:saveFile', { name, bytes }),
  loadPrefs: () => ipcRenderer.sendSync('desktop:loadPrefs'),
  savePrefs: (raw) => ipcRenderer.send('desktop:savePrefs', raw),
  printToPdf: () => ipcRenderer.invoke('desktop:printToPdf')
});
