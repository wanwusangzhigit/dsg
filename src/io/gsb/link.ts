import { Scene } from '../../core/index';
import type { EncodeCtx } from './payload';
import { defaultExtras, defaultHead, defaultStyle, type DecodedObject, type ObjectRecord, type PageRecord } from './model';

/**
 * `PageRecord` ↔ `Scene` 的桥（第 7.4 节与铁律 2 的落点）。
 *
 * 这一层存在的理由是格式与内核之间那条边界：文件里一个对象带着 label / style / flags /
 * 缓存字段与内核根本不认识的类型，而 `Scene` 里只有「定义 + 依赖 + 几何」。
 * 装回时按 id 交给 `Scene.loadObjects`（不重编号，否则表达式与轨迹的 id 引用就改了），
 * 装不进去的对象**只从场景里缺席**——它在 `PageRecord` 里的原样字节仍在，重新保存时照常回写。
 *
 * 于是第 7.4 节登记的三件事同时成立：
 * - 未知 / 未实现 / 解坏的类型：字节保留，不洗掉（M8 补上 TEXT 与 IMAGE 时不必改格式）；
 * - 它的依赖者：连带缺席（`loadObjects` 的「父不在图里」级联，不需要这里再遍历一次图）；
 * - 用户看得见：每个被丢的对象带页号、id 与原因进 `LinkedPage.dropped`。
 */

/** 装配阶段的损失清单：`why` 取 foreign 的三种原词与 `loadObjects` 的拒绝原因 */
export interface DroppedObject {
  readonly pageId: number;
  readonly id: number;
  readonly why: string;
}

export interface LinkedPage {
  readonly scene: Scene;
  /** 实际进场景的 id，按装回顺序（父在前） */
  readonly loaded: readonly number[];
  readonly dropped: readonly DroppedObject[];
}

export function linkPage(page: PageRecord): LinkedPage {
  const dropped: DroppedObject[] = [];
  const entries = [];
  for (const rec of page.objects) {
    if (rec.kind === 'foreign') {
      dropped.push({ pageId: page.pageId, id: rec.id, why: rec.why });
      continue;
    }
    entries.push({ id: rec.id, params: rec.params, parents: [...rec.parents] });
  }
  const scene = new Scene();
  const out = scene.loadObjects(entries);
  for (const rej of out.rejected) dropped.push({ pageId: page.pageId, id: rej.id, why: rej.why });
  return { scene, loaded: out.loaded, dropped };
}

/**
 * 场景写回页面：顺序沿用原页面（对象次序在 8.4 里没有语义，但保持不动让人能读出文件的 diff），
 * 显示数据从原记录搬过来，定义取自场景当前值。
 * 场景里没有的 id（被丢的 foreign、级联丢弃的对象）原样带回，一个新字节都不改。
 */
export function unlinkPage(page: PageRecord, scene: Scene): PageRecord {
  const objects: ObjectRecord[] = [];
  const emitted = new Set<number>();
  for (const rec of page.objects) {
    emitted.add(rec.id);
    const node = rec.kind === 'decoded' ? scene.node(rec.id) : undefined;
    if (rec.kind === 'foreign' || node === undefined) {
      objects.push(rec);
      continue;
    }
    const next: DecodedObject = {
      kind: 'decoded',
      id: rec.id,
      type: node.params.type,
      flags: rec.flags,
      parents: [...node.parents],
      label: rec.label,
      style: rec.style,
      params: node.params,
      extras: rec.extras
    };
    objects.push(next);
  }
  // 交互构造的新对象（文件里没有）追加在末尾，显示数据取默认值
  for (const id of scene.idsInDepOrder()) {
    if (emitted.has(id)) continue;
    const node = scene.node(id);
    if (node === undefined) continue;
    emitted.add(id);
    const head = defaultHead(id);
    objects.push({
      kind: 'decoded',
      id,
      type: node.params.type,
      flags: head.flags,
      parents: [...node.parents],
      label: head.label,
      style: defaultStyle(),
      params: node.params,
      extras: defaultExtras()
    });
  }
  return { ...page, objects };
}

/**
 * 缓存字段的取材器：TRANSFORM_IMAGE 的 matrix 与 LOCUS 的 cached_polyline 都要求
 * 「与求值同源」（第 7.5 / 7.7 节），因此只能从场景现取，不能由页面记录提供。
 */
export function sceneEncodeCtx(scene: Scene): (rec: ObjectRecord) => EncodeCtx {
  return (rec) =>
    rec.kind === 'decoded'
      ? { self: scene.geometryOf(rec.id), args: rec.parents.map((id) => scene.geometryOf(id)) }
      : { self: null, args: [] };
}
