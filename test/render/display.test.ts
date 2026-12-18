/**
 * 显示列表的单元测试（内部规范 第 9 节 #48）。
 *
 * 没有 Canvas、没有 DOM：本层的全部职责是「把场景状态翻译成屏幕指令」，
 * 所以断言都落在指令的坐标、像素口径、图层顺序上。后端翻译得对不对是 M4-D 的录制测试要管的事。
 *
 * 视口取 `origin = (-10, 7.5)`、`scale = 40`，可见世界范围是 x∈[-10,10]、y∈[-7.5,7.5]，
 * 于是测试里常用的 (1,1) 与 (3,3) 都在屏内——裁掉视口外对象是 7.3 要求的行为，
 * 拿一个在视口外的点做断言只会得到「什么都没画」的假失败。
 */

import { describe, expect, it } from 'vitest';
import type { Geometry, PointGeom } from '../../src/core/geometry/geometry';
import type { Vec2 } from '../../src/core/geometry/vec2';
import { ObjType } from '../../src/core/objects/types';
import {
  EMPTY_STYLE,
  LAYER_ORDER,
  boundsOf,
  buildDisplayList,
  hitRectOf,
  sliderOf,
  sliderValueAt,
  textRectOf,
  clipLineToBox,
  formatTick,
  sameDisplayFrame,
  unitSuffixFor,
  type AxesConfig,
  type DisplayInput,
  type DisplayStyle,
  type DrawItem,
  type DrawLayer,
  type DrawOp,
  type GridConfig,
  type PathSeg
} from '../../src/render/display';
import { TextCache, fontCss, type GlyphBox } from '../../src/render/text';
import { CULL_MARGIN_PX, DEFAULT_PALETTE, GRID_MIN_STEP_PX, LINE_DASH, MEASURE_FONT, SLIDER_TRACK_PX, UI, rgbaToCss } from '../../src/render/theme';
import { makeViewport, worldToScreen, type Viewport } from '../../src/render/viewport';

/** 度量桩：等宽 0.6 em、基线在 0.8 em 处。真实排版在后端，本层只关心「量了几次、结果有没有被复用」 */
function stubText(dpr = 1): { cache: TextCache; calls: string[] } {
  const calls: string[] = [];
  const measurer = (content: string, _font: string, sizePx: number): GlyphBox => {
    calls.push(content);
    return { widthPx: content.length * sizePx * 0.6, ascentPx: sizePx * 0.8, descentPx: sizePx * 0.2 };
  };
  return { cache: new TextCache(measurer, dpr), calls };
}

function style(over: Partial<DisplayStyle> = {}): DisplayStyle {
  return { ...EMPTY_STYLE, ...over };
}

function item(id: number, geometry: Geometry | null, type = ObjType.FREE_POINT, over: Partial<DisplayStyle> = {}): DrawItem {
  return { id, type, geometry, state: 'valid', style: style(over), label: '', unitOverride: '' };
}

const VP: Viewport = makeViewport({ x: -10, y: 7.5 }, 40, { width: 800, height: 600 });
/** 让某个世界点落在视口正中，用于「显示尺寸不随缩放变」的对照 */
function centeredAround(p: Vec2, scale: number): Viewport {
  return makeViewport({ x: p.x - 400 / scale, y: p.y + 300 / scale }, scale, { width: 800, height: 600 });
}

function frame(items: readonly DrawItem[], over: Partial<DisplayInput> = {}): DrawOp[] {
  return buildDisplayList({
    vp: VP,
    items,
    text: stubText().cache,
    docs: { lengthUnit: 'cm', defaultFont: 'sans-serif' },
    bgColor: 0xffffffff,
    grid: null,
    axes: null,
    selection: null,
    hoverId: null,
    preview: null,
    ...over
  });
}

type ShapeOp = Extract<DrawOp, { op: 'fill' | 'stroke' }>;
type TextOp = Extract<DrawOp, { op: 'text' }>;

function shapes(ops: readonly DrawOp[], layer: DrawLayer): ShapeOp[] {
  return ops.filter((o): o is ShapeOp => o.layer === layer && o.op !== 'text');
}

function texts(ops: readonly DrawOp[], layer: DrawLayer): TextOp[] {
  return ops.filter((o): o is TextOp => o.layer === layer && o.op === 'text');
}

function strokeOn(ops: readonly DrawOp[], layer: DrawLayer): Extract<DrawOp, { op: 'stroke' }> {
  for (const o of ops) if (o.layer === layer && o.op === 'stroke') return o;
  throw new Error(`第 ${layer} 层没有 stroke 指令`);
}

function moves(op: ShapeOp): number {
  return op.path.filter((s: PathSeg) => s.kind === 'move').length;
}

/** 屏幕坐标断言用：`-0` 与 `+0` 在 `toEqual` 下不等价，而负零在这里没有几何含义 */
function closeToScreen(actual: Vec2, expected: Vec2): void {
  expect(actual.x).toBeCloseTo(expected.x, 9);
  expect(actual.y).toBeCloseTo(expected.y, 9);
}

const P: Vec2 = { x: 1, y: 1 };
const Q: Vec2 = { x: 3, y: 3 };

