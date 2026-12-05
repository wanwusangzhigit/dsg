/**
 * 「公式预览」的 DOM 渲染：把文本框内容按定界符切开，文字原样、公式交给 KaTeX。
 *
 * 为什么预览单独一层：画布是 Canvas2D，画不了 KaTeX 的 HTML；而输入时用户需要看到
 * **真正排版过的公式**。于是预览只活在对话框里，画布仍走 `renderMath` 的 Unicode 折行，
 * 屏幕、PNG、SVG 三处依旧同一行字。`katex` 为 null 时退回折行结果，绝不让预览开天窗。
 */
import { hasMath, mathToText, renderMath, splitMathSegments } from '../render/latex';
import type { KatexLike } from './katex_loader';

/** 把内容画进预览框；返回 true = 这一帧含公式（调用方据此更新状态文案） */
export function paintMathPreview(target: HTMLElement, content: string, katex: KatexLike | null): boolean {
  target.replaceChildren();
  if (content.trim() === '') return false;
  if (!hasMath(content)) {
    target.textContent = content;
    return false;
  }
  if (katex === null) {
    target.textContent = renderMath(content);
    target.dataset['fallback'] = '1';
    return false;
  }
  delete target.dataset['fallback'];
  for (const seg of splitMathSegments(content)) {
    if (!seg.math) {
      const span = document.createElement('span');
      span.textContent = seg.text;
      target.appendChild(span);
      continue;
    }
    const span = document.createElement('span');
    span.className = seg.display ? 'math-block' : 'math-inline';
    try {
      span.innerHTML = katex.renderToString(seg.text, {
        displayMode: seg.display,
        throwOnError: false,
        strict: 'ignore',
        trust: false
      });
    } catch {
      span.textContent = mathToText(seg.text);
    }
    target.appendChild(span);
  }
  return true;
}
