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

    await navigate(cdp, sessionId, `${BASE}/web/index.html`);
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
    await checkToolGroups(cdp, sessionId);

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
  // 中位三角形那一页：13 个对象，有可选中也可隐藏的点，属性面板与对象列表才有东西可改
  await evaluate(cdp, sessionId, '__app.scenario("medial", 0)');
  await shoot(cdp, sessionId, 'ui-0-initial');

  const zones = await layout(cdp, sessionId);
  check(
    '4.5 的六条区带都在：8 个菜单 / 3 个面板开关 / 10 个工具 / 1 个页面标签 / 1 条状态栏',
    zones.menus === 8 && zones.rail === 3 && zones.tools === 10 && zones.tabs === 1 && zones.strip === 1,
    json(zones)
  );
  check(
    `画布是主角：它比右列宽，右列只隔着一条分隔条贴着它（stage ${zones.stageW} px ｜ dock ${zones.dockW} px ｜ 间隙 ${zones.dockLeft - zones.stageRight} px）`,
    zones.stageW > zones.dockW && zones.dockLeft >= zones.stageRight && zones.dockLeft - zones.stageRight <= 8,
    json(zones)
  );
  check(
    '没有选择时属性面板给的是「页面属性」（而不是空面板或上一对象的残行）',
    (await has(cdp, sessionId, '#props .row[data-row="page:showGrid"]')) && (await has(cdp, sessionId, '#props .row[data-row="page:docs"]')),
    ''
  );

  /* ------------------------------------------------- 偏好对话框：折叠项真改到布局 */

  const a = await evaluate(cdp, sessionId, '__app.app.clientOfWorld({x:0,y:0})');
  await clickAt(cdp, sessionId, a.x, a.y);
  const picked = await ui(cdp, sessionId);
  check(`真鼠标点中顶点 A（世界 (0,0) → 客户端 ${json([Math.round(a.x), Math.round(a.y)])}），选择集变成 [1]`, json(picked.selection) === '[1]', json(picked.selection));
  check('选中后属性面板换成那一对象的行（出现 visible-1 / locked-1）', (await has(cdp, sessionId, '#props .row[data-row="visible-1"]')) && (await has(cdp, sessionId, '#props .row[data-row="locked-1"]')), '');

  await clickSel(cdp, sessionId, '#props .row[data-row="visible-1"] input');
  const hidden = await ui(cdp, sessionId);
  check('在面板上点「可见」那一下真的写进了文档（#1 visible=false）', objOf(hidden, 1).visible === false, json(objOf(hidden, 1)));
  check('隐藏的点退出显示列表（point 层少一笔，不是只改了个位）', hidden.layers.point < picked.layers.point, json(picked.layers) + ' → ' + json(hidden.layers));

  // 第二次点的是**同一个 DOM 节点**：勾选框留着焦点，#93 因此跳过了重建，这一行携带的动作还是上一帧那份。
  // 于是这一下真正验的是 #94——开关的动作必须现读模型，不能烤「当前值的反面」
  await clickSel(cdp, sessionId, '#props .row[data-row="visible-1"] input');
  const shown = await ui(cdp, sessionId);
  check('再点一次恢复可见（这一行是真开关，不是单向按钮）', objOf(shown, 1).visible === true && shown.layers.point === picked.layers.point, json(shown.layers));

  /* ------------------------------------------------------- 对象列表（4.5 右下面板） */

  const listRows = await evaluate(cdp, sessionId, 'document.querySelectorAll("#objects .obj").length');
  check('对象列表 13 行，一行一个对象', listRows === 13, `${listRows}`);
  await clickSel(cdp, sessionId, '#objects .obj[data-id="6"] .obj-name');
  const listed = await ui(cdp, sessionId);
  check('点列表里 #6 那一行 → 选择集变成 [6]（列表与画布点选同一个入口）', json(listed.selection) === '[6]', json(listed.selection));

  /* -------------------------------------------------- 4.2 折叠 → 重启 → 布局还在 */

  const before = await layout(cdp, sessionId);
  // 折叠的落点在「偏好设置…」：图标栏那一下是 `panel:show`（单向，把隐藏的面板召回来），
  // 而 4.2 的折叠是一种布局状态，不是显隐——用错了控件这条断言会假绿
  await clickSel(cdp, sessionId, '#menubar button[data-menu="file"]');
  await clickByText(cdp, sessionId, '#pop', '偏好设置');
  await clickSel(cdp, sessionId, '#dialogs .row[data-row="pref:tools:collapsed"] input');
  // 「改了没反应」的字段必须自己说清楚：能选、选完布局不动的下拉框比少一格控件坏得多（#97）
  const inert = await evaluate(
    cdp,
    sessionId,
    `(() => { const row = (k) => document.querySelector('#dialogs .row[data-row="' + k + '"]'); const why = (k) => { const s = row(k).querySelector('.disabled'); return s === null ? '' : s.textContent; }; return { dockSelect: row('pref:properties:dock').querySelector('select') !== null, dockWhy: why('pref:tools:dock'), toolsHInput: row('pref:tools:height').querySelector('input') !== null, propsHInput: row('pref:properties:height').querySelector('input') !== null }; })()`
  );
  check(
    '偏好设置里无效字段是「带理由的只读行」而不是活控件，有效的（属性面板高）仍是输入框',
    !inert.dockSelect && !inert.toolsHInput && inert.propsHInput && inert.dockWhy.includes('区带'),
    json(inert)
  );
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  await settle(cdp, sessionId);
  const folded = await layout(cdp, sessionId);
  check(`偏好设置里的「折叠成图标栏」菜单可达，画布从 ${before.stageW} px 宽到 ${folded.stageW} px`, folded.foldedTools && folded.stageW >= before.stageW + 100, json({ a: before.stageW, b: folded.stageW }));
  await shoot(cdp, sessionId, 'ui-1-tools-folded');

  await navigate(cdp, sessionId, `${BASE}/web/index.html`);
  await evaluate(cdp, sessionId, 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  const reloaded = await layout(cdp, sessionId);
  check('重新加载页面（= 验收 11 的「重启应用」）后工具栏仍是折叠的', reloaded.foldedTools === true, json(reloaded));

  // 「重置界面布局」走菜单：显示 › 重置界面布局。它同时是上面那次折叠的收尾
  await clickSel(cdp, sessionId, '#menubar button[data-menu="display"]');
  // 菜单自己得整个落在视口里：这一支有 23 项、比窗口还高，不夹一下底部那几项就画在屏幕外，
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
    '显示 › 重置界面布局 菜单可达，且真的把折叠状态还原了（4.2 的退路）',
    !reset.foldedTools && reset.stageW === before.stageW && resetNotice.includes('布局已重置'),
    json({ was: before.stageW, now: reset.stageW, folded: reset.foldedTools, notice: resetNotice })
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
  check('菜单栏没了的时候图标栏露出齿轮：偏好设置与重置布局都住在菜单栏里，没有它就成了关得掉、回不来', off.gearShown === true, json({ gear: off.gearShown, rail: off.rail }));

  // 齿轮 → 偏好设置 → 把两条勾回来。这一步验的是「退路真的通」，不是「CSS 里有个齿轮」
  await clickSel(cdp, sessionId, '#rail .rail-prefs');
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
  await clickSel(cdp, sessionId, '#props .row[data-row="page:docs"] button');
  const card = await ui(cdp, sessionId);
  check('从面板上的「文档属性…」真开出对话框（dialog=documentOptions）', card.ui.dialog === 'documentOptions', String(card.ui.dialog));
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
    '({ root: getComputedStyle(document.getElementById("app")).transitionProperty, dock: getComputedStyle(document.getElementById("props")).transitionProperty, ms: getComputedStyle(document.documentElement).getPropertyValue("--motion").trim() })'
  );
  check('面板展开有 150–200ms 的过渡（4.4 的「克制」写成 CSS 变量，不在 JS 里第二遍）', motion.ms === '180ms' && motion.root.includes('grid-template-columns') && motion.dock.includes('flex-basis'), json(motion));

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

  /* ------------------------------------------------- ③ 面板那四格与画布同源 */

  const rowKeys = await evaluate(cdp, sessionId, "[...document.querySelectorAll('#props .row')].map((el) => el.dataset.row)");
  check(
    '属性面板给出那四格，行号按字段而非按顺序认（值 / 最小值 / 最大值 / 步长）',
    ['value', 'min', 'max', 'step'].every((f) => rowKeys.includes(`param-${f}-${pid}`)),
    json(rowKeys.filter((k) => k.startsWith('param-')))
  );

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
  const rowValue = await evaluate(cdp, sessionId, `document.querySelector('#props .row[data-row="param-value-${pid}"] input')?.value ?? null`);
  check('面板「值」那一格与画布上是同一个数：两处都读求值结果，没有第二套真值（#29）', rowValue === '1', String(rowValue));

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

  /* ------------------------------------------- ① 构造参数行进属性面板，改一格真的写回 */

  await dispatchSelect(cdp, sessionId, [locus]);
  const rowKeys = await evaluate(cdp, sessionId, "[...document.querySelectorAll('#props .row')].map((el) => el.dataset.row)");
  check(
    '轨迹的三格构造参数进了属性面板（采样段数 / 取样起点 / 取样终点）',
    ['sampleCount', 'tMin', 'tMax'].every((f) => rowKeys.includes(`param-${f}-${locus}`)),
    json(rowKeys.filter((k) => k?.startsWith('param-')))
  );
  await evaluate(cdp, sessionId, `__app.app.run(${json({ kind: 'object', op: 'param', ids: [locus], field: 'sampleCount', value: 42 })})`);
  const shown = await evaluate(cdp, sessionId, `document.querySelector('#props .row[data-row="param-sampleCount-${locus}"] input')?.value ?? null`);
  const sampleLabel = await evaluate(cdp, sessionId, '__app.app.undoLabel()');
  check('改采样段数：面板行读回 42，撤销条目报的是字段名（同一条 op:param 通路）', shown === '42' && String(sampleLabel).includes('采样段数'), json({ shown, sampleLabel }));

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
  await clickSel(cdp, sessionId, '#menubar button[data-menu="construct"]');
  const bowMenuItem = await evaluate(cdp, sessionId, "[...document.querySelectorAll('#pop button')].some((b) => b.textContent.includes('弓形内部'))");
  check('构造 → 弓形内部 菜单可达（这一项是 INTERIOR_TOOLS 的投影，不是手抄的菜单项）', bowMenuItem === true, String(bowMenuItem));
  await pressKey(cdp, sessionId, 'Escape', 'Escape');

  const errs = await evaluate(cdp, sessionId, 'window.__errors ?? []');
  check('这一整段没有一个未捕获错误（面板行、对话框、父项改写、口径落盘同走一条链）', json(errs) === '[]', json(errs));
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

  /* ⑤ 保存 .gsb：读回来逐字段对，再写回去逐字节对 */
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  await clickSel(cdp, sessionId, '#menubar button[data-menu="file"]');
  await clickByText(cdp, sessionId, '#pop', '另存为');
  await clickSel(cdp, sessionId, '#dialogs [data-act="save-gsb"]');
  const gsb = await gsbInfo(cdp, sessionId);
  check(
    '保存 .gsb：GSKB 头、read() 装回的页数与对象数、零 fault 都与当前文档一致',
    gsb.magic === 'GSKB' && gsb.faults === 0 && gsb.pages === rep0.page.count && gsb.objects === rep0.objects.length,
    json(gsb)
  );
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
    dt.items.add(new File([bytes], 'roundtrip.gsb', { type: 'application/octet-stream' }));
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
  check('打开 .gsb：对象数逐字段不变，且换过的页名真的进了新文档（不是「点了没反应」）',
    r.open?.ok === true && r.after.objects === r.before.objects && r.after.names[0] === 'M6-换过的页', json(r));
  check('换纸清时间线、但会话剪贴板仍在（#110 / #126）',
    r.before.frag === true && r.after.frag === true && r.before.undo !== null && r.after.undo === null,
    json({ before: r.before, after: r.after }));

  /* ③ 损坏字节：硬错误转成「打不开」的一句说明，文档原样保留 */
  const bad = await evaluate(cdp, sessionId, `(async () => {
    const app = __app.app;
    const input = document.querySelector('#dialogs input[data-field="gsb-file"]');
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array([1, 2, 3, 4, 5])], 'bad.gsb'));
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

  /* 构造菜单分组投影：六项是 ALL_TOOLS 的投影，不是手抄进去的菜单项 */
  await clickSel(cdp, sessionId, '#menubar button[data-menu="construct"]');
  const labels = await evaluate(cdp, sessionId, "[...document.querySelectorAll('#pop button')].map((b) => b.textContent)");
  const wanted = ['陪位中线', '陪位点', '等角共轭点', '垂心', '内心', '外心'];
  check('构造菜单里六项专业构造可达（工具表投影，不是手抄菜单项）',
    wanted.every((w) => labels.some((l) => l.includes(w))), json(labels));
  await pressKey(cdp, sessionId, 'Escape', 'Escape');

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

  /* 构造菜单分组投影：十四项是 ALL_TOOLS 的投影 */
  await clickSel(cdp, sessionId, '#menubar button[data-menu="construct"]');
  const labels = await evaluate(cdp, sessionId, "[...document.querySelectorAll('#pop button')].map((b) => b.textContent)");
  const wanted = ['重心', '旁心', '葛尔刚点', '纳格尔点', '外接圆', '内切圆', '九点圆', '欧拉线',
    '调和共轭点', '反演点', '螺旋相似中心', '西姆松线', '根轴', '极线'];
  check('构造菜单里十四项预设构造可达（工具表投影，不是手抄菜单项）',
    wanted.every((w) => labels.some((l) => l.includes(w))), json(labels));
  await pressKey(cdp, sessionId, 'Escape', 'Escape');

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

/** M10：工具语义分组与折叠（参考原版「工具文件夹」的分类列） */
async function checkToolGroups(cdp, sessionId) {
  /* ① 打开构造菜单：6 个语义分组标题，默认全展开，标题是 div 不是 button */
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
  const want = ['基础构造', '三角形的心', '三角形的线与圆', '射影与反演', '弧与内部', '轨迹'];
  check('构造菜单按语义分组：六个组标题，组体一一对应，文案对表',
    shape.titles.length === 6 && shape.bodies === 6 &&
    want.every((w) => shape.titles.some((t) => t.includes(w))), json(shape));
  check('组标题不是 <button>（按 button 查的脚本不会误命中），默认全展开',
    shape.headIsButton === 0 && shape.hidden === 0, json(shape));
  check('分组后工具项数不变（36 个构造工具一个不少）', shape.toolBtns === 36, json(shape));

  /* ② 点组标题折叠：只有那一组的 body 变 hidden，组内按钮仍在 DOM */
  await clickSel(cdp, sessionId, '#pop [data-group-head="triangle-centers"]');
  const folded = await evaluate(cdp, sessionId, `(() => ({
    collapsed: document.querySelector('#pop [data-group-body="triangle-centers"]')?.hidden,
    othersHidden: [...document.querySelectorAll('#pop [data-group-body]')].filter((b) => b.dataset.groupBody !== 'triangle-centers' && b.hidden).length,
    caret: document.querySelector('#pop [data-group-head="triangle-centers"] .pop-group-caret')?.textContent,
    toolBtns: document.querySelectorAll('#pop .pop-item').length
  }))()`);
  check('点组标题折叠该组：body 收起、箭头变、其余组不动、按钮仍在 DOM',
    folded.collapsed === true && folded.othersHidden === 0 && folded.caret === '▸' && folded.toolBtns === 36, json(folded));

  /* ③ 折叠跨菜单重建保持（会话态，Set 存在 Chrome 里） */
  await pressKey(cdp, sessionId, 'Escape', 'Escape');
  await clickSel(cdp, sessionId, '#menubar button[data-menu="construct"]');
  const reopened = await evaluate(cdp, sessionId,
    `document.querySelector('#pop [data-group-body="triangle-centers"]')?.hidden`);
  check('折叠态跨菜单重建保持（会话内视图状态）', reopened === true, String(reopened));

  /* ④ 再点恢复展开 */
  await clickSel(cdp, sessionId, '#pop [data-group-head="triangle-centers"]');
  const expanded = await evaluate(cdp, sessionId, `(() => ({
    collapsed: document.querySelector('#pop [data-group-body="triangle-centers"]')?.hidden,
    hidden: [...document.querySelectorAll('#pop [data-group-body]')].filter((b) => b.hidden).length
  }))()`);
  check('再点组标题恢复展开，且全部组回到展开', expanded.collapsed === false && expanded.hidden === 0, json(expanded));

  /* ⑤ 折叠恢复后，深层工具仍点得出（分组没把入口藏起来）。放在工具箱操作之前——
     点工具箱的组标题会被「点浮层外关闭菜单」那条全局监听收掉 pop，此步必须在菜单还开着时做 */
  await clickByText(cdp, sessionId, '#pop', '重心');
  const armed = await evaluate(cdp, sessionId, '__app.app.report().tool');
  check('分组后深层工具仍可点（构造 › 三角形的心 › 重心 切得过去）', armed === 'centroid', String(armed));

  /* ⑥ 工具箱（左侧常驻列）也按组分区，标题同样可折叠 */
  const palette = await evaluate(cdp, sessionId, `(() => {
    const heads = [...document.querySelectorAll('#palette [data-group-head]')];
    return { groups: heads.map((h) => h.textContent.trim()), bodies: document.querySelectorAll('#palette [data-group-body]').length };
  })()`);
  check('工具箱按组分区：四个组标题（选择与点 / 线工具 / 圆工具 / 多边形）',
    palette.groups.length === 4 && palette.bodies === 4 &&
    ['选择与点', '线工具', '圆工具', '多边形'].every((w) => palette.groups.some((t) => t.includes(w))), json(palette));
  await clickSel(cdp, sessionId, '#palette [data-group-head="lines"]');
  const paletteFold = await evaluate(cdp, sessionId,
    `document.querySelector('#palette [data-group-body="lines"]')?.hidden`);
  check('工具箱的组标题也能折叠', paletteFold === true, String(paletteFold));
  await clickSel(cdp, sessionId, '#palette [data-group-head="lines"]');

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

  /* 构造菜单分组投影：三项是 ALL_TOOLS 的投影 */
  await clickSel(cdp, sessionId, '#menubar button[data-menu="construct"]');
  const labels = await evaluate(cdp, sessionId, "[...document.querySelectorAll('#pop button')].map((b) => b.textContent)");
  const wanted = ['旁切圆', '第一 Brocard 点', '第二 Brocard 点'];
  check('构造菜单里三项 M8b 预设构造可达（工具表投影，不是手抄菜单项）',
    wanted.every((w) => labels.some((l) => l.includes(w))), json(labels));
  await pressKey(cdp, sessionId, 'Escape', 'Escape');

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

/** 六条区带在屏幕上的实际形状。像素只从浏览器读，脚本里不写死任何面板尺寸 */
async function layout(cdp, sessionId) {
  return await evaluate(
    cdp,
    sessionId,
    `(() => {
      const root = document.getElementById('app');
      const box = (sel) => { const el = document.querySelector(sel); return el === null ? null : el.getBoundingClientRect(); };
      const n = (sel) => document.querySelectorAll(sel).length;
      const on = (sel) => getComputedStyle(document.querySelector(sel)).display !== 'none';
      const st = box('#stage'), dk = box('.dock'), mb = document.getElementById('menubar');
      return {
        menus: n('#menubar button'), rail: n('#rail button[data-panel]'), tools: n('#palette button'), tabs: n('#tabbar .tab'), strip: n('#strip'),
        stageW: Math.round(st.width), stageRight: Math.round(st.right), stageH: Math.round(st.height), stageBottom: Math.round(st.bottom),
        dockW: Math.round(dk.width), dockLeft: Math.round(dk.left),
        winW: window.innerWidth, winH: window.innerHeight,
        menubarHidden: getComputedStyle(mb).display === 'none',
        stripHidden: document.getElementById('strip').classList.contains('hidden'),
        gearShown: on('#rail .rail-prefs'),
        presentation: root.classList.contains('presentation'),
        foldedTools: root.classList.contains('fold-tools'),
        propsVisible: getComputedStyle(document.getElementById('props')).display !== 'none'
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
async function clickAt(cdp, sessionId, x, y, button = 'left') {
  const base = { x: Math.round(x), y: Math.round(y), button, clickCount: 1 };
  await cdp.send('Input.dispatchMouseEvent', { ...base, type: 'mousePressed', buttons: button === 'right' ? 2 : 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased', buttons: 0 }, sessionId);
}

async function centerOf(cdp, sessionId, selector) {
  const r = await evaluate(
    cdp,
    sessionId,
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el === null) return null; const b = el.getBoundingClientRect(); return { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2, w: b.width, h: b.height }; })()`
  );
  if (r === null) throw new Error(`找不到元素：${selector}`);
  if (r.w === 0 || r.h === 0) throw new Error(`元素在但尺寸为 0，点不到：${selector}`);
  return r;
}

async function clickSel(cdp, sessionId, selector, button = 'left') {
  const r = await centerOf(cdp, sessionId, selector);
  await clickAt(cdp, sessionId, r.x, r.y, button);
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
