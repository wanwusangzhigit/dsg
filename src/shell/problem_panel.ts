/**
 * 「新建作图题目」的浮层。这里只负责把条件收成结构化数据，真正的作图在 `problem.ts`。
 *
 * 条件行的状态留在本模块的 `drafts` 里，不写回文档：用户点「生成图形」之前，
 * 一张白纸上不应该出现任何半成品。生成成功后才把对象一次性交给页面。
 */

import type { App } from './app';
import {
  PROBLEM_KIND_ORDER,
  PROBLEM_META,
  generateProblem,
  parseConditions,
  type LineKind,
  type ProblemCondition,
  type ProblemKind,
  type TangentMode
} from './problem';

interface Draft {
  kind: ProblemKind;
  values: string[];
  tangent: TangentMode;
  lineKind: LineKind;
  degrees: string;
}

export interface ProblemHandle {
  show(): void;
  hide(): void;
  isOpen(): boolean;
}

export interface ProblemOptions {
  readonly app: App;
  /** 关闭 / 取消时回到欢迎页 */
  readonly onCancel: () => void;
}

function defaultDraft(kind: ProblemKind = 'circleTangent'): Draft {
  return { kind, values: [...PROBLEM_META[kind].defaults], tangent: 'external', lineKind: 'line', degrees: '60' };
}

