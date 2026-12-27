/**
 * 真实浏览器验收（M4-F）：起 headless Chrome，跑第 11 节的验收 1 与验收 2，截图 + 断言。
 *
 * 这一步是 M4-F 的全部理由：900 条 vitest 断言跑在 node 里，证明不了
 * 「DOM 事件真的接上了」「像素真的画出来了」「measureText 真的量到了宽度」。
 * 这里没有 vitest，也没有 puppeteer——依赖只有 typescript 与 vitest（第 13 节的离线要求），
 * 所以直接用 CDP：Chrome 的 `--remote-debugging-port=0` 把实际端口写进 DevToolsActivePort，
 * 之后所有通信走 Node 自带的 WebSocket。
 *
 * 断言读的是页内 `__app.report()`（文档状态），截图读的是 PNG（人眼看）。两件事都要：
 * 状态对了不代表画面对了，画面对了不代表状态对了。
 *
 * 用法：`node tools/devserver.mjs &` 然后 `node tools/shot.mjs`（或 `npm run verify:web`）。
 */

import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome';
const PORT = Number(process.env.PORT ?? 5173);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.env.SHOT_DIR ?? '/tmp/dsg-shots';

/** `ObjType` 里这几段用到的编号（3.5：枚举值就是 .gsb 的 type 字段） */
const FREE_POINT = 0x0001;
const POINT_ON_PATH = 0x0002;
const MIDPOINT = 0x0004;
const SEGMENT = 0x0010;
const MEASURE_LENGTH = 0x0070;
const PARAMETER = 0x0081;
/** M5-E2 的两类聚合几何（构造参数行与迭代表） */
const LOCUS = 0x0060;
const ITERATION = 0x00c0;
/** M6 补号的弓形内部（2.3 / 第 7.4 节） */
const BOW_INTERIOR = 0x0054;

const results = [];

async function main() {
  await mkdir(OUT, { recursive: true });
  const profile = await mkdtemp(join(tmpdir(), 'dsg-chrome-'));
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--window-size=1000,700',
      `--user-data-dir=${profile}`,
      '--remote-debugging-port=0',
      'about:blank'
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  let stderr = '';
  chrome.stderr.on('data', (b) => {
    stderr += b.toString();
  });
  try {
    const port = await readPort(profile);
    const ws = await connect(port);
    const cdp = new Cdp(ws);
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    // headless=new 会把窗口外框也算进 --window-size，内容区只剩 ~562px 高；
    // 固定成 1000×700 的内容视口，下面的画布坐标才与旧环境一致
    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1000, height: 700, deviceScaleFactor: 1, mobile: false },
      sessionId
    );

    await navigate(cdp, sessionId, `${BASE}/web/index.html`);
    await checkWelcomeStart(cdp, sessionId);
    await checkMedial(cdp, sessionId);
    await checkCircles(cdp, sessionId);
    await checkUi(cdp, sessionId);
    await checkHistory(cdp, sessionId);
    await checkPages(cdp, sessionId);
    await checkClipboard(cdp, sessionId);
    await checkAnimation(cdp, sessionId);
    await checkParameter(cdp, sessionId);
    await checkM5E2(cdp, sessionId);
    await checkM6Export(cdp, sessionId);
    await checkM6Open(cdp, sessionId);
    await checkTriangle(cdp, sessionId);
    await checkAdvanced(cdp, sessionId);
    await checkM8b(cdp, sessionId);
    await checkCutAngle(cdp, sessionId);
    await checkDivide(cdp, sessionId);
    await checkCrossingClick(cdp, sessionId);
    await checkToolGroups(cdp, sessionId);
    await checkPresentation(cdp, sessionId);
    await checkTextMathDialog(cdp, sessionId);
    await checkTutorial(cdp, sessionId);
    await checkWelcomeDraft(cdp, sessionId);
    await checkProblemTangent(cdp, sessionId);
    await verifyExamples(cdp, sessionId);
    await verifyLocus(cdp, sessionId);
    await verifyObjectList(cdp, sessionId);
    await verifyDrawApi(cdp, sessionId);
    await verifyNewDocument(cdp, sessionId);

    // 页面报错必须浮出来：白屏也能截出一张全黑的图，只比对像素是查不出「模块根本没跑起来」的
    const consoleErrors = await evaluate(cdp, sessionId, 'window.__errors ?? []').catch(() => []);
    check('页内没有未捕获错误', consoleErrors.length === 0, JSON.stringify(consoleErrors));

    ws.close();
  } catch (err) {
    console.error('Chrome stderr 尾部：\n', stderr.slice(-2000));
    throw err;
  } finally {
    // 清理要等 Chrome 真的退出：它还在往 profile 里写时 `rm -r` 会撞 ENOTEMPTY
    chrome.kill('SIGTERM');
    await new Promise((resolve) => {
      if (chrome.exitCode !== null) resolve();
      else chrome.once('exit', resolve);
      setTimeout(resolve, 3000);
    });
    await removeProfile(profile);
  }
  summarize();
}

/* ------------------------------------------------------------------ 验收 1 */

/**
 * 验收 1：拖动顶点 A，三个中点各走 A 位移的一半。
 * 「实时跟随」在这里是可数的：每一步都过真实 pointer 事件，位移比例必须精确到 1/2。
 */
async function checkMedial(cdp, sessionId) {
  const before = await evaluate(cdp, sessionId, '__app.scenario("medial", 0)');
  await shoot(cdp, sessionId, 'medial-0-initial');
  const after = await evaluate(cdp, sessionId, '__app.scenario("medial", 1)');
  await shoot(cdp, sessionId, 'medial-1-after-drag');

  check('装配出 13 个对象（3 点 + 3 边 + 3 中点 + 中位三角形 + 度量）', before.objects.length === 13, `${before.objects.length}`);
  // A 从 (0,0) 拖到 (2,3)。#7 是 AB 的中点、#9 是 CA 的中点：两条与 A 相邻的边，中点各走位移的一半。
  const half = { x: 1, y: 1.5 };
  for (const id of [7, 9]) {
    const b = pointOf(before, id);
    const a = pointOf(after, id);
    const moved = { x: a.x - b.x, y: a.y - b.y };
    check(
      `#${id} 走了 A 位移的一半（${json(b)} → ${json(a)}，实测 ${json(moved)}）`,
      Math.abs(moved.x - half.x) < 1e-9 && Math.abs(moved.y - half.y) < 1e-9,
      ''
    );
  }
  // #8 是 BC 的中点：A 不在 BC 上，它一动都不该动。这条断言测的是依赖图**没有过度传播**
  const n = { before: pointOf(before, 8), after: pointOf(after, 8) };
  check(
    `#8（BC 中点）与 A 无关，一动不动（${json(n.before)} → ${json(n.after)}）`,
    Math.abs(n.after.x - n.before.x) < 1e-12 && Math.abs(n.after.y - n.before.y) < 1e-12,
    ''
  );
  const vertex = pointOf(after, 1);
  check('顶点 A 落在拖放点 (2,3)', Math.abs(vertex.x - 2) < 1e-9 && Math.abs(vertex.y - 3) < 1e-9, JSON.stringify(vertex));
  check('拖动后没有对象降级', after.objects.every((o) => o.state === 'valid'), states(after));
  check(
    '度量对象还在（值随拖动更新要重画文本）',
    after.objects.some((o) => o.type === MEASURE_LENGTH && o.geometry !== null),
    'MEASURE_LENGTH'
  );
  check('外壳没有报告失败原因', after.error === null, String(after.error));
  check('拖动是选择工具做的（不是脚本直接改 params）', after.tool === 'select', after.tool);

  // 截图上「看不见网格」有两种原因：开关没开、或者开了却没画。图层计数把两者分开
  const layers = after.layers;
  check('网格与坐标轴真的进了显示列表（不只是 PAGE bit 置了）', (layers.grid ?? 0) > 0 && (layers.axes ?? 0) > 0, json(layers));
  check('标签与度量文本分属两层（7.2 的图层序在浏览器里也成立）', (layers.label ?? 0) >= 6 && (layers.measure ?? 0) >= 1, json(layers));
  check('几何线在 line 层、点与手柄在 point 层', (layers.line ?? 0) >= 6 && (layers.point ?? 0) >= 6, json(layers));
}

/* ------------------------------------------------------------------ 验收 2 */

/**
 * 验收 2：两圆相离 → 交点降级为 invalid → 继续拉开（位置必须不再变）→ 拖回原位 → 逐位恢复。
 *
 * 拖动是 2.12 的整组拖动（圆心 + 半径点一起走），所以半径全程是 3：
 * 只拖圆心的话半径会跟着变，那测的就不是「相离」而是「圆自己缩小了」。
 */
async function checkCircles(cdp, sessionId) {
  const before = await evaluate(cdp, sessionId, '__app.scenario("circles", 0)');
  await shoot(cdp, sessionId, 'circles-0-crossing');
  const broken = await evaluate(cdp, sessionId, '__app.scenario("circles", 1)');
  await shoot(cdp, sessionId, 'circles-1-separated');
  const further = await evaluate(cdp, sessionId, '__app.scenario("circles", 2)');
  await shoot(cdp, sessionId, 'circles-2-further');
  const fixed = await evaluate(cdp, sessionId, '__app.scenario("circles", 3)');
  await shoot(cdp, sessionId, 'circles-3-restored');

  const inter = [7, 8];
  // 2.12 的组拖必须一路保持整组：按下已选中的成员如果把选择塌成一个，第二次拖动就只拖走圆心、半径当场被改坏
  for (const [n, rep] of [[1, broken], [2, further], [3, fixed]]) {
    check(`第 ${n} 步之后选择集仍是圆心和半径点两个（整组拖动没塌）`, json(rep.selection) === json([4, 5]), json(rep.selection));
  }
  const geomOf = (rep, id) => json(objOf(rep, id).geometry);
  const geomBefore = inter.map((id) => geomOf(before, id));
  check('降级前两个交点都有几何', geomBefore.every((g) => g !== 'null'), geomBefore.join(' | '));
  check('整组拖动后第二个圆的半径还是 3（说明半径点真的跟着走了）', radiusOf(broken, 6) === 3, `${radiusOf(broken, 6)}`);
  check('整组拖动后圆心从 (4,0) 到了 (12,0)', json(pointOf(broken, 4)) === json({ x: 12, y: 0 }), json(pointOf(broken, 4)));

  check('相离后两个交点 state 都是 invalid', inter.every((id) => objOf(broken, id).state === 'invalid'), states(broken));
  // 3.3：降级**不是**清空。几何冻结在最后一次的有效值上——置空会让对象凭空消失，恢复也无从对齐
  check('降级后几何不是 null（冻结在最后一次有效值）', inter.every((id) => objOf(broken, id).geometry !== null), '');
  check('降级后不能当下一个构造的输入（isUsableInput 转 false）', inter.every((id) => objOf(broken, id).usable === false), '');
  check('降级的交点仍进命中表：它被淡画在原地、看得见就该点得着', inter.every((id) => broken.targets.includes(id)), json(broken.targets));
  check('降级的那两个点仍在 point 层里被画出来（淡画 ≠ 不画）', broken.layers.point >= fixed.layers.point && broken.layers.point >= 6, json(broken.layers));
  check('两圆本身仍然有效可点', broken.targets.includes(3) && broken.targets.includes(6), json(broken.targets));

  // 「冻结」的可观察形式：再拉开一截，降级对象的位置一个字节都不许动
  const stillFrozen = inter.every((id) => geomOf(further, id) === geomOf(broken, id));
  check('继续拖动时降级对象的位置不再重算（这就是「冻结」）', stillFrozen, `${geomOf(broken, 7)} → ${geomOf(further, 7)}`);
  check('继续拖动后两圆确实更远了', radiusOf(further, 6) === 3 && json(pointOf(further, 4)) === json({ x: 16, y: 0 }), circleDump(further));

  const geomAfter = inter.map((id) => geomOf(fixed, id));
  check('拖回后逐位恢复', geomAfter.join('|') === geomBefore.join('|'), `${geomBefore.join(' | ')} → ${geomAfter.join(' | ')}`);
  check('拖回后 state 回到 valid', inter.every((id) => objOf(fixed, id).state === 'valid'), `${states(fixed)} ｜ ${circleDump(fixed)}`);
  check('拖回后重新可作输入', inter.every((id) => objOf(fixed, id).usable === true), '');
}

/* ------------------------------------------------------------ 界面验收（第 4 章） */

/**
 * M4-G-3：面板、对话框、右键菜单、演示模式、布局持久化在真浏览器里过一遍。
 *
 * 为什么用 CDP 的 `Input.dispatchMouseEvent` 而不是页内 `el.click()`：后者只派发一个合成 click，
 * 跳过 hover、跳过 `pointerdown` 的全局收起、跳过焦点与光标那一串——而 4.1/4.3 说的恰恰是这些。
 * 「面板真的画出来了」在 vitest 里只能查到 DOM 结构，这里查的是**那点一下到底有没有生效**。
 */
async function checkUi(cdp, sessionId) {
  // 中位三角形那一页：13 个对象，有可选中也可隐藏的点
  await evaluate(cdp, sessionId, '__app.scenario("medial", 0)');
  await shoot(cdp, sessionId, 'ui-0-initial');

  const zones = await layout(cdp, sessionId);
  check(
    '区带：9 个菜单 / 10 个工具图标 / 1 个工具文件夹 / 1 个页面标签 / 1 条状态栏 / 右侧颜色与属性栏有行',
    zones.menus === 9 && zones.tools === 10 && zones.folder === 1 && zones.tabs === 1 && zones.strip === 1 && zones.propsRows > 0,
    json(zones)
  );
  check(
    `右栏下部列出全部 13 个已画出的对象（${zones.objectsRows} 行，${zones.objectsW}px 宽）`,
    zones.objectsRows === 13 && zones.objectsW === zones.propsW,
    json(zones)
  );
  check(
    `对象列表贴在画布底边（列表底部 ${zones.objectsBottom} / 画布底部 ${zones.stageBottom}），右栏上下两块不留空槽`,
    Math.abs(zones.objectsBottom - zones.stageBottom) <= 1,
    json(zones)
  );
  check(
    `画布占满工具条与右栏之间的整行（stage ${zones.stageW} px ｜ 右栏 ${zones.propsW} px ｜ 窗口 ${zones.winW} px）`,
    zones.stageW >= zones.winW - zones.propsW - 50 && zones.stageW <= zones.winW - zones.propsW,
    json(zones)
  );

  /* ------------------------------------------------------- 工具文件夹（截图式侧栏） */

  await clickSel(cdp, sessionId, '#palette .tool-folder');
  const folder = await evaluate(
    cdp,
    sessionId,
    `(() => ({
      heads: document.querySelectorAll('#pop .pop-group-head').length,
      items: document.querySelectorAll('#pop .pop-item').length,
      labels: [...document.querySelectorAll('#pop .pop-item .pop-label')].map((s) => s.textContent),
      open: !document.getElementById('pop').hidden
    }))()`
  );
  check(
    `工具文件夹第一层是 14 个组菜单项（没有标题+长列表，${folder.items} 项）`,
    folder.open && folder.heads === 0 && folder.items === 14 && ['线工具', '圆工具', '三角形的心', '度量', '变换'].every((t) => folder.labels.includes(t)),
    json(folder)
  );
  await clickByText(cdp, sessionId, '#pop', '三角形的心');
  const submenu = await evaluate(cdp, sessionId, `(() => ({
    back: document.querySelectorAll('#pop .pop-back').length,
    items: [...document.querySelectorAll('#pop .pop-item .pop-label')].map((s) => s.textContent)
  }))()`);
  check(
    '点组进入第三级菜单：该组 11 条工具 + 返回上一层（不是展开一段列表）',
    submenu.back === 1 && submenu.items.length === 11 && submenu.items.some((t) => t.startsWith('陪位点')),
    json(submenu)
  );
  await clickByText(cdp, sessionId, '#pop', '陪位点');
  const switched = await ui(cdp, sessionId);
  check(
    '从工具文件夹里点深层工具真的切过去了（不止「菜单里看得到」）',
    switched.tool === 'symmedian-point' && (await evaluate(cdp, sessionId, 'document.getElementById("pop").hidden')) === true,
    json({ tool: switched.tool })
  );
  await pressKey(cdp, sessionId, 'v', 'KeyV');

  /* --------------------------------------------------- 右侧颜色与属性栏 + 对象属性对话框 */

  const a = await evaluate(cdp, sessionId, '__app.app.clientOfWorld({x:0,y:0})');
  await clickAt(cdp, sessionId, a.x, a.y);
  const picked = await ui(cdp, sessionId);
  check(`真鼠标点中顶点 A（世界 (0,0) → 客户端 ${json([Math.round(a.x), Math.round(a.y)])}），选择集变成 [1]`, json(picked.selection) === '[1]', json(picked.selection));
  check(
    '右侧颜色与属性栏跟着选择集换成 #1 的常规与样式（含描边色、点样式等颜色行）',
    (await has(cdp, sessionId, '#props .row[data-row="name-1"]')) &&
      (await has(cdp, sessionId, '#props .row[data-row="visible-1"]')) &&
      (await has(cdp, sessionId, '#props .row-color[data-row="stroke-1"]')),
    JSON.stringify(picked.ui)
  );

  await clickSel(cdp, sessionId, '#menubar button[data-menu="edit"]');
  await clickByText(cdp, sessionId, '#pop', '对象属性…');
  check('编辑 › 对象属性… 打开对话框（右栏之外的深窄窗口备用入口）', (await ui(cdp, sessionId)).ui.dialog === 'objectProperties', String((await ui(cdp, sessionId)).ui.dialog));
  check(
    '对象属性对话框给出 visible-1 / locked-1 两行',
    (await has(cdp, sessionId, '#dialogs .row[data-row="visible-1"]')) && (await has(cdp, sessionId, '#dialogs .row[data-row="locked-1"]')),
    ''
  );

  await clickSel(cdp, sessionId, '#dialogs .row[data-row="visible-1"] input');
  const hidden = await ui(cdp, sessionId);
  check('在对象属性里点「可见」那一下真的写进了文档（#1 visible=false）', objOf(hidden, 1).visible === false, json(objOf(hidden, 1)));
  check('隐藏的点退出显示列表（point 层少一笔，不是只改了个位）', hidden.layers.point < picked.layers.point, json(picked.layers) + ' → ' + json(hidden.layers));
  check('右栏对象列表里那一行仍在，只是标成已隐藏（清单是隐藏对象的退路）', await has(cdp, sessionId, '#objects .obj-row[data-obj="1"].off'), '');

  // 隐藏会把它移出选择集（3.3 的同一套判据），对话框因此回到「没有选中对象」
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  await clickSel(cdp, sessionId, '#menubar button[data-menu="display"]');
  // 显示菜单已按语义分组，「显示隐藏对象」住在「对象显示」子菜单里
  await clickByText(cdp, sessionId, '#pop', '对象显示');
  await clickByText(cdp, sessionId, '#pop', '显示隐藏对象');
  const shown = await ui(cdp, sessionId);
  check('显示 › 显示隐藏对象 在没有选择时把隐藏对象召回来（菜单退路）', objOf(shown, 1).visible === true && shown.layers.point === picked.layers.point, json(shown.layers));

  // 对象列表的两只按钮：眼睛管可见，锁管锁定。隐藏后那一行不消失，再点一下就回来
  await clickSel(cdp, sessionId, '#objects .obj-row[data-obj="1"] .obj-eye');
  const listedHidden = await ui(cdp, sessionId);
  check(
    '对象列表的眼睛按钮把 #1 隐藏（文档位与图层同时变）',
    objOf(listedHidden, 1).visible === false && listedHidden.ui.objectsHidden === 1,
    json({ visible: objOf(listedHidden, 1).visible, ui: listedHidden.ui })
  );
  await clickSel(cdp, sessionId, '#objects .obj-row[data-obj="1"] .obj-eye');
  const listedShown = await ui(cdp, sessionId);
  check(
    '再点一下眼睛就把它召回来（隐藏对象不必在画布上瞎摸）',
    objOf(listedShown, 1).visible === true && listedShown.layers.point === picked.layers.point && listedShown.ui.objectsHidden === 0,
    json({ visible: objOf(listedShown, 1).visible, hidden: listedShown.ui.objectsHidden })
  );

  // 点行 = 选中（清单与选择集同一本账）；Shift 点 = 加选
  await clickSel(cdp, sessionId, '#objects .obj-row[data-obj="3"]');
  const listedPick = await ui(cdp, sessionId);
  check('点对象列表的一行就把那个对象选上', json(listedPick.selection) === '[3]', json(listedPick.selection));
  await clickSel(cdp, sessionId, '#objects .obj-row[data-obj="5"]', 'left', MOD.shift);
  const listedAdd = await ui(cdp, sessionId);
  check('Shift 点第二行是加选而不是替换', json(listedAdd.selection) === '[3,5]', json(listedAdd.selection));
  await evaluate(cdp, sessionId, '__app.app.run({kind:"selection",op:"none"})');

  /* ------------------------------------- 4.2 的重置退路：先藏一条区带，再用菜单还原 */

  await clickSel(cdp, sessionId, '#menubar button[data-menu="file"]');
  await clickByText(cdp, sessionId, '#pop', '偏好设置');
  await clickSel(cdp, sessionId, '#dialogs .row[data-row="pref:chrome:statusbar"] input');
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  await settle(cdp, sessionId);
  const hiddenBand = await layout(cdp, sessionId);
  check('偏好设置里的「状态栏」关掉之后整条收起', hiddenBand.stripHidden === true, json(hiddenBand));

  await clickSel(cdp, sessionId, '#menubar button[data-menu="display"]');
  // 菜单自己得整个落在视口里：这一支比窗口还高，不夹一下底部那几项就画在屏幕外，
  // 「菜单项够不着」在那台机器上就成了假话（视口高度属运行环境，脚本里也不写死，量给你看）
  const popFit = await evaluate(
    cdp,
    sessionId,
    `(() => { const r = document.getElementById('pop').getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), vh: window.innerHeight, scrollable: document.getElementById('pop').scrollHeight > document.getElementById('pop').clientHeight }; })()`
  );
  check(
    `浮层收进视口：「显示」菜单 ${popFit.bottom - popFit.top} px 落在 ${popFit.vh} px 高的窗口里${popFit.scrollable ? '（底部项靠滚动）' : ''}`,
    popFit.top >= 0 && popFit.bottom <= popFit.vh,
    json(popFit)
  );
  await clickByText(cdp, sessionId, '#pop', '重置界面布局');
  await settle(cdp, sessionId);
  const reset = await layout(cdp, sessionId);
  // 提示语是「这条动作真的落地了」的直接证据：宽度没变时分不清是路径断了还是布局没反应
  const resetNotice = String((await ui(cdp, sessionId)).notice);
  check(
    '显示 › 重置界面布局 菜单可达，且真的把藏起来的状态栏召回来了（4.2 的退路）',
    !reset.stripHidden && resetNotice.includes('布局已重置'),
    json({ stripHidden: reset.stripHidden, notice: resetNotice })
  );

  /* --------------------------------------------- 4.2 的区带开关：关掉不留空槽，也不许把自己关死 */

  const band = await layout(cdp, sessionId);
  await clickSel(cdp, sessionId, '#menubar button[data-menu="file"]');
  await clickByText(cdp, sessionId, '#pop', '偏好设置');
  await clickSel(cdp, sessionId, '#dialogs .row[data-row="pref:chrome:statusbar"] input');
  await clickSel(cdp, sessionId, '#dialogs .row[data-row="pref:chrome:menubar"] input');
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  await settle(cdp, sessionId);
  const off = await layout(cdp, sessionId);
  check(
    `关掉状态栏与菜单栏：整条收起、画布真的补回那一段高（${band.stageH} → ${off.stageH} px），底部不留空槽`,
    off.stripHidden && off.menubarHidden && off.stageH >= band.stageH + 40 && off.stageBottom <= off.winH,
    json({ h: [band.stageH, off.stageH], bottom: [band.stageBottom, off.stageBottom], winH: off.winH })
  );
  check('菜单栏没了的时候工具条露出齿轮：偏好设置与重置布局都住在菜单栏里，没有它就成了关得掉、回不来', off.gearShown === true, json({ gear: off.gearShown }));

  // 齿轮 → 偏好设置 → 把两条勾回来。这一步验的是「退路真的通」，不是「CSS 里有个齿轮」
  await clickSel(cdp, sessionId, '#palette .rail-prefs');
  await clickSel(cdp, sessionId, '#dialogs .row[data-row="pref:chrome:statusbar"] input');
  await clickSel(cdp, sessionId, '#dialogs .row[data-row="pref:chrome:menubar"] input');
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  await settle(cdp, sessionId);
  const back = await layout(cdp, sessionId);
  check(
    '从齿轮进偏好设置，两条区带都勾得回来（回到原尺寸，齿轮也随之收掉）',
    !back.stripHidden && !back.menubarHidden && back.gearShown === false && back.stageH === band.stageH,
    json({ h: [band.stageH, back.stageH], gear: back.gearShown })
  );

  /* ----------------------------------------------------------- 对话框（卡片是模型的投影） */

  await evaluate(cdp, sessionId, '__app.scenario("medial", 0)');
  await clickSel(cdp, sessionId, '#menubar button[data-menu="edit"]');
  await clickByText(cdp, sessionId, '#pop', '文档属性…');
  const card = await ui(cdp, sessionId);
  check('从「编辑 › 文档属性…」真开出对话框（dialog=documentOptions）', card.ui.dialog === 'documentOptions', String(card.ui.dialog));
  check('遮罩层此时不 hidden（空遮罩若可见会吃掉整块画布，反过来它得跟着卡片走）', (await evaluate(cdp, sessionId, 'document.getElementById("dialogs").hidden')) === false, '');
  const cardRows = await evaluate(cdp, sessionId, 'document.querySelectorAll("#dialogs .row").length');
  check(`对话框里的表单是真的画出来了（${cardRows} 行）`, cardRows >= 5, `${cardRows}`);
  await shoot(cdp, sessionId, 'ui-2-dialog');
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  check('Esc 关掉对话框并把遮罩收起来（焦点与点击都交还画布）', (await ui(cdp, sessionId)).ui.dialog === null && (await evaluate(cdp, sessionId, 'document.getElementById("dialogs").hidden')) === true, '');

  /* ----------------------------------------------------- 4.3 的右键菜单（长按折成同一处） */

  const c = await evaluate(cdp, sessionId, '__app.app.clientOfWorld({x:2,y:4})');
  await clickAt(cdp, sessionId, c.x, c.y, 'right');
  const pop = await evaluate(cdp, sessionId, '({ open: !document.getElementById("pop").hidden, items: document.querySelectorAll("#pop button").length })');
  check(`右击一个点：弹出上下文菜单（${pop.items} 项）并把那个点选上`, pop.open && pop.items >= 3 && json((await ui(cdp, sessionId)).selection) === '[3]', json(pop));
  await shoot(cdp, sessionId, 'ui-3-context-menu');
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  check('Esc 收起浮层（三段退路的第一段）', (await evaluate(cdp, sessionId, 'document.getElementById("pop").hidden')) === true, '');

  /* ----------------------------------------------------------------- 4.4 的动效时长 */

  const motion = await evaluate(
    cdp,
    sessionId,
    '({ root: getComputedStyle(document.getElementById("app")).transitionProperty, ms: getComputedStyle(document.documentElement).getPropertyValue("--motion").trim() })'
  );
  check('区带收放有 150–200ms 的过渡（4.4 的「克制」写成 CSS 变量，不在 JS 里第二遍）', motion.ms === '180ms' && motion.root.includes('grid-template-rows'), json(motion));

  /* --------------------------------------------------------------- 演示模式（4.1 第 10 项） */

  await pressKey(cdp, sessionId, 'F5', 'F5');
  await settle(cdp, sessionId);
  const stage = await layout(cdp, sessionId);
  check(
    `F5 进演示模式：菜单栏不再占位、画布占满整窗（${stage.stageW} / ${stage.winW} px）`,
    stage.presentation && stage.menubarHidden && Math.abs(stage.stageW - stage.winW) <= 2,
    json(stage)
  );
  await shoot(cdp, sessionId, 'ui-4-presentation');
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  check('Esc 退出演示模式，区带都回来', (await layout(cdp, sessionId)).presentation === false, '');

  /* ------------------------------------------------------------- 键表与状态栏（4.6 / #91） */

  await pressKey(cdp, sessionId, 'p', 'KeyP');
  const poked = await ui(cdp, sessionId);
  check('按 P 真的切到「点」工具（菜单上那串提示与拦截读的是同一张表）', poked.tool === 'point', poked.tool);
  check('切工具后画布光标跟着变（4.3 的光标语义）', (await evaluate(cdp, sessionId, 'document.getElementById("board").style.cursor')) === 'crosshair', String(await evaluate(cdp, sessionId, 'document.getElementById("board").style.cursor')));
  await pressKey(cdp, sessionId, 'v', 'KeyV');

  // 状态栏左段是工具给的提示，右段才是读数（`#readout`）：读错了格子这条就会假红
  const readout = await evaluate(cdp, sessionId, 'document.getElementById("readout")?.textContent ?? ""');
  check('状态栏报「px/单位」而不是百分比（#52 的 1:1 会让默认取景读成 4000%）', readout.includes('px/单位') && !readout.includes('%'), readout);
  check('读数里同时有选中数与网格图案（4.5 的「状态栏：坐标 / 缩放 / 选中信息」）', /选中/.test(readout) && /网格/.test(readout), readout);

  await pressKey(cdp, sessionId, 'z', 'KeyZ', MOD.ctrl);
  const undo = await ui(cdp, sessionId);
  // 这一条原先断言的是「撤销 → 要到 M5」那句占位提示。M5-A 把命令层接通之后它必须换一句话：
  // 按下去要么报「已撤销 …」，要么报空栈，唯独不许是占位文案，也不许静默（4.3）
  check(
    'Ctrl+Z 不再给占位文案：报的是刚撤掉的那一步（第 6 章在这一页真的接通了）',
    !String(undo.notice).includes('M5') && (/^已撤销 /.test(String(undo.notice)) || undo.notice === '没有可撤销的一步'),
    String(undo.notice)
  );
}

