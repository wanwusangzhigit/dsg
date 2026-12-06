/**
 * `UiAction` → 文档 / 视口 / 偏好 的唯一落地处（M4-G-2，#84）。
 *
 * 这份文件存在的意义是「一个动作只有一种解释」：菜单、面板、右键浮层、快捷键、图标栏五条输入路径
 * 在此汇合，于是「从菜单点网格」与「按 Ctrl+G」之间不可能有行为差——它们是同一次 `applyAction` 调用。
 *
 * 每条 case 只做一件事：**翻译成 `Page` / `ToolMachine` 的公开调用**，不在这里判断几何、不在此处存状态。
 * 还没接入的动作（文件读写与导出，M6）走 `notice` 报出来而不是静默返回：
 * 一个不动的按钮比一个说「这一步要到 M6」的按钮坏得多（4.3）。
 */

import { NO_PAGE } from '../command/pages';
import { captureFragment, duplicateTarget, installFragment, type Fragment } from '../document/fragment';
import { ANIM_DURATION, animatableOf, writeAnimValue, type AnimEase, type AnimLoop } from '../document/animation';
import { FONT_FLAG, GRID_MODE, type StyleRecord } from '../io/gsb/model';
import { isNullableNumField } from '../core/objects/params';
import type { Params } from '../core/objects/params';
import { ObjType } from '../core/objects/types';
import { compileFunctionSource } from '../core/expression/function';
import { DEFAULT_FUNCTION_SAMPLES } from '../core/limits';
import type { PageFlagName } from '../document/map';
import { boundsOf } from '../render/display';
import { screenToWorld, ZOOM_STEP, fitTo, oneToOne, unionBox, zoomAtScreen, type WorldBox } from '../render/viewport';
import type { UiAction } from '../ui/action';
import { GRID_MODE_LABELS } from '../ui/menu';
import { NUM_FIELD_LABELS } from '../ui/panel';
import { resetLayout } from '../ui/prefs';
import type { ShellHost } from './host';

export function applyAction(host: ShellHost, action: UiAction): void {
  switch (action.kind) {
    case 'tool':
      host.setTool(action.toolId);
      return;
    case 'flag':
      applyFlag(host, action);
      return;
    case 'panel':
      applyPanel(host, action);
      return;
    case 'view':
      applyView(host, action);
      return;
    case 'selection':
      applySelection(host, action);
      return;
    case 'object':
      applyObject(host, action);
      return;
    case 'mode':
      applyMode(host, action);
      return;
    case 'anim':
      applyAnim(host, action);
      return;
    case 'page':
      applyPage(host, action);
      return;
    case 'history': {
      // 走到这里的唯一路径是「界面问撤销栈要一格」，界面拿不到栈本身（`ShellHost` 的那段注释）
      const back = action.op === 'undo';
      const step = back ? host.undo() : host.redo();
      host.notice(step === null ? (back ? '没有可撤销的一步' : '没有可重做的一步') : `${back ? '已撤销' : '已重做'} ${step.label}`);
      host.refresh();
      return;
    }
    case 'divisions':
      host.setDivisions(action.n);
      return;
    case 'tutorial':
      // 教学的每一步都在画布上做，开关本身只转交给外壳（卡片与对象计数都在 `tutorial.ts`）
      if (action.op === 'start') host.startTutorial();
      else host.stopTutorial();
      return;
    case 'dialog':
      host.openDialog(action.which);
      return;
    case 'graph':
      applyGraph(host, action);
      return;
  }
}

/* ------------------------------------------------------------ 坐标系与函数图像 */

/**
 * 坐标系与函数图像（2.11）的落地处。
 *
 * 两者都是普通文档对象，因此插入/更新照样包在 `host.commit` 里：
 * 撤销栈、快照与 `.gsb` 往返都不需要为它们开第二条路。
 * 表达式编译在内核的表达式引擎里做；这里只负责把失败原因报给状态栏。
 */
