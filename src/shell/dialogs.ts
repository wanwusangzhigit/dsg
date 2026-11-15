/**
 * 对话框（M4-G-2，agents.md 4.1 / 4.2 / 4.6）。
 *
 * 这个文件只干一件事：把「需要一整个表单才能说完的事」摆成模态，然后把用户填的那个值
 * 交回**同一批** `UiAction`（#84）。于是这里有四条规矩：
 *
 * 1. **不新造控件工厂**。每一栏都是 `row_control.ts` 产出的那个控件——面板里的小数位输入框与
 *    「对象属性…」里的小数位输入框是同一个函数调用，不会有第二份 min/max 或第二套取值口径。
 * 2. **不自己列待办文案**。还没接通的对话框（打开 / 保存 / 导出…）显示的提示语取自菜单模型的
 *    `pending` 字段（`collectPending()`）。占位说明因此只有一份，改菜单那一处，对话框跟着改。
 * 3. **文档变更一律 `host.run`**；只有偏好（4.2 那一层）允许直接 `host.setPrefs`，
 *    因为对话框本身就是偏好的编辑器，而「拖宽面板」走的也是同一条通道。
 * 4. **改了就生效，不假装能「取消」**。所有字段直接写回模型，页脚只有一个「关闭」按钮。
 *    一个「取消」按钮回滚不了已经发出去的动作，留着它就是撒谎；撤销要到 M5 的命令层才有真回路。
 */

import { defaultMeta } from '../io/gsb/model';
import { copyPng, encodeUtf8, outputBytes, pdfBytesOf, readGsbFile } from './exports';
import { desktopBridge } from './desktop';
import { PANEL_IDS, type UiAction } from '../ui/action';
import { PANEL_TITLES, collectPending, labelOfActionKey, menuById } from '../ui/menu';
import { animationGroups, documentRows, iterationGroups, propertyGroups } from '../ui/panel';
import { PANEL_SIZE_LIMITS, defaultPrefs, type DockSide, type UiPrefs } from '../ui/prefs';
import { defaultShortcuts, isBindable, shortcutCollisions } from '../ui/shortcuts';
import type { ShellHost } from './host';
import { isEditingIn, makeButton, rowControl } from './row_control';

/** 「快捷键与手势…」里那一栏手势。逐条对应 `shell/app.ts` 真实实现了的输入路径（不写没有的手势） */
const GESTURES: readonly { readonly name: string; readonly detail: string }[] = [
  { name: '拖框选择', detail: '选择工具在空白处按下并拖动，松开选中框内对象' },
  { name: 'Shift 加选', detail: '按住 Shift 点对象 = 加选 / 减选（2.12）' },
  { name: 'Space 临时抓手', detail: '按住空格期间任何工具都先让位给平移（4.6）' },
  { name: 'Ctrl + 滚轮', detail: '以指针为中心缩放（触控板双指捏合折算成同一条）' },
  { name: '双指拖动', detail: '平移画面；捏合 = 缩放（4.3）' },
  { name: '长按', detail: '触屏长按 0.5 秒等价于一次右击，弹出上下文菜单（4.3）' },
  { name: 'Esc', detail: '中止当前构造与框选；Enter 结束文本输入' }
];

/** 停靠方位的显示名。可选方位的清单住在 `ui/prefs.ts`（`DOCKS`），这里只负责说成人话 */
const DOCK_LABELS: Record<DockSide, string> = { left: '左', right: '右', top: '上', bottom: '下', float: '浮动' };

export class Dialogs {
  private current: string | null = null;
  /** 打开时带上来的参数（「对象属性…」的 id 集）。留着是因为重建必须拿得到同一份，不能猜 */
  private args: { readonly ids?: readonly number[] } | undefined;

  constructor(
    private readonly host: ShellHost,
    private readonly layer: HTMLElement
  ) {
    // 遮罩本身也是控件：点空白处关闭。键盘上的 Esc 由 `app.ts` 统一处理，两处不各自监听一次
    this.layer.addEventListener('pointerdown', (e) => {
      if (e.target === this.layer) this.close();
    });
  }

  get isOpen(): boolean {
    return this.current !== null;
  }

  get name(): string | null {
    return this.current;
  }