/* ------------------------------------------------------ 撤销与重做（第 6 章 / 验收 9） */

/**
 * M5-A：真浏览器里跑「一次拖动 → Ctrl+Z → Ctrl+Shift+Z」。
 *
 * 命令层本身在 vitest 里已经被 `test/command/*` 钉死了，这一段只查**接线**：键表 → `UiAction` →
 * `App.undo()` → 文档 → 状态栏那句话 → 画布随之重画。少接一环，用户看到的就是一个按了没反应的按钮。
 *
 * 顺带钉住禁止事项 3 的可观察面：一段拖动（多次 pointermove）之后按两次撤销，第二次必须说
 * 「没有可撤销的一步」。中间态要是进了栈，第二次会再挪回去一段——用户看到的是「我按了一下，它动了两次」。
 */
async function checkHistory(cdp, sessionId) {
  const initial = await evaluate(cdp, sessionId, '__app.scenario("medial", 0)');
  await shoot(cdp, sessionId, 'history-0-initial');
  const dragged = await evaluate(cdp, sessionId, '__app.scenario("medial", 1)');
  await shoot(cdp, sessionId, 'history-1-dragged');

  check('场景 1：A 从 (0,0) 拖到 (2,3)（真实 pointer 事件，不是脚本写 params）', json(pointOf(dragged, 1)) === json({ x: 2, y: 3 }), json(pointOf(dragged, 1)));
  check('撤销之前菜单上那句是「撤销 移动 A」（标签由命令层给，外壳不另写一份）', (await evaluate(cdp, sessionId, '__app.app.undoLabel()')) === '移动 A', String(await evaluate(cdp, sessionId, '__app.app.undoLabel()')));

  await pressKey(cdp, sessionId, 'z', 'KeyZ', MOD.ctrl);
  const undone = await ui(cdp, sessionId);
  await shoot(cdp, sessionId, 'history-2-undone');
  check('Ctrl+Z 把顶点 A 送回 (0,0)', json(pointOf(undone, 1)) === json(pointOf(initial, 1)), json(pointOf(undone, 1)));
  // 依赖闭包在同一格里：A 回去了，三个中点与那条度量也必须一起回去，一个都不留
  for (const id of [7, 8, 9]) {
    check(`#${id} 中点跟着回到开局`, json(pointOf(undone, id)) === json(pointOf(initial, id)), `${json(pointOf(dragged, id))} → ${json(pointOf(undone, id))}`);
  }
  const measure = (rep) => rep.objects.find((o) => o.type === MEASURE_LENGTH) ?? null;
  check('度量的读数也回到开局那一份', json(measure(undone)?.geometry) === json(measure(initial)?.geometry), json(measure(undone)?.geometry));
  check('状态栏那句说的是刚撤掉的一步', /^已撤销 移动/.test(String(undone.notice)), String(undone.notice));

  await pressKey(cdp, sessionId, 'z', 'KeyZ', MOD.ctrl);
  const twice = await ui(cdp, sessionId);
  check('再按一次就到底了：一段拖动在栈上只占一格（禁止事项 3 的可观察面）', twice.notice === '没有可撤销的一步', String(twice.notice));
  check('到底之后文档没有被多撤一步', json(pointOf(twice, 1)) === json(pointOf(initial, 1)), json(pointOf(twice, 1)));

  await pressKey(cdp, sessionId, 'Z', 'KeyZ', MOD.ctrl | MOD.shift);
  const redone = await ui(cdp, sessionId);
  await shoot(cdp, sessionId, 'history-3-redone');
  check('Ctrl+Shift+Z 走回拖动之后的那一份（A 又回到 (2,3)）', json(pointOf(redone, 1)) === json(pointOf(dragged, 1)), json(pointOf(redone, 1)));
  check('重做同样报得出那一步', /^已重做 移动/.test(String(redone.notice)), String(redone.notice));
  check('重做之后中点与度量与拖动后一字不差', json(pointOf(redone, 7)) === json(pointOf(dragged, 7)) && json(measure(redone)?.geometry) === json(measure(dragged)?.geometry), json(measure(redone)?.geometry));

  await pressKey(cdp, sessionId, 'Z', 'KeyZ', MOD.ctrl | MOD.shift);
  const future = await ui(cdp, sessionId);
  check('未来只有一份：再往前按重做会说「没有可重做的一步」', future.notice === '没有可重做的一步', String(future.notice));
}

/* -------------------------------------------------- 多页面（2.11 / 2.16 / 裁决 #102–#108） */

/**
 * M5-B：标签栏、页面操作、跨页的撤销栈。
 *
 * 这一段查的是**容器 + 接线**，清单命令本身的机械部分在 `test/command/pages.test.ts`。
 * 这里要的是浏览器里那几个只有「整条链」才能证明的命题：
 * 1. 两页各有各的对象表——在副本上拖一笔，原件那页的顶点纹丝不动（2.11）；
 * 2. 撤销一步跳回它发生的那一页（#105）：此刻看着的是页 1，撤的却是页 2 上那一笔，画面必须切过去；
 * 3. 撤掉「复制页面」之后重做，回来的是**同一页**：页号没变、对象还在（#103 / #107）；
 * 4. 翻页不在撤销栈上占格（#108）：连着点两次标签再撤销，撤掉的仍是那一次页面操作而不是「刚才那次切换」。
 *
 * 页面操作有两类入口：标签上的点击与 `＋` 走真实鼠标事件，菜单里那几条（复制/删除/重命名/排序）
 * 直接派发 `UiAction`——键表→动作的映射已由 `test/ui/menu.test.ts` 逐条对过表，而 #84 保证五种入口
 * 折到同一个函数，在这里再点五次菜单只会把同一句话量五遍。
 */
async function checkPages(cdp, sessionId) {
  const tabList = () =>
    evaluate(
      cdp,
      sessionId,
      `(() => [...document.querySelectorAll('#tabbar .tab')].map((t) => ({
         text: t.textContent, index: t.dataset['tab'], active: t.classList.contains('active'),
         current: t.getAttribute('aria-current'), title: t.title })))()`
    );
  const dispatch = (action) => evaluate(cdp, sessionId, `__app.app.run(${JSON.stringify(action)})`);
  const point = (rep, id) => pointOf(rep, id);

  const one = await evaluate(cdp, sessionId, '__app.scenario("medial", 0)');
  const oneTabs = await tabList();
  check(
    `开局只有一格标签：「${oneTabs[0]?.text}」是当前页（8.3 的 PAGE 至少一个）`,
    one.page.count === 1 && one.page.id === 1 && oneTabs.length === 1 && oneTabs[0].active === true && oneTabs[0].current === 'page',
    json({ page: one.page, tabs: oneTabs })
  );

  /* ------------------------------------------------------------------ 复制页面 */

  await dispatch({ kind: 'page', op: 'duplicate' });
  const twin = await ui(cdp, sessionId);
  const idsOf = (rep) => rep.objects.map((o) => o.id).sort((x, y) => x - y);
  check(
    `复制出一页：清单里两格、焦点在副本上、副本名叫「${twin.page.names[1]}」`,
    twin.page.count === 2 && twin.page.id === 2 && twin.page.index === 1 && twin.page.names[1] === 'P 副本',
    json(twin.page)
  );
  // 页内的 id 是页作用域的（3.2）：副本上的 13 个对象与原件那页同号，因为它是照记录重装配出来的（#107）
  check('副本继承原件的对象：13 个对象、id 一字不差（页号各自从 1 起，互不打架）', json(idsOf(twin)) === json(idsOf(one)), json(idsOf(twin)));
  check('标签栏跟着清单走：两格、第二格高亮', (await tabList()).length === 2 && (await tabList())[1].active === true, json(await tabList()));

  /* ------------------------------------------------- 两页两套对象表 + 跨页撤销（#105） */

  await evaluate(cdp, sessionId, '__app.runStep("medial", 1)');
  const moved = await ui(cdp, sessionId);
  check('页 2 上那一笔真的动了顶点 A（真实 pointer 事件）', json(point(moved, 1)) === json({ x: 2, y: 3 }), json(point(moved, 1)));
  // 栈顶那一句在切标签**之前**读一次：下面要断言的是「切完之后它还是这一句」，而不是猜它该是什么
  const topBefore = await evaluate(cdp, sessionId, '__app.app.undoLabel()');

  await clickSel(cdp, sessionId, '#tabbar .tab[data-tab="0"]');
  const first = await ui(cdp, sessionId);
  await shoot(cdp, sessionId, 'pages-1-page-one');
  check(
    '切回页 1：A 仍在 (0,0)——页 2 上那一笔一点都没漏进来（2.11 的「独立对象表」）',
    first.page.id === 1 && json(point(first, 1)) === json({ x: 0, y: 0 }) && first.objects.length === 13,
    json({ page: first.page, a: point(first, 1), n: first.objects.length })
  );
  await clickSel(cdp, sessionId, '#tabbar .tab[data-tab="1"]');
  await clickSel(cdp, sessionId, '#tabbar .tab[data-tab="0"]');
  const afterTabs = await ui(cdp, sessionId);
  const topAfter = await evaluate(cdp, sessionId, '__app.app.undoLabel()');
  check(
    '连着点两次标签不改变文档，也不给栈添一格：栈顶仍是「移动 A」（#108 的「翻页不是修改」）',
    json(afterTabs.page) === json(first.page) && topAfter === topBefore && topAfter === '移动 A',
    json({ page: afterTabs.page, top: topAfter })
  );

  await pressKey(cdp, sessionId, 'z', 'KeyZ', MOD.ctrl);
  const jumped = await ui(cdp, sessionId);
  await shoot(cdp, sessionId, 'pages-2-undo-jumped');
  check(
    `撤销那一笔之后画面跳到它发生的那一页（现在看着的是页 ${jumped.page.id}）（#105）`,
    jumped.page.id === 2 && jumped.page.index === 1,
    json(jumped.page)
  );
  check('撤掉的确实是页 2 上的 A：它回到 (0,0)，页 1 从头到尾没被动过', json(point(jumped, 1)) === json({ x: 0, y: 0 }), json(point(jumped, 1)));

  /* ------------------------------------------- 撤销/重做「复制页面」：回来的是同一页（#103） */

  await pressKey(cdp, sessionId, 'z', 'KeyZ', MOD.ctrl);
  const halved = await ui(cdp, sessionId);
  check(
    '再撤一步撤掉「复制页面」：清单回到一页，原件那页的对象一个没少',
    halved.page.count === 1 && halved.page.id === 1 && halved.objects.length === 13 && json(point(halved, 1)) === json({ x: 0, y: 0 }),
    json({ page: halved.page, n: halved.objects.length })
  );

  await pressKey(cdp, sessionId, 'Z', 'KeyZ', MOD.ctrl | MOD.shift);
  const redone = await ui(cdp, sessionId);
  check(
    `重做把副本带回来了，页号还是 ${redone.page.id}（撤销栈扣的是那一页的实例，不是照着快照新造的一页）（#103）`,
    redone.page.count === 2 && redone.page.id === 2 && json(idsOf(redone)) === json(idsOf(twin)),
    json(redone.page)
  );

  /* ------------------------------------------------------- 最后一页、重命名、＋ 与排序 */

  await pressKey(cdp, sessionId, 'z', 'KeyZ', MOD.ctrl);
  await dispatch({ kind: 'page', op: 'delete' });
  const lastStand = await ui(cdp, sessionId);
  check(
    '最后一页删不掉：容器不动、那句话由外壳说出来，栈上也不留格（#106）',
    lastStand.page.count === 1 && String(lastStand.notice).includes('至少要保留一页'),
    String(lastStand.notice)
  );

  await dispatch({ kind: 'page', op: 'rename', name: '三角形' });
  const renamed = await ui(cdp, sessionId);
  const renamedTabs = await tabList();
  check(
    '重命名写进这一页并投影到标签上（名字只进 PAGE，不参与对象编号）',
    renamed.page.names[0] === '三角形' && renamedTabs[0].text === '三角形' && /^第 1 \/ 1 页 · 页号 1$/.test(String(renamedTabs[0].title)),
    json({ names: renamed.page.names, tab: renamedTabs[0] })
  );
  await pressKey(cdp, sessionId, 'z', 'KeyZ', MOD.ctrl);
  check('改名同样可撤销：页名回到「P」（名字住在 PageState 里，走的是内容那条命令）', (await ui(cdp, sessionId)).page.names[0] === 'P', '');

  await clickSel(cdp, sessionId, '#tabbar .tab-add');
  const added = await ui(cdp, sessionId);
  check(
    `标签上的 ＋ 新建一页：${added.page.count} 格、焦点在新一页、那一页是空的（独立对象表）。` +
      '页号是 3 而不是刚被撤掉的 2——那个号已经用过了，永不退还（3.2 / #103）',
    added.page.count === 2 && added.page.id === 3 && added.page.index === 1 && added.objects.length === 0 &&
      json(added.page.names) === json(['P', '页面 2']),
    json({ page: added.page, n: added.objects.length })
  );

  await dispatch({ kind: 'page', op: 'moveLeft' });
  const swapped = await ui(cdp, sessionId);
  const swappedTabs = await tabList();
  check(
    '页面左移一格挪的是清单里的次序：页 3 落到第 0 格，焦点还在它身上（2.11 的「排序」）',
    swapped.page.index === 0 && swapped.page.id === 3 && json(swapped.page.names) === json(['页面 2', 'P']) &&
      swappedTabs[0].index === '0' && String(swappedTabs[0].title).includes('页号 3'),
    json({ page: swapped.page, title: swappedTabs[0].title })
  );

  /* -------------------------------------------------- 口径是一份文档一份，不是每页一份（#102） */

  await dispatch({ kind: 'mode', mode: 'gridSpacing', value: 21 });
  const calibers = await evaluate(
    cdp,
    sessionId,
    `(() => { const ps = __app.app.doc.pages(); return { n: ps.length, values: ps.map((p) => p.docs.gridSpacing), same: ps.every((p) => p.docs === ps[0].docs) }; })()`
  );
  check(
    '改一次网格间距，每一页同时读到 21 且读到的就是同一个对象——DOCS 一个文件只有一份（8.3 / #102）',
    calibers.n === 2 && calibers.values.every((v) => v === 21) && calibers.same === true,
    json(calibers)
  );
  await shoot(cdp, sessionId, 'pages-3-two-pages');
}

/* -------------------------------------------- 剪贴板（2.12 / 4.6 / 裁决 #110–#113） */

/**
 * M5-C：复制 / 剪切 / 粘贴 / 原地复制在真浏览器里的整条链。
 *
 * 碎片的机械部分在 `test/document/fragment.test.ts`，动作层的四条规矩在 `test/shell/actions.test.ts`。
 * 这一段只查**接得上才算数**的那几件事：键表 → `UiAction` → 碎片 → 命令层 → 文档 → 状态栏 → 重画，
 * 少一环用户看到的就是一个按了没反应的按键。指针位置走真实 CDP `mouseMoved`，
 * 于是粘贴落点是 `pastePoint()` 从视口换算出来的那个世界点，而不是脚本里设的常数（7.1 只许有一份换算）。
 *
 * 四条链之外还钉住两件只有浏览器里才看得见的事：
 * - 剪切牵连掉的后代与贴回来的不是同一批东西（#111：碎片只装上游），要它们回来得按 Ctrl+Z；
 * - 换一次纸（`load` 会重建文档并清空撤销栈）剪贴板还在（#110：它是会话状态，不是文档内容）。
 */
