import { describe, expect, it } from 'vitest';
import type { Geometry } from '../../src/core/geometry/geometry';
import type { HitTarget } from '../../src/render/hit';
import { snapPoint, snapToGrid, type SnapOptions } from '../../src/render/snap';
import { makeViewport, type Viewport } from '../../src/render/viewport';

const SIZE = { width: 800, height: 600 };

function vp(scale = 40): Viewport {
  return makeViewport({ x: 0, y: 0 }, scale, SIZE);
}

function target(id: number, geometry: Geometry, extra: Partial<HitTarget> = {}): HitTarget {
  return { id, geometry, zOrder: 0, filled: false, ...extra };
}

const opts = (over: Partial<SnapOptions> = {}): SnapOptions => ({
  enabled: true,
  toGrid: false,
  toObject: false,
  gridSpacing: 10,
  ...over
});

describe('snapToGrid', () => {
  it('四舍五入到格点，正负两侧对称', () => {
    expect(snapToGrid({ x: 3.2, y: 1.7 }, 10)).toEqual({ x: 0, y: 0 });
    expect(snapToGrid({ x: 5.2, y: -1.7 }, 10)).toEqual({ x: 10, y: 0 });
    expect(snapToGrid({ x: -14.9, y: -15.1 }, 10)).toEqual({ x: -10, y: -20 });
  });

  it('网格原点参与换算，且结果不会是 -0（吸附坐标要写进 .gsb，符号位不该抖）', () => {
    expect(snapToGrid({ x: 3, y: -1 }, 10, { x: 1, y: 1 })).toEqual({ x: 1, y: 1 });
    expect(snapToGrid({ x: 12, y: -8 }, 10, { x: 2, y: 2 })).toEqual({ x: 12, y: -8 });
    expect(Object.is(snapToGrid({ x: -0.1, y: -0.1 }, 10).y, 0)).toBe(true);
  });

  it('间距非法时原样返回，不产生 NaN 坐标', () => {
    for (const s of [0, -3, NaN, Infinity]) {
      expect(snapToGrid({ x: 1.23, y: 4.56 }, s)).toEqual({ x: 1.23, y: 4.56 });
    }
  });
});