function applyGraph(host: ShellHost, action: UiAction & { kind: 'graph' }): void {
  const page = host.page;
  switch (action.op) {
    case 'addCoord': {
      const origin =
        action.origin ??
        screenToWorld(page.viewport, { x: page.viewport.size.width / 2, y: page.viewport.size.height / 2 });
      const made = host.commit({ label: '插入坐标系' }, () =>
        page.add({ type: ObjType.COORD_SYSTEM, value: { origin, ...action.coord } })
      );
      reportMade(host, made, '坐标系');
      break;
    }
    case 'updateCoord': {
      const node = page.scene.node(action.id);
      if (node === undefined || node.params.type !== ObjType.COORD_SYSTEM) {
        host.notice('这个坐标系已经不在文档里');
        break;
      }
      const params: Params = {
        type: ObjType.COORD_SYSTEM,
        value: { origin: node.params.value.origin, ...action.coord }
      };
      host.commit({ label: '调整坐标系', ids: [action.id] }, () => page.scene.replaceParams(action.id, params));
      break;
    }
    case 'addFunction': {
      const built = functionParams(action.source, action.xMin, action.xMax);
      if (!built.ok) {
        host.notice(`函数图像没有插入：${built.why}`);
        break;
      }
      const parents = action.coordId === undefined ? [] : [action.coordId];
      const made = host.commit({ label: '插入函数图像' }, () => page.add(built.params, parents));
      reportMade(host, made, '函数图像');
      break;
    }
    case 'updateFunction': {
      const node = page.scene.node(action.id);
      if (node === undefined || node.params.type !== ObjType.FUNCTION) {
        host.notice('这个函数图像已经不在文档里');
        break;
      }
      const built = functionParams(action.source, action.xMin, action.xMax);
      if (!built.ok) {
        host.notice(`函数图像没有更新：${built.why}`);
        break;
      }
      const params: Params = {
        type: ObjType.FUNCTION,
        value: { ...built.params.value, sampleCount: node.params.value.sampleCount }
      };
      host.commit({ label: '调整函数图像', ids: [action.id] }, () => page.scene.replaceParams(action.id, params));
      break;
    }
  }
  host.refresh();
}

function functionParams(
  source: string,
  xMin: number,
  xMax: number
): { readonly ok: true; readonly params: Extract<Params, { type: ObjType.FUNCTION }> } | { readonly ok: false; readonly why: string } {
  if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || !(xMin < xMax)) {
    return { ok: false, why: '横坐标区间需要两个数，且起点小于终点' };
  }
  const compiled = compileFunctionSource(source);
  if (!compiled.ok) {
    const where = compiled.error.detail?.['index'];
    return { ok: false, why: `表达式有误${where === undefined ? '' : `（位置 ${String(where)}）`}` };
  }
  return {
    ok: true,
    params: {
      type: ObjType.FUNCTION,
      value: { source, expr: compiled.value, xMin, xMax, sampleCount: DEFAULT_FUNCTION_SAMPLES }
    }
  };
}

function reportMade(host: ShellHost, made: { readonly id: number; readonly ok: boolean }, what: string): void {
  if (!made.ok) {
    host.notice(`${what}没有插入：参数不合法`);
    return;
  }
  const node = host.page.scene.node(made.id);
  host.notice(node !== undefined && node.state !== 'valid' ? `${what}已插入，但当前参数画不出来` : `已插入${what}`);
}

/* ------------------------------------------------------------------ 页面位 */

/** 撤销菜单上那一句（第 6 章的 `label`）。三个位各自有正反两说，写在一张表里免得散成六处 */
const FLAG_LABELS: Record<PageFlagName, { readonly on: string; readonly off: string }> = {
  showGrid: { on: '显示网格', off: '隐藏网格' },
  showAxes: { on: '显示坐标轴', off: '隐藏坐标轴' },
  pageLocked: { on: '锁定整页', off: '解锁整页' }
};

function applyFlag(host: ShellHost, action: UiAction & { kind: 'flag' }): void {
  const page = host.page;
  const on = action.on === 'toggle' ? !page.pageFlag(action.flag) : action.on;
  const text = on ? FLAG_LABELS[action.flag].on : FLAG_LABELS[action.flag].off;
  host.commit({ label: text }, () => page.setPageFlag(action.flag, on));
  // 整页锁定的语义（本文 #88）：它是**叠加**在每对象 `OBJ_FLAG.locked` 上的另一道闸，
  // 不去逐个改写对象的锁定位。否则「解锁整页」会把用户原本单独锁着的对象一起解锁——
  // 一次页面级操作抹掉 N 个对象级决定，是撤销都救不回来的那种错。
  if (action.flag === 'pageLocked') host.notice(on ? '已锁定整页：对象不可选中、不可拖动' : '已解除整页锁定');
  host.refresh();
}

/* -------------------------------------------------------------------- 面板 */

function applyPanel(host: ShellHost, action: UiAction & { kind: 'panel' }): void {
  const prefs = host.prefs;
  if (action.op === 'resetLayout') {
    host.setPrefs(resetLayout(prefs));
    host.notice('界面布局已重置（快捷键保持你设置的）');
    return;
  }
  if (action.panel === 'all') {
    // 「全部面板」只有 resetLayout 用得到；其余按面板逐条走，避免一个动作改三份账
    host.setPrefs(resetLayout(prefs));
    return;
  }
  const id = action.panel;
  const now = prefs.panels[id];
  const next = { ...now };
  switch (action.op) {
    case 'show':
      next.visible = true;
      break;
    case 'hide':
      next.visible = false;
      break;
    case 'toggle':
      next.visible = !now.visible;
      break;
    case 'collapse':
      next.collapsed = true;
      break;
    case 'expand':
      next.collapsed = false;
      break;
    case 'toggleCollapse':
      next.collapsed = !now.collapsed;
      break;
  }
  host.setPrefs({ ...prefs, panels: { ...prefs.panels, [id]: next } });
}

/* -------------------------------------------------------------------- 视图 */