async function checkClipboard(cdp, sessionId) {
  const parentsOf = (id) => evaluate(cdp, sessionId, `__app.app.page.scene.parentsOf(${id})`);
  const near = (a, b, eps) => Math.abs(a - b) < eps;
  const idsOf = (rep) => rep.objects.map((o) => o.id);
  const ofType = (rep, type) => rep.objects.filter((o) => o.type === type).map((o) => o.id);

  const one = await evaluate(cdp, sessionId, '__app.scenario("medial", 0)');
  const oneIds = idsOf(one);
  await shoot(cdp, sessionId, 'clipboard-0-initial');

  await evaluate(cdp, sessionId, '__app.app.setToolById("select")');
  await evaluate(cdp, sessionId, '__app.app.tapWorld({ x: 3, y: 0 })');
  const tapped = await ui(cdp, sessionId);
  check('真实点一下选中 AB 边上的中点 M（后面四个键都作用在它身上）', json(tapped.selection) === json([7]), json(tapped.selection));

  /* ------------------------------------------------------------------ 复制：不动文档、不占栈 */

  await pressKey(cdp, sessionId, 'c', 'KeyC', MOD.ctrl);
  const copied = await ui(cdp, sessionId);
  check(
    'Ctrl+C 不改文档：还是那 13 个、号一个没变、选择集也没动',
    json(idsOf(copied)) === json(oneIds) && json(copied.selection) === json([7]),
    json({ n: copied.objects.length, sel: copied.selection })
  );
  check('Ctrl+C 不在撤销栈上占格：复制不是修改型操作（第 6 章）', (await evaluate(cdp, sessionId, '__app.app.undoLabel()')) === null, String(await evaluate(cdp, sessionId, '__app.app.undoLabel()')));
  check('状态栏说清了带走 1 个、连带 3 个前置对象（#111 的碎片装的是上游闭包）', /1 个对象/.test(String(copied.notice)) && /3 个前置/.test(String(copied.notice)), String(copied.notice));

  /* ---------------------------------------------------------- 粘贴：落在指针处，整套构造跟着来 */

  const drop = await evaluate(cdp, sessionId, '__app.app.clientOfWorld({ x: 8, y: 4 })');
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(drop.x), y: Math.round(drop.y), buttons: 0 }, sessionId);
  const at = await evaluate(cdp, sessionId, '__app.app.pastePoint()');
  check('粘贴落点就是指针处：世界坐标由视口换算出来（脚本里没有第二份公式）', near(at.x, 8, 0.05) && near(at.y, 4, 0.05), json(at));

  await pressKey(cdp, sessionId, 'v', 'KeyV', MOD.ctrl);
  const pasted = await ui(cdp, sessionId);
  const made = idsOf(pasted).filter((id) => !oneIds.includes(id));
  check('Ctrl+V 贴出一套四个：选中的那个中点加它的三个前置，新号从 14 往上（3.2）', pasted.objects.length === 17 && json(made) === json([14, 15, 16, 17]), json({ n: pasted.objects.length, made }));
  const newM = made.find((id) => ofType(pasted, MIDPOINT).includes(id));
  const newSeg = made.find((id) => ofType(pasted, SEGMENT).includes(id));
  const newPts = made.filter((id) => ofType(pasted, FREE_POINT).includes(id));
  check(
    '贴出来的仍是同一个构造：中点的父是贴出来那条边、边的父是贴出来那两个点——引用没有指回原件（#112）',
    json(await parentsOf(newM)) === json([newSeg]) && json(await parentsOf(newSeg)) === json(newPts),
    json({ m: newM, seg: newSeg, pts: newPts, pm: await parentsOf(newM), ps: await parentsOf(newSeg) })
  );
  const midSpot = pointOf(pasted, newM);
  check('碎片中心落到了指针那一点：新中点 M′ 与 pastePoint() 重合，两个顶点各在其左右 3 个单位（#113）',
    near(midSpot.x, at.x, 1e-9) && near(midSpot.y, at.y, 1e-9) && near(pointOf(pasted, newPts[0]).x, at.x - 3, 1e-9) && near(pointOf(pasted, newPts[1]).x, at.x + 3, 1e-9),
    json({ at, midSpot, pts: newPts.map((id) => pointOf(pasted, id)) }));
  await shoot(cdp, sessionId, 'clipboard-1-pasted');

  await pressKey(cdp, sessionId, 'z', 'KeyZ', MOD.ctrl);
  const undone = await ui(cdp, sessionId);
  check('Ctrl+Z 一次撤掉贴出来的那一整套（四个格子在同一格里，第 6 章的「一步一件事」）', json(idsOf(undone)) === json(oneIds), json(idsOf(undone)));
  await pressKey(cdp, sessionId, 'v', 'KeyV', MOD.ctrl);
  const again = await ui(cdp, sessionId);
  const madeAgain = idsOf(again).filter((id) => !oneIds.includes(id));
  check(
    `撤回去的一次不退还号：再贴拿到的是 ${json(madeAgain)}，而不是被人拿过的 14–17（3.2 的永不复用）`,
    again.objects.length === 17 && madeAgain.every((id) => id > 17),
    json(madeAgain)
  );
  await pressKey(cdp, sessionId, 'z', 'KeyZ', MOD.ctrl);
  const back = await ui(cdp, sessionId);
  check('再撤一次回到 13 个：粘贴在栈上占的就是它自己那一格', json(idsOf(back)) === json(oneIds), json(idsOf(back)));

  /* ------------------------------------------------------------------ 原地复制：按屏幕像素挪 */

  await dispatchSelect(cdp, sessionId, [1]);
  await pressKey(cdp, sessionId, 'd', 'KeyD', MOD.ctrl);
  const dup = await ui(cdp, sessionId);
  const twin = idsOf(dup).find((id) => !oneIds.includes(id));
  const stepPx = 20 / dup.viewport.scale;
  check(
    `Ctrl+D 原地复制的是**选中的那一个**（剪贴板里那四个不理它）：副本在 A 右下 20 屏幕像素处，指针停在 (${at.x.toFixed(2)}, ${at.y.toFixed(2)}) 也不理（#113）`,
    dup.objects.length === 14 &&
      json(dup.selection) === json([twin]) &&
      near(pointOf(dup, twin).x - pointOf(dup, 1).x, stepPx, 1e-9) &&
      near(pointOf(dup, twin).y - pointOf(dup, 1).y, -stepPx, 1e-9),
    json({ n: dup.objects.length, sel: dup.selection, a: pointOf(dup, 1), twin: pointOf(dup, twin), stepPx, ids: idsOf(dup) })
  );
  await pressKey(cdp, sessionId, 'z', 'KeyZ', MOD.ctrl);
  check('原地复制也占一格、也撤得回去', json(idsOf(await ui(cdp, sessionId))) === json(oneIds), '');

  /* ------------------------------------------------- 剪切：级联删、贴回来的却只有剪的那一个 */

  await dispatchSelect(cdp, sessionId, [7]);
  await pressKey(cdp, sessionId, 'x', 'KeyX', MOD.ctrl);
  const cut = await ui(cdp, sessionId);
  check(
    'Ctrl+X 删的是选中的那一格加靠它活着的那三个（两条中位边与那条度量），级联由依赖图决定（#111）',
    cut.objects.length === 9 && !idsOf(cut).includes(7) && !idsOf(cut).includes(13),
    json({ n: cut.objects.length, ids: idsOf(cut) })
  );
  check('栈上只多一格：剪切是「装碎片 + 删除」这一条命令，不是两条', String(await evaluate(cdp, sessionId, '__app.app.undoLabel()')).startsWith('剪切'), String(await evaluate(cdp, sessionId, '__app.app.undoLabel()')));
  check('状态栏点名了牵连掉的那三个，并说清 Ctrl+V 只贴得回剪切的那几个', /3 个靠它们活着/.test(String(cut.notice)) && /Ctrl\+Z/.test(String(cut.notice)), String(cut.notice));
  await shoot(cdp, sessionId, 'clipboard-2-cut');

  await pressKey(cdp, sessionId, 'v', 'KeyV', MOD.ctrl);
  const restored = await ui(cdp, sessionId);
  check(
    'Ctrl+V 贴回四个之后总数回到 13，可那条度量并没有回来：粘贴贴的是剪贴板里那一套，不是撤销',
    restored.objects.length === 13 && !idsOf(restored).includes(13) && ofType(restored, MEASURE_LENGTH).length === 0,
    json({ n: restored.objects.length, measures: ofType(restored, MEASURE_LENGTH) })
  );
  await pressKey(cdp, sessionId, 'z', 'KeyZ', MOD.ctrl);
  await pressKey(cdp, sessionId, 'z', 'KeyZ', MOD.ctrl);
  const undoneCut = await ui(cdp, sessionId);
  // 比的是**哪一些**而不是**排成哪一序**：撤销是按快照把牵连掉的那几格重新挂回依赖图，
  // 增量插入出来的拓扑序与当初从头搭那一趟合法地不同（`11` 与 `10,13` 之间没有依赖边，
  // 两者都满足「每一格的父排在它前面」）。要钉死的是这一批格子都在、几何没走样
  check(
    '按两次 Ctrl+Z（先撤粘贴、再撤剪切）被牵连掉的那三个都回来了（第 6 章的「一步只撤一件事」）',
    json([...idsOf(undoneCut)].sort((a, b) => a - b)) === json([...oneIds].sort((a, b) => a - b)),
    json({ ids: idsOf(undoneCut), were: oneIds })
  );

  /* ------------------------------------------------------ 换纸不清剪贴板（#110 的另一半） */

  const reloaded = await evaluate(cdp, sessionId, '__app.load("medial")');
  check(
    '换一次纸：文档重建、撤销栈清空（换纸就是换时间线），可剪贴板还留着刚剪切的那四个格子（#110）',
    json(idsOf(reloaded)) === json(oneIds) && (await evaluate(cdp, sessionId, '__app.app.undoLabel()')) === null && (await evaluate(cdp, sessionId, '__app.app.fragment()')) !== null,
    json({ n: reloaded.objects.length })
  );
  await pressKey(cdp, sessionId, 'v', 'KeyV', MOD.ctrl);
  const cross = await ui(cdp, sessionId);
  check('在新文档上 Ctrl+V 照样贴得出来：id 是页作用域的，重映射发生在装回去的那一刻（3.2 / #112）', cross.objects.length === 17, json({ n: cross.objects.length }));
  check('贴出来的这批是当前页的号（换纸之后水位从头往上，粘出来的仍是新号而不是旧文档那套）', idsOf(cross).slice(13).every((id) => id > 13), json(idsOf(cross).slice(13)));
  await shoot(cdp, sessionId, 'clipboard-3-cross-document');
}

/**
 * M5-D 动画播放器（2.15）在真实浏览器里的那一段。
 *
 * 这一段几乎不用 `__app.scenario()`，用的是 `__app.runStep()`。理由是**读取的时机**：
 * `scenario` 最后 `await flushed()`，等的是真帧，而播放中的时钟会被真墙钟继续推着走——
 * 回来读到的相位就已经不是脚本推进的那一个数了。`runStep` 给的是「这一步做完那一刻」的同步快照，
 * 步内推进的秒数由 `stepAnim` 递进来（与 rAF 走的是同一个 `tickAnim`），于是每一格都能逐位核对。
 * 唯一故意让真帧过去的是「暂停之后数值不动」那一条：证的正是 `pumpAnim` 真的把 rAF 取消了。
 */
async function checkAnimation(cdp, sessionId) {
  const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
  const at = (n) => evaluate(cdp, sessionId, `__app.runStep("animate", ${n})`);
  const spotOf = (rep) => {
    const o = rep.objects.find((x) => x.type === POINT_ON_PATH);
    if (o === undefined) throw new Error('报告里没有「路径上的点」——第 1 步那下点击没点在线段上？');
    return o;
  };
  const animOf = (rep) => rep.anim;

  /* ------------------------------------------------- 驱动量：浏览器里唯一能点出来的那一种（2.1 / 2.15） */

  const s1 = await at(1);
  const spot = spotOf(s1);
  check('点工具那一下点出来的是「路径上的点」，宿主就是那条线段（第 4 个对象）', s1.objects.length === 4 && json(await evaluate(cdp, sessionId, `__app.app.page.scene.parentsOf(${spot.id})`)) === json([3]), json({ id: spot.id, n: s1.objects.length }));
  check(
    '它落在 t=0.75（世界 (6,0)，线段长 8）——这一个数此后就是「播放之前」的那个数',
    spot.anim.value === 0.75 && near(pointOf(s1, spot.id).x, 6) && near(pointOf(s1, spot.id).y, 0),
    json({ anim: spot.anim, p: pointOf(s1, spot.id) })
  );
  check(
    '还没报名它就已是可驱动量（面板与对话框列得出区间），但 `animated` 是假的（#116：报名位进文件、区间现算）',
    spot.animated === false && spot.anim.driver === 'path' && spot.anim.marked === false && spot.anim.naturalFrom === 0 && spot.anim.naturalTo === 1,
    json(spot.anim)
  );

  /* --------------------------------------------------------------- 播放：时钟写的是文档，不是画布 */

  const s2 = await at(2);
  const d2 = spotOf(s2);
  check('报名之后 `animated` 位真的进了文档（面板那一行点的就是它）', d2.animated === true && d2.anim.marked === true, json({ animated: d2.animated, marked: d2.anim.marked }));
  check('时长这一格只进会话：`anim.duration` 现在是 1 秒（默认 4 秒被改掉了，#116）', d2.anim.duration === 1, json(d2.anim.duration));
  check(
    '播放 0.25 秒 ⇒ 相位 0.25 ⇒ 驱动点真的滑到 x=2（2.15 的「沿路径运动」在浏览器里看得见）',
    animOf(s2).playing === true && animOf(s2).elapsed === 0.25 && d2.anim.value === 0.25 && near(pointOf(s2, d2.id).x, 2),
    json({ anim: animOf(s2), value: d2.anim.value, p: pointOf(s2, d2.id) })
  );
  check('表上只有一条轨道，且那份「播放之前」正在记着', animOf(s2).tracks === 1 && animOf(s2).restorable === true, json(animOf(s2)));
  await shoot(cdp, sessionId, 'animate-1-playing');

  /* ------------------------------------------------------- 暂停：一帧都不写，真帧过去也不写（2.15 最后一句） */

  const s3 = await at(3);
  const held = spotOf(s3).anim.value;
  check(
    '暂停关掉的是播放状态、不动文档：`playing` 转假，驱动量留在暂停那一刻的那一格',
    animOf(s3).playing === false && animOf(s3).elapsed >= 0.25 && near(pointOf(s3, spotOf(s3).id).x, held * 8),
    json({ anim: animOf(s3), held, p: pointOf(s3, spotOf(s3).id) })
  );
  await sleep(200);
  const later = await ui(cdp, sessionId);
  check(
    '让真帧过去 200 毫秒再读：数值与时钟都没变——rAF 是真被取消了（`pumpAnim` 那一刀），暂停是「留在原地」而不是「慢放」',
    spotOf(later).anim.value === held && later.anim.elapsed === animOf(s3).elapsed && json(later.layers) === json(s3.layers),
    json({ value: spotOf(later).anim.value, elapsed: later.anim.elapsed, were: animOf(s3).elapsed })
  );

  /* ------------------------------------- 再播：时钟不归零、基线不重拍；停止：装回的必须还是那一下点击的 0.75 */

  const s4 = await at(4);
  const d4 = spotOf(s4);
  check(
    '再播接着上次那一步走、然后停止 ⇒ 装回的是 0.75（暂停→再播没有换过那份「播放之前」）',
    d4.anim.value === 0.75 && near(pointOf(s4, d4.id).x, 6) && animOf(s4).playing === false && animOf(s4).restorable === false && animOf(s4).elapsed === 0,
    json({ anim: animOf(s4), value: d4.anim.value, p: pointOf(s4, d4.id) })
  );
  check('停止那一格把话说清楚：回到播放之前，而不是「停在最后一帧」', /回到播放之前/.test(String(s4.notice)), String(s4.notice));

  /* --------------------------------------------------- 记录当前状态：一帧落成一步，且记完接着放（#118） */

  const s5 = await at(5);
  const d5 = spotOf(s5);
  check(
    '「记录当前状态」把 0.25 这一帧写进文档，并且**接着放**（它不是暂停的别名）',
    d5.anim.value === 0.25 && animOf(s5).playing === true && (await evaluate(cdp, sessionId, '__app.app.undoLabel()')).startsWith('记录动画状态'),
    json({ value: d5.anim.value, anim: animOf(s5), label: await evaluate(cdp, sessionId, '__app.app.undoLabel()') })
  );

  const s6 = await at(6);
  const d6 = spotOf(s6);
  check(
    '撤掉那一笔 ⇒ 驱动量回到「记录之前」那个数 0.75，而不是留在被记下的中间帧上（撤销撤的是用户那一步）',
    d6.anim.value === 0.75 && animOf(s6).playing === false && String(await evaluate(cdp, sessionId, '__app.app.redoLabel()')).startsWith('记录动画状态'),
    json({ value: d6.anim.value, anim: animOf(s6), redo: await evaluate(cdp, sessionId, '__app.app.redoLabel()') })
  );

  /* ------------------------------------------------------- 「一次」放到头自己停：画面交还给文档（tickAnim） */

  const s7 = await at(7);
  const d7 = spotOf(s7);
  check(
    '循环改成「一次」、播过 1.2 秒（时长 1 秒）⇒ 播放自己收场，不留 rAF 空转',
    d7.anim.loop === 'once' && animOf(s7).playing === false && animOf(s7).elapsed === 0,
    json({ loop: d7.anim.loop, anim: animOf(s7) })
  );
  check(
    '放完时文档交还成 0.75，且那句说明指出了留住最后一帧的出口（外壳的 `tickAnim`，不是引擎的算术）',
    d7.anim.value === 0.75 && /动画放完了/.test(String(s7.notice)) && /记录当前状态/.test(String(s7.notice)),
    json({ value: d7.anim.value, notice: s7.notice })
  );

  /* --------------------------------- 那道闸：还在放的时候改文档 ⇒ 先装回、再改，构造照旧实时更新（3.3） */

  const s8 = await at(8);
  const d8 = spotOf(s8);
  check(
    '播放中拖端点 A：先装回 0.75 再改文档，于是「改之前那一格」与动画无关（禁止事项 3 换了主语）',
    animOf(s8).playing === false && d8.anim.value === 0.75 && /动画已停止/.test(String(s8.notice)),
    json({ anim: animOf(s8), value: d8.anim.value, notice: s8.notice })
  );
  check(
    '驱动点随后跟着新线段走：A 到了 (0,2)，点在 t=0.75 处即 (6,0.5)——装回与实时更新是两件事，两件都成立',
    json(pointOf(s8, 1)) === json({ x: 0, y: 2 }) && near(pointOf(s8, d8.id).x, 6) && near(pointOf(s8, d8.id).y, 0.5),
    json({ a: pointOf(s8, 1), spot: pointOf(s8, d8.id) })
  );

  /* ------------------------------------------- 会话账 vs 文档账：换一页，配置翻过去、报名位留着（#116/#117） */

  const s9 = await at(9);
  check('时长配成 2 秒：这一格当场生效（`animState` 报的就是它）', spotOf(s9).anim.duration === 2, json(spotOf(s9).anim.duration));

  const s10 = await at(10);
  const d10 = spotOf(s10);
  check('换页再换回来：清单有两页、焦点回到第 1 页，驱动点还是同一个号', s10.page.count === 2 && s10.page.index === 0 && d10.id === spot.id, json(s10.page));
  check(
    '那份按时长配好的会话账跟着页翻过去了（回落到默认 4 秒），而「谁报名」在文档里、回来还在（#116/#117）',
    d10.anim.duration === 4 && d10.animated === true,
    json({ duration: d10.anim.duration, animated: d10.animated })
  );

  /* --------------------------- 一帧都不进撤销栈：放了一分半再 Ctrl+Z，撤掉的仍是用户自己那一步（禁止事项 3） */

  const s11 = await at(11);
  const d11 = spotOf(s11);
  check(
    '播 1.5 秒（几十帧）之后 Ctrl+Z：撤掉的是第 10 步那笔「新建页面」，不是某一帧——清单回到一格，那下拖动还压在栈里',
    s11.page.count === 1 && /已撤销 新建页面/.test(String(s11.notice)) && json(pointOf(s11, 1)) === json({ x: 0, y: 2 }),
    json({ page: s11.page, a: pointOf(s11, 1), notice: s11.notice })
  );
  check(
    '而这几十个帧只留下了「停止时装回」这一件事：驱动量回到 0.75、号还在、播放也是停的（那道闸在 `undo` 上同样成立）',
    s11.objects.length === 4 && d11.anim.value === 0.75 && animOf(s11).playing === false && animOf(s11).restorable === false,
    json({ n: s11.objects.length, value: d11.anim.value, anim: animOf(s11) })
  );
  const s12 = await at(12);
  check(
    '再撤一步才轮到那下拖动：A 回到 (0,0)、点跟着回到 (6,0)——两笔用户步骤各占一格，中间那些帧一格都没占（禁止事项 3）',
    json(pointOf(s12, 1)) === json({ x: 0, y: 0 }) && json(pointOf(s12, spotOf(s12).id)) === json({ x: 6, y: 0 }) && /已撤销 移动/.test(String(s12.notice)),
    json({ a: pointOf(s12, 1), spot: pointOf(s12, spotOf(s12).id), notice: s12.notice })
  );
  await shoot(cdp, sessionId, 'animate-2-after-undo');

  /* ------------------------------------------------------------- 「动画…」对话框：菜单真开得出 */

  await clickSel(cdp, sessionId, '#menubar button[data-menu="display"]');
  // 显示菜单已按语义分组，「动画…」住在「动画」子菜单里
  await clickByText(cdp, sessionId, '#pop', '动画');
  await clickByText(cdp, sessionId, '#pop', '动画…');
  const card = await ui(cdp, sessionId);
  check('显示 → 「动画…」菜单真开出对话框（2.15 的逐格配置按 #87 只走这一条路）', card.ui.dialog === 'animate', String(card.ui.dialog));
  const rowIds = await evaluate(cdp, sessionId, '[...document.querySelectorAll("#dialogs .row")].map((el) => el.dataset.row)');
  check(
    '播放器四条全局控制都画出来了：播放/暂停、停止、速度倍率、记录',
    ['anim:play', 'anim:stop', 'anim:rate', 'anim:record'].every((id) => rowIds.includes(id)),
    json(rowIds)
  );
  check(
    `驱动量那一组也在（报名、倍率、起点、终点、时长、循环、缓动、当前驱动量、按对象自己的区间，共 ${rowIds.length} 行）`,
    [`anim-${spot.id}`, `animDuration-${spot.id}`, `animLoop-${spot.id}`, `animEase-${spot.id}`, `animValue-${spot.id}`, `animNatural-${spot.id}`].every((id) => rowIds.includes(id)),
    json(rowIds)
  );
  await shoot(cdp, sessionId, 'animate-3-dialog');
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  const closed = await ui(cdp, sessionId);
  check('Esc 关掉对话框：动画不因为开过对话框就自己跑起来（对话框只管填表，播放状态属播放器）', closed.ui.dialog === null && closed.anim.playing === false, json({ dialog: closed.ui.dialog, anim: closed.anim }));
}

/* ------------------------------------------------- 验收：新建参数与画布滑块（2.5） */

/**
 * M5-E1 在真浏览器里的一遍：菜单点出「新建参数」→ 单击画布落下一个参数对象 →
 * 真鼠标按住画布上那条轨道拖到右端 → 中途读一次 → 松手 → 撤一步。
 *
 * 这一段值钱的地方是「中途那一次读」：轨道矩形由渲染层量出来、命中表转抄、状态机拿去做指针换算，
 * 三层在 node 里各自测过，浏览器这只手能不能真的落在轨道上、落上去之后撤销栈有没有多出一格
 * （第 12 章禁止事项 3），只有在这里才一次性见分晓。
 */
