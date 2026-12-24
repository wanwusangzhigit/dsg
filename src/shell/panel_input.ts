/**
 * `Page` → `PanelInput`（M4-G-2）。
 *
 * 属性面板、对象列表与对话框读的是同一本账，而这本账的唯一所有者是 `Page`（#75）。
 * 这个文件是唯一的翻译处：把文档里的字段摊成 `src/ui/panel.ts` 声明的那几个结构。
 * 它单独成文件而不是留在 `App` 里，有两个理由：
 * 1. 纯 TS，不碰 DOM，因而在 node 里就能测（浏览器外壳与 Electron 外壳共用它）；
 * 2. 「面板显示了什么」与「面板怎么画」是两件事，混在一个 500 行的类里就没人分得清。
 */

import type { DrawItem } from '../render/display';
import { numFieldsOf } from '../core/objects/params';
import { ObjType } from '../core/objects/types';
import { gridModeNameOf } from '../ui/action';
import { documentStateOf, type IterationInfo, type NumCell, type PageState, type PanelInput, type PanelObject } from '../ui/panel';
import type { AnimState, Animator } from '../document/animation';
import type { Page } from '../document/page';

/** MEASURE_* / CALCULATION / PARAMETER 的 `decimals` 就在 params 里（8.4），其余类型跟随文档默认 */
function decimalsOf(page: Page, id: number): number {
  const node = page.scene.node(id);
  const value = node?.params.value;
  if (value !== null && typeof value === 'object' && 'decimals' in value) {
    const d = (value as { decimals: number }).decimals;
    if (Number.isFinite(d)) return d;
  }
  return page.defaultDecimals;
}

/**
 * 这一格上可改的数（2.5 的参数四格 + 2.7 的采样段数 / 取样区间 / 迭代深度）。
 *
 * 有哪几格**不由这里数**：读的是内核的 `numFieldsOf(type)`，于是「轨迹有没有采样段数这一行」
 * 只有一个答案的地方在 `core/objects/params.ts` 那张表里。值取 payload 原样，不取求值结果——
 * 「值」那一格由面板换成求值后的那一个显示（#29），这里再算一遍就是第二套真值。
 */
function numbersOf(page: Page, id: number): readonly NumCell[] {
  const node = page.scene.node(id);
  if (node === undefined) return [];
  const fields = numFieldsOf(node.params.type);
  if (fields.length === 0) return [];
  // 只有那三型的 payload 会走到这里，而它们的可改格全是数（或 null）——`numFieldsOf` 空表已经挡掉了其余
  const value = node.params.value as unknown as Record<string, number | null>;
  const cells: NumCell[] = [];
  for (const field of fields) {
    const source = value.depthSource ?? 0;
    if (field === 'depth' && Number.isFinite(source) && source !== 0) {
      // 改不了但不是死框：那一格被哪个参数代管了要说出来
      cells.push({ field, value: value.depth ?? null, readonlyReason: `深度由参数 ${page.displayNameOf(source)} 控制，改那个参数` });
      continue;
    }
    const v = value[field] ?? null;
    // 轨迹的区间端点留空 = 用宿主整条路径。框里给一句灰字，否则两个空框看着像「参数丢了」
    const placeholder =
      node.params.type === ObjType.LOCUS && (field === 'tMin' || field === 'tMax') && v === null ? '整条路径' : undefined;
    cells.push({ field, value: v, placeholder });
  }
  return cells;
}

/**
 * 迭代表那一组行的输入（2.7）。只有 `ITERATION` 给得出这一格；深度来源与初象个数都直接读
 * 内核 params，界面不再从 parents 的长度反推（parents 的布局是格式口径，不是显示口径）。
 */
function iterationOf(page: Page, id: number): IterationInfo | undefined {
  const node = page.scene.node(id);
  if (node === undefined || node.params.type !== ObjType.ITERATION) return undefined;
  const v = node.params.value;
  return { depthSource: v.depthSource, initialCount: v.initialCount };
}

function objectOf(page: Page, item: DrawItem, animOf: (id: number) => AnimState | null): PanelObject {
  const id = item.id;
  const style = page.styleOf(id);
  const meta = page.metaOf(id);
  return {
    id,
    type: item.type,
    name: page.displayNameOf(id),
    label: page.labelOf(id),
    style,
    visible: item.style.visible,
    locked: page.isLocked(id),
    labelVisible: style.labelVisible,
    geometry: item.geometry,
    invalid: item.state !== 'valid',
    parents: page.scene.parentsOf(id),
    decimals: decimalsOf(page, id),
    unitOverride: meta.unitOverride,
    animated: meta.animated,
    animSpeed: meta.animSpeed,
    // 可改的那几格数字在 payload 里，别处没有副本；有哪几格由内核那张表说，面板那几行因此在别人身上不出现
    numbers: numbersOf(page, id),
    iteration: iterationOf(page, id),
    // 现读：动画区间与配置属播放器，不在 `Page` 里（#116），所以这一格只能是问出来的而不是存出来的
    anim: animOf(id)
  };
}

/** 页面那一格：三个显示位 + 网格图案 + 吸附三位 + 演示模式（`presentation` 属界面，由调用者给） */
export function pageStateOf(page: Page, presentation: boolean): PageState {
  return {
    showGrid: page.pageFlag('showGrid'),
    showAxes: page.pageFlag('showAxes'),
    pageLocked: page.pageFlag('pageLocked'),
    // 编号认不出来时退回 `none` 而不是抛：文件里读到没编过的图案是数据问题（第 7.4 节），
    // 界面该显示「无格线」并照常渲染，而不是让整页起不来
    gridMode: gridModeNameOf(page.view.gridMode) ?? 'none',
    snapEnabled: page.docs.snapEnabled,
    snapToGrid: page.docs.snapToGrid,
    snapToObject: page.docs.snapToObject,
    presentation,
    objectCount: page.items().length
  };
}

/**
 * 界面要的那本账。顺序 = `items()` 的顺序（依赖序），面板与列表因此与画布叠放次序一致。
 * 每次界面同步都重新取一份：面板不缓存对象状态，缓存了就一定会有一处过期。
 */
export function panelInputOf(page: Page, presentation: boolean, animator?: Animator): PanelInput {
  const animOf = (id: number): AnimState | null => (animator === undefined ? null : animator.stateOf(id));
  return {
    objects: page.items().map((item) => objectOf(page, item, animOf)),
    selection: [...page.selection],
    page: pageStateOf(page, presentation),
    document: documentStateOf(page.docs, page.defaultDecimals),
    animState: animator === undefined ? undefined : { playing: animator.playing, rate: animator.speedRate }
  };
}