function applyView(host: ShellHost, action: UiAction & { kind: 'view' }): void {
  const page = host.page;
  const vp = page.viewport;
  const center = { x: vp.size.width / 2, y: vp.size.height / 2 };
  // 四个缩放/平移动作**不进撤销栈**：它们改的是视口，不是文档（#98）。
  // 把它们记成一格，「撤销刚才那条构造」就会顺带把用户在这之前滚动的视野也退回去
  switch (action.op) {
    case 'zoomIn':
      page.setViewport(zoomAtScreen(vp, center, ZOOM_STEP));
      break;
    case 'zoomOut':
      page.setViewport(zoomAtScreen(vp, center, 1 / ZOOM_STEP));
      break;
    case 'zoomReset':
      page.setViewport(oneToOne(vp));
      break;
    case 'zoomFit': {
      const box = contentBox(page);
      if (box === null) {
        host.notice('这一页还没有可放大的对象');
        return;
      }
      page.setViewport(fitTo(vp, box));
      break;
    }
    case 'gridMode': {
      const mode = action.mode ?? 'square';
      host.commit({ label: `网格图案：${GRID_MODE_LABELS[mode]}` }, () => page.setGridMode(GRID_MODE[mode]));
      // 「无格线」与「关掉网格位」是两件事（#51）：选到 none 时顺手把位打开没有意义，
      // 保持用户当前那个位不动，画不画由 `displayConfigOf` 判
      break;
    }
    case 'bgColor': {
      const color = action.color;
      if (color !== undefined) host.commit({ label: '画布底色' }, () => (page.view = { ...page.view, bgColor: color }));
      break;
    }
  }
  host.refresh();
}

/** 全部有几何的对象的世界包围盒。#2：从未有效过的对象没有几何，不参与「缩放到全图」 */
function contentBox(page: ShellHost['page']): WorldBox | null {
  let box: WorldBox | null = null;
  for (const item of page.items()) {
    if (item.geometry === null) continue;
    const b = boundsOf(item.geometry);
    if (b === null) continue;
    box = box === null ? b : unionBox(box, b);
  }
  return box;
}

/* ------------------------------------------------------------------ 选择集 */

function applySelection(host: ShellHost, action: UiAction & { kind: 'selection' }): void {
  const page = host.page;
  switch (action.op) {
    case 'all':
      page.select(page.items().map((it) => it.id), 'replace');
      break;
    case 'none':
      page.select([], 'replace');
      break;
    case 'reverse': {
      const all = page.items().map((it) => it.id);
      const flipped = all.filter((id) => !page.isSelected(id));
      page.select(flipped, 'replace');
      break;
    }
    case 'copy':
    case 'cut':
    case 'paste':
    case 'duplicate':
      applyClipboard(host, action.op);
      break;
  }
  host.refresh();
}

/**
 * 剪贴板那四条（2.12：复制 / 剪切 / 粘贴 / 原地复制，M5-C）。
 *
 * 三条不是显然的规矩：
 * - **复制不改文档，所以栈上一格都不占**。占一格的「复制」会让 Ctrl+Z 先撤掉一次复制、
 *   画面上什么都不变，用户以为撤销坏了（第 6 章那条「一步只撤一件事」的另一面）。
 * - **剪切是一条命令**，不是「复制 + 删除」两条：按一次 Ctrl+X 只该按一次 Ctrl+Z 回来。
 *   碎片在这一步就装好，删的却只有选中的那几格（级联由依赖图决定，与复制的闭包无关，#111）。
 *   牵连掉的那几个对象由状态栏点名，并且说清「贴回来的是哪一批、撤回来的是哪一批」——两者不等。
 * - **粘贴与原地复制共用同一条 `installFragment`**，差别在两处：落点（粘贴在指针下 #113，
 *   原地复制在原物右下 20 屏幕像素处）与**碎片来源**（粘贴吃剪贴板，原地复制吃当前选择集）。
 *   来源必须分开：原地复制若吃剪贴板，用户复制一样东西、另选一件、按 Ctrl+D 贴出来的却是前者；
 *   而它也不该反过来说「顺手把选择集复制进剪贴板」——那会悄悄换掉用户 Ctrl+V 正要贴的那一批。
 *
 * 每一支都吭一声：剪贴板是「看不见的那一格」，没有反馈时用户不知道自己复制到了什么。
 */
