import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const DIST_CLI = path.join(ROOT, 'dist-cli');
const DIST_PACKAGE = path.join(ROOT, 'dist-package');
const CLI_BIN = path.join(DIST_CLI, 'agent-cli.mjs');
const MCP_BIN = path.join(DIST_CLI, 'mcp-server.mjs');
const BUILD_SCRIPT = path.join(ROOT, 'scripts/build-cli.mjs');
const NPM_CACHE = path.join(os.tmpdir(), 'ng-cli-bundle-npm-cache');

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function cleanEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env, ...extra };
  delete env.VITEST;
  // npm 11 在项目级 install 中收到 --allow-scripts 会直接 EALLOWSCRIPTS；
  // 父进程（CI/代理执行器）可能会注入该配置，子进程必须剔除。
  delete env.npm_config_allow_scripts;
  delete env.NPM_CONFIG_ALLOW_SCRIPTS;
  return env;
}

function runProcess(
  command: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string | undefined>; timeoutMs?: number } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd ?? ROOT, env: options.env ?? cleanEnv() });
    child.stdin?.on('error', () => { /* ignore EPIPE */ });
    child.stdin?.end();
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Uint8Array) => { stdout += Buffer.from(chunk).toString('utf8'); });
    child.stderr?.on('data', (chunk: Uint8Array) => { stderr += Buffer.from(chunk).toString('utf8'); });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`命令超时: ${command} ${args.join(' ')}`));
    }, options.timeoutMs ?? 120_000);
    child.on('error', (error: Error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code: number | null) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

function parseJson(text: string): Record<string, unknown> {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end < start) throw new Error(`未找到 JSON 输出: ${text.slice(0, 200)}`);
  return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
}

