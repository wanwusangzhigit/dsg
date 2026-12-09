/**
 * 欢迎页（参考 VS Code）：启动时给出「新建 / 打开 / 恢复缓存 / 最近」，
 * 选完一个才把画布露出来。
 *
 * 页面的 DOM 写在 `web/index.html`（标题、动作、最近列表的容器），这里只负责：
 * 读缓存、把「最近」与草稿的条目填进去、把选择交给调用者。缓存本身归 `draft_store.ts`。
 */

import { read } from '../io/gsb/doc';
import { clearDraft, clearRecent, loadDraft, loadRecent, type StoredDoc } from './draft_store';

export interface WelcomeActions {
  /** 新建一份空文档（调用者负责清掉旧草稿） */
  create(): void;
  /** 打开一份字节。返回 `false` 时欢迎页原地显示原因，不进入画布 */
  open(name: string, bytes: Uint8Array): { ok: boolean; message: string };
  /** 进画布并开始新手教学（调用者负责先换一张白纸） */
  tutorial(): void;
  /** 新建一道作图题目：换白纸并打开条件编辑浮层 */
  problem(): void;
  /** 打开 /examples 作图样例页（整页导航） */
  examples(): void;
}

export interface WelcomeHandle {
  show(): void;
  hide(): void;
  refresh(): void;
  isOpen(): boolean;
}

function objectsOf(bytes: Uint8Array): number {
  const parsed = read(bytes);
  if (!parsed.ok) return 0;
  return parsed.value.doc.pages.reduce((n, page) => n + page.objects.length, 0);
}

function when(time: number): string {
  return new Date(time).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function metaOf(one: StoredDoc): string {
  const count = objectsOf(one.bytes);
  return `${one.name} · ${count} 个对象 · ${when(one.time)}`;
}

/**
 * 强制刷新：清掉可能残留的 Cache Storage 与 Service Worker，再带上时间戳重新请求整页。
 * 页面与模块的响应头都是 `max-age=0, must-revalidate`，重新请求就会拿到服务器上的最新代码；
 * 时间戳让文档 URL 本身也变一下，避免请求仍从浏览器缓存里取出旧 HTML。
 * 清缓存失败也继续刷新——能拿到的最新代码总比停在旧页面强。
 */
async function forceReload(): Promise<void> {
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((reg) => reg.unregister()));
    }
  } catch {
    // 忽略：下一步的刷新仍要继续
  }
  const url = new URL(window.location.href);
  url.searchParams.set('_fresh', String(Date.now()));
  window.location.replace(url.toString());
}

export function mountWelcome(root: HTMLElement, actions: WelcomeActions): WelcomeHandle {
  const draftButton = root.querySelector<HTMLButtonElement>('#welcome-draft');
  const draftMeta = root.querySelector<HTMLElement>('#welcome-draft .welcome-meta');
  const recentBox = root.querySelector<HTMLElement>('#welcome-recent');
  const fileInput = root.querySelector<HTMLInputElement>('#welcome-file');
  const errorLine = root.querySelector<HTMLElement>('#welcome-error');
  const clearButton = root.querySelector<HTMLButtonElement>('[data-welcome="clear"]');
  const refreshButton = root.querySelector<HTMLButtonElement>('[data-welcome="refresh"]');
  if (draftButton === null || draftMeta === null || recentBox === null || fileInput === null || errorLine === null || clearButton === null || refreshButton === null) {
    throw new Error('欢迎页的 DOM 不完整：检查 web/index.html 的 #welcome 段');
  }

  const showError = (text: string): void => {
    errorLine.textContent = text;
  };

  const enter = (name: string, bytes: Uint8Array): void => {
    const result = actions.open(name, bytes);
    if (!result.ok) {
      showError(result.message);
      return;
    }
    showError('');
    hide();
  };

  const refresh = (): void => {
    const draft = loadDraft();
    draftButton.hidden = draft === null;
    if (draft !== null) {
      draftMeta.textContent = `（${metaOf(draft)}）`;
      draftButton.dataset['name'] = draft.name;
    } else {
      draftMeta.textContent = '';
      delete draftButton.dataset['name'];
    }

    const recent = loadRecent();
    // 草稿和最近都没有时，清空缓存这个入口没有意义，也就不用占一行
    clearButton.hidden = draft === null && recent.length === 0;
    recentBox.replaceChildren();
    if (recent.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'welcome-empty';
      empty.textContent = '还没有最近文档，新建或打开一份开始。';
      recentBox.appendChild(empty);
      return;
    }
    recent.forEach((one, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset['index'] = String(index);
      button.textContent = metaOf(one);
      button.addEventListener('click', () => enter(one.name, one.bytes));
      recentBox.appendChild(button);
    });
  };

  const show = (): void => {
    showError('');
    refresh();
    root.hidden = false;
  };

  const hide = (): void => {
    root.hidden = true;
  };

  root.querySelector<HTMLButtonElement>('[data-welcome="new"]')?.addEventListener('click', () => {
    actions.create();
    showError('');
    hide();
  });

  root.querySelector<HTMLButtonElement>('[data-welcome="open"]')?.addEventListener('click', () => {
    fileInput.click();
  });

  root.querySelector<HTMLButtonElement>('[data-welcome="tutorial"]')?.addEventListener('click', () => {
    showError('');
    hide();
    actions.tutorial();
  });

  root.querySelector<HTMLButtonElement>('[data-welcome="problem"]')?.addEventListener('click', () => {
    showError('');
    hide();
    actions.problem();
  });

  root.querySelector<HTMLButtonElement>('[data-welcome="examples"]')?.addEventListener('click', () => {
    actions.examples();
  });

  draftButton.addEventListener('click', () => {
    const draft = loadDraft();
    if (draft !== null) enter(draft.name, draft.bytes);
    else refresh();
  });

  clearButton.addEventListener('click', () => {
    clearDraft();
    clearRecent();
    refresh();
  });

  refreshButton.addEventListener('click', () => {
    void forceReload();
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file === undefined) return;
    void file
      .arrayBuffer()
      .then((buffer) => enter(file.name.replace(/\.dsg$/i, ''), new Uint8Array(buffer)))
      .catch(() => showError('读取这个文件失败'));
  });

  return { show, hide, refresh, isOpen: () => !root.hidden };
}
