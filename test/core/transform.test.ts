import { describe, it, expect } from 'vitest';
import { evaluate } from '../../src/core/objects/evaluate';
import { ObjType } from '../../src/core/objects/types';
import type { Params, TransformKind, TransformParams } from '../../src/core/objects/params';
import type {
  ArcGeom,
  Geometry,
  LineishGeom,
  PointGeom,
  PolygonGeom
} from '../../src/core/geometry/geometry';
import { isLineish } from '../../src/core/geometry/geometry';
import type { Vec2 } from '../../src/core/geometry/vec2';
import { dist } from '../../src/core/geometry/vec2';
import {
  IDENTITY,
  angleMap,
  apply,
  reflectAboutPoint,
  rotateAbout,
  scaling,
  translation,
  type Mat2x3
} from '../../src/core/geometry/mat2x3';
import { reflectAboutLine, transformGeometry } from '../../src/core/geometry/transform';
import { arcSweep, pointAt } from '../../src/core/geometry/path';
import {
  arc,
  circle,
  expectErr,
  expectNear,
  expectOk,
  expectVec,
  line,
  measure,
  measurePair,
  point,
  poly,
  seg,
  txt,
  vector,
  whyOf
} from './helpers';

const V = (x: number, y: number): Vec2 => ({ x, y });

const tP = (kind: TransformKind, over: Partial<TransformParams> = {}): Params =>
  ({
    type: ObjType.TRANSFORM_IMAGE,
    value: { kind, dx: 0, dy: 0, value: 1, center: V(0, 0), ...over }
  }) as Params;

const tf = (parents: readonly Geometry[], params: Params): Geometry =>
  expectOk(evaluate(ObjType.TRANSFORM_IMAGE, parents, params));

/** 把 Geometry 收成某一种具体形状，方便逐字段断言 */
function asArc(g: Geometry): ArcGeom {
  expect(g.kind).toBe('arc');
  return g as ArcGeom;
}

function asLineish(g: Geometry): LineishGeom {
  expect(isLineish(g)).toBe(true);
  return g as LineishGeom;
}

function asPoly(g: Geometry): PolygonGeom {
  expect(g.kind).toBe('polygon');
  return g as PolygonGeom;
}

function asPoint(g: Geometry): Vec2 {
  expect(g.kind).toBe('point');
  return (g as PointGeom).p;
}

describe('transformGeometry：逐类映射', () => {
  it('点：平移逐位精确', () => {
    const g = expectOk(transformGeometry(point(V(1, 2)), translation(V(3, -1))));
    expectVec(asPoint(g), V(4, 1), 0);
  });

  it('线类：端点各自映射，长度按相似因子缩放', () => {
    const src = asLineish(seg(V(1, 0), V(2, 0)));
    const s = asLineish(expectOk(transformGeometry(src, scaling(3))));
    expect(s.kind).toBe('segment');
    expectVec(s.a, V(3, 0), 1e-15);
    expectNear(dist(s.a, s.b), 3 * dist(src.a, src.b), 1e-12);
  });

  it('圆：圆心随刚体走，半径乘相似因子', () => {
    const g = expectOk(transformGeometry(circle(1, 1, 2), translation(V(5, 0))));
    expect(g.kind).toBe('circle');
    const c = g as Extract<Geometry, { kind: 'circle' }>;
    expectVec(c.center, V(6, 1), 1e-15);
    expectNear(c.r, 2, 1e-15);
  });

  it('多边形：顶点全部映射，closed 语义保留', () => {
    const src = poly(V(0, 0), V(1, 0), V(0, 2));
    const g = asPoly(expectOk(transformGeometry(src, translation(V(1, 1)))));
    expect(g.closed).toBe(true);
    expect(g.pts.length).toBe(3);
    expectVec(g.pts[2]!, V(1, 3), 1e-15);
  });

  it('文本：锚点移动，内容不变（2.6 要求文本可变换）', () => {
    const g = expectOk(transformGeometry(txt(V(2, 3), '面积 = 1'), scaling(2)));
    expect(g.kind).toBe('text');
    const t = g as Extract<Geometry, { kind: 'text' }>;
    expectVec(t.anchor, V(4, 6), 1e-15);
    expect(t.text).toBe('面积 = 1');
  });

  it('度量/轨迹/按钮/图像不是可变换的图形', () => {
    for (const g of [measure(3), measurePair(1, 2)]) {
      const e = expectErr(transformGeometry(g, IDENTITY), 'unsupported');
      expect(whyOf(e)).toBe('transform_source_kind');
    }
    const locus: Geometry = { kind: 'locus', curves: [[V(0, 0), V(1, 1)]] };
    expectErr(transformGeometry(locus, IDENTITY), 'unsupported');
    const button: Geometry = { kind: 'button', anchor: V(0, 0), label: '播放' };
    expectErr(transformGeometry(button, IDENTITY), 'unsupported');
    const image: Geometry = { kind: 'image', src: 'x', quad: [V(0, 0), V(1, 0), V(1, 1), V(0, 1)] };
    expectErr(transformGeometry(image, IDENTITY), 'unsupported');
  });

  it('矩阵含 NaN → numeric，不会把 NaN 送进几何', () => {
    const bad: Mat2x3 = [1, 0, 0, 0, Number.NaN, 0];
    const e = expectErr(transformGeometry(point(V(1, 1)), bad), 'numeric');
    expect(whyOf(e)).toBe('transform_matrix');
  });

  it('像的端点在坐标量级下不可区分 → coincident，而不是画成一条零长线', () => {
    // 源线段合法（在原点附近，1e-12 远大于该量级的相对容差）
    const src = seg(V(0, 0), V(1e-12, 0));
    expectOk(transformGeometry(src, IDENTITY));
    // 平移到 1e6 后，1e-12 的差值低于该坐标量级的分辨率（约 1.2e-10），两点在 f64 里并成一点
    const e = expectErr(transformGeometry(src, translation(V(1e6, 0))), 'coincident');
    expect(whyOf(e)).toBe('transform_collapsed');
  });
});