async function checkParameter(cdp, sessionId) {
  const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
  const ofType = (rep, type) => rep.objects.filter((o) => o.type === type).map((o) => o.id);
  const valueOf = (rep, id) => {
    const g = geomOf(rep, id);
    if (g.kind !== 'measure') throw new Error(`#${id} 不是度量：${g.kind}`);
    return g;
  };

  await evaluate(cdp, sessionId, '__app.scenario("medial", 0)');

  /* ------------------------------------------------------------ ① 菜单可达 */

  await clickSel(cdp, sessionId, '#menubar button[data-menu="measure"]');
  await clickByText(cdp, sessionId, '#pop', '新建参数');
  const armed = await ui(cdp, sessionId);
  check('度量 → 新建参数 菜单可达，工具随之切过去（这一项是工具表投影出来的，不是手抄的菜单项）', armed.tool === 'parameter', String(armed.tool));
  check('状态栏说清下一步做什么（4.1：没点之前就知道点下去会怎样）', String(armed.status).includes('单击画布'), String(armed.status));

  /* ---------------------------------------------------- ② 一次点击 = 一个参数 */

  const drop = await evaluate(cdp, sessionId, '__app.app.clientOfWorld({ x: 3, y: -4 })');
  const under = await evaluate(
    cdp, sessionId,
    `(() => { const el = document.elementFromPoint(${Math.round(drop.x)}, ${Math.round(drop.y)}); return { canvas: el !== null && el.tagName === 'CANVAS', id: el === null ? null : el.id ?? el.tagName }; })()`
  );
  check(`落点 ${json(drop)} 底下就是画布本体（不是被工具栏或面板压住：压住的话这一下点的是别人）`, under.canvas === true, json(under));
  await clickAt(cdp, sessionId, drop.x, drop.y);
  const made = await ui(cdp, sessionId);
  const pid = ofType(made, PARAMETER).at(-1);
  check(
    '单击画布落出一个参数对象（type 0x0081），并且它就被选上了',
    pid !== undefined && json(made.selection) === json([pid]),
    json({ pid, selection: made.selection, status: made.status, error: made.error, notice: made.notice, tool: made.tool })
  );
  const fresh = valueOf(made, pid);
  check('求值就是它自己的值：默认 1、默认区间 ±10，文本按默认小数位', near(fresh.values[0], 1) && fresh.text === '1.00' && json(fresh.range) === json({ min: -10, max: 10 }), json(fresh));
  const madeLabel = await evaluate(cdp, sessionId, '__app.app.undoLabel()');
  check('构造那一下在撤销栈上占了一格（这是修改型操作，与拖动不同类）', String(madeLabel).includes('参数'), String(madeLabel));

  /* ------------------------------------------------- ③ 对象属性那四格与画布同源 */

  await clickSel(cdp, sessionId, '#menubar button[data-menu="edit"]');
  await clickByText(cdp, sessionId, '#pop', '对象属性…');
  const rowKeys = await evaluate(cdp, sessionId, "[...document.querySelectorAll('#dialogs .row')].map((el) => el.dataset.row)");
  check(
    '对象属性对话框给出那四格，行号按字段而非按顺序认（值 / 最小值 / 最大值 / 步长）',
    ['value', 'min', 'max', 'step'].every((f) => rowKeys.includes(`param-${f}-${pid}`)),
    json(rowKeys.filter((k) => k.startsWith('param-')))
  );
  await pressKey(cdp, sessionId, 'Escape', 'Escape');

  /* ---------------------------------------------------- ④ 真鼠标拖那条轨道 */

  // 建完参数，工具还停在「新建参数」上（画板就是这个手感：连画几个）。滑块归**选择工具**管，
  // 于是先按 V 切回去——这一行同时也是 4.6 那条键在真浏览器里的一次落地
  await pressKey(cdp, sessionId, 'v', 'KeyV');
  const switched = await ui(cdp, sessionId);
  check('按 V 切回选择工具（快捷键真的通到状态机）', switched.tool === 'select', String(switched.tool));

  const track = await evaluate(cdp, sessionId, `__app.app.sliderClientOf(${pid})`);
  const stage = await evaluate(
    cdp, sessionId,
    `(() => { const r = document.querySelector('#stage').getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; })()`
  );
  check(
    `轨道整条在画布里，宽 ${Math.round(track.width)} px：看得见的那些像素就是点得着的那一块（#30 的一次测量）`,
    track !== null && track.width > 40 && track.x >= stage.l && track.x + track.width <= stage.r && track.y >= stage.t && track.y + track.height <= stage.b,
    json({ track, stage })
  );

  const midY = track.y + track.height / 2;
  /** 轨道上的位置：`f` 是 0..1 的分数（端点之外也照样发，测的就是「拖出轨道手还是按着」） */
  const atTrack = (f) => ({ x: Math.round(track.x + track.width * f), y: Math.round(midY) });
  const move = (f, buttons) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...atTrack(f), buttons }, sessionId);

  await move(0.5, 0);
  const start = atTrack(0);
  await cdp.send('Input.dispatchMouseEvent', { ...start, type: 'mousePressed', button: 'left', clickCount: 1, buttons: 1 }, sessionId);
  const grabbed = await ui(cdp, sessionId);
  check(
    '按住轨道那一下进的是「拖滑块」，不是「拖对象」也不是框选（状态栏就报这一件事）',
    String(grabbed.status).includes('滑块'),
    json({ status: grabbed.status, selection: grabbed.selection, start, track, stage })
  );
  for (let i = 1; i <= 6; i++) await move(i / 6, 1);

  const held = await ui(cdp, sessionId);
  check('拖到右端：画布上那个数跟着手走到了区间上端（写的是原始位置，夹取是求值的事）', near(valueOf(held, pid).values[0], 10, 1e-6), json(valueOf(held, pid)));
  check('拖的是数值，不是这个对象：锚点一动不动', json(valueOf(held, pid).anchor) === json(fresh.anchor), json({ a: fresh.anchor, b: valueOf(held, pid).anchor }));
  const heldLabel = await evaluate(cdp, sessionId, '__app.app.undoLabel()');
  check('没松手这六帧一格都不占（禁止事项 3：中间态不进栈，靠的是「松手才发 endParam」）', heldLabel === madeLabel, json({ heldLabel, madeLabel }));
  await shoot(cdp, sessionId, 'parameter-0-thumb-at-max');

  await cdp.send('Input.dispatchMouseEvent', { ...atTrack(1), type: 'mouseReleased', button: 'left', buttons: 0 }, sessionId);
  const letGo = await ui(cdp, sessionId);
  const letLabel = await evaluate(cdp, sessionId, '__app.app.undoLabel()');
  check('松手才记下那一笔，报的是这个对象的名字', /^调整滑块 /.test(String(letLabel)) && letLabel !== madeLabel, String(letLabel));
  check('松手后值还是那一个：撤销条目没把数改回去（endParam 与 live 帧同一个值）', near(valueOf(letGo, pid).values[0], 10, 1e-6), json(valueOf(letGo, pid)));

  /* ---------------------------------------------------------- ⑤ 撤一步、面板同步 */

  await pressKey(cdp, sessionId, 'z', 'KeyZ', MOD.ctrl);
  const undid = await ui(cdp, sessionId);
  check('Ctrl+Z 装回按下之前那个 1：撤销的是 payload 那一格，对象与编号都还在（3.2）', near(valueOf(undid, pid).values[0], 1) && ofType(undid, PARAMETER).length === 1, json(valueOf(undid, pid)));
  await dispatchSelect(cdp, sessionId, [pid]);
  await clickSel(cdp, sessionId, '#menubar button[data-menu="edit"]');
  await clickByText(cdp, sessionId, '#pop', '对象属性…');
  const rowValue = await evaluate(cdp, sessionId, `document.querySelector('#dialogs .row[data-row="param-value-${pid}"] input')?.value ?? null`);
  check('对象属性「值」那一格与画布上是同一个数：两处都读求值结果，没有第二套真值（#29）', rowValue === '1', String(rowValue));
  await pressKey(cdp, sessionId, 'Escape', 'Escape');

  /* ------------------------------------------- ⑥ 区间倒转：求值判无效，界面不崩 */

  await dispatchSelect(cdp, sessionId, [pid]);
  await evaluate(cdp, sessionId, `__app.app.run(${json({ kind: 'object', op: 'param', ids: [pid], field: 'min', value: 20 })})`);
  const flipped = await ui(cdp, sessionId);
  const frozen = valueOf(flipped, pid);
  check(
    '把最小值填到最大值之上：文档原样留着，求值把这一格判成无效并冻结上一次（3.3 的降级，不是崩）',
    flipped.objects.find((o) => o.id === pid).state === 'invalid' && near(frozen.values[0], 1),
    json({ state: flipped.objects.find((o) => o.id === pid).state, g: frozen })
  );
  await pressKey(cdp, sessionId, 'z', 'KeyZ', MOD.ctrl);
  const restored = await ui(cdp, sessionId);
  check('撤回来之后又有效了，轨道也回来了', restored.objects.find((o) => o.id === pid).state === 'valid' && (await evaluate(cdp, sessionId, `__app.app.sliderClientOf(${pid})`)) !== null, json(restored.objects.find((o) => o.id === pid).state));
  await shoot(cdp, sessionId, 'parameter-1-panel-rows');

  const errs = await evaluate(cdp, sessionId, 'window.__errors ?? []');
  check('这一整段没有一个未捕获错误（拖动、撤销、降级三条路都走在同一条链上）', json(errs) === '[]', json(errs));
}

/**
 * M5-E2：构造参数行、迭代表、defaultDecimals 落盘，三条都在真浏览器里过一遍。
 * 场景 `aggregate` 把轨迹 / 迭代 / 参数都装成有效对象，于是这里验的是「行真的改得到 payload」，
 * 而不是只验一张画得出来的空表。
 */
async function checkM5E2(cdp, sessionId) {
  await evaluate(cdp, sessionId, '__app.scenario("aggregate", 0)');
  const rep = await ui(cdp, sessionId);
  const idsOf = (t) => rep.objects.filter((o) => o.type === t).map((o) => o.id);
  const locus = idsOf(LOCUS).at(-1);
  const iter = idsOf(ITERATION).at(-1);
  const param = idsOf(PARAMETER).at(-1);
  const stateOf = (id) => rep.objects.find((o) => o.id === id)?.state;
  check(
    '「aggregate」场景装配出有效的轨迹、迭代与参数（两条聚合求值通路都不是空跑）',
    locus !== undefined && iter !== undefined && param !== undefined && stateOf(locus) === 'valid' && stateOf(iter) === 'valid',
    json({ locus, iter, param, locusState: stateOf(locus), iterState: stateOf(iter) })
  );

  /* ------------------------------------------- ① 构造参数行进对象属性对话框，改一格真的写回 */

  await dispatchSelect(cdp, sessionId, [locus]);
  await clickSel(cdp, sessionId, '#menubar button[data-menu="edit"]');
  await clickByText(cdp, sessionId, '#pop', '对象属性…');
  const rowKeys = await evaluate(cdp, sessionId, "[...document.querySelectorAll('#dialogs .row')].map((el) => el.dataset.row)");
  check(
    '轨迹的三格构造参数进了对象属性（采样段数 / 取样起点 / 取样终点）',
    ['sampleCount', 'tMin', 'tMax'].every((f) => rowKeys.includes(`param-${f}-${locus}`)),
    json(rowKeys.filter((k) => k?.startsWith('param-')))
  );
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  await evaluate(cdp, sessionId, `__app.app.run(${json({ kind: 'object', op: 'param', ids: [locus], field: 'sampleCount', value: 42 })})`);
  await clickSel(cdp, sessionId, '#menubar button[data-menu="edit"]');
  await clickByText(cdp, sessionId, '#pop', '对象属性…');
  const shown = await evaluate(cdp, sessionId, `document.querySelector('#dialogs .row[data-row="param-sampleCount-${locus}"] input')?.value ?? null`);
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  const sampleLabel = await evaluate(cdp, sessionId, '__app.app.undoLabel()');
  check('改采样段数：行读回 42，撤销条目报的是字段名（同一条 op:param 通路）', shown === '42' && String(sampleLabel).includes('采样段数'), json({ shown, sampleLabel }));

  /* ----------------------------------------------------- ② 迭代表不再是 M5 占位 */

  await clickSel(cdp, sessionId, '#menubar button[data-menu="help"]');
  await clickByText(cdp, sessionId, '#pop', '迭代表');
  const opened = await ui(cdp, sessionId);
  check('帮助 → 迭代表… 菜单开出对话框（help:iter 不再是占位）', opened.ui.dialog === 'iterTable', json(opened.ui.dialog));
  const groups = await evaluate(cdp, sessionId, "[...document.querySelectorAll('#dialogs .group')].map((el) => el.dataset.group)");
  check('迭代表只给本页那组迭代开组（判据是 PanelObject.iteration，不是另一份类型清单）', groups.includes(`iter-${iter}`) && groups.length === 1, json(groups));
  const dlgRows = await evaluate(cdp, sessionId, "[...document.querySelectorAll('#dialogs .row')].map((el) => el.dataset.row)");
  check('一组三行：深度 / 深度来源 / 初象与映象', ['iter-depth-', 'iter-source-', 'iter-sets-'].every((p) => dlgRows.includes(`${p}${iter}`)), json(dlgRows));

  /* ------------------------------- ③ 换深度来源：parents 与 params 一起变，深度行随即只读 */

  // 走对话框里那个真的下拉框，而不是脚本直接发动作：验的是「控件 → UiAction → 文档 → 卡片重画」整条链
  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const sel = document.querySelector('#dialogs .row[data-row="iter-source-${iter}"] select');
      sel.value = '${param}';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return sel.value;
    })()`
  );
  const parents = await evaluate(cdp, sessionId, `__app.app.page.scene.parentsOf(${iter})`);
  const depthSource = await evaluate(cdp, sessionId, `__app.app.page.scene.node(${iter}).params.value.depthSource`);
  check('换深度来源：参数成为最后一个父项，depthSource 同步改写（一次定义替换，不留中态）', Number(parents.at(-1)) === param && Number(depthSource) === param, json({ parents, depthSource, param }));
  const readonlyWhy = await evaluate(cdp, sessionId, `document.querySelector('#dialogs .row[data-row="iter-depth-${iter}"] .disabled')?.textContent ?? null`);
  check('深度由参数代管后，那一行变成带理由的只读行而不是灰框', readonlyWhy !== null && String(readonlyWhy).includes('参数'), String(readonlyWhy));
  await shoot(cdp, sessionId, 'iter-table');

  /* ------------------------------------ ④ defaultDecimals 落进 DOCS，撤销把它一起装回 */

  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  await evaluate(cdp, sessionId, `__app.app.run(${json({ kind: 'mode', mode: 'decimals', value: 6 })})`);
  const d6 = await evaluate(cdp, sessionId, '__app.app.page.docs.defaultDecimals');
  check('默认小数位写进 DOCS 那一格（不再是只活在内存里的口径）', d6 === 6, String(d6));
  await pressKey(cdp, sessionId, 'z', 'KeyZ', MOD.ctrl);
  const dUndo = await evaluate(cdp, sessionId, '__app.app.page.docs.defaultDecimals');
  check('撤销把 DOCS 里的小数位一起装回（PageState 的 docs 快照带着它）', dUndo === 2, String(dUndo));

  /* ------------------------------------------------- ⑤ 弓形内部（第 7.4 节） */

  const bowRep = await ui(cdp, sessionId);
  const bowId = bowRep.objects.filter((o) => o.type === BOW_INTERIOR).map((o) => o.id).at(-1);
  const bowGeom = bowId === undefined ? null : bowRep.objects.find((o) => o.id === bowId).geometry;
  check(
    'aggregate 场景装配出有效的弓形内部：几何带 bow 标记，interior 图层真的画了填充与边界',
    bowId !== undefined && bowGeom !== null && bowGeom.bow === true && (bowRep.layers['interior'] ?? 0) >= 2,
    json({ bowId, bowGeom, layers: bowRep.layers })
  );
  const bowLabels = await folderLabelsOf(cdp, sessionId, '弧与内部');
  check(
    '工具文件夹 → 弧与内部 → 弓形内部 可达（菜单栏构造只放基础构造，其余在「更多工具」里）',
    bowLabels.includes('弓形内部'),
    json(bowLabels)
  );

  const errs = await evaluate(cdp, sessionId, 'window.__errors ?? []');
  check('这一整段没有一个未捕获错误（面板行、对话框、父项改写、口径落盘同走一条链）', json(errs) === '[]', json(errs));
}

/* ------------------------------------------------------- 验收：欢迎页与未保存缓存 */

/** 启动先停在欢迎页：这是 VS Code 式入口，不是「进去以后再弹一个开始面板」 */
async function checkWelcomeStart(cdp, sessionId) {
  const start = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const w = document.getElementById('welcome');
      const text = document.getElementById('welcome-recent')?.textContent ?? '';
      return {
        open: w !== null && !w.hidden,
        title: w?.querySelector('h1')?.textContent ?? '',
        actions: [...w.querySelectorAll('.welcome-action:not([hidden])')].map((b) => b.textContent.trim()),
        draft: !document.getElementById('welcome-draft').hidden,
        empty: text.includes('还没有最近文档'),
        refresh: (() => {
          const b = document.querySelector('#welcome [data-welcome="refresh"]');
          return b === null ? null : { label: b.textContent.trim(), visible: !b.hidden && b.offsetParent !== null };
        })()
      };
    })()`
  );
  check(
    '启动先停在欢迎页：标题 + 新建 / 打开 + 最近空态',
    start.open && start.title === '几何画板' && start.actions.some((t) => t.includes('新建')) && start.actions.some((t) => t.includes('打开')) && start.draft === false && start.empty,
    json(start)
  );
  check(
    '欢迎页有常驻的「强制刷新获取最新代码」按钮（部署新版本后不用清站点数据）',
    start.refresh !== null && start.refresh.visible === true && start.refresh.label.includes('强制刷新'),
    json(start.refresh)
  );
  await shoot(cdp, sessionId, 'welcome-0-start');
  await clickSel(cdp, sessionId, '#welcome [data-welcome="new"]');
  const entered = await evaluate(
    cdp,
    sessionId,
    '({ hidden: document.getElementById("welcome").hidden, objects: __app.app.report().objects.length })'
  );
  check('点「新建文档」进入画布，欢迎页收起', entered.hidden === true && entered.objects === 0, json(entered));
}

/**
 * 未保存缓存：编辑后自动落一份草稿；重新打开时欢迎页给出「恢复」；
 * 显式保存过的文档还应在「最近」里。
 */
async function checkWelcomeDraft(cdp, sessionId) {
  await evaluate(cdp, sessionId, '__app.scenario("medial", 0)');
  await sleep(1000);
  const stored = await evaluate(
    cdp,
    sessionId,
    `(() => ({
      draft: localStorage.getItem('dsg.draft.v1') !== null,
      recent: (() => { try { const v = JSON.parse(localStorage.getItem('dsg.recent.v1') ?? '[]'); return Array.isArray(v) ? v.length : 0; } catch { return 0; } })()
    }))()`
  );
  check('编辑停下来后自动写入未保存缓存', stored.draft === true, json(stored));
  check('显式保存过的文档进入「最近」', stored.recent >= 1, json(stored));

  await cdp.send('Page.reload', {}, sessionId);
  await sleep(700);
  await waitFor(cdp, sessionId, 'typeof __app !== "undefined" && !document.getElementById("welcome").hidden');
  const reopened = await evaluate(
    cdp,
    sessionId,
    `(() => ({
      draft: !document.getElementById('welcome-draft').hidden,
      meta: document.querySelector('#welcome-draft .welcome-meta')?.textContent ?? '',
      recent: document.querySelectorAll('#welcome-recent button').length
    }))()`
  );
  check(
    '重新打开时欢迎页给出「恢复未保存的缓存」（带对象数与时间）',
    reopened.draft === true && /个对象/.test(reopened.meta),
    json(reopened)
  );
  check('「最近」列出保存过的文档', reopened.recent >= 1, json(reopened));
  await shoot(cdp, sessionId, 'welcome-1-restore');

  await clickSel(cdp, sessionId, '#welcome-draft');
  await waitFor(cdp, sessionId, 'document.getElementById("welcome").hidden');
  const restored = await evaluate(
    cdp,
    sessionId,
    '({ objects: __app.app.report().objects.length, draft: localStorage.getItem("dsg.draft.v1") })'
  );
  check('恢复缓存后文档回填，草稿被消费掉（不会反复提示）', restored.objects >= 13 && restored.draft === null, json(restored));

  // 首页「清空缓存」：再开一次欢迎页（最近还在），点掉之后两本缓存都应归零、入口自己收起
  await cdp.send('Page.reload', {}, sessionId);
  await sleep(700);
  await waitFor(cdp, sessionId, 'typeof __app !== "undefined" && !document.getElementById("welcome").hidden');
  const beforeClear = await evaluate(
    cdp,
    sessionId,
    `(() => ({
      clear: !document.querySelector('#welcome [data-welcome="clear"]').hidden,
      recent: document.querySelectorAll('#welcome-recent button').length
    }))()`
  );
  check('有缓存时欢迎页显示「清空缓存」', beforeClear.clear === true, json(beforeClear));

  await clickSel(cdp, sessionId, '#welcome [data-welcome="clear"]');
  const cleared = await evaluate(
    cdp,
    sessionId,
    `(() => ({
      draft: localStorage.getItem('dsg.draft.v1'),
      recent: localStorage.getItem('dsg.recent.v1'),
      draftButton: !document.getElementById('welcome-draft').hidden,
      recentButtons: document.querySelectorAll('#welcome-recent button').length,
      empty: (document.getElementById('welcome-recent').textContent ?? '').includes('还没有最近文档'),
      clear: !document.querySelector('#welcome [data-welcome="clear"]').hidden
    }))()`
  );
  check(
    '点「清空缓存」清掉草稿与最近，并收起入口',
    cleared.draft === null &&
      cleared.recent === null &&
      cleared.draftButton === false &&
      cleared.recentButtons === 0 &&
      cleared.empty === true &&
      cleared.clear === false,
    json(cleared)
  );
  await shoot(cdp, sessionId, 'welcome-2-cleared');
}

/**
 * 作图题目新增「圆与线相切」：从欢迎页走真实的表单入口，选线段后生成，
 * 再读回页面上的圆与 A、B，确认距离与切点范围都对。
 */
