/**
 * 文档层（一页画板）的单测。
 *
 * 这里钉的是「外壳必须有的那本账」：默认配色、自动标签、选择集与锁定/隐藏的联动、
 * 命中表与显示列表的过滤口径，以及**与 `.gsb` 的双向搬运**。
 * 最后一条之所以放在这一层：Page 是 meta（label / style / flags / unit_override）的唯一持有者，
 * 若它写出的记录读回来少了什么，就没有第二个地方能补回来（第 20 节的确定性据此断言）。
 */

import { describe, expect, it } from 'vitest';
import { ObjType } from '../../src/core/objects/types';
import type { Params } from '../../src/core/objects/params';
import type { Geometry } from '../../src/core/geometry/geometry';
import { textRectOf, type DrawItem } from '../../src/render/display';
import { TextCache, type GlyphBox } from '../../src/render/text';
import { DEFAULT_PALETTE } from '../../src/render/theme';
import { makeViewport } from '../../src/render/viewport';
import { OBJ_FLAG, defaultDocs, defaultMeta as fileMeta, defaultStyle, type PageRecord } from '../../src/io/gsb/model';
import { read, write } from '../../src/io/gsb/doc';
import { sceneEncodeCtx } from '../../src/io/gsb/link';
import { Page } from '../../src/document/page';
import { PAGE_FLAG } from '../../src/document/map';
import type { ToolIntent } from '../../src/interaction/intents';
import { EXAMPLES } from '../../src/shell/examples_data';

const free = (x: number, y: number): Params => ({ type: ObjType.FREE_POINT, value: { x, y } });
const noParams = (type: ObjType): Params => ({ type, value: {} } as Params);
/** 参数对象（2.5）：min 0 / max 2 / step 0 是让「夹取」与「无级」两件事都能被看着断言的最小区间 */
const parameter = (): Params => ({ type: ObjType.PARAMETER, value: { value: 1, min: 0, max: 2, step: 0, decimals: 0, anchor: { x: 2, y: 2 } } });

/** 与渲染层测试同一个度量桩：等宽 0.6 em。命中框断言要的只是「与绘制共用同一份排版」 */
function stubText(dpr = 1): TextCache {
  const measure = (content: string, _font: string, sizePx: number): GlyphBox => ({
    widthPx: content.length * sizePx * 0.6,
    ascentPx: sizePx * 0.8,
    descentPx: sizePx * 0.2
  });
  return new TextCache(measure, dpr);
}

const newPage = () => Page.blank({ size: { width: 800, height: 600 }, scale: 40 });

/** 构造 intent 的简写：`parents` 里的对象是「空处落的隐式点」，由 `applyIntent` 现场建出 */
const construct = (type: ObjType, parents: readonly (number | { x: number; y: number })[]): ToolIntent => ({
  kind: 'construct',
  type,
  parents,
  params: noParams(type)
});

describe('Page：默认配色与自动标签', () => {
  it('新建页把默认缩放写回 VIEW：视图的真值只有一份', () => {
    const page = newPage();
    expect(page.scale).toBe(40);
    expect(page.view.scale).toBe(40);
    expect(page.flags).toBe(PAGE_FLAG.showGrid);
    expect(page.selection).toEqual([]);
  });

  it('点按 A、B、C 自动命名，其余类型不命名', () => {
    const page = newPage();
    const a = page.add(free(0, 0));
    const b = page.add(free(3, 0));
    const seg = page.add(noParams(ObjType.SEGMENT), [a.id, b.id]);
    expect([page.labelOf(a.id), page.labelOf(b.id), page.labelOf(seg.id)]).toEqual(['A', 'B', '']);
    expect(page.metaOf(seg.id).flags & OBJ_FLAG.labelAttached).toBe(0);
  });

  it('默认配色按色觉友好八色轮转，第 9 个对象才回到第一色', () => {
    const page = newPage();
    const colors: number[] = [];
    for (let i = 0; i < 9; i++) colors.push(page.styleOf(page.add(free(i, 0)).id).strokeColor);
    expect(colors.slice(0, 8)).toEqual([...DEFAULT_PALETTE]);
    expect(colors[8]).toBe(DEFAULT_PALETTE[0]);
  });

  it('一次构造顺手落下的隐式点不带标签，只有用户要的那个对象带', () => {
    const page = newPage();
    const r = page.apply([construct(ObjType.MIDPOINT, [{ x: 0, y: 0 }, { x: 4, y: 0 }])]);
    if (!r.ok) throw new Error(`构造应成功：${r.error.reason}`);
    expect(r.ids).toEqual([1, 2, 3]);
    expect([page.labelOf(1), page.labelOf(2), page.labelOf(3)]).toEqual(['', '', 'A']);
    // 隐式点也吃了调色板：它们是画布上看得见的对象，同色就会连成一条没有端点的线
    expect(page.styleOf(1).strokeColor).toBe(DEFAULT_PALETTE[0]);
    expect(page.styleOf(3).strokeColor).toBe(DEFAULT_PALETTE[2]);
    expect(page.selection).toEqual([1, 2, 3]);
  });

  it('26 个字母用完换素号，第 27 个点是 A′', () => {
    const page = newPage();
    for (let i = 0; i < 26; i++) page.add(free(i, 0));
    expect(page.labelOf(26)).toBe('Z');
    expect(page.labelOf(page.add(free(99, 99)).id)).toBe('A′');
  });

  it('已有的自定义标签占位，自动命名绕开它', () => {
    const page = newPage();
    const p = page.add(free(0, 0));
    page.setLabel(p.id, 'P₁');
    expect(page.labelOf(page.add(free(1, 0)).id)).toBe('A');
    expect(page.labelOf(page.add(free(2, 0)).id)).toBe('B');
  });

  it('标签清空后回到自动名：显式给空串 = 无标签，而不是重新分配', () => {
    const page = newPage();
    const p = page.add(free(0, 0));
    page.setLabel(p.id, '');
    expect(page.labelOf(p.id)).toBe('');
    expect(page.metaOf(p.id).flags & OBJ_FLAG.labelAttached).toBe(0);
  });
});

