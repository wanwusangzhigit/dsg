import { describe, expect, it } from 'vitest';
import type { Geometry } from '../../src/core/geometry/geometry';
import { pointAt } from '../../src/core/geometry/path';
import type { Vec2 } from '../../src/core/geometry/vec2';
import {
  HIT_PRIORITY_ORDER,
  hitCandidates,
  hitTest,
  projectOnGeometry,
  type HitTarget
} from '../../src/render/hit';
import { makeViewport, worldToScreen, type Viewport } from '../../src/render/viewport';
import { HIT_TOL_PX, POINT_HIT_MIN_PX } from '../../src/render/theme';

const SIZE = { width: 800, height: 600 };

function vp(scale = 40): Viewport {
  return makeViewport({ x: 0, y: 0 }, scale, SIZE);
}

/** 目标：默认 z_order 0、非填充 */
function target(id: number, geometry: Geometry, extra: Partial<HitTarget> = {}): HitTarget {
  return { id, geometry, zOrder: 0, filled: false, ...extra };
}

function point(p: Vec2): Geometry {
  return { kind: 'point', p };
}

/** 指针放在某个世界点上（命中测试收的是屏幕像素） */
function at(v: Viewport, world: Vec2): Vec2 {
  return worldToScreen(v, world);
}

describe('命中测试：容差与优先级', () => {
  const v = vp();

  it('点：容差内命中，容差外不命中，边界恰好算命中', () => {
    const t = [target(1, point({ x: 2, y: 3 }))];
    const tolWorld = HIT_TOL_PX / v.scale;
    expect(hitTest(v, t, at(v, { x: 2, y: 3 }))).toMatchObject({ id: 1, priority: 'point', distancePx: 0 });
    expect(hitTest(v, t, at(v, { x: 2 + tolWorld, y: 3 }))?.priority).toBe('point');
    expect(hitTest(v, t, at(v, { x: 2 + tolWorld * 1.01, y: 3 }))).toBeNull();
  });

  it('距离以像素报告：同一个世界偏移在 scale 翻倍后像素距离也翻倍', () => {
    // 半径设 0：点的 distancePx 记的是「超出显示范围多少」，这里要验的是像素换算本身
    const t = [target(1, point({ x: 0, y: 0 }), { pointRadiusPx: 0 })];
    const near = { x: 0.05, y: 0 };
    const d40 = hitTest(vp(40), t, worldToScreen(vp(40), near))!.distancePx;
    const d80 = hitTest(vp(80), t, worldToScreen(vp(80), near))!.distancePx;
    expect(d40).toBeCloseTo(2, 9);
    expect(d80).toBeCloseTo(4, 9);
  });

  it('显示半径大于容差的点，命中范围跟着半径走', () => {
    const t = [target(1, point({ x: 0, y: 0 }), { pointRadiusPx: 12 })];
    const far = { x: 10 / v.scale, y: 0 };
    expect(hitTest(v, t, at(v, far))?.priority).toBe('point');
    expect(hitTest(v, [target(1, point({ x: 0, y: 0 }), { pointRadiusPx: 1 })], at(v, far))).toBeNull();
    // 落在半径内距离记 0，不出现负数
    expect(hitTest(v, t, at(v, { x: 1 / v.scale, y: 0 }))!.distancePx).toBe(0);
    expect(POINT_HIT_MIN_PX).toBeLessThanOrEqual(HIT_TOL_PX);
  });

  it('文本压在点上时选中的是点（第 5 章的优先级），空白处才落到文本', () => {
    const v0 = vp();
    const t = [
      target(1, point({ x: 1, y: 1 }), { zOrder: 0 }),
      target(2, { kind: 'text', anchor: { x: 1, y: 1 }, text: 'M' }, { zOrder: 9, textRectPx: { x: 20, y: -60, width: 80, height: 24 } })
    ];
    expect(hitTest(v0, t, at(v0, { x: 1, y: 1 }))!.id).toBe(1);
    expect(hitTest(v0, t, at(v0, { x: 1.6, y: 1 }))!.id).toBe(2);
    expect(hitTest(v0, t, at(v0, { x: 5, y: 5 }))).toBeNull();
  });

  it('同优先级按 z_order 从顶到底，再按距离', () => {
    const t = [
      target(1, { kind: 'segment', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }, { zOrder: 1 }),
      target(2, { kind: 'segment', a: { x: 0, y: 0.02 }, b: { x: 10, y: 0.02 } }, { zOrder: 5 })
    ];
    expect(hitTest(v, t, at(v, { x: 5, y: 0 }))!.id).toBe(2);
    expect(hitCandidates(v, t, at(v, { x: 5, y: 0 })).map((h) => h.id)).toEqual([2, 1]);
  });

  it('优先级表就是第 5 章那四档，顺序不可调换', () => {
    expect(HIT_PRIORITY_ORDER).toEqual(['point', 'curve', 'interior', 'label']);
  });

  it('锁定对象不参与命中', () => {
    const t = [target(1, point({ x: 0, y: 0 }), { locked: true })];
    expect(hitTest(v, t, at(v, { x: 0, y: 0 }))).toBeNull();
  });

  it('没有包围盒的文本目标不可命中', () => {
    const t = [target(1, { kind: 'measure', values: [1], text: '1', anchor: { x: 0, y: 0 } })];
    expect(hitTest(v, t, at(v, { x: 0, y: 0 }))).toBeNull();
  });
});

