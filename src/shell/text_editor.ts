/**
 * 画布上的就地「文字 / 公式」编辑器（取代原来的模态对话框）。
 *
 * 三件事在这一层收口：
 * 1. **就地**：卡片贴在落点旁边，落点处还有一个透明浮层（`#text-ghost`）直接显示排版后的内容，
 *    于是用户看到的是「公式长在画布上」，而不是一个要先点确定才能预览的输入框。
 * 2. **实时**：每次输入都重排一次 KaTeX（防抖 120ms）。KaTeX 仍然按需加载：
 *    纯文字不付这份体积，第一次出现公式时才去取本地 `web/vendor/katex`（`katex_loader.ts` 缓存 Promise）。
 * 3. **符号栏**：不会 LaTeX 的人从画布左下角的底部栏点符号，符号按「光标是否已在公式里」决定
 *    要不要自动补 `\(...\)`——与原来的对话框里那条规则同一个函数（`insertSymbol` 的搬迁）。
 *
 * 这一层只管 DOM 与「什么时候交回文字」，落成 TEXT 对象仍走 `commitText`（`app.ts`），
 * 与工具、菜单、面板同一条 `commit` 通道。
 */

import type { Vec2 } from '../core/geometry/vec2';
import { hasMath, isInsideMath } from '../render/latex';
import { rgbaToCss } from '../render/theme';
import { SYMBOL_GROUPS, type SymbolItem } from '../ui/symbols';
import { DEFAULT_TEXT_FORMAT, type TextFormat } from '../ui/text_format';
import { ensureKatex, katexStatus, type KatexLike } from './katex_loader';
import { paintMathPreview } from './math_preview';

export { DEFAULT_TEXT_FORMAT } from '../ui/text_format';
export type { TextFormat } from '../ui/text_format';

export interface TextEditorEnv {
  /** 世界点 → `#stage` 内的 CSS 像素（卡片与浮层都用它定位） */
  locate(point: Vec2): Vec2;
  /** 交回文字：`id` 省略 = 新建，否则改那一条（锚点不动） */
  commitText(point: Vec2, text: string, id: number | undefined, format: TextFormat): void;
  notice(text: string): void;
  /** 开关了就通知一声：外壳要据此让出底部空间（白板条在输入时收起来） */
  onOpenChange(opened: boolean): void;
}

const FONT_CHOICES: readonly { label: string; value: string }[] = [
  { label: 'Times New Roman', value: 'Times New Roman' },
  { label: 'Arial', value: 'Arial' },
  { label: 'Georgia', value: 'Georgia' },
  { label: 'Courier New', value: 'Courier New' },
  { label: '宋体', value: 'SimSun, "Songti SC", serif' },
  { label: '黑体', value: 'SimHei, "PingFang SC", sans-serif' },
  { label: '楷体', value: 'KaiTi, "Kaiti SC", serif' },
  { label: '系统默认', value: '' }
];

const COLOR_SWATCHES: readonly number[] = [
  0x1f2328ff,
  0x5f6368ff,
  0x9aa0a6ff,
  0xc5221fff,
  0xe8710aff,
  0xb8860bff,
  0x1e8e3eff,
  0x1565c0ff,
  0x6a1b9aff,
  0xd81b60ff,
  0x00838fff,
  0xffffffff
];

/** 截图里那排几何/公式按钮：不展开符号分组也能一键插入 */
const QUICK_SYMBOLS: readonly SymbolItem[] = [
  { label: 'AB\u0305', tex: '\\overline{AB}', select: 'AB', title: '线段 / 上划线' },
  { label: 'AB\u2192', tex: '\\overrightarrow{AB}', select: 'AB', title: '向量' },
  { label: 'AB\u2194', tex: '\\overleftrightarrow{AB}', select: 'AB', title: '直线' },
  { label: 'a/b', tex: '\\frac{a}{b}', select: 'a', title: '分式' },
  { label: '√', tex: '\\sqrt{x}', select: 'x', title: '平方根' },
  { label: 'x²', tex: 'x^{2}', select: '2', title: '上标' },
  { label: 'xₙ', tex: 'x_{n}', select: 'n', title: '下标' },
  { label: '(x)', tex: '\\left(x\\right)', select: 'x', title: '圆括号' },
  { label: '[x]', tex: '\\left[x\\right]', select: 'x', title: '方括号' },
  { label: '|x|', tex: '\\left|x\\right|', select: 'x', title: '绝对值' },
  { label: '∠', tex: '\\angle', title: '角' },
  { label: 'π', tex: '\\pi', title: '圆周率' },
  { label: '≅', tex: '\\cong', title: '全等' },
  { label: '≡', tex: '\\equiv', title: '恒等 / 同余' }
];