  open(which: string, args?: { readonly ids?: readonly number[] }): void {
    this.current = which;
    this.args = args;
    this.render();
    // 焦点落在第一个能输入的控件上：对话框的意义就是「接下来该打字了」，键盘用户不该再找一遍。
    // 这一步只在**用户主动打开**时做：同步式的重建若也抢焦点，在面板里打字的光标就会被对话框搬走
    const first = this.layer.querySelector<HTMLElement>('input:not([type="checkbox"]):not([type="color"]), select');
    first?.focus();
  }

  close(): void {
    this.current = null;
    this.args = undefined;
    this.render();
  }

  /** 卡片本体是模型的函数：每次都整张重建，界面上不存在「对话框里的值」这一份副本 */
  private render(): void {
    // 可见性只在这里决定：`#dialogs` 在 HTML 里默认带 hidden，而一张空遮罩若仍可见就会吃掉整块画布的点击
    this.layer.hidden = this.current === null;
    if (this.current === null) {
      this.layer.replaceChildren();
      return;
    }
    this.layer.replaceChildren(this.build(this.current, this.args));
  }

  /**
   * 对话框里的每一个控件动作都走这里：先交给 `host.run`（同一条 `UiAction` 的唯一落地处），
   * 再**强制**重画一次卡片。
   *
   * 不能只靠 `host.run` 顺带触发的 `refresh()`：`open()` 会把焦点落在第一个输入控件上，
   * 而 `Dialogs.refresh()` 的焦点守卫（#93）见焦点还在卡片里就跳过重画——那道闸要挡的是
   * 时钟每帧重画与「用户正在打字」，可控件发出的 `change`/`click` 是一次**已经做完**的决定。
   * 少了这一下，迭代表把深度交给参数之后，「迭代深度」那一行仍显示成可编辑的数字框，
   * 而模型里它已经是只读了（M5-E2 的浏览器验收第 168 条抓到的正是这个）。
   */
  private run(action: UiAction): void {
    this.host.run(action);
    this.render();
  }

  /**
   * 每次界面同步时刷新开着的那个对话框（值来自模型，所以面板改了这里也跟着变）。
   * 焦点在对话框的输入控件里时跳过：重建会丢掉焦点、关掉正在用的取色器，
   * 而那一格显示的正是用户刚写进去的值——等他离开控件再与模型对齐（`isEditingIn` 的同一理由）。
   */
  refresh(): void {
    if (this.current !== null && !isEditingIn(this.layer)) this.render();
  }

  private build(which: string, args?: { readonly ids?: readonly number[] }): HTMLElement {
    switch (which) {
      case 'documentOptions':
        return this.card('文档属性', this.documentBody(), '改动即时生效；口径属文档，会随 `.gsb` 一起保存');
      case 'objectProperties':
        return this.card('对象属性', this.objectBody(args?.ids), null);
      case 'shortcuts':
        return this.card('快捷键与手势', this.shortcutsBody(), '键位属界面偏好，不随文档走（4.2）');
      case 'preferences':
        return this.card('偏好设置', this.preferencesBody(), '布局与快捷键都存在用户偏好里，与文档数据分离（4.2）');
      case 'label':
        return this.card('编辑标签 / 文本', this.labelBody(args?.ids ?? []), null);
      case 'animate':
        // 「动画配置台」（2.15）。逐格配置在这里，全局控制在「显示」菜单上也有平铺项：对话框是那个「配一次看一路」的地方
        return this.card('动画', this.animateBody(), '「报名」与对象自带的倍率随 `.gsb` 保存；时长、循环、缓动与这里的整体倍率属会话（#116）');
      case 'iterTable':
        return this.card('迭代表', this.iterBody(), '深度与深度来源都在对象的 payload 里，随 `.gsb` 保存；分级着色由渲染层按层数取');
      case 'renamePage':
        return this.card('重命名页面', this.renamePageBody(), '页名只写进 PAGE，不参与对象编号（8.4）');
      case 'about':
        return this.card('关于几何画板', this.aboutBody(), null);
      // M6 读入侧：`<input type="file">` 在 Chromium 与 Electron 里都弹系统文件对话框，一个入口两处用
      case 'open':
        return this.card('打开文档', this.openBody(), '打开会替换整份文档并清空撤销栈；会话剪贴板仍在（#110 / #126）');
      // M6 写出侧：这四张卡片以前走 default 分支的「这一步还没有接通」，现在真能产出字节（#126）。
      // 保存与另存为在浏览器里是同一个动作（没有「当前路径」），说明写清楚而不是留两个一样的空壳。
      case 'save':
      case 'saveAs':
        return this.card('保存文档', this.saveBody(), '浏览器里保存 = 下载一份 .gsb；Electron 落地后「保存」写回当前路径');
      case 'exportPng':
        return this.card('导出图片', this.exportBody(), 'SVG 按图层分组保留结构；PNG 重放画布那一帧，倍率只改分辨率');
      case 'copyImage':
        return this.card('复制为图片', this.copyBody(), '与「文件 › 导出图片…」共用同一个 PNG 编码器（#110）');
      default:
        return this.card(
          '这一步还没有接通',
          this.pendingBody(which),
          null
        );
    }
  }

