/**
 * 意图 → 命令（agents.md 5 与 6 的接缝，也是禁止事项 3 的唯一落点）。
 *
 * 状态机每来一个鼠标事件就发一批意图，其中 `liveMove` / `liveSlide` 是拖动过程中的每一帧：
 * **立刻应用，但一条命令都不产生**。松手那一帧发的是 `endMove` / `endSlide`，于是这一批才配进撤销栈（#72）。
 * 合并在 `EditCommand.coalesceWith` 里做，所以「拖一个点 200 帧」在栈上只占一格。
 *
 * 占一格还不够，那一格必须回到**按下之前**：拖动中的每一帧都已经改了文档，松手时再拍快照拍到的是
 * 拖到一半的样子，撤销就成了「跳回上一帧」。所以第一帧 `live*` 进来时先拍一张起点（`DragAnchor`），
 * 松手那一批把它当作 `before` 交进 `commit`。没等到松手就换了别的事（Esc、点了别处、一批空意图）时
 * 起点不是扔掉而是**装回去**：那一段的位移栈上没有记录，留着就是一笔撤销不到的暗账。
 *
 * 为什么不判断「这一帧到底改了东西没有」：`commit` 里那句 `sameSnapshots` 已经免掉了空操作，
 * 而判据本身是「事后与事前等价」，与拖动无关。
 */

import type { ApplyOutcome } from '../interaction/apply';
import type { ToolIntent } from '../interaction/intents';
import { typeLabel } from '../interaction/machine';
import type { Page } from '../document/page';
import { commit, type Command } from './edit';
import type { DragAnchor } from './drag_anchor';
import { affectedIds, install } from './state';

/** 这一批意图里有没有该记一笔的（拖动中间态与选择变更都不算） */
export function stackable(intents: readonly ToolIntent[]): boolean {
  return intents.some(
    (i) => i.kind === 'construct' || i.kind === 'endMove' || i.kind === 'endSlide' || i.kind === 'endParam'
  );
}

/** 落一批意图：不需要记账的直接应用，需要的包成一条命令 */
export function commitIntents(page: Page, history: { push(command: Command): void }, intents: readonly ToolIntent[], anchor: DragAnchor): ApplyOutcome {
  const moved = dragIds(intents);
  const stacked = stackable(intents);
  if (!stacked) {
    // 拖动中间态：画面立刻跟着手走，栈上一格都不加。第一帧要拍下「按下那一刻」的样子，
    // 因为等松手那一批再拍就已经晚了（`DragAnchor`）
    if (moved.length > 0) anchor.note(page, affectedIds(page, moved));
    else {
      // 与拖动无关的一批（纯选择、Esc、空批次）：手上那段没有以松手收场的拖动就此作废。
      // 作废不是扔掉起点就完——中间帧已经改了文档，而这一段在栈上没有一格，
      // 于是那一点位移就成了撤销不到的暗账。装回起点，取消一段拖动等于什么都没发生
      const abandoned = anchor.take();
      if (abandoned !== null) install(page, abandoned, abandoned);
    }
    return page.apply(intents);
  }
  // 一段拖动的起点只配用一次：这一批要么把它当撤销的端点，要么（纯构造）把它丢掉
  const start = anchor.take();
  const label = describe(page, intents);
  // 构造类意图不动任何已有对象（依赖边只从父指向子），所以 `roots` 只给拖动类；
  // 新建的那些格子由 `commit` 的 id 水位认领
  return commit(page, history, {
    label,
    roots: moved,
    coalesceKey: coalesceKey(intents),
    ...(start === null ? {} : { before: start }),
    run: () => page.apply(intents)
  });
}

/** 这一批里被拖动的对象（`live*` 与 `end*` 都算：前者给起点拍照，后者用那一格当事前状态） */
function dragIds(intents: readonly ToolIntent[]): number[] {
  return intents.flatMap((i) =>
    i.kind === 'endMove' || i.kind === 'endSlide' || i.kind === 'liveMove' || i.kind === 'liveSlide' || i.kind === 'liveParam' || i.kind === 'endParam'
      ? [i.id]
      : []
  );
}

/**
 * 「撤销 移动 A」那一句。多于一件时列前两个再说总数——
 * 一格里塞八个名字在菜单里读不成句子，而用户要看的是「我刚才干了什么」这一件事。
 */
function describe(page: Page, intents: readonly ToolIntent[]): string {
  const labels: string[] = [];
  for (const i of intents) {
    // 两类分开判，而不是「不是 construct 就是拖动」：一批里混着 `select` 与 `liveMove` 是常态
    const text =
      i.kind === 'construct'
        ? `构造${typeLabel(i.type)}`
        : i.kind === 'endMove' || i.kind === 'endSlide'
          ? `移动 ${page.displayNameOf(i.id)}`
          : i.kind === 'endParam'
            ? `调整滑块 ${page.displayNameOf(i.id)}`
            : null;
    if (text !== null && !labels.includes(text)) labels.push(text);
  }
  if (labels.length === 0) return '修改';
  if (labels.length === 1) return labels[0] ?? '修改';
  return `${labels.slice(0, 2).join('、')} 等 ${labels.length} 项`;
}

/** 只有「纯粹的单个拖动」才允许与上一条合并：混进别的东西就不是同一件事的继续了 */
function coalesceKey(intents: readonly ToolIntent[]): string | undefined {
  if (intents.length !== 1) return undefined;
  const i = intents[0];
  if (i === undefined) return undefined;
  return i.kind === 'endMove' || i.kind === 'endSlide' ? `move:${i.id}` : i.kind === 'endParam' ? `param:${i.id}` : undefined;
}
