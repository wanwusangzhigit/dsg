/**
 * 显示层常量（第 12 章禁止事项 4 的落点：像素尺寸与颜色只能集中在这里）。
 *
 * 与 STYLE（8.4）的分工：**用户能改的**显示参数在 STYLE 里，随 `.gsb` 落盘
 * （`line_width` / `point_size` / `font_*` / `stroke_color` / `fill_color` / `z_order`）；
 * **用户改不了的**画布机制量在这里——命中容差、高亮描边、虚线预览、网格配色、默认调色板。
 * 后者不进文件，因为它们是「这一版实现怎么把图画清楚」的细节，而不是文档内容。
 *
 * 一律 CSS 像素：设备像素只在 `canvas2d.ts` 里按 dpr 出现一次（`viewport.pxToDevice`）。
 */

/** 第 5 章：命中容差以屏幕像素计，随缩放动态换算到世界坐标（`pxToWorld`） */
export const HIT_TOL_PX = 6;

/** 点的命中半径下限：点再小也要能点着，否则「点 > 线」的优先级名存实亡 */
export const POINT_HIT_MIN_PX = 6;

/** 选中光晕（4.3「高亮光晕 + 控制点」） */
export const SELECTION_GLOW_PX = 3;
export const SELECTION_HANDLE_PX = 5;

/** 悬停描边（4.3「合法参数高亮描边」） */
export const HOVER_OUTLINE_PX = 2;

/** 构造预览（4.3「半透明虚线」） */
export const PREVIEW_DASH: readonly number[] = [6, 4];
export const PREVIEW_ALPHA = 0.55;

/** 缺省字体（`DOCS.default_font` 为空串时也不该走到这里，留作最后一道） */
export const FALLBACK_FONT = 'sans-serif';

/**
 * 显示度量的兜底值（`line_width` / `point_size` / `font_size` 读回来是 f32，
 * 而 8.4 明确「不做越界校验」，所以 NaN、负数、无穷都是**能出现在文件里**的值）。
 * 与 8.4 的 `defaultStyle()` 同值，但必须在这里也有一份：渲染层不 import 序列化层（裁决 #51）。
 */
export const FALLBACK_LINE_WIDTH_PX = 1;
export const FALLBACK_POINT_RADIUS_PX = 3;
export const TEXT_FALLBACK_SIZE_PX = 12;

/** STYLE.line_style 的四种线型 → 虚线图案（CSS 像素，与缩放无关，7.1 的线宽口径） */
export const LINE_DASH: readonly (readonly number[] | null)[] = [null, [8, 5], [2, 3], [10, 4, 2, 4]];

/** 内部填充：`fill_color` 全透明时按描边色取这个不透明度，否则「填充内部」画出来是一片空白 */
export const INTERIOR_FILL_ALPHA = 0.18;

/** 求值失败的对象（3.3 冻结的上一帧几何）：降到低不透明度，让「这是旧结果」一眼可辨 */
export const INVALID_ALPHA = 0.4;

/** 网格与坐标轴（4.4「低对比度，不要抢主体」） */
export const GRID_LINE_PX = 1;
export const AXIS_LINE_PX = 1.5;
export const GRID_LABEL_FONT_PX = 11;

/** 网格密度下限与线数上限（7.3 的性能要求）：每格少于 2px 就成了噪点，线数过万就拖慢帧 */
export const GRID_MIN_STEP_PX = 2;
export const GRID_MAX_LINES = 2000;
/** 极坐标网格的径向线：每 30° 一条（12 条），与角度刻度默认密度一致 */
export const POLAR_SPOKE_COUNT = 12;

/** 坐标轴：箭头 + 刻度短线 + 数字与轴之间的间隙（CSS 像素） */
export const AXIS_TICK_PX = 4;
export const AXIS_LABEL_GAP_PX = 3;
export const AXIS_UNIT_LABEL_GAP_PX = 8;
/** 刻度间隔低于这个像素数就不标数字（标了也挤成一团），低于 `GRID_MIN_STEP_PX` 连刻度线都不画 */
export const AXIS_NUMBER_MIN_STEP_PX = 24;

/** 视口外的对象不画：留一点边距以免贴着边缘的对象被整块切掉 */
export const CULL_MARGIN_PX = 64;

