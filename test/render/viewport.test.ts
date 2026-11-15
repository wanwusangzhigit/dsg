import { describe, expect, it } from 'vitest';
import {
  EMPTY_BOX,
  MAX_SCALE,
  MIN_SCALE,
  ZOOM_STEP,
  boxContainsPoint,
  boxIntersects,
  clampScale,
  deviceHeight,
  deviceWidth,
  fitTo,
  isFiniteBox,
  makeViewport,
  oneToOne,
  panByScreen,
  pxToDevice,
  pxToWorld,
  screenToWorld,
  unionBox,
  visibleWorldBox,
  worldToDevice,
  worldLenToPx,
  worldToScreen,
  zoomAtScreen,
  type Viewport,
  type WorldBox
} from '../../src/render/viewport';

const SIZE = { width: 800, height: 600 };

function vp(origin = { x: 0, y: 0 }, scale = 40, dpr = 1): Viewport {
  return makeViewport(origin, scale, SIZE, dpr);
}

describe('视口变换（7.1）', () => {
  it('y 轴翻转：世界 (1,1) 在 scale=40 时落在屏幕 (40,−40)', () => {
    const s = worldToScreen(vp(), { x: 1, y: 1 });
    expect(s.x).toBe(40);
    expect(s.y).toBe(-40);
  });

  it('origin 就是屏幕左上角那个世界点', () => {
    const v = vp({ x: 3, y: -2 });
    const s = worldToScreen(v, { x: 3, y: -2 });
    // 用 toBeCloseTo 而不是 toEqual：`-(0)*scale` 是 -0，值上等于 0，但 Object.is 会把它们分开
    expect(s.x).toBeCloseTo(0, 12);
    expect(s.y).toBeCloseTo(0, 12);
    expect(screenToWorld(v, { x: 0, y: 0 })).toEqual({ x: 3, y: -2 });
  });

  it('两个方向互逆，往返误差远小于一个像素的十万分之一', () => {
    const v = vp({ x: -12.5, y: 7.25 }, 13.75);
    for (const p of [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: -1e3, y: 2e3 }, { x: 1e-7, y: -3e-9 }]) {
      const back = screenToWorld(v, worldToScreen(v, p));
      expect(Math.abs(back.x - p.x)).toBeLessThan(Math.max(1e-12, Math.abs(p.x) * 1e-12));
      expect(Math.abs(back.y - p.y)).toBeLessThan(Math.max(1e-12, Math.abs(p.y) * 1e-12));
    }
  });

  it('可见世界框：左下/右上与 screenToWorld 一致，且 y 向上', () => {
    const v = vp({ x: 10, y: 10 }, 2);
    const box = visibleWorldBox(v);
    expect(box.minX).toBe(10);
    expect(box.maxX).toBe(10 + SIZE.width / 2);
    expect(box.maxY).toBe(10);
    expect(box.minY).toBe(10 - SIZE.height / 2);
  });

  it('像素↔世界：容差随缩放动态换算，反向换算回到同一像素', () => {
    const v = vp({ x: 0, y: 0 }, 25);
    expect(pxToWorld(v, 5)).toBeCloseTo(0.2, 12);
    expect(worldLenToPx(v, 0.2)).toBeCloseTo(5, 12);
    expect(pxToWorld(v, worldLenToPx(v, 7.5))).toBeCloseTo(7.5, 12);
  });

  it('平移 40px 等于 origin 反向移动 1 个单位（scale=40），内容随指针走', () => {
    const v = vp();
    const p = panByScreen(v, 40, -80);
    expect(p.origin.x).toBeCloseTo(-1, 12);
    expect(p.origin.y).toBeCloseTo(-2, 12);
    // 原来在屏幕 (100,100) 的那个世界点，现在在 (100+40, 100−80)
    const world = screenToWorld(v, { x: 100, y: 100 });
    expect(worldToScreen(p, world)).toEqual({ x: 140, y: 20 });
  });

  it('以鼠标为锚缩放：锚点下的世界点在缩放前后是同一个', () => {
    const anchor = { x: 517, y: 233 };
    let v = vp({ x: -3.5, y: 8.25 }, 40);
    const before = screenToWorld(v, anchor);
    for (let i = 0; i < 12; i++) v = zoomAtScreen(v, anchor, ZOOM_STEP);
    const after = screenToWorld(v, anchor);
    expect(Math.abs(after.x - before.x)).toBeLessThan(1e-9 * Math.max(1, Math.abs(before.x)));
    expect(Math.abs(after.y - before.y)).toBeLessThan(1e-9 * Math.max(1, Math.abs(before.y)));
    expect(v.scale).toBeGreaterThan(40);
  });

  it('缩放倍率非法时视口原样返回，不产生 NaN scale', () => {
    const v = vp();
    for (const f of [0, -1, NaN, Infinity]) {
      expect(zoomAtScreen(v, { x: 1, y: 1 }, f)).toBe(v);
    }
  });

  it('clampScale 把越界与坏值夹进 [MIN,MAX]，合法值原样通过', () => {
    expect(clampScale(1)).toBe(1);
    expect(clampScale(0)).toBe(MIN_SCALE);
    expect(clampScale(-40)).toBe(MIN_SCALE);
    expect(clampScale(NaN)).toBe(MIN_SCALE);
    expect(clampScale(Infinity)).toBe(MIN_SCALE);
    expect(clampScale(1e-9)).toBe(MIN_SCALE);
    expect(clampScale(1e9)).toBe(MAX_SCALE);
    expect(makeViewport({ x: 0, y: 0 }, 1e9, SIZE).scale).toBe(MAX_SCALE);
  });

  it('适应窗口：盒子完整落在视口内、留边、居中，且两向比例取更紧的那个', () => {
    const box: WorldBox = { minX: -4, minY: -1, maxX: 8, maxY: 5 };
    const v = fitTo(vp(), box, 24);
    const corners = [
      { x: box.minX, y: box.minY },
      { x: box.maxX, y: box.maxY },
      { x: box.minX, y: box.maxY },
      { x: box.maxX, y: box.minY }
    ].map((p) => worldToScreen(v, p));
    for (const s of corners) {
      expect(s.x).toBeGreaterThanOrEqual(24 - 1e-9);
      expect(s.x).toBeLessThanOrEqual(SIZE.width - 24 + 1e-9);
      expect(s.y).toBeGreaterThanOrEqual(24 - 1e-9);
      expect(s.y).toBeLessThanOrEqual(SIZE.height - 24 + 1e-9);
    }
    // 宽 12 单位要占 752px ⇒ 62.67 px/单位；按这个比例高 6 单位只占 376px，放得下 ⇒ 宽度方向更紧
    expect(v.scale).toBeCloseTo(752 / 12, 9);
    const center = { x: 2, y: 2 };
    const sc = worldToScreen(v, center);
    expect(sc.x).toBeCloseTo(SIZE.width / 2, 9);
    expect(sc.y).toBeCloseTo(SIZE.height / 2, 9);
  });

  it('退化盒子（零宽高、单点、空）不发明缩放：保持当前 scale，只把目标摆到中心', () => {
    const single = fitTo(vp({ x: 0, y: 0 }, 40), { minX: 5, minY: 5, maxX: 5, maxY: 5 });
    expect(single.scale).toBe(40);
    expect(worldToScreen(single, { x: 5, y: 5 })).toEqual({ x: SIZE.width / 2, y: SIZE.height / 2 });

    const vertical = fitTo(vp(), { minX: 2, minY: -3, maxX: 2, maxY: 3 }, 20);
    expect(vertical.scale).toBeGreaterThan(0);
    expect(worldToScreen(vertical, { x: 2, y: -3 }).y).toBeCloseTo(SIZE.height - 20, 9);

    const empty = fitTo(vp({ x: 1, y: 1 }, 33), EMPTY_BOX);
    expect(empty.scale).toBe(33);
    expect(worldToScreen(empty, { x: 0, y: 0 })).toEqual({ x: SIZE.width / 2, y: SIZE.height / 2 });
    expect(isFiniteBox(EMPTY_BOX)).toBe(false);
  });

  it('适应窗口撞上限时夹住而不是溢出', () => {
    const tiny = fitTo(vp(), { minX: 0, minY: 0, maxX: 1e-9, maxY: 1e-9 });
    expect(tiny.scale).toBe(MAX_SCALE);
  });

  it('1:1 就是 1 单位 = 1 像素，且保持视口中心不动', () => {
    const v = vp({ x: -100, y: 40 }, 40);
    const before = screenToWorld(v, { x: SIZE.width / 2, y: SIZE.height / 2 });
    const one = oneToOne(v);
    expect(one.scale).toBe(1);
    const after = screenToWorld(one, { x: SIZE.width / 2, y: SIZE.height / 2 });
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
  });

  it('设备像素：CSS × dpr 向上取整，世界点走 dpr 一次', () => {
    const v = vp({ x: 0, y: 0 }, 10, 1.5);
    expect(deviceWidth(v)).toBe(1200);
    expect(deviceHeight(v)).toBe(900);
    const s = worldToScreen(v, { x: 3, y: -2 });
    expect(worldToDevice(v, { x: 3, y: -2 })).toEqual({ x: s.x * 1.5, y: s.y * 1.5 });
    expect(pxToDevice(v, 6)).toBeCloseTo(9, 12);
  });

  it('盒工具：包含（含外扩）、相交、并集', () => {
    const box: WorldBox = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    expect(boxContainsPoint(box, { x: 10, y: 0 })).toBe(true);
    expect(boxContainsPoint(box, { x: 10.5, y: 0 })).toBe(false);
    expect(boxContainsPoint(box, { x: 10.5, y: 0 }, 1)).toBe(true);
    expect(boxIntersects(box, { minX: 9, minY: 9, maxX: 20, maxY: 20 })).toBe(true);
    expect(boxIntersects(box, { minX: 11, minY: 0, maxX: 20, maxY: 5 })).toBe(false);
    expect(unionBox(box, { minX: -1, minY: 20, maxX: 3, maxY: 21 })).toEqual({
      minX: -1,
      minY: 0,
      maxX: 10,
      maxY: 21
    });
  });
});