describe('Page：选择、锁定、隐藏', () => {
  it('选择集的三种模式，重复项合并并按 id 升序', () => {
    const page = newPage();
    const ids = [1, 2, 3].map(() => page.add(free(0, 0)).id);
    page.select(ids);
    expect(page.selection).toEqual(ids);
    page.select([ids[1]!], 'toggle');
    expect(page.selection).toEqual([ids[0], ids[2]]);
    page.select([ids[1]!, ids[0]!], 'add');
    expect(page.selection).toEqual(ids);
  });

  it('锁定的对象选不上，且锁定时会把它从选择集里摘掉（2.12 一条里的两件事）', () => {
    const page = newPage();
    const a = page.add(free(0, 0));
    const b = page.add(free(1, 0));
    page.select([a.id, b.id]);
    page.setLocked([a.id], true);
    expect(page.selection).toEqual([b.id]);
    page.select([a.id, b.id]);
    expect(page.selection).toEqual([b.id]);
    expect(page.selectable([a.id, b.id])).toEqual([b.id]);
  });

  it('隐藏的对象退出选择集，但仍在显示列表里（画不画由渲染层判）', () => {
    const page = newPage();
    const a = page.add(free(0, 0));
    page.select([a.id]);
    page.setVisible([a.id], false);
    expect(page.selection).toEqual([]);
    const item = page.items().find((i) => i.id === a.id);
    expect(item?.style.visible).toBe(false);
    expect(item?.geometry).not.toBeNull();
  });

  it('intent 的选择与直接调用走同一道锁定过滤', () => {
    const page = newPage();
    const a = page.add(free(0, 0));
    const b = page.add(free(1, 0));
    page.setLocked([a.id], true);
    page.apply([{ kind: 'select', ids: [a.id, b.id], mode: 'replace' }]);
    expect(page.selection).toEqual([b.id]);
    page.apply([{ kind: 'select', ids: [b.id], mode: 'toggle' }]);
    expect(page.selection).toEqual([]);
  });
});

