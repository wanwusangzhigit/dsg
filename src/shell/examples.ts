/**
 * 作图样例的卡片渲染层：首页「作图样例」板块与 /examples 页面共用。
 * 数据与装配（只用文档层 `Page.add`）放在 `examples_data.ts`，那里不碰 DOM，可在 node 里单测。
 */

import { EXAMPLES, type ExampleDef } from './examples_data';

export { EXAMPLES, type ExampleDef } from './examples_data';

/* -------------------------------------------------------------- 卡片渲染 */

export interface CardOptions {
  readonly compact: boolean;
  onOpen(example: ExampleDef): void;
}

function card(example: ExampleDef, opts: CardOptions): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = opts.compact ? 'example-card example-card-compact' : 'example-card';
  button.dataset['example'] = example.id;
  button.innerHTML = `
    <span class="example-thumb">${example.thumb}</span>
    <span class="example-meta">
      <span class="example-tag">${example.tag}</span>
      <span class="example-title">${example.title}</span>
      ${opts.compact ? '' : `<span class="example-blurb">${example.blurb}</span>`}
      ${opts.compact ? '' : `<ol class="example-steps">${example.steps.map((s) => `<li>${s}</li>`).join('')}</ol>`}
      <span class="example-open">打开这个作图 →</span>
    </span>`;
  button.addEventListener('click', () => opts.onOpen(example));
  return button;
}

/** 首页板块与 /examples 页面共用：同一份 `EXAMPLES`，只换紧凑/完整两种卡片 */
export function renderExampleCards(box: HTMLElement, opts: CardOptions): void {
  box.replaceChildren(...EXAMPLES.map((example) => card(example, opts)));
}

export interface ExamplesHandle {
  show(): void;
  hide(): void;
  isOpen(): boolean;
}

/** /examples 页面：填充卡片并把「返回首页」留在页面头部的链接上（整页导航，不走应用状态） */
export function mountExamples(root: HTMLElement, onOpen: (example: ExampleDef) => void): ExamplesHandle {
  const grid = root.querySelector<HTMLElement>('#examples-grid');
  if (grid === null) throw new Error('样例页的 DOM 不完整：检查 web/index.html 的 #examples 段');
  renderExampleCards(grid, { compact: false, onOpen });
  return {
    show: () => {
      root.hidden = false;
    },
    hide: () => {
      root.hidden = true;
    },
    isOpen: () => !root.hidden
  };
}
