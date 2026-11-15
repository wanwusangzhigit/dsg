import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PALETTE,
  HIT_TOL_PX,
  LINE_HEIGHT_RATIO,
  MEASURE_FONT,
  UI,
  cssToRgba,
  rgbaToCss
} from '../../src/render/theme';

describe('显示层常量（禁止事项 4：像素与颜色只能住在这里）', () => {
  it('命中容差是正有限数，行高倍率大于 1', () => {
    expect(HIT_TOL_PX).toBeGreaterThan(0);
    expect(Number.isFinite(HIT_TOL_PX)).toBe(true);
    expect(LINE_HEIGHT_RATIO).toBeGreaterThan(1);
  });

  it('默认调色板互不相同、都是不透明色、且含 8.4 的默认黑', () => {
    expect(new Set(DEFAULT_PALETTE).size).toBe(DEFAULT_PALETTE.length);
    for (const c of DEFAULT_PALETTE) {
      expect(c >>> 0).toBe(c);
      expect(c & 0xff).toBe(255);
    }
    expect(DEFAULT_PALETTE).toContain(0x000000ff);
    expect(MEASURE_FONT).toContain('monospace');
  });

  it('界面配色都是 CSS 颜色串（不出现未定义变量）', () => {
    for (const [key, value] of Object.entries(UI)) {
      expect(value, key).toMatch(/^(#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\()/i);
    }
  });
});

describe('u32 RGBA ↔ CSS 颜色', () => {
  it('不透明色写成 #rrggbb，半透明写成 rgba()', () => {
    expect(rgbaToCss(0x0072b2ff)).toBe('#0072b2');
    expect(rgbaToCss(0x1f6feb80)).toBe('rgba(31, 111, 235, 0.502)');
    expect(rgbaToCss(0x11223300)).toBe('#00000000');
  });

  it('坏值退到 UI.text 而不是抛出 NaN 颜色', () => {
    expect(rgbaToCss(NaN)).toBe(UI.text);
    expect(rgbaToCss(Infinity)).toBe(UI.text);
  });

  it('往返：调色板每一项 css→rgba→css 逐位相同', () => {
    for (const c of DEFAULT_PALETTE) {
      expect(cssToRgba(rgbaToCss(c))).toBe(c);
    }
  });

  it('解析 #rgb / #rgba / #rrggbb / #rrggbbaa / rgb() / rgba() 与百分比', () => {
    expect(cssToRgba('#abc')).toBe(0xaabbccff);
    expect(cssToRgba('#abcd')).toBe(0xaabbccdd);
    expect(cssToRgba('#0072B2')).toBe(0x0072b2ff);
    expect(cssToRgba('#0072b280')).toBe(0x0072b280);
    expect(cssToRgba('rgb(1, 2, 3)')).toBe(0x010203ff);
    expect(cssToRgba('rgba(1, 2, 3, 0.5)')).toBe(0x01020380);
    expect(cssToRgba('rgba(1 2 3 / 50%)')).toBe(0x01020380);
    expect(cssToRgba('rgba(100%, 0%, 50%, 1)')).toBe(0xff0080ff);
  });

  it('认不出的串退到黑色不透明（属性面板不该把 undefined 写进 STYLE）', () => {
    for (const s of ['', 'rebeccapurple', '#12', '#12345', 'rgb(1)', 'rgba()', 'nan']) {
      expect(cssToRgba(s), s).toBe(0x000000ff);
    }
  });

  it('越道道的分量夹到 [0,255]，alpha 坏值当不透明', () => {
    expect(cssToRgba('rgb(999, -20, 3)')).toBe(0xff0003ff);
    expect(cssToRgba('rgba(1, 2, 3, 9)')).toBe(0x010203ff);
    expect(cssToRgba('rgba(1, 2, 3, abc)')).toBe(0x010203ff);
  });
});