async function checkProblemTangent(cdp, sessionId) {
  await clickSel(cdp, sessionId, '#welcome [data-welcome="problem"]');
  await waitFor(cdp, sessionId, 'document.getElementById("problem").hidden === false');

  const switched = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const kind = document.querySelector('#problem-list .pc-kind');
      kind.value = 'circleLineTangent';
      kind.dispatchEvent(new Event('change', { bubbles: true }));
      const mode = document.querySelector('#problem-list .pc-mode');
      return {
        options: [...mode.options].map((o) => o.textContent),
        value: mode.value,
        slots: [...document.querySelectorAll('#problem-list .pc-slot input')].map((i) => i.value)
      };
    })()`
  );
  check(
    '作图题目可选「圆与线相切」，线类型含直线 / 线段 / 射线',
    switched.value === 'line' &&
      switched.options.join('|') === '直线|线段|射线' &&
      switched.slots.join('|') === 'a|AB',
    json(switched)
  );

  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const mode = document.querySelector('#problem-list .pc-mode');
      mode.value = 'segment';
      mode.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('[data-problem="generate"]').click();
    })()`
  );
  await waitFor(cdp, sessionId, 'document.getElementById("problem").hidden === true && __app.app.report().objects.length > 0');

  const geom = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const items = [...__app.app.page.items()];
      const circle = items.find((i) => i.style.visible && i.label === 'a' && i.geometry?.kind === 'circle');
      const A = items.find((i) => i.style.visible && i.label === 'A' && i.geometry?.kind === 'point');
      const B = items.find((i) => i.style.visible && i.label === 'B' && i.geometry?.kind === 'point');
      if (!circle || !A || !B) return { missing: true };
      const a = A.geometry.p;
      const b = B.geometry.p;
      const d = { x: b.x - a.x, y: b.y - a.y };
      const n = Math.hypot(d.x, d.y);
      const rel = { x: circle.geometry.center.x - a.x, y: circle.geometry.center.y - a.y };
      return {
        distance: Math.abs(d.x * rel.y - d.y * rel.x) / n,
        r: circle.geometry.r,
        t: (rel.x * d.x + rel.y * d.y) / (n * n),
        segment: items.some((i) => i.style.visible && i.geometry?.kind === 'segment'),
        error: document.getElementById('problem-error').textContent
      };
    })()`
  );
  check(
    '「圆与线段相切」生成后，圆心到 AB 的距离等于半径且切点落在线段内',
    geom.missing !== true &&
      Math.abs(geom.distance - geom.r) < 0.02 &&
      geom.t >= 0 &&
      geom.t <= 1 &&
      geom.segment === true,
    json(geom)
  );
  await shoot(cdp, sessionId, 'problem-tangent');
}

/* ------------------------------------------------------- 验收：演示模式（4.1 / 2.12） */

/**
 * 演示模式的三条承诺：只留拖点与书写、按窗口等比放大、退出还原。
 *
 * 断言分成两层：`scale`/`ink`/`presentation` 查状态；`canvas.width / getBoundingClientRect()`
 * 查像素——画布 CSS 变高而 backing store 没变时，浏览器会把位图竖着拉长，
 * 这类错只有把两组尺寸放在一起比才看得见。
 */
async function checkPresentation(cdp, sessionId) {
  await evaluate(cdp, sessionId, '__app.scenario("medial", 0)');
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  const before = await ui(cdp, sessionId);
  const scale0 = before.viewport.scale;

  await pressKey(cdp, sessionId, 'F5', 'F5');
  await waitFor(cdp, sessionId, '__app.app.presentation === true');
  await waitFor(
    cdp,
    sessionId,
    `(() => {
      const r = document.getElementById('board').getBoundingClientRect();
      return Math.abs(r.width - window.innerWidth) <= 1 && Math.abs(r.height - window.innerHeight) <= 1;
    })()`
  );
  const pres = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const c = document.getElementById('board');
      const r = c.getBoundingClientRect();
      const vp = __app.app.page.viewport;
      return {
        cw: r.width, ch: r.height, bw: c.width, bh: c.height,
        winW: window.innerWidth, winH: window.innerHeight,
        scale: vp.scale, tool: __app.app.report().tool,
        on: __app.app.report().ui.presentation,
        panelHidden: getComputedStyle(document.getElementById('side')).display === 'none',
        toolsHidden: getComputedStyle(document.getElementById('palette')).display === 'none'
      };
    })()`
  );
  check(
    '演示模式：菜单/工具栏/右栏/状态栏全收起，画布铺满窗口',
    pres.on === true && pres.panelHidden && pres.toolsHidden && Math.abs(pres.cw - pres.winW) <= 1 && Math.abs(pres.ch - pres.winH) <= 1,
    json(pres)
  );
  check(
    `演示模式按窗口等比放大（scale ${scale0.toFixed(3)} → ${pres.scale.toFixed(3)}），backing store 与 CSS 同比例、不拉伸`,
    pres.scale > scale0 + 1e-9 && Math.abs(pres.bw / pres.bh - pres.cw / pres.ch) < 0.01,
    json({ scale0, pres })
  );
  check('进入演示模式自动切到选择工具（只有拖点可用）', pres.tool === 'select', String(pres.tool));
  await shoot(cdp, sessionId, 'presentation-0-enter');

  await pressKey(cdp, sessionId, 'c', 'KeyC');
  const toolAfterKey = await evaluate(cdp, sessionId, '__app.app.report().tool');
  check('演示模式里快捷键换不了工具（按 C 仍是选择工具）', toolAfterKey === 'select', String(toolAfterKey));

  const draw = async (x0, y0, x1, y1) => {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', clickCount: 1, buttons: 1 }, sessionId);
    for (let i = 1; i <= 6; i++) {
      await cdp.send(
        'Input.dispatchMouseEvent',
        { type: 'mouseMoved', x: Math.round(x0 + ((x1 - x0) * i) / 6), y: Math.round(y0 + ((y1 - y0) * i) / 6), button: 'left', buttons: 1 },
        sessionId
      );
    }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', clickCount: 1, buttons: 0 }, sessionId);
  };

  /* 白板工具条：选择 / 笔 / 橡皮 / 撤销，默认选择档 */
  const wbBar = await evaluate(
    cdp,
    sessionId,
    `(() => ({
      hidden: document.getElementById('whiteboard').hidden,
      buttons: document.querySelectorAll('#whiteboard [data-wb]').length,
      palette: !document.getElementById('wb-palette').hidden,
      mode: __app.app.report().ui.wbMode
    }))()`
  );
  check(
    '演示模式底部出现白板工具条（选择 / 笔 / 橡皮 / 文字 / 撤销 / 退出），默认停在选择档',
    wbBar.hidden === false && wbBar.buttons === 6 && wbBar.palette === false && wbBar.mode === 'select',
    json(wbBar)
  );

  // 选择档：空白处拖动不写字，只有落在点上才拖得动
  await draw(700, 600, 772, 564);
  const selectDrag = await evaluate(cdp, sessionId, '__app.app.report().ui.ink');
  check('选择档空白拖动不写字（这一档只允许拖点）', selectDrag === 0, String(selectDrag));

  // 点「笔」：进入书写并展开色板
  await clickSel(cdp, sessionId, '#whiteboard [data-wb="pen"]');
  const penState = await evaluate(
    cdp,
    sessionId,
    '({ mode: __app.app.report().ui.wbMode, palette: !document.getElementById("wb-palette").hidden, pressed: document.querySelector(\'#whiteboard [data-wb="pen"]\').getAttribute("aria-pressed") })'
  );
  check('点「笔」进入书写档并展开色板（选中态是绿色）', penState.mode === 'pen' && penState.palette === true && penState.pressed === 'true', json(penState));

  await clickSel(cdp, sessionId, '#whiteboard [data-wb-color="#2f6fd0"]');
  await clickSel(cdp, sessionId, '#whiteboard [data-wb-width="7"]');
  const inkStyle = await evaluate(cdp, sessionId, '({ color: __app.app.report().ui.inkColor, width: __app.app.report().ui.inkWidth })');
  check('色板与粗细能改：蓝色 + 粗笔', inkStyle.color === '#2f6fd0' && inkStyle.width === 7, json(inkStyle));
  await shoot(cdp, sessionId, 'presentation-0-palette');

  await draw(700, 600, 772, 564);
  await waitFor(cdp, sessionId, '__app.app.report().ui.ink >= 1');
  const stroke = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const it = __app.app.page.items().find((i) => i.geometry?.kind === 'ink');
      if (it === undefined) return null;
      const g = it.geometry;
      return {
        color: '#' + ((g.color >>> 8) & 0xffffff).toString(16).padStart(6, '0'),
        width: g.width * __app.app.page.viewport.scale,
        points: g.points.length
      };
    })()`
  );
  const inkCount = await evaluate(cdp, sessionId, '__app.app.report().ui.ink');
  await shoot(cdp, sessionId, 'presentation-0-ink');
  check(
    '书写的颜色与粗细跟着色板落进笔迹对象（笔记随文档保存，退出时才能选保存）',
    inkCount === 1 && stroke !== null && stroke.color === '#2f6fd0' && Math.abs(stroke.width - 7) < 0.01 && stroke.points > 1,
    json({ inkCount, stroke })
  );

  await clickSel(cdp, sessionId, '#whiteboard [data-wb="undo"]');
  await waitFor(cdp, sessionId, '__app.app.report().ui.ink === 0');
  const undoState = await evaluate(cdp, sessionId, '({ ink: __app.app.report().ui.ink, disabled: document.querySelector(\'#whiteboard [data-wb="undo"]\').disabled })');
  check('「撤销」撤掉刚才那一笔，撤到检查点后按钮变灰', undoState.ink === 0 && undoState.disabled === true, json(undoState));

  // 两笔 → 橡皮（默认整笔）擦掉其中一笔
  await draw(700, 600, 772, 564);
  await draw(150, 560, 230, 600);
  await waitFor(cdp, sessionId, '__app.app.report().ui.ink === 2');
  await clickSel(cdp, sessionId, '#whiteboard [data-wb="eraser"]');
  const eraserPanel = await evaluate(
    cdp,
    sessionId,
    `(() => ({
      open: !document.getElementById('wb-eraser').hidden,
      mode: __app.app.report().ui.wbEraseMode,
      strokePressed: document.querySelector('#wb-eraser [data-wb-erase="stroke"]').getAttribute('aria-pressed'),
      palette: !document.getElementById('wb-palette').hidden,
      hint: document.querySelectorAll('#wb-eraser .wb-eraser-hint').length
    }))()`
  );
  check(
    '「橡皮」展开：整笔/像素两档、默认整笔，且没有「滑动清除笔迹」提示',
    eraserPanel.open === true && eraserPanel.mode === 'stroke' && eraserPanel.strokePressed === 'true' && eraserPanel.palette === false && eraserPanel.hint === 0,
    json(eraserPanel)
  );
  await draw(736, 582, 736, 582);
  const afterErase = await evaluate(cdp, sessionId, '__app.app.report().ui.ink');
  check('整笔擦除：碰到的那一笔整条消失（另一笔保留）', afterErase === 1, String(afterErase));

  // 像素擦除：只挖掉经过的那一段，一条笔画断成两截
  await clickSel(cdp, sessionId, '#whiteboard [data-wb="eraser"]');
  await clickSel(cdp, sessionId, '#wb-eraser [data-wb-erase="pixel"]');
  const pixelMode = await evaluate(cdp, sessionId, '__app.app.report().ui.wbEraseMode');
  check('橡皮可以切到像素擦除', pixelMode === 'pixel', String(pixelMode));
  await draw(190, 580, 190, 580);
  const split = await evaluate(cdp, sessionId, `(() => ({
    count: __app.app.report().ui.ink,
    runs: __app.app.page.items().filter((i) => i.geometry?.kind === 'ink').map((i) => i.geometry.points.length)
  }))()`);
  check('像素擦除把一笔挖成两段（整笔擦除做不到）', split.count === 2 && split.runs.length === 2 && split.runs.every((n) => n > 2), json(split));

  await clickSel(cdp, sessionId, '#whiteboard [data-wb="eraser"]');
  await shoot(cdp, sessionId, 'presentation-0-eraser');
  await clickSel(cdp, sessionId, '#wb-eraser [data-wb-clear]');
  const pending = await evaluate(
    cdp,
    sessionId,
    `(() => ({
      ink: __app.app.report().ui.ink,
      pending: __app.app.report().ui.wbClearPending,
      label: document.querySelector('#wb-eraser [data-wb-clear]').textContent
    }))()`
  );
  check(
    '「一键清屏」第一次点击只进入确认态，笔迹还在',
    pending.ink > 0 && pending.pending === true && pending.label.includes('确认'),
    json(pending)
  );
  await clickSel(cdp, sessionId, '#wb-eraser [data-wb-clear]');
  await waitFor(cdp, sessionId, '__app.app.report().ui.ink === 0');
  const cleared = await evaluate(cdp, sessionId, '({ ink: __app.app.report().ui.ink, disabled: document.querySelector(\'#wb-eraser [data-wb-clear]\').disabled })');
  check('确认后「一键清屏」清掉全部笔迹，清空后按钮变灰', cleared.ink === 0 && cleared.disabled === true, json(cleared));

  // 回到选择档拖点：仍然可用，且拖动量按当前 scale 折算回世界坐标
  await clickSel(cdp, sessionId, '#whiteboard [data-wb="select"]');
  const point = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const app = __app.app;
      const vp = app.page.viewport;
      const g = app.page.items().find((it) => it.id === 1).geometry;
      return { x: g.p.x, y: g.p.y, sx: (g.p.x - vp.origin.x) * vp.scale, sy: (vp.origin.y - g.p.y) * vp.scale, scale: vp.scale };
    })()`
  );
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(point.sx), y: Math.round(point.sy), button: 'left', clickCount: 1, buttons: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(point.sx) + 40, y: Math.round(point.sy), button: 'left', buttons: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(point.sx) + 40, y: Math.round(point.sy), button: 'left', clickCount: 1, buttons: 0 }, sessionId);
  const moved = await evaluate(cdp, sessionId, "__app.app.page.items().find((it) => it.id === 1).geometry.p.x");
  const expect = point.x + 40 / point.scale;
  check('演示模式里拖动点真的移动了（且只移动点，不改工具）', Math.abs(moved - expect) < 0.6, json({ before: point.x, moved, expect }));

  await pressKey(cdp, sessionId, 'F5', 'F5');
  // 演示期间动过文档（拖了点、写了又清掉笔迹），退出前必须先问三选一
  await waitFor(cdp, sessionId, `__app.app.report().ui.dialog === 'presentExit'`);
  const exitAsk = await evaluate(
    cdp,
    sessionId,
    `(() => ({
      dialog: __app.app.report().ui.dialog,
      labels: [...document.querySelectorAll('#dialogs button')].map((b) => b.textContent)
    }))()`
  );
  check(
    '退出演示先问「保存 / 不保存 / 取消」，不直接退出',
    exitAsk.dialog === 'presentExit' &&
      ['保存改动并退出', '不保存（撤销演示期间的改动）', '取消'].every((t) => exitAsk.labels.includes(t)),
    json(exitAsk)
  );
  await clickByText(cdp, sessionId, '#dialogs', '不保存（撤销演示期间的改动）');
  await waitFor(cdp, sessionId, '__app.app.presentation === false');
  const after = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const c = document.getElementById('board');
      const r = c.getBoundingClientRect();
      return { scale: __app.app.page.viewport.scale, ink: __app.app.report().ui.ink, bw: c.width, bh: c.height, cw: r.width, ch: r.height, wbHidden: document.getElementById('whiteboard').hidden };
    })()`
  );
  check('退出演示：相机还原、笔迹清空、白板工具条收起', Math.abs(after.scale - scale0) < 1e-9 && after.ink === 0 && after.wbHidden === true, json({ scale0, after }));
  check('退出演示后画布仍不拉伸（backing store 与 CSS 同比例）', Math.abs(after.bw / after.bh - after.cw / after.ch) < 0.01, json(after));
}

/* ------------------------------------------------------- 验收：M6 写出侧（#126） */

/**
 * 文件 › 保存 / 导出图片、编辑 › 复制为图片。
 * headless 里没有「下载目录」可查，所以 `App.report().download` 把最近一次字节原样带出来：
 * 断言直接在页面里 `read()` / `write()` 装回、核 PNG 签名，比钩 CDP 的下载事件稳。
 */
async function checkM6Export(cdp, sessionId) {
  await evaluate(cdp, sessionId, '__app.scenario("aggregate", 0)');
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  const rep0 = await ui(cdp, sessionId);
  const cw = rep0.viewport.size.width;
  const ch = rep0.viewport.size.height;

  /* ① 菜单开出真对话框，不再是「这一步还没有接通」那张卡片 */
  await clickSel(cdp, sessionId, '#menubar button[data-menu="file"]');
  await clickByText(cdp, sessionId, '#pop', '导出图片');
  const dlg = await evaluate(cdp, sessionId, '__app.app.report().ui.dialog');
  const heading = await evaluate(cdp, sessionId, "document.querySelector('#dialogs .dialog h2')?.textContent ?? null");
  check('文件 › 导出图片… 菜单开出真对话框（不再是「这一步还没有接通」）', dlg === 'exportPng' && heading === '导出图片', json({ dlg, heading }));

  /* ② 默认 PNG 1×：字节是合法 PNG，IHDR 宽高 == 画布 CSS 尺寸。PNG 走 canvas.toBlob，是异步的 */
  const seq0 = await evaluate(cdp, sessionId, '__app.app.report().download?.seq ?? 0');
  await clickSel(cdp, sessionId, '#dialogs [data-act="export-image"]');
  await waitFor(cdp, sessionId, `(__app.app.report().download?.seq ?? 0) > ${seq0}`);
  const png1 = await pngInfo(cdp, sessionId);
  check('默认导出 PNG：字节合法，IHDR 的宽高与画布 CSS 尺寸一致', png1.sig === true && png1.w === cw && png1.h === ch, json({ png1, cw, ch }));

  /* ③ 2× 倍率：只改分辨率，不改视口、不改路径 */
  const seq1 = png1.seq ?? 0;
  await evaluate(cdp, sessionId, "document.querySelector('#dialogs select[data-field=\"scale\"]').value = '2'");
  await clickSel(cdp, sessionId, '#dialogs [data-act="export-image"]');
  await waitFor(cdp, sessionId, `(__app.app.report().download?.seq ?? 0) > ${seq1}`);
  const png2 = await pngInfo(cdp, sessionId);
  check('分辨率倍率 2×：PNG 宽高各翻倍（重放同一帧，不是把位图拉大）', png2.sig === true && png2.w === cw * 2 && png2.h === ch * 2, json({ png2, cw, ch }));

  /* ④ SVG：矢量、按图层分组、真的有路径 */
  await evaluate(cdp, sessionId, "document.querySelector('#dialogs select[data-field=\"format\"]').value = 'svg'");
  await clickSel(cdp, sessionId, '#dialogs [data-act="export-image"]');
  const svg = await svgInfo(cdp, sessionId);
  check(
    'SVG 导出：mime 正确、带 xmlns / viewBox、按 data-layer 分组且有 path 元素',
    svg.mime === 'image/svg+xml' && svg.svg === true && svg.viewBox === true && svg.layers.length > 0 && svg.paths > 0,
    json(svg)
  );
  const nonzero = Object.entries(rep0.layers).filter(([, n]) => n > 0).map(([k]) => k);
  check(
    'SVG 的图层集合等于这一帧真的画了东西的图层（保留结构，不空开组）',
    nonzero.every((k) => svg.layers.includes(k)) && svg.layers.every((k) => nonzero.includes(k)),
    json({ svgLayers: svg.layers, nonzero })
  );

  /* ④.5 改对象属性 → 保存：数字样式行不能只改输入框，必须写进文档并进 .gsb。
     这一条钉的是 row_control 的 `withValue`：样式动作若把新值放进 `value` 而 `style` 仍是旧值，
     界面看着改了、保存出来还是原样（用户看到的就是「改了属性保存不了」） */
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  await dispatchSelect(cdp, sessionId, [1]);
  const pointBefore = await evaluate(cdp, sessionId, '__app.app.page.styleOf(1).pointSize');
  const edited = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const input = document.querySelector('#props [data-row="pointSize-1"] input');
      if (input === null) return false;
      input.value = '7';
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`
  );
  const pointAfter = await evaluate(cdp, sessionId, '__app.app.page.styleOf(1).pointSize');
  check('右栏「点大小」改成 7 后真的写进文档（不是只改了输入框）', edited === true && pointBefore !== 7 && pointAfter === 7, json({ pointBefore, pointAfter }));

  // 下拉框给的是字符串 `"1"`；写回样式时必须还原成数字，否则保存时 u8 编码会抛 RangeError。
  // 先 blur：属性面板在焦点还在输入框里时会推迟重建（正在打字），不 blur 就选不到 #3 的行
  await evaluate(cdp, sessionId, 'document.activeElement?.blur()');
  await dispatchSelect(cdp, sessionId, [3]);
  const lineBefore = await evaluate(cdp, sessionId, '__app.app.page.styleOf(3).lineStyle');
  const lineEdited = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const select = document.querySelector('#props [data-row="lineStyle-3"] select');
      if (select === null) return false;
      select.value = '1';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`
  );
  const lineAfter = await evaluate(cdp, sessionId, '__app.app.page.styleOf(3).lineStyle');
  check(
    '「线型」下拉选虚线后写回的是数字 1（字符串会让 .gsb 的 u8 编码当场失败）',
    lineEdited === true && lineBefore !== 1 && lineAfter === 1,
    json({ lineBefore, lineAfter, type: typeof lineAfter })
  );

  // 标签行改的是 `text` 而不是 `value`：写成后者时输入框里的字永远落不进文档
  await evaluate(cdp, sessionId, 'document.activeElement?.blur()');
  await dispatchSelect(cdp, sessionId, [1]);
  const labelEdited = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const input = document.querySelector('#props [data-row="label-1"] input');
      if (input === null) return false;
      input.value = 'A′';
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`
  );
  const labelAfter = await evaluate(cdp, sessionId, "__app.app.page.items().find((it) => it.id === 1).label");
  check('右栏「标签文字」改成 A′ 后真的写进文档', labelEdited === true && labelAfter === 'A′', json({ labelEdited, labelAfter }));

  /* ⑤ 保存 .dsg：读回来逐字段对，再写回去逐字节对 */
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  await clickSel(cdp, sessionId, '#menubar button[data-menu="file"]');
  await clickByText(cdp, sessionId, '#pop', '另存为');
  await clickSel(cdp, sessionId, '#dialogs [data-act="save-gsb"]');
  const gsb = await gsbInfo(cdp, sessionId);
  check(
    '保存 .dsg：GSKB 头、read() 装回的页数与对象数、零 fault 都与当前文档一致',
    gsb.magic === 'GSKB' && gsb.faults === 0 && gsb.pages === rep0.page.count && gsb.objects === rep0.objects.length,
    json(gsb)
  );
  check('改过的点大小随 .dsg 一起落盘（读回来还是 7）', gsb.pointSize === 7, json(gsb));
  check('改过的线型随 .dsg 一起落盘（读回来还是数字 1）', gsb.lineStyle === 1, json(gsb));
  check('改过的标签文字随 .dsg 一起落盘（读回来还是 A′）', gsb.label1 === 'A′', json(gsb));
  check('write(read(bytes)) 逐字节相等（第 9 章的往返口径在真浏览器里也成立）', gsb.roundtrip === true, json(gsb));

  /* ⑥ 复制为图片：共用编码器，权限没给也要说话 */
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  await clickSel(cdp, sessionId, '#menubar button[data-menu="edit"]');
  await clickByText(cdp, sessionId, '#pop', '复制为图片');
  await clickSel(cdp, sessionId, '#dialogs [data-act="copy-image"]');
  await waitFor(cdp, sessionId, "__app.app.report().notice !== ''");
  const notice = await evaluate(cdp, sessionId, '__app.app.report().notice');
  check('复制为图片：给了明确反馈（成功或权限退路），不是静默', /PNG|剪贴板|复制/.test(String(notice)), String(notice));

  /* ⑦ 台账：写出侧四项摘掉，打开仍占位但说清归下一段 */
  const pending = await evaluate(cdp, sessionId, "(async () => (await import('/src/ui/menu.ts')).collectPending().map((p) => p.key))()");
  check('pending 台账为空：文件菜单五项全部接通，且没有悄悄变回占位', Array.isArray(pending) && pending.length === 0, json(pending));
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  await clickSel(cdp, sessionId, '#menubar button[data-menu="file"]');
  await clickByText(cdp, sessionId, '#pop', '导出图片');
  const pdfInBrowser = await evaluate(cdp, sessionId, "document.querySelector('#dialogs [data-act=\"export-pdf\"]') !== null");
  check('浏览器里不摆「导出 PDF」按钮：没有 printToPDF 的平台不给死按钮（#97）', pdfInBrowser === false, String(pdfInBrowser));
  await pressKey(cdp, sessionId, 'Escape', 'Escape');

  const errs = await evaluate(cdp, sessionId, 'window.__errors ?? []');
  check('这一整段没有一个未捕获错误（编码、下载、剪贴板同走一条链）', json(errs) === '[]', json(errs));
}

/* -------------------------------------------------- 验收：M6 读入侧（#126） */

/**
 * 文件 › 打开…：浏览器里往常驻 `<input type="file">` 注入真实 File，走完
 * change → readGsbFile → App.openGsb → read() → Document.fromGsb 整条链。
 * Electron 侧同一条链由 `desktop/verify.mjs` 第 3 条钉住——两边共用同一个 `read()`。
 */