describe('snapPoint：三档开关', () => {
  const v = vp();

  it('enabled=false 时什么都不做，连网格也不吸', () => {
    const r = snapPoint(v, { x: 3.4, y: 3.4 }, opts({ enabled: true, toGrid: true }), []);
    expect(r.world).toEqual({ x: 0, y: 0 });
    const off = snapPoint(v, { x: 3.4, y: 3.4 }, opts({ enabled: false, toGrid: true, toObject: true }), [
      target(1, { kind: 'point', p: { x: 3.45, y: 3.4 } })
    ]);
    expect(off.kind).toBe('none');
    expect(off.world).toEqual({ x: 3.4, y: 3.4 });
    expect(off.marker).toBeNull();
    expect(off.shift).toBe(0);
  });

  it('只开网格：无条件取整，shift 是被挪动的世界距离', () => {
    const r = snapPoint(v, { x: 12.4, y: -7.6 }, opts({ toGrid: true, gridSpacing: 5 }), []);
    expect(r.kind).toBe('grid');
    expect(r.world).toEqual({ x: 10, y: -10 });
    expect(r.marker).toEqual({ x: 10, y: -10 });
    expect(r.objectId).toBeNull();
    expect(r.shift).toBeCloseTo(Math.hypot(2.4, 2.4), 12);
  });

  it('间距坏掉时退回不吸附而不是把坐标乘成 NaN', () => {
    const r = snapPoint(v, { x: 1.2, y: 3.4 }, opts({ toGrid: true, gridSpacing: 0 }), []);
    expect(r.kind).toBe('none');
    expect(r.world).toEqual({ x: 1.2, y: 3.4 });
  });

  it('只开对象：贴着现成的点就吸上去，离得远不动', () => {
    const targets = [target(7, { kind: 'point', p: { x: 2, y: 2 } })];
    const near = snapPoint(v, { x: 2 + 3 / v.scale, y: 2 }, opts({ toObject: true }), targets);
    expect(near.kind).toBe('object');
    expect(near.objectId).toBe(7);
    expect(near.world).toEqual({ x: 2, y: 2 });
    expect(near.marker).toEqual({ x: 2, y: 2 });
    const far = snapPoint(v, { x: 2 + 20 / v.scale, y: 2 }, opts({ toObject: true }), targets);
    expect(far.kind).toBe('none');
    expect(far.world).toEqual({ x: 2 + 20 / v.scale, y: 2 });
  });

  it('曲线吸附带上参数 t，供「在对象上作点」直接用', () => {
    const targets = [target(3, { kind: 'segment', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } })];
    const r = snapPoint(v, { x: 5, y: 1 / v.scale }, opts({ toObject: true }), targets);
    expect(r.kind).toBe('object');
    expect(r.objectId).toBe(3);
    expect(r.world).toEqual({ x: 5, y: 0 });
    expect(r.param).toBeCloseTo(0.5, 9);
  });

  it('点与线同时可吸时吸点（第 5 章的优先级在这里同样成立）', () => {
    const targets = [
      target(1, { kind: 'segment', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }),
      target(2, { kind: 'point', p: { x: 5, y: 0.02 } })
    ];
    const r = snapPoint(v, { x: 5, y: 0.02 + 1 / v.scale }, opts({ toObject: true }), targets);
    expect(r.objectId).toBe(2);
    expect(r.world).toEqual({ x: 5, y: 0.02 });
  });

  it('区域内部与文本不作吸附目标：它们没有「贴上去」的几何含义', () => {
    const targets = [
      target(1, { kind: 'circle', center: { x: 0, y: 0 }, r: 4 }, { filled: true }),
      target(2, { kind: 'measure', values: [1], text: '1', anchor: { x: 1, y: 1 } }, { textRectPx: { x: 20, y: -60, width: 80, height: 30 } })
    ];
    const r = snapPoint(v, { x: 1, y: 1 }, opts({ toObject: true, toGrid: true }), targets);
    expect(r.kind).toBe('grid');
    expect(r.objectId).toBeNull();
  });

  it('两个开关都开时对象优先于网格', () => {
    const targets = [target(9, { kind: 'point', p: { x: 10, y: 10 } })];
    const r = snapPoint(
      vp(2),
      { x: 10 + 0.4, y: 10 },
      opts({ toObject: true, toGrid: true, gridSpacing: 5 }),
      targets
    );
    expect(r.kind).toBe('object');
    expect(r.objectId).toBe(9);
    expect(r.world).toEqual({ x: 10, y: 10 });
  });

  it('对象吸附够不着时才落到网格', () => {
    const targets = [target(9, { kind: 'point', p: { x: 100, y: 100 } })];
    const r = snapPoint(v, { x: 2.4, y: -2.4 }, opts({ toObject: true, toGrid: true, gridSpacing: 10 }), targets);
    expect(r.kind).toBe('grid');
    expect(r.world).toEqual({ x: 0, y: 0 });
  });

  it('锁定对象不参与吸附（与命中测试同一口径）', () => {
    const targets = [target(1, { kind: 'point', p: { x: 1, y: 1 } }, { locked: true })];
    const r = snapPoint(v, { x: 1.02, y: 1 }, opts({ toObject: true }), targets);
    expect(r.kind).toBe('none');
  });

  it('容差可以按工具收紧：objectTolPx 传小后就吸不上', () => {
    // 半径设 1px：点的命中范围是「max(容差, 显示半径)」，不关掉半径就测不出容差本身
    const targets = [target(1, { kind: 'point', p: { x: 0, y: 0 } }, { pointRadiusPx: 1 })];
    const world = 0.1;
    const loose = snapPoint(v, { x: world, y: 0 }, opts({ toObject: true }), targets);
    const tight = snapPoint(v, { x: world, y: 0 }, opts({ toObject: true, objectTolPx: 2 }), targets);
    expect(loose.kind).toBe('object');
    expect(tight.kind).toBe('none');
  });
});
