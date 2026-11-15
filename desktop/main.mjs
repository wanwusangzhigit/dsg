/**
 * Electron 主进程（M6 桌面壳）。
 *
 * 关键决定：**不引入构建器**。浏览器验收与桌面壳加载的是同一份字节——
 * 复用 `tools/devserver.mjs` 的转译器（Node 内置 `stripTypeScriptTypes` + 说明符改写），
 * 起一个只监听 127.0.0.1、端口随机的临时服务，`BrowserWindow.loadURL` 到它。
 * 于是桌面壳只是「多了一层能碰文件系统的壳」，源码、转译、UI 完全一致（#86 那条边界的延伸）。
 *
 * `window.desktop` 由 preload 注入，只补浏览器做不了或做不好的三件事（2.17）：
 * 原生保存对话框写盘、userData 下的 `prefs.json`、`printToPDF`。
 * 「打开」共用 `<input type="file">`——Chromium 自己弹原生对话框，不在主进程再实现一遍。
 *
 * `DSG_VERIFY=1` 时窗口不显示，加载完直接跑 `verify.mjs` 的冒烟断言再退出。
 */
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../tools/devserver.mjs';

const VERIFY = process.env.DSG_VERIFY === '1';
const PRELOAD = fileURLToPath(new URL('./preload.mjs', import.meta.url));

// root 下 Chromium 拒绝不带 `--no-sandbox` 启动，且这道闸在进程启动早期就查过了——
// 只能由启动命令传（`desktop/package.json` 的 scripts），在 main 里 appendSwitch 太晚。
// 生产打包、非 root 运行时应去掉这个开关，恢复默认沙箱。

let win = null;
const prefsPath = () => join(app.getPath('userData'), 'prefs.json');

/** prefs 的读写刻意同步：`prefs_store.ts` 的 `getItem` 是同步的，不该为它把整条启动链改成 async */
ipcMain.on('desktop:loadPrefs', (e) => {
  try {
    e.returnValue = readFileSync(prefsPath(), 'utf8');
  } catch {
    e.returnValue = null;
  }
});

ipcMain.on('desktop:savePrefs', (_e, raw) => {
  try {
    mkdirSync(dirname(prefsPath()), { recursive: true });
    writeFileSync(prefsPath(), raw, 'utf8');
  } catch {
    /* 写不进去只是下次启动退回默认布局，不是用户的错，也不该打断他正在画的东西（#86） */
  }
});

ipcMain.handle('desktop:saveFile', async (_e, { name, bytes }) => {
  if (VERIFY) {
    // 冒烟验证不能弹模态对话框；写进 userData 让 suite 核字节
    await writeFile(join(app.getPath('userData'), `verify-${name}`), Buffer.from(bytes));
    return true;
  }
  const r = await dialog.showSaveDialog(win, { defaultPath: name });
  if (r.canceled || r.filePath === undefined) return false;
  await writeFile(r.filePath, Buffer.from(bytes));
  return true;
});

ipcMain.handle('desktop:printToPdf', async () => {
  try {
    const data = await win.webContents.printToPDF({ printBackground: true });
    return new Uint8Array(data);
  } catch {
    return null;
  }
});

async function main() {
  await app.whenReady();
  const server = await startServer(0, '127.0.0.1');
  const port = server.address().port;

  win = new BrowserWindow({
    width: 1200,
    height: 800,
    show: !VERIFY,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  await win.loadURL(`http://127.0.0.1:${port}/web/index.html`);

  if (VERIFY) {
    const { runVerifySuite } = await import('./verify.mjs');
    const ok = await runVerifySuite(win, { prefsPath: prefsPath(), userData: app.getPath('userData') });
    server.close();
    app.exit(ok ? 0 : 1);
  }
}

app.on('window-all-closed', () => {
  if (!VERIFY) app.quit();
});

void main();
