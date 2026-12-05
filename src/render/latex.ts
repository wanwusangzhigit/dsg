/**
 * 内联 LaTeX 的渲染（`\(...\)` / `\[...\]` / `$...$`）。
 *
 * 画布与 SVG 导出共用同一条文本管线（`display.ts` 的 `textsOf`），所以这里只做一件事：
 * 把公式**折成可绘制的 Unicode 文本**，而不是引入外部排版引擎。这样做的理由只有一条——
 * 这个项目是零依赖、可离线的：KaTeX 的 HTML/MathML 输出 Canvas2D 画不出来，
 * 而为了导出与屏幕一致，又不能在 DOM 上叠一层公式。折成 Unicode 之后，
 * 屏幕、PNG、SVG 三处看到的是同一行字，不会分家。
 *
 * 支持的范围（覆盖课堂里绝大多数写法）：
 * 分式、根式、上下标、希腊字母、常用运算符与关系符、`\text{}` / `\mathrm{}`。
 * 更复杂的排版（矩阵、多行对齐、大型运算符的上下限）不在这个折行器的能力内。
 */

const SYMBOLS: Readonly<Record<string, string>> = {
  // 希腊字母
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'ϑ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  omicron: 'ο',
  pi: 'π',
  varpi: 'ϖ',
  rho: 'ρ',
  sigma: 'σ',
  varsigma: 'ς',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'φ',
  varphi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Xi: 'Ξ',
  Pi: 'Π',
  Sigma: 'Σ',
  Upsilon: 'Υ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
  // 运算符与关系符
  times: '×',
  cdot: '·',
  div: '÷',
  pm: '±',
  mp: '∓',
  le: '≤',
  leq: '≤',
  ge: '≥',
  geq: '≥',
  ne: '≠',
  neq: '≠',
  approx: '≈',
  equiv: '≡',
  sim: '∼',
  propto: '∝',
  infty: '∞',
  in: '∈',
  notin: '∉',
  ni: '∋',
  subset: '⊂',
  supset: '⊃',
  subseteq: '⊆',
  supseteq: '⊇',
  cup: '∪',
  cap: '∩',
  emptyset: '∅',
  forall: '∀',
  exists: '∃',
  neg: '¬',
  land: '∧',
  lor: '∨',
  to: '→',
  rightarrow: '→',
  leftarrow: '←',
  leftrightarrow: '↔',
  Rightarrow: '⇒',
  Leftarrow: '⇐',
  Leftrightarrow: '⇔',
  mapsto: '↦',
  sum: 'Σ',
  prod: '∏',
  coprod: '∐',
  int: '∫',
  iint: '∬',
  oint: '∮',
  partial: '∂',
  nabla: '∇',
  angle: '∠',
  perp: '⊥',
  parallel: '∥',
  triangle: '△',
  square: '□',
  circle: '○',
  degree: '°',
  circ: '∘',
  prime: '′',
  ldots: '…',
  cdots: '⋯',
  dots: '…',
  therefore: '∴',
  because: '∵',
  hbar: 'ℏ',
  ell: 'ℓ',
  Re: 'ℜ',
  Im: 'ℑ',
  aleph: 'ℵ',
  // 函数名保持正体（折行后本来就是普通文本）
  sin: 'sin',
  cos: 'cos',
  tan: 'tan',
  cot: 'cot',
  sec: 'sec',
  csc: 'csc',
  arcsin: 'arcsin',
  arccos: 'arccos',
  arctan: 'arctan',
  sinh: 'sinh',
  cosh: 'cosh',
  tanh: 'tanh',
  log: 'log',
  ln: 'ln',
  lg: 'lg',
  exp: 'exp',
  lim: 'lim',
  max: 'max',
  min: 'min',
  sup: 'sup',
  inf: 'inf',
  det: 'det',
  dim: 'dim',
  gcd: 'gcd',
  mod: 'mod'
};

const SUPERSCRIPT: Readonly<Record<string, string>> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ'
};

