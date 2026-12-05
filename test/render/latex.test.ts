import { describe, expect, it } from 'vitest';
import { hasMath, isInsideMath, mathToText, renderMath, splitMathSegments } from '../../src/render/latex';

/**
 * LaTeX 折行器（`\(...\)` / `\[...\]` / `$...$`）的行为。
 *
 * 这里不比对「排得漂不漂亮」——折行器的唯一承诺是**每个常见写法都折得出可读的一行**，
 * 屏幕上、PNG 与 SVG 拿到的是同一行字。分式那条曾经把 `\frac{a}{b}` 折成 `fracab`：
 * 正则只认 `\dfrac`/`\tfrac`，`\frac` 自己反而漏了，所以这里把三种分式与嵌套分子都钉住。
 */
describe('LaTeX 折行', () => {
  it('四种定界符都折成纯文本，普通文字原样保留', () => {
    expect(renderMath('普通文字')).toBe('普通文字');
    expect(renderMath('\\(x^2\\)')).toBe('x²');
    expect(renderMath('\\[x^2\\]')).toBe('x²');
    expect(renderMath('$x^2$')).toBe('x²');
    expect(renderMath('$$x^2$$')).toBe('x²');
  });

  it('分式三种写法与嵌套分子（二次公式）', () => {
    expect(mathToText('\\frac{a}{b}')).toBe('a/b');
    expect(mathToText('\\dfrac{1}{2}')).toBe('1/2');
    expect(mathToText('\\tfrac{1}{2}')).toBe('1/2');
    expect(mathToText('\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}')).toBe('(-b±√(b²-4ac))/2a');
  });

  it('根式、上下标、希腊字母与关系符', () => {
    expect(mathToText('\\sqrt{x}')).toBe('√(x)');
    expect(mathToText('\\sqrt[3]{8}=2')).toBe('3√(8)=2');
    expect(mathToText('a_1^2\\le\\alpha')).toBe('a₁²≤α');
  });

  it('公式外的文字不被改动，\\text 只保留内容', () => {
    expect(renderMath('设 \\(\\frac{a}{b}\\) 成立')).toBe('设 a/b 成立');
    expect(mathToText('\\text{当 }x>0')).toBe('当x>0');
  });
});

/**
 * 对话框预览按定界符切段：文字段原样、公式段交给 KaTeX。
 * 「只有出现公式才去加载 KaTeX」也靠这里判断，所以半截公式、转义 `\$`、`$$` 的优先级都要钉住。
 */
describe('公式切段', () => {
  it('纯文字没有公式段，也就不该触发 KaTeX 加载', () => {
    expect(hasMath('直角三角形')).toBe(false);
    expect(splitMathSegments('直角三角形')).toEqual([{ math: false, text: '直角三角形', display: false }]);
  });

  it('内联、独立成行、`$` 与 `$$` 的优先级', () => {
    expect(splitMathSegments('设 \\(x^2\\) 成立')).toEqual([
      { math: false, text: '设 ', display: false },
      { math: true, text: 'x^2', display: false },
      { math: false, text: ' 成立', display: false }
    ]);
    expect(splitMathSegments('\\[a+b\\]')).toEqual([{ math: true, text: 'a+b', display: true }]);
    expect(splitMathSegments('$$a+b$$')).toEqual([{ math: true, text: 'a+b', display: true }]);
    expect(splitMathSegments('$a+b$')).toEqual([{ math: true, text: 'a+b', display: false }]);
  });

  it('未闭合的定界符按普通文字处理；转义 \\$ 不算公式', () => {
    expect(hasMath('价格是 $5')).toBe(false);
    expect(splitMathSegments('价格是 $5')).toEqual([{ math: false, text: '价格是 $5', display: false }]);
    expect(splitMathSegments('\\$5 与 $x$')).toEqual([
      { math: false, text: '$5 与 ', display: false },
      { math: true, text: 'x', display: false }
    ]);
  });

  it('光标是否在公式里：决定符号面板插 `\\times` 还是 `\\(\\times\\)`', () => {
    const s = '设 \\(x^2\\) 成立';
    expect(isInsideMath(s, 0)).toBe(false);
    expect(isInsideMath(s, 3)).toBe(false); // 光标还在开场定界符上，不算公式内
    expect(isInsideMath(s, 5)).toBe(true);
    expect(isInsideMath(s, s.length)).toBe(false);
    // $$ 与 \[ 同样算公式内
    expect(isInsideMath('$$a$$', 3)).toBe(true);
    expect(isInsideMath('\\[a\\]', 2)).toBe(true);
    // 未闭合的 $ 不算
    expect(isInsideMath('价格 $5', 5)).toBe(false);
  });
});