async function checkM6Open(cdp, sessionId) {
  await evaluate(cdp, sessionId, '__app.scenario("aggregate", 0)');
  await pressKey(cdp, sessionId, 'Escape', 'Escape');

  /* ① 菜单开出真对话框 */
  await clickSel(cdp, sessionId, '#menubar button[data-menu="file"]');
  await clickByText(cdp, sessionId, '#pop', '打开');
  const dlg = await evaluate(cdp, sessionId, '__app.app.report().ui.dialog');
  const heading = await evaluate(cdp, sessionId, "document.querySelector('#dialogs .dialog h2')?.textContent ?? null");
  const hasInput = await evaluate(cdp, sessionId, "document.querySelector('#dialogs input[data-field=\"gsb-file\"]') !== null");
  check('文件 › 打开… 菜单开出真对话框（标题 + 常驻 file input，不再是占位卡片）',
    dlg === 'open' && heading === '打开文档' && hasInput === true, json({ dlg, heading, hasInput }));
  const accept = await evaluate(cdp, sessionId, `[
    document.querySelector('#dialogs input[data-field="gsb-file"]')?.accept,
    document.getElementById('welcome-file')?.accept
  ].join('|')`);
  check('打开对话框与欢迎页的文件选择器都只收 .dsg',
    accept === '.dsg,application/octet-stream|.dsg,application/octet-stream', String(accept));

  /* ② 真实 File 往返：先造一格确定的撤销记录与一格碎片，再打开一份「改过页名」的字节 */
  const r = await evaluate(cdp, sessionId, `(async () => {
    const app = __app.app;
    const { read, write } = await import('/src/io/gsb/doc.ts');
    const objs = app.report().objects;
    // paste 可能因落点重合被「快照等价免记账」跳过（#98），改用已验证必定进栈的 op:'param'
    const locus = objs.find((o) => o.type === 0x0060)?.id;
    if (locus !== undefined) app.run({ kind: 'object', op: 'param', ids: [locus], field: 'sampleCount', value: 42 });
    const any = objs[0]?.id;
    if (any !== undefined) app.run({ kind: 'object', op: 'select', ids: [any] });
    app.run({ kind: 'selection', op: 'copy' });
    const before = app.report();
    // 这两个是活查询，必须在打开**之前**快照：放到 return 里再取，读到的已经是打开后的状态了
    const beforeState = { undo: app.undoLabel(), frag: app.fragment() !== null };

    // 只改页名、不动对象：既能证明「文档真的被换掉」，又不会因删掉父对象而引入 dropped
    const parsed = read(app.exports.gsb());
    const trimmed = structuredClone(parsed.value.doc);
    trimmed.pages[0].name = 'M6-换过的页';
    const bytes = write(trimmed);

    const input = document.querySelector('#dialogs input[data-field="gsb-file"]');
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'roundtrip.dsg', { type: 'application/octet-stream' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 100 && app.report().open === null; i++) await new Promise((r) => setTimeout(r, 20));
    const after = app.report();
    return {
      before: { objects: before.objects.length, ...beforeState },
      open: after.open,
      after: { objects: after.objects.length, names: after.page.names, undo: app.undoLabel(), frag: app.fragment() !== null }
    };
  })()`);
  check('打开 .dsg：对象数逐字段不变，且换过的页名真的进了新文档（不是「点了没反应」）',
    r.open?.ok === true && r.after.objects === r.before.objects && r.after.names[0] === 'M6-换过的页', json(r));
  check('换纸清时间线、但会话剪贴板仍在（#110 / #126）',
    r.before.frag === true && r.after.frag === true && r.before.undo !== null && r.after.undo === null,
    json({ before: r.before, after: r.after }));

  /* ③ 损坏字节：硬错误转成「打不开」的一句说明，文档原样保留 */
  const bad = await evaluate(cdp, sessionId, `(async () => {
    const app = __app.app;
    const input = document.querySelector('#dialogs input[data-field="gsb-file"]');
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array([1, 2, 3, 4, 5])], 'bad.dsg'));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 100 && app.report().open?.ok !== false; i++) await new Promise((r) => setTimeout(r, 20));
    return { open: app.report().open, objects: app.report().objects.length };
  })()`);
  check('损坏文件：read() 硬错误转成「打不开」的说明，文档原样保留（8.8 的宽容）',
    bad.open?.ok === false && String(bad.open.message).includes('打不开') && bad.objects === r.after.objects,
    json(bad));

  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  const errs = await evaluate(cdp, sessionId, 'window.__errors ?? []');
  check('这一整段没有一个未捕获错误（读入、重建、容错同走一条链）', json(errs) === '[]', json(errs));
}

/* ------------------------------------------- 验收：专业三角形构造（#129） */

/**
 * 六个新构造在真浏览器里装配、渲染、拖动。
 * 期望值不在脚本里硬编码：页内动态载入 `geometry/triangle.ts` 的同一份公式来比对，
 * 于是这里验的是「求值器 → 场景 → 显示列表」这条接线，公式本身由 node 单测钉住。
 */
async function checkTriangle(cdp, sessionId) {
  await evaluate(cdp, sessionId, '__app.scenario("triangle", 0)');

  const geo = await evaluate(cdp, sessionId, `(async () => {
    const t = await import('/src/core/geometry/triangle.ts');
    const rep = __app.app.report();
    const A = { x: 0, y: 0 }, B = { x: 4, y: 0 }, C = { x: 0, y: 3 }, P = { x: 1.2, y: 1 };
    const near = (a, b, tol = 1e-9) => !!a && !!b && Math.abs(a.x - b.x) < tol && Math.abs(a.y - b.y) < tol;
    const of = (type) => rep.objects.filter((o) => o.type === type);
    const K = of(0x0006)[0], H = of(0x0008)[0], I = of(0x0009)[0];
    const O = of(0x000a)[0], Q = of(0x0007)[0], S = of(0x0023)[0];
    const all = [K, H, I, O, Q, S];
    const dir = S ? { x: S.geometry.b.x - S.geometry.a.x, y: S.geometry.b.y - S.geometry.a.y } : null;
    return {
      count: all.filter((x) => x !== undefined).length,
      valid: all.every((x) => x !== undefined && x.state === 'valid'),
      K: near(K?.geometry?.p, t.symmedianPoint(A, B, C).value),
      H: near(H?.geometry?.p, t.orthocenter(A, B, C).value),
      I: near(I?.geometry?.p, t.incenter(A, B, C).value),
      O: near(O?.geometry?.p, t.circumcenter(A, B, C).value),
      Q: near(Q?.geometry?.p, t.isogonalConjugate(A, B, C, P).value),
      S: near(dir, t.symmedianDir(A, B, C).value)
    };
  })()`);
  check('triangle 场景装配出六个有效的专业构造对象', geo.count === 6 && geo.valid === true, json(geo));
  check('陪位中线 / 陪位点 / 等角共轭点的几何与 triangle.ts 公式一致', geo.S && geo.K && geo.Q, json(geo));
  check('垂心 / 内心 / 外心的几何与公式一致', geo.H && geo.I && geo.O, json(geo));

  /* 构造类工具的入口在工具文件夹（菜单栏「构造」只放基础构造）：六项仍是 ALL_TOOLS 的投影 */
  const centerLabels = await folderLabelsOf(cdp, sessionId, '三角形的心');
  const lineLabels = await folderLabelsOf(cdp, sessionId, '三角形的线与圆');
  const labels = [...centerLabels, ...lineLabels];
  const wanted = ['陪位中线', '陪位点', '等角共轭点', '垂心', '内心', '外心'];
  check('工具文件夹里六项专业构造可达（工具表投影，不是手抄菜单项）',
    wanted.every((w) => labels.some((l) => l.includes(w))), json(labels));

  /* 真实 pointer 事件拖 B 之后，六个对象一起重算 */
  const drag = await evaluate(cdp, sessionId, `(async () => {
    const t = await import('/src/core/geometry/triangle.ts');
    const rep = await __app.scenario('triangle', 1);
    const A = { x: 0, y: 0 }, B = { x: 5, y: 0 }, C = { x: 0, y: 3 };
    const near = (a, b, tol = 1e-9) => !!a && !!b && Math.abs(a.x - b.x) < tol && Math.abs(a.y - b.y) < tol;
    const of = (type) => rep.objects.filter((o) => o.type === type);
    const types = [0x0023, 0x0006, 0x0007, 0x0008, 0x0009, 0x000a];
    return {
      movedB: rep.objects.some((o) => o.type === 0x0001 && near(o.geometry?.p, B, 1e-6)),
      K: near(of(0x0006)[0]?.geometry?.p, t.symmedianPoint(A, B, C).value),
      H: near(of(0x0008)[0]?.geometry?.p, t.orthocenter(A, B, C).value),
      O: near(of(0x000a)[0]?.geometry?.p, t.circumcenter(A, B, C).value),
      allValid: types.flatMap((x) => of(x)).every((o) => o.state === 'valid')
    };
  })()`);
  check('真实 pointer 拖动顶点 B 后，陪位点 / 垂心 / 外心同步重算且六个对象仍有效',
    drag.movedB && drag.K && drag.H && drag.O && drag.allValid, json(drag));

  const errs = await evaluate(cdp, sessionId, 'window.__errors ?? []');
  check('这一整段没有一个未捕获错误', json(errs) === '[]', json(errs));
}

/* ------------------------------------------- 验收：M8 预设工具扩展（#130） */

/**
 * 十四个高级构造在真浏览器里装配、渲染、拖动。
 * 期望值由页内动态载入的 `geometry/advanced.ts` 同一份公式算出，不硬编码在脚本里；
 * 公式本身由 `test/core/advanced.test.ts` 的已知值与几何性质钉住。
 */
async function checkAdvanced(cdp, sessionId) {
  await evaluate(cdp, sessionId, '__app.scenario("advanced", 0)');

  const geo = await evaluate(cdp, sessionId, `(async () => {
    const F = await import('/src/core/geometry/advanced.ts');
    const rep = __app.app.report();
    const A = { x: 0, y: 0 }, B = { x: 4, y: 0 }, C = { x: 0, y: 3 };
    const p = { x: 1, y: 0 }, d = { x: 4, y: 4 };
    const onPt = rep.objects.find((o) => o.type === 0x0002)?.geometry?.p ?? { x: 4.5, y: 1.5 };
    const c1 = { kind: 'circle', center: { x: 0, y: 0 }, r: 4 };
    const c2 = { kind: 'circle', center: { x: 0, y: 3 }, r: Math.sqrt(17) };
    const near = (a, b, t = 1e-6) => !!a && !!b && Math.abs(a.x - b.x) < t && Math.abs(a.y - b.y) < t;
    const of = (t) => rep.objects.filter((o) => o.type === t)[0];
    const T = [A, B, C];
    const ptEq = (o, r) => near(o?.geometry?.p, r.ok ? r.value : null);
    const lineEq = (o, r) => { const g = o?.geometry, l = r.ok ? r.value : null; return !!g && !!l && near(g.a, l.a) && near(g.b, l.b); };
    const circEq = (o, r) => { const g = o?.geometry, c = r.ok ? r.value : null; return !!g && !!c && near(g.center, c.center) && Math.abs(g.r - c.r) < 1e-6; };
    const types = [0x0014, 0x0015, 0x0016, 0x0017, 0x0018, 0x0019, 0x001a, 0x0024, 0x0025, 0x0026, 0x0027, 0x0033, 0x0034, 0x0035];
    return {
      count: types.filter((t) => of(t) !== undefined).length,
      valid: types.every((t) => of(t)?.state === 'valid'),
      points: [
        ptEq(of(0x0014), F.centroid(T)), ptEq(of(0x0015), F.excenter(T)),
        ptEq(of(0x0016), F.gergonnePoint(T)), ptEq(of(0x0017), F.nagelPoint(T)),
        ptEq(of(0x0018), F.harmonicConjugate([A, B, p])),
        ptEq(of(0x0019), F.inversePoint([A, B, d])),
        ptEq(of(0x001a), F.spiralCenter([A, B, C, d]))
      ].every(Boolean),
      lines: [
        lineEq(of(0x0024), F.eulerLine(T)),
        lineEq(of(0x0025), F.simsonLine([A, B, C, onPt])),
        lineEq(of(0x0026), F.radicalAxis(c1, c2)),
        lineEq(of(0x0027), F.polarLine(c1, d))
      ].every(Boolean),
      circles: [
        circEq(of(0x0033), F.circumcircle(T)),
        circEq(of(0x0034), F.incircle(T)),
        circEq(of(0x0035), F.ninePointCircle(T))
      ].every(Boolean)
    };
  })()`);
  check('advanced 场景装配出十四个有效的高级构造对象', geo.count === 14 && geo.valid === true, json(geo));
  check('七个点类构造（重心 / 旁心 / 两切点心 / 调和 / 反演 / 螺旋相似）与公式一致', geo.points === true, json(geo));
  check('四条专业线（欧拉 / 西姆松 / 根轴 / 极线）与公式一致', geo.lines === true, json(geo));
  check('三个三角形圆（外接 / 内切 / 九点）与公式一致', geo.circles === true, json(geo));

  /* 构造类工具的入口在工具文件夹（菜单栏「构造」只放基础构造）：十四项是 ALL_TOOLS 的投影 */
  const advancedCenters = await folderLabelsOf(cdp, sessionId, '三角形的心');
  const advancedLines = await folderLabelsOf(cdp, sessionId, '三角形的线与圆');
  const advancedProjective = await folderLabelsOf(cdp, sessionId, '射影与反演');
  const labels = [...advancedCenters, ...advancedLines, ...advancedProjective];
  const wanted = ['重心', '旁心', '葛尔刚点', '纳格尔点', '外接圆', '内切圆', '九点圆', '欧拉线',
    '调和共轭点', '反演点', '螺旋相似中心', '西姆松线', '根轴', '极线'];
  check('工具文件夹里十四项预设构造可达（工具表投影，不是手抄菜单项）',
    wanted.every((w) => labels.some((l) => l.includes(w))), json(labels));

  /* 真实 pointer 拖动 B 后，十四个对象一起重算；外接圆上的附着点跟着圆走，Simson 前提仍成立 */
  const drag = await evaluate(cdp, sessionId, `(async () => {
    const F = await import('/src/core/geometry/advanced.ts');
    const rep = await __app.scenario('advanced', 1);
    const A = { x: 0, y: 0 }, B = { x: 5, y: 0 }, C = { x: 0, y: 3 };
    const near = (a, b, t = 1e-6) => !!a && !!b && Math.abs(a.x - b.x) < t && Math.abs(a.y - b.y) < t;
    const of = (t) => rep.objects.filter((o) => o.type === t)[0];
    const types = [0x0014, 0x0015, 0x0016, 0x0017, 0x0018, 0x0019, 0x001a, 0x0024, 0x0025, 0x0026, 0x0027, 0x0033, 0x0034, 0x0035];
    const g = F.centroid([A, B, C]);
    const cc = F.circumcircle([A, B, C]);
    return {
      movedB: rep.objects.some((o) => o.type === 0x0001 && near(o.geometry?.p, B, 1e-6)),
      centroid: near(of(0x0014)?.geometry?.p, g.ok ? g.value : null),
      circumcircle: !!cc.ok && near(of(0x0033)?.geometry?.center, cc.value.center) && Math.abs((of(0x0033)?.geometry?.r ?? 0) - cc.value.r) < 1e-6,
      allValid: types.every((t) => of(t)?.state === 'valid')
    };
  })()`);
  check('真实 pointer 拖动顶点 B 后十四个构造同步重算且仍有效（含随外接圆移动的附着点）',
    drag.movedB && drag.centroid && drag.circumcircle && drag.allValid, json(drag));

  const errs = await evaluate(cdp, sessionId, 'window.__errors ?? []');
  check('这一整段没有一个未捕获错误', json(errs) === '[]', json(errs));
}

/** M9：截取长度 + 作一个角等于已知角（射线 AX、来源线段 BC = 3、已知角 ∠PQR = 90°） */
async function checkCutAngle(cdp, sessionId) {
  const before = await evaluate(cdp, sessionId, '__app.scenario("cut-angle", 0)');
  const near = (a, b, t = 1e-6) => !!a && !!b && Math.abs(a.x - b.x) < t && Math.abs(a.y - b.y) < t;
  const of = (rep, t) => rep.objects.filter((o) => o.type === t)[0];

  const cut = of(before, 0x001d);
  const ray = of(before, 0x0028);
  check(
    '「截取长度」在射线 AX 上作出 D 使 AD = BC（BC=3 → D=(3,0)）',
    cut?.state === 'valid' && near(cut.geometry?.p, { x: 3, y: 0 }),
    json({ cut: cut?.geometry })
  );
  check(
    '「作一个角等于已知角」以 AX 为一边作出与已知 90° 相等的射线',
    ray?.state === 'valid' && near(ray.geometry?.a, { x: 0, y: 0 }) && near(ray.geometry?.b, { x: 0, y: 1 }),
    json({ ray: ray?.geometry })
  );

  const after = await evaluate(cdp, sessionId, '__app.scenario("cut-angle", 1)');
  const moved = of(after, 0x001d);
  check(
    '拖长来源线段后截取点跟着重算（BC=4 → D=(4,0)）',
    moved?.state === 'valid' && near(moved.geometry?.p, { x: 4, y: 0 }),
    json({ cut: moved?.geometry })
  );
  await shoot(cdp, sessionId, 'cut-angle');
}

