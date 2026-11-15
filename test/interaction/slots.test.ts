import { describe, expect, it } from 'vitest';
import type { Geometry } from '../../src/core/geometry/geometry';
import { ObjType } from '../../src/core/objects/types';
import {
  describeSignature,
  nextSlot,
  slotAccepts,
  slotRejectReason,
  type Slot,
  type SlotKind
} from '../../src/interaction/slots';
import { arc, circle, line, measure, measurePair, P, point, poly, ray, seg, txt, vector } from '../core/helpers';

/**
 * 槽位判收的用例。每个 `SlotKind` 的边界都写两行：收的与不收的。
 * 之所以值得这么写：判收宽了，用户点完才被内核拒绝（错误在下一层）；判收窄了，合法构造被禁掉。
 * 两种都只能在测试里钉住，编译器看不出来。
 */

const ALL_KINDS: readonly SlotKind[] = [
  'point',
  'line',
  'curve',
  'circle',
  'arc',
  'polygon',
  'region',
  'path',
  'scalar',
  'radius',
  'finiteCurve',
  'vector',
  'shape',
  'mirror',
  'lineOrPoint',
  'pointOrCircle',
  'text'
];

const GEOMETRIES: readonly Geometry[] = [
  point(P(1, 2)),
  seg(P(0, 0), P(4, 0)),
  ray(P(0, 0), P(4, 0)),
  line(P(0, 0), P(4, 0)),
  vector(P(0, 0), P(3, 1)),
  circle(0, 0, 2),
  arc(0, 0, 2, 0, Math.PI / 2),
  poly(P(0, 0), P(2, 0), P(1, 2)),
  measure(3.5),
  measurePair(1, 2),
  txt(P(0, 0), 'abc')
];

describe('slotAccepts：每种槽位收什么', () => {
  it('槽位表是全覆盖的：新增 SlotKind 忘了写分支会在这里暴露（switch 无 default）', () => {
    // 这里的断言不是「结果是什么」，而是「每个组合都有确定答案且不抛」
    for (const kind of ALL_KINDS) {
      for (const g of GEOMETRIES) {
        expect(typeof slotAccepts(kind, g)).toBe('boolean');
      }
    }
  });

  it('point 只收点', () => {
    expect(slotAccepts('point', point(P(0, 0)))).toBe(true);
    expect(slotAccepts('point', seg(P(0, 0), P(1, 1)))).toBe(false);
  });

  it('line 收四种线类，不收圆与弧', () => {
    for (const g of [seg(P(0, 0), P(1, 1)), ray(P(0, 0), P(1, 1)), line(P(0, 0), P(1, 1)), vector(P(0, 0), P(1, 1))]) {
      expect(slotAccepts('line', g)).toBe(true);
    }
    expect(slotAccepts('line', circle(0, 0, 1))).toBe(false);
  });

  it('curve 比 line 多圆与弧，但不含多边形（边界是折线，求交另有口径）', () => {
    expect(slotAccepts('curve', circle(0, 0, 1))).toBe(true);
    expect(slotAccepts('curve', arc(0, 0, 1, 0, 1))).toBe(true);
    expect(slotAccepts('curve', poly(P(0, 0), P(1, 0), P(0, 1)))).toBe(false);
  });

  it('finiteCurve 只收能量出长度的：线段、向量、弧（射线/直线无限，圆该用周长）', () => {
    expect(slotAccepts('finiteCurve', seg(P(0, 0), P(3, 4)))).toBe(true);
    expect(slotAccepts('finiteCurve', vector(P(0, 0), P(3, 4)))).toBe(true);
    expect(slotAccepts('finiteCurve', arc(0, 0, 1, 0, 1))).toBe(true);
    expect(slotAccepts('finiteCurve', ray(P(0, 0), P(1, 0)))).toBe(false);
    expect(slotAccepts('finiteCurve', line(P(0, 0), P(1, 0)))).toBe(false);
    expect(slotAccepts('finiteCurve', circle(0, 0, 1))).toBe(false);
  });

  it('region 收面积/周长的三种宿主', () => {
    for (const g of [poly(P(0, 0), P(1, 0), P(0, 1)), circle(0, 0, 1), arc(0, 0, 1, 0, 1)]) {
      expect(slotAccepts('region', g)).toBe(true);
    }
    expect(slotAccepts('region', seg(P(0, 0), P(1, 1)))).toBe(false);
  });

  it('path 收一切有定义域的几何（点不是路径，轨迹与迭代也不是）', () => {
    expect(slotAccepts('path', seg(P(0, 0), P(1, 1)))).toBe(true);
    expect(slotAccepts('path', poly(P(0, 0), P(1, 0), P(0, 1)))).toBe(true);
    expect(slotAccepts('path', point(P(0, 0)))).toBe(false);
  });

  it('scalar 只收单值度量：坐标度量有两个值，不能当比值分子', () => {
    expect(slotAccepts('scalar', measure(2))).toBe(true);
    expect(slotAccepts('scalar', measurePair(1, 2))).toBe(false);
    expect(slotAccepts('scalar', point(P(0, 0)))).toBe(false);
  });

  it('radius 同时收点与单值度量（圆(圆心,半径) 的两条来路）', () => {
    expect(slotAccepts('radius', point(P(3, 4)))).toBe(true);
    expect(slotAccepts('radius', measure(5))).toBe(true);
    expect(slotAccepts('radius', seg(P(0, 0), P(1, 1)))).toBe(false);
  });

  it('vector 只收向量几何：线段同形但不能当位移（内核的判据一模一样）', () => {
    expect(slotAccepts('vector', vector(P(0, 0), P(1, 1)))).toBe(true);
    expect(slotAccepts('vector', seg(P(0, 0), P(1, 1)))).toBe(false);
  });

  it('mirror 只收点与线类（中心对称与轴对称），圆不能当镜像轴', () => {
    expect(slotAccepts('mirror', point(P(0, 0)))).toBe(true);
    expect(slotAccepts('mirror', line(P(0, 0), P(1, 0)))).toBe(true);
    expect(slotAccepts('mirror', circle(0, 0, 1))).toBe(false);
  });

  it('lineOrPoint 是中点第一槽：点或线类都收', () => {
    expect(slotAccepts('lineOrPoint', point(P(0, 0)))).toBe(true);
    expect(slotAccepts('lineOrPoint', seg(P(0, 0), P(1, 0)))).toBe(true);
    expect(slotAccepts('lineOrPoint', circle(0, 0, 1))).toBe(false);
  });

  it('pointOrCircle 是轨迹的被追踪槽：内核只画得出点轨迹与圆族边界', () => {
    expect(slotAccepts('pointOrCircle', point(P(0, 0)))).toBe(true);
    expect(slotAccepts('pointOrCircle', circle(0, 0, 1))).toBe(true);
    expect(slotAccepts('pointOrCircle', seg(P(0, 0), P(1, 0)))).toBe(false);
  });

  it('shape 是可变换的图形清单：点、线类、圆、弧、多边形、文本（度量与轨迹不是图形）', () => {
    for (const g of [point(P(0, 0)), seg(P(0, 0), P(1, 0)), circle(0, 0, 1), arc(0, 0, 1, 0, 1), poly(P(0, 0), P(1, 0), P(0, 1)), txt(P(0, 0), 'x')]) {
      expect(slotAccepts('shape', g)).toBe(true);
    }
    expect(slotAccepts('shape', measure(1))).toBe(false);
  });
});