describe('显示列表：图层序（7.2）', () => {
  it('默认层级自底向上完整列出，高亮与预览在最上', () => {
    expect(LAYER_ORDER).toEqual([
      'background',
      'grid',
      'axes',
      'image',
      'interior',
      'locus',
      'line',
      'circleArc',
      'point',
      'label',
      'measure',
      'button',
      'selection',
      'hover',
      'preview'
    ]);
  });

  it('一个混合场景里，各层的出现顺序与 LAYER_ORDER 一致', () => {
    const ops = frame(
      [
        item(1, { kind: 'point', p: P } as PointGeom),
        item(2, { kind: 'segment', a: P, b: Q }, ObjType.SEGMENT),
        item(3, { kind: 'circle', center: P, r: 2 }, ObjType.CIRCLE_CP),
        item(4, { kind: 'polygon', pts: [P, Q, { x: 1, y: 3 }], closed: true }, ObjType.POLYGON_INTERIOR),
        item(5, { kind: 'locus', curves: [[P, Q]] }, ObjType.LOCUS),
        item(6, { kind: 'measure', values: [2], text: '2.00', anchor: P }, ObjType.MEASURE_LENGTH)
      ],
      {
        grid: { mode: 'square', spacing: 1 },
        axes: { origin: { x: 0, y: 0 }, unit: 1 },
        selection: { ids: [2], showHandles: true },
        hoverId: 3,
        preview: { items: [item(9, { kind: 'segment', a: P, b: Q }, ObjType.SEGMENT)], snapMarkPx: null, boxPx: null }
      }
    );
    const seen: DrawLayer[] = [];
    for (const op of ops) if (seen[seen.length - 1] !== op.layer) seen.push(op.layer);
    const rank = seen.map((l) => LAYER_ORDER.indexOf(l));
    expect(rank.every((v, i) => i === 0 || v > rank[i - 1]!)).toBe(true);
    expect(seen).toEqual(expect.arrayContaining(['background', 'grid', 'axes', 'interior', 'locus', 'line', 'circleArc', 'point', 'measure', 'selection', 'hover', 'preview']));
  });

  it('同层内按 z_order 再按 id 排', () => {
    const ops = frame([item(1, { kind: 'point', p: P } as PointGeom), item(2, { kind: 'point', p: Q } as PointGeom, ObjType.FREE_POINT, { zOrder: -5 })]);
    const xs = shapes(ops, 'point').map((o) => (o.path[0] as { x: number }).x);
    // 点的起笔在圆心的右侧一个半径处，所以比圆心 x 多 pointSizePx
    expect(xs).toEqual([worldToScreen(VP, Q).x + 3, worldToScreen(VP, P).x + 3]);
  });
});

