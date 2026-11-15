/**
 * SVG 后端的单测（M6 导出）。
 *
 * 与 `canvas2d.test.ts` 同一条前提：后端不认识几何，输入只是一份 `DrawOp[]`，所以断言全部落在
 * 「字符串里有没有对应的元素 / 属性 / 路径命令」上，不需要 DOM。最要紧的两组是 **XML 转义**
 * （标签文本来自文档，不转义就是注入口）与 **arc → SVG A** 的三个标志（起点连线、sweep、整圆拆分）。
 */

import { describe, expect, it } from 'vitest';
import type { DrawOp, PathSeg } from '../../src/render/display';
import type { TextLayout } from '../../src/render/text';
import { svgOf } from '../../src/render/svg';

const SIZE = { width: 800, height: 600 };

function layout(over: Partial<TextLayout> = {}): TextLayout {
  return {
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
    ...over
  };
}

const stroke = (over: Partial<Extract<DrawOp, { op: 'stroke' }>> = {}): DrawOp => ({
  op: 'stroke',
  layer: 'line',
  path: [{ kind: 'move', x: 1, y: 2 }, { kind: 'line', x: 3, y: 4 }],
  style: { colorCss: '#123456', widthPx: 2, dash: null, alpha: 1 },
  ...over
});

const fill = (over: Partial<Extract<DrawOp, { op: 'fill' }>> = {}): DrawOp => ({
  op: 'fill',
  layer: 'interior',
  path: [{ kind: 'move', x: 0, y: 0 }, { kind: 'line', x: 10, y: 0 }, { kind: 'close' }],
  colorCss: 'rgb(1, 2, 3)',
  alpha: 0.5,
  ...over
});

const text = (over: Partial<Extract<DrawOp, { op: 'text' }>> = {}): DrawOp => ({
  op: 'text',
  layer: 'label',
  x: 20,
  y: 30,
  align: 'left',
  layout: layout(),
  colorCss: '#111',
  alpha: 1,
  ...over
});

