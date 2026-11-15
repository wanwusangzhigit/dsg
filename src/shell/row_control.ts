/**
 * 一行 `PropertyRow` → 一个控件（M4-G-2）。
 *
 * 属性面板与对话框共用这一份工厂。理由不是省几十行 DOM 代码，而是 #84 那条不变量的落实：
 * 「小数位」这一栏在面板里是个 number 输入框、在「对象属性…」里也必须是同一个 number 输入框，
 * 派发的是**同一条动作**。若两处各写一遍控件，总有一天其中一处会加上 `min`/`max` 或改了取值口径，
 * 于是同一个字段从两个入口改出来两个结果——那种分歧正是这套架构要消灭的东西。
 *
 * `run` 是唯一出口：控件不认识 `Page`，也不认识 `Chrome`，它只把动作交给调用者。
 */

import { cssToRgba, rgbaToCss } from '../render/theme';
import type { UiAction } from '../ui/action';
import type { PropertyRow } from '../ui/panel';

/** 面板行里的值改成动作里的值：`choice`/`number`/`text` 三类控件都从这一条口径出去 */
function withValue(action: UiAction, value: number | string | null): UiAction {
  // `anim` 与 `object`/`mode` 同构：逐格配置行的值就是控件里那一个数，控件不许自己补默认（#84）
  if (action.kind === 'object') return { ...action, value };
  // 「没填」只有取样区间那两格说得出，`mode` / `anim` 没有可空的数：那一下当没改，而不是补一个 0
  if ((action.kind === 'mode' || action.kind === 'anim') && value !== null) return { ...action, value };
  return action;
}

/**
 * 样式类动作的值落进 `style` 子对象。**改哪一格由模型决定**：从 `action.style` 里已有的那个字段推，
 * 于是一个「填充色」行不会写回描边色——控件层若点名了字段，面板与对话框就会各写一套（#84）。
 */
function withStyle(action: UiAction, value: number | string): UiAction {
  if (action.kind !== 'object' || action.style === undefined) return withValue(action, value);
  const field = Object.keys(action.style)[0];
  if (field === undefined) return action;
  return { ...action, style: { [field]: Number(value) } };
}

export function makeButton(text: string, cls: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = text;
  return b;
}

/**
 * 用户此刻正在这块区域的某个控件里打字/取色吗？重画一块装着输入框的区域，代价是把焦点与
 * 正在打开的原生取色器一起弄丢——而取色器是边拖边发 `input` 的，等于每发一次就把自己关掉一次。
 * 面板与对话框在重建前都问这一句（值已经写进模型了，等用户离开这个控件时自然会重画）。
 */
export function isEditingIn(el: HTMLElement): boolean {
  const active = document.activeElement;
  if (active === null || !el.contains(active)) return false;
  const tag = active.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * 产出一个 `div.row`：`data-row` 是浏览器验收脚本认这一栏的把手（`tools/shot.mjs` 按 key 取值与点按钮），
 * 所以 key 的稳定性属界面契约，不只是 DOM 装饰。
 */
export function rowControl(r: PropertyRow, run: (action: UiAction) => void): HTMLElement {
  const line = document.createElement('div');
  line.className = `row row-${r.kind}`;
  line.dataset['row'] = r.key;
  // 动作行的文字就在按钮上，再挂一个同名 `<label>` 只会把同一句话说两遍
  const label = document.createElement('label');
  label.textContent = r.label;
  label.htmlFor = `row-${r.key}`;
  if (r.kind !== 'action') line.appendChild(label);

  if (r.disabled !== undefined) {
    const why = document.createElement('span');
    why.className = 'disabled';
    why.textContent = r.disabled;
    line.appendChild(why);
    return line;
  }

  const kind = r.kind;
  if (kind === 'readonly') {
    const v = document.createElement('span');
    v.className = 'mono';
    v.textContent = String(r.value);
    line.appendChild(v);
    return line;
  }
  if (kind === 'action') {
    const b = makeButton(String(r.value === '' ? r.label : String(r.value)), 'row-action');
    b.addEventListener('click', () => run(r.action));
    line.appendChild(b);
    return line;
  }
  if (kind === 'bool') {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.id = `row-${r.key}`;
    cb.checked = Boolean(r.value);
    // 勾选框把模型给的那条动作原样发出去，控件不自作主张补 `on`：翻不翻是行定的（#94——值由外壳现读，烤进 DOM 就会过期）
    cb.addEventListener('change', () => run(r.action));
    line.appendChild(cb);
    return line;
  }
  if (kind === 'choice') {
    const sel = document.createElement('select');
    sel.id = `row-${r.key}`;
    for (const o of r.options ?? []) {
      const opt = document.createElement('option');
      opt.value = String(o.value);
      opt.textContent = o.label;
      sel.appendChild(opt);
    }
    sel.value = String(r.value);
    sel.addEventListener('change', () => run(withValue(r.action, sel.value)));
    line.appendChild(sel);
    return line;
  }
  if (kind === 'color') {
    const wrap = document.createElement('span');
    wrap.className = 'swatches';
    for (const o of r.options ?? []) {
      const sw = makeButton('', 'swatch');
      sw.style.background = rgbaToCss(Number(o.value));
      sw.title = o.label;
      sw.addEventListener('click', () => run(withStyle(r.action, o.value)));
      wrap.appendChild(sw);
    }
    const native = document.createElement('input');
    native.type = 'color';
    native.id = `row-${r.key}`;
    native.value = rgbaToCss(Number(r.value)).slice(0, 7);
    native.addEventListener('input', () => run(withStyle(r.action, cssToRgba(native.value))));
    wrap.appendChild(native);
    line.appendChild(wrap);
    return line;
  }
  // text / number
  const inp = document.createElement('input');
  inp.type = kind === 'number' ? 'number' : 'text';
  inp.id = `row-${r.key}`;
  if (kind === 'number') {
    if (r.min !== undefined) inp.min = String(r.min);
    if (r.max !== undefined) inp.max = String(r.max);
    if (r.step !== undefined) inp.step = String(r.step);
  }
  inp.value = String(r.value);
  inp.dataset['value'] = String(r.value);
  inp.addEventListener('change', () => {
    // 空的数字框是「没填」而不是 0：只有那两格可空的行（取样区间）收得到 null，其余交给外壳判
    const v = kind === 'number' ? (inp.value.trim() === '' ? null : Number(inp.value)) : inp.value;
    run(withValue(r.action, v));
  });
  line.appendChild(inp);
  if (r.unit !== undefined) {
    const u = document.createElement('span');
    u.className = 'unit';
    u.textContent = r.unit;
    line.appendChild(u);
  }
  return line;
}