describe('Page：显示列表与命中表', () => {
  it('items 按依赖序给出，样式与标签取自 meta', () => {
    const page = newPage();
    const a = page.add(free(0, 0));
    const b = page.add(free(3, 0));
    const seg = page.add(noParams(ObjType.SEGMENT), [a.id, b.id]);
    // 依赖序只保证父在前：两个互不依赖的点之间没有先后，拓扑序按图给（格式明文「次序无语义」）
    const order = page.items().map((i) => i.id);
    expect(order).toHaveLength(3);
    expect(order.indexOf(a.id)).toBeLessThan(order.indexOf(seg.id));
    expect(order.indexOf(b.id)).toBeLessThan(order.indexOf(seg.id));
    const s = page.items().at(-1) as DrawItem;
    expect(s.type).toBe(ObjType.SEGMENT);
    expect(s.state).toBe('valid');
    expect(s.style.strokeColor).toBe(DEFAULT_PALETTE[2]);
  });

  it('unit_override 直通到 DrawItem（#13 / #27 的消费端）', () => {
    const page = newPage();
    const a = page.add(free(0, 0));
    const b = page.add(free(3, 0));
    const m = page.add({ type: ObjType.MEASURE_DISTANCE, value: { decimals: 2, anchor: { x: 1, y: 1 } } }, [a.id, b.id]);
    page.metaOf(m.id).unitOverride = 'px';
    expect(page.items().find((i) => i.id === m.id)?.unitOverride).toBe('px');
  });

  it('退化对象留在文档里：有状态、无几何、能命中到东西为止（3.3 的降级显示前提）', () => {
    const page = newPage();
    const a = page.add(free(1, 1));
    const b = page.add(free(1, 1));
    const seg = page.add(noParams(ObjType.SEGMENT), [a.id, b.id]);
    expect(seg.ok).toBe(true);
    const node = page.scene.node(seg.id);
    expect(node?.state).toBe('invalid');
    expect(node?.geometry).toBeNull();
    expect(page.items().some((i) => i.id === seg.id && i.geometry === null)).toBe(true);
    expect(page.targets(stubText()).some((t) => t.id === seg.id)).toBe(false);
  });

  it('锁定的对象带 locked 标记，剔除交给命中表自己（#74）', () => {
    const page = newPage();
    const a = page.add(free(0, 0));
    page.setLocked([a.id], true);
    const target = page.targets(stubText()).find((t) => t.id === a.id);
    expect(target?.locked).toBe(true);
  });

  it('只有点带 pointRadiusPx，只有文本类带 textRectPx，且矩形与绘制同源', () => {
    const page = newPage();
    const a = page.add(free(0, 0));
    page.setStyle(a.id, { pointSize: 7 });
    const text = stubText();
    const measure = page.add(
      { type: ObjType.MEASURE_COORD, value: { decimals: 1, anchor: { x: 2, y: 2 } } },
      [a.id]
    );
    const targets = page.targets(text);
    const point = targets.find((t) => t.id === a.id);
    const label = targets.find((t) => t.id === measure.id);
    expect(point?.pointRadiusPx).toBe(7);
    expect(label?.pointRadiusPx).toBeUndefined();
    const item = page.items().find((i) => i.id === measure.id) as DrawItem;
    expect(label?.textRectPx).toEqual(textRectOf(item, page.viewport, text, page.displayDocs()));
    expect(label?.textRectPx?.width).toBeGreaterThan(0);
  });

  /**
   * 命中表带 `sliderPx` 是画布滑块的前提（2.5）。值得单独钉的一句：这块矩形是渲染层算出来的，
   * 文档层只是把它转抄给命中表。若这里改成「谁用谁排一遍版」，画布上画的轨道与点得着的那块就分家了（#30）。
   */
  it('参数带 sliderPx，普通度量不带；轨道整个落在命中框里', () => {
    const page = newPage();
    const p = page.add(parameter());
    const a = page.add(free(0, 0));
    const m = page.add({ type: ObjType.MEASURE_COORD, value: { decimals: 1, anchor: { x: 3, y: 3 } } }, [a.id]);
    const text = stubText();
    const targets = page.targets(text);
    const one = targets.find((x) => x.id === p.id);
    const track = one?.sliderPx;
    // `textRectPx` 就是 `hitRectOf` 给出的那一个框：文字与轨道**并**成的（同一个函数同时喂绘制与命中）
    const box = one?.textRectPx;
    expect(track).toBeDefined();
    expect(box).toBeDefined();
    expect(targets.find((x) => x.id === m.id)?.sliderPx).toBeUndefined();
    expect(box!.x).toBeLessThanOrEqual(track!.x);
    expect(box!.y).toBeLessThanOrEqual(track!.y);
    expect(box!.x + box!.width).toBeGreaterThanOrEqual(track!.x + track!.width);
    expect(box!.y + box!.height).toBeGreaterThanOrEqual(track!.y + track!.height);
    expect(page.items().find((i) => i.id === p.id)?.geometry?.kind).toBe('measure');
  });

  it('zOrder 与 filled 来自样式与类型，不是外壳的临场判断', () => {
    const page = newPage();
    const a = page.add(free(0, 0));
    const b = page.add(free(3, 0));
    page.setStyle(a.id, { zOrder: 9 });
    const seg = page.add(noParams(ObjType.SEGMENT), [a.id, b.id]);
    const interior = page.add(noParams(ObjType.CIRCLE_INTERIOR), [seg.id]);
    const targets = page.targets(stubText());
    expect(targets.find((t) => t.id === a.id)?.zOrder).toBe(9);
    // 圆内部退化（宿主不是圆）→ 不在表里，正说明过滤看的是几何有没有
    expect(targets.some((t) => t.id === interior.id)).toBe(false);
    expect(page.targets(stubText()).find((t) => t.id === seg.id)?.filled).toBe(false);
  });

  it('视口参数可以传入：外壳在 resize 之后、重绘之前拿到同一张表', () => {
    const page = newPage();
    const a = page.add(free(0, 0));
    const other = makeViewport({ x: -100, y: 100 }, 8, { width: 100, height: 100 });
    const mine = page.targets(stubText(), other).find((t) => t.id === a.id);
    expect(mine?.geometry?.kind).toBe('point');
    expect(page.viewport.size.width).toBe(800);
  });
});