function applyClipboard(host: ShellHost, op: 'copy' | 'cut' | 'paste' | 'duplicate'): void {
  const page = host.page;
  if (op === 'copy' || op === 'cut') {
    const picked = [...page.selection];
    const verb = op === 'copy' ? '复制' : '剪切';
    if (picked.length === 0) {
      host.notice(`先选中对象，再${verb}`);
      return;
    }
    const frag = captureFragment(page, picked);
    if (frag === null) {
      host.notice(`选中的那几个已经不在这页上了，没什么可以${verb}`);
      return;
    }
    const extra = frag.cells.length - frag.picked;
    host.setFragment(frag);
    if (op === 'copy') {
      const said = extra > 0 ? `已${verb} ${frag.picked} 个对象，连带它们依赖的 ${extra} 个前置对象` : `已${verb} ${frag.picked} 个对象`;
      host.notice(`${said}（Ctrl+V 贴到指针处）`);
      return;
    }
    // 删的是选中的那几格，级联由依赖图决定（#111 的另一半）：剪掉一个中点，靠它活着的那些也跟着没，
    // 而剪贴板里只有选中的那几个加上它们的前置。于是「Ctrl+V 贴回来的」与「Ctrl+Z 撤回来的」不是同一批东西，
    // 这一句必须把两者分开——不然用户会以为粘贴能把他被牵连掉的对象找回来
    const doomed = page.scene.subtreeOf(picked);
    host.commit({ label: `剪切 ${frag.picked} 个对象`, roots: picked }, () => page.remove(picked));
    const gone = doomed.length - picked.length;
    host.notice(
      `已剪切 ${picked.length} 个对象` +
        (extra > 0 ? `（剪贴板里连带 ${extra} 个前置对象）` : '') +
        (gone > 0
          ? `，另有 ${gone} 个靠它们活着的对象跟着没——Ctrl+V 只贴得回剪切的那几个，要它们回来得按 Ctrl+Z`
          : '；Ctrl+V 可以把它贴到别处')
    );
    return;
  }

  // 两条的碎片来源不同，上面那一层 if 只管得着复制/剪切，这里因此得再分一次
  let frag: Fragment;
  if (op === 'paste') {
    const held = host.fragment();
    if (held === null) {
      host.notice('剪贴板是空的：先选中对象，再按 Ctrl+C');
      return;
    }
    frag = held;
  } else {
    const picked = [...page.selection];
    if (picked.length === 0) {
      host.notice('先选中对象，再原地复制');
      return;
    }
    const fresh = captureFragment(page, picked);
    if (fresh === null) {
      host.notice('选中的那几个已经不在这页上了，没什么可以原地复制');
      return;
    }
    frag = fresh;
  }
  const verb = op === 'paste' ? '粘贴' : '原地复制';
  const at = op === 'paste' ? host.pastePoint() : duplicateTarget(frag, page.scale);
  const made = host.commit({ label: `${verb} ${frag.cells.length} 个对象` }, () => installFragment(page, frag, at));
  if (made.ids.length === 0) {
    // 一格都没落地：`commit` 发现文档没变，栈上不会多这一条，此处也不报成功
    host.notice(`${verb}没有成功：${made.dropped[0]?.why ?? '这一页不收剪贴板里的东西'}`);
    return;
  }
  host.notice(
    `已${verb}出 ${made.ids.length} 个对象` +
      (made.dropped.length > 0 ? `；另有 ${made.dropped.length} 个贴不出来（${made.dropped[0]?.why ?? ''}）` : '')
  );
}

/* -------------------------------------------------------------------- 对象 */

/** 撤销菜单上的样式名（`STYLE_LABELS`）：一条「描边颜色」比一条「改样式」更容易读懂 */
const STYLE_LABELS: Record<keyof StyleRecord, string> = {
  strokeColor: '描边颜色',
  fillColor: '填充颜色',
  lineWidth: '线宽',
  lineStyle: '线型',
  pointStyle: '点形',
  pointSize: '点径',
  fontName: '字体',
  fontSize: '字号',
  fontFlags: '字形',
  labelVisible: '标签显隐',
  labelOffset: '标签偏移',
  zOrder: '图层'
};

const FONT_BIT_LABELS: Record<keyof typeof FONT_FLAG, string> = { bold: '加粗', italic: '斜体', underline: '下划线' };