describe('显示列表：对象到指令', () => {
  it('背景总是第一道指令，颜色取 VIEW.bg_color', () => {
    const ops = frame([], { bgColor: 0x001122ff });
    expect(ops[0]).toMatchObject({ op: 'fill', layer: 'background', colorCss: '#001122' });
  });

  it('隐藏对象与没有几何的对象一条指令都不产生', () => {
    const ops = frame([item(1, { kind: 'point', p: P } as PointGeom, ObjType.FREE_POINT, { visible: false }), item(2, null)]);
    expect(ops.length).toBe(1);
    expect(ops[0]!.layer).toBe('background');
  });

  it('点半径与线宽都是屏幕像素：缩放 4 倍后显示尺寸不变（7.1 / 裁决 #48）', () => {
    const widthAt = (scale: number): number => {
      const ops = frame([item(1, { kind: 'segment', a: P, b: Q }, ObjType.SEGMENT, { lineWidthPx: 2 })], { vp: centeredAround(P, scale) });
      return strokeOn(ops, 'line').style.widthPx;
    };
    expect(widthAt(40)).toBe(2);
    expect(widthAt(160)).toBe(2);
    const pointRadiusAt = (scale: number): number => {
      const ops = frame([item(1, { kind: 'point', p: P } as PointGeom, ObjType.FREE_POINT, { pointSizePx: 3 })], { vp: centeredAround(P, scale) });
      return (shapes(ops, 'point')[0]!.path[1] as { r: number }).r;
    };
    expect(pointRadiusAt(40)).toBe(3);
    expect(pointRadiusAt(160)).toBe(3);
  });

  it('线型映射到虚线图案', () => {
    const ops = frame([item(1, { kind: 'segment', a: P, b: Q }, ObjType.SEGMENT, { lineWidthPx: 2, lineStyle: 'dashed' })]);
    const stroke = strokeOn(ops, 'line');
    expect(stroke.style.widthPx).toBe(2);
    expect(stroke.style.dash).toEqual(LINE_DASH[1]);
  });

  it('直线与射线延伸到视口外，线段不延伸（3.4 的无限性是几何事实）', () => {
    const a: Vec2 = { x: 1, y: 1 };
    const b: Vec2 = { x: 2, y: 1 };
    const ends = (type: ObjType): [number, number] => {
      const kind = type === ObjType.LINE ? 'line' : type === ObjType.RAY ? 'ray' : 'segment';
      const ops = frame([item(1, { kind, a, b } as Geometry, type)]);
      const stroke = shapes(ops, 'line')[0]!;
      return [(stroke.path[0] as { x: number }).x, (stroke.path[1] as { x: number }).x];
    };
    expect(ends(ObjType.SEGMENT)).toEqual([worldToScreen(VP, a).x, worldToScreen(VP, b).x]);
    const line = ends(ObjType.LINE);
    expect(line[0]).toBeLessThan(0);
    expect(line[1]).toBeGreaterThan(VP.size.width);
    const ray = ends(ObjType.RAY);
    expect(ray[0]).toBe(worldToScreen(VP, a).x);
    expect(ray[1]).toBeGreaterThan(VP.size.width);
  });

  it('两端重合的退化线没有方向可延，交回原端点而不是 NaN', () => {
    const ops = frame([item(1, { kind: 'line', a: P, b: P } as Geometry, ObjType.LINE)]);
    const stroke = shapes(ops, 'line')[0]!;
    expect(stroke.path.every((s) => s.kind !== 'line' || Number.isFinite(s.x))).toBe(true);
    expect(stroke.path.length).toBe(2);
  });

  it('向量带箭头，射线不带', () => {
    const vector = frame([item(1, { kind: 'vector', a: P, b: Q }, ObjType.VECTOR)]);
    expect(vector.some((o) => o.layer === 'line' && o.op === 'fill')).toBe(true);
    const ray = frame([item(1, { kind: 'ray', a: P, b: Q }, ObjType.RAY)]);
    expect(ray.some((o) => o.layer === 'line' && o.op === 'fill')).toBe(false);
  });

  it('圆弧：屏幕角取负、扫向取反，半径按像素', () => {
    const ops = frame([item(1, { kind: 'arc', center: P, r: 2, a0: 0.2, a1: Math.PI / 2 } as Geometry, ObjType.ARC_ON_CIRCLE)]);
    const arc = shapes(ops, 'circleArc')[0]!.path.find((s) => s.kind === 'arc')!;
    expect(arc).toMatchObject({ a0: -0.2, a1: -Math.PI / 2, ccw: true, r: 80 });
    expect(shapes(ops, 'circleArc')[0]!.path[0]!.kind).toBe('move');
  });

  it('整圆弧降级成一个圆：只有一段弧，且以 move 起头', () => {
    const ops = frame([item(1, { kind: 'arc', center: P, r: 2, a0: 0, a1: 2 * Math.PI } as Geometry, ObjType.ARC_ON_CIRCLE)]);
    const stroke = shapes(ops, 'circleArc')[0]!;
    expect(stroke.path.filter((s) => s.kind === 'arc').length).toBe(1);
    expect(stroke.path[0]!.kind).toBe('move');
  });

  it('内部对象是淡填充 + 边界：默认 fill_color 全透明也画得出来', () => {
    const ops = frame([item(1, { kind: 'polygon', pts: [P, Q, { x: 1, y: 3 }], closed: true }, ObjType.POLYGON_INTERIOR)]);
    const fill = shapes(ops, 'interior').find((o) => o.op === 'fill')!;
    expect(shapes(ops, 'interior').find((o) => o.op === 'stroke')).toBeDefined();
    if (fill.op !== 'fill') throw new Error('expected fill');
    expect(fill.colorCss).toBe(rgbaToCss(EMPTY_STYLE.strokeColor));
    expect(fill.alpha).toBeLessThan(1);
    expect(moves(fill)).toBe(1);
  });

  it('给了 fill_color 就用用户的颜色（含 alpha 走颜色串，globalAlpha 保持 1）', () => {
    const ops = frame([item(1, { kind: 'circle', center: P, r: 1 }, ObjType.CIRCLE_INTERIOR, { fillColor: 0x00ff0080 })]);
    const fill = shapes(ops, 'interior').find((o) => o.op === 'fill')!;
    if (fill.op !== 'fill') throw new Error('expected fill');
    expect(fill.colorCss).toContain('rgba(');
    expect(fill.alpha).toBe(1);
  });

  it('扇形内部从圆心起笔并闭合，普通弧不闭合', () => {
    const arc: Geometry = { kind: 'arc', center: P, r: 2, a0: 0, a1: Math.PI / 2 };
    const sector = frame([item(1, arc, ObjType.SECTOR_INTERIOR)]);
    const fill = shapes(sector, 'interior').find((o) => o.op === 'fill')!;
    expect(fill.path[0]!.kind).toBe('move');
    closeToScreen(fill.path[0] as { x: number; y: number }, worldToScreen(VP, P));
    expect(fill.path[fill.path.length - 1]!.kind).toBe('close');
    const plain = shapes(frame([item(1, arc, ObjType.ARC_3P)]), 'circleArc')[0]!;
    expect(plain.path.some((s) => s.kind === 'close')).toBe(false);
  });

  it('弓形内部从弧起点起笔，用弦闭合而不是从圆心画两条半径', () => {
    const bow: Geometry = { kind: 'arc', center: P, r: 2, a0: 0, a1: Math.PI / 2, bow: true };
    const ops = frame([item(1, bow, ObjType.BOW_INTERIOR)]);
    const fill = shapes(ops, 'interior').find((o) => o.op === 'fill')!;
    expect(fill.path[0]!.kind).toBe('move');
    // 起点是弧起点 (center + r, 0°)，不是圆心 P
    closeToScreen(fill.path[0] as { x: number; y: number }, worldToScreen(VP, { x: P.x + 2, y: P.y }));
    expect(fill.path.some((s) => s.kind === 'line')).toBe(true); // 弦
    expect(fill.path[fill.path.length - 1]!.kind).toBe('close');
    const stroke = shapes(ops, 'interior').find((o) => o.op === 'stroke')!;
    expect(stroke.path.some((s) => s.kind === 'line')).toBe(true); // 边界也画弦
  });

  it('普通多边形只在真给了填充色时才填充', () => {
    const pts = [P, Q, { x: 1, y: 3 }];
    expect(shapes(frame([item(1, { kind: 'polygon', pts, closed: true } as Geometry, ObjType.POLYGON)]), 'line').some((o) => o.op === 'fill')).toBe(false);
    const filled = frame([item(1, { kind: 'polygon', pts, closed: true } as Geometry, ObjType.POLYGON, { fillColor: 0x00ff00ff })]);
    expect(shapes(filled, 'line').some((o) => o.op === 'fill')).toBe(true);
  });

  it('未闭合多边形不填充，即使给了填充色', () => {
    const ops = frame([item(1, { kind: 'polygon', pts: [P, Q, { x: 1, y: 3 }], closed: false } as Geometry, ObjType.POLYGON, { fillColor: 0x00ff00ff })]);
    expect(shapes(ops, 'line').some((o) => o.op === 'fill')).toBe(false);
  });

  it('轨迹每条曲线一个子路径，各自带 move 起头', () => {
    const ops = frame([item(1, { kind: 'locus', curves: [[P, Q], [{ x: 2, y: 2 }, { x: 3, y: 3 }]] }, ObjType.LOCUS)]);
    expect(moves(shapes(ops, 'locus')[0]!)).toBe(2);
  });

  it('迭代按层从默认调色板取色（2.7 的自动分级着色）', () => {
    const geometry: Geometry = {
      kind: 'iteration',
      levels: [
        [{ kind: 'point', p: P }],
        [{ kind: 'segment', a: P, b: Q }],
        [{ kind: 'segment', a: Q, b: { x: 5, y: 5 } }]
      ]
    };
    const ops = frame([item(1, geometry, ObjType.ITERATION)]);
    // 图层序优先于层级序：第 0 层是点，仍然排在 line 之后（7.2 的结构保证）
    const colorOf = (layer: DrawLayer): string[] =>
      shapes(ops, layer).map((o) => (o.op === 'stroke' ? o.style.colorCss : o.colorCss));
    expect(colorOf('line')).toEqual([1, 2].map((i) => rgbaToCss(DEFAULT_PALETTE[i]!)));
    expect(colorOf('point')).toEqual([rgbaToCss(DEFAULT_PALETTE[0]!)]);
  });

  it('冻结几何的 invalid / stale 对象降到低不透明度（3.3 的显示降级）', () => {
    const seg = (state: 'valid' | 'invalid' | 'stale'): DrawItem => ({ ...item(1, { kind: 'segment', a: P, b: Q }, ObjType.SEGMENT), state });
    const alphaOf = (s: 'valid' | 'invalid' | 'stale'): number => strokeOn(frame([seg(s)]), 'line').style.alpha;
    expect(alphaOf('valid')).toBe(1);
    expect(alphaOf('invalid')).toBeLessThan(1);
    expect(alphaOf('stale')).toBe(alphaOf('invalid'));
  });

  it('视口外的对象被裁掉，落在边距内的不裁（7.3）', () => {
    const far = item(1, { kind: 'point', p: { x: 500, y: 500 } } as PointGeom);
    const insideMargin = item(2, { kind: 'point', p: { x: 10 + 1, y: 0 } } as PointGeom);
    const outsideMargin = item(3, { kind: 'point', p: { x: 10 + CULL_MARGIN_PX / VP.scale + 1, y: 0 } } as PointGeom);
    expect(shapes(frame([far, insideMargin, outsideMargin]), 'point').length).toBe(1);
  });

  it('包围盒：点是自己、圆带半径、弧含落在扫角里的极角', () => {
    expect(boundsOf({ kind: 'point', p: P } as PointGeom)).toEqual({ minX: P.x, minY: P.y, maxX: P.x, maxY: P.y });
    expect(boundsOf({ kind: 'circle', center: P, r: 3 } as Geometry)).toEqual({ minX: -2, minY: -2, maxX: 4, maxY: 4 });
    const box = boundsOf({ kind: 'arc', center: { x: 0, y: 0 }, r: 2, a0: 0, a1: Math.PI / 2 } as Geometry)!;
    expect(box.minX).toBeCloseTo(0, 12);
    expect(box.minY).toBeCloseTo(0, 12);
    expect(box.maxX).toBeCloseTo(2, 12);
    expect(box.maxY).toBeCloseTo(2, 12);
    const tiny = boundsOf({ kind: 'arc', center: { x: 0, y: 0 }, r: 2, a0: 0.2, a1: 0.4 } as Geometry)!;
    expect(tiny.maxY).toBeLessThan(1);
    expect(tiny.maxX).toBeCloseTo(2 * Math.cos(0.2), 12);
  });

  it('坏 f32 样式退到兜底值而不是让对象消失（8.4 不做越界校验）', () => {
    const ops = frame([item(1, { kind: 'point', p: P } as PointGeom, ObjType.FREE_POINT, { pointSizePx: Number.NaN, lineWidthPx: -2 })]);
    expect((shapes(ops, 'point')[0]!.path[1] as { r: number }).r).toBeGreaterThan(0);
  });
});

