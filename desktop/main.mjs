/**
 * Electron 主进程（M6 桌面壳）。
 *
 * 关键决定：**不引入构建器**。浏览器验收与桌面壳加载的是同一份字节——
 * 复用 `tools/devserver.mjs` 的转译器（Node 内置 `stripTypeScriptTypes` + 说明符改写），
 * 起一个只监听 127.0.0.1、端口随机的临时服务，`BrowserWindow.loadURL` 到它。
 * 于是桌面壳只是「多了一层能碰文件系统的壳」，源码、转译、UI 完全一致（#86 那条边界的延伸）。
 *
 * 桌面端专门优化的两块（不是浏览器套壳就能得到的）：
 *  - **原生菜单栏**：文件 / 编辑 / 显示 / 演示 / 窗口 / 帮助。菜单项不重抄功能，
 *    统一 `desktop:command` 发回页面，走同一套 `UiAction`；页面里的工具菜单照旧保留。
 *  - **多窗口 / 多显示器**：`文件 → 新建窗口` 每份文档一个窗口；`演示 → 演示显示器`
 *    指定投影目标。进入演示时**编辑窗口留在原显示器**，另开一个全屏窗口到目标显示器，
 *    两个窗口通过 BroadcastChannel 实时同步画布；退出时只关演示窗口。
 *    只有一块屏时演示窗口会盖住编辑窗口，Esc/F5 关闭后继续编辑。
 *
 * `window.desktop` 由 preload 注入，只补浏览器做不了或做不好的三件事（2.17）：
 * 原生保存对话框写盘、userData 下的 `prefs.json`、`printToPDF`，以及上面的菜单/演示通道。
 * 「打开」共用 `<input type="file">`——Chromium 自己弹原生对话框，不在主进程再实现一遍。
 *
 * `DSG_VERIFY=1` 时窗口不显示，加载完直接跑 `verify.mjs` 的冒烟断言再退出。
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, screen } from 'electron';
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

/** 所有窗口（多窗口）；第一个同时是验证脚本与命令回退的落点 */
const wins = new Set();
let firstWindow = null;
/** 演示窗口放在哪块屏；null = 「不是当前窗口所在的那块」（投影仪场景的默认值） */
let presentationDisplayId = null;
let appUrl = null;
let presentUrl = null;
/** 编辑窗口 id → 它打开的独立演示窗口 */
const mirrors = new Map();

const prefsPath = () => join(app.getPath('userData'), 'prefs.json');
/** 桌面自己的状态（窗口尺寸、上次选的演示显示器）；和页面偏好分开放，互不干扰 */
const statePath = () => join(app.getPath('userData'), 'desktop-state.json');
let desktopState = {};

function loadDesktopState() {
  try {
    const parsed = JSON.parse(readFileSync(statePath(), 'utf8'));
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function saveDesktopState() {
  try {
    mkdirSync(dirname(statePath()), { recursive: true });
    writeFileSync(statePath(), JSON.stringify(desktopState), 'utf8');
  } catch {
    /* 记不住位置不影响使用 */
  }
}

/** 保存的窗口矩形是否还落在某块显示器上（拔过屏就别硬搬回看不见的地方） */
function boundsVisible(bounds) {
  if (typeof bounds !== 'object' || bounds === null) return false;
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return (
      bounds.x < a.x + a.width &&
      bounds.x + bounds.width > a.x &&
      bounds.y < a.y + a.height &&
      bounds.y + bounds.height > a.y
    );
  });
}

/** 有焦点用焦点窗口；没有就退回第一个——原生菜单命令总得有个收件人 */
function targetWindow() {
  return BrowserWindow.getFocusedWindow() ?? firstWindow ?? [...wins][0] ?? null;
}

function sendCommand(command) {
  targetWindow()?.webContents.send('desktop:command', command);
}

/** 演示的目标显示器：用户选过就用它，否则优先「另一块屏」，只有一块屏时留在原地 */
function presentationDisplay(win) {
  const displays = screen.getAllDisplays();
  const picked = presentationDisplayId === null ? null : displays.find((d) => d.id === presentationDisplayId);
  if (picked !== undefined && picked !== null) return picked;
  const here = screen.getDisplayMatching(win.getBounds());
  return displays.find((d) => d.id !== here.id) ?? here;
}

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

/**
 * 另开一个演示窗口到目标显示器。编辑窗口不动，仍然可编辑；
 * 两边用 BroadcastChannel 同步当前画布的干净 SVG。
 */