function applyObject(host: ShellHost, action: UiAction & { kind: 'object' }): void {
  const page = host.page;
  const ids = action.ids !== undefined && action.ids.length > 0 ? action.ids : [...page.selection];
  // 对象列表删除后，隐藏对象在画布上点不到、也就选不中：没有选择时的「显示隐藏对象」
  // 因此作用于**全部**隐藏对象，否则那些对象只剩撤销一条退路
  const targets =
    ids.length === 0 && action.op === 'visible' && action.on === true
      ? page.items().filter((item) => !visibleOf(page, item.id)).map((item) => item.id)
      : ids;
  if (targets.length === 0 && action.op !== 'select') {
    host.notice('先选中对象，再改它的属性');
    return;
  }
  // 除 `select` 外每一支都改文档，因此每一支都要给一句撤销用的名字（第 6 章）
  switch (action.op) {
    case 'select':
      // `'toggle'` = Shift 点（2.12 的加选）；面板的行永远只带自己那一个 id（#80 的同一判据）
      page.select(ids, action.on === 'toggle' ? 'toggle' : 'replace');
      break;
    case 'delete':
      // `roots` 而不是 `ids`：删除是级联的，那些靠它活着的孩子必须一起进快照，
      // 否则撤销回来的是一位父亲带着三个丢了的孩子
      host.commit({ label: `删除 ${ids.length} 个对象`, roots: ids }, () => page.remove(ids));
      break;
    case 'visible': {
      const on = resolveOn(action.on, targets, (id) => visibleOf(page, id));
      host.commit({ label: on ? '显示对象' : '隐藏对象', ids: targets }, () => page.setVisible(targets, on));
      break;
    }
    case 'locked': {
      const on = resolveOn(action.on, ids, (id) => !page.selectable([id]).includes(id));
      host.commit({ label: on ? '锁定对象' : '解锁对象', ids }, () => page.setLocked(ids, on));
      break;
    }
    case 'label':
      applyLabel(host, ids, action.text);
      break;
    case 'labelVisible': {
      const on = action.on === 'toggle' || action.on === undefined ? !allLabelVisible(page, ids) : action.on;
      host.commit({ label: on ? '显示标签' : '隐藏标签', ids }, () => {
        for (const id of ids) page.setLabelVisible(id, on);
      });
      break;
    }
    case 'style':
      if (action.style !== undefined) {
        const patch = action.style;
        host.commit({ label: styleLabel(patch), ids }, () => {
          for (const id of ids) page.setStyle(id, patch);
        });
      }
      break;
    case 'fontFlag': {
      // 现读现翻：把 `fontFlags ^ bit` 烤进行动里，遇到 #93 跳过重建的那一帧就会「点第二下没反应」（#94）
      const bit = action.bit ?? 'bold';
      const flag = FONT_FLAG[bit];
      host.commit({ label: FONT_BIT_LABELS[bit], ids }, () => {
        for (const id of ids) page.setStyle(id, { fontFlags: page.styleOf(id).fontFlags ^ flag });
      });
      break;
    }
    case 'decimals': {
      const d = toNumber(action.value, page.defaultDecimals);
      host.commit({ label: `小数位 ${d}`, ids }, () => page.setDecimals(ids, d));
      break;
    }
    case 'unit': {
      const unit = typeof action.value === 'string' ? action.value : '';
      host.commit({ label: unit === '' ? '单位：跟随文档' : `单位 ${unit}`, ids }, () => page.setUnitOverride(ids, unit));
      break;
    }
    case 'param': {
      // 那几格数字（2.5 的四格 + 2.7 的采样 / 区间 / 深度）。写的始终是**原始数**：夹进区间、吸附步长、
      // 越界判失效都是求值口径的事（#29 的分工），外壳若先算一遍，面板上就会出现第二套真值。
      // 唯一的例外是取样区间那两格的空输入 = `null` = 「没填，用宿主路径的整个定义域」，它不是 0。
      const field = action.field ?? 'value';
      const raw = action.value;
      const x = typeof raw === 'number' ? raw : (raw === null || raw === undefined || raw === '') && isNullableNumField(field) ? null : Number.NaN;
      if (x !== null && !Number.isFinite(x)) {
        host.notice(`${NUM_FIELD_LABELS[field]}要的是一个数，「${String(raw)}」不是`);
        return;
      }
      host.commit(
        { label: `${NUM_FIELD_LABELS[field]} ${x === null ? '整条定义域' : x}`, ids },
        () => page.setNumField(ids, field, x)
      );
      break;
    }
    case 'iterationSource': {
      // 迭代表换深度来源（2.7）。`value` 是参数对象 id 或 0；合法性由 `Page` 收口（参数不存在 / 成环 / 不是参数
      // 都整格跳过），这里只把控件里的字符串折回一个数，并给撤销条目一个能认出来的名字。
      const raw = typeof action.value === 'number' ? action.value : Number(action.value);
      if (!Number.isInteger(raw) || raw < 0) {
        host.notice('深度来源要选一个参数，或选「常数」');
        return;
      }
      const label = raw === 0 ? '深度来源 常数' : `深度来源 参数 #${raw}`;
      host.commit({ label, ids }, () => page.setIterationDepthSource(ids, raw));
      break;
    }
    case 'animation': {
      // 「什么能报名」只由 `animatableOf` 判一次（#116）：这里不再数一遍类型表，否则 2.15 的两种驱动
      // （参数、路径上的点）要在两处各自长大。混合选择时滤掉不能当驱动的，而不是整批拒绝
      const drivers = ids.filter((id) => animatableOf(page, id) !== null);
      if (drivers.length === 0) {
        host.notice('这几个对象当不了驱动量：2.15 的动画只作用于参数与路径上的点');
        return;
      }
      const on = resolveOn(action.on, drivers, (id) => page.metaOf(id).animated);
      const speed = action.value === undefined ? undefined : toNumber(action.value, 1);
      host.commit({ label: on ? '开启动画' : '关闭动画', ids: drivers }, () => page.setAnimation(drivers, on, speed));
      const skipped = ids.length - drivers.length;
      // 报名这件事在画面上什么都不会动（它只是「下一次播放带上谁」），所以必须吭一声
      host.notice(`${on ? '已报名动画' : '已取消动画'}：${drivers.length} 个驱动量${skipped > 0 ? `（另有 ${skipped} 个对象不能当驱动，已跳过）` : ''}`);
      break;
    }
  }
  host.refresh();
}