describe('显示列表：文本', () => {
  const measure = (text: string, type: ObjType, unitOverride = ''): DrawItem => ({
    ...item(1, { kind: 'measure', values: [3], text, anchor: P } as Geometry, type, { fontSizePx: 12 }),
    unitOverride
  });

  it('长度加单位、面积加平方单位、坐标与角度不加（裁决 #13）', () => {
    const ops = frame([
      measure('3.00', ObjType.MEASURE_LENGTH),
      measure('4.00', ObjType.MEASURE_AREA),
      measure('(1, 2)', ObjType.MEASURE_COORD),
      measure('60.00', ObjType.MEASURE_ANGLE)
    ]);
    expect(texts(ops, 'measure').map((o) => o.layout.content)).toEqual(['3.00cm', '4.00cm²', '(1, 2)', '60.00']);
  });

  it('px 口径与无单位口径都走 DOCS.default_unit', () => {
    const mk = (lengthUnit: 'cm' | 'px' | 'none'): string => {
      const ops = frame([measure('2.50', ObjType.MEASURE_PERIMETER)], { docs: { lengthUnit, defaultFont: 'sans-serif' } });
      return texts(ops, 'measure')[0]!.layout.content;
    };
    expect(mk('px')).toBe('2.50px');
    expect(mk('none')).toBe('2.50');
  });

  it('unit_override 非空就原样用；面积在其后补平方', () => {
    const docs = { lengthUnit: 'cm' as const, defaultFont: '' };
    expect(unitSuffixFor(ObjType.MEASURE_LENGTH, docs, 'mm')).toBe('mm');
    expect(unitSuffixFor(ObjType.MEASURE_AREA, { lengthUnit: 'none', defaultFont: '' }, 'mm')).toBe('mm²');
    expect(unitSuffixFor(ObjType.MEASURE_LENGTH, docs, '')).toBe('cm');
    expect(unitSuffixFor(ObjType.MEASURE_SLOPE, docs, 'cm')).toBe('');
    expect(unitSuffixFor(ObjType.CALCULATION, docs, 'cm')).toBe('');
  });

  it('度量文本用等宽字体，自动标签用页面默认字体（4.4）', () => {
    const ops = frame([
      measure('1.00', ObjType.MEASURE_DISTANCE),
      { ...item(2, { kind: 'point', p: Q } as PointGeom), label: 'A', style: style({ labelVisible: true, fontName: '' }) }
    ]);
    expect(texts(ops, 'measure')[0]!.layout.font).toContain(MEASURE_FONT.split(',')[0]!.trim());
    expect(texts(ops, 'label')[0]!.layout.font).toContain('sans-serif');
  });

  it('标签落在锚点 + label_offset（屏幕像素，y 向下为正）', () => {
    const ops = frame([{ ...item(1, { kind: 'point', p: P } as PointGeom), label: 'A', style: style({ labelVisible: true, labelOffsetPx: { x: 6, y: -6 } }) }]);
    const text = texts(ops, 'label')[0]!;
    closeToScreen({ x: text.x, y: text.y }, { x: worldToScreen(VP, P).x + 6, y: worldToScreen(VP, P).y - 6 });
  });

  it('度量与文本对象不再追加自动标签——文本就是它们的几何', () => {
    const ops = frame([{ ...measure('1.00', ObjType.MEASURE_LENGTH), label: 'M1', style: style({ ...EMPTY_STYLE, labelVisible: true }) }]);
    expect(texts(ops, 'label').length).toBe(0);
    expect(texts(ops, 'measure').length).toBe(1);
  });

  it('下划线自己画成一条 stroke，因为 Canvas 没有 underline 属性', () => {
    const ops = frame([item(1, { kind: 'text', anchor: P, text: 'abc' } as Geometry, ObjType.TEXT, { underline: true, fontSizePx: 12 })]);
    expect(ops.filter((o) => o.layer === 'label').map((o) => o.op)).toEqual(['text', 'stroke']);
  });

  it('空内容不产生文本指令', () => {
    expect(texts(frame([item(1, { kind: 'text', anchor: P, text: '' } as Geometry, ObjType.TEXT)]), 'label').length).toBe(0);
  });

  it('标签锚点按类型贴着主体：线段在中点、圆在顶点、弧在中间', () => {
    const label = (g: Geometry, type: ObjType): Vec2 => {
      const ops = frame([{ ...item(1, g, type), label: 'L', style: style({ labelVisible: true, labelOffsetPx: { x: 0, y: 0 } }) }]);
      const t = texts(ops, 'label')[0]!;
      return { x: t.x, y: t.y };
    };
    closeToScreen(label({ kind: 'segment', a: { x: 0, y: 0 }, b: { x: 2, y: 0 } } as Geometry, ObjType.SEGMENT), worldToScreen(VP, { x: 1, y: 0 }));
    closeToScreen(label({ kind: 'circle', center: { x: 0, y: 0 }, r: 1 } as Geometry, ObjType.CIRCLE_CR), worldToScreen(VP, { x: 0, y: 1 }));
    closeToScreen(label({ kind: 'arc', center: { x: 0, y: 0 }, r: 1, a0: 0, a1: Math.PI } as Geometry, ObjType.ARC_3P), worldToScreen(VP, { x: 0, y: 1 }));
  });
});

