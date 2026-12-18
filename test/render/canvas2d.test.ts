/**
 * Canvas2D 执行器的录制桩测试（M4-D）。
 *
 * 关键前提与 `src/shell/canvas_contract.ts` 是同一条：执行器只依赖结构子集，所以这里可以用一个
 * 纯 JS 的录制上下文把每一笔钉死，不需要 jsdom、不需要真浏览器。真浏览器的可用性由那条编译期契约
 * （`CanvasRenderingContext2D extends CanvasTarget`）保证，视觉正确性由 M4-F 的截图核对保证。
 *
 * 钉住的行为，按「最容易悄悄坏掉」排序：dpr 只从 `setTransform` 出场一次、绘制序等于数组序、
 * 虚线与实线的 `lineCap` 分工、非法数值（负半径 / NaN 坐标 / 越界 alpha）不许污染后续指令。
 */

import { describe, expect, it } from 'vitest';
import type { Geometry, PointGeom } from '../../src/core/geometry/geometry';
import type { Vec2 } from '../../src/core/geometry/vec2';
import { ObjType } from '../../src/core/objects/types';
import {
  EMPTY_STYLE,
  buildDisplayList,
  type DisplayInput,
  type DisplayStyle,
  type DrawItem,
  type DrawOp,
} from '../../src/render/display';
import { TextCache, type TextLayout } from '../../src/render/text';
import { executeDrawOps, makeCanvasMeasurer, type CanvasTarget, type TextMetricsLike } from '../../src/render/canvas2d';
import { HAIRLINE_PX, TEXT_ASCENT_RATIO, TEXT_DESCENT_RATIO } from '../../src/render/theme';
import { makeViewport } from '../../src/render/viewport';

/** 一条被记录的调用：名字 + 参数（对象参数按值展开，断言时不必关心引用身份） */
type Call = [string, ...unknown[]];

class RecordingCtx implements CanvasTarget {
  readonly calls: Call[] = [];
  fillStyle: unknown = '#000';
  strokeStyle: unknown = '#000';
  globalAlpha = 1;
  lineWidth = 1;
  lineCap = 'butt';
  lineJoin = 'miter';
  font = '10px sans-serif';
  textAlign = 'start';
  textBaseline = 'alphabetic';
  /** 由用例注入：给定文本返回什么度量 */
  metrics: (text: string) => TextMetricsLike = () => ({ width: 42, fontBoundingBoxAscent: 10, fontBoundingBoxDescent: 2 });

  save(): void {
    this.calls.push(['save']);
  }
  restore(): void {
    this.calls.push(['restore']);
  }
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.calls.push(['setTransform', a, b, c, d, e, f]);
  }
  clearRect(x: number, y: number, w: number, h: number): void {
    this.calls.push(['clearRect', x, y, w, h]);
  }
  beginPath(): void {
    this.calls.push(['beginPath']);
  }
  moveTo(x: number, y: number): void {
    this.calls.push(['moveTo', x, y]);
  }
  lineTo(x: number, y: number): void {
    this.calls.push(['lineTo', x, y]);
  }
  closePath(): void {
    this.calls.push(['closePath']);
  }
  arc(cx: number, cy: number, r: number, a0: number, a1: number, ccw?: boolean): void {
    this.calls.push(['arc', cx, cy, r, a0, a1, ccw ?? false]);
  }
  fill(): void {
    this.calls.push(['fill', this.fillStyle, this.globalAlpha]);
  }
  stroke(): void {
    this.calls.push(['stroke', this.strokeStyle, this.lineWidth, this.lineCap, this.lineJoin, this.globalAlpha]);
  }
  fillText(text: string, x: number, y: number): void {
    this.calls.push(['fillText', text, x, y, this.font, this.textAlign, this.textBaseline]);
  }
  drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void {
    this.calls.push(['drawImage', image, dx, dy, dw, dh]);
  }
  setLineDash(segments: readonly number[]): void {
    this.calls.push(['setLineDash', [...segments]]);
  }
  measureText(text: string): TextMetricsLike {
    this.calls.push(['measureText', text, this.font]);
    return this.metrics(text);
  }

  names(): string[] {
    return this.calls.map((c) => c[0]);
  }
  /** 最后一条某个名字的调用 */
  last(name: string): Call | undefined {
    for (let i = this.calls.length - 1; i >= 0; i--) {
      const c = this.calls[i]!;
      if (c[0] === name) return c;
    }
    return undefined;
  }
  countOf(name: string): number {
    return this.calls.filter((c) => c[0] === name).length;
  }
}