const SUBSCRIPT: Readonly<Record<string, string>> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
  '=': '₌',
  '(': '₍',
  ')': '₎',
  a: 'ₐ',
  e: 'ₑ',
  o: 'ₒ',
  x: 'ₓ',
  h: 'ₕ',
  k: 'ₖ',
  l: 'ₗ',
  m: 'ₘ',
  n: 'ₙ',
  p: 'ₚ',
  s: 'ₛ',
  t: 'ₜ',
  i: 'ᵢ',
  j: 'ⱼ'
};

/** 把 `\(...\)`、`\[...\]`、`$...$`、`$$...$$` 包着的公式折成 Unicode 文本 */
export function renderMath(content: string): string {
  return content
    .replace(/\\\[([\s\S]*?)\\\]/g, (_m, body: string) => mathToText(body))
    .replace(/\\\(([\s\S]*?)\\\)/g, (_m, body: string) => mathToText(body))
    .replace(/\$\$([\s\S]*?)\$\$/g, (_m, body: string) => mathToText(body))
    .replace(/\$([^$\n]+)\$/g, (_m, body: string) => mathToText(body));
}

/** 一段内容被切成「普通文字 / 公式」后的样子：给 KaTeX 预览用，画布仍走 `renderMath` */
export interface MathSegment {
  readonly math: boolean;
  /** 公式段是**不带定界符**的 TeX 原文；文字段原样保留 */
  readonly text: string;
  /** `\[...\]` / `$$...$$` 是独立成行的大公式 */
  readonly display: boolean;
}

const MATH_DELIMITERS: readonly { readonly open: string; readonly close: string; readonly display: boolean }[] = [
  { open: '$$', close: '$$', display: true },
  { open: '\\[', close: '\\]', display: true },
  { open: '\\(', close: '\\)', display: false },
  { open: '$', close: '$', display: false }
];

/**
 * 按定界符把内容切成文字段与公式段。未闭合的定界符按普通文字处理（不吞掉用户写到一半的公式）。
 * 这一条同时服务于：「这段文字里有没有公式、要不要去加载 KaTeX」与「预览该怎么摆」。
 */
export function splitMathSegments(src: string): readonly MathSegment[] {
  const out: MathSegment[] = [];
  let plain = '';
  const flush = (): void => {
    if (plain !== '') out.push({ math: false, text: plain, display: false });
    plain = '';
  };
  let i = 0;
  while (i < src.length) {
    if (src[i] === '\\' && src[i + 1] === '$') {
      plain += '$';
      i += 2;
      continue;
    }
    const hit = MATH_DELIMITERS.find((d) => src.startsWith(d.open, i));
    if (hit === undefined) {
      plain += src[i];
      i += 1;
      continue;
    }
    const start = i + hit.open.length;
    const end = src.indexOf(hit.close, start);
    if (end < 0) {
      plain += hit.open;
      i += hit.open.length;
      continue;
    }
    flush();
    out.push({ math: true, text: src.slice(start, end), display: hit.display });
    i = end + hit.close.length;
  }
  flush();
  return out;
}

/** 这段内容里有没有公式？没有就别去加载 KaTeX（「有文字编辑公式时才获取」） */
export function hasMath(content: string): boolean {
  return splitMathSegments(content).some((s) => s.math);
}

/**
 * 光标 `pos` 是不是落在某个公式段内部。
 * 符号面板靠它决定插入 `\times` 还是 `\(\times\)`：在公式里直接插，在正文里补上定界符，
 * 否则不会 LaTeX 的人点出来的 `\times` 只会原样显示成一串反斜杠。
 */
export function isInsideMath(src: string, pos: number): boolean {
  let i = 0;
  while (i < src.length) {
    if (src[i] === '\\' && src[i + 1] === '$') {
      i += 2;
      continue;
    }
    const hit = MATH_DELIMITERS.find((d) => src.startsWith(d.open, i));
    if (hit === undefined) {
      i += 1;
      continue;
    }
    const start = i + hit.open.length;
    const end = src.indexOf(hit.close, start);
    if (end < 0) return false;
    if (pos >= start && pos <= end) return true;
    if (pos < start) return false;
    i = end + hit.close.length;
  }
  return false;
}

