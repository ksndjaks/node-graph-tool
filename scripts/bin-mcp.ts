#!/usr/bin/env node
/**
 * MCP stdio 可执行薄入口。
 *
 * stdout 专用于 MCP JSON-RPC：本文件只把启动错误写 stderr，业务日志由 server 层统一写 stderr。
 * `node_modules/.bin` 符号链接、打包产物与 `vite-node` 开发模式都无条件进入 `main()`。
 */
import path from 'node:path';
import process from 'node:process';
import { startMcpStdioServer } from '../src/mcp/server';

function readWorkspaceRoot(argv: string[]): string {
  const inline = argv.find((arg) => arg.startsWith('--workspace='));
  if (inline) {
    const value = inline.slice('--workspace='.length).trim();
    if (value.length === 0) throw new Error('--workspace 需要一个目录参数');
    return path.resolve(value);
  }
  const flagIndex = argv.findIndex((arg) => arg === '--workspace' || arg === '-w');
  if (flagIndex !== -1) {
    const value = argv[flagIndex + 1];
    if (value === undefined || value.startsWith('-')) throw new Error('--workspace 需要一个目录参数');
    return path.resolve(value);
  }
  return process.cwd();
}

async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const workspaceRoot = readWorkspaceRoot(argv);
  await startMcpStdioServer({ workspaceRoot });
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`node-graph-mcp 启动失败: ${message}\n`);
  process.exitCode = 1;
});