describe('显示列表：网格与坐标系', () => {
  const ORIGIN_VIEW = makeViewport({ x: -4, y: 12 }, 40, { width: 800, height: 600 });

  it('网格密到阈值以下就不画（7.3）', () => {
    const grid: GridConfig = { mode: 'square', spacing: 0.01 };
    expect(grid.spacing * VP.scale).toBeLessThan(GRID_MIN_STEP_PX);
    expect(frame([], { grid }).filter((o) => o.layer === 'grid').length).toBe(0);
  });

  it('方形网格是一条 stroke，两族线合成一条路径', () => {
    const stroke = shapes(frame([], { grid: { mode: 'square', spacing: 1 } }), 'grid')[0]!;
    expect(moves(stroke)).toBeGreaterThan(30);
    if (stroke.op !== 'stroke') throw new Error('expected stroke');
    expect(stroke.style.colorCss).toBe(UI.gridLine);
    expect(stroke.path.some((s) => s.kind === 'arc')).toBe(false);
  });

  it('三角网格的线比方形多（三族 vs 两族）', () => {
    const tri = shapes(frame([], { grid: { mode: 'triangular', spacing: 1 } }), 'grid')[0]!;
    const square = shapes(frame([], { grid: { mode: 'square', spacing: 1 } }), 'grid')[0]!;
    expect(moves(tri)).toBeGreaterThan(moves(square));
  });

  it('极坐标网格是同心圆加一圈辐条', () => {
    const stroke = shapes(frame([], { grid: { mode: 'polar', spacing: 1 }, vp: ORIGIN_VIEW }), 'grid')[0]!;
    const arcs = stroke.path.filter((s) => s.kind === 'arc');
    expect(arcs.length).toBeGreaterThan(5);
    // 每个圆的起笔都在其圆心的右侧一个半径处，辐条则是从圆心出发的直线
    expect(stroke.path.filter((s) => s.kind === 'line').length).toBeGreaterThan(0);
    const center = worldToScreen(ORIGIN_VIEW, { x: 0, y: 0 });
    expect((arcs[0] as { cx: number }).cx).toBeCloseTo(center.x, 9);
    expect((arcs[0] as { cy: number }).cy).toBeCloseTo(center.y, 9);
  });

  it('网格中心远在视口外时一条都画不出来（候选数被上限夹住，不会攒出几万条）', () => {
    expect(frame([], { grid: { mode: 'square', spacing: 1, origin: { x: 1e9, y: 1e9 } } }).filter((o) => o.layer === 'grid').length).toBe(0);
  });

  it('坐标轴：两条轴 + 两个箭头 + 刻度 + 数字', () => {
    const axes: AxesConfig = { origin: { x: 0, y: 0 }, unit: 1, xLabel: 'x', yLabel: 'y' };
    const ops = frame([], { axes, vp: ORIGIN_VIEW });
    expect(shapes(ops, 'axes').filter((o) => o.op === 'stroke').length).toBe(4);
    expect(shapes(ops, 'axes').filter((o) => o.op === 'fill').length).toBe(2);
    const numbers = texts(ops, 'axes').map((o) => o.layout.content);
    expect(numbers).toContain('x');
    expect(numbers).toContain('y');
    expect(numbers).toContain('1');
    expect(numbers).toContain('-1');
    expect(numbers).not.toContain('0');
  });

  it('刻度太密时收掉数字只留刻度线', () => {
    const ops = frame([], { axes: { origin: { x: 0, y: 0 }, unit: 0.02 }, vp: ORIGIN_VIEW });
    expect(texts(ops, 'axes').length).toBe(0);
    expect(shapes(ops, 'axes').filter((o) => o.op === 'stroke').length).toBeGreaterThan(0);
  });

  it('旋转过的坐标系照样画两条带箭头的轴，但轴不是水平/垂直的', () => {
    const rotated = frame([], { axes: { origin: { x: 0, y: 0 }, unit: 1, rotation: Math.PI / 4 }, vp: ORIGIN_VIEW });
    const strokes = shapes(rotated, 'axes').filter((o) => o.op === 'stroke');
    expect(strokes.length).toBeGreaterThanOrEqual(2);
    const first = strokes[0]!;
    if (first.op !== 'stroke') throw new Error('expected stroke');
    const [a, b] = [first.path[0] as { x: number; y: number }, first.path[1] as { x: number; y: number }];
    expect(a.x).not.toBeCloseTo(b.x, 6);
    expect(a.y).not.toBeCloseTo(b.y, 6);
    expect(texts(rotated, 'axes').length).toBeGreaterThan(0);
  });

  it('单位长度非法时退回 1，轴仍然画得出来', () => {
    const ops = frame([], { axes: { origin: { x: 0, y: 0 }, unit: Number.NaN }, vp: ORIGIN_VIEW });
    expect(shapes(ops, 'axes').filter((o) => o.op === 'fill').length).toBe(2);
  });

  it('formatTick 不带无意义的尾零，也不打印 NaN', () => {
    expect(formatTick(0.1 * 3)).toBe('0.3');
    expect(formatTick(2)).toBe('2');
    expect(formatTick(-0)).toBe('0');
    expect(formatTick(Number.NaN)).toBe('');
  });
});

