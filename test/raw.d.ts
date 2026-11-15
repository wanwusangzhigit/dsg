/**
 * vite 的 `?raw` 导入：`tools.test.ts` 用它把状态机的源码当数据读一遍，
 * 以钉住第 9 节 #70 的裁决形式（「本文件里不出现任何 `tool.id ===` 的比较」）。
 * 类型正常由 `vite/client` 提供，本仓库的 `lib` 里没引它，就在这里声明唯一的一条。
 */
declare module '*?raw' {
  const source: string;
  export default source;
}