describe('弧的角度像', () => {
  it('反射把逆时针弧映成顺时针弧：交换端点后扫角不变', () => {
    const src = arc(0, 0, 1, 0, Math.PI / 2);
    const m = expectOk(reflectAboutLine(V(0, 0), V(1, 0)));
    const g = asArc(expectOk(transformGeometry(src, m)));
    expectNear(arcSweep(g), arcSweep(src), 1e-12);
    expectNear(g.a0, Math.PI * 2 - Math.PI / 2, 1e-12);
    expectNear(g.a1, 0, 1e-12);
  });

  it('整圆弧（首尾同角）反射后仍是整圆，不被当成空弧', () => {
    const src = arc(0, 0, 1, 0.5, 0.5);
    expectNear(arcSweep(src), Math.PI * 2, 0);
    for (const m of [expectOk(reflectAboutLine(V(0, 0), V(1, 1))), scaling(-1)]) {
      const g = asArc(expectOk(transformGeometry(src, m)));
      expectNear(arcSweep(g), Math.PI * 2, 1e-12);
    }
  });

  it('弓形内部的像仍是弓形：bow 标记跟着平移/旋转/反射走', () => {
    const src: ArcGeom = { kind: 'arc', center: V(1, -2), r: 3, a0: 0.2, a1: 1.4, bow: true };
    for (const m of [translation(V(4, 5)), rotateAbout(V(0, 0), 0.7), expectOk(reflectAboutLine(V(0, 0), V(1, 0)))]) {
      const g = asArc(expectOk(transformGeometry(src, m)));
      expect(g.bow).toBe(true);
      expectNear(arcSweep(g), arcSweep(src), 1e-12);
    }
  });

  it('像弧上的路径点 = 原弧路径点的像（端点顺序正确的充分证据）', () => {
    const src = arc(1, -2, 3, 0.3, 4.9);
    const mats: [string, Mat2x3][] = [
      ['旋转', rotateAbout(V(0, 0), 1.1)],
      ['关于水平轴反射', expectOk(reflectAboutLine(V(0, 5), V(1, 5)))],
      ['关于斜轴反射', expectOk(reflectAboutLine(V(-1, -1), V(2, 4)))],
      ['负缩放（半圈 + 放大）', scaling(-2)],
      ['点反射', reflectAboutPoint(V(1, 1))]
    ];
    for (const [who, m] of mats) {
      const g = asArc(expectOk(transformGeometry(src, m)));
      const { sigma } = angleMap(m);
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        // 反向变换把弧作为点集正确映出，但遍历方向也一起镜像了：原弧第 t 处的像 = 像弧第 1−t 处
        const u = sigma > 0 ? t : 1 - t;
        expectNear(dist(pointAt(g, u), apply(m, pointAt(src, t))), 0, 1e-9, `${who} @t=${t}`);
      }
    }
  });

  it('半径在像里下溢为 0 → zero_radius，不给渲染层一个零半径圆', () => {
    const e = expectErr(transformGeometry(circle(0, 0, 1e-200), scaling(1e-200)), 'zero_radius');
    expect(whyOf(e)).toBe('transform_radius');
  });
});