/** 描边最细一档。`line_width` 是文件里来的数，为 0 时不能真的画 0 宽（那样对象就消失了） */
export const HAIRLINE_PX = 1;

/** 选中光晕的不透明度：高亮要盖在主体上，但不能盖到看不见主体 */
export const SELECTION_GLOW_ALPHA = 0.55;

/** 文本对象的高亮框：在排版盒四周各加这么多像素 */
export const HIGHLIGHT_BOX_PAD_PX = 2;

/** 「叉」形点样式的半对角线 = 点半径 × 这个比例 */
export const POINT_CROSS_RATIO = 0.75;

/** 吸附指示（4.3）：十字标记的半径 */
export const SNAP_MARK_PX = 5;

/** 框选橡皮筋的填充透明度（2.12「含交叉框选」：两种框要靠颜色分开，填充只是让范围可读） */
export const BOX_FILL_ALPHA = 0.12;
/** 交叉框的虚线样式：与包含框的区分不能只靠色相 */
export const BOX_CROSS_DASH: readonly number[] = [7, 3];

/** 箭头（向量、射线方向指示）的头部尺寸，以像素计以免缩放时变形 */
export const ARROW_HEAD_LEN_PX = 11;
export const ARROW_HEAD_HALF_ANGLE = Math.PI / 7;

/** 文本度量的排版余量：行高 = 字号 × 这个倍数（自研排版唯一的行距来源） */
export const LINE_HEIGHT_RATIO = 1.35;

/** 下划线（`font_flags` bit2）：Canvas 没有 underline 属性，只能按字号比例自己画一条 */
export const UNDERLINE_OFFSET_RATIO = 0.15;
export const UNDERLINE_WIDTH_RATIO = 0.07;

/**
 * 字体盒上下部的兜底比例：只在度量函数拿不到 `fontBoundingBox*` 时用（见 `canvas2d.ts`）。
 * 与 `test/render` 的度量桩同值，于是测试里的行盒与真实浏览器里「退化到兜底」的那条路径是同一套数。
 */
export const TEXT_ASCENT_RATIO = 0.8;
export const TEXT_DESCENT_RATIO = 0.2;

/** 度量文本默认等宽（4.4「度量文本默认使用等宽字体，数字对齐」） */
export const MEASURE_FONT = '"DejaVu Sans Mono", "Liberation Mono", monospace';

/* ------------------------------------------------------------------ 参数滑块（2.5） */

/**
 * 滑块轨道长度（CSS 像素）。**不随缩放走**，与 `POINT_HIT_MIN_PX` 同一口径：
 * 「拖得动」是手指的事而不是几何的事，缩到 20% 就把滑块变成一条点不着的线，
 * 2.5 的「可拖动滑块改变数值」只对放大着的人成立了。
 */
export const SLIDER_TRACK_PX = 120;
/** 轨道线宽 */
export const SLIDER_TRACK_H_PX = 3;
/** 机头半径（实心圆，跟着求值后的值走） */
export const SLIDER_THUMB_PX = 6;
/** 文本行底到轨道顶的间隙 */
export const SLIDER_GAP_PX = 5;
/** 命中框在轨道四周再余出一圈：机头只有 6px 半径，指尖要的比这多 */
export const SLIDER_HIT_PAD_PX = 4;
/** 轨道两端刻度线的高度（区间端点要看得见，否则不知道能拖到哪儿） */
export const SLIDER_TICK_PX = 8;

/**
 * 色觉障碍友好的默认调色板（4.4），Okabe–Ito 一套。
 * 「默认配色需保证在同一页面内可区分」的实现方式：新建对象按此顺序取色，
 * 而不是随机取色——随机色两个人各自看着都差不多，但随机色会在同一页面里撞车。
 * RGBA u32 与 STYLE 同一种表示，于是调色板可以直接写进文件，不需要第二条颜色通道。
 */
export const DEFAULT_PALETTE: readonly number[] = [
  0x0072b2ff, // 蓝
  0xd55e00ff, // 朱
  0x009e73ff, // 绿
  0xcc79a7ff, // 紫
  0xe69f00ff, // 橙
  0x56b4e9ff, // 天蓝
  0xf0e442ff, // 黄
  0x000000ff // 黑（与 8.4 的默认描边同值，排在最后作兜底）
];