/** 一次样式修改的名字。多格一起改时列出来，一屏菜单读得下（`{strokeColor, lineWidth}` → 「描边颜色、线宽」） */
function styleLabel(patch: Partial<StyleRecord>): string {
  const names = (Object.keys(patch) as (keyof StyleRecord)[]).map((k) => STYLE_LABELS[k]);
  return names.length === 0 ? '改样式' : names.join('、');
}

/** 空串 = 「让用户现填」（菜单那条「编辑标签 / 文本」）；有内容 = 直接写（面板那一行的输入框） */
function applyLabel(host: ShellHost, ids: readonly number[], text: string | undefined): void {
  if (text === undefined || text.length === 0) {
    host.openDialog('label', { ids });
    return;
  }
  host.commit({ label: '设置标签', ids }, () => {
    for (const id of ids) host.page.setLabel(id, text);
  });
  host.refresh();
}

/**
 * `'toggle'` 的判据：**全体都已如此才翻转**，否则一律设为 true。
 * 多选里「有的开、有的关」时用户要的是「都开」，不是「都关」——快捷键只能表达翻转，
 * 这一条把 `actionKey` 里省掉 `on` 的代价补回来（#84）。
 */
/**
 * 勾选框类动作的目标态：写 `'toggle'`（或干脆省略）就是**在这里现读现翻**，写布尔就是「一律如此」。
 * 界面上的开关必须走前者——`#93` 会在用户正对着输入框时跳过重建，那一行的 DOM 因此可能属于上一帧；
 * 把「当前值的反面」烤进动作里，第二次点击就会把刚翻过去的值又写成原样（#94）。
 */
function resolveOn(on: boolean | 'toggle' | undefined, ids: readonly number[], current: (id: number) => boolean): boolean {
  if (on !== undefined && on !== 'toggle') return on;
  return !ids.every((id) => current(id));
}

/** 可见位从 `items()` 读：那是渲染层真正用到的那一份，与文件里的 bit0 同源（#75） */
function visibleOf(page: ShellHost['page'], id: number): boolean {
  return page.items().some((it) => it.id === id && it.style.visible);
}

function allLabelVisible(page: ShellHost['page'], ids: readonly number[]): boolean {
  return ids.every((id) => page.styleOf(id).labelVisible === true);
}

function toNumber(value: number | string | null | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const n = typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : fallback;
}

/* -------------------------------------------------------------------- 模式 */

function applyMode(host: ShellHost, action: UiAction & { kind: 'mode' }): void {
  const page = host.page;
  switch (action.mode) {
    case 'presentation': {
      const next = action.on === undefined ? true : action.on === 'toggle' ? !host.presentationActive : action.on;
      // 退出演示要先把「演示期间的改动」交代清楚：交给外壳弹三选一
      if (next) host.setPresentation(true);
      else host.requestExitPresentation();
      return;
    }
    case 'pen':
    case 'eraser':
    case 'text':
    case 'select':
      host.setBoardMode(action.mode);
      return;
    case 'snap':
      applySnap(host, 'enabled', action.on);
      break;
    case 'snapGrid':
      applySnap(host, 'toGrid', action.on);
      break;
    case 'snapObject':
      applySnap(host, 'toObject', action.on);
      break;
    case 'angleUnit':
      host.commit({ label: '角度单位' }, () => page.setCaliber({ angleUnit: toNumber(action.value, page.docs.angleUnit) }));
      break;
    case 'gridSpacing':
      host.commit({ label: '网格间距' }, () => page.setCaliber({ gridSpacing: toNumber(action.value, page.docs.gridSpacing) }));
      break;
    case 'defaultUnit':
      host.commit({ label: '长度单位' }, () => page.setCaliber({ defaultUnit: toNumber(action.value, page.docs.defaultUnit) }));
      break;
    case 'decimals':
      host.commit({ label: '默认小数位' }, () => page.setCaliber({ decimals: toNumber(action.value, page.defaultDecimals) }));
      break;
    case 'font':
      // 「跟随文档默认」的字体只在文档属性对话框里改：菜单上没有字体项，面板也不摆整页那一条（#87）。
      // 动作不带值时是「用户想改字体」这个意图本身，于是把他送到真正能改的地方，而不是就地猜一个名字
      if (typeof action.value === 'string' && action.value.trim() !== '') {
        const name = action.value;
        host.commit({ label: '默认字体' }, () => page.setCaliber({ defaultFont: name }));
      } else host.notice('默认字体在「文档属性…」里设置');
      break;
  }
  host.refresh();
}

