/**
 * 最小示例：读一份 .dsg，写出 SVG。
 *
 * 运行（仓库内先 `npm run build:pkg`，或先安装本包）：
 *   node examples/svg.mjs
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { renderSvg } from 'dsg-sketchpad';

const input = fileURLToPath(new URL('./sample.dsg', import.meta.url));
const outDir = fileURLToPath(new URL('./out/', import.meta.url));
const out = fileURLToPath(new URL('./out/sample.svg', import.meta.url));

const svg = renderSvg(await readFile(input), {
  width: 960,
  background: '#ffffff'
});

await mkdir(outDir, { recursive: true });
await writeFile(out, svg);
console.log(`已写出 ${out}（${svg.length} 字符）`);