describe('显示列表：高亮与预览', () => {
  const seg = item(1, { kind: 'segment', a: P, b: Q }, ObjType.SEGMENT, { lineWidthPx: 2 });

  it('选中高亮比主体更宽、颜色是选中色；控制方块实心加描边', () => {
    const ops = frame([seg], { selection: { ids: [1], showHandles: true } });
    const sel = shapes(ops, 'selection');
    const glow = sel.find((o) => o.op === 'stroke' && o.path.length === 2)!;
    if (glow.op !== 'stroke') throw new Error('expected stroke');
    expect(glow.style.colorCss).toBe(UI.selection);
    expect(glow.style.widthPx).toBeGreaterThan(2);
    expect(sel.filter((o) => o.op === 'fill').length).toBe(2);
  });

  it('只高亮被选中与被悬停的对象', () => {
    const ops = frame([seg, item(2, { kind: 'point', p: Q } as PointGeom)], { selection: { ids: [1], showHandles: false }, hoverId: 2 });
    expect(shapes(ops, 'selection').length).toBe(1);
    expect(shapes(ops, 'hover').length).toBe(1);
    expect(strokeOn(ops, 'hover').style.colorCss).toBe(UI.hover);
  });

  it('度量对象的高亮是排版盒外扩一圈', () => {
    const ops = frame([measureItem()], { selection: { ids: [1], showHandles: true } });
    const box = shapes(ops, 'selection')[0]!;
    expect(moves(box)).toBe(1);
    expect(box.path.length).toBe(5);
  });

  it('预览一律虚线半透明，吸附标记是十字', () => {
    const ops = frame([], { preview: { items: [seg], snapMarkPx: { x: 100, y: 100 }, boxPx: null } });
    const preview = shapes(ops, 'preview');
    expect(preview.length).toBe(2);
    const dashed = preview.find((o) => o.path.length === 2)!;
    if (dashed.op !== 'stroke') throw new Error('expected stroke');
    expect(dashed.style.dash).not.toBeNull();
    expect(dashed.style.alpha).toBeLessThan(1);
    const cross = preview.find((o) => o.path.length === 4)!;
    if (cross.op !== 'stroke') throw new Error('expected stroke');
    expect(cross.style.colorCss).toBe(UI.snapMark);
  });

  it('预览里的点画成空心虚线圈，不填死（还要看它底下的图）', () => {
    const ops = frame([], { preview: { items: [item(9, { kind: 'point', p: P } as PointGeom)], snapMarkPx: null, boxPx: null } });
    expect(shapes(ops, 'preview')[0]!.op).toBe('stroke');
  });
});