const VP = makeViewport({ x: -10, y: 7.5 }, 40, { width: 800, height: 600 });
const P: Vec2 = { x: 1, y: 1 };
const Q: Vec2 = { x: 3, y: 3 };

function style(over: Partial<DisplayStyle> = {}): DisplayStyle {
  return { ...EMPTY_STYLE, ...over };
}

function item(id: number, geometry: Geometry | null, type = ObjType.FREE_POINT, over: Partial<DisplayStyle> = {}): DrawItem {
  return { id, type, geometry, state: 'valid', style: style(over), label: '', unitOverride: '' };
}

function stubText(dpr = 1): TextCache {
  const ctx = new RecordingCtx();
  return new TextCache(makeCanvasMeasurer(ctx), dpr);
}

function opsOf(over: Partial<DisplayInput> = {}): DrawOp[] {
  const input: DisplayInput = {
    vp: VP,
    items: [item(1, { kind: 'segment', a: P, b: Q }, ObjType.SEGMENT)],
    text: stubText(),
    docs: { lengthUnit: 'cm', defaultFont: 'sans-serif' },
    bgColor: 0xffffffff,
    grid: null,
    axes: null,
    selection: null,
    hoverId: null,
    preview: null,
    ...over
  };
  return buildDisplayList(input);
}

describe('Canvas2D 执行器：帧与变换', () => {
  it('dpr 只从 setTransform 出场一次，其余数值全是 CSS 像素', () => {
    const ctx = new RecordingCtx();
    executeDrawOps(ctx, opsOf(), { dpr: 2, widthPx: 800, heightPx: 600 });
    expect(ctx.calls[0]).toEqual(['setTransform', 2, 0, 0, 2, 0, 0]);
    expect(ctx.calls[1]).toEqual(['clearRect', 0, 0, 800, 600]);
    // 变换之外的任何一处都不许再出现 dpr 的乘法：线宽 2px 在 2× 屏上仍是 2（由变换负责）
    const stroke = ctx.last('stroke');
    expect(stroke).toBeDefined();
    expect(stroke![2]).toBe(1);
    const arcs = ctx.calls.filter((c) => c[0] === 'arc');
    expect(arcs.length).toBe(0);
  });

  it('同一份显示列表在 dpr 1 与 dpr 3 下产生逐位相同的坐标序列', () => {
    const ops = opsOf();
    const a = new RecordingCtx();
    const b = new RecordingCtx();
    executeDrawOps(a, ops, { dpr: 1, widthPx: 800, heightPx: 600 });
    executeDrawOps(b, ops, { dpr: 3, widthPx: 800, heightPx: 600 });
    expect(b.calls.slice(2)).toEqual(a.calls.slice(2));
  });

  it('非法 dpr 退到 1 而不是把变换写成 NaN', () => {
    const ctx = new RecordingCtx();
    executeDrawOps(ctx, [], { dpr: Number.NaN, widthPx: 10, heightPx: 10 });
    expect(ctx.calls[0]).toEqual(['setTransform', 1, 0, 0, 1, 0, 0]);
  });

  it('绘制序就是数组序：后端不排序、不分层', () => {
    const ops: DrawOp[] = [
      { op: 'fill', layer: 'background', path: [{ kind: 'move', x: 0, y: 0 }, { kind: 'line', x: 1, y: 0 }, { kind: 'close' }], colorCss: '#fff', alpha: 1 },
      { op: 'stroke', layer: 'preview', path: [{ kind: 'move', x: 2, y: 2 }, { kind: 'line', x: 3, y: 3 }], style: { colorCss: '#000', widthPx: 1, dash: null, alpha: 1 } },
      { op: 'stroke', layer: 'grid', path: [{ kind: 'move', x: 4, y: 4 }, { kind: 'line', x: 5, y: 5 }], style: { colorCss: '#000', widthPx: 1, dash: null, alpha: 1 } }
    ];
    const ctx = new RecordingCtx();
    executeDrawOps(ctx, ops, { dpr: 1, widthPx: 10, heightPx: 10 });
    const drawn = ctx.calls.filter((c) => c[0] === 'moveTo').map((c) => c[1]);
    expect(drawn).toEqual([0, 2, 4]);
  });

  it('空路径的指令一条都不落笔', () => {
    const ctx = new RecordingCtx();
    executeDrawOps(ctx, [{ op: 'fill', layer: 'interior', path: [], colorCss: '#f00', alpha: 1 }], { dpr: 1, widthPx: 4, heightPx: 4 });
    expect(ctx.countOf('beginPath')).toBe(0);
    expect(ctx.countOf('fill')).toBe(0);
  });
});

