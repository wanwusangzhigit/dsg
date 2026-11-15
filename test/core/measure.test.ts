import { describe, it, expect } from 'vitest';
import { geometryEquals } from '../../src/core/geometry/geometry';
import { evaluate } from '../../src/core/objects/evaluate';
import { ObjType } from '../../src/core/objects/types';
import type { Params } from '../../src/core/objects/params';
import type { Geometry, ArcGeom, MeasureGeom, PolygonGeom } from '../../src/core/geometry/geometry';
import type { Vec2 } from '../../src/core/geometry/vec2';
import type { AngleUnit } from '../../src/core/geometry/measure';
import {
  angleAtVertex,
  arcLength,
  bowArea,
  bowPerimeter,
  ccwAngleAtVertex,
  circleArea,
  clampDecimals,
  formatAngle,
  formatNumber,
  formatPair,
  MAX_DECIMALS,
  polygonPerimeter,
  polygonSignedArea,
  sectorArea,
  slopeOf
} from '../../src/core/geometry/measure';
import {
  arc,
  circle,
  expectErr,
  expectNear,
  expectOk,
  expectVec,
  line,
  measure,
  point,
  ray,
  seg,
  whyOf
} from './helpers';

const V = (x: number, y: number): Vec2 => ({ x, y });

/** MEASURE_* 的 payload（除角度外形状都相同） */
const mP = (type: ObjType, decimals = 2, anchor = V(0, 0)): Params => ({ type, value: { decimals, anchor } } as Params);
const noParams = (type: ObjType): Params => ({ type, value: {} } as Params);
const aP = (decimals = 2, fullCircle = false, angleUnit: AngleUnit = 'deg', anchor = V(0, 0)): Params => ({
  type: ObjType.MEASURE_ANGLE,
  value: { decimals, anchor, angleUnit, fullCircle }
});

const asMeasure = (g: Geometry): { v: number[]; text: string; anchor: Vec2 } => {
  if (g.kind !== 'measure') throw new Error(`期望 measure，实际 ${g.kind}`);
  const m = g as MeasureGeom;
  return { v: [...m.values], text: m.text, anchor: m.anchor };
};

const measureOf = (type: ObjType, parents: readonly Geometry[], params: Params) =>
  asMeasure(expectOk(evaluate(type, parents, params)));

const poly = (...pts: Vec2[]): PolygonGeom => ({ kind: 'polygon', pts, closed: true });

describe('度量公式：多边形', () => {
  it('3-4-5 直角三角形的周长与面积', () => {
    const t = [V(0, 0), V(3, 0), V(0, 4)];
    expectNear(polygonPerimeter(t), 12);
    // 逆时针（(0,0)→(3,0)→(0,4) 的叉积为正）→ 鞋带公式给正面积
    expectNear(polygonSignedArea(t), 6);
    expectNear(polygonSignedArea([t[2]!, t[1]!, t[0]!]), -6);
  });

  it('自交多边形给出代数和（蝴蝶形两叶相消为 0）', () => {
    expectNear(polygonSignedArea([V(0, 0), V(1, 0), V(0, 1), V(1, 1)]), 0);
  });

  it('四边形面积：单位正方形 = 1', () => {
    expectNear(polygonSignedArea([V(0, 0), V(2, 0), V(2, 2), V(0, 2)]), 4);
    expectNear(polygonPerimeter([V(0, 0), V(2, 0), V(2, 2), V(0, 2)]), 8);
  });

  it('面积对整体平移不变（鞋带求和必须含末→首的闭合边）', () => {
    const tri = [V(1.5, -2), V(6.5, 1), V(3, 5)];
    const shifted = tri.map((p) => V(p.x + 1000, p.y - 700));
    // 顶点逆时针排列，有向面积为正：½[(6.5−1.5)(5+2) − (3−1.5)(1+2)] = 15.25
    expectNear(polygonSignedArea(tri), 15.25, 1e-12);
    expectNear(polygonSignedArea(shifted), 15.25, 1e-9);
    expectNear(polygonPerimeter(tri), Math.hypot(5, 3) + Math.hypot(-3.5, 4) + Math.hypot(-1.5, -7));
  });

  it('少于 3 个顶点没有面积可言 → 0', () => {
    expect(polygonSignedArea([V(0, 0), V(1, 1)])).toBe(0);
    expect(polygonSignedArea([])).toBe(0);
  });
});