describe('Page：与 .gsb 的双向搬运', () => {
  /** 造一整页：点、线、带单位后缀与锁定的度量、隐藏的点 */
  function sample(): Page {
    const page = Page.blank({
      pageId: 7,
      name: '第七页',
      scale: 40,
      flags: PAGE_FLAG.showGrid | PAGE_FLAG.showAxes,
      caliber: { docs: { ...defaultDocs(1), defaultUnit: 1, angleUnit: 1, gridSpacing: 5, snapEnabled: true, snapToObject: true } }
    });
    const a = page.add(free(0, 0));
    const b = page.add(free(4, 0));
    const seg = page.add(noParams(ObjType.SEGMENT), [a.id, b.id]);
    const m = page.add({ type: ObjType.MEASURE_DISTANCE, value: { decimals: 3, anchor: { x: 2, y: 1 } } }, [a.id, b.id]);
    page.setLabel(m.id, 'AB');
    page.metaOf(m.id).unitOverride = 'px';
    page.metaOf(m.id).style = { ...defaultStyle(), lineWidth: 2.5, strokeColor: DEFAULT_PALETTE[3] ?? 0 };
    page.setLocked([seg.id], true);
    page.setVisible([b.id], false);
    page.select([a.id]);
    return page;
  }

  function roundtrip(page: Page): { page: Page; bytes: Uint8Array } {
    // 时间戳钉死：META 的两个 i64 每次调用都取当前时间，不钉住就无法区分「字节漂了」与「现在几点」
    const doc = { meta: fileMeta(1730419200000), docs: page.docs, pages: [page.toRecord()], opaque: [] };
    const bytes = write(doc, sceneEncodeCtx(page.scene));
    const back = read(bytes);
    if (!back.ok) throw new Error(`读回失败：${back.error.reason}`);
    // DOCS 是文档级 chunk 而不在 PAGE 里，装配必须一起给，否则页面的角度制与单位口径会退回默认
    const rebuilt = Page.fromRecord(back.value.doc.pages[0] as PageRecord, {
      size: { width: 800, height: 600 },
      caliber: { docs: back.value.doc.docs }
    });
    if (rebuilt.dropped.length > 0) throw new Error(`装回有丢失：${JSON.stringify(rebuilt.dropped)}`);
    return { page: rebuilt.page, bytes };
  }

  it('几何逐位一致（f64 定义字段过一遍文件不产生漂移）', () => {
    const before: Map<number, Geometry | null> = new Map(sample().items().map((i) => [i.id, i.geometry]));
    const { page } = roundtrip(sample());
    const after: Map<number, Geometry | null> = new Map(page.items().map((i) => [i.id, i.geometry]));
    expect(after.size).toBe(before.size);
    // 按 id 比而不是按序列比：对象次序在格式里没有语义（第 9 节），两次装配的拓扑序可以不同
    for (const [id, g] of before) expect(after.get(id), `#${id} 的几何`).toEqual(g);
  });

  it('label / style / flags / unit_override 全部跟着走', () => {
    const src = sample();
    const { page } = roundtrip(src);
    for (const id of src.scene.idsInDepOrder()) {
      expect(page.labelOf(id), `#${id} 的标签`).toBe(src.labelOf(id));
      expect(page.styleOf(id)).toEqual(src.styleOf(id));
      expect(page.metaOf(id).unitOverride).toBe(src.metaOf(id).unitOverride);
    }
    expect(page.name).toBe('第七页');
    expect(page.pageId).toBe(7);
    expect(page.flags).toBe(src.flags);
    expect(page.docs).toEqual(src.docs);
    // 锁定与隐藏是位，不是布尔字段
    expect(page.items().find((i) => i.type === ObjType.SEGMENT)?.style.visible).toBe(true);
  });

  it('可见位与锁定位读回后仍然生效：命中表与显示列表不因过文件而改变', () => {
    const src = sample();
    const { page } = roundtrip(src);
    const hiddenId = src.items().find((i) => !i.style.visible)?.id;
    expect(hiddenId).toBeTypeOf('number');
    const lockedId = src.scene.idsInDepOrder().find((id) => (src.metaOf(id).flags & OBJ_FLAG.locked) !== 0) as number;
    expect(page.items().find((i) => i.id === hiddenId)?.style.visible).toBe(false);
    expect(page.targets(stubText()).some((t) => t.id === hiddenId)).toBe(false);
    expect(page.targets(stubText()).some((t) => t.id === lockedId && t.locked === true)).toBe(true);
    expect(page.selectable([lockedId])).toEqual([]);
  });

  it(`selected 位读入即转成选择集并清掉：窗口里的勾选不是文档内容`, () => {
    const src = sample();
    const rec = src.toRecord();
    const selectedRaw = rec.objects.find((o) => (o.flags & OBJ_FLAG.selected) !== 0);
    expect(selectedRaw).toBeDefined();
    const { page } = roundtrip(src);
    expect(page.selection).toEqual([selectedRaw?.id]);
    expect(page.metaOf(selectedRaw?.id as number).flags & OBJ_FLAG.selected).toBe(0);
  });

  it('视图字段（缩放与视口左上的世界点）写回 VIEW，读回来还是同一个视口（#76）', () => {
    const src = sample();
    src.setViewport({ ...src.viewport, origin: { x: -3.5, y: 2.25 }, scale: 63 });
    const { page } = roundtrip(src);
    expect(page.view.scale).toBe(63);
    expect(page.viewport.origin).toEqual({ x: -3.5, y: 2.25 });
    expect(page.viewport.scale).toBe(63);
  });

  it('同一页重存逐字节一致（第 20 节第 6 条的确定性）', () => {
    const once = roundtrip(sample());
    const twice = roundtrip(once.page);
    expect([...twice.bytes]).toEqual([...once.bytes]);
  });

  it('没有被任何消费者读到的 PAGE bit2 原样往返，不因为「没人用」就被抹掉', () => {
    const src = sample();
    src.flags |= PAGE_FLAG.pageLocked;
    const { page } = roundtrip(src);
    expect(page.flags).toBe(src.flags);
  });

  it('装配时给一个不存在的 meta 也拿得到默认值，面板不会因为缺账而崩', () => {
    const page = newPage();
    const m = page.metaOf(999);
    expect(m.style).toEqual(defaultStyle());
    expect(m.label).toBe('');
    expect(m.flags).toBe(OBJ_FLAG.visible);
  });
});