describe('SVG 导出', () => {
  it('空帧也产出一份合法的 SVG：xmlns / 尺寸 / viewBox 齐全，没有图层组', () => {
    const s = svgOf([], SIZE);
    expect(s.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(s).toContain('width="800" height="600"');
    expect(s).toContain('viewBox="0 0 800 600"');
    expect(s.trimEnd().endsWith('</svg>')).toBe(true);
    expect(s).not.toContain('<g ');
  });

  it('尺寸非法时退到 1 而不是把 NaN 写进文件', () => {
    const s = svgOf([], { width: Number.NaN, height: -3 });
    expect(s).toContain('width="1" height="1"');
    expect(s).not.toMatch(/NaN|Infinity/);
  });

  it('背景只在给了颜色时出现，且颜色经转义', () => {
    expect(svgOf([], SIZE)).not.toContain('data-op="background"');
    const s = svgOf([], { ...SIZE, background: '#fafafa' });
    expect(s).toContain('<rect data-op="background" width="100%" height="100%" fill="#fafafa"/>');
  });

  it('三种指令各出各的元素，连续的同一图层收进一个 g，换层重开', () => {
    const s = svgOf([stroke(), stroke(), fill(), text()], SIZE);
    expect(s.match(/<g data-layer="/g)).toHaveLength(3);
    expect(s).toContain('<g data-layer="line">');
    expect(s).toContain('<g data-layer="interior">');
    expect(s).toContain('<g data-layer="label">');
    expect(s.match(/data-op="stroke"/g)).toHaveLength(2);
    expect(s.match(/data-op="fill"/g)).toHaveLength(1);
    expect(s.match(/data-op="text"/g)).toHaveLength(1);
    expect(s).toContain('fill-rule="nonzero"');
    expect(s).toContain('fill="none"');
  });

  it('路径段 move / line / close / arc 全部翻出来，arc 先补一段 L 到弧起点', () => {
    const path: PathSeg[] = [
      { kind: 'move', x: 0, y: 0 },
      { kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: Math.PI / 2, ccw: false },
      { kind: 'close' }
    ];
    const s = svgOf([stroke({ path })], SIZE);
    expect(s).toContain('d="M 0 0 L 5 0 A 5 5 0 0 1');
    expect(s).toContain('Z"');
  });

  it('ccw=true 取 sweep=0，屏幕取负角的那条弧方向不乱', () => {
    const path: PathSeg[] = [{ kind: 'move', x: 5, y: 0 }, { kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: -Math.PI / 2, ccw: true }];
    const s = svgOf([stroke({ path })], SIZE);
    expect(s).toContain('A 5 5 0 0 0 0 -5');
  });

  it('整圆（|a1−a0| = 2π）拆成两个半圆 A，不产出起终点重合的死弧', () => {
    const path: PathSeg[] = [{ kind: 'move', x: 5, y: 0 }, { kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: 2 * Math.PI, ccw: false }];
    const s = svgOf([stroke({ path })], SIZE);
    const arcs = s.match(/A 5 5 0 0 1 -?\d+(?:\.\d+)? -?\d+(?:\.\d+)?/g) ?? [];
    expect(arcs).toHaveLength(2);
    expect(arcs[0]).toContain('-5 0');
    expect(arcs[1]).toContain('5 0');
  });

  it('优弧给 large-arc-flag=1', () => {
    const path: PathSeg[] = [{ kind: 'move', x: 5, y: 0 }, { kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: (3 * Math.PI) / 2, ccw: false }];
    expect(svgOf([stroke({ path })], SIZE)).toContain('A 5 5 0 1 1');
  });

  it('虚线给 dasharray + 平头，实线圆头；alpha 与非法线宽都有自卫', () => {
    const dashed = svgOf([stroke({ style: { colorCss: '#000', widthPx: 0, dash: [4, 2], alpha: 2 } })], SIZE);
    expect(dashed).toContain('stroke-dasharray="4 2"');
    expect(dashed).toContain('stroke-linecap="butt"');
    expect(dashed).toContain('stroke-width="1"');
    expect(dashed).toContain('stroke-opacity="1"'); // 2 夹到 1
    const solid = svgOf([stroke()], SIZE);
    expect(solid).toContain('stroke-linecap="round"');
    expect(solid).not.toContain('stroke-dasharray');
  });

  it('标签文本与颜色里的 XML 特殊字符全部转义（标签来自文档，是注入口）', () => {
    const evil = layout({ lines: ['A & <B> "C" \'D\''] });
    const s = svgOf([text({ layout: evil, colorCss: 'url("javascript:alert(1)")' })], SIZE);
    expect(s).toContain('A &amp; &lt;B&gt; &quot;C&quot; &apos;D&apos;');
    expect(s).toContain('fill="url(&quot;javascript:alert(1)&quot;)"');
    expect(s).not.toContain('<B>');
    expect(s).not.toContain('javascript:alert(1)")"');
  });

  it('非有限坐标与半径整段跳过，不把 NaN 带进 d', () => {
    const path: PathSeg[] = [
      { kind: 'move', x: Number.NaN, y: 1 },
      { kind: 'line', x: 3, y: 4 },
      { kind: 'arc', cx: 0, cy: 0, r: Number.NaN, a0: 0, a1: 1, ccw: false }
    ];
    const s = svgOf([stroke({ path })], SIZE);
    expect(s).toContain('d="L 3 4"');
    expect(s).not.toMatch(/NaN|Infinity/);
  });

  it('负半径夹成 0 并跳过，与 canvas2d 的 IndexSizeError 自卫一致', () => {
    const path: PathSeg[] = [{ kind: 'arc', cx: 0, cy: 0, r: -5, a0: 0, a1: 1, ccw: false }];
    const s = svgOf([stroke({ path })], SIZE);
    expect(s).not.toContain('data-op="stroke"');
  });

  it('文本逐行 tspan，基线 = y + ascent + i·lineHeight，对齐与下划线按字节翻', () => {
    const s = svgOf([text({ align: 'center', layout: layout({ underline: true }) })], SIZE);
    expect(s).toContain('text-anchor="middle"');
    expect(s).toContain('text-decoration="underline"');
    expect(s).toContain('<tspan x="20" y="39">AB</tspan>');
    expect(s).toContain('<tspan x="20" y="55.2">C</tspan>');
    expect(svgOf([text({ align: 'right' })], SIZE)).toContain('text-anchor="end"');
    expect(svgOf([text({ align: 'left' })], SIZE)).toContain('text-anchor="start"');
  });

  it('空行的行高仍占一格（Canvas 只跳过绘制，不跳过 i）', () => {
    const s = svgOf([text({ layout: layout({ lines: ['A', '', 'C'], content: 'A\n\nC' }) })], SIZE);
    expect(s).toContain('<tspan x="20" y="39">A</tspan>');
    expect(s).not.toContain('y="55.2"'); // 空行不产出元素
    expect(s).toContain('<tspan x="20" y="71.4">C</tspan>');
  });

  it('没有行的文本不产出元素，字体串照 layout.font 原样带出', () => {
    const s = svgOf([text({ layout: layout({ lines: [] }) })], SIZE);
    expect(s).not.toContain('data-op="text"');
    expect(svgOf([text()], SIZE)).toContain('style="font: 12px sans-serif"');
  });
});