/** 吸附的三个位（2.9）。文案分开写：关掉总开关与关掉「吸到格点」是两件不同的事，共用一句会让人以为没生效 */
function applySnap(host: ShellHost, field: 'enabled' | 'toGrid' | 'toObject', on: boolean | 'toggle' | undefined): void {
  const page = host.page;
  const docs = page.docs;
  const now = field === 'enabled' ? docs.snapEnabled : field === 'toGrid' ? docs.snapToGrid : docs.snapToObject;
  const next = on === undefined || on === 'toggle' ? !now : on;
  const text = field === 'enabled' ? '吸附' : `吸附到${field === 'toGrid' ? '格点' : '对象'}`;
  host.commit({ label: `${next ? '开启' : '关闭'}${text}` }, () => page.setSnapFlags({ [field]: next }));
  // 只有总开关那句需要补「两个目标保持原样」：关子位时另一格本来就不动，说了反而像在做别的事
  host.notice(next ? `已开启${text}` : field === 'enabled' ? `已关闭${text}（两个吸附目标保持原样）` : `已关闭${text}`);
}

/* -------------------------------------------------------------------- 动画 */

/**
 * 动画播放器（2.15，M5-D）。
 *
 * 三条纪律都在这份函数里落地：
 * - **一帧都不进撤销栈**（`Animator.advance` 只写 params，不碰 `commit`）。这是禁止事项 3 换了主语：
 *   「一次播放」对应「一次拖动」，栈上只该留下起止。
 * - **停止就把驱动量装回播放之前**（`stop`），所以「动画不改变文件数据」是可核对的而不是一句承诺。
 * - **记录当前状态是唯一那条改文件的路**，形状是「先装回基线、再把当前帧提交」——
 *   顺序反过来（在当前帧上直接 commit）会把「动画中途」当成「播放之前」，撤销就撤不回用户真正的位置（#118）。
 */
function applyAnim(host: ShellHost, action: UiAction & { kind: 'anim' }): void {
  const anim = host.anim;
  const page = host.page;
  switch (action.op) {
    case 'play': {
      const r = anim.start();
      if (r.ok) host.notice(`开始动画：${r.tracks} 个驱动量`);
      else host.notice(r.why === 'nobody' ? '没有报名参与动画的对象：在属性面板勾上「动画」（2.15）' : '那几个对象动画不了：只有参数与路径上的点能当驱动（2.15）');
      break;
    }
    case 'pause':
      if (anim.playing) anim.pause();
      host.notice(anim.playing ? '动画已暂停：画面停在当前这一帧' : '动画本来就没有放着');
      break;
    case 'toggle': {
      const r = anim.toggle();
      if (r === 'paused') host.notice('动画已暂停：画面停在当前这一帧');
      else if (r.ok) host.notice(`开始动画：${r.tracks} 个驱动量`);
      else host.notice(r.why === 'nobody' ? '没有报名参与动画的对象：在属性面板勾上「动画」（2.15）' : '那几个对象动画不了：只有参数与路径上的点能当驱动（2.15）');
      break;
    }
    case 'stop':
      host.notice(anim.restorable ? '动画已停止，驱动量回到播放之前（文件数据没动）' : '动画没有放着，也没有要装回的位置');
      anim.stop();
      break;
    case 'rate': {
      anim.setRate(toNumber(action.value, 1));
      host.notice(`动画速度倍率 ${anim.speedRate}×`);
      break;
    }
    case 'record': {
      if (!anim.playing) {
        host.notice('动画没有放着：文档里那一份就是当前状态，没什么可记录的');
        break;
      }
      const frames = anim.frames();
      if (frames.length === 0) {
        host.notice('现在没有在动的驱动量：报名的那些对象大概已被删掉或改成了不能动画的样子');
        break;
      }
      const ids = frames.map((f) => f.id);
      host.commit({ label: `记录动画状态（${ids.length} 个驱动量）`, ids }, () => {
        // `commit` 之前外壳那道闸已经把基线装回去了（`App.commit` 的第一句），所以这一格的事前快照与动画无关
        for (const f of frames) writeAnimValue(page, f.id, f.value);
      });
      // 记下来的这一份就是新的「播放之前」：再按停止不会把它退回旧位置。
      // 那道闸顺手把播放也停了，这里接着放——「记录状态」不是「暂停」的别名（2.15）
      anim.rebase();
      anim.start();
      host.notice(`已把当前 ${ids.length} 个驱动量记进文档（Ctrl+Z 可以撤掉这一笔）`);
      break;
    }
    default: {
      // 逐格配置（起点 / 终点 / 时长 / 循环 / 缓动 / 退回天然区间）。没有 id 就是界面拼错了动作，报出来而不是猜一个对象
      const id = action.id;
      if (id === undefined) {
        host.notice('这一格配置没带上对象 id');
        break;
      }
      switch (action.op) {
        case 'from':
          anim.patch(id, { from: toNumber(action.value, 0) });
          break;
        case 'to':
          anim.patch(id, { to: toNumber(action.value, 1) });
          break;
        case 'duration':
          anim.patch(id, { duration: toNumber(action.value, ANIM_DURATION.def) });
          break;
        case 'loop':
          anim.patch(id, { loop: action.value as AnimLoop });
          break;
        case 'ease':
          anim.patch(id, { ease: action.value as AnimEase });
          break;
        case 'resetRange':
          anim.resetRange(id);
          break;
      }
      break;
    }
  }
  host.refresh();
}

