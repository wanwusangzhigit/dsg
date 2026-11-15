/**
 * 打包（零构建依赖）：产出可直接运行的 Linux 桌面应用。
 *
 * 不引入 electron-packager / electron-builder：它们最终摆出来的也是
 *   `<app>/<binary>` + `resources/app/{package.json, 源码}`
 * 这个布局，而本仓库至今只有 typescript + vitest 两个 devDependencies，能不加就不加。
 * 这里直接复制已装好的 `node_modules/electron/dist`，换掉 `default_app.asar`、
 * 把源码放进 `resources/app/`，再把二进制改成应用名——一次 `cp` 就能复现的过程，
 * 比一层打包器的隐式行为更容易核对（agents.md 第 13 章「离线、零构建依赖」的同一条纪律）。
 *
 * 运行期目录结构与源码树同形，于是 `tools/devserver.mjs` 的 `ROOT` 仍指向应用根、
 * `desktop/main.mjs` 的 `../tools/devserver.mjs` 与 `./preload.mjs` 都不用改一个字。
 */
import { chmod, cp, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const DIST = join(HERE, 'node_modules', 'electron', 'dist');
const OUT = join(ROOT, 'dist-desktop');
const APP = join(OUT, 'resources', 'app');
const BINARY = 'dsg-sketchpad';

async function main() {
  // postinstall 可能被 npm 跳过（本环境就跳过了一次），二进制不在就直说，不打出一个空壳
  await stat(join(DIST, 'electron'));

  await rm(OUT, { recursive: true, force: true });
  await cp(DIST, OUT, { recursive: true });

  // Electron 自带的默认应用要让位给 resources/app/
  await rm(join(OUT, 'resources', 'default_app.asar'), { force: true });
  await mkdir(APP, { recursive: true });

  // 运行期真正需要的四块：源码、页面、转译器、桌面壳
  for (const dir of ['src', 'web', 'tools']) {
    await cp(join(ROOT, dir), join(APP, dir), { recursive: true });
  }
  await mkdir(join(APP, 'desktop'), { recursive: true });
  for (const f of ['main.mjs', 'preload.mjs', 'verify.mjs']) {
    await cp(join(HERE, f), join(APP, 'desktop', f));
  }

  // Electron 只认 main 字段；这份 package.json 不声明依赖，启动时不跑 npm install
  await writeFile(
    join(APP, 'package.json'),
    `${JSON.stringify({ name: 'dsg-sketchpad', version: '0.0.1', private: true, type: 'module', main: 'desktop/main.mjs' }, null, 2)}\n`
  );

  // 改名不影响 Electron 找 resources/（它按自身路径推）；显式给可执行位，不依赖 cp 是否保留 mode
  await rm(join(OUT, BINARY), { force: true });
  await rename(join(OUT, 'electron'), join(OUT, BINARY));
  await chmod(join(OUT, BINARY), 0o755);

  console.log(`可执行文件：${join(OUT, BINARY)}`);
  console.log(`应用资源：  ${APP}`);
  console.log('运行：      ./dist-desktop/dsg-sketchpad --no-sandbox');
  console.log('冒烟验证：  DSG_VERIFY=1 ./dist-desktop/dsg-sketchpad --no-sandbox');
}

void main();
