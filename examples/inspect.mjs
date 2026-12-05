/**
 * 不生成图片，只检查文档与显示列表：页数、页面尺寸、每层有多少条指令。
 * 适合在服务端做「这份文件能不能画」「画出来有多少内容」的预检。
 *
 *   node examples/inspect.mjs
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadDocument, renderFrame } from 'dsg-sketchpad';

const input = fileURLToPath(new URL('./sample.dsg', import.meta.url));
const bytes = await readFile(input);

const { doc, dropped } = loadDocument(bytes);
console.log(`页数：${doc.pageCount}${dropped.length > 0 ? `（${dropped.length} 个对象读不了）` : ''}`);

for (let page = 1; page <= doc.pageCount; page++) {
  const frame = renderFrame(bytes, { page });
  const layers = new Map();
  for (const op of frame.ops) layers.set(op.layer, (layers.get(op.layer) ?? 0) + 1);
  const detail = [...layers].map(([layer, n]) => `${layer}:${n}`).join('  ');
  console.log(`第 ${page} 页「${frame.pageName}」 ${frame.widthPx}×${frame.heightPx}  指令 ${frame.ops.length} 条  ${detail}`);
}