describe('Canvas2D 执行器：路径与非法数值', () => {
  const OPTS = { dpr: 1, widthPx: 100, heightPx: 100 };

  it('move / line / close 直译成 Canvas 调用', () => {
    const ctx = new RecordingCtx();
    executeDrawOps(
      ctx,
      [
        {
          op: 'stroke',
          layer: 'line',
          path: [
            { kind: 'move', x: 1, y: 2 },
            { kind: 'line', x: 3, y: 4 },
            { kind: 'close' }
          ],
          style: { colorCss: '#000', widthPx: 2, dash: null, alpha: 1 }
        }
      ],
      OPTS
    );
    expect(ctx.names().filter((n) => n === 'moveTo' || n === 'lineTo' || n === 'closePath' || n === 'stroke')).toEqual([
      'moveTo',
      'lineTo',
      'closePath',
      'stroke'
    ]);
    expect(ctx.last('stroke')).toEqual(['stroke', '#000', 2, 'round', 'round', 1]);
  });

  it('实线圆头、虚线平头（点线的每一段被圆头撑开就不是 8.4 的那个图案了）', () => {
    const run = (dash: readonly number[] | null): Call | undefined => {
      const ctx = new RecordingCtx();
      executeDrawOps(
        ctx,
        [
          {
            op: 'stroke',
            layer: 'line',
            path: [
              { kind: 'move', x: 0, y: 0 },
              { kind: 'line', x: 9, y: 9 }
            ],
            style: { colorCss: '#000', widthPx: 1, dash, alpha: 1 }
          }
        ],
        OPTS
      );
      return ctx.last('stroke');
    };
    expect(run(null)![3]).toBe('round');
    expect(run([8, 5])![3]).toBe('butt');
    const ctx = new RecordingCtx();
    executeDrawOps(
      ctx,
      [
        {
          op: 'stroke',
          layer: 'line',
          path: [
            { kind: 'move', x: 0, y: 0 },
            { kind: 'line', x: 9, y: 9 }
          ],
          style: { colorCss: '#000', widthPx: 1, dash: [8, 5], alpha: 1 }
        }
      ],
      OPTS
    );
    expect(ctx.last('setLineDash')).toEqual(['setLineDash', [8, 5]]);
  });

  it('arc 的角度与方向原样传递（y 翻转已由显示层折进角度）', () => {
    const ctx = new RecordingCtx();
    executeDrawOps(
      ctx,
      [
        {
          op: 'stroke',
          layer: 'circleArc',
          path: [{ kind: 'move', x: 10, y: 10 }, { kind: 'arc', cx: 10, cy: 10, r: 5, a0: 0.2, a1: 1.2, ccw: true }],
          style: { colorCss: '#000', widthPx: 1, dash: null, alpha: 1 }
        }
      ],
      OPTS
    );
    expect(ctx.last('arc')).toEqual(['arc', 10, 10, 5, 0.2, 1.2, true]);
  });

  it('负半径夹成 0：Canvas 会抛 IndexSizeError，而损坏的 f32 字段给得出负数', () => {
    const ctx = new RecordingCtx();
    expect(() =>
      executeDrawOps(
        ctx,
        [
          {
            op: 'stroke',
            layer: 'circleArc',
            path: [
              { kind: 'move', x: 0, y: 0 },
              { kind: 'arc', cx: 1, cy: 1, r: -7, a0: 0, a1: 6.28, ccw: false }
            ],
            style: { colorCss: '#000', widthPx: 1, dash: null, alpha: 1 }
          }
        ],
        OPTS
      )
    ).not.toThrow();
    expect(ctx.last('arc')![3]).toBe(0);
  });

  it('非有限的坐标与角度不进路径，但同一条指令里其余段照常执行', () => {
    const ctx = new RecordingCtx();
    executeDrawOps(
      ctx,
      [
        {
          op: 'stroke',
          layer: 'line',
          path: [
            { kind: 'move', x: 1, y: 1 },
            { kind: 'line', x: Number.NaN, y: 2 },
            { kind: 'line', x: 4, y: 4 },
            { kind: 'arc', cx: Number.POSITIVE_INFINITY, cy: 0, r: 1, a0: 0, a1: 1, ccw: false }
          ],
          style: { colorCss: '#000', widthPx: 1, dash: null, alpha: 1 }
        }
      ],
      OPTS
    );
    expect(ctx.calls.filter((c) => c[0] === 'moveTo' || c[0] === 'lineTo')).toEqual([
      ['moveTo', 1, 1],
      ['lineTo', 4, 4]
    ]);
    expect(ctx.countOf('arc')).toBe(0);
  });

  it('线宽与 alpha 的非法值就地兜底：Canvas 对它们是静默保持上一次设置', () => {
    const widthOf = (widthPx: number): unknown => {
      const ctx = new RecordingCtx();
      executeDrawOps(
        ctx,
        [
          {
            op: 'stroke',
            layer: 'line',
            path: [
              { kind: 'move', x: 0, y: 0 },
              { kind: 'line', x: 1, y: 1 }
            ],
            style: { colorCss: '#000', widthPx, dash: null, alpha: 1 }
          }
        ],
        OPTS
      );
      return ctx.last('stroke')![2];
    };
    expect(widthOf(0)).toBe(HAIRLINE_PX);
    expect(widthOf(-3)).toBe(HAIRLINE_PX);
    expect(widthOf(Number.NaN)).toBe(HAIRLINE_PX);

    const alphaOf = (a: number): unknown => {
      const ctx = new RecordingCtx();
      executeDrawOps(ctx, [{ op: 'fill', layer: 'interior', path: [{ kind: 'move', x: 0, y: 0 }], colorCss: '#000', alpha: a }], OPTS);
      return ctx.last('fill')![2];
    };
    expect(alphaOf(-0.5)).toBe(0);
    expect(alphaOf(3)).toBe(1);
    expect(alphaOf(Number.NaN)).toBe(1);
  });
});

