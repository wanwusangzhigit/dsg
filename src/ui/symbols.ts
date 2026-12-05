/**
 * 「文字」对话框下方的符号面板（给不会 LaTeX 的人用）。
 *
 * 这里只有数据：每颗按钮显示什么、插进文本框的 TeX 是什么。
 * `select` 表示插入后要选中的那一段（模板里的占位符），用户接着打字就会替换掉它。
 * 面板本身在 `dialogs.ts` 里生成——符号表与 DOM 分开，改符号不用碰对话框。
 */

export interface SymbolItem {
  /** 按钮上看到的字形 / 短名 */
  readonly label: string;
  /** 插进文本框的 TeX 原文 */
  readonly tex: string;
  /** 插入后要选中的占位符（只写第一次出现的位置） */
  readonly select?: string;
  /** 悬停说明；省略时用 `label` */
  readonly title?: string;
}

export interface SymbolGroup {
  readonly name: string;
  readonly items: readonly SymbolItem[];
}

export const SYMBOL_GROUPS: readonly SymbolGroup[] = [
  {
    name: '运算',
    items: [
      { label: '×', tex: '\\times' },
      { label: '÷', tex: '\\div' },
      { label: '±', tex: '\\pm' },
      { label: '·', tex: '\\cdot' },
      { label: '≠', tex: '\\ne' },
      { label: '≈', tex: '\\approx' },
      { label: '≤', tex: '\\le' },
      { label: '≥', tex: '\\ge' },
      { label: '∝', tex: '\\propto' },
      { label: '≡', tex: '\\equiv' }
    ]
  },
  {
    name: '分式 / 根式 / 上下标',
    items: [
      { label: 'a/b', tex: '\\frac{a}{b}', select: 'a', title: '分式：先选中分子，输入后按 Tab 可换分母' },
      { label: '½', tex: '\\frac{1}{2}' },
      { label: '√', tex: '\\sqrt{x}', select: 'x', title: '平方根' },
      { label: '∛', tex: '\\sqrt[3]{x}', select: 'x', title: 'n 次根' },
      { label: 'x²', tex: 'x^{2}', select: '2' },
      { label: 'xₙ', tex: 'x_{n}', select: 'n' }
    ]
  },
  {
    name: '几何',
    items: [
      { label: '∠', tex: '\\angle' },
      { label: '△', tex: '\\triangle' },
      { label: '⊥', tex: '\\perp' },
      { label: '∥', tex: '\\parallel' },
      { label: '○', tex: '\\bigcirc' },
      { label: '°', tex: '^{\\circ}' },
      { label: '′', tex: "'" },
      { label: '″', tex: "''" },
      { label: '≌', tex: '\\cong' },
      { label: '∼', tex: '\\sim' }
    ]
  },
  {
    name: '希腊字母',
    items: [
      { label: 'α', tex: '\\alpha' },
      { label: 'β', tex: '\\beta' },
      { label: 'γ', tex: '\\gamma' },
      { label: 'δ', tex: '\\delta' },
      { label: 'ε', tex: '\\varepsilon' },
      { label: 'θ', tex: '\\theta' },
      { label: 'λ', tex: '\\lambda' },
      { label: 'μ', tex: '\\mu' },
      { label: 'π', tex: '\\pi' },
      { label: 'σ', tex: '\\sigma' },
      { label: 'φ', tex: '\\varphi' },
      { label: 'ω', tex: '\\omega' },
      { label: 'Δ', tex: '\\Delta' },
      { label: 'Σ', tex: '\\Sigma' },
      { label: 'Ω', tex: '\\Omega' }
    ]
  },
  {
    name: '集合 / 逻辑',
    items: [
      { label: '∈', tex: '\\in' },
      { label: '∉', tex: '\\notin' },
      { label: '⊂', tex: '\\subset' },
      { label: '⊆', tex: '\\subseteq' },
      { label: '∪', tex: '\\cup' },
      { label: '∩', tex: '\\cap' },
      { label: '∅', tex: '\\varnothing' },
      { label: '∞', tex: '\\infty' },
      { label: '∀', tex: '\\forall' },
      { label: '∃', tex: '\\exists' },
      { label: '∴', tex: '\\therefore' },
      { label: '∵', tex: '\\because' }
    ]
  },
  {
    name: '箭头',
    items: [
      { label: '→', tex: '\\to' },
      { label: '←', tex: '\\leftarrow' },
      { label: '↔', tex: '\\leftrightarrow' },
      { label: '⇒', tex: '\\Rightarrow' },
      { label: '⇐', tex: '\\Leftarrow' },
      { label: '⇔', tex: '\\Leftrightarrow' }
    ]
  },
  {
    name: '求和 / 积分',
    items: [
      { label: '∑', tex: '\\sum' },
      { label: '∏', tex: '\\prod' },
      { label: '∫', tex: '\\int' },
      { label: '∮', tex: '\\oint' },
      { label: '∂', tex: '\\partial' },
      { label: 'lim', tex: '\\lim_{x \\to 0}', select: 'x \\to 0', title: '极限：选中范围后直接改' }
    ]
  }
];