  /* ---------------------------------------------------------------- 各对话框 */

  private documentBody(): HTMLElement {
    const box = document.createElement('div');
    box.className = 'form';
    for (const r of documentRows(this.host.panelInput().document)) box.appendChild(rowControl(r, (a) => this.run(a)));
    const why = document.createElement('p');
    why.className = 'note';
    why.textContent = '这几项是整页的度量约定（#87）：属性面板只管「这个对象长什么样」，口径归这里。';
    box.appendChild(why);
    return box;
  }

  /**
   * 「对象属性…」就是把属性面板的那几组行换个地方摆（同一份 `propertyGroups`、同一个控件工厂）。
   * 这不是冗余而是 4.1 的要求：面板可以被人收起，菜单里那条入口必须照样能改到同样的东西。
   */
  private objectBody(ids: readonly number[] | undefined): HTMLElement {
    const host = this.host;
    const input = host.panelInput();
    const picked = ids !== undefined && ids.length > 0 ? ids : input.selection;
    const box = document.createElement('div');
    box.className = 'form';
    if (picked.length === 0) {
      const p = document.createElement('p');
      p.className = 'note';
      p.textContent = '还没有选中对象。在画布上点一下，或在对象列表里选一行。';
      box.appendChild(p);
      box.appendChild(rowControl(
        { key: 'dlg:objects', label: '打开对象列表', kind: 'action', value: '', action: { kind: 'panel', panel: 'objects', op: 'show' } },
        (a) => this.run(a)
      ));
      return box;
    }
    const groups = propertyGroups({ ...input, selection: picked });
    for (const g of groups) {
      const sec = document.createElement('section');
      sec.className = 'group';
      sec.dataset['group'] = g.id;
      const h = document.createElement('h3');
      h.textContent = g.title;
      sec.appendChild(h);
      for (const r of g.rows) sec.appendChild(rowControl(r, (a) => this.run(a)));
      box.appendChild(sec);
    }
    return box;
  }

  /**
   * 「动画…」（2.15，M5-D）。行的来源与属性面板同源：`animationGroups` 里那一组 `animRows`
   * 与面板单选一个驱动量时看到的是一模一样的几格（#84：一个意图只有一种表达）。
   * 一栏都没有时不是空白一张卡：说清楚「谁才能报名」，因为这一格判据住在 `animatableOf` 而不是这里。
   */
  private animateBody(): HTMLElement {
    const host = this.host;
    const box = document.createElement('div');
    box.className = 'form';
    const groups = animationGroups(host.panelInput());
    for (const g of groups) {
      const sec = document.createElement('section');
      sec.className = 'group';
      sec.dataset['group'] = g.id;
      const h = document.createElement('h3');
      h.textContent = g.title;
      sec.appendChild(h);
      for (const r of g.rows) sec.appendChild(rowControl(r, (a) => this.run(a)));
      box.appendChild(sec);
    }
    if (groups.length < 2) {
      const p = document.createElement('p');
      p.className = 'note';
      p.textContent = '这一页现在没有能当驱动量的对象。2.15 说的是两种：新建参数（参数的值在区间里动）与落在路径上的点（沿那条路径动）。';
      box.appendChild(p);
    }
    return box;
  }