export class InlineTextEditor {
  private point: Vec2 = { x: 0, y: 0 };
  private editingId: number | undefined;
  private opened = false;
  private original = '';
  private readonly textarea: HTMLTextAreaElement;
  private readonly preview: HTMLElement;
  private readonly status: HTMLElement;
  private readonly ghost: HTMLElement;
  private readonly bar: HTMLElement;
  private activeGroup = 0;
  private readonly tabs: HTMLButtonElement[] = [];
  private readonly keys: HTMLElement;
  private katex: KatexLike | null = null;
  private asked = false;
  private timer = 0;
  private format: TextFormat = { ...DEFAULT_TEXT_FORMAT };
  private fontSelect!: HTMLSelectElement;
  private sizeInput!: HTMLInputElement;
  private colorDot!: HTMLElement;
  private palette!: HTMLElement;
  private readonly formatButtons = new Map<'bold' | 'italic' | 'underline', HTMLButtonElement>();

  constructor(
    private readonly stage: HTMLElement,
    private readonly card: HTMLElement,
    ghost: HTMLElement,
    symbolBar: HTMLElement,
    private readonly env: TextEditorEnv
  ) {
    this.ghost = ghost;
    this.bar = symbolBar;
    this.textarea = must<HTMLTextAreaElement>(card, '#te-input');
    this.preview = must<HTMLElement>(card, '.te-preview');
    this.status = must<HTMLElement>(card, '.te-status');

    must<HTMLButtonElement>(card, '[data-te="ok"]').addEventListener('click', () => this.commit());
    must<HTMLButtonElement>(card, '[data-te="cancel"]').addEventListener('click', () => this.cancel());
    this.textarea.addEventListener('input', () => this.schedule());
    this.textarea.addEventListener('keydown', (e) => {
      // 回车换行是文字内容的一部分；「确认」用 Ctrl/Cmd+Enter，与原来的对话框一致
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.commit();
      }
    });