describe('命中测试：线类', () => {
  const v = vp();
  const a = { x: 0, y: 0 };
  const b = { x: 4, y: 0 };

  it('线段两端不越过：越过端点的不命中，正上方的小偏移命中', () => {
    const t = [target(1, { kind: 'segment', a, b })];
    expect(hitTest(v, t, at(v, { x: 5, y: 0 }))).toBeNull();
    expect(hitTest(v, t, at(v, { x: -0.2, y: 0 }))).toBeNull();
    const h = hitTest(v, t, at(v, { x: 2, y: 0.05 }))!;
    expect(h.priority).toBe('curve');
    expect(h.nearestWorld).toEqual({ x: 2, y: 0 });
    expect(h.param).toBeCloseTo(0.5, 9);
  });

  it('射线从起点单向延伸：反向不命中，同向越过 b 仍命中', () => {
    const t = [target(1, { kind: 'ray', a, b })];
    expect(hitTest(v, t, at(v, { x: -1, y: 0 }))).toBeNull();
    expect(hitTest(v, t, at(v, { x: 100, y: 0.01 }))!.priority).toBe('curve');
  });

  it('直线双向无限：远离两端都能命中', () => {
    const t = [target(1, { kind: 'line', a, b })];
    expect(hitTest(v, t, at(v, { x: -1000, y: 0.01 }))!.priority).toBe('curve');
    expect(hitTest(v, t, at(v, { x: 5000, y: -0.02 }))!.priority).toBe('curve');
  });

  it('退化线段（两端重合）按点处理，不出现 NaN 最近点', () => {
    const t = [target(1, { kind: 'segment', a, b: a })];
    const h = hitTest(v, t, at(v, { x: 0.02, y: 0 }))!;
    expect(h.nearestWorld).toEqual(a);
    // paramOf 对两端重合的线段判 coincident，于是没有参数可给——这是「不能作宿主」而不是「坏了」
    expect(h.param).toBeNull();
  });

  it('斜线：最近点是垂足，参数在 [0,1]', () => {
    const t = [target(1, { kind: 'vector', a, b: { x: 4, y: 4 } })];
    const h = hitTest(v, t, at(v, { x: 2.1, y: 1.9 }))!;
    expect(h.nearestWorld.x).toBeCloseTo(2, 9);
    expect(h.nearestWorld.y).toBeCloseTo(2, 9);
    expect(h.param).toBeCloseTo(0.5, 9);
  });
});