/**
 * 参数那四格的写入通道（2.5）。钉的是「一格一个键」：面板四行、画布滑块、对话框都汇到
 * `setNumField`，而它只认 `field` 说要改哪一格——若改成按顺序或按值猜，四格就会互相顶掉。
 */
describe('Page：数字格 setNumField（2.5 / 2.7）', () => {
  const cellOf = (page: Page, id: number, key: 'value' | 'min' | 'max' | 'step'): number =>
    (page.scene.node(id)!.params.value as Record<'value' | 'min' | 'max' | 'step', number>)[key];

  it('只动指定的那一格，其余三格连对象引用都不换', () => {
    const page = newPage();
    const p = page.add(parameter()).id;
    const before = page.scene.node(p)!.params;
    page.setNumField([p], 'max', 5);
    expect(cellOf(page, p, 'max')).toBe(5);
    expect([cellOf(page, p, 'value'), cellOf(page, p, 'min'), cellOf(page, p, 'step')]).toEqual([1, 0, 0]);
    // 写回去的是新的一份 params，旧的没被就地改过——命令层的快照靠这个引用才能装回去
    expect(page.scene.node(p)!.params).not.toBe(before);
    expect(before).toEqual(parameter());
  });

  it('混在里面的非参数对象跳过，不改坏也不报错（3.3：坏输入只当无事发生）', () => {
    const page = newPage();
    const p = page.add(parameter()).id;
    const a = page.add(free(0, 0)).id;
    const aParams = page.scene.node(a)!.params;
    page.setNumField([a, p], 'step', 0.25);
    expect(cellOf(page, p, 'step')).toBe(0.25);
    expect(page.scene.node(a)!.params).toBe(aParams);
  });

  it('文档层不夹取：写 3.4 就是 3.4，求值出来的那个数才是 2（#29 的分工）', () => {
    const page = newPage();
    const p = page.add(parameter()).id; // min 0 / max 2 / step 0
    page.setNumField([p], 'value', 3.4);
    expect(cellOf(page, p, 'value')).toBe(3.4);
    const g = page.scene.geometryOf(p);
    if (g === null || g.kind !== 'measure') throw new Error('参数求值结果不是度量');
    expect(g.values[0]).toBeCloseTo(2, 10);
  });

  /**
   * 区间填反了是**求值**要说的事，不是文档层要救的事（3.3）：这一格把「谁负责判」钉住——
   * 面板若先把 min 夹到 max 之下，用户就看到自己打的数被悄悄改掉，而那才是第二个真值。
   */
  it('区间填反了不在这里救：payload 原样留着，求值把这一格判成无效并冻结上一次', () => {
    const page = newPage();
    const p = page.add(parameter()).id; // min 0 / max 2
    page.setNumField([p], 'min', 10);
    expect(cellOf(page, p, 'min')).toBe(10);
    expect(page.scene.node(p)!.state).toBe('invalid');
    const frozen = page.items().find((i) => i.id === p)?.geometry;
    if (frozen === null || frozen === undefined || frozen.kind !== 'measure') throw new Error('无效的参数没有冻结住度量');
    expect(frozen.values[0]).toBeCloseTo(1, 10);
    // 轨道也跟着冻结的那一份走：区间住在求值结果里，画布不会拿着一对倒转的端点去排版（#30）
    expect(frozen.range).toEqual({ min: 0, max: 2 });
  });
});

