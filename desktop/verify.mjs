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
import { Menu, screen } from 'electron';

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
  check(
    `「演示显示器」列出当前 ${screen.getAllDisplays().length} 块显示器且至少选了一块`,
    displayItems.length === screen.getAllDisplays().length && displayItems.some((i) => i.checked === true),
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

  const errors = await js('window.__errors ?? []');
  check('这一整段没有一个未捕获错误', Array.isArray(errors) && errors.length === 0, JSON.stringify(errors));

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} 条通过`);
  return failed === 0;
}
