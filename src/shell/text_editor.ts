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
import { SYMBOL_GROUPS, type SymbolItem } from '../ui/symbols';
import { ensureKatex, katexStatus, type KatexLike } from './katex_loader';
import { paintMathPreview } from './math_preview';

export interface TextEditorEnv {
  /** 世界点 → `#stage` 内的 CSS 像素（卡片与浮层都用它定位） */
  locate(point: Vec2): Vec2;
  /** 交回文字：`id` 省略 = 新建，否则改那一条（锚点不动） */
  commitText(point: Vec2, text: string, id?: number): void;
  notice(text: string): void;
  /** 开关了就通知一声：外壳要据此让出底部空间（白板条在输入时收起来） */
  onOpenChange(opened: boolean): void;
}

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
  }

  get isOpen(): boolean {
    return this.opened;
  }

  /** `id` 有值 = 改那一条文本；省略 = 在 `point` 新建 */
  open(point: Vec2, id: number | undefined, text: string): void {
    this.point = point;
    this.editingId = id;
    this.original = text;
    this.opened = true;
    this.textarea.value = text;
    this.card.hidden = false;
    this.bar.hidden = false;
    this.ghost.hidden = true;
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
    this.close();
    if (same) return;
    this.env.commitText(point, text, id);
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

    this.bar.replaceChildren(head, tabRow, this.keys);
    this.selectGroup(0);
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
