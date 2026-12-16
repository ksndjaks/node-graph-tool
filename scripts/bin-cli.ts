#!/usr/bin/env node
/**
 * CLI 可执行薄入口。
 *
 * 无条件调用 `main()`，不做任何 `process.argv` / `import.meta.url` 路径判断：
 * 直接执行、`node_modules/.bin` 符号链接、打包后的 `.mjs` 与开发期 `vite-node` 行为一致。
 */
import process from 'node:process';
import { main } from './agent-cli';

void main(process.argv.slice(2))
  .then((exitCode) => {
    process.exitCode = exitCode;
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`node-graph-cli 执行失败: ${message}\n`);
    process.exitCode = 1;
  });
