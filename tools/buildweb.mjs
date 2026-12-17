/**
 * Web 静态构建（零依赖）：把 `web/index.html` 可达的整张模块图摊成 `dist-web/`。
 *
 * 与 `tools/devserver.mjs` 同一条转译口径：Node 自带 `module.stripTypeScriptTypes`
 * （`mode: 'transform'`，因为源码里有 `export enum`），相对说明符改写成服务器绝对路径。
 * 唯一差别是产物里的扩展名是 `.js` 而不是 `.ts`——静态目录里没有转译器，浏览器直接取文件。
 *
 * 产物保留 `/src/...`、`/web/...` 的绝对路径结构，因此必须把 `dist-web/` 当作站点根目录
 * 用任意静态服务器托管（例如 `python3 -m http.server -d dist-web`），不能直接双击 `index.html`。
 */

import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT = resolve(ROOT, 'dist-web');
const ENTRY = '/web/index.html';
/**
 * 每次构建给所有模块 / 样式 URL 加一个版本号。
 * 线上的文件名不带 hash，Cloudflare 的自定义域会给静态资源默认缓存 4 小时；
 * 如果 HTML 更新了而 `/src/shell/main.js` 命中旧缓存，就会出现「新按钮点了没反应」。
 * 查询串让每次部署的 URL 都不同，浏览器和边缘缓存自然失效。
 */
const BUILD_ID = process.env.BUILD_ID || Date.now().toString(36);