async function openMirror(editor) {
  if (editor === null || editor.isDestroyed()) return;
  const existing = mirrors.get(editor.id);
  if (existing !== undefined) {
    if (!existing.win.isDestroyed()) {
      existing.win.show();
      existing.win.focus();
      editor.webContents.send('desktop:presentation-state', { active: true, channel: existing.channel });
    }
    return;
  }

  const display = presentationDisplay(editor);
  const channel = `dsg-present-${editor.id}-${Date.now().toString(36)}`;
  const area = display.workArea;
  const mirror = new BrowserWindow({
    x: area.x,
    y: area.y,
    width: area.width,
    height: area.height,
    frame: false,
    show: false,
    skipTaskbar: true,
    backgroundColor: '#000000',
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  mirror.setMenu(null);
  mirrors.set(editor.id, { win: mirror, channel });

  mirror.on('closed', () => {
    mirrors.delete(editor.id);
    if (!editor.isDestroyed()) {
      editor.webContents.send('desktop:presentation-state', { active: false });
    }
  });

  try {
    await mirror.loadURL(`${presentUrl}?channel=${encodeURIComponent(channel)}`);
  } catch {
    if (!mirror.isDestroyed()) mirror.close();
    return;
  }
  if (mirror.isDestroyed()) return;
  mirror.setBounds(area);
  if (!VERIFY) {
    mirror.setFullScreen(true);
    mirror.show();
  }
  editor.webContents.send('desktop:presentation-state', { active: true, channel });
}

function closeMirror(editor) {
  if (editor === null || editor.isDestroyed()) return;
  const one = mirrors.get(editor.id);
  mirrors.delete(editor.id);
  if (one !== undefined && !one.win.isDestroyed()) one.win.close();
  editor.webContents.send('desktop:presentation-state', { active: false });
}

ipcMain.on('desktop:presentation', (e, { on } = {}) => {
  const editor = BrowserWindow.fromWebContents(e.sender);
  if (editor === null) return;
  if (on === true) void openMirror(editor);
  else closeMirror(editor);
});

// 演示窗口里的 Esc/F5：只允许关闭真正的演示窗口，避免页面误关编辑窗口
ipcMain.on('desktop:presentation-close', (e) => {
  const sender = BrowserWindow.fromWebContents(e.sender);
  if (sender === null) return;
  for (const { win } of mirrors.values()) {
    if (win === sender) {
      sender.close();
      return;
    }
  }
});

ipcMain.handle('desktop:saveFile', async (e, { name, bytes }) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (VERIFY) {
    // 冒烟验证不能弹模态对话框；写进 userData 让 suite 核字节
    await writeFile(join(app.getPath('userData'), `verify-${name}`), Buffer.from(bytes));
    return true;
  }
  const options = { defaultPath: name };
  const r = win === null ? await dialog.showSaveDialog(options) : await dialog.showSaveDialog(win, options);
  if (r.canceled || r.filePath === undefined) return false;
  await writeFile(r.filePath, Buffer.from(bytes));
  return true;
});

ipcMain.handle('desktop:printToPdf', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (win === null) return null;
  try {
    const data = await win.webContents.printToPDF({ printBackground: true });
    return new Uint8Array(data);
  } catch {
    return null;
  }
});

/**
 * 原生菜单栏。刻意**不**把所有几何工具搬进来：工具菜单在页面里已经是数据驱动的一整张表，
 * 原生侧只放应用级命令（文件、编辑、视图、演示、窗口），两边各司其职。
 */