describe('slotRejectReason：槽位种类之外的附加条件', () => {
  const closed = poly(P(0, 0), P(1, 0), P(0, 1));
  const open: Geometry = { kind: 'polygon', pts: [P(0, 0), P(1, 0), P(0, 1)], closed: false };

  it('种类不符先报 slot_kind', () => {
    const s: Slot = { kind: 'point', role: '点' };
    expect(slotRejectReason(s, circle(0, 0, 1), ObjType.CIRCLE_CP)).toBe('slot_kind');
    expect(slotRejectReason(s, point(P(0, 0)), ObjType.FREE_POINT)).toBeNull();
  });

  it('requires closed 时不闭合的多边形被拒（多边形内部不能是不闭合的边界）', () => {
    const s: Slot = { kind: 'polygon', role: '多边形', requires: 'closed' };
    expect(slotRejectReason(s, closed, ObjType.POLYGON)).toBeNull();
    expect(slotRejectReason(s, open, ObjType.POLYGON)).toBe('polygon_not_closed');
  });

  it('requires onPath 只认 POINT_ON_PATH 类型：同坐标的自由点不能当轨迹驱动者', () => {
    const s: Slot = { kind: 'point', role: '驱动点', requires: 'onPath' };
    expect(slotRejectReason(s, point(P(0, 0)), ObjType.POINT_ON_PATH)).toBeNull();
    expect(slotRejectReason(s, point(P(0, 0)), ObjType.FREE_POINT)).toBe('driver_not_on_path');
  });
});

describe('nextSlot 与状态栏文案', () => {
  const two: Slot[] = [
    { kind: 'point', role: '端点' },
    { kind: 'point', role: '端点' }
  ];
  const variadic: Slot[] = [{ kind: 'point', role: '顶点', variadic: true, min: 3 }];

  it('定长签名装满后返回 null', () => {
    expect(nextSlot(two, 0)?.role).toBe('端点');
    expect(nextSlot(two, 1)).not.toBeNull();
    expect(nextSlot(two, 2)).toBeNull();
    expect(nextSlot(two, 5)).toBeNull();
  });

  it('变长尾槽永远还差一个（多边形画到第 10 个顶点仍可继续，停止条件是 Enter）', () => {
    expect(nextSlot(variadic, 0)).not.toBeNull();
    expect(nextSlot(variadic, 3)).not.toBeNull();
    expect(nextSlot(variadic, 30)).not.toBeNull();
  });

  it('文案数的是必填槽：optional 槽不计入「还需几个」', () => {
    const withOptional: Slot[] = [
      { kind: 'lineOrPoint', role: '线段或第一端点' },
      { kind: 'point', role: '第二端点', optional: true }
    ];
    expect(describeSignature(withOptional, [])).toBe('还需 1 个：线段或第一端点');
    expect(describeSignature(withOptional, [1, 2])).toBe('参数齐备，按 Enter 或再点击完成构造');
  });

  it('变长槽的文案报已选个数而不是「还需 0 个」', () => {
    expect(describeSignature(variadic, [1, 2, 3])).toBe('已选 3 个，可继续追加顶点，按 Enter 完成');
  });
});