describe('Canvas2D 执行器：文本', () => {
  const OPTS = { dpr: 1, widthPx: 100, heightPx: 100 };

  type TextOp = Extract<DrawOp, { op: 'text' }>;

  function textOp(overrides: Partial<TextLayout> = {}): { layout: TextLayout; op: TextOp } {
    const layout: TextLayout = {
      content: 'AB\nC',
      font: '12px sans-serif',
      sizePx: 12,
      dpr: 1,
      lines: ['AB', 'C'],
      lineWidths: [14, 7],
      widthPx: 14,
      heightPx: 32.4,
      lineHeightPx: 16.2,
      ascentPx: 9,
      descentPx: 3,
      underline: false,
      ...overrides
    };
    return {
      layout,
      op: { op: 'text', layer: 'label', x: 20, y: 30, align: 'left', layout, colorCss: '#111', alpha: 1 }
    };
  }

  it('基线自己按 ascent + i·lineHeight 算，textBaseline 恒为 alphabetic', () => {
    const ctx = new RecordingCtx();
    const { op } = textOp();
    executeDrawOps(ctx, [op], OPTS);
    expect(ctx.last('fillText')).toEqual(['fillText', 'C', 20, 30 + 9 + 16.2, '12px sans-serif', 'left', 'alphabetic']);
    expect(ctx.countOf('fillText')).toBe(2);
  });

  it('空行不调用 fillText，对齐原样交给上下文', () => {
    const ctx = new RecordingCtx();
    const { op } = textOp({ lines: ['', 'x'], lineWidths: [0, 5], content: '\nx' });
    executeDrawOps(ctx, [op], OPTS);
    expect(ctx.countOf('fillText')).toBe(1);
    expect(ctx.last('fillText')![1]).toBe('x');
    const right = new RecordingCtx();
    executeDrawOps(right, [{ ...op, align: 'right' as const }], OPTS);
    expect(right.last('fillText')![5]).toBe('right');
  });

  it('下划线不在后端：显示层已把它展开成 stroke 指令，后端只执行', () => {
    const ctx = new RecordingCtx();
    const { op } = textOp({ underline: true });
    executeDrawOps(ctx, [op], OPTS);
    expect(ctx.countOf('stroke')).toBe(0);
  });
});

