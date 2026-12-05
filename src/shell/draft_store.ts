/**
 * 未保存缓存与「最近打开」的落点。
 *
 * 浏览器里没有文件路径，也没有「当前文件」可写回，所以这里存的是**整份 `.gsb` 字节**：
 * 编辑过程中防抖写一份草稿，欢迎页据此提供「恢复未保存的缓存」；显式保存/打开过的文档
 * 另外记进「最近」，下次从欢迎页一键回来。存储用 localStorage，满了就安静放弃——
 * 缓存不是产品路径，写不进去不该弹错挡住用户。
 */

export interface StoredDoc {
  readonly name: string;
  readonly time: number;
  readonly bytes: Uint8Array;
}

const DRAFT_KEY = 'dsg.draft.v1';
const RECENT_KEY = 'dsg.recent.v1';
const MAX_RECENT = 5;
/** 单个文档上限 2 MB：再大就不进 localStorage，避免把整个站点配额吃光 */
const MAX_BYTES = 2 * 1024 * 1024;

function encode(bytes: Uint8Array): string {
  let text = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    text += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(text);
}

function decode(text: string): Uint8Array {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function parse(raw: string | null): StoredDoc | null {
  if (raw === null) return null;
  try {
    const one = JSON.parse(raw) as { name?: unknown; time?: unknown; bytes?: unknown };
    if (typeof one.name !== 'string' || typeof one.time !== 'number' || typeof one.bytes !== 'string') return null;
    return { name: one.name, time: one.time, bytes: decode(one.bytes) };
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 隐私模式 / 配额满：缓存失败不打扰用户 */
  }
}

function remove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* 同上 */
  }
}

export function loadDraft(): StoredDoc | null {
  return parse(localStorage.getItem(DRAFT_KEY));
}

export function saveDraft(name: string, bytes: Uint8Array): void {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) return;
  write(DRAFT_KEY, { name, time: Date.now(), bytes: encode(bytes) });
}

export function clearDraft(): void {
  remove(DRAFT_KEY);
}

export function clearRecent(): void {
  remove(RECENT_KEY);
}

export function loadRecent(): readonly StoredDoc[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (raw === null) return [];
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return [];
    return list.map((one) => parse(JSON.stringify(one))).filter((one): one is StoredDoc => one !== null);
  } catch {
    return [];
  }
}

/** 显式保存 / 打开时记一笔。同名只留最新一份，最多 5 份 */
export function pushRecent(name: string, bytes: Uint8Array): void {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) return;
  const kept = loadRecent().filter((one) => one.name !== name);
  const list = [{ name, time: Date.now(), bytes: encode(bytes) }, ...kept.map((one) => ({ name: one.name, time: one.time, bytes: encode(one.bytes) }))].slice(0, MAX_RECENT);
  write(RECENT_KEY, list);
}