    this.keys = document.createElement('div');
    this.keys.className = 'sb-keys';
    this.buildSymbolBar();
    document.addEventListener('click', () => {
      this.palette.hidden = true;
    });
  }

  get isOpen(): boolean {
    return this.opened;
  }

  /** `id` 有值 = 改那一条文本；省略 = 在 `point` 新建 */
  open(point: Vec2, id: number | undefined, text: string, format?: TextFormat): void {
    this.point = point;
    this.editingId = id;
    this.original = text;
    this.format = { ...(format ?? DEFAULT_TEXT_FORMAT) };
    this.opened = true;
    this.textarea.value = text;
    this.card.hidden = false;
    this.bar.hidden = false;
    this.ghost.hidden = true;
    this.syncFormatControls();
    this.update();
    this.textarea.focus();
    this.textarea.setSelectionRange(text.length, text.length);
    this.env.onOpenChange(true);
  }

  /** 视图变了（滚动 / 缩放 / 布局变化）就跟着落点走：卡片不锚在错误的像素上 */
  reposition(): void {
    if (this.opened) this.place();
  }

  /** 确定：空内容不落对象（与旧对话框同一条判据）；内容没改就只关闭，不占撤销栈 */
  commit(): void {
    if (!this.opened) return;
    const text = this.textarea.value;
    if (text.trim() === '') {
      this.env.notice('文字不能为空');
      this.textarea.focus();
      return;
    }
    const id = this.editingId;
    const same = id !== undefined && text === this.original;
    const point = this.point;
    const format = { ...this.format };
    this.close();
    if (same) return;
    this.env.commitText(point, text, id, format);
  }

  /** Esc / 取消：什么都不改 */
  cancel(): void {
    this.close();
  }

  close(): void {
    if (!this.opened) return;
    this.opened = false;
    window.clearTimeout(this.timer);
    this.timer = 0;
    this.textarea.value = '';
    this.original = '';
    this.editingId = undefined;
    this.card.hidden = true;
    this.ghost.hidden = true;
    this.bar.hidden = true;
    this.ghost.replaceChildren();
    this.preview.replaceChildren();
    this.env.onOpenChange(false);
  }

  /* ---------------------------------------------------------------- 排版与定位 */

  private schedule(): void {
    if (this.timer !== 0) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      this.update();
    }, 120);
  }

  private update(): void {
    if (!this.opened) return;
    const content = this.textarea.value;
    this.place();
    this.applyPreviewFormat();

    if (!hasMath(content)) {
      paintMathPreview(this.preview, content, null);
      paintMathPreview(this.ghost, content, null);
      this.ghost.hidden = content.trim() === '';
      this.status.textContent = content.trim() === '' ? '输入文字；公式写成 \\( … \\)' : '纯文本';
      return;
    }
    if (this.katex !== null) {
      paintMathPreview(this.preview, content, this.katex);
      paintMathPreview(this.ghost, content, this.katex);
      this.ghost.hidden = false;
      this.status.textContent = 'KaTeX 渲染（本地缓存）';
      return;
    }
    paintMathPreview(this.preview, content, null);
    paintMathPreview(this.ghost, content, null);
    this.ghost.hidden = false;
    if (katexStatus() === 'failed') {
      this.status.textContent = 'KaTeX 未加载，暂用内置折行预览';
      return;
    }
    this.status.textContent = '首次出现公式，正在加载本地 KaTeX…';
    if (!this.asked) {
      this.asked = true;
      void ensureKatex().then((mod) => {
        this.katex = mod;
        this.update();
      });
    }
  }

  /** 卡片预览与落点浮层共用当前字体 / 字号 / 颜色 / 字形 */
  private applyPreviewFormat(): void {
    const style = {
      fontFamily: this.format.fontName,
      fontSize: `${this.format.fontSize}px`,
      color: rgbaToCss(this.format.color),
      fontWeight: this.format.bold ? '700' : '400',
      fontStyle: this.format.italic ? 'italic' : 'normal',
      textDecoration: this.format.underline ? 'underline' : 'none',
      lineHeight: '1.35'
    };
    Object.assign(this.preview.style, style);
    Object.assign(this.ghost.style, style);
  }

  private place(): void {
    const at = this.env.locate(this.point);
    const width = this.stage.clientWidth;
    const height = this.stage.clientHeight;
    this.ghost.style.left = `${at.x}px`;
    this.ghost.style.top = `${at.y}px`;
    const cardW = this.card.offsetWidth;
    const cardH = this.card.offsetHeight;
    const left = Math.min(Math.max(8, at.x), Math.max(8, width - cardW - 8));
    let top = at.y + 26;
    if (top + cardH > height - 8) top = Math.max(8, at.y - cardH - 14);
    this.card.style.left = `${left}px`;
    this.card.style.top = `${top}px`;
  }

  /* ---------------------------------------------------------------- 符号栏 */

  private buildSymbolBar(): void {
    const formatRow = this.buildFormatRow();
    const quickRow = this.buildQuickRow();

    const head = document.createElement('div');
    head.className = 'sb-head';
    const title = document.createElement('span');
    title.className = 'sb-title';
    title.textContent = '符号';
    const hint = document.createElement('span');
    hint.textContent = '点击插入到光标处，不用记 LaTeX 语法';
    head.append(title, hint);

    const tabRow = document.createElement('div');
    tabRow.className = 'sb-tabs';
    tabRow.setAttribute('role', 'tablist');
    SYMBOL_GROUPS.forEach((group, i) => {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'sb-tab';
      tab.dataset['sbGroup'] = String(i);
      tab.setAttribute('role', 'tab');
      tab.textContent = group.name;
      tab.addEventListener('click', () => this.selectGroup(i));
      this.tabs.push(tab);
      tabRow.appendChild(tab);
    });

    const tools = document.createElement('div');
    tools.className = 'sb-tools';
    tools.append(formatRow, quickRow);

    this.bar.replaceChildren(tools, head, tabRow, this.keys);
    this.selectGroup(0);
    this.syncFormatControls();
  }

  /** 底部栏第一行：字体、字号、颜色、粗体 / 斜体 / 下划线 */
  private buildFormatRow(): HTMLElement {
    const row = document.createElement('div');
    row.className = 'sb-format';

    const font = document.createElement('select');
    font.className = 'sb-font';
    font.setAttribute('aria-label', '字体');
    for (const choice of FONT_CHOICES) {
      const option = document.createElement('option');
      option.value = choice.value;
      option.textContent = choice.label;
      font.appendChild(option);
    }
    font.addEventListener('change', () => {
      this.format.fontName = font.value;
      this.update();
    });
    this.fontSelect = font;

    const size = document.createElement('input');
    size.className = 'sb-size';
    size.type = 'number';
    size.min = '8';
    size.max = '96';
    size.step = '1';
    size.setAttribute('aria-label', '字号');
    size.addEventListener('input', () => {
      const value = Number(size.value);
      if (!Number.isFinite(value)) return;
      this.format.fontSize = Math.min(96, Math.max(8, Math.round(value)));
      this.applyPreviewFormat();
    });
    this.sizeInput = size;

    const colorWrap = document.createElement('div');
    colorWrap.className = 'sb-color-wrap';
    const color = document.createElement('button');
    color.type = 'button';
    color.className = 'sb-color';
    color.title = '文字颜色';
    color.setAttribute('aria-label', '文字颜色');
    const dot = document.createElement('span');
    dot.className = 'sb-color-dot';
    color.appendChild(dot);
    this.colorDot = dot;

    const palette = document.createElement('div');
    palette.className = 'sb-palette';
    palette.hidden = true;
    for (const swatch of COLOR_SWATCHES) {
      const one = document.createElement('button');
      one.type = 'button';
      one.className = 'sb-swatch';
      one.style.background = rgbaToCss(swatch);
      one.title = rgbaToCss(swatch);
      one.addEventListener('click', () => {
        this.format.color = swatch;
        palette.hidden = true;
        this.syncFormatControls();
        this.update();
      });
      palette.appendChild(one);
    }
    color.addEventListener('click', (event) => {
      event.stopPropagation();
      palette.hidden = !palette.hidden;
    });
    palette.addEventListener('click', (event) => event.stopPropagation());
    colorWrap.append(color, palette);
    this.palette = palette;

    const styleGroup = document.createElement('div');
    styleGroup.className = 'sb-style';
    for (const [key, label, title] of [
      ['bold', 'B', '加粗'],
      ['italic', 'I', '斜体'],
      ['underline', 'U', '下划线']
    ] as const) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'sb-fmt-btn';
      button.dataset['format'] = key;
      button.textContent = label;
      button.title = title;
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => {
        this.format[key] = !this.format[key];
        this.syncFormatControls();
        this.update();
      });
      this.formatButtons.set(key, button);
      styleGroup.appendChild(button);
    }

    row.append(font, size, colorWrap, styleGroup);
    return row;
  }

  /** 底部栏第二行：截图里那排常用的几何 / 公式模板 */
  private buildQuickRow(): HTMLElement {
    const row = document.createElement('div');
    row.className = 'sb-quick';
    for (const item of QUICK_SYMBOLS) {
      const key = document.createElement('button');
      key.type = 'button';
      key.className = 'sb-quick-key';
      key.textContent = item.label;
      key.title = item.title ?? item.tex;
      key.addEventListener('click', () => this.insert(item));
      row.appendChild(key);
    }
    return row;
  }

  private syncFormatControls(): void {
    const wanted = this.format.fontName;
    if (!Array.from(this.fontSelect.options).some((option) => option.value === wanted)) {
      const option = document.createElement('option');
      option.value = wanted;
      option.textContent = wanted === '' ? '系统默认' : wanted;
      this.fontSelect.appendChild(option);
    }
    this.fontSelect.value = wanted;
    this.sizeInput.value = String(this.format.fontSize);
    this.colorDot.style.background = rgbaToCss(this.format.color);
    for (const [key, button] of this.formatButtons) {
      button.setAttribute('aria-pressed', this.format[key] ? 'true' : 'false');
      button.style.fontWeight = key === 'bold' && this.format.bold ? '700' : '';
      button.style.fontStyle = key === 'italic' && this.format.italic ? 'italic' : '';
      button.style.textDecoration = key === 'underline' && this.format.underline ? 'underline' : '';
    }
  }

  private selectGroup(index: number): void {
    const group = SYMBOL_GROUPS[index];
    if (group === undefined) return;
    this.activeGroup = index;
    this.tabs.forEach((tab, i) => tab.setAttribute('aria-selected', i === index ? 'true' : 'false'));
    this.keys.replaceChildren();
    for (const item of group.items) {
      const key = document.createElement('button');
      key.type = 'button';
      key.className = 'symbol-key';
      key.textContent = item.label;
      key.title = item.title ?? `插入 ${item.tex}`;
      key.addEventListener('click', () => this.insert(item));
      this.keys.appendChild(key);
    }
  }

  /** 点符号：插在光标处；光标不在公式里时自动补 `\(...\)` */
  private insert(item: SymbolItem): void {
    const ta = this.textarea;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const snippet = isInsideMath(ta.value, start) ? item.tex : `\\(${item.tex}\\)`;
    ta.setRangeText(snippet, start, end, 'end');
    ta.focus();
    if (item.select !== undefined) {
      const at = ta.value.indexOf(item.select, start);
      if (at >= 0) ta.setSelectionRange(at, at + item.select.length);
    }
    this.schedule();
  }

  /** 验收脚本读的出口：底部栏当前选中的是第几组（0 起） */
  get groupIndex(): number {
    return this.activeGroup;
  }
}

function must<T extends HTMLElement>(root: HTMLElement, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (el === null) throw new Error(`文字编辑器缺少「${selector}」`);
  return el;
}
