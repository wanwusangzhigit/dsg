import { describe, expect, it } from 'vitest';
import {
  IDENTITY,
  angleMap,
  apply,
  around,
  checkRatio,
  compose,
  dilateAbout,
  isFiniteMat,
  linearDet,
  matEquals,
  orientation,
  reflectAboutPoint,
  reflectionAbout,
  rotateAbout,
  rotation,
  scaling,
  similarityScale,
  translation
} from '../../src/core/geometry/mat2x3';
import type { Mat2x3 } from '../../src/core/geometry/mat2x3';
import type { Vec2 } from '../../src/core/geometry/vec2';
import { len, sub } from '../../src/core/geometry/vec2';
import { P, expectErr, expectNear, expectVec, expectOk } from './helpers';

/**
 * 2×3 仿射矩阵（agents.md 3.4「向量/矩阵」、8.4 的 matrix f64[6]）。
 * 这里只测矩阵代数本身；几何像（弧端点顺序、退化判定）在 transform.test.ts。
 */

const HALF = Math.PI / 2;

describe('基本映射', () => {
  it('恒等矩阵逐位不改坐标', () => {
    expect(apply(IDENTITY, P(3, -4))).toEqual({ x: 3, y: -4 });
  });

  it('平移分量落在索引 2 与 5（行主序，与 8.4 的 f64[6] 同序）', () => {
    const m = translation(P(2, 3));
    expect(m).toEqual([1, 0, 2, 0, 1, 3]);
    expectVec(apply(m, P(1, 1)), P(3, 4), 0);
  });

  it('旋转 π/2 把 (1,0) 送到 (0,1)，逆时针为正（右手系 y 轴向上）', () => {
    expectVec(apply(rotation(HALF), P(1, 0)), P(0, 1));
    expectVec(apply(rotation(0), P(5, 7)), P(5, 7), 1e-15);
  });

  it('缩放允许负比值，等价于 |k| 缩放加半圈旋转', () => {
    expectVec(apply(scaling(-1), P(2, 3)), P(-2, -3), 0);
    expectVec(apply(scaling(-2), P(1, 1)), P(-2, -2), 0);
  });

  it('关于 x 轴的反射逐位精确', () => {
    expect(apply(reflectionAbout(0), P(2, 3))).toEqual({ x: 2, y: -3 });
  });

  it('关于 45° 轴的反射交换坐标', () => {
    expectVec(apply(reflectionAbout(HALF / 2), P(1, 0)), P(0, 1));
    expectVec(apply(reflectionAbout(HALF / 2), P(2, 5)), P(5, 2));
  });

  it('反射是对合：做两次回到原点', () => {
    const m = reflectionAbout(0.7);
    const p = P(1.3, -4.2);
    expectVec(apply(m, apply(m, p)), p, 1e-12);
  });
});

describe('复合顺序', () => {
  it('compose(outer, inner) 先内后外', () => {
    const inner = rotation(HALF);
    const outer = translation(P(1, 0));
    const p = P(1, 1);
    expectVec(apply(compose(outer, inner), p), apply(outer, apply(inner, p)), 1e-15);
  });

  it('复合不可交换：先转后移与先移后转结果不同', () => {
    const t = translation(P(1, 0));
    const r = rotation(HALF);
    expect(matEquals(compose(t, r), compose(r, t))).toBe(false);
  });

  it('恒等律逐位成立（左右单位元）', () => {
    const m = around(P(2, 3), scaling(-1.5));
    expect(matEquals(compose(IDENTITY, m), m)).toBe(true);
    expect(matEquals(compose(m, IDENTITY), m)).toBe(true);
  });

  it('两次旋转等于角度相加', () => {
    const a = 0.3;
    const b = -1.1;
    const m = compose(rotation(a), rotation(b));
    const e = rotation(a + b);
    m.forEach((v, i) => expectNear(v, e[i]!, 1e-15));
  });

  it('四次 π/2 旋转回到恒等', () => {
    let m: Mat2x3 = IDENTITY;
    for (let i = 0; i < 4; i++) m = compose(rotation(HALF), m);
    m.forEach((v, i) => expectNear(v, IDENTITY[i]!, 1e-15));
  });
});

describe('绕点变换', () => {
  it('rotateAbout 的不动点是中心，且保持半径与张角', () => {
    const c = P(2, -1);
    const m = rotateAbout(c, 1.2);
    expectVec(apply(m, c), c, 1e-12);
    const p = P(5, 2);
    const q = apply(m, p);
    expectNear(len(sub(q, c)), len(sub(p, c)), 1e-12);
    const before = Math.atan2(p.y - c.y, p.x - c.x);
    const after = Math.atan2(q.y - c.y, q.x - c.x);
    expectNear(norm(after - before), norm(1.2), 1e-12);
  });

  it('dilateAbout 按比例改半径，中心与两侧点共线', () => {
    const c = P(1, 1);
    const m = dilateAbout(c, -2);
    const p = P(4, 2);
    const q = apply(m, p);
    expectNear(len(sub(q, c)), 2 * len(sub(p, c)), 1e-12);
    expectNear(Math.abs((p.x - c.x) * (q.y - c.y) - (p.y - c.y) * (q.x - c.x)), 0, 1e-12);
    expectVec(apply(m, c), c, 0);
  });

  it('reflectAboutPoint 是中心对称：像点 = 2c − 原值', () => {
    const c = P(1, -3);
    const q = apply(reflectAboutPoint(c), P(4, 2));
    expectVec(q, P(2 * c.x - 4, 2 * c.y - 2), 1e-12);
  });

  it('绕点变换 = T(c) ∘ 线性 ∘ T(−c)', () => {
    const c = P(2, 5);
    const lin = scaling(1.7);
    expect(matEquals(around(c, lin), compose(compose(translation(c), lin), translation({ x: -c.x, y: -c.y })))).toBe(
      true
    );
  });
});

