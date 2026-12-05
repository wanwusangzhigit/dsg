/**
 * PNG 示例：同一份显示列表交给 Skia 重放，输出两倍图。
 *
 * PNG 后端需要可选依赖 @napi-rs/canvas；没装时这里会直接报出包名。
 *
 *   node examples/png.mjs
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { renderPng } from 'dsg-sketchpad/png';

const input = fileURLToPath(new URL('./sample.dsg', import.meta.url));
const outDir = fileURLToPath(new URL('./out/', import.meta.url));
const out = fileURLToPath(new URL('./out/sample@2x.png', import.meta.url));

const png = renderPng(await readFile(input), { scale: 2 });

await mkdir(outDir, { recursive: true });
await writeFile(out, png);
console.log(`已写出 ${out}（${png.byteLength} 字节）`);