function measureItem(): DrawItem {
  return item(1, { kind: 'measure', values: [1], text: '1.00', anchor: P } as Geometry, ObjType.MEASURE_LENGTH, { fontSizePx: 12 });
}

describe('帧比较与裁剪', () => {
  it('同输入的两帧等价，挪动一个点就不等价（7.3 的变化检测）', () => {
    const same = frame([item(1, { kind: 'point', p: P } as PointGeom)]);
    const again = frame([item(1, { kind: 'point', p: P } as PointGeom)]);
    const moved = frame([item(1, { kind: 'point', p: Q } as PointGeom)]);
    expect(same).not.toBe(again);
    expect(sameDisplayFrame(same, again)).toBe(true);
    expect(sameDisplayFrame(same, moved)).toBe(false);
    expect(sameDisplayFrame(same, [])).toBe(false);
  });

  it('颜色或样式变一点就不等价', () => {
    const a = frame([item(1, { kind: 'point', p: P } as PointGeom)]);
    const b = frame([item(1, { kind: 'point', p: P } as PointGeom, ObjType.FREE_POINT, { strokeColor: 0xff0000ff })]);
    expect(sameDisplayFrame(a, b)).toBe(false);
  });

  it('clipLineToBox：穿过盒子、射线只留正方向、盒外无解、平行于轴也不炸', () => {
    const box = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    const v = (x: number, y: number): Vec2 => ({ x, y });
    expect(clipLineToBox(v(-5, 5), v(1, 0), box, -Infinity)).toEqual([v(0, 5), v(10, 5)]);
    expect(clipLineToBox(v(5, 5), v(1, 0), box, 0)![0]).toEqual(v(5, 5));
    expect(clipLineToBox(v(-5, 5), v(2, 0), box, -Infinity)![1]).toEqual(v(10, 5));
    expect(clipLineToBox(v(5, 20), v(1, 0), box, -Infinity)).toBeNull();
    expect(clipLineToBox(v(0, 0), v(1, 1), box, -Infinity)).toEqual([v(0, 0), v(10, 10)]);
  });
});

describe('文本排版缓存（7.3）', () => {
  const font = { family: 'sans-serif', sizePx: 12, bold: false, italic: false, underline: false };

  it('同一字符串只量一次，第二次命中缓存', () => {
    const { cache, calls } = stubText();
    cache.layout('AB', font);
    cache.layout('AB', font);
    expect(calls).toEqual(['AB']);
    expect(cache.size).toBe(1);
  });

  it('同一帧内重复出现的字符串共用缓存（网格数字与多个同值度量）', () => {
    const { cache, calls } = stubText();
    const ops = buildDisplayList({
      vp: VP,
      items: [
        { ...item(1, { kind: 'point', p: P } as PointGeom, ObjType.FREE_POINT, { labelVisible: true }), label: 'A' },
        { ...item(2, { kind: 'point', p: Q } as PointGeom, ObjType.FREE_POINT, { labelVisible: true }), label: 'A' }
      ],
      text: cache,
      docs: { lengthUnit: 'cm', defaultFont: 'sans-serif' },
      bgColor: 0xffffffff,
      grid: null,
      axes: null,
      selection: null,
      hoverId: null,
      preview: null
    });
    expect(texts(ops, 'label').length).toBe(2);
    expect(calls.length).toBe(1);
  });

  it('key 含字体与字号；DPR 变了整张作废', () => {
    const { cache, calls } = stubText(1);
    cache.layout('AB', font);
    cache.layout('AB', { ...font, sizePx: 13 });
    cache.layout('AB', { ...font, bold: true });
    expect(calls.length).toBe(3);
    cache.setDevicePixelRatio(2);
    expect(cache.size).toBe(0);
    expect(cache.devicePixelRatio).toBe(2);
    cache.layout('AB', font);
    expect(cache.size).toBe(1);
  });

  it('缓存有上限：长拖动不会无限攒条目', () => {
    const small = new TextCache((c, _f, s) => ({ widthPx: c.length * s, ascentPx: s, descentPx: 0 }), 1, 4);
    for (let i = 0; i < 20; i++) small.layout(`m${i}`, font);
    expect(small.size).toBe(4);
  });

  it('多行文本：宽度取最宽一行，行高按 theme 的比例，基线可算', () => {
    const { cache } = stubText();
    const layout = cache.layout('A\nBBBB', { ...font, sizePx: 10 });
    expect(layout.lines).toEqual(['A', 'BBBB']);
    expect(layout.widthPx).toBeCloseTo(4 * 10 * 0.6, 10);
    expect(layout.heightPx).toBeCloseTo(2 * 10 * 1.35, 10);
    expect(layout.ascentPx).toBeCloseTo(8, 10);
    expect(layout.lineWidths).toEqual([6, 24]);
  });

  it('fontCss 把粗斜体与字号排在一起，空值各自退回兜底', () => {
    expect(fontCss({ family: '', sizePx: 12, bold: true, italic: true, underline: false }, 'serif')).toBe('italic bold 12px serif');
    expect(fontCss({ family: 'Arial', sizePx: Number.NaN, bold: false, italic: false, underline: false }, '')).toBe('12px Arial');
    expect(fontCss({ family: '', sizePx: 12, bold: false, italic: false, underline: false }, '')).toContain('sans-serif');
  });
});

