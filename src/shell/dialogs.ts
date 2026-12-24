/**
 * 对话框（M4-G-2，内部规范 4.1 / 4.2 / 4.6）。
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
import { ObjType } from '../core/objects/types';
import { copyPng, encodeUtf8, outputBytes, pdfBytesOf, readGsbFile } from './exports';
import { desktopBridge } from './desktop';
import type { UiAction } from '../ui/action';
import type { Vec2 } from '../core/geometry/vec2';
import { collectPending, labelOfActionKey, menuById } from '../ui/menu';
import { animationGroups, documentRows, iterationGroups, propertyGroups } from '../ui/panel';
import { defaultPrefs, type UiPrefs } from '../ui/prefs';
import { defaultShortcuts, isBindable, shortcutCollisions } from '../ui/shortcuts';
import type { ShellHost } from './host';
import { MAX_DIVISIONS, MIN_DIVISIONS, COORD_DEFAULTS } from '../interaction/tools';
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

type DialogArgs = {
  readonly ids?: readonly number[];
  /** 「插入文字」的落点（世界坐标） */
  readonly point?: Vec2;
  /** 「编辑文字」的目标 id：省略 = 新建 */
  readonly id?: number;
  readonly text?: string;
};

export class Dialogs {
  private current: string | null = null;
  /** 打开时带上来的参数（「对象属性…」的 id 集）。留着是因为重建必须拿得到同一份，不能猜 */
  private args: DialogArgs | undefined;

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