describe('命中测试：圆、弧、多边形', () => {
  const v = vp();
  const circle: Geometry = { kind: 'circle', center: { x: 0, y: 0 }, r: 5 };

  it('圆周命中给出圆上最近点与 0..1 的参数，且参数与 pointAt 互逆', () => {
    const t = [target(1, circle)];
    const h = hitTest(v, t, at(v, { x: 5.1, y: 0 }))!;
    expect(h.priority).toBe('curve');
    expect(h.nearestWorld.x).toBeCloseTo(5, 9);
    expect(h.nearestWorld.y).toBeCloseTo(0, 9);
    const p = pointAt(circle, h.param!);
    expect(p.x).toBeCloseTo(h.nearestWorld.x, 9);
    expect(p.y).toBeCloseTo(h.nearestWorld.y, 9);
  });

  it('圆内与圆外都算不中：只有贴着环才算', () => {
    const t = [target(1, circle)];
    expect(hitTest(v, t, at(v, { x: 1, y: 1 }))).toBeNull();
    expect(hitTest(v, t, at(v, { x: 9, y: 0 }))).toBeNull();
  });

  it('填充圆改判内部：命中记 0 距离、优先级 interior，圆心也不例外', () => {
    const t = [target(1, circle, { filled: true })];
    const h = hitTest(v, t, at(v, { x: 0, y: 0 }))!;
    expect(h.priority).toBe('interior');
    expect(h.distancePx).toBe(0);
    expect(Number.isFinite(h.nearestWorld.x)).toBe(true);
    expect(hitTest(v, t, at(v, { x: 6, y: 0 }))).toBeNull();
  });

  it('弧：扫角内命中环，扫角外不命中；整圆弧全角度命中', () => {
    const arc: Geometry = { kind: 'arc', center: { x: 0, y: 0 }, r: 5, a0: 0, a1: Math.PI / 2 };
    const t = [target(1, arc)];
    expect(hitTest(v, t, at(v, { x: 5, y: 0.02 }))!.priority).toBe('curve');
    expect(hitTest(v, t, at(v, { x: 0, y: 5.02 }))!.priority).toBe('curve');
    expect(hitTest(v, t, at(v, { x: -3.6, y: 3.6 }))).toBeNull();
    const full: Geometry = { kind: 'arc', center: { x: 0, y: 0 }, r: 5, a0: 1, a1: 1 };
    expect(hitTest(v, [target(2, full)], at(v, { x: 0, y: -5.02 }))!.priority).toBe('curve');
  });

  it('扇形（填充弧）：半径内且角度内才算，越角的半径内不算', () => {
    const arc: Geometry = { kind: 'arc', center: { x: 0, y: 0 }, r: 5, a0: 0, a1: Math.PI / 2 };
    const t = [target(1, arc, { filled: true })];
    expect(hitTest(v, t, at(v, { x: 2, y: 2 }))!.priority).toBe('interior');
    expect(hitTest(v, t, at(v, { x: -2, y: 2 }))).toBeNull();
    expect(hitTest(v, t, at(v, { x: 4.5, y: 4.5 }))).toBeNull();
  });

  it('弓形（填充弧 + bow）：圆心那一侧不算，弦与弧之间才算', () => {
    const bow: Geometry = { kind: 'arc', center: { x: 0, y: 0 }, r: 5, a0: 0, a1: Math.PI / 2, bow: true };
    const t = [target(1, bow, { filled: true })];
    // 四分之一圆的弦是 x+y=5：(3.5,3.5) 在弦的弧侧，(2,2) 在圆心侧
    expect(hitTest(v, t, at(v, { x: 3.5, y: 3.5 }))!.priority).toBe('interior');
    expect(hitTest(v, t, at(v, { x: 2, y: 2 }))).toBeNull();
    expect(hitTest(v, t, at(v, { x: 0, y: 0 }))).toBeNull();
    expect(hitTest(v, t, at(v, { x: -2, y: 2 }))).toBeNull(); // 扫角外
    expect(hitTest(v, t, at(v, { x: 5.1, y: 0 }))).toBeNull(); // 圆外
  });

  it('优弓形（θ > π）包含圆心：弦判据的等号方向自动反转', () => {
    const bow: Geometry = { kind: 'arc', center: { x: 0, y: 0 }, r: 5, a0: 0, a1: (3 * Math.PI) / 2, bow: true };
    const t = [target(1, bow, { filled: true })];
    expect(hitTest(v, t, at(v, { x: 0, y: 0 }))!.priority).toBe('interior');
    expect(hitTest(v, t, at(v, { x: -4, y: 0 }))!.priority).toBe('interior');
    expect(hitTest(v, t, at(v, { x: 4, y: 4 }))).toBeNull(); // 圆外
  });

  it('多边形边界逐边取最近；填充时改判内外', () => {
    const tri: Geometry = {
      kind: 'polygon',
      pts: [{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 3, y: 5 }],
      closed: true
    };
    const t = [target(1, tri)];
    const h = hitTest(v, t, at(v, { x: 3, y: -0.05 }))!;
    expect(h.priority).toBe('curve');
    expect(h.nearestWorld).toEqual({ x: 3, y: 0 });
    expect(h.param).toBeCloseTo(0.5, 9);
    expect(hitTest(v, [target(1, tri, { filled: true })], at(v, { x: 3, y: 1 }))!.priority).toBe('interior');
    expect(hitTest(v, [target(1, tri, { filled: true })], at(v, { x: 9, y: 9 }))).toBeNull();
  });

  it('凹多边形用奇偶法：凹口里的点不算内部', () => {
    const arrow: Geometry = {
      kind: 'polygon',
      pts: [
        { x: 0, y: 0 },
        { x: 6, y: 0 },
        { x: 6, y: 2 },
        { x: 3, y: 1 },
        { x: 0, y: 2 }
      ],
      closed: true
    };
    const t = [target(1, arrow, { filled: true })];
    expect(hitTest(v, t, at(v, { x: 1, y: 1 }))!.priority).toBe('interior');
    expect(hitTest(v, t, at(v, { x: 3, y: 1.5 }))).toBeNull();
  });

  it('顶点水平线上的进出判定不重复计数（奇偶法的经典边界）', () => {
    const tri: Geometry = { kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 2, y: 2 }], closed: true };
    const t = [target(1, tri, { filled: true })];
    expect(hitTest(v, t, at(v, { x: 2, y: 1.999999 }))!.priority).toBe('interior');
    expect(hitTest(v, t, at(v, { x: 2, y: 0 }))!.priority).toBe('interior');
  });
});