/** 界面配色（画布之外一律走这里，DOM 样式表引用同名 CSS 变量） */
export const UI = {
  canvasBg: '#ffffff',
  gridLine: '#dcdfe3',
  gridLineMajor: '#c2c7ce',
  axis: '#8a929c',
  axisLabel: '#5b636e',
  hover: '#1f6feb',
  selection: '#e11d48',
  preview: '#0969da',
  /** 框选：包含框蓝实线，交叉框绿虚线（2.12）。虚线是第二信道，色觉障碍下也分得开 */
  boxSelect: '#1f6feb',
  boxCross: '#118f3a',
  snapMark: '#118f3a',
  locusCurve: '#3b3b6b',
  iterationTint: '#7a5cc0',
  invalidFill: '#f6c6c2',
  text: '#111111',
  panelBg: '#f7f8fa',
  panelBorder: '#d0d4da'
} as const;

/**
 * u32 RGBA（8.4 / 8.6 的颜色表示）→ CSS 颜色串。
 * alpha 为 0 时写 `rgba(...)`，为 255 时写 `#rrggbb`——后者是给人看的调试输出更短，
 * Canvas2D 对两种写法完全等价。坏值（NaN、负数、超过 u32）退到 `UI.text`，
 * 因为颜色串进了 `ctx.strokeStyle` 就是静默失败（保持上一次的颜色），比画错更难查。
 */
export function rgbaToCss(rgba: number): string {
  if (!Number.isFinite(rgba)) return UI.text;
  const u = Math.trunc(rgba) >>> 0;
  const r = (u >>> 24) & 0xff;
  const g = (u >>> 16) & 0xff;
  const b = (u >>> 8) & 0xff;
  const a = (u & 0xff) / 255;
  if (a >= 1) return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  if (a <= 0) return '#00000000';
  return `rgba(${r}, ${g}, ${b}, ${Math.round(a * 1000) / 1000})`;
}

function hex2(v: number): string {
  return v.toString(16).padStart(2, '0');
}

/** CSS 颜色串 → u32 RGBA（属性面板里的颜色选择器写回 STYLE 用） */
export function cssToRgba(css: string): number {
  const s = css.trim();
  if (s.startsWith('#')) {
    const digits = s.slice(1);
    if (digits.length === 3 || digits.length === 4) {
      const r = parseInt(digits[0]! + digits[0]!, 16);
      const g = parseInt(digits[1]! + digits[1]!, 16);
      const b = parseInt(digits[2]! + digits[2]!, 16);
      const a = digits.length === 4 ? parseInt(digits[3]! + digits[3]!, 16) : 255;
      return ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
    }
    if (digits.length === 6 || digits.length === 8) {
      const r = parseInt(digits.slice(0, 2), 16);
      const g = parseInt(digits.slice(2, 4), 16);
      const b = parseInt(digits.slice(4, 6), 16);
      const a = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) : 255;
      return ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
    }
  }
  const m = /^rgba?\(([^)]*)\)$/i.exec(s);
  if (m !== null) {
    const parts = m[1]!.split(/[,/\s]+/).filter((p) => p.length > 0);
    if (parts.length >= 3) {
      const r = clampByte(parts[0]!);
      const g = clampByte(parts[1]!);
      const b = clampByte(parts[2]!);
      const a = parts.length >= 4 ? alphaByte(parts[3]!) : 255;
      return ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
    }
  }
  return 0x000000ff;
}

/** 分量：0..255 或百分数。`×255/100` 而不是 `×2.55`——后者在 50% 上给出 127.49999999999999，取整少一格 */
function clampByte(s: string): number {
  const raw = s.endsWith('%') ? (parseFloat(s) * 255) / 100 : parseFloat(s);
  if (!Number.isFinite(raw)) return 0;
  return Math.round(Math.min(255, Math.max(0, raw)));
}

/** alpha 既接受 0..1 也接受百分数；坏值当「不透明」，因为颜色选择器给不出半个 alpha */
function alphaByte(s: string): number {
  const raw = s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s);
  return Number.isFinite(raw) ? Math.round(clamp01(raw) * 255) : 255;
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}