describe('TRANSFORM_IMAGE：平移', () => {
  it('字面增量', () => {
    const g = tf([point(V(1, 1))], tP('translate', { dx: 2, dy: 3 }));
    expectVec(asPoint(g), V(3, 4), 0);
  });

  it('按向量对象（2.6 的第一种口径）', () => {
    const g = tf([point(V(1, 1)), vector(V(0, 0), V(-2, 5))], tP('translate'));
    expectVec(asPoint(g), V(-1, 6), 1e-15);
  });

  it('拖动向量端点，位移实时改变', () => {
    const first = tf([point(V(1, 1)), vector(V(0, 0), V(1, 0))], tP('translate'));
    const second = tf([point(V(1, 1)), vector(V(0, 0), V(4, 0))], tP('translate'));
    expectNear(asPoint(second).x - asPoint(first).x, 3, 1e-15);
  });

  it('只认向量：线段父对象被拒', () => {
    const e = expectErr(
      evaluate(ObjType.TRANSFORM_IMAGE, [point(V(0, 0)), seg(V(0, 0), V(1, 1))], tP('translate')),
      'unsupported'
    );
    expect(e.detail?.['expected']).toBe('vector');
  });

  it('增量非有限 → numeric；父对象多于一个 → invalid_input', () => {
    expectErr(
      evaluate(ObjType.TRANSFORM_IMAGE, [point(V(0, 0))], tP('translate', { dx: Number.NaN })),
      'numeric'
    );
    expectErr(
      evaluate(ObjType.TRANSFORM_IMAGE, [point(V(0, 0)), vector(V(0, 0), V(1, 0)), vector(V(0, 0), V(0, 1))], tP('translate')),
      'invalid_input'
    );
  });
});

describe('TRANSFORM_IMAGE：旋转与缩放', () => {
  it('旋转：字面角度 + 字面中心', () => {
    const g = tf([point(V(2, 0))], tP('rotate', { value: Math.PI / 2 }));
    expectVec(asPoint(g), V(0, 2), 1e-15);
  });

  it('旋转：角度取自度量父对象（弧度口径）', () => {
    const g = tf([point(V(1, 0)), measure(Math.PI)], tP('rotate'));
    expectVec(asPoint(g), V(-1, 0), 1e-15);
  });

  it('旋转：中心取自点父对象', () => {
    const g = tf([point(V(3, 1)), point(V(1, 1))], tP('rotate', { value: Math.PI }));
    expectVec(asPoint(g), V(-1, 1), 1e-15);
  });

  it('旋转：角度与中心同时取自父对象', () => {
    const g = tf([point(V(2, 2)), measure(Math.PI / 2), point(V(1, 2))], tP('rotate'));
    expectVec(asPoint(g), V(1, 3), 1e-15);
  });

  it('缩放：比值可取父对象，中心可取父对象', () => {
    expectNear(asPoint(tf([point(V(4, 0)), measure(0.5)], tP('dilate'))).x, 2, 1e-15);
    expectVec(asPoint(tf([point(V(3, 3)), measure(2), point(V(1, 1))], tP('dilate'))), V(5, 5), 1e-15);
  });

  it('缩放比值为 0 → invalid_input（平面塌缩不是合法构造）', () => {
    const e = expectErr(evaluate(ObjType.TRANSFORM_IMAGE, [point(V(1, 1))], tP('dilate', { value: 0 })), 'invalid_input');
    expect(whyOf(e)).toBe('ratio_is_zero');
    expectErr(
      evaluate(ObjType.TRANSFORM_IMAGE, [point(V(1, 1)), measure(0)], tP('dilate')),
      'invalid_input'
    );
  });

  it('负比值合法：等价于半圈旋转', () => {
    expectVec(asPoint(tf([point(V(1, 2))], tP('dilate', { value: -1 }))), V(-1, -2), 1e-15);
  });

  it('坐标度量（双值）不能当角度/比值用', () => {
    const e = expectErr(
      evaluate(ObjType.TRANSFORM_IMAGE, [point(V(1, 0)), measurePair(1, 2)], tP('rotate')),
      'unsupported'
    );
    expect(whyOf(e)).toBe('measure_not_scalar');
  });

  it('操作数个数超限 → invalid_input', () => {
    expectErr(
      evaluate(
        ObjType.TRANSFORM_IMAGE,
        [point(V(1, 0)), measure(1), point(V(0, 0)), point(V(0, 0))],
        tP('rotate')
      ),
      'invalid_input'
    );
  });

  it('字面角度非有限 → numeric', () => {
    expectErr(
      evaluate(ObjType.TRANSFORM_IMAGE, [point(V(1, 0))], tP('rotate', { value: Number.POSITIVE_INFINITY })),
      'numeric'
    );
  });
});