/** M11：线段 / 角 n 等分 + 选中工具时先问份数（默认 3） */
async function checkDivide(cdp, sessionId) {
  const near = (a, b, t = 1e-6) => !!a && !!b && Math.abs(a.x - b.x) < t && Math.abs(a.y - b.y) < t;
  const of = (rep, t) => rep.objects.filter((o) => o.type === t);
  const before = await evaluate(cdp, sessionId, '__app.scenario("divide", 0)');
  const points = of(before, 0x001e);
  const rays = of(before, 0x0029);
  check(
    '线段三等分：两个点落在 ±4/3（长度 8）',
    points.length === 2 && points.some((o) => near(o.geometry?.p, { x: -4 / 3, y: 0 })) && points.some((o) => near(o.geometry?.p, { x: 4 / 3, y: 0 })),
    json(points.map((o) => o.geometry))
  );
  check(
    '角三等分：90° 的两条射线分别在 30° / 60°',
    rays.length === 2 &&
      rays.some((o) => near(o.geometry?.b, { x: Math.cos(Math.PI / 6), y: 2 + Math.sin(Math.PI / 6) })) &&
      rays.some((o) => near(o.geometry?.b, { x: 0.5, y: 2 + Math.sqrt(3) / 2 })),
    json(rays.map((o) => o.geometry))
  );

  const after = await evaluate(cdp, sessionId, '__app.scenario("divide", 1)');
  const moved = of(after, 0x001e);
  check(
    '拖长线段后等分点跟着重算（长度 12 → 0 / 4）',
    moved.length === 2 && moved.some((o) => near(o.geometry?.p, { x: 0, y: 0 })) && moved.some((o) => near(o.geometry?.p, { x: 4, y: 0 })),
    json(moved.map((o) => o.geometry))
  );

  const dlg = await evaluate(
    cdp,
    sessionId,
    `(() => {
      __app.app.setToolById('divide-segment');
      const input = document.querySelector('#dialogs input[data-field="divisions"]');
      return {
        open: document.getElementById('dialogs').hidden === false,
        heading: document.querySelector('#dialogs .dialog h2')?.textContent ?? null,
        value: input?.value ?? null
      };
    })()`
  );
  check('选中「线段 n 等分」会先问份数，默认 3', dlg.open && dlg.heading === '等分份数' && dlg.value === '3', json(dlg));

  const applied = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const input = document.querySelector('#dialogs input[data-field="divisions"]');
      input.value = '4';
      document.querySelector('#dialogs [data-act="divisions-ok"]').click();
      return { closed: document.getElementById('dialogs').hidden === true, n: __app.app.divisions };
    })()`
  );
  check('确认 4 后份数生效并收起对话框', applied.closed === true && applied.n === 4, json(applied));

  const again = await evaluate(
    cdp,
    sessionId,
    `(() => {
      __app.app.setToolById('divide-segment');
      const v = document.querySelector('#dialogs input[data-field="divisions"]')?.value ?? null;
      __app.app.setToolById('select');
      return v;
    })()`
  );
  check('再次选中工具时输入框记住上一次的份数（4）', again === '4', String(again));
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  await shoot(cdp, sessionId, 'divide');
}

/**
 * 交叉处一击成点：点工具与交点工具在两条线段的交叉处都只点一下，
 * 得到的是真正的交点（INTERSECTION），而不是其中一条线上的点（POINT_ON_PATH）。
 *
 * 场景里另画两条在 (10,-2) 相交的线段，避开中位三角形的既有对象：
 * 交叉处一旦落在已有顶点/中点上，「点优先于曲线」的判据会正确地拒绝再造一个点。
 * 坐标必须落在当前取景内——真实鼠标事件点不到画布外的位置（合成事件能，但悬停不能）。
 */
async function checkCrossingClick(cdp, sessionId) {
  const near = (p, q, t = 1e-6) => !!p && !!q && Math.abs(p.x - q.x) < t && Math.abs(p.y - q.y) < t;
  const INTERSECTION = 0x0003;
  const POINT_ON_PATH = 0x0002;

  const drawCross = async () => {
    await evaluate(cdp, sessionId, '__app.scenario("medial", 0)');
    await evaluate(cdp, sessionId, '__app.app.setToolById("segment")');
    for (const [x, y] of [[8, -4], [12, 0], [8, 0], [12, -4]]) {
      await evaluate(cdp, sessionId, `__app.app.tapWorld({ x: ${x}, y: ${y} })`);
    }
  };

  await drawCross();
  await evaluate(cdp, sessionId, '__app.app.setToolById("point")');
  const target = await evaluate(cdp, sessionId, '__app.app.clientOfWorld({ x: 10, y: -2 })');
  // 先移到画布内的另一个位置再移到交叉处：Chrome 会跳过「坐标没变」的 mouseMoved，
  // 而这一步之前指针最后停在哪并不由本段脚本决定
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(target.x) + 40, y: Math.round(target.y) + 40, buttons: 0 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(target.x), y: Math.round(target.y), buttons: 0 }, sessionId);
  await waitFor(cdp, sessionId, `__app.app.report().status.includes('交点')`);
  const hover = await evaluate(cdp, sessionId, '__app.app.report()');
  check(
    '点工具悬停在交叉处：状态栏预告的是「交点」',
    typeof hover.status === 'string' && hover.status.includes('交点'),
    hover.status
  );

  await evaluate(cdp, sessionId, '__app.app.tapWorld({ x: 10, y: -2 })');
  const afterPoint = await evaluate(cdp, sessionId, '__app.app.report()');
  const madeByPoint = afterPoint.objects.filter((o) => o.type === INTERSECTION);
  const onPath = afterPoint.objects.filter((o) => o.type === POINT_ON_PATH);
  check(
    '点工具在交叉处一击作出交点，没有多出「对象上的点」',
    madeByPoint.length === 1 && near(madeByPoint[0].geometry?.p, { x: 10, y: -2 }) && onPath.length === 0,
    json({ made: madeByPoint.map((o) => o.geometry), onPath: onPath.length })
  );
  await shoot(cdp, sessionId, 'crossing-click');

  await drawCross();
  await evaluate(cdp, sessionId, '__app.app.setToolById("intersection")');
  await evaluate(cdp, sessionId, '__app.app.tapWorld({ x: 10, y: -2 })');
  const afterTool = await evaluate(cdp, sessionId, '__app.app.report()');
  const madeByTool = afterTool.objects.filter((o) => o.type === INTERSECTION);
  check(
    '交点工具在交叉处一次点击就成点（不需要点第二下）',
    madeByTool.length === 1 && near(madeByTool[0].geometry?.p, { x: 10, y: -2 }) && afterTool.selection.includes(madeByTool[0].id),
    json({ made: madeByTool.map((o) => o.geometry), selection: afterTool.selection })
  );
  await evaluate(cdp, sessionId, '__app.app.setToolById("select")');
  await shoot(cdp, sessionId, 'crossing-intersection');
}

/** M10：工具语义分组与折叠（参考原版「工具文件夹」的分类列） */
async function checkToolGroups(cdp, sessionId) {
  /* ① 菜单栏「构造」展开基础构造与轨迹：两个组标题、十一条工具，默认全展开 */
  await clickSel(cdp, sessionId, '#menubar button[data-menu="construct"]');
  const shape = await evaluate(cdp, sessionId, `(() => {
    const heads = [...document.querySelectorAll('#pop [data-group-head]')];
    const bodies = [...document.querySelectorAll('#pop [data-group-body]')];
    return {
      titles: heads.map((h) => h.textContent.trim()),
      headIsButton: document.querySelectorAll('#pop button[data-group-head]').length,
      bodies: bodies.length,
      hidden: bodies.filter((b) => b.hidden).length,
      toolBtns: document.querySelectorAll('#pop .pop-item').length
    };
  })()`);
  check('菜单栏「构造」展开基础构造与轨迹：两个组标题、十一条工具、默认展开',
    shape.titles.length === 2 && shape.bodies === 2 &&
    shape.titles.some((t) => t.includes('基础构造')) && shape.titles.some((t) => t.includes('轨迹')) &&
    shape.toolBtns === 11 && shape.hidden === 0, json(shape));
  check('组标题不是 <button>（按 button 查的脚本不会误命中）', shape.headIsButton === 0, json(shape));

  /* ② 点组标题折叠：只有那一组的 body 变 hidden，组内按钮仍在 DOM */
  await clickSel(cdp, sessionId, '#pop [data-group-head="basic-construct"]');
  const folded = await evaluate(cdp, sessionId, `(() => ({
    collapsed: document.querySelector('#pop [data-group-body="basic-construct"]')?.hidden,
    caret: document.querySelector('#pop [data-group-head="basic-construct"] .pop-group-caret')?.textContent,
    toolBtns: document.querySelectorAll('#pop .pop-item').length
  }))()`);
  check('点组标题折叠该组：body 收起、箭头变、按钮仍在 DOM',
    folded.collapsed === true && folded.caret === '▸' && folded.toolBtns === 11, json(folded));

  /* ③ 折叠跨菜单重建保持（会话态，Set 存在 Chrome 里） */
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  await clickSel(cdp, sessionId, '#menubar button[data-menu="construct"]');
  const reopened = await evaluate(cdp, sessionId,
    `document.querySelector('#pop [data-group-body="basic-construct"]')?.hidden`);
  check('折叠态跨菜单重建保持（会话内视图状态）', reopened === true, String(reopened));

  /* ④ 再点恢复展开 */
  await clickSel(cdp, sessionId, '#pop [data-group-head="basic-construct"]');
  const expanded = await evaluate(cdp, sessionId, `(() => ({
    collapsed: document.querySelector('#pop [data-group-body="basic-construct"]')?.hidden,
    hidden: [...document.querySelectorAll('#pop [data-group-body]')].filter((b) => b.hidden).length
  }))()`);
  check('再点组标题恢复展开，且全部组回到展开', expanded.collapsed === false && expanded.hidden === 0, json(expanded));
  await pressKey(cdp, sessionId, 'Escape', 'Escape');

  /* ⑤ 工具文件夹（「更多工具」）保持全量：13 个组，构造的大组一个不少，深层工具仍点得出 */
  const palette = await evaluate(cdp, sessionId, `(() => ({
    tools: document.querySelectorAll('#palette .tool-btn:not(.tool-folder):not(.rail-prefs)').length,
    folder: document.querySelectorAll('#palette .tool-folder').length,
    heads: document.querySelectorAll('#palette [data-group-head]').length
  }))()`);
  check('左侧图标条：10 个主工具（含常驻「轨迹」）+ 1 个工具文件夹，没有常驻分组标题',
    palette.tools === 10 && palette.folder === 1 && palette.heads === 0, json(palette));
  // 轨迹此前只在工具文件夹里，用户找不到：图标条常驻一颗，点过去状态栏要说清第一步选什么
  await clickSel(cdp, sessionId, '#palette [data-tool="locus"]');
  const locusHint = await evaluate(cdp, sessionId, `(() => ({
    tool: document.getElementById('app').dataset.tool,
    status: document.getElementById('status').textContent ?? ''
  }))()`);
  check('点「轨迹」后切到轨迹工具，状态栏提示先选驱动点',
    locusHint.tool === 'locus' && locusHint.status.includes('驱动点'), json(locusHint));
  await clickSel(cdp, sessionId, '#palette [data-tool="select"]');
  await clickSel(cdp, sessionId, '#palette .tool-folder');
  const folderPop = await evaluate(cdp, sessionId, `(() => ({
    heads: document.querySelectorAll('#pop .pop-group-head').length,
    items: document.querySelectorAll('#pop .pop-item').length
  }))()`);
  await shoot(cdp, sessionId, 'ui-tool-folder');
  check('工具文件夹第一层仍是 14 个组菜单项（菜单栏收窄不影响「更多工具」）',
    folderPop.heads === 0 && folderPop.items === 14, json(folderPop));
  await clickByText(cdp, sessionId, '#pop', '三角形的心');
  const folderSub = await evaluate(cdp, sessionId, `(() => ({
    back: document.querySelectorAll('#pop .pop-back').length,
    items: [...document.querySelectorAll('#pop .pop-item .pop-label')].map((s) => s.textContent)
  }))()`);
  check('工具文件夹里构造大组仍完整：11 个三角形的心 + 返回上一层',
    folderSub.back === 1 && folderSub.items.length === 11 && folderSub.items.includes('重心'),
    json(folderSub));
  await clickByText(cdp, sessionId, '#pop', '重心');
  const armed = await evaluate(cdp, sessionId, '__app.app.report().tool');
  check('工具文件夹里深层工具仍可点（三角形的心 › 重心 切得过去）', armed === 'centroid', String(armed));

  const errs = await evaluate(cdp, sessionId, 'window.__errors ?? []');
  check('这一整段没有一个未捕获错误', json(errs) === '[]', json(errs));
}

/** M8b：旁切圆与两个 Brocard 点（复用 advanced 场景，它已装配这三个对象） */
async function checkM8b(cdp, sessionId) {
  await evaluate(cdp, sessionId, '__app.scenario("advanced", 0)');

  const geo = await evaluate(cdp, sessionId, `(async () => {
    const F = await import('/src/core/geometry/advanced.ts');
    const rep = __app.app.report();
    const T = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 3 }];
    const near = (a, b, t = 1e-6) => !!a && !!b && Math.abs(a.x - b.x) < t && Math.abs(a.y - b.y) < t;
    const of = (t) => rep.objects.filter((o) => o.type === t)[0];
    const ptEq = (o, r) => near(o?.geometry?.p, r.ok ? r.value : null);
    const circEq = (o, r) => {
      const g = o?.geometry, c = r.ok ? r.value : null;
      return !!g && !!c && near(g.center, c.center) && Math.abs(g.r - c.r) < 1e-6;
    };
    const types = [0x001b, 0x001c, 0x0036];
    return {
      count: types.filter((t) => of(t) !== undefined).length,
      valid: types.every((t) => of(t)?.state === 'valid'),
      brocards: [
        ptEq(of(0x001b), F.brocardFirst(T)),
        ptEq(of(0x001c), F.brocardSecond(T))
      ].every(Boolean),
      excircle: circEq(of(0x0036), F.excircle(T))
    };
  })()`);
  check('advanced 场景装配出三个有效的 M8b 构造（旁切圆 / 第一 / 第二 Brocard 点）',
    geo.count === 3 && geo.valid === true, json(geo));
  check('两个 Brocard 点的几何与页内 advanced.ts 公式一致', geo.brocards === true, json(geo));
  check('旁切圆的圆心与半径与页内公式一致', geo.excircle === true, json(geo));

  /* 构造类工具的入口在工具文件夹（菜单栏「构造」只放基础构造）：三项是 ALL_TOOLS 的投影 */
  const m8bCenters = await folderLabelsOf(cdp, sessionId, '三角形的心');
  const m8bLines = await folderLabelsOf(cdp, sessionId, '三角形的线与圆');
  const labels = [...m8bCenters, ...m8bLines];
  const wanted = ['旁切圆', '第一 Brocard 点', '第二 Brocard 点'];
  check('工具文件夹里三项 M8b 预设构造可达（工具表投影，不是手抄菜单项）',
    wanted.every((w) => labels.some((l) => l.includes(w))), json(labels));

  /* 真实 pointer 拖动顶点 B 后，三个对象一起重算且仍有效 */
  const drag = await evaluate(cdp, sessionId, `(async () => {
    const F = await import('/src/core/geometry/advanced.ts');
    const rep = await __app.scenario('advanced', 1);
    const T = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 3 }];
    const near = (a, b, t = 1e-6) => !!a && !!b && Math.abs(a.x - b.x) < t && Math.abs(a.y - b.y) < t;
    const of = (t) => rep.objects.filter((o) => o.type === t)[0];
    const ptEq = (o, r) => near(o?.geometry?.p, r.ok ? r.value : null);
    const circEq = (o, r) => {
      const g = o?.geometry, c = r.ok ? r.value : null;
      return !!g && !!c && near(g.center, c.center) && Math.abs(g.r - c.r) < 1e-6;
    };
    return {
      brocards: [
        ptEq(of(0x001b), F.brocardFirst(T)),
        ptEq(of(0x001c), F.brocardSecond(T))
      ].every(Boolean),
      excircle: circEq(of(0x0036), F.excircle(T)),
      allValid: [0x001b, 0x001c, 0x0036].every((t) => of(t)?.state === 'valid')
    };
  })()`);
  check('真实 pointer 拖动顶点 B 后三个 M8b 构造同步重算且仍有效（依赖图联动）',
    drag.brocards && drag.excircle && drag.allValid, json(drag));

  const errs = await evaluate(cdp, sessionId, 'window.__errors ?? []');
  check('这一整段没有一个未捕获错误', json(errs) === '[]', json(errs));
}

/** 从 `report().download` 读 PNG 头（签名 + IHDR 宽高，大端 u32） */
function pngInfo(cdp, sessionId) {
  return evaluate(
    cdp,
    sessionId,
    `(() => {
      const d = __app.app.report().download;
      if (d === null) return { sig: false };
      const b = d.bytes;
      const sig = b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71 && b[4] === 13 && b[5] === 10 && b[6] === 26 && b[7] === 10;
      const u32 = (i) => (((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0);
      return { sig, name: d.name, mime: d.mime, seq: d.seq, w: u32(16), h: u32(20), size: b.length };
    })()`
  );
}

/** 把下载的字节解码成 SVG 文本，数出图层 / 路径 / 文本元素 */
function svgInfo(cdp, sessionId) {
  return evaluate(
    cdp,
    sessionId,
    `(() => {
      const d = __app.app.report().download;
      if (d === null) return {};
      const s = new TextDecoder().decode(new Uint8Array(d.bytes));
      return {
        name: d.name, mime: d.mime, len: s.length,
        svg: s.includes('<svg xmlns='), viewBox: s.includes('viewBox="0 0'),
        layers: [...s.matchAll(/data-layer="([^"]+)"/g)].map((m) => m[1]),
        paths: (s.match(/<path /g) || []).length,
        texts: (s.match(/<text /g) || []).length
      };
    })()`
  );
}

/** 页内动态载入 .gsb 读写器：read() 装回 + write() 写回，核第 9 章的逐字节往返 */
function gsbInfo(cdp, sessionId) {
  return evaluate(
    cdp,
    sessionId,
    `(async () => {
      const { read, write } = await import('/src/io/gsb/doc.ts');
      const d = __app.app.report().download;
      if (d === null) return { magic: '' };
      const bytes = new Uint8Array(d.bytes);
      const r = read(bytes);
      if (!r.ok) return { magic: String.fromCharCode(...bytes.slice(0, 4)), error: r.error };
      const again = write(r.value.doc);
      return {
        name: d.name, mime: d.mime, size: bytes.length,
        magic: String.fromCharCode(...bytes.slice(0, 4)),
        faults: r.value.report.faults.length,
        pages: r.value.doc.pages.length,
        objects: r.value.doc.pages.reduce((n, p) => n + p.objects.length, 0),
        pointSize: r.value.doc.pages[0]?.objects.find((o) => o.id === 1)?.style.pointSize ?? null,
        lineStyle: r.value.doc.pages[0]?.objects.find((o) => o.id === 3)?.style.lineStyle ?? null,
        label1: r.value.doc.pages[0]?.objects.find((o) => o.id === 1)?.label ?? null,
        roundtrip: again.length === bytes.length && again.every((v, i) => v === bytes[i])
      };
    })()`
  );
}

/** 选中给定那几个 id：面板行与右键菜单都是派发这一个动作，这里不必再走一遍鼠标（#84 的五条入口折到同一处） */
async function dispatchSelect(cdp, sessionId, ids) {
  await evaluate(cdp, sessionId, `__app.app.run(${JSON.stringify({ kind: 'object', op: 'select', ids })})`);
}

/* ------------------------------------------------------------------ 页内探针 */

/**
 * 一次 `report()`：面板与文档共用同一本账，所以点完之后读它就够了。
 * 先等 `flushed()`：外壳的绘制在 rAF 里，而 `report().layers` 报的是**上一帧画出去的那些操作数**——
 * 不等就有「文档已经改了、图层还是旧的」这种假失败（DOM 侧的同步部分倒是立刻可见，所以只有图层计数会骗人）。
 */
async function ui(cdp, sessionId) {
  return await evaluate(cdp, sessionId, '(async () => { await __app.app.flushed(); return __app.app.report(); })()');
}

/** 区带在屏幕上的实际形状。像素只从浏览器读，脚本里不写死任何布局尺寸 */
async function layout(cdp, sessionId) {
  return await evaluate(
    cdp,
    sessionId,
    `(() => {
      const root = document.getElementById('app');
      const box = (sel) => { const el = document.querySelector(sel); return el === null ? null : el.getBoundingClientRect(); };
      const n = (sel) => document.querySelectorAll(sel).length;
      const on = (sel) => getComputedStyle(document.querySelector(sel)).display !== 'none';
      const st = box('#stage'), mb = document.getElementById('menubar'), pr = box('#props'), ob = box('#objects');
      return {
        menus: n('#menubar button'),
        tools: n('#palette .tool-btn:not(.tool-folder):not(.rail-prefs)'),
        folder: n('#palette .tool-folder'),
        propsW: pr === null ? 0 : Math.round(pr.width),
        propsRows: n('#props .row'),
        objectsW: ob === null ? 0 : Math.round(ob.width),
        objectsRows: n('#objects .obj-row'),
        objectsHidden: n('#objects .obj-row.off'),
        objectsBottom: ob === null ? 0 : Math.round(ob.bottom),
        objectsH: ob === null ? 0 : Math.round(ob.height),
        tabs: n('#tabbar .tab'), strip: n('#strip'),
        stageW: Math.round(st.width), stageRight: Math.round(st.right), stageH: Math.round(st.height), stageBottom: Math.round(st.bottom),
        winW: window.innerWidth, winH: window.innerHeight,
        menubarHidden: getComputedStyle(mb).display === 'none',
        stripHidden: document.getElementById('strip').classList.contains('hidden'),
        gearShown: on('#palette .rail-prefs'),
        presentation: root.classList.contains('presentation')
      };
    })()`
  );
}

/**
 * 等界面停稳再量像素。4.4 的面板动效是 180 ms，`getBoundingClientRect` 读的是**动画中间那一帧**的插值宽度，
 * 于是「折叠后画布宽了 100 px」这类断言会变成猜数字——超过时长再补两帧，过渡是真的结束了。
 */
async function settle(cdp, sessionId) {
  await sleep(240);
  await evaluate(cdp, sessionId, 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
}

async function has(cdp, sessionId, selector) {
  return await evaluate(cdp, sessionId, `document.querySelector(${JSON.stringify(selector)}) !== null`);
}

/** 真实鼠标的一次点击：按下 + 松开落在同一元素上，浏览器才认这是 click */
async function clickAt(cdp, sessionId, x, y, button = 'left', modifiers = 0) {
  const base = { x: Math.round(x), y: Math.round(y), button, clickCount: 1, modifiers };
  await cdp.send('Input.dispatchMouseEvent', { ...base, type: 'mousePressed', buttons: button === 'right' ? 2 : 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased', buttons: 0 }, sessionId);
}

async function centerOf(cdp, sessionId, selector) {
  const r = await evaluate(
    cdp,
    sessionId,
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el === null) return null; el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const b = el.getBoundingClientRect(); return { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2, w: b.width, h: b.height }; })()`
  );
  if (r === null) throw new Error(`找不到元素：${selector}`);
  if (r.w === 0 || r.h === 0) throw new Error(`元素在但尺寸为 0，点不到：${selector}`);
  return r;
}

async function clickSel(cdp, sessionId, selector, button = 'left', modifiers = 0) {
  const r = await centerOf(cdp, sessionId, selector);
  await clickAt(cdp, sessionId, r.x, r.y, button, modifiers);
  return r;
}

/** 按文案找浮层里的项：菜单项的文字属 `src/ui` 的数据，选择器只该依赖它，不该依赖第几项 */
async function clickByText(cdp, sessionId, container, text) {
  const r = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(container)} + ' button')].find((b) => b.textContent.includes(${JSON.stringify(text)}));
      if (el === undefined) return null;
      // 菜单比窗口高时底部那几项在浮层自己的滚动区里：先滚过去（人也是这么点的），再量、再点
      el.scrollIntoView({ block: 'nearest' });
      const b = el.getBoundingClientRect();
      return { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2, w: b.width, h: b.height };
    })()`
  );
  if (r === null) throw new Error(`${container} 里找不到文案含「${text}」的按钮`);
  // 收起来的浮层里按钮照样在 DOM 里，只是 0 尺寸——不拦就会点到 (0,0) 上去，那条失败看起来像「动作没生效」
  if (r.w === 0 || r.h === 0) throw new Error(`「${text}」在，但那一格尺寸为 0（浮层没打开？）`);
  await clickAt(cdp, sessionId, r.x, r.y);
  return r;
}

/**
 * 打开左侧工具文件夹（「更多工具」），进入一个语义组并读回组内工具的文案，最后关掉浮层。
 * 菜单栏的「构造」只展开基础构造，其余构造工具的唯一界面入口就是这里——断言走用户真能走的路。
 */
async function folderLabelsOf(cdp, sessionId, groupLabel) {
  await clickSel(cdp, sessionId, '#palette .tool-folder');
  await clickByText(cdp, sessionId, '#pop', groupLabel);
  const labels = await evaluate(
    cdp,
    sessionId,
    "[...document.querySelectorAll('#pop .pop-item .pop-label')].map((s) => s.textContent)"
  );
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  return labels;
}

/** `Input.dispatchKeyEvent` 的修饰键位（CDP 定义：Alt 1 / Ctrl 2 / Meta 4 / Shift 8） */
const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };

async function pressKey(cdp, sessionId, key, code, modifiers = 0) {
  const base = { key, code, modifiers, windowsVirtualKeyCode: vk(code, key), nativeVirtualKeyCode: vk(code, key) };
  await cdp.send('Input.dispatchKeyEvent', { ...base, type: modifiers === 0 && key.length === 1 ? 'keyDown' : 'rawKeyDown', text: key.length === 1 ? key : undefined }, sessionId);
  await cdp.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' }, sessionId);
}

/** 键码只用来让 Chrome 认出这是哪个物理键；`e.key` 用的是上面那份 `key` 字符串 */
function vk(code, key) {
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  if (/^Digit\d$/.test(code)) return 48 + Number(code.slice(5));
  if (/^F\d{1,2}$/.test(key)) return 111 + Number(key.slice(1));
  const table = { Escape: 27, Delete: 46, Enter: 13, Tab: 9, Space: 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
  return table[code] ?? 0;
}

/* ------------------------------------------------------------ CDP plumbing */

class Cdp {
  #ws;
  #next = 1;
  #pending = new Map();
  #handlers = new Set();

  constructor(ws) {
    this.#ws = ws;
    ws.addEventListener('message', (e) => this.#onMessage(String(e.data)));
  }

  /** 订阅事件；返回取消订阅的函数（`navigate` 用它避免留下永久监听） */
  onEvent(fn) {
    this.#handlers.add(fn);
    return () => this.#handlers.delete(fn);
  }

  #onMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.method !== undefined) {
      for (const fn of this.#handlers) fn(msg);
      return;
    }
    const wait = this.#pending.get(msg.id);
    if (wait === undefined) return;
    this.#pending.delete(msg.id);
    if (msg.error !== undefined) wait.reject(new Error(`${msg.id} 失败：${JSON.stringify(msg.error)}`));
    else wait.resolve(msg.result ?? {});
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.#next++;
    const payload = { id, method, params };
    if (sessionId !== undefined) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#ws.send(JSON.stringify(payload));
    });
  }
}

async function readPort(profile) {
  const file = join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const port = Number((await readFile(file, 'utf8')).split('\n')[0]);
      if (port > 0) return port;
    } catch {
      /* 文件还没写出来 */
    }
    await sleep(120);
  }
  throw new Error('拿不到 DevToolsActivePort，Chrome 可能没起来');
}

async function connect(port) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      const { webSocketDebuggerUrl } = await res.json();
      const ws = new WebSocket(webSocketDebuggerUrl);
      await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', () => reject(new Error('websocket 连接失败')), { once: true });
      });
      return ws;
    } catch {
      await sleep(150);
    }
  }
  throw new Error('连不上 DevTools');
}

async function navigate(cdp, sessionId, url) {
  const loaded = new Promise((resolve, reject) => {
    const stop = cdp.onEvent((msg) => {
      if (msg.method === 'Page.loadEventFired' && msg.sessionId === sessionId) {
        stop();
        resolve();
      }
    });
    setTimeout(() => {
      stop();
      reject(new Error(`加载超时：${url}`));
    }, 20000);
  });
  await cdp.send('Page.navigate', { url }, sessionId);
  await loaded;
  // 模块是异步加载的：`__app` 出现才算外壳真的起来了，比 sleep 可靠
  await waitFor(cdp, sessionId, '!!window.__app');
}

async function waitFor(cdp, sessionId, expression) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const v = await cdp.send('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
    if (v.result?.value === true) return;
    const err = v.exceptionDetails;
    if (err !== undefined && !String(err.text ?? err.exception?.description ?? '').includes('__app')) {
      throw new Error(`等待期间页内抛错：${JSON.stringify(err)}`);
    }
    await sleep(100);
  }
  throw new Error(`等待超时：${expression}`);
}

async function evaluate(cdp, sessionId, expression) {
  const v = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (v.exceptionDetails !== undefined) {
    throw new Error(`页内抛错：${v.exceptionDetails.exception?.description ?? JSON.stringify(v.exceptionDetails)}`);
  }
  if (v.result?.subtype === 'error') throw new Error(`页内返回了异常：${JSON.stringify(v.result)}`);
  return v.result.value;
}

async function shoot(cdp, sessionId, name) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
  await writeFile(join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
}

/* ------------------------------------------------------------------ 小工具 */

function objOf(report, id) {
  return report.objects.find((x) => x.id === id);
}

function geomOf(report, id) {
  const o = objOf(report, id);
  if (o === undefined) throw new Error(`报告里没有 #${id}`);
  return o.geometry;
}

function pointOf(report, id) {
  const g = geomOf(report, id);
  if (g === null || g.kind !== 'point') throw new Error(`#${id} 不是点：${JSON.stringify(g)}`);
  return g.p;
}

/** 圆的半径（`CircleGeom` 的字段名是 `r`，见 src/core/geometry/geometry.ts:20） */
function radiusOf(report, id) {
  const g = geomOf(report, id);
  if (g === null || g.kind !== 'circle') throw new Error(`#${id} 不是圆：${JSON.stringify(g)}`);
  return g.r;
}

/** 失败时要把「圆心 / 半径点 / 半径 / 选择集」一起摊开：只报 r 看不出是圆心动了、还是组拖根本没成组 */
function circleDump(report) {
  const f = (circleId, centerId, radiusId) =>
    `圆#${circleId} 圆心 ${json(pointOf(report, centerId))} 半径点 ${json(pointOf(report, radiusId))} r=${radiusOf(report, circleId)}`;
  return `${f(3, 1, 2)} ｜ ${f(6, 4, 5)} ｜ 选择集 ${json(report.selection)}`;
}

function states(report) {
  return report.objects.map((o) => `${o.id}:${o.state}`).join(' ');
}

/** 断言标签里要看得见数字，而不是 [object Object] */
function json(v) {
  return JSON.stringify(v);
}