export function mountProblem(root: HTMLElement, opts: ProblemOptions): ProblemHandle {
  const list = root.querySelector<HTMLElement>('#problem-list');
  const errorLine = root.querySelector<HTMLElement>('#problem-error');
  const addButton = root.querySelector<HTMLButtonElement>('[data-problem="add"]');
  const exampleButton = root.querySelector<HTMLButtonElement>('[data-problem="example"]');
  const generateButton = root.querySelector<HTMLButtonElement>('[data-problem="generate"]');
  const closeButton = root.querySelector<HTMLButtonElement>('[data-problem="close"]');
  if (
    list === null ||
    errorLine === null ||
    addButton === null ||
    exampleButton === null ||
    generateButton === null ||
    closeButton === null
  ) {
    throw new Error('作图题目浮层的 DOM 不完整：检查 web/index.html 的 #problem 段');
  }

  let drafts: Draft[] = [defaultDraft()];
  let generating = false;

  const showError = (text: string): void => {
    errorLine.textContent = text;
  };

  const conditionOf = (draft: Draft): ProblemCondition => ({
    kind: draft.kind,
    slots: draft.values,
    tangent: draft.tangent,
    lineKind: draft.lineKind,
    degrees: Number(draft.degrees)
  });

  const render = (): void => {
    list.replaceChildren();
    drafts.forEach((draft, index) => {
      const meta = PROBLEM_META[draft.kind];
      const row = document.createElement('div');
      row.className = 'pc-row';
      row.dataset['index'] = String(index);

      const kind = document.createElement('select');
      kind.className = 'pc-kind';
      kind.setAttribute('aria-label', '条件类型');
      for (const id of PROBLEM_KIND_ORDER) {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = PROBLEM_META[id].label;
        option.selected = id === draft.kind;
        kind.appendChild(option);
      }
      kind.addEventListener('change', () => {
        const next = kind.value as ProblemKind;
        drafts[index] = defaultDraft(next);
        render();
      });
      row.appendChild(kind);

      const slots = document.createElement('div');
      slots.className = 'pc-slots';
      meta.slotLabels.forEach((label, slot) => {
        const wrap = document.createElement('label');
        wrap.className = 'pc-slot';
        const caption = document.createElement('span');
        caption.textContent = label;
        const input = document.createElement('input');
        input.type = draft.kind === 'fixedAngle' && slot === 1 ? 'number' : 'text';
        if (input.type === 'number') {
          input.min = '1';
          input.max = '179';
          input.step = '1';
          input.value = draft.degrees;
        } else {
          input.value = draft.values[slot] ?? '';
          input.placeholder = meta.slotHints[slot] ?? '';
          input.spellcheck = false;
          input.autocomplete = 'off';
        }
        input.addEventListener('input', () => {
          if (input.type === 'number') {
            drafts[index]!.degrees = input.value;
            drafts[index]!.values[slot] = input.value;
          } else {
            drafts[index]!.values[slot] = input.value;
          }
          showError('');
        });
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void generate();
          }
        });
        wrap.append(caption, input);
        slots.appendChild(wrap);
      });
      row.appendChild(slots);

      if (draft.kind === 'circleTangent') {
        const mode = document.createElement('select');
        mode.className = 'pc-mode';
        mode.setAttribute('aria-label', '相切方式');
        for (const [value, text] of [['external', '外切'], ['internal', '内切']] as const) {
          const option = document.createElement('option');
          option.value = value;
          option.textContent = text;
          option.selected = draft.tangent === value;
          mode.appendChild(option);
        }
        mode.addEventListener('change', () => {
          drafts[index]!.tangent = mode.value === 'internal' ? 'internal' : 'external';
          showError('');
        });
        row.appendChild(mode);
      }

      if (draft.kind === 'circleLineTangent') {
        const mode = document.createElement('select');
        mode.className = 'pc-mode';
        mode.setAttribute('aria-label', '线的类型');
        for (const [value, text] of [['line', '直线'], ['segment', '线段'], ['ray', '射线']] as const) {
          const option = document.createElement('option');
          option.value = value;
          option.textContent = text;
          option.selected = draft.lineKind === value;
          mode.appendChild(option);
        }
        mode.addEventListener('change', () => {
          drafts[index]!.lineKind = mode.value as LineKind;
          showError('');
        });
        row.appendChild(mode);
      }

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'pc-remove';
      remove.title = '删除这条条件';
      remove.setAttribute('aria-label', '删除这条条件');
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        drafts.splice(index, 1);
        if (drafts.length === 0) drafts.push(defaultDraft());
        render();
      });
      row.appendChild(remove);
      list.appendChild(row);
    });
  };

  const generate = async (): Promise<void> => {
    if (generating) return;
    const parsed = parseConditions(drafts.map(conditionOf));
    if (!parsed.ok) {
      showError(parsed.message);
      return;
    }
    generating = true;
    generateButton.disabled = true;
    generateButton.textContent = '正在作图…';
    showError('');
    // 让按钮的「正在作图」先真正画出去，再跑同步求解
    await new Promise((resolve) => setTimeout(resolve, 30));
    try {
      const result = generateProblem(opts.app.page, parsed.conditions);
      if (!result.ok) {
        showError(result.message);
        return;
      }
      opts.app.refresh();
      opts.app.notice(result.message);
      hide();
    } catch {
      showError('作图时出现异常，请减少几条条件或换一组条件再试。');
    } finally {
      generating = false;
      generateButton.disabled = false;
      generateButton.textContent = '生成图形';
    }
  };

  const show = (): void => {
    showError('');
    drafts = [defaultDraft()];
    render();
    root.hidden = false;
    const first = root.querySelector<HTMLInputElement>('.pc-row input');
    first?.focus();
  };

  const hide = (): void => {
    root.hidden = true;
    if (document.activeElement instanceof HTMLElement && root.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  };

  addButton.addEventListener('click', () => {
    if (drafts.length >= 12) {
      showError('条件最多 12 条。');
      return;
    }
    drafts.push(defaultDraft('circleTangent'));
    render();
  });

  // 经典题：正三角形 ABC 内一点 P，PA=3、PB=4、PC=5
  exampleButton.addEventListener('click', () => {
    showError('');
    const preset = (kind: ProblemKind, values: string[]): Draft => ({ ...defaultDraft(kind), values });
    drafts = [
      preset('equilateral', ['A', 'B', 'C']),
      preset('fixedLength', ['PA', '3']),
      preset('fixedLength', ['PB', '4']),
      preset('fixedLength', ['PC', '5']),
      preset('pointInside', ['P', 'A', 'B', 'C'])
    ];
    render();
  });
  generateButton.addEventListener('click', () => void generate());
  closeButton.addEventListener('click', () => {
    hide();
    opts.onCancel();
  });

  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      hide();
      opts.onCancel();
    }
  });

  // 浮层打开时吃掉键盘事件，避免画布的快捷键在背后响应（Esc 已在上面处理）
  root.addEventListener('keyup', (e) => {
    if (root.hidden) return;
    e.stopPropagation();
  });

  return { show, hide, isOpen: () => !root.hidden };
}
