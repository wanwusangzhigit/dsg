/**
 * 新手教学（首页「新手」板块与「帮助 › 新手教学」共用的那一份）。
 *
 * 教学不是一段录屏，而是**在真画布上做**：每一关给一句话，把对应的工具切好、在工具栏上打一个呼吸高亮，
 * 然后盯着 `Page` 里的对象个数——用户真的画出东西了才进下一关（第 1 关要三个点，第 2 关一条线段…）。
 * 于是「下一步」不是靠用户点「我已读完」，而是靠图形本身验收，教学与真实交互不会说两套话。
 *
 * 判定用**增量**：开始时记一份基线，之后只认「比开始时多了几个」。
 * 这样从「帮助」菜单在已有内容的页面上重开教学也不会因为画面上本来就有三个点而直接跳关。
 */

import { ObjType } from '../core/objects/types';
import type { Page } from '../document/page';
import type { UiAction } from '../ui/action';

export interface TutorialEnv {
  page(): Page;
  run(action: UiAction): void;
  notice(text: string): void;
}

interface Counts {
  readonly point: number;
  readonly segment: number;
  readonly circle: number;
  readonly text: number;
}

interface Step {
  readonly title: string;
  readonly body: string;
  /** 进入这一关时替用户切好工具 / 模式（与菜单点的是同一条 `UiAction`） */
  readonly action?: UiAction;
  /** 工具栏上要打高亮的元素选择器 */
  readonly target?: string;
  /** 这一关要新增多少个哪类对象；省略 = 自己看懂了点「下一步」 */
  readonly need?: { readonly type: keyof Counts; readonly count: number };
}

const STEPS: readonly Step[] = [
  {
    title: '第 1 步 · 画点',
    body: '左栏已经替你选好「点」工具。在上方画布空白处点三下，画出三个点。',
    action: { kind: 'tool', toolId: 'point' },
    target: '[data-tool="point"]',
    need: { type: 'point', count: 3 }
  },
  {
    title: '第 2 步 · 连线段',
    body: '已切换到「线段」工具：依次点刚才的两个点，把它们连起来。',
    action: { kind: 'tool', toolId: 'segment' },
    target: '[data-tool-group="line"]',
    need: { type: 'segment', count: 1 }
  },
  {
    title: '第 3 步 · 作圆',
    body: '已切换到「圆」工具：先点一个点作圆心，再点另一个点确定半径。',
    action: { kind: 'tool', toolId: 'circle' },
    target: '[data-tool-group="circle"]',
    need: { type: 'circle', count: 1 }
  },
  {
    title: '第 4 步 · 拖动探索',
    body: '切到「选择」工具，拖动任意一个点：连在它上面的线段和圆会跟着一起变。',
    action: { kind: 'tool', toolId: 'select' },
    target: '[data-tool="select"]'
  },
  {
    title: '第 5 步 · 文字与公式',
    body: '点左栏的「文字」按钮，在画布空白处点一下，输入 \\(a^2+b^2=c^2\\)。画布左下角的符号栏可以直接插入符号，边输边渲染。',
    action: { kind: 'mode', mode: 'text', on: true },
    target: '[data-board="text"]',
    need: { type: 'text', count: 1 }
  },
  {
    title: '完成 · 开始自由作图',
    body: '你已经学会画点、连线、作圆、拖动和公式。需要重看时，从「帮助 › 新手教学」再进一次即可。'
  }
];

export class Tutorial {
  private index = 0;
  private active = false;
  private baseline: Counts = { point: 0, segment: 0, circle: 0, text: 0 };
  private satisfied = false;
  private advanceTimer = 0;
  private marked: HTMLElement | null = null;

  constructor(
    private readonly card: HTMLElement,
    private readonly palette: HTMLElement,
    private readonly env: TutorialEnv
  ) {}

  get isOpen(): boolean {
    return this.active;
  }

  /** 验收脚本读的出口：当前第几关（0 起） */
  get stepIndex(): number {
    return this.index;
  }

  start(): void {
    this.active = true;
    this.index = 0;
    this.satisfied = false;
    this.baseline = countsOf(this.env.page());
    this.enter();
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    window.clearTimeout(this.advanceTimer);
    this.advanceTimer = 0;
    this.unmark();
    this.card.hidden = true;
    this.card.replaceChildren();
  }