describe('命中测试：聚合几何', () => {
  const v = vp();

  it('轨迹取最近的那条曲线', () => {
    const locus: Geometry = {
      kind: 'locus',
      curves: [
        [{ x: -10, y: 0 }, { x: 10, y: 0 }],
        [{ x: -10, y: 3 }, { x: 10, y: 3 }]
      ]
    };
    const h = hitTest(v, [target(1, locus)], at(v, { x: 0, y: 2.95 }))!;
    expect(h.priority).toBe('curve');
    expect(h.nearestWorld).toEqual({ x: 0, y: 3 });
    expect(hitTest(v, [target(1, locus)], at(v, { x: 0, y: 1.5 }))).toBeNull();
  });

  it('闭合轨迹曲线（首尾同点）补上末边', () => {
    const square: Geometry = {
      kind: 'locus',
      curves: [[{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }, { x: 0, y: 0 }]]
    };
    expect(hitTest(v, [target(1, square)], at(v, { x: 0.02, y: 1 }))!.priority).toBe('curve');
    const open: Geometry = { kind: 'locus', curves: [[{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }]] };
    expect(hitTest(v, [target(1, open)], at(v, { x: 0.02, y: 1 }))).toBeNull();
  });

  it('迭代：命中展开层里的点，但 id 是迭代对象自己（第 9 节 #35）', () => {
    const iter: Geometry = {
      kind: 'iteration',
      levels: [[{ kind: 'point', p: { x: 1, y: 1 } }, { kind: 'point', p: { x: 2, y: 2 } }]]
    };
    const h = hitTest(v, [target(7, iter)], at(v, { x: 2, y: 2 }))!;
    expect(h.id).toBe(7);
    expect(h.priority).toBe('point');
    expect(h.nearestWorld).toEqual({ x: 2, y: 2 });
  });

  it('迭代的两个层级都参与：先命中的层级不能挡后面的', () => {
    const iter: Geometry = {
      kind: 'iteration',
      levels: [
        [{ kind: 'segment', a: { x: 0, y: 5 }, b: { x: 1, y: 5 } }],
        [{ kind: 'point', p: { x: 0.5, y: 0 } }]
      ]
    };
    expect(hitTest(v, [target(3, iter)], at(v, { x: 0.5, y: 0 }))!.priority).toBe('point');
  });
});