describe('度量公式：角度', () => {
  it('angleAtVertex 落在 [0, π]，ccwAngleAtVertex 落在 [0, 2π)', () => {
    const o = V(0, 0);
    expectNear(expectOk(angleAtVertex(V(1, 0), o, V(0, 1))), Math.PI / 2);
    expectNear(expectOk(ccwAngleAtVertex(V(1, 0), o, V(0, 1))), Math.PI / 2);
    // 同一个角，换边顺序：无向夹角不变，逆时针张开量变成 360°−90°
    expectNear(expectOk(angleAtVertex(V(0, 1), o, V(1, 0))), Math.PI / 2);
    expectNear(expectOk(ccwAngleAtVertex(V(0, 1), o, V(1, 0))), (3 * Math.PI) / 2);
  });

  it('60° 角', () => {
    expectNear(expectOk(angleAtVertex(V(1, 0), V(0, 0), V(0.5, Math.sqrt(3) / 2))), Math.PI / 3, 1e-12);
  });

  it('顶点与边上点重合 → coincident', () => {
    expectErr(angleAtVertex(V(1, 1), V(1, 1), V(2, 0)), 'coincident');
    expectErr(ccwAngleAtVertex(V(0, 0), V(1, 1), V(1, 1)), 'coincident');
  });

  it('平角 / 零角仍给出确定值（不视为退化，避免拖动时抖动）', () => {
    expectNear(expectOk(angleAtVertex(V(-1, 0), V(0, 0), V(1, 0))), Math.PI);
    expectNear(expectOk(angleAtVertex(V(1, 0), V(0, 0), V(2, 0))), 0);
  });
});

describe('度量公式：弧与圆', () => {
  const q = arc(0, 0, 2, 0, Math.PI / 2);

  it('四分之一弧：弧长 rθ、扇形面积 ½r²θ', () => {
    expectNear(arcLength(q), Math.PI);
    expectNear(sectorArea(q), Math.PI);
    expectNear(circleArea(2), 4 * Math.PI);
  });

  it('整圆弧（首尾同角）按 2π 计，与圆的口径一致', () => {
    const full = arc(1, -2, 3, 0.7, 0.7);
    expectNear(arcLength(full), 2 * Math.PI * 3);
    expectNear(sectorArea(full), circleArea(3));
  });

  it('整圆弧（a1 比 a0 大 2π）同样按 2π 计', () => {
    const full = arc(0, 0, 5, 0, Math.PI * 2);
    expectNear(arcLength(full), 2 * Math.PI * 5);
  });
});

describe('度量公式：斜率与尺度无关性', () => {
  it('斜率 dy/dx', () => {
    expectNear(expectOk(slopeOf(V(0, 0), V(1, 2))), 2);
    expectNear(expectOk(slopeOf(V(1, 2), V(0, 0))), 2);
    expectNear(expectOk(slopeOf(V(0, 0), V(4, -1))), -0.25);
  });

  it('竖直线段 → out_of_domain，且与坐标绝对大小无关', () => {
    expectErr(slopeOf(V(3, 0), V(3, 7)), 'out_of_domain');
    // 大坐标下的竖直线：|dx| = 0，判据用线段自身长度为尺度，不会因 1e12 的坐标而失效
    expectErr(slopeOf(V(1e12, 1e12), V(1e12, 1e12 + 5)), 'out_of_domain');
    // 同样尺度下真正倾斜的线仍必须可测（证明不是「大坐标一律拒绝」）
    expectNear(expectOk(slopeOf(V(1e12, 1e12), V(1e12 + 3, 1e12 + 6))), 2);
    // 近乎竖直但确实有斜率：dx = 1e-3 相对长度 5 远大于 REL_EPS
    expectNear(expectOk(slopeOf(V(0, 0), V(1e-3, 5))), 5000, 1e-6);
  });
});