function parseJsonLines(text: string): Array<Record<string, unknown>> {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('V2.4 standalone CLI/MCP distribution', () => {
  let workDir: string;

  beforeAll(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ng-dist-'));
    const built = await runProcess(process.execPath, [BUILD_SCRIPT], { timeoutMs: 240_000 });
    expect(built.code, built.stderr).toBe(0);
  }, 300_000);

  afterAll(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('builds executable single-file bundles with shebangs', () => {
    for (const binPath of [CLI_BIN, MCP_BIN]) {
      expect(fs.existsSync(binPath), binPath).toBe(true);
      const content = fs.readFileSync(binPath, 'utf8');
      expect(content.startsWith('#!/usr/bin/env node')).toBe(true);
      // 只检查真正的 ESM import 语句；SDK 注释里会出现 `from '@modelcontextprotocol/sdk/...'` 字样。
      const staticImports = content.match(/^import[^;]*;$/gm) ?? [];
      expect(staticImports.join('\n')).not.toMatch(/['"](three|react|monaco-editor)['"]/);
      expect(staticImports.join('\n')).not.toMatch(/['"]@modelcontextprotocol/);
      expect(fs.statSync(binPath).mode & 0o111).not.toBe(0);
    }
    expect(fs.statSync(CLI_BIN).size).toBeGreaterThan(50_000);
  });

  it('stages a minimal distribution package without the UI toolchain', () => {
    const packagePath = path.join(DIST_PACKAGE, 'package.json');
    expect(fs.existsSync(packagePath)).toBe(true);
    const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8')) as {
      private: boolean;
      bin: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies?: Record<string, string>;
      files?: string[];
    };
    expect(pkg.private).toBe(true);
    expect(pkg.bin).toEqual({
      'node-graph-cli': 'bin/agent-cli.mjs',
      'node-graph-mcp': 'bin/mcp-server.mjs',
    });
    expect(Object.keys(pkg.dependencies)).toEqual(['@resvg/resvg-js']);
    expect(pkg.files).toContain('LICENSE');
    expect(pkg.devDependencies).toBeUndefined();
    for (const file of ['bin/agent-cli.mjs', 'bin/mcp-server.mjs', 'SKILL.md', 'README.md', 'LICENSE', 'docs/AGENT_API.md']) {
      expect(fs.existsSync(path.join(DIST_PACKAGE, file)), file).toBe(true);
    }
    const pkgText = fs.readFileSync(packagePath, 'utf8');
    expect(pkgText).not.toMatch(/three|react|monaco|vite|zod|@modelcontextprotocol/);
  });

  it('runs both bundled bins through node_modules-style symlinks', async () => {
    const linkDir = path.join(workDir, 'bin-links');
    fs.mkdirSync(linkDir, { recursive: true });
    const cliLink = path.join(linkDir, 'node-graph-cli');
    const mcpLink = path.join(linkDir, 'node-graph-mcp');
    fs.symlinkSync(CLI_BIN, cliLink);
    fs.symlinkSync(MCP_BIN, mcpLink);

    const capabilities = await runProcess(cliLink, ['capabilities'], { cwd: workDir, timeoutMs: 120_000 });
    expect(capabilities.code, capabilities.stderr).toBe(0);
    const parsed = parseJson(capabilities.stdout) as { ok: boolean; nodeTypes: Array<{ type: string }> };
    expect(parsed.ok).toBe(true);
    expect(parsed.nodeTypes.some((node) => node.type === 'core.process')).toBe(true);

    // MCP 符号链接入口必须在参数错误时快速失败（而不是静默退出或挂起）
    const mcpBadArgs = await runProcess(mcpLink, ['--workspace'], { cwd: workDir, timeoutMs: 30_000 });
    expect(mcpBadArgs.code).toBe(1);
    expect(mcpBadArgs.stderr).toContain('--workspace 需要一个目录参数');
  }, 180_000);

  it('installs the packed tarball in an empty directory and runs outside the repo', async () => {
    const packDir = path.join(workDir, 'packed');
    fs.mkdirSync(packDir, { recursive: true });
    const packed = await runProcess('npm', [
      'pack', DIST_PACKAGE, '--pack-destination', packDir, '--json', '--cache', NPM_CACHE,
    ], {
      cwd: ROOT,
      timeoutMs: 180_000,
    });
    expect(packed.code, packed.stderr).toBe(0);
    const tarballName = (JSON.parse(packed.stdout) as Array<{ filename: string }>)[0].filename;
    const tarball = path.join(packDir, tarballName);
    expect(fs.existsSync(tarball)).toBe(true);

    const appDir = path.join(workDir, 'app');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'consumer', private: true }), 'utf8');
    const installed = await runProcess('npm', [
      'install', tarball, '--no-audit', '--no-fund', '--ignore-scripts', '--prefer-offline',
      '--cache', NPM_CACHE,
    ], { cwd: appDir, timeoutMs: 300_000 });
    expect(installed.code, installed.stderr).toBe(0);

    const binPath = path.join(appDir, 'node_modules', '.bin', 'node-graph-cli');
    expect(fs.existsSync(binPath)).toBe(true);
    expect(fs.existsSync(path.join(appDir, 'node_modules', 'node-graph-tool', 'LICENSE'))).toBe(true);
    const workspace = path.join(appDir, 'ws');
    fs.mkdirSync(workspace, { recursive: true });

    const capabilities = await runProcess(binPath, ['capabilities'], { cwd: workspace, timeoutMs: 120_000 });
    expect(capabilities.code, capabilities.stderr).toBe(0);
    expect((parseJson(capabilities.stdout) as { nodeTypes: unknown[] }).nodeTypes.length).toBeGreaterThan(10);

    const specPath = path.join(workspace, 'spec.json');
    const flowPath = path.join(workspace, 'model.flow.json');
    fs.writeFileSync(specPath, JSON.stringify({
      name: 'Packaged CLI',
      autoLayout: false,
      nodes: [
        { id: 'a', type: 'core.process', title: '开始', position: { x: 0, y: 0 } },
        { id: 'b', type: 'core.output', title: '结束', position: { x: 300, y: 0 } },
      ],
      edges: [{ id: 'e_ab', source: 'a', target: 'b' }],
    }), 'utf8');
    const built = await runProcess(binPath, ['build', '--spec', specPath, '--out', flowPath], { cwd: workspace, timeoutMs: 120_000 });
    expect(built.code, built.stderr).toBe(0);
    expect(fs.readFileSync(flowPath, 'utf8')).toContain('core.process');

    const inspected = await runProcess(binPath, ['inspect', '--in', flowPath], { cwd: workspace, timeoutMs: 120_000 });
    expect(inspected.code, inspected.stderr).toBe(0);
    expect((parseJson(inspected.stdout) as { fileHash: string }).fileHash).toMatch(/^[a-f0-9]{64}$/);

    // PNG 导出验证 @resvg/resvg-js 作为唯一外部依赖能从安装目录正确解析
    const pngPath = path.join(workspace, 'preview.png');
    const rendered = await runProcess(binPath, ['render-png', '--in', flowPath, '--out', pngPath, '--scale', '1'], {
      cwd: workspace,
      timeoutMs: 180_000,
    });
    expect(rendered.code, rendered.stderr).toBe(0);
    const pngBytes = fs.readFileSync(pngPath);
    expect(Buffer.from(pngBytes.subarray(1, 4)).toString('ascii')).toBe('PNG');

    // 打包后的 MCP Server：真实 stdio initialize + tools/list，stdout 只允许 JSON-RPC
    const mcp = await runMcpHandshake(path.join(appDir, 'node_modules', '.bin', 'node-graph-mcp'), workspace);
    expect(mcp.messages.length).toBeGreaterThanOrEqual(2);
    const initialize = mcp.messages.find((message) => 'result' in message) as { result?: { serverInfo?: { name?: string } } } | undefined;
    expect(initialize?.result?.serverInfo?.name).toBeTruthy();
    const toolsList = mcp.messages
      .map((message) => message.result as { tools?: Array<{ name: string; inputSchema?: { properties?: Record<string, unknown> } }> } | undefined)
      .find((result) => result?.tools !== undefined);
    expect(toolsList?.tools?.map((tool) => tool.name).sort()).toEqual([
      'apply_operations',
      'auto_fix_layout',
      'build_diagram',
      'export_artifact',
      'get_capabilities',
      'inspect_graph',
      'lint_layout',
      'list_browser_sessions',
      'score_layout',
      'validate_file',
    ]);

    // 评分/修复工具的权威参数名必须出现在顶层 Schema，避免文档与实现再次漂移。
    const autoFixTool = toolsList?.tools?.find((tool) => tool.name === 'auto_fix_layout');
    const autoFixProps = autoFixTool?.inputSchema?.properties ?? {};
    for (const key of ['profile', 'weights', 'maxIterations', 'allowResize', 'allowPortReorientation', 'allowGroupExpansion', 'includeOperations', 'includeDiagnostics']) {
      expect(autoFixProps, `auto_fix_layout.${key}`).toHaveProperty(key);
    }
    expect(autoFixProps).not.toHaveProperty('scoreOptions');
    expect(autoFixProps).not.toHaveProperty('returnOperations');
    const scoreTool = toolsList?.tools?.find((tool) => tool.name === 'score_layout');
    const scoreProps = scoreTool?.inputSchema?.properties ?? {};
    for (const key of ['profile', 'weights', 'includeDiagnostics']) {
      expect(scoreProps, `score_layout.${key}`).toHaveProperty(key);
    }
    expect(scoreProps).not.toHaveProperty('options');
  }, 480_000);

  it('keeps resvg and the MCP SDK out of the browser bundle', async () => {
    const outDir = path.join(workDir, 'browser-dist');
    const viteBin = path.join(ROOT, 'node_modules/.bin/vite');
    const built = await runProcess(viteBin, ['build', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], {
      cwd: ROOT,
      timeoutMs: 300_000,
    });
    expect(built.code, built.stderr).toBe(0);
    const files: string[] = [];
    const collect = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) { collect(fullPath); continue; }
        files.push(fullPath);
      }
    };
    collect(outDir);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toContain('@resvg/resvg-js');
      expect(content).not.toContain('MCP_TOOL_NAMES');
      expect(content).not.toContain('node-graph-mcp');
    }
    fs.rmSync(outDir, { recursive: true, force: true });
  }, 360_000);
});