describe('Page：页面级设置（属性面板与「显示」菜单的那几条通道，#84）', () => {
  it('三个显示位逐个开合，其余位不受影响', () => {
    const page = newPage();
    const before = page.flags;
    for (const name of ['showGrid', 'showAxes', 'pageLocked'] as const) {
      expect(page.pageFlag(name)).toBe((before & PAGE_FLAG[name]) !== 0);
      page.setPageFlag(name, !page.pageFlag(name));
      expect(page.pageFlag(name)).toBe(!((before & PAGE_FLAG[name]) !== 0));
      // 只动这一位：另两位必须留在原处，否则「关网格」会顺手解锁整页
      for (const other of ['showGrid', 'showAxes', 'pageLocked'] as const) {
        if (other === name) continue;
        expect(page.pageFlag(other)).toBe((before & PAGE_FLAG[other]) !== 0);
      }
      page.setPageFlag(name, (before & PAGE_FLAG[name]) !== 0);
    }
    expect(page.flags).toBe(before);
  });

  it('网格图案与显示位各管一头（#51）：换图案不点亮网格，开网格不改图案', () => {
    const page = newPage();
    page.setPageFlag('showGrid', false);
    page.setGridMode(3);
    expect(page.view.gridMode).toBe(3);
    expect(page.pageFlag('showGrid')).toBe(false);
    // 图案有了、位没开 → 不画：这条分界是 #51 的全部理由
    expect(page.config().grid).toBeNull();
    page.setPageFlag('showGrid', true);
    expect(page.config().grid?.mode).toBe('polar');
    // 反过来：位开着而图案是 none 也不画
    page.setGridMode(0);
    expect(page.pageFlag('showGrid')).toBe(true);
    expect(page.config().grid).toBeNull();
    page.setGridMode(1);
    expect(page.config().grid?.mode).toBe('square');
  });

  it('口径字段合法才收：坏输入保持原值而不是把整页毒掉', () => {
    const page = newPage();
    const docs = { ...page.docs };
    page.setCaliber({ gridSpacing: 0 });
    page.setCaliber({ gridSpacing: -2 });
    page.setCaliber({ gridSpacing: Number.NaN });
    expect(page.docs.gridSpacing).toBe(docs.gridSpacing);
    page.setCaliber({ angleUnit: 7 });
    page.setCaliber({ defaultUnit: 99 });
    expect(page.docs.angleUnit).toBe(docs.angleUnit);
    expect(page.docs.defaultUnit).toBe(docs.defaultUnit);
    page.setCaliber({ gridSpacing: 0.5, angleUnit: 1, defaultUnit: 2, decimals: 4 });
    expect(page.docs.gridSpacing).toBe(0.5);
    expect(page.docs.angleUnit).toBe(1);
    expect(page.docs.defaultUnit).toBe(2);
    expect(page.defaultDecimals).toBe(4);
    // 落盘的是 DOCS 那一格本身，不是另一份内存字段（M5-E2）
    expect(page.docs.defaultDecimals).toBe(4);
  });

  it('小数位超出内核口径时夹取，负数不会让格式化器崩', () => {
    const page = newPage();
    page.setCaliber({ decimals: 99 });
    expect(page.defaultDecimals).toBe(15);
    page.setCaliber({ decimals: -3 });
    expect(page.defaultDecimals).toBe(0);
    page.setCaliber({ decimals: 2.6 });
    expect(page.defaultDecimals).toBe(3);
    page.setCaliber({ decimals: Number.NaN });
    expect(page.defaultDecimals).toBe(3);
  });

  it('吸附的三个位各归各位：子位被单独打开时总开关跟着起来，关总开关不洗掉子位', () => {
    const page = newPage();
    page.setSnapFlags({ enabled: false });
    expect(page.docs.snapEnabled).toBe(false);
    expect(page.snapOptions().enabled).toBe(false);
    page.setSnapFlags({ enabled: true });
    expect(page.snapOptions().enabled).toBe(true);

    page.setSnapFlags({ enabled: false, toGrid: false, toObject: false });
    page.setSnapFlags({ toGrid: true });
    expect(page.snapOptions().toGrid).toBe(true);
    // 「只吸格点」是 内部规范 2.9 要的一档：对象吸附位不该被顺带打开
    expect(page.snapOptions().toObject).toBe(false);
    // 单独开子位却把总开关留在关上的话，用户看到的是「勾了没反应」，所以这里替他把闸开（#89）
    expect(page.snapOptions().enabled).toBe(true);

    page.setSnapFlags({ enabled: false });
    expect(page.snapOptions().enabled).toBe(false);
    // 反向不清洗：临时关掉吸附再开回来，两个子位还是用户原来选的那两个
    expect(page.snapOptions().toGrid).toBe(true);
    page.setSnapFlags({ enabled: true });
    expect(page.snapOptions().toGrid).toBe(true);

    page.setSnapFlags({ toGrid: false, toObject: true });
    expect(page.snapOptions().toGrid).toBe(false);
    expect(page.snapOptions().toObject).toBe(true);
  });

  it('默认字体是文档口径：空串与纯空白不改写当前值，标签因此不会拿到畸形 font 声明', () => {
    const page = newPage();
    const before = page.docs.defaultFont;
    page.setCaliber({ defaultFont: '   ' });
    expect(page.docs.defaultFont).toBe(before);
    page.setCaliber({ defaultFont: ' serif ' });
    expect(page.docs.defaultFont).toBe('serif');
  });

  it('动画位逐对象记账，速度只收正数（播放器属 M5，这一层只搬）', () => {
    const page = newPage();
    const a = page.add(free(0, 0)).id;
    const b = page.add(free(1, 0)).id;
    page.setAnimation([a, b], true, 2);
    expect(page.metaOf(a).animated).toBe(true);
    expect(page.metaOf(b).animSpeed).toBe(2);
    page.setAnimation([a], false);
    expect(page.metaOf(a).animated).toBe(false);
    expect(page.metaOf(b).animSpeed).toBe(2);
    page.setAnimation([b], true, 0);
    expect(page.metaOf(b).animSpeed).toBe(2);
  });

  it('页面级设置跟着 `toRecord()` 进文件：界面上改完再存，位与图案都在字节里', () => {
    const page = newPage();
    page.setPageFlag('showAxes', true);
    page.setPageFlag('showGrid', false);
    page.setGridMode(2);
    const rec = page.toRecord();
    expect(rec.flags & PAGE_FLAG.showAxes).toBe(PAGE_FLAG.showAxes);
    expect(rec.flags & PAGE_FLAG.showGrid).toBe(0);
    expect(rec.view.gridMode).toBe(2);
    const back = Page.fromRecord(rec, { caliber: page.caliber });
    expect(back.page.pageFlag('showAxes')).toBe(true);
    expect(back.page.pageFlag('showGrid')).toBe(false);
    expect(back.page.view.gridMode).toBe(2);
  });
  it('小数位写回 params、单位后缀写进 meta：两处的口径不同，别把它们混成一个字段', () => {
    const page = newPage();
    const a = page.add(free(0, 0)).id;
    const b = page.add(free(3, 4)).id;
    const m = page.add({ type: ObjType.MEASURE_DISTANCE, value: { decimals: 2, anchor: { x: 0, y: 0 } } }, [a, b]).id;
    expect(m).toBeGreaterThan(0);
    page.setDecimals([m], 4);
    expect((page.scene.node(m)!.params.value as { decimals: number }).decimals).toBe(4);
    // 文本里的位数跟着变：这一格改的确实是渲染读的那份
    const g = page.scene.geometryOf(m);
    expect(g?.kind === 'measure' ? g.text : null).toMatch(/5\.0000/);
    // 夹取与「没有这一格就跳过」：点对象不受影响
    page.setDecimals([m, a], 99);
    expect((page.scene.node(m)!.params.value as { decimals: number }).decimals).toBe(15);
    expect(page.scene.node(a)!.params.type).toBe(ObjType.FREE_POINT);
    page.setUnitOverride([m], 'px');
    expect(page.metaOf(m).unitOverride).toBe('px');
    expect((page.scene.node(m)!.params.value as { decimals: number }).decimals).toBe(15);
  });

  it('整页锁定是叠加闸，不改写逐对象的锁定位（#88）', () => {
    const page = newPage();
    const a = page.add(free(0, 0)).id;
    const b = page.add(free(1, 0)).id;
    page.setLocked([a], true);
    page.setPageFlag('pageLocked', true);
    expect(page.selectable([a, b])).toEqual([]);
    // #74：锁定的对象仍进命中表但带 `locked`，剔除发生在 `hitCandidates`——这里钉的是「两个都标上了」。
    // 按 id 取值而不是比数组：`idsInDepOrder()` 给的是依赖序，两个互不依赖的点没有先后承诺
    const lockedOf = () => new Map(page.targets(stubText()).map((t) => [t.id, t.locked]));
    expect([...lockedOf().values()]).toEqual([true, true]);
    // 解锁整页后：b 回来，而 a 仍然单独锁着——「一次页面级操作抹掉 N 个对象级决定」就是这里要挡的错
    page.setPageFlag('pageLocked', false);
    expect(page.selectable([a, b])).toEqual([b]);
    expect(lockedOf().get(a)).toBe(true);
    expect(lockedOf().get(b)).toBe(false);
    expect((page.metaOf(a).flags & OBJ_FLAG.locked) !== 0).toBe(true);
  });

  it('锁定整页会把已选中的对象请出选择集，解锁不会自动选回', () => {
    const page = newPage();
    const a = page.add(free(0, 0)).id;
    page.select([a]);
    page.setPageFlag('pageLocked', true);
    expect(page.selection).toEqual([]);
    page.setPageFlag('pageLocked', false);
    expect(page.selection).toEqual([]);
  });
});

