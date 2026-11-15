/**
 * 「可改的数字格」这张表本身（2.5 的参数四格 + 2.7 的采样 / 区间 / 深度）。
 *
 * 钉的是两件事：
 * ① **有哪几格只由一处说**（`numFieldsOf`）：面板的行、外壳的写、以后的对话框都读它，
 *    谁再抄一份「轨迹有哪几格」的清单，这里就会红；
 * ② **写只写、不算**（#29）：夹区间、吸附步长、越界判失效全在求值口径，
 *    这一层唯一的自卫是「不是有限数就不写」与「这一型没有这一格就不写」。
 */

import { describe, expect, it } from 'vitest';
import { ObjType } from '../../src/core/objects/types';
import { MAX_LOCUS_SAMPLES } from '../../src/core/limits';
import { isNullableNumField, numFieldsOf, withNumField, type NumField, type Params } from '../../src/core/objects/params';

const parameter = (over: Partial<{ value: number; min: number; max: number; step: number }> = {}): Params => ({
  type: ObjType.PARAMETER,
  value: { value: 1, min: -10, max: 10, step: 0.5, decimals: 2, anchor: { x: 0, y: 0 }, ...over }
});
const locus = (over: Partial<{ sampleCount: number; tMin: number | null; tMax: number | null }> = {}): Params => ({
  type: ObjType.LOCUS,
  value: { sampleCount: 100, tMin: null, tMax: null, ...over }
});
const iteration = (over: Partial<{ depth: number; depthSource: number; initialCount: number }> = {}): Params => ({
  type: ObjType.ITERATION,
  value: { depth: 5, depthSource: 0, initialCount: 1, ...over }
});

const payloadOf = <T>(params: Params | null): T => (params === null ? (null as never) : (params.value as T));

describe('numFieldsOf：哪一型有哪几格，只有这一处说', () => {
  it('参数四格、轨迹三格、迭代一格', () => {
    expect(numFieldsOf(ObjType.PARAMETER)).toEqual(['value', 'min', 'max', 'step']);
    expect(numFieldsOf(ObjType.LOCUS)).toEqual(['sampleCount', 'tMin', 'tMax']);
    expect(numFieldsOf(ObjType.ITERATION)).toEqual(['depth']);
  });

  it('其余对象一格都没有：点没有「采样段数」，度量也没有', () => {
    for (const type of [ObjType.FREE_POINT, ObjType.SEGMENT, ObjType.CIRCLE_CP, ObjType.MEASURE_LENGTH, ObjType.CALCULATION, ObjType.POINT_ON_PATH]) {
      expect(numFieldsOf(type), ObjType[type]).toEqual([]);
    }
  });

  it('可空的只有区间两端', () => {
    const nullable: readonly NumField[] = ['tMin', 'tMax'];
    expect(nullable.every(isNullableNumField)).toBe(true);
    for (const field of numFieldsOf(ObjType.PARAMETER)) expect(isNullableNumField(field)).toBe(false);
    expect(isNullableNumField('sampleCount')).toBe(false);
    expect(isNullableNumField('depth')).toBe(false);
  });
});

describe('withNumField：写这一格，只写这一格', () => {
  it('轨迹的采样段数写原始数：越过上限也不在这里夹（越界是求值判 `limit_exceeded`，3.3 冻结上一版）', () => {
    const next = withNumField(locus(), 'sampleCount', MAX_LOCUS_SAMPLES * 4);
    expect(payloadOf<{ sampleCount: number }>(next).sampleCount).toBe(MAX_LOCUS_SAMPLES * 4);
    // 原对象没被改
    expect(payloadOf<{ sampleCount: number }>(locus()).sampleCount).toBe(100);
  });

  it('区间两端写得出数、也擦得回 null（null = 用整条定义域，不是 0）', () => {
    const set = withNumField(locus(), 'tMin', 0.25);
    expect(payloadOf<{ tMin: number | null }>(set).tMin).toBe(0.25);
    expect(payloadOf<{ tMin: number | null }>(withNumField(set!, 'tMin', null)).tMin).toBe(null);
  });

  it('段数与深度擦不回 null：那里没有「没填」这一态，0 与空都是要出事的数', () => {
    expect(withNumField(locus(), 'sampleCount', null)).toBe(null);
    expect(withNumField(iteration(), 'depth', null)).toBe(null);
  });

  it('非有限数一律不写（NaN 与 Infinity 是控件与坏数据的入口，不是合法值）', () => {
    expect(withNumField(locus(), 'sampleCount', Number.NaN)).toBe(null);
    expect(withNumField(iteration(), 'depth', Number.POSITIVE_INFINITY)).toBe(null);
    expect(withNumField(parameter(), 'value', Number.NaN)).toBe(null);
    // 但区间端点可以是有限数就行；±大数留给求值
    expect(withNumField(locus(), 'tMax', 1e9)).not.toBe(null);
  });

  it('字段与类型不匹配就什么都不做（面板行发错格、或对象被撤销换成了别的类型，都不该写坏 payload）', () => {
    expect(withNumField(locus(), 'depth', 3)).toBe(null);
    expect(withNumField(iteration(), 'sampleCount', 3)).toBe(null);
    expect(withNumField(iteration(), 'min', 3)).toBe(null);
    expect(withNumField(parameter(), 'sampleCount', 3)).toBe(null);
    expect(withNumField({ type: ObjType.FREE_POINT, value: { x: 1, y: 2 } }, 'value', 3)).toBe(null);
  });

  it('只动被点名的那一格：改段数不碰区间，改深度不碰初象个数', () => {
    const before = locus({ sampleCount: 8, tMin: 0, tMax: 2 });
    const after = payloadOf<{ sampleCount: number; tMin: number | null; tMax: number | null }>(withNumField(before, 'sampleCount', 64));
    expect(after).toEqual({ sampleCount: 64, tMin: 0, tMax: 2 });
    const it2 = payloadOf<{ depth: number; depthSource: number; initialCount: number }>(withNumField(iteration({ depthSource: 9 }), 'depth', 2));
    expect(it2).toEqual({ depth: 2, depthSource: 9, initialCount: 1 });
  });

  it('参数那四格的旧口径原样保留（画布滑块与面板共用这一个写入口，#119）', () => {
    const next = withNumField(parameter(), 'value', 3.4);
    expect(payloadOf<{ value: number; step: number }>(next)).toMatchObject({ value: 3.4, step: 0.5 });
  });
});
