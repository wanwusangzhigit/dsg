#!/usr/bin/env node
/**
 * `dsg-render`：把 `.dsg` 直接渲染成图片的命令行工具。
 *
 * 两条后端都不是新实现：
 * - SVG 走包入口的 `renderFrame` + `svgOf`（与网页「文件 › 导出图片 › SVG」同一条）；
 * - PNG 走子路径 `dsg-sketchpad/png`，用可选依赖 `@napi-rs/canvas` 重放同一份显示列表。
 *
 * 输入 `-` 表示 stdin，输出 `-` 表示 stdout——于是也能接在别的脚本后面：
 *   dsg-render demo.dsg -o - > demo.svg
 */

import { readFile, writeFile } from 'node:fs/promises';
import { basename, extname, resolve } from 'node:path';

const USAGE = `用法：dsg-render <input.dsg> [选项]

  -o, --out <file>        输出文件（默认与输入同名；写 - 表示 stdout）
  -f, --format <svg|png>  输出格式（默认取 --out 的扩展名，否则 svg）
  -p, --page <n>          页号，1 起算（默认 1，越界夹到有效范围）
      --width <px>        覆盖画布宽度（默认取文档里那一页的尺寸）
      --height <px>       覆盖画布高度
  -s, --scale <n>         PNG 分辨率倍率（默认 1）
  -b, --background <css>  SVG 底色，如 #ffffff（默认透明）
  -h, --help              显示这段帮助
  -v, --version           显示版本

输入写 - 时从 stdin 读。示例：
  dsg-render demo.dsg                     # → demo.svg
  dsg-render demo.dsg -f png -s 2         # → demo.png（两倍分辨率）
  cat demo.dsg | dsg-render - --width 1200 -o -  # → stdout SVG`;

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (opts.version) {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    process.stdout.write(`${pkg.version}\n`);
    return;
  }

  const format = resolveFormat(opts);
  const outPath = opts.out ?? defaultOut(opts.input, format);
  const bytes = await readInput(opts.input);

  if (format === 'svg') {
    const api = await loadApi();
    const frame = api.renderFrame(bytes, {
      page: opts.page,
      width: opts.width,
      height: opts.height
    });
    const svg = api.svgOf(frame.ops, {
      width: frame.widthPx,
      height: frame.heightPx,
      background: opts.background
    });
    await emit(outPath, svg);
    report(outPath, `SVG · ${frame.widthPx}×${frame.heightPx} · 第 ${frame.pageIndex + 1}/${frame.pageCount} 页「${frame.pageName}」`);
    return;
  }

  const png = await loadPng();
  const data = png.renderPng(bytes, {
    page: opts.page,
    width: opts.width,
    height: opts.height,
    scale: opts.scale,
    background: opts.background
  });
  await emit(outPath, data);
  report(outPath, `PNG · ${data.byteLength} 字节`);
}

function parseArgs(argv) {
  const opts = {
    input: null,
    out: null,
    format: null,
    page: 1,
    width: undefined,
    height: undefined,
    scale: 1,
    background: undefined,
    help: false,
    version: false
  };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let inline;
    if (arg.startsWith('--') && arg.includes('=')) {
      const at = arg.indexOf('=');
      inline = arg.slice(at + 1);
      arg = arg.slice(0, at);
    }
    const value = () => {
      if (inline !== undefined) return inline;
      const next = argv[++i];
      if (next === undefined) throw new Error(`${arg} 缺少参数值`);
      return next;
    };
    switch (arg) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '-v':
      case '--version':
        opts.version = true;
        break;
      case '-o':
      case '--out':
        opts.out = value();
        break;
      case '-f':
      case '--format':
        opts.format = value().toLowerCase();
        break;
      case '-p':
      case '--page':
        opts.page = number(value(), arg);
        break;
      case '--width':
        opts.width = number(value(), arg);
        break;
      case '--height':
        opts.height = number(value(), arg);
        break;
      case '-s':
      case '--scale':
        opts.scale = number(value(), arg);
        break;
      case '-b':
      case '--background':
        opts.background = value();
        break;
      default:
        if (arg.startsWith('-') && arg !== '-') throw new Error(`未知选项 ${arg}`);
        if (opts.input !== null) throw new Error('只能指定一个输入文件');
        opts.input = arg;
    }
  }
  if (!opts.help && !opts.version && opts.input === null) throw new Error('缺少输入 .dsg 文件（用 - 从 stdin 读）');
  return opts;
}

function number(raw, name) {
  const v = Number(raw);
  if (!Number.isFinite(v) || v <= 0) throw new Error(`${name} 需要一个正数，收到 ${raw}`);
  return v;
}

function resolveFormat(opts) {
  const fromOut = opts.out !== null && opts.out !== '-' ? extname(opts.out).slice(1).toLowerCase() : '';
  const format = opts.format ?? (fromOut === 'png' || fromOut === 'svg' ? fromOut : 'svg');
  if (format !== 'svg' && format !== 'png') throw new Error(`不支持的格式 ${format}（只有 svg / png）`);
  return format;
}

function defaultOut(input, format) {
  if (input === '-') return `dsg-render.${format}`;
  return `${basename(input, extname(input))}.${format}`;
}

async function readInput(input) {
  if (input === '-') {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    return new Uint8Array(Buffer.concat(chunks));
  }
  return new Uint8Array(await readFile(input));
}

async function emit(outPath, content) {
  if (outPath === '-') {
    process.stdout.write(content);
    return;
  }
  await writeFile(outPath, content);
}

function report(outPath, detail) {
  if (outPath === '-') {
    process.stderr.write(`已写出 stdout（${detail}）\n`);
    return;
  }
  process.stdout.write(`已写出 ${resolve(outPath)}（${detail}）\n`);
}

/** 构建产物不存在时给一句能照着做的提示，而不是让 Node 的 ERR_MODULE_NOT_FOUND 直接糊在脸上 */
async function loadApi() {
  try {
    return await import('../dist/index.js');
  } catch (error) {
    throw new Error(`找不到 dist/ 构建产物，请先在包目录执行 npm run build:pkg（${messageOf(error)}）`);
  }
}

async function loadPng() {
  try {
    return await import('../dist/png.js');
  } catch (error) {
    const msg = messageOf(error);
    if (msg.includes('@napi-rs/canvas')) {
      throw new Error(`PNG 需要可选依赖 @napi-rs/canvas，请先执行 npm install @napi-rs/canvas（${msg}）`);
    }
    throw new Error(`PNG 后端不可用：${msg}`);
  }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`错误：${messageOf(error)}\n`);
  process.exitCode = 1;
});