/** 单段公式 → 一行文本。导出给测试与怀疑「公式没折对」时直接调用 */
export function mathToText(src: string): string {
  let s = src;
  // 分式：分子分母按配对括号取，嵌套（如 \frac{-b\pm\sqrt{b^2-4ac}}{2a}）也能折
  for (let guard = 0; guard < 16; guard++) {
    const next = foldFracs(s);
    if (next === s) break;
    s = next;
  }
  // 根式
  for (let guard = 0; guard < 16; guard++) {
    const next = s
      .replace(/\\sqrt\[([^\]]*)\]\{([^{}]*)\}/g, (_m, n: string, x: string) => `${mapAll(n)}√(${mathToText(x)})`)
      .replace(/\\sqrt\{([^{}]*)\}/g, (_m, x: string) => `√(${mathToText(x)})`);
    if (next === s) break;
    s = next;
  }
  // 上下标（先括号组，再单字符）
  s = s
    .replace(/\^\{([^{}]*)\}/g, (_m, x: string) => superscript(x))
    .replace(/\^([0-9n+\-=()])/g, (_m, x: string) => superscript(x))
    .replace(/_\{([^{}]*)\}/g, (_m, x: string) => subscript(x))
    .replace(/_([0-9a-z+\-=()])/g, (_m, x: string) => subscript(x));
  // 文本命令只保留内容
  s = s.replace(/\\(?:text|textrm|textnormal|mathrm|mathbf|mathit|operatorname)\{([^{}]*)\}/g, (_m, x: string) => mapAll(x));
  // 空白命令
  s = s.replace(/\\(?:quad|qquad|,|;|:|!|\s)/g, ' ');
  // \left / \right 只是伸缩括号的提示
  s = s.replace(/\\(?:left|right)\b/g, '');
  // 转义字符
  s = s.replace(/\\([{}%$&#_])/g, '$1');
  // 其余命令：查表，查不到就去掉反斜杠
  s = s.replace(/\\([A-Za-z]+)/g, (_m, name: string) => SYMBOLS[name] ?? name);
  // 剩下成组的花括号直接去掉
  s = s.replace(/[{}]/g, '');
  return s.replace(/[ \t]+/g, ' ').trim();
}

function mapAll(s: string): string {
  return mathToText(s);
}

/** 从 `start`（必须指向 `{`）开始取一对配对花括号里的内容；不配对返回 null */
function takeGroup(s: string, start: number): { body: string; end: number } | null {
  if (s[start] !== '{') return null;
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === '{') depth += 1;
    else if (s[i] === '}') {
      depth -= 1;
      if (depth === 0) return { body: s.slice(start + 1, i), end: i + 1 };
    }
  }
  return null;
}

/** 把一段公式里的 `\frac{}{}` / `\dfrac{}{}` / `\tfrac{}{}` 折掉（分子分母递归折行） */
function foldFracs(s: string): string {
  const head = /\\(?:[dt])?frac\s*(?=\{)/g;
  let out = '';
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = head.exec(s)) !== null) {
    const numerator = takeGroup(s, head.lastIndex);
    if (numerator === null) continue;
    const denominator = takeGroup(s, numerator.end);
    if (denominator === null) continue;
    out += s.slice(last, match.index) + `${wrapNumerator(numerator.body)}/${wrapDenominator(denominator.body)}`;
    last = denominator.end;
    head.lastIndex = denominator.end;
  }
  return last === 0 ? s : out + s.slice(last);
}

function superscript(s: string): string {
  const mapped = [...s].map((c) => SUPERSCRIPT[c]).join('');
  return mapped.length === [...s].length ? mapped : `^(${mapAll(s)})`;
}

function subscript(s: string): string {
  const mapped = [...s].map((c) => SUBSCRIPT[c]).join('');
  return mapped.length === [...s].length ? mapped : `_(${mapAll(s)})`;
}

function wrapNumerator(s: string): string {
  const t = mapAll(s);
  return /^[A-Za-z0-9α-ωΑ-Ω]+$/.test(t) ? t : `(${t})`;
}

function wrapDenominator(s: string): string {
  const t = mapAll(s);
  return /^[A-Za-z0-9α-ωΑ-Ω]+$/.test(t) ? t : `(${t})`;
}