/**
 * 迭代表换深度来源（2.7，M5-E2）。钉的是「parents 与 params 必须同时变」：
 * 深度参数必须是 parents 的最后一项，求值器在 `iteration_depth_not_last_parent` 那里钉死这条，
 * 所以分开写两处会在中间那一帧造出一个必然失效的迭代。
 */
describe('Page：setIterationDepthSource', () => {
  const iterationParams = (depth: number, depthSource: number): Params =>
    ({ type: ObjType.ITERATION, value: { depth, depthSource, initialCount: 1 } } as Params);

  function fixture() {
    const page = newPage();
    const a = page.add(free(0, 0)).id; // 初象
    const b = page.add(free(2, 0)).id; // 映象（这里不关心求值是否有效，只测构造定义的搬运）
    const p1 = page.add(parameter()).id;
    const p2 = page.add(parameter()).id;
    const it = page.add(iterationParams(3, 0), [a, b]).id;
    return { page, a, b, p1, p2, it };
  }

  const valueOf = (page: Page, id: number) => page.scene.node(id)!.params.value as { depth: number; depthSource: number; initialCount: number };

  it('常数 → 参数：父项末尾追加那个参数，depthSource 同时改；深度与初象个数不动', () => {
    const { page, a, b, p1, it } = fixture();
    page.setIterationDepthSource([it], p1);
    expect(page.scene.parentsOf(it)).toEqual([a, b, p1]);
    expect(valueOf(page, it)).toEqual({ depth: 3, depthSource: p1, initialCount: 1 });
  });

  it('参数 → 常数：末尾那一格摘掉，depthSource 归零', () => {
    const { page, a, b, p1, it } = fixture();
    page.setIterationDepthSource([it], p1);
    page.setIterationDepthSource([it], 0);
    expect(page.scene.parentsOf(it)).toEqual([a, b]);
    expect(valueOf(page, it).depthSource).toBe(0);
  });

  it('换一个参数：只换末尾那一格，前面的初象与映象一个不动', () => {
    const { page, a, b, p1, p2, it } = fixture();
    page.setIterationDepthSource([it], p1);
    page.setIterationDepthSource([it], p2);
    expect(page.scene.parentsOf(it)).toEqual([a, b, p2]);
    expect(valueOf(page, it).depthSource).toBe(p2);
  });

  it('非法来源整格跳过：不是参数、不存在、等于自己、不是迭代对象，都不动那一份定义', () => {
    const { page, a, p1, it } = fixture();
    const before = page.scene.parentsOf(it);
    page.setIterationDepthSource([it], a); // 自由点，不是参数
    page.setIterationDepthSource([it], 9999); // 不存在
    page.setIterationDepthSource([it], it); // 自己
    page.setIterationDepthSource([a], p1); // 不是迭代
    expect(page.scene.parentsOf(it)).toEqual(before);
    expect(valueOf(page, it).depthSource).toBe(0);
  });

  it('混合选择只改其中的迭代，别的格子安静跳过', () => {
    const { page, a, b, p1, it } = fixture();
    page.setIterationDepthSource([a, it], p1);
    expect(page.scene.parentsOf(it)).toEqual([a, b, p1]);
    expect(page.scene.parentsOf(a)).toEqual([]);
  });
});

