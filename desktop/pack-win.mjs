/**
 * Windows x64 桌面端打包（可在 Linux / macOS / Windows 上交叉产出）。
 *
 * Electron 的 npm 包只带当前平台的二进制；要产出 Windows 版，不能直接复制
 * `desktop/node_modules/electron/dist`。这里用 Electron 包已经依赖的
 * `@electron/get` 下载 `electron-v<version>-win32-x64.zip`，解压到
 * `dist-desktop-win/`，再套上本项目的源码与桌面壳。
 *
 * 与 `pack.mjs` 保持相同的运行期布局：
 *   dsg-sketchpad.exe
 *   resources/app/{src, web, tools, desktop, package.json}
 *
 * 因为不依赖 Wine，交叉打包只验证文件结构；真实启动请在 Windows 上运行 exe。
 */
import { cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadArtifact } from '@electron/get';
import { extract } from '@electron-internal/extract-zip';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'dist-desktop-win');
const APP = join(OUT, 'resources', 'app');
const BINARY = 'dsg-sketchpad.exe';

async function main() {
  const electronPkg = JSON.parse(await readFile(join(HERE, 'node_modules', 'electron', 'package.json'), 'utf8'));
  const version = electronPkg.version;
  const checksums = JSON.parse(await readFile(join(HERE, 'node_modules', 'electron', 'checksums.json'), 'utf8'));

  console.log(`Electron ${version} · win32-x64`);
  const zip = await downloadArtifact({
    version,
    artifactName: 'electron',
    platform: 'win32',
    arch: 'x64',
    checksums
  });

  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  console.log(`解压：${zip}`);
  await extract(zip, { dir: OUT });

  // Electron 自带的默认应用让位给 resources/app/
  await rm(join(OUT, 'resources', 'default_app.asar'), { force: true });
  await mkdir(APP, { recursive: true });

  for (const dir of ['src', 'web', 'tools']) {
    await cp(join(ROOT, dir), join(APP, dir), { recursive: true });
  }
  await mkdir(join(APP, 'desktop'), { recursive: true });
  for (const file of ['main.mjs', 'preload.mjs', 'verify.mjs']) {
    await cp(join(HERE, file), join(APP, 'desktop', file));
  }

  await writeFile(
    join(APP, 'package.json'),
    `${JSON.stringify({ name: 'dsg-sketchpad', version: '0.0.1', private: true, type: 'module', main: 'desktop/main.mjs' }, null, 2)}\n`
  );

  await rm(join(OUT, BINARY), { force: true });
  await rename(join(OUT, 'electron.exe'), join(OUT, BINARY));

  for (const must of [BINARY, 'resources/app/desktop/main.mjs', 'resources/app/web/index.html', 'resources/app/tools/devserver.mjs']) {
    await stat(join(OUT, must));
  }

  console.log(`可执行文件：${join(OUT, BINARY)}`);
  console.log(`应用资源：  ${APP}`);
  console.log('运行：      dist-desktop-win\\dsg-sketchpad.exe');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