interface McpHandshakeResult {
  messages: Array<Record<string, unknown>>;
  stderr: string;
}

function runMcpHandshake(binPath: string, workspace: string): Promise<McpHandshakeResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(binPath, ['--workspace', workspace], { cwd: workspace, env: cleanEnv() });
    child.stdin?.on('error', () => { /* ignore EPIPE */ });
    let stdout = '';
    let stderr = '';
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill();
      try {
        const messages = parseJsonLines(stdout);
        resolve({ messages, stderr });
      } catch (error) {
        reject(new Error(`MCP stdout 含非 JSON-RPC 输出: ${(error as Error).message}\n${stdout.slice(0, 500)}`));
      }
    };
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      child.kill();
      reject(new Error(`MCP 握手超时。stdout=${stdout.slice(0, 500)} stderr=${stderr.slice(0, 500)}`));
    }, 30_000);
    child.stdout?.on('data', (chunk: Uint8Array) => {
      stdout += Buffer.from(chunk).toString('utf8');
      // 等到 id=2 的 tools/list 响应（initialize 结果的 capabilities 里也会出现 "tools" 字样）。
      const hasToolsList = stdout
        .split('\n')
        .filter((line) => line.trim().length > 0)
        .some((line) => {
          try {
            const message = JSON.parse(line) as { id?: unknown; result?: { tools?: unknown } };
            return message.id === 2 && Array.isArray(message.result?.tools);
          } catch {
            return false;
          }
        });
      if (hasToolsList) finish();
    });
    child.stderr?.on('data', (chunk: Uint8Array) => { stderr += Buffer.from(chunk).toString('utf8'); });
    child.on('error', (error: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(error);
    });
    const send = (message: Record<string, unknown>): void => {
      child.stdin?.write(`${JSON.stringify(message)}\n`);
    };
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'node-graph-cli-bundle-test', version: '0.0.0' },
      },
    });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  });
}