describe('Canvas 度量适配', () => {
  it('行盒取字体盒而不是墨迹盒：否则同列数字会因字形不同而上下抖', () => {
    const ctx = new RecordingCtx();
    ctx.metrics = () => ({
      width: 30,
      fontBoundingBoxAscent: 12,
      fontBoundingBoxDescent: 4,
      actualBoundingBoxAscent: 7,
      actualBoundingBoxDescent: 1
    });
    expect(makeCanvasMeasurer(ctx)('AB', '12px sans-serif', 12)).toEqual({ widthPx: 30, ascentPx: 12, descentPx: 4 });
  });

  it('没有字体盒时才退到墨迹盒，两者都缺才按字号比例兜底', () => {
    const ctx = new RecordingCtx();
    ctx.metrics = () => ({ width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
    expect(makeCanvasMeasurer(ctx)('AB', '12px sans-serif', 12)).toEqual({ widthPx: 10, ascentPx: 8, descentPx: 2 });
    ctx.metrics = () => ({ width: 10 });
    expect(makeCanvasMeasurer(ctx)('AB', '10px sans-serif', 10)).toEqual({
      widthPx: 10,
      ascentPx: 10 * TEXT_ASCENT_RATIO,
      descentPx: 10 * TEXT_DESCENT_RATIO
    });
    ctx.metrics = () => ({ width: Number.NaN, fontBoundingBoxAscent: 0, fontBoundingBoxDescent: -2 });
    expect(makeCanvasMeasurer(ctx)('AB', '20px sans-serif', 20)).toEqual({
      widthPx: 0,
      ascentPx: 20 * TEXT_ASCENT_RATIO,
      descentPx: 20 * TEXT_DESCENT_RATIO
    });
  });

  it('度量前先把字体写进上下文，且返回 CSS 像素（不除 dpr）', () => {
    const ctx = new RecordingCtx();
    const measure = makeCanvasMeasurer(ctx);
    const cache = new TextCache(measure, 2);
    cache.layout('AB', { family: 'serif', sizePx: 12, bold: false, italic: true, underline: false });
    const call = ctx.last('measureText');
    expect(call).toEqual(['measureText', 'AB', 'italic 12px serif']);
    expect(cache.layout('AB', { family: 'serif', sizePx: 12, bold: false, italic: true, underline: false }).widthPx).toBe(42);
  });

  it('TextCache 命中后不再问浏览器', () => {
    const ctx = new RecordingCtx();
    const cache = new TextCache(makeCanvasMeasurer(ctx));
    const s = { family: 'serif', sizePx: 12, bold: false, italic: false, underline: false };
    cache.layout('AB', s);
    cache.layout('AB', s);
    expect(ctx.countOf('measureText')).toBe(1);
  });
});

describe('执行器与显示列表的接缝', () => {
  it('一整帧跑完不抛异常，且每一笔的坐标都有限', () => {
    const items: DrawItem[] = [
      item(1, { kind: 'segment', a: P, b: Q }, ObjType.SEGMENT, { lineStyle: 'dashed' }),
      item(2, { kind: 'point', p: P } as PointGeom, ObjType.FREE_POINT, { pointStyle: 'cross' }),
      item(3, { kind: 'circle', center: Q, r: 2 } as Geometry, ObjType.CIRCLE_CP, { fillColor: 0x00ff0080 }),
      item(4, { kind: 'vector', a: P, b: { x: 5, y: 0 } } as Geometry, ObjType.VECTOR),
      item(5, { kind: 'polygon', pts: [P, Q, { x: 0, y: 4 }], closed: true } as Geometry, ObjType.POLYGON),
      item(6, { kind: 'locus', curves: [[P, Q], [P, { x: 0, y: 0 }]] } as Geometry, ObjType.LOCUS)
    ];
    const ctx = new RecordingCtx();
    const ops = opsOf({ items });
    expect(() => executeDrawOps(ctx, ops, { dpr: 2, widthPx: VP.size.width, heightPx: VP.size.height })).not.toThrow();
    const nums = ctx.calls.flatMap((c) => c.slice(1)).filter((n): n is number => typeof n === 'number');
    expect(nums.length).toBeGreaterThan(20);
    expect(nums.every((n) => Number.isFinite(n))).toBe(true);
    expect(ctx.countOf('beginPath')).toBe(ops.filter((o) => o.op !== 'text').length);
  });

  it('背景那一条铺满视口，紧跟在 clearRect 之后', () => {
    const ctx = new RecordingCtx();
    executeDrawOps(ctx, opsOf(), { dpr: 1, widthPx: VP.size.width, heightPx: VP.size.height });
    const names = ctx.names();
    expect(names.slice(0, 2)).toEqual(['setTransform', 'clearRect']);
    expect(names.indexOf('fill')).toBeGreaterThan(names.indexOf('clearRect'));
    expect(ctx.last('fill')![1]).toBe('#ffffff');
  });
});