/* ------------------------------------------------------------------ 页面操作 */

/**
 * 2.11 的页面管理（新建、删除、重命名、复制、排序）与切页。
 *
 * 两族动作落在两个不同的登记处，判据与 #98 那条「视口不是文档内容」是同一条：
 * - 改清单的（增删复制排序）走 `commitPage`，撤销栈上占一格，两个方向装回的是**页的清单**；
 * - 只改「看着哪一页」的（上一页 / 下一页 / 点标签）走 `gotoPage`，**不进栈**。
 *   把切页记进栈，「撤销刚才那一步」会先撤掉五次翻页才撤到那条构造——用户按的是撤销，不是倒带。
 *
 * 每一步都补一句 `notice`：这些动作改的是标签栏那一排小格子，画面上没有别的东西会动，
 * 不吭声的话用户不知道自己刚才那一下点中了什么（4.3 的「出错要能继续工作」的同一条要求）。
 */
function applyPage(host: ShellHost, action: UiAction & { kind: 'page' }): void {
  const doc = host.doc;
  const page = doc.current;
  const where = (): string => `第 ${doc.index + 1}/${doc.pageCount} 页`;
  switch (action.op) {
    case 'new': {
      let made = NO_PAGE;
      host.commitPage('新建页面', () => {
        made = doc.newPage().pageId;
        return made;
      });
      host.notice(`已新建页面「${doc.page(made)?.name ?? ''}」，${where()}`);
      break;
    }
    case 'duplicate': {
      let copy = NO_PAGE;
      host.commitPage(`复制页面 ${page.name}`, () => {
        const made = doc.duplicate(page.pageId);
        copy = made?.pageId ?? NO_PAGE;
        return copy;
      });
      // 只有最后一页时 `duplicate` 照样成功，所以这里报的是副本的名字而不是「复制失败」
      host.notice(copy === NO_PAGE ? '这一页不存在，没法复制' : `已复制出「${doc.page(copy)?.name ?? ''}」，${where()}`);
      break;
    }
    case 'delete': {
      // #106：容器返回 false 而不是抛错，那句话由这里说出来。撤销栈上还留着那一页的实例，撤回来原样复活
      if (doc.pageCount <= 1) {
        host.notice('文档至少要保留一页，最后一页删不掉（撤销「删除页面」也就不用把空文档撤回来）');
        break;
      }
      const name = page.name;
      host.commitPage(`删除页面 ${name}`, () => {
        doc.remove(page.pageId);
        return page.pageId;
      });
      host.notice(`已删除页面「${name}」，${where()}；Ctrl+Z 可以把这一页连同它的对象一起撤回来`);
      break;
    }
    case 'rename': {
      // 名字是一句要打字的话，所以不带值的那一下是「想改名」这个意图本身：把他送到真正能改的地方（与 `mode:font` 同一条）
      if (action.name === undefined) {
        host.openDialog('renamePage');
        break;
      }
      const was = page.name;
      let done = false;
      // 改名走 `commit` 而不是 `commitPage`：页名在 `PageState` 里，动的是一页的内容而不是清单
      host.commit({ label: `重命名页面 ${was}` }, () => {
        done = page.rename(action.name ?? '');
        return done;
      });
      host.notice(done ? `已把「${was}」改名为「${page.name}」` : `这个名字没有起作用（空白、或和原来一样）`);
      break;
    }
    case 'moveLeft':
    case 'moveRight': {
      const left = action.op === 'moveLeft';
      const text = left ? '页面左移一格' : '页面右移一格';
      let moved = false;
      host.commitPage(text, () => {
        moved = doc.moveCurrent(left ? -1 : 1);
        return page.pageId;
      });
      host.notice(moved ? `已把「${page.name}」挪到第 ${doc.index + 1} 格` : left ? '这一页已经在最左，没有更左的一格' : '这一页已经在最右，没有更右的一格');
      break;
    }
    case 'next':
      host.notice(host.gotoPage(doc.index + 1) ? `${where()}：${doc.current.name}` : '已经是最后一页');
      break;
    case 'prev':
      host.notice(host.gotoPage(doc.index - 1) ? `${where()}：${doc.current.name}` : '已经是第一页');
      break;
    case 'goto': {
      // 标签栏那一次点击落在这里：切换动作由本层发出而不是由 `chrome.ts` 直接改容器，
      // 「一个动作只有一种解释」那条（#84）对标签栏同样成立
      host.gotoPage(action.index ?? 0);
      host.notice(`${where()}：${doc.current.name}`);
      break;
    }
  }
  host.refresh();
}
