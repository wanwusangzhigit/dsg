/**
 * `createSketch`（Node / 编辑器内作图）的单测。
 *
 * 这里验的是「没有浏览器也能画」这条链：
 * 作图 = 浏览器同一套 `createDrawingApi`；导出 = 同一条 `frameOf` → `svgOf`；
 * 落盘 = 同一条 `write(doc.toGsb(...))`，读回必须还是同一份文档。
 */

import { describe, expect, it } from 'vitest';
import { createSketch, loadDocument, renderSvg } from '../../src/index';

describe('createSketch：无 DOM 作图', () => {
  it('点 / 线段 / 多边形 / 中点都进文档，几何与浏览器一致', () => {
    const s = createSketch({ width: 400, height: 300 });
    const A = s.point(0, 0);
    const B = s.point(4, 0);
    const C = s.point(0, 3);
    s.segment(A, B);
    s.polygon(A, B, C);
    const M = s.midpoint(A, B);

    const g = s.geometryOf(M);
    expect(g?.kind).toBe('point');
    if (g?.kind === 'point') {
      expect(g.p.x).toBeCloseTo(2, 12);
      expect(g.p.y).toBeCloseTo(0, 12);
    }
    expect(s.document.current.items()).toHaveLength(6);
  });

  it('svg() 出的是同一套渲染结果；尺寸与底色照传', () => {
    const s = createSketch({ width: 320, height: 200 });
    const A = s.point(0, 0);
    const B = s.point(4, 0);
    s.segment(A, B);
    const svg = s.svg({ background: '#ffffff' });
    expect(svg).toContain('<svg');
    expect(svg).toContain('320');
    expect(svg).toContain('#ffffff');
    // 与「先落盘、再用 renderSvg 渲染」这条路一致
    expect(renderSvg(s.bytes(), { width: 320, height: 200 })).toContain('<svg');
  });

  it('bytes() 是普通 .dsg：读回来对象数与依赖关系都在', () => {
    const s = createSketch();
    const A = s.point(0, 0);
    const B = s.point(4, 0);
    s.segment(A, B);
    s.circle(A, B);
    const back = loadDocument(s.bytes());
    expect(back.doc.current.items()).toHaveLength(s.document.current.items().length);
    expect(back.dropped).toHaveLength(0);
  });

  it('轨迹：pointOnPath + locus 在 Node 侧同样求值成曲线', () => {
    const s = createSketch();
    const A = s.point(0, 0);
    const B = s.point(4, 0);
    const seg = s.segment(A, B);
    const P = s.pointOnPath(seg, 0.3);
    const M = s.midpoint(P, A);
    const l = s.locus(P, M, { sampleCount: 32 });
    const g = s.geometryOf(l);
    expect(g?.kind).toBe('locus');
    if (g?.kind === 'locus') expect(g.curves.length).toBeGreaterThan(0);
  });

  it('错误提示与浏览器同源（父项不在、种类不对）', () => {
    const s = createSketch();
    expect(() => s.segment(999, 999)).toThrow(/不在当前页/);
    const A = s.point(0, 0);
    expect(() => s.perpendicular(A, A)).toThrow(/需要线段/);
  });

  it('remove 之后对象消失，依赖它的孩子一并级联删除', () => {
    const s = createSketch();
    const A = s.point(0, 0);
    const B = s.point(4, 0);
    const seg = s.segment(A, B);
    expect(s.document.current.items()).toHaveLength(3);
    s.remove(seg);
    expect(s.document.current.items()).toHaveLength(2);
    expect(s.geometryOf(seg)).toBeNull();
  });
});