  /**
   * 「迭代表…」（2.7，M5-E2）。与「动画…」同一形状：行来自 `ui/panel.ts` 的 `iterationGroups`，
   * 控件仍由 `row_control.ts` 产出，于是深度那一格与属性面板发出的是同一条 `object:param` 动作。
   *
   * 一页没有迭代时不是空卡：说清迭代在哪儿构造、深度来源要哪种对象，免得这一格看起来像坏了。
   */
  private iterBody(): HTMLElement {
    const host = this.host;
    const box = document.createElement('div');
    box.className = 'form';
    const groups = iterationGroups(host.panelInput());
    for (const g of groups) {
      const sec = document.createElement('section');
      sec.className = 'group';
      sec.dataset['group'] = g.id;
      const h = document.createElement('h3');
      h.textContent = g.title;
      sec.appendChild(h);
      for (const r of g.rows) sec.appendChild(rowControl(r, (a) => this.run(a)));
      box.appendChild(sec);
    }
    if (groups.length === 0) {
      const p = document.createElement('p');
      p.className = 'note';
      p.textContent = '这一页还没有迭代对象。迭代由「变换」菜单里的迭代工具构造；深度可以是常数，也可以交给一个参数对象（「度量 → 新建参数」点出一个）。';
      box.appendChild(p);
    }
    return box;
  }

  /** 快捷键表（4.6）。每行：动作名（取自菜单路径）+ 键位输入框 + 非法/冲突的就地报告 */
  private shortcutsBody(): HTMLElement {
    const host = this.host;
    const box = document.createElement('div');
    box.className = 'form wide';
    const table = { ...host.prefs.shortcuts };

    const wrap = document.createElement('div');
    wrap.className = 'keys';
    for (const key of Object.keys(table).sort()) {
      const line = document.createElement('div');
      line.className = 'keyrow';
      line.dataset['key'] = key;
      const name = document.createElement('span');
      name.className = 'kname';
      name.textContent = labelOfActionKey(key) ?? key;
      line.appendChild(name);
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.value = table[key] ?? '';
      inp.placeholder = '（未绑定）';
      inp.dataset['value'] = table[key] ?? '';
      inp.addEventListener('change', () => {
        const bind = inp.value.trim();
        // 空串是「用户主动解绑」，与「这条没改过」不同，必须原样写回（`sanitize` 那边同一口径）
        if (bind !== '' && !isBindable(bind)) {
          inp.classList.add('bad');
          host.notice(`「${bind}」按不出来，没有存`);
          return;
        }
        const next = { ...host.prefs.shortcuts, [key]: bind };
        host.setPrefs({ ...host.prefs, shortcuts: next });
        const clash = shortcutCollisions(next).find((c) => c.keys.includes(key));
        inp.classList.toggle('bad', clash !== undefined);
        if (clash !== undefined) host.notice(`${bind} 已经绑在 ${clash.keys.join(' / ')} 上：后写的那条生效`);
        this.refresh();
      });
      line.appendChild(inp);
      const clear = makeButton('清除', 'mini');
      clear.addEventListener('click', () => {
        host.setPrefs({ ...host.prefs, shortcuts: { ...host.prefs.shortcuts, [key]: '' } });
        this.refresh();
      });
      line.appendChild(clear);
      wrap.appendChild(line);
    }
    box.appendChild(wrap);

    const clash = shortcutCollisions(table);
    for (const c of clash) {
      const p = document.createElement('p');
      p.className = 'note bad';
      p.textContent = `冲突：${c.normalized} 同时绑在 ${c.keys.join(' 与 ')}`;
      box.appendChild(p);
    }

    const tools = document.createElement('p');
    tools.className = 'note';
    tools.textContent = `工具的单字母键位（${menuById('tools').items.length} 项）与其余键位同表管理，菜单右侧的提示就是这张表的投影。`;
    box.appendChild(tools);

    const restore = makeButton('恢复默认键位', 'row-action');
    restore.addEventListener('click', () => {
      host.setPrefs({ ...host.prefs, shortcuts: defaultShortcuts() });
      host.notice('键位已回到默认（布局没动）');
      this.refresh();
    });
    box.appendChild(restore);

    const h = document.createElement('h3');
    h.textContent = '手势';
    box.appendChild(h);
    for (const g of GESTURES) {
      const line = document.createElement('div');
      line.className = 'gesture';
      const name = document.createElement('b');
      name.textContent = g.name;
      const detail = document.createElement('span');
      detail.textContent = g.detail;
      line.append(name, detail);
      box.appendChild(line);
    }
    return box;
  }