const BARE_SPECIFIER = /(from\s*|import\s*)(['"])(\.\.?\/[^'"]*)\2/g;
const BARE_SIDE_EFFECT = /(^\s*import\s*)(['"])(\.\.?\/[^'"]*)\2/gm;
const ABS_SPECIFIER = /(?:from\s*|import\s*)(['"])(\/[^'"]+)\1/g;
const HTML_REF = /(?:src|href)="(\/[^"]+)"/g;

const visited = new Set();
let entryHtml = null;
const failures = [];
let files = 0;
let bytes = 0;

const cleanUrl = (urlPath) => urlPath.split('?')[0];

/** 站点绝对路径 → 仓库内真实文件；越界一律拒绝 */
function resolvePath(urlPath) {
  const file = resolve(ROOT, '.' + normalize(cleanUrl(urlPath)));
  if (file !== ROOT && !file.startsWith(ROOT + sep)) throw new Error(`越界路径：${urlPath}`);
  return file;
}

/** `/src/shell/main.ts` → `dist-web/src/shell/main.js` */
async function emit(urlPath, content) {
  const clean = cleanUrl(urlPath);
  const outPath = clean.endsWith('.ts') ? clean.replace(/\.ts$/, '.js') : clean;
  const dest = resolve(OUT, '.' + outPath);
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, content);
  files += 1;
  bytes += Buffer.byteLength(content);
}

/** 相对说明符 → 站点绝对路径，扩展名统一为 `.js` */
function rewriteSpecifiers(source, urlPath) {
  const dir = urlPath.slice(0, urlPath.lastIndexOf('/') + 1);
  const to = (spec) => {
    const joined = normalize(dir + spec).split(sep).join('/');
    const file = joined.endsWith('.ts')
      ? joined.replace(/\.ts$/, '.js')
      : joined.endsWith('.js') || joined.endsWith('.css')
        ? joined
        : `${joined}.js`;
    return `${file}?v=${BUILD_ID}`;
  };
  return source
    .replace(BARE_SPECIFIER, (_m, keyword, quote, spec) => `${keyword}${quote}${to(spec)}${quote}`)
    .replace(BARE_SIDE_EFFECT, (_m, keyword, quote, spec) => `${keyword}${quote}${to(spec)}${quote}`);
}

async function visit(urlPath, from) {
  // 依赖里写的是产物扩展名 `.js`，源文件实际是 `.ts`：读取前统一折回 `.ts`
  const clean = cleanUrl(urlPath);
  const sourcePath = clean.endsWith('.js') ? clean.replace(/\.js$/, '.ts') : clean;
  if (visited.has(sourcePath)) return;
  visited.add(sourcePath);
  const ext = extname(sourcePath);
  try {
    if (ext === '.ts') {
      const source = await readFile(resolvePath(sourcePath), 'utf8');
      const js = stripTypeScriptTypes(source, { mode: 'transform', sourceMap: false });
      const rewritten = rewriteSpecifiers(String(js), sourcePath);
      await emit(sourcePath, rewritten);
      for (const match of rewritten.matchAll(ABS_SPECIFIER)) await visit(match[2], sourcePath);
      return;
    }
    if (ext === '.html') {
      const html = await readFile(resolvePath(urlPath), 'utf8');
      const refs = [...html.matchAll(HTML_REF)].map((m) => m[1]);
      for (const ref of refs) await visit(ref, urlPath);
      // 入口脚本引用改成 `.js`，所有本地资源都补上构建版本号
      const output = html.replace(HTML_REF, (all, ref) => {
        const file = ref.endsWith('.ts') ? ref.replace(/\.ts$/, '.js') : ref;
        return all.replace(ref, `${file}?v=${BUILD_ID}`);
      });
      await emit(urlPath, output);
      if (urlPath === ENTRY) entryHtml = output;
      return;
    }
    // css 与其他静态资源原样复制
    const raw = await readFile(resolvePath(urlPath));
    await emit(urlPath, raw);
  } catch (error) {
    failures.push(`${urlPath} <- ${from}：${error instanceof Error ? error.message : String(error)}`);
  }
}

await rm(OUT, { recursive: true, force: true });
await visit(ENTRY, 'entry');
// 桌面端独立演示窗口：不在 index.html 的引用图里，需要单独收进 dist-web
await visit('/web/present.html', 'entry');

// 站点根也放一份入口页：Pages 的 `/` 只有存在 index.html 时才不是 404，
// 而产物里的引用都是绝对路径（/src/...、/web/...），同一份 HTML 在根目录同样有效
if (entryHtml !== null) {
  await emit('/index.html', entryHtml);
  // /examples 是客户端路由：放一份同内容的入口页，Pages 就能直接命中 /examples（及 /examples/）
  await emit('/examples/index.html', entryHtml);
}

// 公开代码 API：`/api.js` 只是稳定入口，真正的模块与依赖仍走同一张模块图（带版本号）
await visit('/src/shell/api.ts', 'entry');
await emit('/api.js', `export * from '/src/shell/api.js?v=${BUILD_ID}';\n`);

/**
 * `web/vendor/` 是运行时才按需加载的资源（KaTeX 的 js / css / 字体）。
 * 它们不在 HTML 的 src|href 里，模块图也走不到，所以单独整棵复制：
 * 文字对话框第一次出现公式时，页面才会去向 `/web/vendor/katex/...` 要文件。
 */
async function copyTree(dir, urlBase) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = resolve(dir, entry.name);
    const urlPath = `${urlBase}/${entry.name}`;
    if (entry.isDirectory()) await copyTree(full, urlPath);
    else if (entry.isFile()) await emit(urlPath, await readFile(full));
  }
}

try {
  await copyTree(resolve(ROOT, 'web/vendor'), '/web/vendor');
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}

if (failures.length > 0) {
  console.error(`静态构建失败：${failures.length} 个资源无法处理`);
  for (const line of failures) console.error(`  ${line}`);
  process.exit(1);
}

/**
 * Cloudflare Pages 的自定义域默认给静态资源 4 小时浏览器缓存。入口 HTML / 源码模块
 * 都不带 hash，必须让它们每次重新校验；携带 `?v=` 的模块本身已经换了 URL，不受旧缓存影响。
 */
await writeFile(
  resolve(OUT, '_headers'),
  [
    '/*.html',
    '  Cache-Control: public, max-age=0, must-revalidate',
    '/web/*.html',
    '  Cache-Control: public, max-age=0, must-revalidate',
    '/src/*',
    '  Cache-Control: public, max-age=0, must-revalidate',
    '/web/*.css',
    '  Cache-Control: public, max-age=0, must-revalidate',
    ''
  ].join('\n')
);

const kb = (bytes / 1024).toFixed(1);
console.log(`静态构建完成：dist-web/，${files} 个文件，${kb} KB`);
console.log('本地预览：python3 -m http.server 4173 -d dist-web');