function check(label, ok, extra = '') {
  results.push({ label, ok });
  // 序号打在行首：`LAYOUT.md` 第 10 节的矩阵按「第 nn 条」引用断言，编号得从脚本里读出来，而不是靠人数
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${results.length}. ${label}${ok ? '' : `  ← ${extra}`}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 删临时 profile：Chrome 退出后还可能有一两笔写入在途，所以重试而不是假定一次就成 */
async function removeProfile(profile) {
  for (let i = 0; i < 6; i++) {
    try {
      await rm(profile, { recursive: true, force: true });
      return;
    } catch {
      await sleep(250);
    }
  }
  console.log(`（临时 profile 没删掉：${profile}，可手工清理）`);
}

/**
 * 「文字」对话框：KaTeX 按需加载 + 下方符号面板。
 *
 * 三个承诺各有对应断言：① 没出现过公式之前页面里不该有 KaTeX 的 script；
 * ② 写入 `\(...\)` 后预览里真的长出排好版的公式；③ 点符号按钮插入的是**包好定界符**的
 * `\(\times\)`，不会把一串反斜杠直接丢给画布。
 */
async function checkTextMathDialog(cdp, sessionId) {
  const before = await evaluate(cdp, sessionId, `document.querySelectorAll('script[src*="katex"]').length`);
  check('打开就地编辑器之前不预先加载 KaTeX（按需）', before === 0, json({ before }));

  // 走真实入口：切到文字模式，再在画布上点一下（不是直接调 openTextDialog）
  await evaluate(cdp, sessionId, `__app.app.run({ kind: 'mode', mode: 'text', on: true })`);
  const stageCenter = await evaluate(
    cdp,
    sessionId,
    `(() => { const b = document.getElementById('board').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`
  );
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(stageCenter.x), y: Math.round(stageCenter.y), buttons: 0 }, sessionId);
  await clickAt(cdp, sessionId, stageCenter.x, stageCenter.y);
  await waitFor(cdp, sessionId, `document.getElementById('textedit').hidden === false`);
  const placed = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const bar = document.getElementById('symbolbar').getBoundingClientRect();
      const stage = document.getElementById('stage').getBoundingClientRect();
      return { barHidden: document.getElementById('symbolbar').hidden, left: bar.left - stage.left, bottom: stage.bottom - bar.bottom, tabs: document.querySelectorAll('.sb-tab').length };
    })()`
  );
  check(
    '符号栏在画布左下角（底部栏），不再是对话框里的一块',
    placed.barHidden === false && placed.left < 40 && placed.bottom < 40 && placed.tabs >= 6,
    json(placed)
  );

  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const ta = document.querySelector('.text-input');
      ta.focus();
      ta.value = '设 \\\\(\\\\frac{a}{b}\\\\) 成立';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`
  );
  await waitFor(cdp, sessionId, `document.querySelectorAll('.te-preview .katex').length > 0`);
  const loaded = await evaluate(
    cdp,
    sessionId,
    `({
      scripts: document.querySelectorAll('script[src*="katex"]').length,
      nodes: document.querySelectorAll('.te-preview .katex').length,
      ghost: document.querySelectorAll('#text-ghost .katex').length,
      status: document.querySelector('#textedit .math-status')?.textContent ?? '',
      groups: document.querySelectorAll('.sb-tab').length
    })`
  );
  check(
    '出现公式才加载本地 KaTeX；卡片预览与落点浮层同时实时渲染',
    loaded.scripts === 1 && loaded.nodes > 0 && loaded.ghost > 0 && loaded.status.includes('KaTeX') && loaded.groups >= 6,
    json(loaded)
  );

  const inserted = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const ta = document.querySelector('.text-input');
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      const b = [...document.querySelectorAll('.symbol-key')].find((x) => x.textContent === '×');
      b.click();
      return ta.value;
    })()`
  );
  check('底部符号栏点「×」插入 \\(\\times\\)（自动补定界符）', inserted.includes('\\(\\times\\)'), json({ inserted }));

  // 底部格式栏：字体 / 字号 / 颜色 / 粗体 / 几何公式模板
  const formatted = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const font = document.querySelector('.sb-font');
      font.value = 'Georgia';
      font.dispatchEvent(new Event('change', { bubbles: true }));
      const size = document.querySelector('.sb-size');
      size.value = '20';
      size.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.sb-fmt-btn[data-format="bold"]').click();
      document.querySelector('.sb-color').click();
      const swatches = [...document.querySelectorAll('.sb-swatch')];
      swatches[3].click();
      const quick = [...document.querySelectorAll('.sb-quick-key')].find((b) => b.textContent === '√');
      quick.click();
      const ta = document.querySelector('.text-input');
      const preview = document.querySelector('.te-preview');
      const ghost = document.getElementById('text-ghost');
      const css = getComputedStyle(preview);
      return {
        value: ta.value,
        font: css.fontFamily,
        size: css.fontSize,
        weight: css.fontWeight,
        color: css.color,
        ghostFont: getComputedStyle(ghost).fontFamily,
        boldPressed: document.querySelector('.sb-fmt-btn[data-format="bold"]').getAttribute('aria-pressed')
      };
    })()`
  );
  check(
    '格式栏能改字体 / 字号 / 颜色 / 粗体，并同步到预览与画布浮层',
    formatted.font.includes('Georgia') &&
      formatted.size === '20px' &&
      formatted.weight === '700' &&
      formatted.boldPressed === 'true' &&
      formatted.ghostFont.includes('Georgia') &&
      formatted.value.includes('\\sqrt'),
    json(formatted)
  );

  await shoot(cdp, sessionId, 'text-math');
  await evaluate(cdp, sessionId, `document.querySelector('#textedit [data-te="ok"]').click()`);
  await waitFor(cdp, sessionId, `document.getElementById('textedit').hidden === true && document.getElementById('symbolbar').hidden === true`);
  const committed = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const item = [...__app.app.page.items()].reverse().find((it) => it.type === 0x90);
      if (item === undefined) return null;
      const s = __app.app.page.styleOf(item.id);
      return { fontName: s.fontName, fontSize: s.fontSize, fontFlags: s.fontFlags, strokeColor: s.strokeColor };
    })()`
  );
  check(
    '确定后字体 / 字号 / 颜色 / 粗体真正落进 TEXT 对象',
    committed !== null &&
      committed.fontName === 'Georgia' &&
      committed.fontSize === 20 &&
      (committed.fontFlags & 1) !== 0 &&
      committed.strokeColor === 0xc5221fff,
    json(committed)
  );
}

/** 首页「新手」板块 + 真画布上的分步教学：每关靠对象增量放行，不是靠点「我已读完」 */
async function checkTutorial(cdp, sessionId) {
  await evaluate(cdp, sessionId, `__app.app.newDocument()`);
  const entry = await evaluate(
    cdp,
    sessionId,
    `(() => { const b = document.querySelector('[data-welcome="tutorial"]'); return b === null ? null : b.textContent; })()`
  );
  check('首页有「新手」板块与「新手教学」入口', entry !== null && entry.includes('新手教学'), json({ entry }));

  await evaluate(cdp, sessionId, `document.querySelector('[data-welcome="tutorial"]').click()`);
  await waitFor(cdp, sessionId, `document.getElementById('tutorial').hidden === false`);
  const first = await evaluate(
    cdp,
    sessionId,
    `(() => ({
      tool: __app.app.report().tool,
      step: __app.app.report().tutorial.step,
      open: __app.app.report().tutorial.open,
      target: document.querySelectorAll('.tut-target').length,
      targetTool: document.querySelector('.tut-target')?.getAttribute('data-tool') ?? null,
      pointBtn: document.querySelector('#palette [data-tool="point"]')?.classList.contains('tut-target') ?? false
    }))()`
  );
  check(
    '教学第一关：卡片出现、自动切到「点」并在工具栏上高亮',
    first.open === true && first.step === 0 && first.tool === 'point' && first.target === 1 && first.targetTool === 'point' && first.pointBtn === true,
    json(first)
  );

  // 工具要先用真实 mouseMoved 把悬停落到点上，再按下/抬起：少了悬停那一下，构造不会成立
  const clickWorld = async (x, y) => {
    const at = await evaluate(cdp, sessionId, `__app.app.clientOfWorld({x:${x},y:${y}})`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(at.x), y: Math.round(at.y), buttons: 0 }, sessionId);
    await clickAt(cdp, sessionId, at.x, at.y);
  };

  // 真的点出三个点：教学盯的是 `Page` 的对象增量
  for (const [x, y] of [
    [2, -2],
    [4, -2],
    [6, -2]
  ]) {
    await clickWorld(x, y);
  }
  await waitFor(cdp, sessionId, `__app.app.report().tutorial.step === 1`);
  const second = await evaluate(cdp, sessionId, `({ tool: __app.app.report().tool, target: !!document.querySelector('#palette [data-tool-group="line"].tut-target') })`);
  check('画出三个点后自动进入第二关，并切到「线段」工具', second.tool === 'segment' && second.target === true, json(second));

  for (const [x, y] of [
    [2, -2],
    [4, -2]
  ]) {
    await clickWorld(x, y);
  }
  await waitFor(cdp, sessionId, `__app.app.report().tutorial.step === 2`);
  const third = await evaluate(cdp, sessionId, `({ tool: __app.app.report().tool, target: !!document.querySelector('#palette [data-tool-group="circle"].tut-target') })`);
  check('连出线段后进入第三关，并切到「圆」工具（合组按钮高亮）', third.tool === 'circle' && third.target === true, json(third));

  for (const [x, y] of [
    [2, -2],
    [4, -2]
  ]) {
    await clickWorld(x, y);
  }
  await waitFor(cdp, sessionId, `__app.app.report().tutorial.step === 3`);
  const fourth = await evaluate(cdp, sessionId, `({ tool: __app.app.report().tool, target: !!document.querySelector('#palette [data-tool="select"].tut-target') })`);
  check('作出圆后进入「拖动探索」，并切回选择工具', fourth.tool === 'select' && fourth.target === true, json(fourth));

  await evaluate(cdp, sessionId, `[...document.querySelectorAll('#tutorial button')].find((b) => b.textContent.startsWith('下一步')).click()`);
  await waitFor(cdp, sessionId, `__app.app.report().tutorial.step === 4`);
  const fifth = await evaluate(
    cdp,
    sessionId,
    `({ mode: document.querySelector('#app')?.dataset['board'] ?? '', target: !!document.querySelector('#palette [data-board="text"].tut-target') })`
  );
  check('第五关切到文字模式，并高亮左栏「文字」按钮', fifth.target === true, json(fifth));

  await evaluate(cdp, sessionId, `__app.app.openTextDialog({ x: 8, y: -4 })`);
  await waitFor(cdp, sessionId, `document.getElementById('textedit').hidden === false`);
  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const ta = document.querySelector('.text-input');
      ta.focus();
      ta.value = '\\\\(a^2+b^2=c^2\\\\)';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#textedit [data-te="ok"]').click();
    })()`
  );
  await waitFor(cdp, sessionId, `__app.app.report().tutorial.step === 5`);
  const done = await evaluate(
    cdp,
    sessionId,
    `({ step: __app.app.report().tutorial.step, last: __app.app.report().tutorial.open, label: [...document.querySelectorAll('#tutorial button')].map((b) => b.textContent).join('|') })`
  );
  check('写出第一个公式后进入完成页（点、线、圆、拖动、公式都走过）', done.step === 5 && done.last === true && done.label.includes('完成'), json(done));
  await shoot(cdp, sessionId, 'tutorial');
  await evaluate(cdp, sessionId, `[...document.querySelectorAll('#tutorial button')].find((b) => b.textContent === '完成').click()`);
  await waitFor(cdp, sessionId, `document.getElementById('tutorial').hidden === true`);

  // 首页之外还有一条入口：帮助 › 新手教学（菜单 → UiAction → 外壳，同一条路）
  await clickSel(cdp, sessionId, '#menubar button[data-menu="help"]');
  await clickByText(cdp, sessionId, '#pop', '新手教学');
  await waitFor(cdp, sessionId, `document.getElementById('tutorial').hidden === false && __app.app.report().tutorial.open === true`);
  check('帮助 › 新手教学 也能重开教学', true);
  await evaluate(cdp, sessionId, `document.querySelector('#tutorial .tut-close').click()`);
  await waitFor(cdp, sessionId, `document.getElementById('tutorial').hidden === true`);

  // 公开代码 API：/api.js 引入后 insertSvg，图片对象真的进文档且带可保存的 SVG 源
  const beforeSvg = await evaluate(cdp, sessionId, `__app.app.page.items().length`);
  const inserted = await evaluate(
    cdp,
    sessionId,
    `(async () => {
      const mod = await import('/api.js?v=' + Date.now());
      const id = await mod.insertSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="none" stroke="#e0533d"/></svg>', { x: 1, y: 2, width: 4 });
      const g = __app.app.page.scene.geometryOf(id);
      return { id, kind: g?.kind ?? null, count: __app.app.page.items().length, src: g?.kind === 'image' ? String(g.src).slice(0, 30) : '' };
    })()`
  );
  check(
    '代码 API：/api.js 的 insertSvg 把 SVG 作为图片对象插入当前页',
    inserted?.kind === 'image' && inserted.count === beforeSvg + 1 && String(inserted.src).startsWith('data:image/svg+xml'),
    json(inserted)
  );
  await shoot(cdp, sessionId, 'api-svg');
}

/**
 * 轨迹（2.7）：工具栏入口与引导已在 checkUi 里验过；这里验真实页面上轨迹对象确实求值成曲线。
 * aggregate 场景的驱动点是线段上的点，被追踪者是依赖它的中点——正是「求点的轨迹」的典型用法。
 */
async function verifyLocus(cdp, sessionId) {
  await navigate(cdp, sessionId, `${BASE}/?welcome=off`);
  await evaluate(cdp, sessionId, `__app.scenario('aggregate', 0)`);
  await settle(cdp, sessionId);
  const locus = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const item = __app.app.page.items().find((i) => i.type === 0x0060);
      if (item === undefined) return null;
      const g = item.geometry;
      return { kind: g?.kind ?? null, curves: g?.kind === 'locus' ? g.curves.length : 0, points: g?.kind === 'locus' ? g.curves[0].length : 0 };
    })()`
  );
  check(
    '轨迹对象在真实页面上求值成曲线（沿驱动点采样）',
    locus !== null && locus.kind === 'locus' && locus.curves === 1 && locus.points >= 2,
    json(locus)
  );
  // 构造参数：面板三行必须与 payload 同源（空区间是空串，不是 0）
  const locusId = await evaluate(cdp, sessionId, `__app.app.page.items().find((i) => i.type === 0x0060).id`);
  const payload = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const v = __app.app.page.scene.node(${locusId}).params.value;
      return { sampleCount: v.sampleCount, tMin: v.tMin, tMax: v.tMax };
    })()`
  );
  await evaluate(cdp, sessionId, `__app.app.run({ kind: 'object', op: 'select', ids: [${locusId}] })`);
  const rows = await evaluate(
    cdp,
    sessionId,
    `(() => [...document.querySelectorAll('#props [data-row^="param-"]')].map((r) => ({
      key: r.dataset.row,
      label: r.querySelector('label')?.textContent ?? '',
      value: r.querySelector('input')?.value ?? '',
      placeholder: r.querySelector('input')?.placeholder ?? ''
    })))()`
  );
  const shown = Object.fromEntries(rows.map((r) => [r.label, r.value]));
  check(
    '轨迹属性面板三行与 payload 一致：采样段数取原值，未填的区间显示为空',
    shown['采样段数'] === String(payload.sampleCount) &&
      shown['取样起点'] === (payload.tMin === null ? '' : String(payload.tMin)) &&
      shown['取样终点'] === (payload.tMax === null ? '' : String(payload.tMax)),
    json({ payload, rows })
  );
  // 空框里要有灰字「整条路径」：否则两个空框看着像参数没读到
  const hinted = rows.filter((r) => (r.key.startsWith('param-tMin') || r.key.startsWith('param-tMax')) && r.value === '');
  check('空的取样区间给出「整条路径」灰字提示', hinted.length > 0 && hinted.every((r) => r.placeholder === '整条路径'), json(hinted));
  await evaluate(cdp, sessionId, `__app.app.run({ kind: 'object', op: 'param', ids: [${locusId}], field: 'sampleCount', value: 24 })`);
  const written = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const node = __app.app.page.scene.node(${locusId});
      return { sampleCount: node === undefined ? null : node.params.value.sampleCount, still: node !== undefined };
    })()`
  );
  check('改采样段数写回 payload（不是只改界面），对象仍在页上', written.sampleCount === 24 && written.still, json(written));
  await shoot(cdp, sessionId, 'locus-aggregate');
}

/**
 * 代码作图 API（`/api.js` 的作图部分）：在真实页面里用 `sketchpad.*` 画一条链，
 * 断言对象真的进了文档、几何对得上、非法调用给中文错误、代码构造也能撤销。
 */
async function verifyDrawApi(cdp, sessionId) {
  await navigate(cdp, sessionId, `${BASE}/?welcome=off`);
  await evaluate(cdp, sessionId, `__app.scenario('medial', 0)`);
  await settle(cdp, sessionId);
  const made = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const s = sketchpad;
      const before = __app.app.page.items().length;
      const a = s.point(0, 0);
      const b = s.point(4, 0);
      const c = s.point(0, 3);
      const seg = s.segment(a, b);
      const cir = s.circle(a, b);
      const ln = s.line(a, b);
      const mid = s.midpoint(a, b);
      const hit = s.intersection(ln, cir);
      const g = s.geometryOf(mid);
      let refused = '';
      try { s.perpendicular(a, c); } catch (e) { refused = String(e && e.message ? e.message : e); }
      return {
        before,
        after: __app.app.page.items().length,
        mid: g && g.kind === 'point' ? { x: g.p.x, y: g.p.y } : null,
        hitOk: s.geometryOf(hit) !== null,
        refused
      };
    })()`
  );
  check(
    '代码作图：点 / 线段 / 圆 / 直线 / 中点 / 交点都进了文档，中点几何是 (2,0)',
    made.after === made.before + 8 &&
      made.mid !== null &&
      Math.abs(made.mid.x - 2) < 1e-9 &&
      Math.abs(made.mid.y) < 1e-9 &&
      made.hitOk === true,
    json(made)
  );
  check(
    '代码作图的错误是中文人话（把点当线用）',
    String(made.refused).includes('需要') && String(made.refused).includes('线段'),
    json(made.refused)
  );
  const undone = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const before = __app.app.page.items().length;
      __app.app.undo();
      return { before, after: __app.app.page.items().length, label: __app.app.report().status };
    })()`
  );
  check('代码构造进撤销栈：一次 undo 撤掉最后一步', undone.after === undone.before - 1, json(undone));
}

/**
 * 文件 › 新建画板：这张卡片过去走「这一步还没有接通」的兜底，现在要真的换一份空白文档。
 * 放在验收最后跑：它会把当前场景清掉。
 */
async function verifyNewDocument(cdp, sessionId) {
  await navigate(cdp, sessionId, `${BASE}/?welcome=off`);
  await evaluate(cdp, sessionId, `__app.scenario('medial', 0)`);
  await settle(cdp, sessionId);
  await clickSel(cdp, sessionId, '#menubar button[data-menu="file"]');
  await clickSel(cdp, sessionId, '#pop [data-key="file:new"]');
  const card = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const el = document.querySelector('#dialogs .dialog');
      return {
        title: el?.querySelector('h2')?.textContent ?? '',
        hasButton: document.querySelector('[data-act="new-document"]') !== null
      };
    })()`
  );
  check('文件 › 新建画板打开的是真卡片，不是「这一步还没有接通」', card.title.includes('新建画板') && card.hasButton, json(card));
  await clickSel(cdp, sessionId, '[data-act="new-document"]');
  const after = await evaluate(
    cdp,
    sessionId,
    `(() => ({
      objects: __app.app.page.items().length,
      dialog: document.querySelector('#dialogs .dialog') !== null,
      notice: __app.app.report().notice
    }))()`
  );
  check(
    '新建之后：卡片关闭、画布清空、提示行说清已新建',
    after.objects === 0 && after.dialog === false && String(after.notice).includes('新建画板'),
    json(after)
  );
  await shoot(cdp, sessionId, 'new-document');
}

/**
 * 4.5：用着工具时，点对象列表的一行等于在画布上点那个对象。
 * 这里切到「中点」工具后只点清单里两行点，全程不碰画布——应当多出一个中点。
 */
async function verifyObjectList(cdp, sessionId) {
  await navigate(cdp, sessionId, `${BASE}/?welcome=off`);
  await evaluate(cdp, sessionId, `__app.scenario('medial', 0)`);
  await settle(cdp, sessionId);
  const before = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const items = __app.app.page.items();
      return { count: items.length, ids: items.map((i) => i.id), points: items.filter((i) => i.geometry?.kind === 'point').map((i) => i.id) };
    })()`
  );
  check('对象列表验收的前置：场景里至少有两个点', before.points.length >= 2, json(before));
  // 中点不在图标条上：从菜单栏「构造」里选，模拟真实入口
  await clickSel(cdp, sessionId, '#menubar button[data-menu="construct"]');
  await clickSel(cdp, sessionId, '#pop [data-key="midpoint"]');
  await clickSel(cdp, sessionId, `#objects .obj-row[data-obj="${before.points[0]}"]`);
  await clickSel(cdp, sessionId, `#objects .obj-row[data-obj="${before.points[1]}"]`);
  const after = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const known = new Set(${JSON.stringify(before.ids)});
      const items = __app.app.page.items();
      const fresh = items.filter((i) => !known.has(i.id));
      return { count: items.length, types: fresh.map((i) => i.type), status: __app.app.report().status };
    })()`
  );
  check(
    '点清单两行即作出中点：对象 +1、类型 MIDPOINT、状态栏报已构造',
    after.count === before.count + 1 && after.types.length === 1 && after.types[0] === 0x0004 && String(after.status).includes('中点'),
    json(after)
  );
  await shoot(cdp, sessionId, 'object-list-tool');
}

/**
 * /examples 的真实拖动验收：Soddy 圆不是画死的，拖 A 之后内切圆必须跟着重算。
 * 这里用 CDP 的真实鼠标事件（不是 page 内合成的 PointerEvent），走的是用户同一路径。
 */
async function verifyExamples(cdp, sessionId) {
  await navigate(cdp, sessionId, `${BASE}/examples`);
  await waitFor(cdp, sessionId, `document.getElementById('examples').hidden === false`);
  await clickSel(cdp, sessionId, `#examples [data-example="soddy-circle"]`);
  await waitFor(cdp, sessionId, `__app.app.page.items().some((i) => i.label === 's')`);

  const read = () =>
    evaluate(
      cdp,
      sessionId,
      `(() => {
        const p = __app.app.page;
        const vp = p.viewport;
        const rect = document.querySelector('#board').getBoundingClientRect();
        const a = p.items().find((i) => i.label === 'A');
        const g = p.scene.geometryOf(a.id);
        const inner = p.items().find((i) => i.label === 's');
        const s = p.scene.geometryOf(inner.id);
        const circles = p.items().filter((i) => i.id !== inner.id && i.geometry !== null && i.geometry.kind === 'circle');
        const residual = circles.map((i) => {
          const c = i.geometry;
          return Math.abs(Math.hypot(s.center.x - c.center.x, s.center.y - c.center.y) - (c.r + s.r));
        });
        return {
          sx: rect.left + (g.p.x - vp.origin.x) * vp.scale,
          sy: rect.top - (g.p.y - vp.origin.y) * vp.scale,
          cx: s.center.x,
          cy: s.center.y,
          r: s.r,
          residual
        };
      })()`
    );

  const before = await read();
  const x = Math.round(before.sx);
  const y = Math.round(before.sy);
  const target = { x: x + 42, y: y + 26 };
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1 }, sessionId);
  for (let i = 1; i <= 6; i++) {
    await cdp.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseMoved', x: Math.round(x + ((target.x - x) * i) / 6), y: Math.round(y + ((target.y - y) * i) / 6), button: 'left', buttons: 1 },
      sessionId
    );
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.x, y: target.y, button: 'left', clickCount: 1, buttons: 0 }, sessionId);
  await settle(cdp, sessionId);
  const after = await read();

  check(
    '拖动 Soddy 样例的圆心 A 后，内切圆 s 的外心与半径真的重算',
    Math.hypot(after.cx - before.cx, after.cy - before.cy) > 0.1,
    json({ before: { cx: before.cx, cy: before.cy, r: before.r }, after: { cx: after.cx, cy: after.cy, r: after.r } })
  );
  check(
    '拖动后 Soddy 圆仍与三个等圆相切（残差 < 1e-6）',
    after.residual.length === 3 && after.residual.every((d) => d < 1e-6),
    json({ before: before.residual, after: after.residual })
  );
  const errs = await evaluate(cdp, sessionId, 'window.__errors ?? []');
  check('样例页拖动过程中没有未捕获错误', errs.length === 0, json(errs));
  await shoot(cdp, sessionId, 'examples-soddy-drag');
}

function summarize() {
  const bad = results.filter((r) => !r.ok);
  console.log(`\n${results.length - bad.length}/${results.length} 条通过；截图在 ${OUT}`);
  if (bad.length > 0) {
    for (const b of bad) console.log(`FAIL ${b.label}`);
    process.exitCode = 1;
  }
}

void main().catch((err) => {
  console.error(err);
  summarize();
  process.exitCode = 1;
});