  /** 偏好设置：区带显隐 + 每块面板的显隐 / 折叠 / 停靠 / 尺寸 + 两条退路（重置布局、恢复全部默认） */
  private preferencesBody(): HTMLElement {
    const host = this.host;
    const box = document.createElement('div');
    box.className = 'form';
    const write = (next: UiPrefs): void => {
      host.setPrefs(next);
      this.refresh();
    };

    const chrome = document.createElement('section');
    chrome.className = 'group';
    const ch = document.createElement('h3');
    ch.textContent = '区带';
    chrome.appendChild(ch);
    for (const [field, label] of [
      ['menubar', '菜单栏'],
      ['tabbar', '页面标签栏'],
      ['statusbar', '状态栏']
    ] as const) {
      const line = document.createElement('div');
      line.className = 'row row-bool';
      line.dataset['row'] = `pref:chrome:${field}`;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = host.prefs.chrome[field];
      cb.addEventListener('change', () => write({ ...host.prefs, chrome: { ...host.prefs.chrome, [field]: cb.checked } }));
      const lab = document.createElement('label');
      lab.textContent = label;
      lab.appendChild(cb);
      line.appendChild(lab);
      chrome.appendChild(line);
    }
    box.appendChild(chrome);

    for (const id of PANEL_IDS) {
      const layout = host.prefs.panels[id];
      const sec = document.createElement('section');
      sec.className = 'group';
      sec.dataset['panel'] = id;
      const h = document.createElement('h3');
      h.textContent = PANEL_TITLES[id];
      sec.appendChild(h);

      // 现读现改：`layout` 是这张卡片建好时的那一份，用户在此之前又翻了显隐/折叠的话，
      // 拿它做底会把新状态盖回去（同一份值不该有两个来源，#86）
      const patch = (next: Partial<typeof layout>): void => {
        const now = host.prefs.panels[id];
        write({ ...host.prefs, panels: { ...host.prefs.panels, [id]: { ...now, ...next } } });
      };

      sec.appendChild(rowControl(
        { key: `pref:${id}:visible`, label: '显示', kind: 'bool', value: layout.visible, action: { kind: 'panel', panel: id, op: 'toggle' } },
        (a) => this.run(a)
      ));
      sec.appendChild(rowControl(
        { key: `pref:${id}:collapsed`, label: '折叠成图标栏', kind: 'bool', value: layout.collapsed, action: { kind: 'panel', panel: id, op: 'toggleCollapse' } },
        (a) => this.run(a)
      ));

      // 这两格是真控件，但今天改了不重排：布局只有「左＝工具栏 / 右＝面板」两条区带，
      // 把面板搬到上/下/浮动还没做。留一个能选、选了没反应的下拉框比少这一格坏得多——
      // 用户会以为布局已经改了，然后去别处找设置（#97）
      sec.appendChild(rowControl(
        { key: `pref:${id}:dock`, label: '停靠', kind: 'readonly', value: DOCK_LABELS[layout.dock], action: { kind: 'panel', panel: id, op: 'show' }, disabled: `当前${DOCK_LABELS[layout.dock]} · 区带重排还没做，这个值先存着` },
        (a) => this.run(a)
      ));

      const limits = PANEL_SIZE_LIMITS[id];
      for (const [field, label, lo, hi] of [
        ['width', '宽', limits.minWidth, limits.maxWidth],
        ['height', '高', limits.minHeight, limits.maxHeight]
      ] as const) {
        // 工具栏占满画布那一行，它的高由网格行决定，`tools.height` 因此只是存着的一份历史值；
        // 右侧那两块的「高」是 dock 里的 flex-basis，写了就变（另见 LAYOUT.md 的「哪些字段今天真的有效」）
        if (field === 'height' && id === 'tools') {
          sec.appendChild(rowControl(
            { key: `pref:${id}:height`, label, kind: 'readonly', value: layout.height, action: { kind: 'panel', panel: id, op: 'show' }, disabled: '工具栏跟着画布那一行长高，这个数暂时没用到' },
            (a) => this.run(a)
          ));
          continue;
        }
        const line = document.createElement('div');
        line.className = 'row row-number';
        line.dataset['row'] = `pref:${id}:${field}`;
        const lab = document.createElement('label');
        lab.textContent = label;
        line.appendChild(lab);
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.min = String(lo);
        inp.max = String(hi);
        inp.value = String(layout[field]);
        inp.dataset['value'] = String(layout[field]);
        inp.addEventListener('change', () => {
          const raw = Number(inp.value);
          const v = Number.isFinite(raw) ? Math.min(hi, Math.max(lo, raw)) : layout[field];
          inp.value = String(v);
          patch({ [field]: v });
        });
        line.appendChild(inp);
        const px = document.createElement('span');
        px.className = 'unit';
        px.textContent = 'px';
        line.appendChild(px);
        sec.appendChild(line);
      }
      box.appendChild(sec);
    }

    box.appendChild(rowControl(
      { key: 'pref:resetLayout', label: '重置界面布局', kind: 'action', value: '', action: { kind: 'panel', panel: 'all', op: 'resetLayout' } },
      (a) => this.run(a)
    ));
    box.appendChild(rowControl(
      { key: 'pref:keys', label: '快捷键与手势…', kind: 'action', value: '', action: { kind: 'dialog', which: 'shortcuts' } },
      (a) => this.run(a)
    ));
    const all = makeButton('偏好整份恢复默认（含键位）', 'row-action');
    all.addEventListener('click', () => {
      write(defaultPrefs());
      host.notice('偏好已整份恢复默认');
      this.refresh();
    });
    box.appendChild(all);
    return box;
  }