describe('相似因子、朝向与角度像', () => {
  const builders: [string, Mat2x3][] = [
    ['identity', IDENTITY],
    ['translate', translation(P(7, -3))],
    ['rotate', rotation(0.8)],
    ['scale+', scaling(2.5)],
    ['scale−', scaling(-2.5)],
    ['reflect', reflectionAbout(0.4)],
    ['rotateAbout', rotateAbout(P(3, 3), 2)],
    ['dilateAbout', dilateAbout(P(-1, 2), -0.5)],
    ['pointReflect', reflectAboutPoint(P(0, 0))],
    ['组合', compose(compose(reflectionAbout(1.1), scaling(3)), rotation(0.3))]
  ];

  it('相似因子与方向无关（这正是「只有相似变换能保形映弧」的依据）', () => {
    const origin: Vec2 = P(0, 0);
    for (const [who, m] of builders) {
      const s = similarityScale(m);
      const base = apply(m, origin);
      for (const d of [P(1, 0), P(0, 1), P(1 / Math.SQRT2, 1 / Math.SQRT2)]) {
        // apply 带平移，方向向量的长度要用线性部分单独作用：取两点差即可
        const v = sub(apply(m, d), base);
        expectNear(len(v), s * len(d), 1e-12 * Math.max(1, s), `${who} 方向 ${v.x},${v.y}`);
      }
    }
  });

  it('linearDet 的符号就是朝向：反射为负，点反射（半圈）为正', () => {
    expect(orientation(reflectionAbout(0.3))).toBe(-1);
    expect(orientation(reflectAboutPoint(P(1, 2)))).toBe(1);
    expect(orientation(compose(reflectionAbout(0), scaling(3)))).toBe(-1);
    expectNear(linearDet(scaling(-2)), 4, 1e-15);
    expectNear(linearDet(translation(P(9, 9))), 1, 1e-15);
  });

  it('angleMap 给出的 σ/φ 满足「圆上角度 θ 的像 = φ + σ·θ」', () => {
    for (const [who, m] of builders) {
      const { sigma, phi } = angleMap(m);
      const c = apply(m, P(0, 0));
      for (const theta of [0, 0.7, 2.4, 5.9]) {
        const q = apply(m, { x: Math.cos(theta), y: Math.sin(theta) });
        const got = Math.atan2(q.y - c.y, q.x - c.x);
        expectNear(Math.abs(norm(got - (phi + sigma * theta))), 0, 1e-12, `${who} @${theta}`);
      }
    }
  });

  it('angleMap：旋转给出 θ，负缩放给出 π，反射给出两倍轴角', () => {
    const r = angleMap(rotation(0.9));
    expect(r.sigma).toBe(1);
    // atan2(sin θ, cos θ) 的往返误差在 1e-16 量级，不能要求逐位等于 θ
    expectNear(r.phi, 0.9, 1e-15);
    const s = angleMap(scaling(-3));
    expect(s.sigma).toBe(1);
    expectNear(s.phi, Math.PI, 1e-15);
    // 关于方向角 α 的直线反射把 θ 映成 2α − θ，故 φ = 2α、σ = −1
    const m = angleMap(reflectionAbout(0.5));
    expect(m.sigma).toBe(-1);
    expectNear(m.phi, 1.0, 1e-15);
  });
});

describe('矩阵的有限性与比值校验', () => {
  it('isFiniteMat 拦下 NaN 与 Inf', () => {
    expect(isFiniteMat(IDENTITY)).toBe(true);
    expect(isFiniteMat([1, 0, Number.NaN, 0, 1, 0])).toBe(false);
    expect(isFiniteMat([1, 0, 0, 0, 1, Number.POSITIVE_INFINITY])).toBe(false);
  });

  it('checkRatio 原样返回合法比值（含负值，不做夹取）', () => {
    expect(expectOk(checkRatio(-2.5))).toBe(-2.5);
    expectOk(checkRatio(1));
  });

  it('比值 0 被拒：无量纲量以自然单位 1 作相对基准', () => {
    const e = expectErr(checkRatio(0), 'invalid_input');
    expect(e.detail?.['why']).toBe('ratio_is_zero');
    expectErr(checkRatio(1e-12), 'invalid_input');
    expect(checkRatio(1e-6).ok).toBe(true);
  });

  it('非有限的比值走 numeric，不会把 NaN 带进矩阵', () => {
    expectErr(checkRatio(Number.NaN), 'numeric');
    expectErr(checkRatio(Number.POSITIVE_INFINITY), 'numeric');
  });

  it('matEquals 是逐位比较，不放宽容差', () => {
    // 1 + 1e-15 在 f64 里可表示（1 + 1e-16 会并回 1，测不出严格性）
    expect(matEquals(scaling(1), scaling(1 + 1e-15))).toBe(false);
    expect(matEquals(scaling(1), IDENTITY)).toBe(true);
  });
});

function norm(a: number): number {
  const tau = Math.PI * 2;
  const r = (a % tau + tau) % tau;
  // 就近折到 (−π, π]，比较角度差时不必区分 2π 的圈数
  return r > Math.PI ? r - tau : r;
}