  open(which: string, args?: DialogArgs): void {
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

  private build(which: string, args?: DialogArgs): HTMLElement {
    switch (which) {
      case 'new':
        return this.card('新建画板', this.newBody(), '新建会换一份空白文档：对象、页面、撤销栈与动画记录都不保留；需要保留当前内容请先「保存」');
      case 'documentOptions':
        return this.card('文档属性', this.documentBody(), '改动即时生效；口径属文档，会随 `.dsg` 一起保存');
      case 'objectProperties':
        return this.card('对象属性', this.objectBody(args?.ids), null);
      case 'shortcuts':
        return this.card('快捷键与手势', this.shortcutsBody(), '键位属界面偏好，不随文档走（4.2）');
      case 'preferences':
        return this.card('偏好设置', this.preferencesBody(), '布局与快捷键都存在用户偏好里，与文档数据分离（4.2）');
      case 'label':
        return this.card('编辑标签 / 文本', this.labelBody(args?.ids ?? []), null);
      case 'presentExit':
        return this.card('退出演示模式', this.presentExitBody(), '「关闭」等同于留在这里继续演示');
      case 'animate':
        // 「动画配置台」（2.15）。逐格配置在这里，全局控制在「显示」菜单上也有平铺项：对话框是那个「配一次看一路」的地方
        return this.card('动画', this.animateBody(), '「报名」与对象自带的倍率随 `.dsg` 保存；时长、循环、缓动与这里的整体倍率属会话（#116）');
      case 'iterTable':
        return this.card('迭代表', this.iterBody(), '深度与深度来源都在对象的 payload 里，随 `.dsg` 保存；分级着色由渲染层按层数取');
      case 'divisions':
        return this.card('等分份数', this.divisionsBody(), '份数属会话设置（默认 3），不进文档；每次选中 n 等分工具都会再问一次');
      case 'coordinateSystem':
        return this.card('坐标系', this.coordinateSystemBody(), '坐标系是文档里的对象：可以插入多组，各自设置是否有限延伸；改动即时生效');
      case 'functionGraph':
        return this.card('函数图像', this.functionGraphBody(), '绘制 y = f(x)；选择一个坐标系时按它的原点与单位落图，选「世界坐标」时按 1:1 绘制');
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
        return this.card('保存文档', this.saveBody(), '浏览器里保存 = 下载一份 .dsg；Electron 落地后「保存」写回当前路径');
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

  /**
   * 「新建画板」：先让用户看清代价再动手。这不是多余的确认——「新建」两个字离「打开」只有一格，
   * 而它真的会把当前这份文档换掉。
   */
  private newBody(): HTMLElement {
    const box = document.createElement('div');
    box.className = 'form';
    box.appendChild(this.note('当前画板的全部对象、页面与撤销记录都会被丢弃。要留住现在这份，先「文件 › 保存」。'));
    const go = makeButton('新建空白画板', 'primary');
    go.dataset['act'] = 'new-document';
    go.addEventListener('click', () => {
      this.host.newDocument();
      this.close();
    });
    box.appendChild(go);
    return box;
  }

  private documentBody(): HTMLElement {
    const box = document.createElement('div');
    box.className = 'form';
    for (const r of documentRows(this.host.panelInput().document)) box.appendChild(rowControl(r, (a) => this.run(a)));
    const why = document.createElement('p');
    why.className = 'note';
    why.textContent = '这几项是整页的度量约定（#87）：对象属性只管「这个对象长什么样」，口径归这里。';
    box.appendChild(why);
    return box;
  }

  /**
   * 「对象属性…」：与右侧颜色与属性栏同源（同一份 `propertyGroups`、同一个控件工厂）。
   * 右栏常显，这个对话框是多选属性与深窄窗口下的备用入口。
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
      p.textContent = '还没有选中对象。先在画布上点一下，再从「显示 › 对象属性…」打开这里。';
      box.appendChild(p);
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

  /** 偏好设置：区带显隐 + 两条退路（重置布局、恢复全部默认） */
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

    const panels = document.createElement('section');
    panels.className = 'group';
    const ph = document.createElement('h3');
    ph.textContent = '工具条';
    const pnote = document.createElement('p');
    pnote.className = 'note';
    pnote.textContent = '左侧工具条固定为 44px 图标列，右侧颜色与属性栏固定 260px（下半是对象列表）；两栏都从同一份 ui/menu 与 ui/panel 数据投影，不再单独配置停靠与宽度。';
    panels.append(ph, pnote);
    box.appendChild(panels);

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

  /** 退出演示的三选一：保存改动 / 不保存（回滚）/ 取消 */
  private presentExitBody(): HTMLElement {
    const box = document.createElement('div');
    box.className = 'form';
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = '演示期间移动了图形、写了笔迹或添加了文字。退出前要把它们保存下来吗？';
    box.appendChild(p);
    const foot = document.createElement('div');
    foot.className = 'foot';
    const save = makeButton('保存改动并退出', 'primary');
    save.addEventListener('click', () => {
      this.host.confirmExitPresentation('save');
      this.close();
    });
    const discard = makeButton('不保存（撤销演示期间的改动）', 'row-action');
    discard.addEventListener('click', () => {
      this.host.confirmExitPresentation('discard');
      this.close();
    });
    const cancel = makeButton('取消', 'row-action');
    cancel.addEventListener('click', () => this.close());
    foot.append(save, discard, cancel);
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
    add('mono', `版本 ${defaultMeta().appVersion} · 文档格式 .dsg`);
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

  /* -------------------------------------------- 坐标系与函数图像（2.11） */

  /** 文档里所有坐标系对象（按 id 升序，与对象列表同序） */
  private coordIds(): number[] {
    return this.host.page
      .items()
      .filter((i) => i.type === ObjType.COORD_SYSTEM)
      .map((i) => i.id)
      .sort((a, b) => a - b);
  }

  private coordName(id: number): string {
    const label = this.host.page.metaOf(id).label;
    return label.length > 0 ? `${label}（#${id}）` : `#${id}`;
  }

  /**
   * 「坐标系…」：已有坐标系逐个列出，单位 / 范围 / 有限延伸 / 网格都直接写回文档对象。
   * 没有坐标系时给一个「在视图中心插入」的按钮——入口不藏在菜单的二级项里就没人找得到。
   */
  private coordinateSystemBody(): HTMLElement {
    const box = document.createElement('div');
    box.className = 'form';
    const ids = this.coordIds();
    if (ids.length === 0) {
      box.appendChild(this.note('还没有坐标系。点画布上的「坐标系」工具插入，或点下面的按钮在视图中心插入一个。'));
    }
    for (const id of ids) {
      const node = this.host.page.scene.node(id);
      if (node === undefined || node.params.type !== ObjType.COORD_SYSTEM) continue;
      const v = node.params.value;
      const current = { ...v };
      const update = (patch: Partial<typeof current>): void =>
        this.run({ kind: 'graph', op: 'updateCoord', id, coord: { ...current, ...patch } });

      const sec = document.createElement('section');
      sec.className = 'group';
      sec.dataset['group'] = `coord-${id}`;
      const head = document.createElement('h3');
      head.textContent = `坐标系 ${this.coordName(id)}`;
      sec.appendChild(head);
      sec.appendChild(this.numberRow('单位长度', v.unit, (n) => update({ unit: n }), { min: 0.0001, step: 0.1 }));
      sec.appendChild(
        rowControl(
          {
            key: `coord-bounded-${id}`,
            label: '有限延伸',
            kind: 'bool',
            value: v.bounded,
            action: { kind: 'graph', op: 'updateCoord', id, coord: { ...current, bounded: !v.bounded } }
          },
          (a) => this.run(a)
        )
      );
      sec.appendChild(this.numberRow('x 最小', v.xMin, (n) => update({ xMin: n }), { step: 1 }));
      sec.appendChild(this.numberRow('x 最大', v.xMax, (n) => update({ xMax: n }), { step: 1 }));
      sec.appendChild(this.numberRow('y 最小', v.yMin, (n) => update({ yMin: n }), { step: 1 }));
      sec.appendChild(this.numberRow('y 最大', v.yMax, (n) => update({ yMax: n }), { step: 1 }));
      sec.appendChild(
        rowControl(
          {
            key: `coord-grid-${id}`,
            label: '显示网格',
            kind: 'bool',
            value: v.showGrid,
            action: { kind: 'graph', op: 'updateCoord', id, coord: { ...current, showGrid: !v.showGrid } }
          },
          (a) => this.run(a)
        )
      );
      sec.appendChild(this.numberRow('网格间隔', v.gridStep, (n) => update({ gridStep: n }), { min: 0.0001, step: 0.5 }));
      box.appendChild(sec);
    }
    const add = makeButton('在视图中心插入坐标系', 'row-action');
    add.dataset['act'] = 'coord-add';
    add.addEventListener('click', () => {
      this.run({ kind: 'graph', op: 'addCoord', coord: { ...COORD_DEFAULTS } });
    });
    box.appendChild(add);
    return box;
  }

  /**
   * 「函数图像…」：表达式 + 横坐标区间 + 目标坐标系。
   * 若当前恰好选中一个函数图像，则改为编辑它（同一张表单，按钮变成「更新」）。
   */
  private functionGraphBody(): HTMLElement {
    const page = this.host.page;
    const selected = page.selection;
    const editingId =
      selected.length === 1 && page.scene.node(selected[0]!)?.params.type === ObjType.FUNCTION ? selected[0]! : null;
    const editing = editingId === null ? null : page.scene.node(editingId)?.params;
    const fn = editing !== null && editing !== undefined && editing.type === ObjType.FUNCTION ? editing.value : null;

    const box = document.createElement('div');
    box.className = 'form';
    const coords = this.coordIds();
    const options: (readonly [string, string])[] = [['', '世界坐标（1:1）'], ...coords.map((id) => [String(id), `坐标系 ${this.coordName(id)}`] as const)];
    const select = this.selectControl('graph:coord', options);
    if (fn !== null) {
      const parent = page.scene.parentsOf(editingId!)[0];
      select.value = parent === undefined ? '' : String(parent);
    } else if (selected.length === 1) {
      // 刚插入/选中的坐标系就是用户此刻在看的那个：默认把函数画在它上面，省一次下拉选择
      const picked = page.scene.node(selected[0]!);
      if (picked !== undefined && picked.params.type === ObjType.COORD_SYSTEM) select.value = String(selected[0]!);
    }
    box.appendChild(this.controlRow('目标坐标系', select));

    const expr = document.createElement('input');
    expr.type = 'text';
    expr.dataset['field'] = 'graph:expr';
    expr.value = fn?.source ?? 'x^2';
    expr.placeholder = '例如 x^2、sin(x)、1/x';
    box.appendChild(this.controlRow('y =', expr));

    const xMin = this.numberInput(fn?.xMin ?? -5);
    const xMax = this.numberInput(fn?.xMax ?? 5);
    box.appendChild(this.controlRow('x 从', xMin));
    box.appendChild(this.controlRow('到', xMax));

    const go = makeButton(fn === null ? '插入函数图像' : '更新函数图像', 'primary');
    go.dataset['act'] = 'graph-ok';
    go.addEventListener('click', () => {
      const from = Number(xMin.value);
      const to = Number(xMax.value);
      if (!Number.isFinite(from) || !Number.isFinite(to) || !(from < to)) {
        this.host.notice('横坐标区间需要两个数，且起点小于终点');
        return;
      }
      if (fn === null) {
        const coordRaw = select.value;
        const coordId = coordRaw === '' ? undefined : Number(coordRaw);
        this.run({ kind: 'graph', op: 'addFunction', coordId, source: expr.value, xMin: from, xMax: to });
      } else {
        this.run({ kind: 'graph', op: 'updateFunction', id: editingId!, source: expr.value, xMin: from, xMax: to });
      }
      this.close();
    });
    expr.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') go.click();
    });
    box.appendChild(go);
    box.appendChild(this.note('支持 + − × ÷ ^、括号与常用函数（sin、cos、ln、sqrt、abs …）；独立变量写作 x。'));
    return box;
  }

  private numberInput(value: number): HTMLInputElement {
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.step = 'any';
    inp.value = String(value);
    inp.dataset['value'] = String(value);
    return inp;
  }

  /** 一行数字框：失焦/回车即提交；非法输入退回原值而不是写一个 NaN 进文档 */
  private numberRow(
    label: string,
    value: number,
    onCommit: (n: number) => void,
    opts: { readonly min?: number; readonly max?: number; readonly step?: number } = {}
  ): HTMLElement {
    const line = document.createElement('div');
    line.className = 'row row-number';
    const lab = document.createElement('label');
    lab.textContent = label;
    const inp = this.numberInput(value);
    if (opts.min !== undefined) inp.min = String(opts.min);
    if (opts.max !== undefined) inp.max = String(opts.max);
    if (opts.step !== undefined) inp.step = String(opts.step);
    inp.addEventListener('change', () => {
      const n = Number(inp.value);
      if (Number.isFinite(n)) onCommit(n);
      else inp.value = String(value);
    });
    line.append(lab, inp);
    return line;
  }

  /** 「等分份数」：n 是会话设置，确认后下一次点线段/角就按这个份数出对象 */
  private divisionsBody(): HTMLElement {
    const box = document.createElement('div');
    box.className = 'form';
    const input = document.createElement('input');
    input.type = 'number';
    input.min = String(MIN_DIVISIONS);
    input.max = String(MAX_DIVISIONS);
    input.step = '1';
    input.value = String(this.host.divisions);
    input.dataset['field'] = 'divisions';
    box.appendChild(this.controlRow('等分份数 n', input));

    const apply = (): void => {
      const n = Number.parseInt(input.value, 10);
      if (!Number.isFinite(n)) {
        input.focus();
        return;
      }
      this.run({ kind: 'divisions', n });
      this.close();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        apply();
      }
    });
    const go = makeButton('确定', 'primary');
    go.dataset['act'] = 'divisions-ok';
    go.addEventListener('click', apply);
    box.appendChild(go);
    box.appendChild(this.note(`线段 n 等分会生成 n−1 个等分点；角 n 等分会生成 n−1 条等分射线。份数范围 ${MIN_DIVISIONS}–${MAX_DIVISIONS}。`));
    return box;
  }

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

    const go = makeButton('保存 .dsg', 'primary');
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
    box.appendChild(this.note('选择一份 .dsg 文件。当前文档会被替换：撤销栈清空、动画账作废，但会话剪贴板仍在（#110 / #126）。'));
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.dsg,application/octet-stream';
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
    try {
      const bytes = this.host.exports.gsb();
      const ok = await outputBytes(`${base}.dsg`, 'application/octet-stream', bytes);
      if (ok) this.host.saved(base, bytes);
      this.host.notice(ok ? `已保存 ${base}.dsg` : '已取消保存');
    } catch (e) {
      // 编码失败（例如某格值不再是合法整数）必须说出来：静默的下载按钮看起来就像「点了没反应」
      this.host.notice(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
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