  /** 「编辑标签 / 文本」：菜单那条只带 id 不带文字时落到这里（2.1 的自定义文本、8.4 的 label 字段） */
  private labelBody(ids: readonly number[]): HTMLElement {
    const host = this.host;
    const box = document.createElement('div');
    box.className = 'form';
    if (ids.length === 0) {
      const p = document.createElement('p');
      p.className = 'note';
      p.textContent = '没有要改标签的对象。';
      box.appendChild(p);
      return box;
    }
    if (ids.length > 1) {
      const p = document.createElement('p');
      p.className = 'note';
      p.textContent = `选了 ${ids.length} 个对象，标签只能一个一个改（否则 N 个标签会变成同一句话）。`;
      box.appendChild(p);
      return box;
    }
    const id = ids[0]!;
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.dataset['row'] = 'label:text';
    inp.value = host.page.labelOf(id);
    inp.placeholder = '留空 = 回到自动标签';
    const line = document.createElement('div');
    line.className = 'row row-text';
    const lab = document.createElement('label');
    lab.textContent = `「${host.page.displayNameOf(id)}」的标签`;
    line.append(lab, inp);
    box.appendChild(line);
    const ok = makeButton('确定', 'primary');
    const apply = (): void => {
      host.run({ kind: 'object', op: 'label', ids: [id], text: inp.value });
      this.close();
    };
    ok.addEventListener('click', apply);
    // Enter 就是「确定」：改标签是打字活，每次都要摸一下鼠标才是多余动作
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') apply();
    });
    const foot = document.createElement('div');
    foot.className = 'foot';
    foot.appendChild(ok);
    box.appendChild(foot);
    return box;
  }

  /**
   * 「重命名页面…」：一格文本 + 确定，与「编辑标签」同一个形状（4.1 的两步之内）。
   * 这里**不查名字撞车**：页名唯一不是格式要求，两个页同名是用户自己打的字，
   * 拒绝他反而是把「重命名」变成「选一个系统没占用的名字」。容器给自己新建的页起名时才要唯一（`uniqueName`）。
   */
  private renamePageBody(): HTMLElement {
    const host = this.host;
    const page = host.page;
    const box = document.createElement('div');
    box.className = 'form';
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.dataset['row'] = 'page:name';
    inp.value = page.name;
    inp.maxLength = 40;
    inp.placeholder = '留空 = 不改名';
    const line = document.createElement('div');
    line.className = 'row row-text';
    const lab = document.createElement('label');
    lab.textContent = `第 ${host.doc.index + 1} / ${host.doc.pageCount} 页（页号 ${page.pageId}）`;
    line.append(lab, inp);
    box.appendChild(line);
    const ok = makeButton('确定', 'primary');
    const apply = (): void => {
      host.run({ kind: 'page', op: 'rename', name: inp.value });
      this.close();
    };
    ok.addEventListener('click', apply);
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') apply();
    });
    const foot = document.createElement('div');
    foot.className = 'foot';
    foot.appendChild(ok);
    box.appendChild(foot);
    return box;
  }

  private aboutBody(): HTMLElement {
    const box = document.createElement('div');
    box.className = 'form about';
    const add = (cls: string, text: string): HTMLElement => {
      const p = document.createElement('p');
      p.className = cls;
      p.textContent = text;
      box.appendChild(p);
      return p;
    };
    add('title', '几何画板（重制版）');
    add('mono', `版本 ${defaultMeta().appVersion} · 文档格式 .gsb`);
    add('note', '动态几何环境：作图与验证分离，度量值实时跟随拖动。');
    add('note', '完全离线运行，不联网、不加载外部资源。');
    box.appendChild(rowControl(
      { key: 'about:keys', label: '快捷键与手势…', kind: 'action', value: '', action: { kind: 'dialog', which: 'shortcuts' } },
      (a) => this.run(a)
    ));
    return box;
  }

  /** 待接的对话框：文案取自菜单模型，不在这里重抄一遍待办（文件头规矩 2） */
  /* ------------------------------------------------------- M6 写出侧（#126） */

  /**
   * 「保存 / 另存为」：浏览器里没有「当前路径」，两者都是下载一份 `.gsb`。
   * 字节来自 `gsbBytesOf` = `write(doc.toGsb(defaultMeta()))`，与内核读写同一条链——
   * 于是「保存再打开逐字段相等」现在在浏览器里就能验，不必等 Electron 的文件对话框。
   */
  private saveBody(): HTMLElement {
    const box = document.createElement('div');
    box.className = 'form';
    const input = document.createElement('input');
    input.type = 'text';
    input.value = this.host.exports.name();
    input.dataset['field'] = 'name';
    box.appendChild(this.controlRow('文件名', input));

    const go = makeButton('保存 .gsb', 'primary');
    go.dataset['act'] = 'save-gsb';
    go.addEventListener('click', () => void this.doSave(input.value));
    box.appendChild(go);
    box.appendChild(this.note('浏览器里「保存」与「另存为」都不改文档、不占撤销栈；Electron 里会写回你选的路径。文件内容与 FORMAT.md 的字节口径完全一致。'));
    return box;
  }

  /** 「打开文档」：一个常驻的 file input，浏览器与 Electron 都用它（Electron 的 Chromium 自己弹原生对话框） */
  private openBody(): HTMLElement {
    const box = document.createElement('div');
    box.className = 'form';
    box.appendChild(this.note('选择一份 .gsb 文件。当前文档会被替换：撤销栈清空、动画账作废，但会话剪贴板仍在（#110 / #126）。'));
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.gsb,application/octet-stream';
    input.dataset['field'] = 'gsb-file';
    box.appendChild(this.controlRow('文件', input));
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file === undefined) return;
      void (async () => {
        const bytes = await readGsbFile(file);
        const result = this.host.openGsb(bytes, file.name);
        this.host.notice(result.message);
        this.host.refresh();
      })();
    });
    return box;
  }

  /** 「导出图片…」：格式（PNG / SVG）+ PNG 的分辨率倍率，外加一个共享编码器的「复制为图片」 */
  private exportBody(): HTMLElement {
    const box = document.createElement('div');
    box.className = 'form';
    const format = this.selectControl('format', [
      ['png', 'PNG（位图）'],
      ['svg', 'SVG（矢量，按图层分组）']
    ]);
    const scale = this.selectControl('scale', [
      ['1', '1×'],
      ['2', '2×'],
      ['3', '3×']
    ]);
    box.appendChild(this.controlRow('格式', format));
    box.appendChild(this.controlRow('分辨率倍率', scale));

    const go = makeButton('导出', 'primary');
    go.dataset['act'] = 'export-image';
    go.addEventListener('click', () => void this.doExport(format.value, Number(scale.value)));
    box.appendChild(go);
    const copy = makeButton('复制为图片', 'row-action');
    copy.dataset['act'] = 'copy-image';
    copy.addEventListener('click', () => void this.doCopy());
    box.appendChild(copy);
    // PDF 要 `webContents.printToPDF`，只有 Electron 有。按 #97 的纪律：没有的平台不摆一个点了不动的按钮
    if (desktopBridge() !== null) {
      const pdf = makeButton('导出 PDF', 'row-action');
      pdf.dataset['act'] = 'export-pdf';
      pdf.addEventListener('click', () => void this.doPdf());
      box.appendChild(pdf);
    }
    box.appendChild(this.note('两种格式吃的是画布上同一帧 DrawOp[]：SVG 由 render/svg.ts 直接翻，PNG 在离屏 canvas 上重放，不会长出第二套显示口径。'));
    return box;
  }

  /** 2.12 第六项「复制为图片」：不与系统剪贴板里的文本/文件路径混淆，用的就是 PNG 字节（#110） */
  private copyBody(): HTMLElement {
    const box = document.createElement('div');
    box.className = 'form';
    box.appendChild(this.note('把当前画面编码成 PNG 写进系统剪贴板。编码器与「文件 › 导出图片…」完全相同，这里只是不改文件名。'));
    const go = makeButton('复制为图片', 'primary');
    go.dataset['act'] = 'copy-image';
    go.addEventListener('click', () => void this.doCopy());
    box.appendChild(go);
    return box;
  }

  private async doSave(rawName: string): Promise<void> {
    const base = rawName.trim() || this.host.exports.name();
    const ok = await outputBytes(`${base}.gsb`, 'application/octet-stream', this.host.exports.gsb());
    this.host.notice(ok ? `已保存 ${base}.gsb` : '已取消保存');
  }

  private async doExport(format: string, scale: number): Promise<void> {
    const base = this.host.exports.name();
    try {
      const isSvg = format === 'svg';
      const bytes = isSvg ? encodeUtf8(this.host.exports.svg()) : await this.host.exports.png(scale);
      const ext = isSvg ? 'svg' : 'png';
      const mime = isSvg ? 'image/svg+xml' : 'image/png';
      const ok = await outputBytes(`${base}.${ext}`, mime, bytes);
      this.host.notice(ok ? `已导出 ${base}.${ext}` : '已取消导出');
    } catch (e) {
      this.host.notice(`导出失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private async doPdf(): Promise<void> {
    try {
      const bytes = await pdfBytesOf();
      if (bytes === null) {
        this.host.notice('当前平台不支持 PDF 导出');
        return;
      }
      const ok = await outputBytes(`${this.host.exports.name()}.pdf`, 'application/pdf', bytes);
      this.host.notice(ok ? '已导出 PDF' : '已取消导出');
    } catch (e) {
      this.host.notice(`PDF 导出失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private async doCopy(): Promise<void> {
    try {
      const ok = await copyPng(await this.host.exports.png(1));
      // 不给权限不是错误（隐私模式 / 非安全上下文）：说一句退路，而不是静默什么都不做（4.3）
      this.host.notice(ok ? '已把当前画面复制为 PNG 图片' : '浏览器没有给剪贴板权限，请用「文件 › 导出图片…」保存 PNG');
    } catch (e) {
      this.host.notice(`复制失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** 三个卡片共用的行 / 下拉框 / 说明，控件工厂仍只有 row_control 那一处（本文件第一条规矩） */
  private controlRow(label: string, control: HTMLElement): HTMLElement {
    const row = document.createElement('div');
    row.className = 'row';
    const lab = document.createElement('label');
    lab.textContent = label;
    lab.appendChild(control);
    row.appendChild(lab);
    return row;
  }

  private selectControl(field: string, options: readonly (readonly [string, string])[]): HTMLSelectElement {
    const sel = document.createElement('select');
    sel.dataset['field'] = field;
    for (const [value, text] of options) {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = text;
      sel.appendChild(o);
    }
    return sel;
  }

  private note(text: string): HTMLElement {
    const p = document.createElement('p');
    p.className = 'note';
    p.textContent = text;
    return p;
  }

  private pendingBody(which: string): HTMLElement {
    const box = document.createElement('div');
    box.className = 'form';
    const hit = collectPending().find((p) => p.key === `dialog:${which}`);
    const p = document.createElement('p');
    p.className = 'note';
    p.textContent = hit === undefined ? '词表里有这个对话框，还没有界面把它接上。' : `待接：${hit.pending}（来自菜单项「${hit.path}」）`;
    box.appendChild(p);
    if (hit !== undefined) {
      const path = document.createElement('p');
      path.className = 'mono';
      path.textContent = hit.path;
      box.appendChild(path);
    }
    return box;
  }

  /* ---------------------------------------------------------------- 卡片外壳 */

  private card(title: string, body: HTMLElement, footNote: string | null): HTMLElement {
    const card = document.createElement('div');
    card.className = 'dialog';
    card.dataset['dialog'] = this.current ?? '';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', title);

    const head = document.createElement('div');
    head.className = 'head';
    const h = document.createElement('h2');
    h.textContent = title;
    const x = makeButton('✕', 'close');
    x.title = '关闭（Esc）';
    x.addEventListener('click', () => this.close());
    head.append(h, x);
    card.appendChild(head);

    card.appendChild(body);

    const foot = document.createElement('div');
    foot.className = 'foot';
    if (footNote !== null) {
      const n = document.createElement('span');
      n.className = 'note';
      n.textContent = footNote;
      foot.appendChild(n);
    }
    const close = makeButton('关闭', 'row-action');
    close.addEventListener('click', () => this.close());
    foot.appendChild(close);
    card.appendChild(foot);
    return card;
  }
}
