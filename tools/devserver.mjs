/**
 * 开发服务器（M4-F）：把 `.ts` 就地转成浏览器能执行的 JS，不引入任何构建依赖。
 *
 * 为什么不用打包器：本仓库的依赖只有 typescript 与 vitest（内部规范 第 13 节的离线要求），
 * 加一个 bundler 就多一个能坏的东西，而这里需要的只是两件事：
 *   1. 剥类型 —— 用 Node 自带的 `module.stripTypeScriptTypes`（`--experimental-strip-types` 的 API 形态）。
 *      `mode: 'transform'` 而不是 `'strip'`：源码里有 `export enum`（`core/objects/types.ts` 的 ObjType），
 *      `'strip'` 只在原地删类型标注，enum 会留下语法错误；`'transform'` 才把它降到 `const` 对象。
 *   2. 改写裸相对说明符 —— `import { x } from './app'` 在 Node ESM 与浏览器里都要求带扩展名。
 *      源码保持无扩展（与 vitest/tsc 的 `moduleResolution: bundler` 一致），只有从这里发出去的字节加 `.ts`。
 *
 * 默认只监听 127.0.0.1：这是一台开发机上的临时进程，不该把源码开放给局域网。
 * 需要外部访问时显式传 `HOST=0.0.0.0`（`npm run dev:web:public`），默认行为不变。
 */

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = Number(process.env.PORT ?? 5173);
const HOST = process.env.HOST ?? '127.0.0.1';

const TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.ts', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.woff2', 'font/woff2'],
  ['.woff', 'font/woff'],
  ['.ttf', 'font/ttf'],
  ['.map', 'application/json; charset=utf-8']
]);

/** `from './app'` → `from '/src/shell/app.ts'`：把裸相对说明符落到服务端绝对路径上 */
const BARE_SPECIFIER = /(from\s*|import\s*)(['"])(\.\.?\/[^'"]*)\2/g;
/** 副作用导入也要改：`import './style.css'` */
const BARE_SIDE_EFFECT = /(^\s*import\s*)(['"])(\.\.?\/[^'"]*)\2/gm;

/**
 * 起服务并返回句柄。导出这一步是给 Electron 桌面壳用的：壳要自己选端口再 `loadURL`，
 * 而转译逻辑（剥类型 + 改说明符）必须与浏览器验收用的是同一份，不能在壳里抄第二遍。
 */
export function startServer(port = PORT, host = HOST) {
  return new Promise((resolveDone) => {
    const server = http.createServer((req, res) => {
      handle(req, res).catch((err) => fail(res, err));
    });
    server.listen(port, host, () => {
      // 端口传 0 = 让内核挑一个空闲端口（Electron 壳用），日志要报实际绑定的那个
      console.log(`几何画板开发服务器：http://${host}:${server.address().port}/web/index.html`);
      resolveDone(server);
    });
  });
}

async function handle(req, res) {
  const url = new URL(req.url ?? '/', `http://${HOST}`);
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/' || pathname === '') pathname = '/web/index.html';
  // /examples 是客户端路由：静态构建会把它落成 examples/index.html（见 tools/buildweb.mjs），
  // 开发服务器没有构建产物，于是直接回入口页，由 main.ts 按 pathname 显示样例页
  if (pathname === '/examples' || pathname === '/examples/' || pathname === '/examples/index.html') {
    pathname = '/web/index.html';
  }
  // 公开代码 API 的稳定地址：源码在 src/shell/api.ts，构建产物里是 /api.js（见 tools/buildweb.mjs）
  if (pathname === '/api.js') pathname = '/src/shell/api.ts';
  const file = resolve(ROOT, '.' + normalize(pathname));
  // 越界检查：normalize 之后再比对前缀，`/../etc/passwd` 与绝对路径都进不来
  if (file !== ROOT && !file.startsWith(ROOT + sep)) {
    res.writeHead(403).end('out of root');
    return;
  }
  const ext = extname(file);
  let body;
  try {
    body = await readFile(file);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end(`找不到 ${pathname}`);
    return;
  }
  const headers = { 'cache-control': 'no-store', 'content-type': TYPES.get(ext) ?? 'application/octet-stream' };
  if (ext === '.ts') {
    const js = stripTypeScriptTypes(body.toString('utf8'), { mode: 'transform', sourceMap: false });
    res.writeHead(200, headers).end(rewriteSpecifiers(String(js), pathname));
    return;
  }
  if (ext === '.css') {
    res.writeHead(200, headers).end(body);
    return;
  }
  res.writeHead(200, headers).end(body);
}

/** 相对说明符 → 服务端绝对路径。目录导入（`from '../core'`）在本仓库不存在，只处理文件形态 */
function rewriteSpecifiers(source, pathname) {
  const dir = pathname.slice(0, pathname.lastIndexOf('/') + 1);
  const to = (spec) => {
    const joined = normalizePath(dir + spec);
    return joined.endsWith('.ts') ? joined : `${joined}.ts`;
  };
  return source
    .replace(BARE_SPECIFIER, (_m, keyword, quote, spec) => `${keyword}${quote}${to(spec)}${quote}`)
    .replace(BARE_SIDE_EFFECT, (_m, keyword, quote, spec) => `${keyword}${quote}${to(spec)}${quote}`);
}

/** 自己算 `..` 的折叠：URL 路径不能用 node:path 的 win32 分隔符 */
function normalizePath(p) {
  const out = [];
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return '/' + out.join('/');
}

function fail(res, err) {
  console.error(err);
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end(String(err && err.message ? err.message : err));
}

// 作为脚本直接跑（npm run dev:web / verify:web 里的 `node tools/devserver.mjs`）时自己起服务；
// 被 Electron 壳 import 时不自启，端口交给调用方选（同一份转译逻辑，不抄第二遍）
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void startServer();
}