describe('作图样例：Soddy 圆是动态构造', () => {
  it('外心 + 截取切点做出内切圆；拖动圆心后仍与三个等圆相切', () => {
    const page = newPage();
    const soddy = EXAMPLES.find((e) => e.id === 'soddy-circle');
    expect(soddy).toBeDefined();
    soddy!.build(page);

    const items = page.items();
    const inner = items.find((i) => i.label === 's');
    expect(inner).toBeDefined();
    const given = items.filter((i) => (i.type === ObjType.CIRCLE_CP || i.type === ObjType.CIRCLE_CR) && i.id !== inner!.id);
    expect(given).toHaveLength(3);

    const circleOf = (id: number) => {
      const g = page.scene.geometryOf(id);
      if (g === null || g.kind !== 'circle') throw new Error(`#${id} 不是圆`);
      return g;
    };
    const tangency = (): void => {
      const s = circleOf(inner!.id);
      for (const c of given) {
        const g = circleOf(c.id);
        expect(Math.hypot(s.center.x - g.center.x, s.center.y - g.center.y)).toBeCloseTo(g.r + s.r, 6);
      }
    };

    // 默认等边构型：内 Soddy 圆半径 = R(2√3−3)/3（R = 2）
    expect(circleOf(inner!.id).r).toBeCloseTo(2 / (3 + 2 * Math.sqrt(3)), 6);
    tangency();

    // 拖动一个圆心（半径点已隐藏，半径不变），外心、切点、圆都应重算
    const a = page.items().find((i) => i.label === 'A');
    expect(a).toBeDefined();
    page.scene.replaceParams(a!.id, { type: ObjType.FREE_POINT, value: { x: -1, y: -1 } });
    tangency();
  });
});

describe('作图样例都能装配成有效对象', () => {
  for (const example of EXAMPLES) {
    it(example.title, () => {
      const page = newPage();
      example.build(page);
      const invalid = page.items().filter((i) => i.geometry === null);
      expect(invalid.map((i) => i.id)).toEqual([]);
    });
  }
});

describe('IMAGE：内核只产出一个带 src 的四边形', () => {
  it('按中心与宽高摆正，src 原样带进几何', () => {
    const page = newPage();
    const made = page.add({
      type: ObjType.IMAGE,
      value: { src: 'data:image/svg+xml,%3Csvg%2F%3E', center: { x: 1, y: 2 }, width: 4, height: 2 }
    });
    expect(made.ok).toBe(true);
    const g = page.scene.geometryOf(made.id);
    if (g === null || g.kind !== 'image') throw new Error('IMAGE 没有产出 image 几何');
    expect(g.src).toBe('data:image/svg+xml,%3Csvg%2F%3E');
    expect(g.quad).toEqual([
      { x: -1, y: 1 },
      { x: 3, y: 1 },
      { x: 3, y: 3 },
      { x: -1, y: 3 }
    ]);
  });
});