describe('TRANSFORM_IMAGE：反射', () => {
  it('关于点反射（中心对称）', () => {
    const g = tf([point(V(3, 1)), point(V(1, 1))], tP('reflect'));
    expectVec(asPoint(g), V(-1, 1), 1e-15);
  });

  it('关于直线反射', () => {
    const g = tf([point(V(2, 5)), line(V(0, 0), V(1, 1))], tP('reflect'));
    expectVec(asPoint(g), V(5, 2), 1e-15);
  });

  it('镜像本身退化（两端点重合）→ coincident', () => {
    const e = expectErr(
      evaluate(ObjType.TRANSFORM_IMAGE, [point(V(1, 1)), line(V(2, 2), V(2, 2))], tP('reflect')),
      'coincident'
    );
    expect(whyOf(e)).toBe('mirror_degenerate');
  });

  it('镜像必须是点或线类，且必须恰好一个', () => {
    expectErr(
      evaluate(ObjType.TRANSFORM_IMAGE, [point(V(1, 1)), circle(0, 0, 1)], tP('reflect')),
      'unsupported'
    );
    const e = expectErr(evaluate(ObjType.TRANSFORM_IMAGE, [point(V(1, 1))], tP('reflect')), 'invalid_input');
    expect(whyOf(e)).toBe('reflect_args');
  });

  it('反射保持圆半径，弧的扫角与路径点一同镜像', () => {
    const src = arc(0, 0, 2, 0.2, 1.4);
    const g = tf([src, line(V(0, 0), V(1, 0))], tP('reflect'));
    const a = asArc(g);
    expectNear(a.r, 2, 1e-15);
    expectNear(arcSweep(a), arcSweep(src), 1e-12);
  });
});

describe('TRANSFORM_IMAGE：父对象约定与参数校验', () => {
  it('parents[0] 是被变换对象，其余是操作数（3.5 的 [source..., transform]）', () => {
    const g = tf([seg(V(0, 0), V(1, 0)), vector(V(0, 0), V(0, 1))], tP('translate'));
    expect(g.kind).toBe('segment');
  });

  it('没有源对象 → missing_parent', () => {
    expectErr(evaluate(ObjType.TRANSFORM_IMAGE, [], tP('translate')), 'missing_parent');
  });

  it('payload 与 type 不符 → invalid_input', () => {
    expectErr(
      evaluate(ObjType.TRANSFORM_IMAGE, [point(V(0, 0))], { type: ObjType.MIDPOINT, value: {} } as Params),
      'invalid_input'
    );
  });

  it('变换像的类型与原型一致：线段仍是线段、向量仍是向量、弧仍是弧', () => {
    const kinds: Geometry[] = [
      seg(V(0, 0), V(1, 0)),
      vector(V(0, 0), V(1, 0)),
      line(V(0, 0), V(1, 0)),
      arc(0, 0, 1, 0, 1),
      circle(0, 0, 1),
      poly(V(0, 0), V(1, 0), V(0, 1))
    ];
    const want = ['segment', 'vector', 'line', 'arc', 'circle', 'polygon'];
    kinds.forEach((g, i) => {
      expect(tf([g, vector(V(2, 3), V(1, 1))], tP('translate')).kind, `${want[i]}`).toBe(want[i]);
    });
  });

  it('内部对象（几何等于宿主边界）可被变换，像仍是边界', () => {
    const interior = evaluate(ObjType.POLYGON_INTERIOR, [poly(V(0, 0), V(2, 0), V(0, 2))], {
      type: ObjType.POLYGON_INTERIOR,
      value: {}
    } as Params);
    const g = tf([expectOk(interior), vector(V(0, 0), V(1, 0))], tP('translate'));
    expect(g.kind).toBe('polygon');
  });

  it('反射轴的选取不影响结论：同一条线的两个不同端点给出同一像', () => {
    const a = tf([point(V(2, 5)), line(V(0, 0), V(1, 1))], tP('reflect'));
    const b = tf([point(V(2, 5)), line(V(3, 3), V(-4, -4))], tP('reflect'));
    expectVec(asPoint(a), asPoint(b), 1e-12);
  });
});