describe('projectOnGeometry（吸附与「在对象上作点」共用）', () => {
  const p = { x: 3, y: 3 };

  it('线类给垂足，圆给环上点，多边形给最近边上的点', () => {
    expect(projectOnGeometry({ kind: 'segment', a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }, p)).toEqual({ x: 3, y: 0 });
    expect(projectOnGeometry({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 1, y: 1 } }, p)).toEqual({ x: 3, y: 3 });
    const onCircle = projectOnGeometry({ kind: 'circle', center: { x: 0, y: 0 }, r: 5 }, p)!;
    expect(Math.hypot(onCircle.x, onCircle.y)).toBeCloseTo(5, 9);
    const tri: Geometry = { kind: 'polygon', pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }], closed: true };
    // 三角形三条边到 (3,3) 的距离分别是 3、2.83、3 ⇒ 最近的是斜边；换成贴着底边的点才该落在 y=0
    expect(projectOnGeometry(tri, { x: 3, y: 3 })!.y).toBeCloseTo(5, 9);
    expect(projectOnGeometry(tri, { x: 3, y: 0.2 })).toEqual({ x: 3, y: 0 });
  });

  it('弧在扫角外时给较近的端点，与 paramOf 的夹取一致', () => {
    const arc: Geometry = { kind: 'arc', center: { x: 0, y: 0 }, r: 5, a0: 0, a1: Math.PI / 2 };
    // fromAngle(π/2) 的 x 是 6e-17 量级，所以按分量比而不是 toEqual
    const a = projectOnGeometry(arc, { x: -5, y: -0.2 })!;
    expect(a.x).toBeCloseTo(0, 12);
    expect(a.y).toBeCloseTo(5, 12);
    const b = projectOnGeometry(arc, { x: 4.9, y: -0.9 })!;
    expect(b.x).toBeCloseTo(5, 12);
    expect(b.y).toBeCloseTo(0, 12);
  });

  it('点与轨迹给出最近点；度量/文本/按钮不作为吸附宿主', () => {
    expect(projectOnGeometry({ kind: 'point', p: { x: 1, y: 1 } }, p)).toEqual({ x: 1, y: 1 });
    const locus: Geometry = { kind: 'locus', curves: [[{ x: 0, y: 0 }, { x: 4, y: 0 }], [{ x: 0, y: 6 }, { x: 4, y: 6 }]] };
    expect(projectOnGeometry(locus, { x: 3, y: 4 })).toEqual({ x: 3, y: 6 });
    expect(projectOnGeometry({ kind: 'measure', values: [1], text: '1', anchor: p }, p)).toBeNull();
    expect(projectOnGeometry({ kind: 'text', anchor: p, text: 'x' }, p)).toBeNull();
    expect(projectOnGeometry({ kind: 'button', anchor: p, label: 'B' }, p)).toBeNull();
  });
});