describe('度量文本格式化', () => {
  it('decimals 夹到 [0, MAX_DECIMALS]，非法值回落 0', () => {
    expect(clampDecimals(2)).toBe(2);
    expect(clampDecimals(2.9)).toBe(2);
    expect(clampDecimals(-3)).toBe(0);
    expect(clampDecimals(Number.NaN)).toBe(0);
    expect(clampDecimals(999)).toBe(MAX_DECIMALS);
    expect(clampDecimals(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('按小数位取整，-0 归一为正零', () => {
    expect(formatNumber(3.14159, 3)).toBe('3.142');
    expect(formatNumber(3.14159, 0)).toBe('3');
    expect(formatNumber(1.5, 2)).toBe('1.50');
    expect(formatNumber(-0, 2)).toBe('0.00');
    expect(formatNumber(-0.001, 2)).toBe('0.00');
    expect(formatNumber(-1.5, 1)).toBe('-1.5');
    expect(formatNumber(0.5, 99)).toBe('0.500000000000000');
  });

  it('坐标对文本', () => {
    expect(formatPair(1, -2, 2)).toBe('(1.00, -2.00)');
    expect(formatPair(0, 0, 0)).toBe('(0, 0)');
  });

  it('角度文本：度带后缀，弧度不带（values 始终存弧度）', () => {
    expect(formatAngle(Math.PI / 3, 'deg', 2)).toBe('60.00°');
    expect(formatAngle(Math.PI / 3, 'rad', 2)).toBe('1.05');
    expect(formatAngle(0, 'deg', 1)).toBe('0.0°');
    expect(formatAngle(Math.PI, 'deg', 0)).toBe('180°');
  });
});

describe('POLYGON 与内部对象', () => {
  const tri = [point(V(0, 0)), point(V(3, 0)), point(V(0, 4))];

  it('n ≥ 3 生成闭合多边形', () => {
    const g = expectOk(evaluate(ObjType.POLYGON, tri, mP(ObjType.POLYGON)));
    if (g.kind !== 'polygon') throw new Error('应为 polygon');
    expect(g.closed).toBe(true);
    expect(g.pts.length).toBe(3);
    expectVec(g.pts[1]!, V(3, 0));
  });

  it('空 payload 也必须是本类型的 Params', () => {
    // POLYGON 的 payload 为空，因此不读 params；MEASURE_* 读 payload，类型不符即数据损坏
    expectErr(evaluate(ObjType.MEASURE_LENGTH, [seg(V(0, 0), V(3, 4))], mP(ObjType.MEASURE_AREA)), 'invalid_input');
  });

  it('顶点不足 3 个 → invalid_input（结构错误，不是几何退化）', () => {
    const e = expectErr(evaluate(ObjType.POLYGON, tri.slice(0, 2), mP(ObjType.POLYGON)), 'invalid_input');
    expect(whyOf(e)).toBe('polygon_needs_3_vertices');
  });

  it('父对象不是点 → unsupported', () => {
    expectErr(evaluate(ObjType.POLYGON, [point(V(0, 0)), seg(V(0, 0), V(1, 1)), point(V(1, 0))], mP(ObjType.POLYGON)), 'unsupported');
  });

  it('共线顶点仍合法（面积为 0 的确定值），避免拖动穿过共线时抖动', () => {
    const flat = expectOk(
      evaluate(ObjType.POLYGON, [point(V(0, 0)), point(V(1, 0)), point(V(2, 0))], mP(ObjType.POLYGON))
    );
    const area = measureOf(ObjType.MEASURE_AREA, [flat], mP(ObjType.MEASURE_AREA));
    expect(area.text).toBe('0.00');
    expectNear(area.v[0]!, 0);
  });

  it('多边形内部 = 宿主边界几何；宿主类型必须匹配', () => {
    const p = expectOk(evaluate(ObjType.POLYGON, tri, mP(ObjType.POLYGON)));
    const inner = expectOk(evaluate(ObjType.POLYGON_INTERIOR, [p], mP(ObjType.POLYGON_INTERIOR)));
    expect(inner.kind).toBe('polygon');
    expectErr(
      evaluate(ObjType.POLYGON_INTERIOR, [circle(0, 0, 1)], mP(ObjType.POLYGON_INTERIOR)),
      'unsupported'
    );
    expectErr(evaluate(ObjType.POLYGON_INTERIOR, [], mP(ObjType.POLYGON_INTERIOR)), 'missing_parent');
  });

  it('圆内部 / 扇形内部', () => {
    const c = circle(1, 1, 3);
    expect(expectOk(evaluate(ObjType.CIRCLE_INTERIOR, [c], mP(ObjType.CIRCLE_INTERIOR))).kind).toBe('circle');
    const a = arc(0, 0, 2, 0, 1);
    expect(expectOk(evaluate(ObjType.SECTOR_INTERIOR, [a], mP(ObjType.SECTOR_INTERIOR))).kind).toBe('arc');
    expectErr(evaluate(ObjType.CIRCLE_INTERIOR, [a], mP(ObjType.CIRCLE_INTERIOR)), 'unsupported');
    expectErr(evaluate(ObjType.SECTOR_INTERIOR, [c], mP(ObjType.SECTOR_INTERIOR)), 'unsupported');
  });
});

describe('MEASURE_LENGTH / MEASURE_DISTANCE', () => {
  it('线段与向量长度', () => {
    expect(measureOf(ObjType.MEASURE_LENGTH, [seg(V(0, 0), V(3, 4))], mP(ObjType.MEASURE_LENGTH)).text).toBe('5.00');
    const arrow: Geometry = { kind: 'vector', a: V(1, 1), b: V(1, 5) };
    expectNear(measureOf(ObjType.MEASURE_LENGTH, [arrow], mP(ObjType.MEASURE_LENGTH)).v[0]!, 4);
  });

  it('弧长走弧的扫角口径', () => {
    const m = measureOf(ObjType.MEASURE_LENGTH, [arc(0, 0, 2, 0, Math.PI / 2)], mP(ObjType.MEASURE_LENGTH));
    expectNear(m.v[0]!, Math.PI);
    expect(m.text).toBe('3.14');
  });

  it('无限曲线与圆各有明确说法', () => {
    expectErr(evaluate(ObjType.MEASURE_LENGTH, [line(V(0, 0), V(1, 0))], mP(ObjType.MEASURE_LENGTH)), 'unsupported');
    expectErr(evaluate(ObjType.MEASURE_LENGTH, [ray(V(0, 0), V(1, 0))], mP(ObjType.MEASURE_LENGTH)), 'unsupported');
    const e = expectErr(
      evaluate(ObjType.MEASURE_LENGTH, [circle(0, 0, 1)], mP(ObjType.MEASURE_LENGTH)),
      'unsupported'
    );
    expect(whyOf(e)).toBe('circle_use_perimeter');
  });

  it('两点距离：重合点给出 0（确定值，不是退化）', () => {
    const m = measureOf(ObjType.MEASURE_DISTANCE, [point(V(2, 2)), point(V(2, 2))], mP(ObjType.MEASURE_DISTANCE));
    expect(m.text).toBe('0.00');
    expectNear(m.v[0]!, 0);
  });

  it('距离的父对象必须是点', () => {
    expectErr(
      evaluate(ObjType.MEASURE_DISTANCE, [point(V(0, 0)), seg(V(0, 0), V(1, 1))], mP(ObjType.MEASURE_DISTANCE)),
      'unsupported'
    );
  });
});

describe('MEASURE_ANGLE', () => {
  it('三点角，顶点在 parents[1]，默认十进制显示', () => {
    const m = measureOf(
      ObjType.MEASURE_ANGLE,
      [point(V(1, 0)), point(V(0, 0)), point(V(0, 1))],
      aP(2, false, 'deg')
    );
    expect(m.text).toBe('90.00°');
    expectNear(m.v[0]!, Math.PI / 2);
  });

  it('弧度制：values 仍是弧度，文本不带后缀', () => {
    const m = measureOf(ObjType.MEASURE_ANGLE, [point(V(1, 0)), point(V(0, 0)), point(V(0, 1))], aP(4, false, 'rad'));
    expect(m.text).toBe('1.5708');
  });

  it('fullCircle：0°–360° 口径按逆时针张开量', () => {
    const narrow = measureOf(ObjType.MEASURE_ANGLE, [point(V(0, 1)), point(V(0, 0)), point(V(1, 0))], aP(1, false));
    expect(narrow.text).toBe('90.0°');
    const reflex = measureOf(ObjType.MEASURE_ANGLE, [point(V(0, 1)), point(V(0, 0)), point(V(1, 0))], aP(1, true));
    expect(reflex.text).toBe('270.0°');
  });

  it('弧的圆心角覆盖 2.5 的「弧度」：整圆弧为 2π', () => {
    const m = measureOf(ObjType.MEASURE_ANGLE, [arc(0, 0, 1, 0.5, 0.5)], aP(2, false, 'deg'));
    expectNear(m.v[0]!, Math.PI * 2);
    expect(m.text).toBe('360.00°');
  });

  it('退化：顶点与边上点重合 → coincident', () => {
    expectErr(
      evaluate(ObjType.MEASURE_ANGLE, [point(V(0, 0)), point(V(0, 0)), point(V(1, 0))], aP()),
      'coincident'
    );
  });

  it('payload 类型不符 → invalid_input', () => {
    expectErr(
      evaluate(ObjType.MEASURE_ANGLE, [point(V(1, 0)), point(V(0, 0)), point(V(0, 1))], mP(ObjType.MEASURE_COORD)),
      'invalid_input'
    );
  });
});

describe('MEASURE_AREA / MEASURE_PERIMETER', () => {
  it('面积取绝对值：顶点顺序不改变结果', () => {
    const ccw = poly(V(0, 0), V(3, 0), V(0, 4));
    const cw = poly(V(0, 4), V(3, 0), V(0, 0));
    expect(measureOf(ObjType.MEASURE_AREA, [ccw], mP(ObjType.MEASURE_AREA)).v[0]).toBeCloseTo(6, 12);
    expect(measureOf(ObjType.MEASURE_AREA, [cw], mP(ObjType.MEASURE_AREA)).text).toBe('6.00');
  });

  it('圆面积 / 扇形面积 / 整圆弧与圆同口径', () => {
    expect(measureOf(ObjType.MEASURE_AREA, [circle(0, 0, 2)], mP(ObjType.MEASURE_AREA)).text).toBe('12.57');
    expectNear(measureOf(ObjType.MEASURE_AREA, [arc(0, 0, 2, 0, Math.PI / 2)], mP(ObjType.MEASURE_AREA)).v[0]!, Math.PI);
    expectNear(
      measureOf(ObjType.MEASURE_AREA, [arc(0, 0, 2, 1, 1)], mP(ObjType.MEASURE_AREA)).v[0]!,
      circleArea(2)
    );
  });

  it('周长：多边形补上末→首的边', () => {
    expect(measureOf(ObjType.MEASURE_PERIMETER, [poly(V(0, 0), V(3, 0), V(0, 4))], mP(ObjType.MEASURE_PERIMETER)).text).toBe(
      '12.00'
    );
    expect(measureOf(ObjType.MEASURE_PERIMETER, [circle(0, 0, 1)], mP(ObjType.MEASURE_PERIMETER)).text).toBe('6.28');
  });

  it('弧的周长是封闭扇形边界（曲线 + 两条半径），与弧长不同', () => {
    const m = measureOf(ObjType.MEASURE_PERIMETER, [arc(0, 0, 2, 0, Math.PI / 2)], mP(ObjType.MEASURE_PERIMETER));
    expectNear(m.v[0]!, Math.PI + 4);
    const l = measureOf(ObjType.MEASURE_LENGTH, [arc(0, 0, 2, 0, Math.PI / 2)], mP(ObjType.MEASURE_LENGTH));
    expectNear(l.v[0]!, Math.PI);
  });

  /** 弓形（2.3 / 第 7.4 节）：与扇形共用一条弧，边界换成弦，面积 = ½r²(θ − sinθ) */
  describe('弓形内部', () => {
    const bow = (a0: number, a1: number): ArcGeom => ({ ...arc(0, 0, 2, a0, a1), bow: true });

    it('面积 = 扇形 − 圆心三角形：直角弓形、半圆、优弓形三个尺度都对', () => {
      const quarter = bow(0, Math.PI / 2);
      expectNear(bowArea(quarter), Math.PI - 2);
      expectNear(sectorArea(quarter) - bowArea(quarter), 2); // ½r²sinθ = 2
      expectNear(bowArea(bow(0, Math.PI)), 2 * Math.PI); // 半圆：弦过圆心，三角形为 0
      const major = bow(0, (3 * Math.PI) / 2);
      expectNear(bowArea(major), 3 * Math.PI + 2); // sinθ = −1，优弓形大于半圆
      expect(bowArea(major)).toBeGreaterThan(bowArea(bow(0, Math.PI)));
    });

    it('θ = 2π 时弓形退化成整圆，面积与周长都与圆相同', () => {
      const full = bow(0, Math.PI * 2);
      expectNear(bowArea(full), circleArea(2));
      expectNear(bowPerimeter(full), 2 * Math.PI * 2);
    });

    it('周长 = 弧长 + 弦长（弦长 2r·sin(θ/2)），不是两条半径', () => {
      expectNear(bowPerimeter(bow(0, Math.PI / 2)), Math.PI + 2 * Math.SQRT2);
      expectNear(bowPerimeter(bow(0, Math.PI)), 2 * Math.PI + 4); // 半圆弦 = 直径
    });

    it('求值器给 arc 打上 bow 标记；非 arc 父对象明确 unsupported', () => {
      const g = expectOk(evaluate(ObjType.BOW_INTERIOR, [arc(0, 0, 2, 0, 1)], noParams(ObjType.BOW_INTERIOR)));
      expect(g.kind).toBe('arc');
      expect((g as ArcGeom).bow).toBe(true);
      const e = expectErr(evaluate(ObjType.BOW_INTERIOR, [circle(0, 0, 2)], noParams(ObjType.BOW_INTERIOR)), 'unsupported');
      expect(e.detail?.['got']).toBe('circle');
    });

    it('geometryEquals 把 bow 标记算进逐位比较（3.3 恢复判据不能漏）', () => {
      expect(geometryEquals(bow(0, 1), arc(0, 0, 2, 0, 1))).toBe(false);
      expect(geometryEquals(bow(0, 1), bow(0, 1))).toBe(true);
    });

    it('MEASURE_AREA / MEASURE_PERIMETER 认得 bow 标记，与裸弧给出不同答案', () => {
      const plain = arc(0, 0, 2, 0, Math.PI / 2);
      const b = bow(0, Math.PI / 2);
      expectNear(measureOf(ObjType.MEASURE_AREA, [b], mP(ObjType.MEASURE_AREA)).v[0]!, Math.PI - 2);
      expectNear(measureOf(ObjType.MEASURE_AREA, [plain], mP(ObjType.MEASURE_AREA)).v[0]!, Math.PI);
      expectNear(measureOf(ObjType.MEASURE_PERIMETER, [b], mP(ObjType.MEASURE_PERIMETER)).v[0]!, Math.PI + 2 * Math.SQRT2);
      expectNear(measureOf(ObjType.MEASURE_PERIMETER, [plain], mP(ObjType.MEASURE_PERIMETER)).v[0]!, Math.PI + 4);
    });
  });

  it('没有面积/周长含义的宿主 → unsupported', () => {
    expectErr(
      evaluate(ObjType.MEASURE_AREA, [seg(V(0, 0), V(1, 1))], mP(ObjType.MEASURE_AREA)),
      'unsupported'
    );
    expectErr(
      evaluate(ObjType.MEASURE_PERIMETER, [point(V(0, 0))], mP(ObjType.MEASURE_PERIMETER)),
      'unsupported'
    );
  });
});

describe('MEASURE_COORD / MEASURE_SLOPE / MEASURE_RATIO', () => {
  it('坐标度量给出两个值与 (x, y) 文本', () => {
    const m = measureOf(ObjType.MEASURE_COORD, [point(V(1.5, -2))], mP(ObjType.MEASURE_COORD));
    expect(m.v).toEqual([1.5, -2]);
    expect(m.text).toBe('(1.50, -2.00)');
  });

  it('斜率：普通线与竖直线', () => {
    expect(measureOf(ObjType.MEASURE_SLOPE, [line(V(0, 0), V(2, 1))], mP(ObjType.MEASURE_SLOPE)).text).toBe('0.50');
    const e = expectErr(
      evaluate(ObjType.MEASURE_SLOPE, [line(V(0, 0), V(0, 5))], mP(ObjType.MEASURE_SLOPE)),
      'out_of_domain'
    );
    expect(whyOf(e)).toBe('vertical_line');
    expectErr(evaluate(ObjType.MEASURE_SLOPE, [circle(0, 0, 1)], mP(ObjType.MEASURE_SLOPE)), 'unsupported');
  });

  it('比值：两个标量度量相除', () => {
    expect(measureOf(ObjType.MEASURE_RATIO, [measure(6), measure(4)], mP(ObjType.MEASURE_RATIO)).text).toBe('1.50');
    expect(measureOf(ObjType.MEASURE_RATIO, [measure(0), measure(4)], mP(ObjType.MEASURE_RATIO)).text).toBe('0.00');
  });

  it('比值：分母相对分子可忽略 → undefined_expression（尺度无关）', () => {
    const e = expectErr(
      evaluate(ObjType.MEASURE_RATIO, [measure(6), measure(0)], mP(ObjType.MEASURE_RATIO)),
      'undefined_expression'
    );
    expect(whyOf(e)).toBe('zero_divisor');
    // 1e-13 相对 6 已在 REL_EPS 之下
    expectErr(
      evaluate(ObjType.MEASURE_RATIO, [measure(6), measure(1e-13)], mP(ObjType.MEASURE_RATIO)),
      'undefined_expression'
    );
    // 0/0 同样无定义
    expectErr(
      evaluate(ObjType.MEASURE_RATIO, [measure(0), measure(0)], mP(ObjType.MEASURE_RATIO)),
      'undefined_expression'
    );
    // 但小分母不等于零分母：与分子同尺度时才成立
    expectNear(measureOf(ObjType.MEASURE_RATIO, [measure(1e-12), measure(1e-12)], mP(ObjType.MEASURE_RATIO)).v[0]!, 1);
  });

  it('比值：父对象必须是单值度量', () => {
    expectErr(
      evaluate(ObjType.MEASURE_RATIO, [seg(V(0, 0), V(3, 4)), measure(4)], mP(ObjType.MEASURE_RATIO)),
      'unsupported'
    );
    const e = expectErr(
      evaluate(
        ObjType.MEASURE_RATIO,
        [{ kind: 'measure', values: [1, 2], text: '(1, 2)', anchor: V(0, 0) }, measure(4)],
        mP(ObjType.MEASURE_RATIO)
      ),
      'unsupported'
    );
    expect(whyOf(e)).toBe('measure_not_scalar');
  });

  it('非有限数值被 numeric 兜底，不会流进文本', () => {
    const e = expectErr(
      evaluate(ObjType.MEASURE_COORD, [point(V(Number.NaN, 1))], mP(ObjType.MEASURE_COORD)),
      'numeric'
    );
    expect(e.detail).toBeDefined();
  });

  it('锚点透传（度量对象在画布上可拖动，位置属于对象身份）', () => {
    const m = measureOf(ObjType.MEASURE_LENGTH, [seg(V(0, 0), V(1, 0))], mP(ObjType.MEASURE_LENGTH, 2, V(7, -3)));
    expectVec(m.anchor, V(7, -3));
  });

  it('decimals 越界被夹住，文本不会超出 double 可信位数', () => {
    const m = measureOf(ObjType.MEASURE_LENGTH, [seg(V(0, 0), V(1, 0))], mP(ObjType.MEASURE_LENGTH, 99));
    expect(m.text).toBe('1.000000000000000');
  });
});