  /** 每一步之后由外壳调用（`App.sync()`）：对象真的多出来了才放行 */
  update(): void {
    if (!this.active || this.satisfied) return;
    const step = STEPS[this.index];
    if (step === undefined || step.need === undefined) return;
    const now = countsOf(this.env.page());
    if (now[step.need.type] - this.baseline[step.need.type] < step.need.count) return;
    this.satisfied = true;
    this.render();
    if (this.index < STEPS.length - 1) {
      this.advanceTimer = window.setTimeout(() => this.next(), 700);
    }
  }

  private next(): void {
    if (!this.active) return;
    if (this.index >= STEPS.length - 1) {
      this.stop();
      this.env.notice('新手教学完成：点、线段、圆、拖动与公式都试过了');
      return;
    }
    this.index++;
    this.satisfied = false;
    this.enter();
  }

  private prev(): void {
    if (!this.active || this.index === 0) return;
    this.index--;
    this.satisfied = false;
    this.enter();
  }

  /** 进入某一关：切工具、打高亮、重画卡片；已经满足的那一关直接把按钮显示成「已完成」 */
  private enter(): void {
    window.clearTimeout(this.advanceTimer);
    this.advanceTimer = 0;
    const step = STEPS[this.index];
    if (step === undefined) return;
    if (step.action !== undefined) this.env.run(step.action);
    this.mark(step.target ?? null);
    this.render();
  }

  private mark(selector: string | null): void {
    this.unmark();
    if (selector === null) return;
    const el = this.palette.querySelector<HTMLElement>(selector);
    if (el === null) return;
    el.classList.add('tut-target');
    this.marked = el;
  }

  private unmark(): void {
    this.marked?.classList.remove('tut-target');
    this.marked = null;
  }

  private render(): void {
    const step = STEPS[this.index];
    if (step === undefined) return;
    const total = STEPS.length;

    const head = document.createElement('div');
    head.className = 'tut-head';
    const name = document.createElement('b');
    name.textContent = '新手教学';
    const progress = document.createElement('span');
    progress.className = 'tut-progress';
    progress.textContent = `${this.index + 1} / ${total}`;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'tut-close';
    close.textContent = '✕';
    close.title = '跳过教学';
    close.addEventListener('click', () => this.stop());
    head.append(name, progress, close);

    const dots = document.createElement('div');
    dots.className = 'tut-dots';
    STEPS.forEach((_s, i) => {
      const dot = document.createElement('i');
      dot.className = i < this.index ? 'tut-dot done' : i === this.index ? 'tut-dot on' : 'tut-dot';
      dots.appendChild(dot);
    });

    const title = document.createElement('h3');
    title.textContent = step.title;
    const body = document.createElement('p');
    body.textContent = step.body;

    const foot = document.createElement('div');
    foot.className = 'tut-foot';
    if (this.index > 0) {
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'row-action';
      back.textContent = '上一步';
      back.addEventListener('click', () => this.prev());
      foot.appendChild(back);
    }
    const last = this.index === total - 1;
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'primary';
    go.textContent = last ? '完成' : this.satisfied ? '下一步 ✓' : '下一步';
    go.addEventListener('click', () => {
      if (last) {
        this.stop();
        this.env.notice('新手教学完成：需要重看时到「帮助 › 新手教学」');
        return;
      }
      this.next();
    });
    foot.appendChild(go);

    const skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'tut-skip';
    skip.textContent = '跳过教学';
    skip.addEventListener('click', () => this.stop());

    this.card.replaceChildren(head, dots, title, body, foot, skip);
    this.card.hidden = false;
    // 卡片是教学自己的「一关」，不参与标签页遍历：按钮本身仍可点
    this.card.setAttribute('role', 'dialog');
    this.card.setAttribute('aria-label', '新手教学');
  }
}

function countsOf(page: Page): Counts {
  let point = 0;
  let segment = 0;
  let circle = 0;
  let text = 0;
  for (const item of page.items()) {
    if (item.type === ObjType.FREE_POINT) point++;
    else if (item.type === ObjType.SEGMENT) segment++;
    else if (isCircle(item.type)) circle++;
    else if (item.type === ObjType.TEXT) text++;
  }
  return { point, segment, circle, text };
}

function isCircle(type: ObjType): boolean {
  return (
    type === ObjType.CIRCLE_CP ||
    type === ObjType.CIRCLE_CR ||
    type === ObjType.CIRCLE_3P ||
    type === ObjType.CIRCUMCIRCLE ||
    type === ObjType.INCIRCLE ||
    type === ObjType.NINE_POINT_CIRCLE ||
    type === ObjType.EXCIRCLE
  );
}