/* --------------------------------------------------------------- 参数滑块（2.5） */

const DOCS = { lengthUnit: 'cm' as const, defaultFont: 'sans-serif' };

describe('显示列表：参数滑块（2.5）', () => {
  /** 带区间的度量 = 参数对象在画布上的样子。区间由求值结果带出来，渲染层不去读 params */
  const param = (value: number, min = -10, max = 10): DrawItem =>
    item(1, { kind: 'measure', values: [value], text: value.toFixed(2), anchor: P, range: { min, max } } as Geometry, ObjType.PARAMETER, {
      fontSizePx: 12
    });
  /** 世界 (1,1) 在这个视口里的屏幕位置：轨道左端必须与文本左端对齐 */
  const at = worldToScreen(VP, P);
  const boxOf = (it: DrawItem) => {
    const box = sliderOf(it, VP, stubText().cache, DOCS);
    if (box === null) throw new Error('带区间的度量应当有滑块');
    return box;
  };

  it('轨道在文本行下面、与文本左端对齐，长度是屏幕定值（不随缩放变）', () => {
    const box = boxOf(param(0));
    expect(box.trackPx.x).toBe(at.x);
    expect(box.trackPx.width).toBe(SLIDER_TRACK_PX);
    expect(box.trackPx.y).toBeGreaterThan(at.y + 12);
  });

  it('机头停在求值后的值上：两端与正中三个位置算得出、也拖得到', () => {
    const box = boxOf(param(0));
    expect(box.thumbPx.x).toBeCloseTo(box.trackPx.x + SLIDER_TRACK_PX / 2, 9);
    expect(boxOf(param(-10)).thumbPx.x).toBeCloseTo(box.trackPx.x, 9);
    expect(boxOf(param(10)).thumbPx.x).toBeCloseTo(box.trackPx.x + SLIDER_TRACK_PX, 9);
    // 区间外的值（旧数据或改坏的 min/max）画在端点上，不画到轨道外面去
    expect(boxOf(param(999)).thumbPx.x).toBeCloseTo(box.trackPx.x + SLIDER_TRACK_PX, 9);
  });

  it('机头的圆心 y 在轨道中线上，画出来是「压在轨道上」而不是浮在上面', () => {
    const box = boxOf(param(1));
    expect(box.thumbPx.y).toBeCloseTo(box.trackPx.y + box.trackPx.height / 2, 9);
  });

  it('没有区间的度量不带滑块，画布上也就不会多出一条轨道', () => {
    const plain = item(1, { kind: 'measure', values: [3], text: '3.00', anchor: P } as Geometry, ObjType.MEASURE_LENGTH);
    expect(sliderOf(plain, VP, stubText().cache, DOCS)).toBeNull();
    expect(shapes(frame([plain]), 'measure').length).toBe(0);
    expect(sliderOf(param(0), VP, stubText().cache, DOCS)).not.toBeNull();
    expect(shapes(frame([param(0)]), 'measure').length).toBe(2); // 轨道 stroke + 机头 fill
  });

  it('命中框包住文本行与整条轨道：看得见就点得着（与 `hitRectOf` 同一个数）', () => {
    const it = param(0);
    const text = textRectOf(it, VP, stubText().cache, DOCS);
    const hit = hitRectOf(it, VP, stubText().cache, DOCS);
    const box = boxOf(it);
    if (text === null || hit === null) throw new Error('度量对象应当有命中框');
    expect(hit.x).toBeLessThanOrEqual(box.trackPx.x);
    expect(hit.x + hit.width).toBeGreaterThanOrEqual(box.trackPx.x + box.trackPx.width);
    expect(hit.y).toBeLessThanOrEqual(text.y);
    expect(hit.y + hit.height).toBeGreaterThanOrEqual(box.trackPx.y + box.trackPx.height);
  });

  it('指针位置 → 原始值：只换算，不夹区间也不吸附（#29 的分工）', () => {
    const box = boxOf(param(0));
    const range = { min: -10, max: 10 };
    expect(sliderValueAt(box.trackPx, range, box.trackPx.x)).toBeCloseTo(-10, 9);
    expect(sliderValueAt(box.trackPx, range, box.trackPx.x + SLIDER_TRACK_PX)).toBeCloseTo(10, 9);
    expect(sliderValueAt(box.trackPx, range, box.thumbPx.x)).toBeCloseTo(0, 9);
    // 拖出轨道之外给的是端点值：机头不会跟着手指跑到轨道外面，而步长吸附仍由求值负责
    expect(sliderValueAt(box.trackPx, range, box.trackPx.x - 500)).toBeCloseTo(-10, 9);
    expect(sliderValueAt(box.trackPx, range, box.trackPx.x + 500)).toBeCloseTo(10, 9);
  });

  it('选中框把滑块一起圈住（高亮框 = 命中框同一套矩形）', () => {
    const ops = frame([param(0)], { selection: { ids: [1], showHandles: false } });
    const glow = strokeOn(ops, 'selection');
    const box = boxOf(param(0));
    const left = glow.path[0] as PathSeg;
    if (left.kind !== 'move') throw new Error('高亮框第一条应是 move');
    expect(left.x).toBeLessThanOrEqual(box.trackPx.x);
  });
});
