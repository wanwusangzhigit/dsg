/**
 * 命令层测试用的最小清单（M5-B）。
 *
 * 为什么不直接用真 `Document`：命令层的那几条断言要的是「有哪几页、按什么次序、看着哪一页」，
 * 而 `Document` 还会带上口径、画布尺寸、页号水位、`.gsb` 的装配——那些各自有自己的测试
 * （`test/document/document.test.ts` 与 `test/command/pages.test.ts` 用的正是真容器）。
 * 这里只实现 `PageSet` 那六个方法，行为与容器一致，但**不含页面操作的策略**（不许删最后一页之类）。
 */

import type { PageSet } from '../../src/document/document';
import type { Page } from '../../src/document/page';

export class FakeSet implements PageSet {
  private readonly list: Page[] = [];
  private focused = 0;

  constructor(pages: readonly Page[] = []) {
    this.list.push(...pages);
  }

  page(pageId: number): Page | null {
    return this.list.find((p) => p.pageId === pageId) ?? null;
  }

  order(): readonly number[] {
    return this.list.map((p) => p.pageId);
  }

  attach(page: Page, at: number): void {
    const from = this.list.indexOf(page);
    if (from >= 0) this.list.splice(from, 1);
    const index = Math.max(0, Math.min(at, this.list.length));
    this.list.splice(index, 0, page);
    this.focused = Math.max(0, Math.min(this.focused, this.list.length - 1));
  }

  detach(pageId: number): Page | null {
    const at = this.list.findIndex((p) => p.pageId === pageId);
    if (at < 0) return null;
    const [gone] = this.list.splice(at, 1);
    if (this.focused > at) this.focused -= 1;
    else if (this.focused >= this.list.length) this.focused = this.list.length - 1;
    return gone ?? null;
  }

  get currentId(): number {
    return this.list[this.focused]?.pageId ?? 0;
  }

  setCurrent(pageId: number): boolean {
    const at = this.list.findIndex((p) => p.pageId === pageId);
    if (at < 0) return false;
    this.focused = at;
    return true;
  }
}

export const setOf = (...pages: Page[]): FakeSet => new FakeSet(pages);