function buildMenu() {
  const displays = screen.getAllDisplays();
  const template = [
    ...(process.platform === 'darwin'
      ? [{ label: app.name, submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'quit' }] }]
      : []),
    {
      label: '文件',
      submenu: [
        { label: '新建窗口', accelerator: 'CmdOrCtrl+Shift+N', click: () => void createWindow() },
        { label: '新建文档', accelerator: 'CmdOrCtrl+N', click: () => sendCommand('new-document') },
        { type: 'separator' },
        { label: '打开…', accelerator: 'CmdOrCtrl+O', click: () => sendCommand('open') },
        { label: '保存…', accelerator: 'CmdOrCtrl+S', click: () => sendCommand('save') },
        { label: '导出 PNG…', click: () => sendCommand('export-png') },
        { type: 'separator' },
        { role: 'close', label: '关闭窗口' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        // 不注册 Ctrl+Z / Ctrl+Shift+Z：文本框里的原生撤销还要用它们，页面自己会处理画布撤销
        { label: '撤销（画布）', click: () => sendCommand('undo') },
        { label: '重做（画布）', click: () => sendCommand('redo') },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '显示',
      submenu: [
        { label: '实际大小', click: () => sendCommand('zoom-reset') },
        { label: '缩放到全图', click: () => sendCommand('zoom-fit') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' }
      ]
    },
    {
      label: '演示',
      submenu: [
        // F5 只在这里注册：Electron 的菜单加速键会先于页面收到按键，命令再经 IPC 回到页面
        { label: '进入 / 退出演示', accelerator: 'F5', click: () => sendCommand('presentation') },
        {
          label: '演示显示器',
          submenu: [
            {
              label: '自动（另一块屏）',
              type: 'radio',
              checked: presentationDisplayId === null,
              click: () => {
                presentationDisplayId = null;
                delete desktopState.presentationDisplayId;
                saveDesktopState();
                buildMenu();
              }
            },
            ...displays.map((d, i) => ({
              label: `显示器 ${i + 1} · ${d.bounds.width}×${d.bounds.height}`,
              type: 'radio',
              checked: presentationDisplayId === d.id,
              click: () => {
                presentationDisplayId = d.id;
                desktopState.presentationDisplayId = d.id;
                saveDesktopState();
                buildMenu();
              }
            }))
          ]
        }
      ]
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { type: 'separator' },
        { label: '新建窗口', click: () => void createWindow() }
      ]
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于几何画板',
          click: () => {
            const win = targetWindow();
            const options = { type: 'info', title: '关于', message: '几何画板（重制版）', detail: '桌面版：原生菜单、多窗口与多显示器演示。' };
            void (win === null ? dialog.showMessageBox(options) : dialog.showMessageBox(win, options));
          }
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** 新窗口加载同一份源码；每份文档一个窗口，互不影响 */
async function createWindow() {
  const remembered = boundsVisible(desktopState.bounds) ? desktopState.bounds : null;
  const win = new BrowserWindow({
    width: remembered?.width ?? 1200,
    height: remembered?.height ?? 800,
    x: remembered?.x,
    y: remembered?.y,
    show: !VERIFY,
    backgroundColor: '#1b1d21',
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  wins.add(win);
  if (firstWindow === null) firstWindow = win;
  let rememberTimer = null;
  const remember = () => {
    if (VERIFY || win.isDestroyed() || win.isFullScreen()) return;
    if (rememberTimer !== null) clearTimeout(rememberTimer);
    rememberTimer = setTimeout(() => {
      rememberTimer = null;
      if (win.isDestroyed()) return;
      desktopState.bounds = win.getBounds();
      saveDesktopState();
    }, 300);
  };
  win.on('moved', remember);
  win.on('resized', remember);
  win.on('closed', () => {
    wins.delete(win);
    const mirror = mirrors.get(win.id);
    if (mirror !== undefined) {
      mirrors.delete(win.id);
      if (!mirror.win.isDestroyed()) mirror.win.close();
    }
    if (firstWindow === win) firstWindow = null;
  });
  await win.loadURL(appUrl);
  return win;
}

async function main() {
  await app.whenReady();
  const server = await startServer(0, '127.0.0.1');
  appUrl = `http://127.0.0.1:${server.address().port}/web/index.html`;
  presentUrl = `http://127.0.0.1:${server.address().port}/web/present.html`;

  desktopState = loadDesktopState();
  presentationDisplayId = typeof desktopState.presentationDisplayId === 'number' ? desktopState.presentationDisplayId : null;
  buildMenu();
  // 插拔显示器后「演示显示器」子菜单要重新列；菜单是静态快照，只能重建
  screen.on('display-added', buildMenu);
  screen.on('display-removed', buildMenu);
  screen.on('display-metrics-changed', buildMenu);

  const win = await createWindow();

  if (VERIFY) {
    const { runVerifySuite } = await import('./verify.mjs');
    const ok = await runVerifySuite(win, { prefsPath: prefsPath(), userData: app.getPath('userData') });
    server.close();
    app.exit(ok ? 0 : 1);
  }
}

app.on('activate', () => {
  if (wins.size === 0 && appUrl !== null) void createWindow();
});

app.on('window-all-closed', () => {
  if (!VERIFY && process.platform !== 'darwin') app.quit();
});

void main();
