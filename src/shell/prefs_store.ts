/**
 * 偏好的落盘（M4-G-2，4.2）。
 *
 * 整个 `src/ui/` 里刻意不出现 `localStorage`：那一层只认「字符串进、`UiPrefs` 出」的纯函数
 * （`parsePrefs` / `serializePrefs`），这样偏好能在 node 里逐条单测，也让 Electron 侧换存储载体
 * （userData 下的 json）时只需要换这一个文件。#86 说的就是这条边界。
 *
 * 坏值不报错：读不出来就整份退回默认（`parsePrefs` 里做），写失败也不弹提示——
 * 隐私模式 / 配额满 / Electron 里文件只读，都不该让画布停止响应。
 */

import { PREFS_STORAGE_KEY, parsePrefs, serializePrefs, type UiPrefs } from '../ui/prefs';

export function loadPrefs(store: Pick<Storage, 'getItem'> | null): UiPrefs {
  if (store === null) return parsePrefs(null);
  let raw: string | null = null;
  try {
    raw = store.getItem(PREFS_STORAGE_KEY);
  } catch {
    return parsePrefs(null);
  }
  return parsePrefs(raw);
}

export function savePrefs(store: Pick<Storage, 'setItem'> | null, prefs: UiPrefs): void {
  if (store === null) return;
  try {
    store.setItem(PREFS_STORAGE_KEY, serializePrefs(prefs));
  } catch {
    /* 见上：写不进去只是下次启动退回默认布局，不是用户的错，也不该打断他正在画的东西 */
  }
}

/** 隐私模式下 `window.localStorage` 的**属性访问本身**就会抛，所以取值也要包起来 */
export function browserStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
