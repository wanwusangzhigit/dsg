/**
 * npm 包构建（零构建依赖）：把 `src/index.ts`、`src/png.ts` 可达的模块图转成 `dist/*.js`。
 *
 * 口径与 `tools/buildweb.mjs` 相同：Node 自带 `module.stripTypeScriptTypes`（`mode: 'transform'`，
 * 因为源码里有 `export enum`），相对说明符补上 `.js` 后缀——node 的 ESM 解析器不做扩展名猜测。
 * 区别只有一点：产物路径去掉 `src/` 前缀，于是入口就是 `dist/index.js`、`dist/png.js`。
 *
 * 类型声明不在这里生成：`npm run build:pkg` 随后跑 `tsc -p tsconfig.build.json --emitDeclarationOnly`，
 * 两者写同一个 `dist/`，`.js` 与 `.d.ts` 对齐。
 */

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, posix, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT = resolve(ROOT, 'dist');
const ENTRIES = ['/src/index.ts', '/src/png.ts'];

const SPECIFIER = /(from\s*|import\s*)(['"])(\.\.?\/[^'"]*)\2/g;

const visited = new Set();
const failures = [];
let files = 0;
let bytes = 0;

function resolvePath(urlPath) {
  const file = resolve(ROOT, '.' + posix.normalize(urlPath));
  if (file !== ROOT && !file.startsWith(ROOT + sep)) throw new Error(`越界路径：${urlPath}`);
  return file;
}

/** `/src/index.ts` → `dist/index.js` */
async function emit(urlPath, content) {
  const rel = urlPath.replace(/^\/src\//, '').replace(/\.ts$/, '.js');
  const dest = resolve(OUT, rel);
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, content);
  files += 1;
  bytes += Buffer.byteLength(content);
}

/** 相对说明符补 `.js`：先按「当前文件所在目录」解成 src 内的绝对路径，再折回相对路径 */
function rewriteSpecifiers(source, urlPath) {
  const dir = urlPath.slice(0, urlPath.lastIndexOf('/') + 1);
  const to = (spec) => {
    const target = posix.normalize(posix.join(dir, spec));
    let rel = posix.relative(dir, target);
    if (!rel.startsWith('.')) rel = `./${rel}`;
    if (rel.endsWith('.ts')) return rel.replace(/\.ts$/, '.js');
    return rel.endsWith('.js') ? rel : `${rel}.js`;
  };
  return source.replace(SPECIFIER, (_m, keyword, quote, spec) => `${keyword}${quote}${to(spec)}${quote}`);
}

async function visit(urlPath) {
  const sourcePath = urlPath.endsWith('.js') ? urlPath.replace(/\.js$/, '.ts') : urlPath;
  if (visited.has(sourcePath)) return;
  visited.add(sourcePath);
  try {
    const source = await readFile(resolvePath(sourcePath), 'utf8');
    const js = String(stripTypeScriptTypes(source, { mode: 'transform', sourceMap: false }));
    const rewritten = rewriteSpecifiers(js, sourcePath);
    await emit(sourcePath, rewritten);
    const dir = sourcePath.slice(0, sourcePath.lastIndexOf('/') + 1);
    for (const match of rewritten.matchAll(SPECIFIER)) await visit(posix.normalize(posix.join(dir, match[3])));
  } catch (error) {
    failures.push(`${sourcePath}：${error instanceof Error ? error.message : String(error)}`);
  }
}

await rm(OUT, { recursive: true, force: true });
for (const entry of ENTRIES) await visit(entry);

if (failures.length > 0) {
  console.error(`npm 包构建失败：${failures.length} 个文件无法处理`);
  for (const line of failures) console.error(`  ${line}`);
  process.exit(1);
}

const kb = (bytes / 1024).toFixed(1);
console.log(`npm 包 JS 构建完成：dist/，${files} 个文件，${kb} KB`);
