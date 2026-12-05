/**
 * Electron 桌面壳的冒烟验收（M6）。由 `main.mjs` 在 `DSG_VERIFY=1` 时调用，跑在**主进程**里，
 * 通过 `win.webContents.executeJavaScript` 在 renderer 上下文断言——不连 CDP、不装 puppeteer，
 * 与 `tools/shot.mjs` 的「零依赖」是同一条纪律。
 *
 * 桌面壳能验的恰好是浏览器验收验不到的那几格：preload 有没有注入、原生保存有没有写盘、
 * userData 下的偏好有没有落、printToPDF 有没有真字节。几何与 UI 那 185 条仍归 `verify:web`。
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BrowserWindow, Menu, screen } from 'electron';

export async function runVerifySuite(win, paths) {
  const results = [];
  const check = (label, ok, extra = '') => {
    results.push({ label, ok });
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${results.length}. ${label}${ok ? '' : `  ← ${extra}`}`);
    return ok;
  };
  const js = (expr) => win.webContents.executeJavaScript(expr, true);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  const hasApp = await js('typeof window.__app === "object"');
  check('窗口加载了同一份 web/index.html：__app 已挂载', hasApp === true, String(hasApp));

  const hasDesktop = await js('typeof window.desktop === "object"');
  check('preload 在 contextIsolation 下注入了 window.desktop', hasDesktop === true, String(hasDesktop));

  /* 原生菜单栏：这是桌面壳存在的一半理由，浏览器里根本没有这一层 */
  const menu = Menu.getApplicationMenu();
  const labels = menu === null ? [] : menu.items.map((i) => i.label);
  check(
    '原生菜单栏是 文件/编辑/显示/演示/窗口/帮助 六栏（不是页面里那张 DOM 菜单）',
    ['文件', '编辑', '显示', '演示', '窗口', '帮助'].every((l) => labels.includes(l)),
    labels.join('、')
  );
  const present = menu?.items.find((i) => i.label === '演示');
  const presentItems = present?.submenu?.items ?? [];
  check(
    '演示菜单里有 F5 进入/退出演示与「演示显示器」单选（多显示器投放的入口）',
    presentItems.some((i) => i.accelerator === 'F5') && presentItems.some((i) => i.label === '演示显示器'),
    presentItems.map((i) => i.label ?? i.role).join('、')
  );
  const displayItems = presentItems.find((i) => i.label === '演示显示器')?.submenu?.items ?? [];
  const physicalItems = displayItems.filter((i) => i.label !== '自动（另一块屏）');
  check(
    `「演示显示器」列出当前 ${screen.getAllDisplays().length} 块显示器、自动项与至少一个选中项`,
    physicalItems.length === screen.getAllDisplays().length &&
      displayItems.some((i) => i.label === '自动（另一块屏）') &&
      displayItems.some((i) => i.checked === true),
    `${displayItems.length} 项`
  );

  /* 打开：在 renderer 里造一份当前文档的 .dsg 字节，塞进 file input，走完整的 change → openGsb 链 */
  const open = await js(`(async () => {
    __app.app.openDialog('open');
    const input = document.querySelector('#dialogs input[data-field="gsb-file"]');
    if (input === null) return { error: 'no input' };
    const before = __app.app.report();
    const bytes = __app.app.exports.gsb();
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'verify.dsg', { type: 'application/octet-stream' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 100 && __app.app.report().open === null; i++) await new Promise((r) => setTimeout(r, 20));
    const after = __app.app.report();
    return {
      before: { objects: before.objects.length, pages: before.page.count },
      open: after.open,
      after: { objects: after.objects.length, pages: after.page.count }
    };
  })()`);
  check(
    '打开 .dsg：read() → Document.fromGsb() 替换整份文档，对象数与页数不变',
    open.open?.ok === true && open.open.pages === open.before.pages && open.after.objects === open.before.objects,
    JSON.stringify(open)
  );

  /* 偏好：界面写一次偏好，主进程应能在 userData/prefs.json 里读到合法 JSON */
  await js(`(async () => { const { defaultPrefs } = await import('/src/ui/prefs.ts'); __app.app.setPrefs(defaultPrefs()); return true; })()`);
  await wait(300);
  let prefsOk = false;
  let prefsRaw = '';
  try {
    prefsRaw = await readFile(paths.prefsPath, 'utf8');
    prefsOk = JSON.parse(prefsRaw) !== null;
  } catch (e) {
    prefsRaw = String(e);
  }
  check('偏好落 userData/prefs.json 且是合法 JSON（prefs_store.ts 一行未改）', prefsOk, prefsRaw.slice(0, 140));

  /* PDF：Electron 的 printToPDF 真的产出 %PDF 字节 */
  const pdfHead = await js(`(async () => { const b = await window.desktop.printToPdf(); return b === null ? null : [b[0], b[1], b[2], b[3]]; })()`);
  check('printToPDF 产出 PDF 字节（%PDF 头）', JSON.stringify(pdfHead) === JSON.stringify([37, 80, 68, 70]), JSON.stringify(pdfHead));

  /* 保存：VERIFY 模式下不弹对话框，直接写 userData，核字节与当前文档一致 */
  const saved = await js(`(async () => { const b = __app.app.exports.gsb(); return { ok: await window.desktop.saveFile('smoke.dsg', b), size: b.length }; })()`);
  let savedOk = false;
  try {
    const disk = await readFile(join(paths.userData, 'verify-smoke.dsg'));
    savedOk = saved.ok === true && disk.length === saved.size && disk[0] === 0x47 && disk[1] === 0x53;
  } catch (e) {
    console.log('    读取保存文件失败：', String(e));
  }
  check('原生保存路径写出 .dsg 字节（GSKB 头，长度一致）', savedOk, JSON.stringify(saved));

  /* PDF 按钮只在 desktop 下出现（#97：没有的平台不摆一个点了不动的按钮） */
  const pdfBtn = await js(`(async () => { __app.app.openDialog('exportPng'); return document.querySelector('#dialogs [data-act="export-pdf"]') !== null; })()`);
  check('导出图片对话框里出现「导出 PDF」按钮（浏览器里不出现）', pdfBtn === true, String(pdfBtn));

  /* 多显示器演示：编辑窗口不搬家，另开一个 present.html 窗口并收到画布帧 */
  const editorBounds = win.getBounds();
  const presentation = await js(`(async () => {
    const states = [];
    window.desktop.onPresentationState((s) => states.push(s));
    window.desktop.presentation(true);
    for (let i = 0; i < 150 && !states.some((s) => s.active === true); i++) await new Promise((r) => setTimeout(r, 20));
    return states;
  })()`);
  const active = presentation.find((s) => s.active === true);
  const mirror = BrowserWindow.getAllWindows().find((w) => w.id !== win.id) ?? null;
  const mirrorUrl = mirror?.webContents.getURL() ?? '';
  check('演示走独立窗口：主窗口仍开着，另开了一个 present.html', mirror !== null && mirrorUrl.includes('/web/present.html'), mirrorUrl);
  check(
    '演示打开时编辑窗口保持原位置、没有全屏',
    !win.isFullScreen() && JSON.stringify(win.getBounds()) === JSON.stringify(editorBounds),
    `${JSON.stringify(win.getBounds())} vs ${JSON.stringify(editorBounds)}`
  );
  check('演示窗口拿到了 BroadcastChannel 同步通道', typeof active?.channel === 'string' && active.channel.startsWith('dsg-present-'), JSON.stringify(active));

  let frameReady = false;
  if (mirror !== null) {
    for (let i = 0; i < 100; i++) {
      const src = await mirror.webContents.executeJavaScript('document.getElementById("frame")?.src ?? ""', true);
      if (typeof src === 'string' && src.startsWith('blob:')) {
        frameReady = true;
        break;
      }
      await wait(30);
    }
  }
  check('演示窗口收到编辑窗口发来的实时画布帧', frameReady, mirrorUrl);

  const firstSrc = mirror === null ? '' : await mirror.webContents.executeJavaScript('document.getElementById("frame")?.src ?? ""', true);
  await js(`(() => {
    __app.app.page.add({ type: 1, value: { x: 0.6, y: 0.4 } });
    __app.app.refresh();
    __app.app.render();
    return true;
  })()`);
  let liveUpdated = false;
  if (mirror !== null) {
    for (let i = 0; i < 100; i++) {
      const src = await mirror.webContents.executeJavaScript('document.getElementById("frame")?.src ?? ""', true);
      if (typeof src === 'string' && src.startsWith('blob:') && src !== firstSrc) {
        liveUpdated = true;
        break;
      }
      await wait(40);
    }
  }
  check('编辑窗口继续作图时，演示窗口实时跟着更新', liveUpdated, firstSrc);

  const closed = await js(`(async () => {
    const states = [];
    window.desktop.onPresentationState((s) => states.push(s));
    window.desktop.presentation(false);
    for (let i = 0; i < 100 && !states.some((s) => s.active === false); i++) await new Promise((r) => setTimeout(r, 20));
    return states;
  })()`);
  check('退出演示只关闭演示窗口', BrowserWindow.getAllWindows().length === 1 && closed.some((s) => s.active === false), JSON.stringify(closed));

  await js('window.desktop.presentation(true); true');
  let escMirror = null;
  for (let i = 0; i < 100; i++) {
    escMirror = BrowserWindow.getAllWindows().find((w) => w.id !== win.id) ?? null;
    if (escMirror !== null) break;
    await wait(30);
  }
  if (escMirror !== null) await escMirror.webContents.executeJavaScript('window.desktop.closePresentation(); true', true);
  for (let i = 0; i < 100 && BrowserWindow.getAllWindows().length > 1; i++) await wait(30);
  check('演示窗口里的 Esc / F5 只关闭自己，编辑窗口保留', BrowserWindow.getAllWindows().length === 1, String(BrowserWindow.getAllWindows().length));

  const errors = await js('window.__errors ?? []');
  check('这一整段没有一个未捕获错误', Array.isArray(errors) && errors.length === 0, JSON.stringify(errors));

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} 条通过`);
  return failed === 0;
}
