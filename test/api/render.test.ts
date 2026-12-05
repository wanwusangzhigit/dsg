/**
 * npm 渲染 API 的可执行检查：`.gsb` 字节 → 显示列表 / SVG。
 *
 * 这里不重测内核与 SVG 编码器（`test/render/*` 已覆盖），只钉住新入口的三件事：
 * ① 尺寸与页号取自文档、可被覆盖；② 显示内容真的来自文档（网格线不是空画布）；
 * ③ 坏字节给的是可读错误，而不是 `undefined` 上的某个 TypeError。
 */

import { describe, expect, it } from 'vitest';
import { renderFrame, renderSvg } from '../../src/index';
import { Document } from '../../src/document/document';
import { write } from '../../src/io/gsb/doc';
import { defaultMeta, GRID_MODE } from '../../src/io/gsb/model';

/** 一份开着方形网格的 `.gsb`：网格保证显示列表里一定有笔画，能区分「渲染了」与「只回了个壳」 */
function sampleBytes(): Uint8Array {
  const doc = Document.blank({ name: 'API 页' });
  doc.current.setGridMode(GRID_MODE.square);
  doc.current.setPageFlag('showGrid', true);
  return write(doc.toGsb(defaultMeta()));
}

describe('renderSvg', () => {
  it('直接给出 SVG 文本，尺寸取文档里那一页', () => {
    const svg = renderSvg(sampleBytes());
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('width="800"');
    expect(svg).toContain('height="600"');
  });

  it('可以覆盖输出尺寸，并仍按同一份显示列表绘制', () => {
    const svg = renderSvg(sampleBytes(), { width: 640, height: 400, background: '#ffffff' });
    expect(svg).toContain('width="640"');
    expect(svg).toContain('height="400"');
    expect(svg).toContain('data-op="background"');
  });
});

describe('renderFrame', () => {
  it('摊平出的显示列表里有实际笔画（网格线）', () => {
    const frame = renderFrame(sampleBytes());
    expect(frame.widthPx).toBe(800);
    expect(frame.heightPx).toBe(600);
    expect(frame.pageIndex).toBe(0);
    expect(frame.pageCount).toBe(1);
    expect(frame.pageName).toBe('API 页');
    expect(frame.ops.length).toBeGreaterThan(0);
    expect(frame.ops.some((op) => op.op === 'stroke')).toBe(true);
  });

  it('页号 1 起算，越界夹到有效范围而不是抛错', () => {
    expect(renderFrame(sampleBytes(), { page: 9 }).pageIndex).toBe(0);
    expect(renderFrame(sampleBytes(), { page: -3 }).pageIndex).toBe(0);
    expect(renderFrame(sampleBytes(), { page: Number.NaN }).pageIndex).toBe(0);
  });

  it('坏字节给出带原因的 Error', () => {
    expect(() => renderFrame(new Uint8Array([1, 2, 3]))).toThrow(/打不开 \.dsg/);
  });
});
