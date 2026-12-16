import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CLI_EXIT_CODES,
  runAgentCli,
  sha256Hex,
  writeFileAtomic,
} from '../../../scripts/agent-cli';
import { createAgentApi } from '../agent/agentApi';
import { findCjkFontFiles, sanitizeSvgResources } from '../agent/pngExporter';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const CLI_PATH = path.join(ROOT, 'scripts/bin-cli.ts');

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

interface CliRunResult {
  code: number;
  stdout: string;
  stderr: string;
  json: Record<string, unknown> | null;
}

function createIo(stdout: string[], stderr: string[]) {
  return {
    stdout: (text: string) => { stdout.push(text); },
    stderr: (text: string) => { stderr.push(text); },
    readFile: (filePath: string) => fs.readFileSync(path.resolve(filePath), 'utf8'),
    writeFile: (filePath: string, content: string) => {
      const resolved = path.resolve(filePath);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, content, 'utf8');
    },
    readFileBytes: (filePath: string) => fs.readFileSync(path.resolve(filePath)),
    writeFileBytes: (filePath: string, data: Uint8Array) => {
      const resolved = path.resolve(filePath);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, data);
    },
    readStdin: async () => '',
  };
}

async function runCli(args: string[]): Promise<CliRunResult> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runAgentCli(args, createIo(stdout, stderr));
  const stdoutText = stdout.join('\n');
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(stdout[stdout.length - 1] ?? '') as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { code, stdout: stdoutText, stderr: stderr.join('\n'), json };
}

function readProject(flowPath: string): {
  graph: { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> };
  annotations: { stickyNotes: Array<Record<string, unknown>>; groups: Array<Record<string, unknown>> };
  codeWorkspace?: { syncMode: string; manualCode: string | null; lastGeneratedCode: string };
} {
  return JSON.parse(fs.readFileSync(flowPath, 'utf8')) as ReturnType<typeof readProject>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

interface ChildResult {
  code: number;
  stdout: string;
  stderr: string;
}

interface ChildHandle {
  child: ChildProcess;
  result: Promise<ChildResult>;
}

function startChildProcess(command: string, args: string[]): ChildHandle {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.VITEST;
  const child = spawn(command, args, { cwd: ROOT, env });
  // 子进程提前退出时忽略 stdin 的 EPIPE，避免测试进程被未处理的流错误打断。
  child.stdin?.on('error', () => { /* ignore */ });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk: Uint8Array) => { stdout += Buffer.from(chunk).toString('utf8'); });
  child.stderr?.on('data', (chunk: Uint8Array) => { stderr += Buffer.from(chunk).toString('utf8'); });
  const result = new Promise<ChildResult>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code: number | null) => { resolve({ code: code ?? -1, stdout, stderr }); });
  });
  return { child, result };
}

function runChildProcess(command: string, args: string[]): Promise<ChildResult> {
  const handle = startChildProcess(command, args);
  handle.child.stdin?.end();
  return handle.result;
}

function collectSourceFiles(dir: string, sink: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(fullPath, sink);
      continue;
    }
    if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) sink.push(fullPath);
  }
}

function createClosedLoopSpec(): Record<string, unknown> {
  return {
    name: 'V2.3 CLI 闭环',
    autoLayout: false,
    nodes: [
      {
        id: 'lane',
        type: 'core.card.swimlane',
        title: '订单泳道',
        position: { x: 0, y: 0 },
        width: 700,
        height: 340,
        customProps: {
          orientation: 'horizontal',
          lanes: [
            { id: 'l1', title: '接入层', color: '#e0e7ff' },
            { id: 'l2', title: '持久层', color: '#dbeafe' },
          ],
        },
      },
      { id: 'start', type: 'core.shape.rect', title: '开始 · 中文', position: { x: 40, y: 40 }, width: 180, height: 90 },
      {
        id: 'overlap_a',
        type: 'core.process',
        title: '故意重叠 A',
        position: { x: 260, y: 40 },
        width: 180,
        height: 100,
        rotation: 15,
      },
      {
        id: 'overlap_b',
        type: 'core.process',
        title: '故意重叠 B',
        position: { x: 300, y: 70 },
        width: 180,
        height: 100,
        rotation: 45,
      },
      {
        id: 'code_card',
        type: 'core.card.code',
        title: '长代码',
        position: { x: 40, y: 180 },
        width: 260,
        height: 150,
        customProps: {
          language: 'python',
          code: 'import torch\nimport torch.nn as nn\n\nclass Demo(nn.Module):\n    def forward(self, x):\n        return torch.relu(x)',
          showLineNumbers: true,
        },
      },
      {
        id: 'image_card',
        type: 'core.card.image',
        title: '图片卡片',
        position: { x: 340, y: 180 },
        width: 200,
        height: 120,
        customProps: {
          src: `data:image/png;base64,${TINY_PNG_BASE64}`,
          alt: 'tiny',
          fit: 'contain',
          showCaption: false,
        },
      },
      { id: 'end', type: 'core.output', title: '结束', position: { x: 560, y: 40 } },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'overlap_a', label: '进入' },
      { id: 'e2', source: 'overlap_a', target: 'end' },
    ],
    stickyNotes: [{ id: 'note1', x: 40, y: 340, content: '中文便利贴：核对闭环', color: '#FEF3C7' }],
    groups: [
      {
        id: 'grp1',
        title: '核心分组',
        memberNodeIds: ['start', 'overlap_a'],
        x: 20,
        y: 20,
        width: 480,
        height: 150,
      },
    ],
  };
}

describe('V2.3 headless CLI closed loop', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ng-cli-'));
  });

  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('runs build -> inspect -> lint -> apply-ops -> lint -> render-svg -> render-png -> validate', async () => {
    const specPath = path.join(workDir, 'spec.json');
    const flowPath = path.join(workDir, 'model.flow.json');
    const svgPath = path.join(workDir, 'model.svg');
    const pngPath = path.join(workDir, 'preview.png');
    const opsPath = path.join(workDir, 'ops.json');
    fs.writeFileSync(specPath, JSON.stringify(createClosedLoopSpec()), 'utf8');

    const build = await runCli(['build', '--spec', specPath, '--out', flowPath, '--svg', svgPath]);
    expect(build.code).toBe(CLI_EXIT_CODES.ok);
    expect(build.stderr).toBe('');
    const built = build.json as { ok: boolean; nodes: number; edges: number; fileHash: string };
    expect(built.ok).toBe(true);
    expect(built.nodes).toBe(7);
    expect(built.edges).toBe(2);
    const flowHash = sha256Hex(fs.readFileSync(flowPath));
    expect(built.fileHash).toBe(flowHash);
    expect(fs.readFileSync(svgPath, 'utf8')).toContain('开始 · 中文');

    const inspect = await runCli(['inspect', '--in', flowPath]);
    expect(inspect.code).toBe(CLI_EXIT_CODES.ok);
    const compact = inspect.json as {
      ok: boolean;
      detail: string;
      fileHash: string;
      counts: { nodes: number; edges: number };
      nodes: Array<{ id: string; type: string; bbox: { width: number; height: number }; rotation: number }>;
      edges: Array<{ id: string }>;
    };
    expect(compact.detail).toBe('compact');
    expect(compact.fileHash).toBe(flowHash);
    expect(compact.counts.nodes).toBe(7);
    expect(compact.nodes).toHaveLength(7);
    const rotated = compact.nodes.find((node) => node.id === 'overlap_b');
    expect(rotated?.rotation).toBe(45);
    expect(rotated?.bbox.width).toBeGreaterThan(180);
    // compact 摘要严禁携带 Base64 图片与完整代码
    expect(inspect.stdout).not.toContain(TINY_PNG_BASE64);
    expect(inspect.stdout).not.toContain('class Demo');

    const inspectFiltered = await runCli(['inspect', '--in', flowPath, '--nodes', 'start,end', '--detail', 'compact']);
    expect(inspectFiltered.code).toBe(CLI_EXIT_CODES.ok);
    const filtered = inspectFiltered.json as {
      counts: { nodes: number };
      nodes: Array<{ id: string }>;
      edges: Array<{ id: string }>;
    };
    expect(filtered.counts.nodes).toBe(7);
    expect(filtered.nodes.map((node) => node.id).sort()).toEqual(['end', 'start']);
    expect(filtered.edges.map((edge) => edge.id).sort()).toEqual(['e1', 'e2']);

    const inspectNormal = await runCli(['inspect', '--in', flowPath, '--detail', 'normal']);
    expect(inspectNormal.code).toBe(CLI_EXIT_CODES.ok);
    // normal 模式对 Base64 折叠为占位摘要，仍然不出现原始 payload
    expect(inspectNormal.stdout).not.toContain(TINY_PNG_BASE64);
    expect(inspectNormal.stdout).toContain('[base64 omitted:');

    const lintBefore = await runCli(['lint', '--in', flowPath]);
    expect(lintBefore.code).toBe(CLI_EXIT_CODES.ok);
    const report = lintBefore.json as {
      ok: boolean;
      issueCount: number;
      warningCount: number;
      errorCount: number;
      countsByCode: Record<string, number>;
      issues: Array<{ code: string; severity: string; itemIds: string[] }>;
      fileHash: string;
    };
    expect(report.fileHash).toBe(flowHash);
    expect(Array.isArray(report.issues)).toBe(true);
    expect(report.countsByCode).toBeTypeOf('object');

    const lintText = await runCli(['lint', '--in', flowPath, '--format', 'text']);
    expect(lintText.code).toBe(CLI_EXIT_CODES.ok);
    expect(lintText.stdout).toContain('布局体检');

    const failOnWarning = await runCli(['lint', '--in', flowPath, '--fail-on', 'warning']);
    expect(failOnWarning.code).toBe(report.issueCount > 0 ? CLI_EXIT_CODES.usage : CLI_EXIT_CODES.ok);
    const failOnError = await runCli(['lint', '--in', flowPath, '--fail-on', 'error']);
    expect(failOnError.code).toBe(report.errorCount > 0 ? CLI_EXIT_CODES.usage : CLI_EXIT_CODES.ok);

    fs.writeFileSync(opsPath, JSON.stringify([
      { op: 'updateNodeData', id: 'overlap_b', patch: { title: '重叠 B · 已更新' } },
      { op: 'setItemRotation', kind: 'node', id: 'overlap_b', rotation: 0 },
      { op: 'updateNode', id: 'overlap_b', patch: { position: { x: 620, y: 180 } } },
    ]), 'utf8');

    const apply = await runCli(['apply-ops', '--in', flowPath, '--ops', opsPath, '--expected-hash', flowHash]);
    expect(apply.code).toBe(CLI_EXIT_CODES.ok);
    const applied = apply.json as {
      ok: boolean;
      previousHash: string;
      fileHash: string;
      appliedCount: number;
      inPlace: boolean;
    };
    expect(applied.ok).toBe(true);
    expect(applied.appliedCount).toBe(3);
    expect(applied.inPlace).toBe(true);
    expect(applied.previousHash).toBe(flowHash);
    const updatedHash = sha256Hex(fs.readFileSync(flowPath));
    expect(applied.fileHash).toBe(updatedHash);
    expect(updatedHash).not.toBe(flowHash);
    const updatedProject = readProject(flowPath);
    const updatedNode = updatedProject.graph.nodes.find((node) => node.id === 'overlap_b') as {
      data: { title: string };
      rotation: number;
      position: { x: number; y: number };
    };
    expect(updatedNode.data.title).toBe('重叠 B · 已更新');
    expect(updatedNode.rotation).toBe(0);
    expect(updatedNode.position).toEqual({ x: 620, y: 180 });

    const lintAfter = await runCli(['lint', '--in', flowPath]);
    expect(lintAfter.code).toBe(CLI_EXIT_CODES.ok);
    const afterReport = lintAfter.json as { fileHash: string };
    expect(afterReport.fileHash).toBe(updatedHash);

    const renderSvg = await runCli(['render-svg', '--in', flowPath, '--out', svgPath]);
    expect(renderSvg.code).toBe(CLI_EXIT_CODES.ok);
    expect(fs.readFileSync(svgPath, 'utf8')).toContain('重叠 B · 已更新');

    const renderPng = await runCli(['render-png', '--in', flowPath, '--out', pngPath, '--scale', '2', '--bg', '#f8fafc']);
    expect(renderPng.code).toBe(CLI_EXIT_CODES.ok);
    const pngInfo = renderPng.json as {
      ok: boolean;
      width: number;
      height: number;
      scale: number;
      fileHash: string;
      diagnostics: Array<{ code: string }>;
    };
    expect(pngInfo.ok).toBe(true);
    expect(pngInfo.scale).toBe(2);
    expect(pngInfo.width).toBeGreaterThan(0);
    expect(pngInfo.height).toBeGreaterThan(0);
    const pngBytes = fs.readFileSync(pngPath);
    expect(Array.from(pngBytes.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(pngInfo.fileHash).toBe(sha256Hex(pngBytes));

    const noSystemFonts = await runCli(['render-png', '--in', flowPath, '--out', path.join(workDir, 'preview-nofont.png'), '--no-system-fonts']);
    expect(noSystemFonts.code).toBe(CLI_EXIT_CODES.ok);
    const noFontInfo = noSystemFonts.json as { diagnostics: Array<{ code: string }> };
    expect(noFontInfo.diagnostics.some((item) => item.code === 'MISSING_CJK_FONT')).toBe(true);

    const cjkFonts = findCjkFontFiles();
    if (cjkFonts.length > 0) {
      const withFont = await runCli([
        'render-png', '--in', flowPath, '--out', path.join(workDir, 'preview-font.png'),
        '--no-system-fonts', '--font-file', cjkFonts[0],
      ]);
      expect(withFont.code).toBe(CLI_EXIT_CODES.ok);
      const withFontInfo = withFont.json as { diagnostics: Array<{ code: string }> };
      expect(withFontInfo.diagnostics.some((item) => item.code === 'MISSING_CJK_FONT')).toBe(false);
    }

    const overLimit = await runCli([
      'render-png', '--in', flowPath, '--out', path.join(workDir, 'too-big.png'),
      '--scale', '8', '--max-pixels', '100',
    ]);
    expect(overLimit.code).toBe(CLI_EXIT_CODES.pixelLimit);
    const overLimitInfo = overLimit.json as { code: string };
    expect(overLimitInfo.code).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(fs.existsSync(path.join(workDir, 'too-big.png'))).toBe(false);

    const validated = await runCli(['validate', '--in', flowPath]);
    expect(validated.code).toBe(CLI_EXIT_CODES.ok);
    const validation = validated.json as { ok: boolean; evaluationErrors: unknown[] };
    expect(validation.ok).toBe(true);
    expect(validation.evaluationErrors).toEqual([]);
  }, 120_000);

  it('rejects stale expected hashes and rolls back failed operation batches', async () => {
    const specPath = path.join(workDir, 'conflict-spec.json');
    const flowPath = path.join(workDir, 'conflict.flow.json');
    const opsPath = path.join(workDir, 'conflict-ops.json');
    fs.writeFileSync(specPath, JSON.stringify({
      name: 'Hash 冲突用例',
      autoLayout: false,
      nodes: [
        { id: 'a', type: 'core.process', title: 'A', position: { x: 0, y: 0 } },
        { id: 'b', type: 'core.process', title: 'B', position: { x: 300, y: 0 } },
      ],
      edges: [{ id: 'e_ab', source: 'a', target: 'b' }],
    }), 'utf8');
    expect((await runCli(['build', '--spec', specPath, '--out', flowPath])).code).toBe(CLI_EXIT_CODES.ok);

    const originalHash = sha256Hex(fs.readFileSync(flowPath));
    fs.writeFileSync(opsPath, JSON.stringify([
      { op: 'updateNodeData', id: 'a', patch: { title: '第一次写入' } },
    ]), 'utf8');

    const first = await runCli(['apply-ops', '--in', flowPath, '--ops', opsPath, '--expected-hash', originalHash]);
    expect(first.code).toBe(CLI_EXIT_CODES.ok);
    const secondHash = sha256Hex(fs.readFileSync(flowPath));
    expect(secondHash).not.toBe(originalHash);

    fs.writeFileSync(opsPath, JSON.stringify([
      { op: 'updateNodeData', id: 'a', patch: { title: '过期哈希不应写入' } },
    ]), 'utf8');
    const stale = await runCli(['apply-ops', '--in', flowPath, '--ops', opsPath, '--expected-hash', originalHash]);
    expect(stale.code).toBe(CLI_EXIT_CODES.hashConflict);
    const staleJson = stale.json as { code: string; expectedHash: string; previousHash: string };
    expect(staleJson.code).toBe('HASH_CONFLICT');
    expect(staleJson.expectedHash).toBe(originalHash);
    expect(staleJson.previousHash).toBe(secondHash);
    expect(sha256Hex(fs.readFileSync(flowPath))).toBe(secondHash);
    expect(fs.readFileSync(flowPath, 'utf8')).toContain('第一次写入');
    expect(fs.readFileSync(flowPath, 'utf8')).not.toContain('过期哈希不应写入');

    fs.writeFileSync(opsPath, JSON.stringify([
      { op: 'updateNodeData', id: 'a', patch: { title: '不应提交' } },
      { op: 'updateNode', id: 'does_not_exist', patch: { position: { x: 1, y: 1 } } },
    ]), 'utf8');
    const failed = await runCli(['apply-ops', '--in', flowPath, '--ops', opsPath, '--expected-hash', secondHash]);
    expect(failed.code).toBe(CLI_EXIT_CODES.usage);
    const failedJson = failed.json as { code: string; failedIndex: number; error: string };
    expect(failedJson.code).toBe('OPERATION_FAILED');
    expect(failedJson.failedIndex).toBe(1);
    expect(failedJson.error).toContain('does_not_exist');
    expect(sha256Hex(fs.readFileSync(flowPath))).toBe(secondHash);
    expect(fs.readFileSync(flowPath, 'utf8')).not.toContain('不应提交');

    fs.writeFileSync(opsPath, JSON.stringify({ notOperations: true }), 'utf8');
    const invalid = await runCli(['apply-ops', '--in', flowPath, '--ops', opsPath]);
    expect(invalid.code).toBe(CLI_EXIT_CODES.usage);
    expect(invalid.stderr).toContain('AgentOperation[]');
  }, 60_000);
  it('honours lock timeouts, breaks stale locks and re-validates hashes inside the lock', async () => {
    const docPath = path.join(workDir, 'document.txt');
    fs.writeFileSync(docPath, 'Original', 'utf8');
    const encoder = new TextEncoder();
    const originalHash = sha256Hex(fs.readFileSync(docPath));

    fs.writeFileSync(`${docPath}.lock`, JSON.stringify({ pid: 999999 }), 'utf8');
    const blocked = await writeFileAtomic({
      targetPath: docPath,
      data: encoder.encode('Blocked'),
      expectedHash: originalHash,
      lockTimeoutMs: 60,
      lockPollMs: 10,
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe('LOCK_TIMEOUT');
    expect(fs.readFileSync(docPath, 'utf8')).toBe('Original');

    await sleep(40);
    const stale = await writeFileAtomic({
      targetPath: docPath,
      data: encoder.encode('Recovered from stale lock'),
      expectedHash: originalHash,
      lockTimeoutMs: 2000,
      lockPollMs: 10,
      lockStaleMs: 10,
    });
    expect(stale.ok).toBe(true);
    expect(fs.existsSync(`${docPath}.lock`)).toBe(false);
    expect(fs.readFileSync(docPath, 'utf8')).toBe('Recovered from stale lock');

    const conflict = await writeFileAtomic({
      targetPath: docPath,
      data: encoder.encode('Should not be written'),
      expectedHash: originalHash,
      lockTimeoutMs: 1000,
    });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(conflict.code).toBe('HASH_CONFLICT');
      expect(conflict.previousHash).toBe(sha256Hex(fs.readFileSync(docPath)));
    }
    expect(fs.readFileSync(docPath, 'utf8')).toBe('Recovered from stale lock');
  }, 30_000);

  it('blocks remote and unauthorised local SVG resources before rasterisation', () => {
    const sanitized = sanitizeSvgResources([
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">',
      '<image href="https://evil.example/pixel.png"/>',
      '<image xlink:href="file:///etc/passwd"/>',
      '<image href="data:image/png;base64,AAAA"/>',
      '<rect width="10" height="10" fill="#fff"/>',
      '</svg>',
    ].join(''));
    expect(sanitized.blocked.map((item) => item.reason)).toEqual(['remote', 'local-file']);
    expect(sanitized.svg).not.toContain('evil.example');
    expect(sanitized.svg).not.toContain('/etc/passwd');
    expect(sanitized.svg).toContain('data:image/png;base64,AAAA');
    expect(sanitized.diagnostics.every((item) => item.code === 'EXTERNAL_RESOURCE_BLOCKED')).toBe(true);

    const nestedPayload = Buffer.from('<svg><image href="https://evil.example/nested.png"/></svg>', 'utf8').toString('base64');
    const nested = sanitizeSvgResources(`<svg><image href="data:image/svg+xml;base64,${nestedPayload}"/></svg>`);
    expect(nested.blocked).toHaveLength(1);
    expect(nested.svg).not.toContain('data:image/svg+xml;base64');
  });
  it('preserves hand-written PyTorch code across apply-ops', async () => {
    const specPath = path.join(workDir, 'dl-spec.json');
    const flowPath = path.join(workDir, 'dl.flow.json');
    const opsPath = path.join(workDir, 'dl-ops.json');
    fs.writeFileSync(specPath, JSON.stringify({
      name: '手工代码保留',
      nodes: [
        { id: 'in', type: 'dl.input', customProps: { mode: 'image', batch_size: 1, channels: 3, height: 8, width: 8 } },
        { id: 'conv', type: 'dl.conv2d', customProps: { in_channels: 3, out_channels: 4, kernel_size: 3, stride: 1, padding: 1 } },
      ],
      edges: [{ id: 'e_in_conv', source: 'in', target: 'conv' }],
    }), 'utf8');
    expect((await runCli(['build', '--spec', specPath, '--out', flowPath])).code).toBe(CLI_EXIT_CODES.ok);

    const project = readProject(flowPath) as Record<string, unknown>;
    const manualCode = '# HAND WRITTEN\nclass CustomModel(nn.Module):\n    def forward(self, x):\n        return x\n';
    project.codeWorkspace = { syncMode: 'manual', manualCode, lastGeneratedCode: '' };
    fs.writeFileSync(flowPath, JSON.stringify(project, null, 2), 'utf8');
    const manualHash = sha256Hex(fs.readFileSync(flowPath));

    fs.writeFileSync(opsPath, JSON.stringify([
      { op: 'updateNodeData', id: 'conv', patch: { title: '卷积 · 手工代码' } },
    ]), 'utf8');
    const apply = await runCli(['apply-ops', '--in', flowPath, '--ops', opsPath, '--expected-hash', manualHash]);
    expect(apply.code).toBe(CLI_EXIT_CODES.ok);
    const after = readProject(flowPath);
    expect(after.codeWorkspace?.syncMode).toBe('manual');
    expect(after.codeWorkspace?.manualCode).toContain('# HAND WRITTEN');

    const exported = await runCli(['export-py', '--in', flowPath]);
    expect(exported.code).toBe(CLI_EXIT_CODES.ok);
    expect(exported.stdout).toContain('# HAND WRITTEN');
    expect(exported.stdout).not.toContain('nn.Conv2d(3, 4');
  }, 60_000);
  it('keeps resvg and pngExporter out of the browser entry graph', () => {
    const agentIndex = fs.readFileSync(path.join(ROOT, 'src/core/agent/index.ts'), 'utf8');
    expect(agentIndex).not.toMatch(/pngExporter|resvg/i);

    const sourceFiles: string[] = [];
    const srcRoot = path.join(ROOT, 'src');
    collectSourceFiles(srcRoot, sourceFiles);
    const testsDir = `${path.sep}__tests__${path.sep}`;
    const offenders: string[] = [];
    for (const file of sourceFiles) {
      if (file.endsWith(`${path.sep}pngExporter.ts`)) continue;
      if (file.endsWith('.d.ts')) continue;
      if (file.includes(testsDir)) continue;
      // src/mcp 是 Node 专用 MCP 入口，允许使用 pngExporter；浏览器入口不得引用它。
      if (path.relative(srcRoot, file).startsWith(`mcp${path.sep}`)) continue;
      const content = fs.readFileSync(file, 'utf8');
      if (/from\s+['"][^'"]*pngExporter['"]/.test(content)) offenders.push(file);
      if (/import\s*\(\s*['"][^'"]*pngExporter['"]/.test(content)) offenders.push(file);
      if (/from\s+['"]@resvg\/resvg-js['"]/.test(content)) offenders.push(file);
      if (/import\s*\(\s*['"]@resvg\/resvg-js['"]/.test(content)) offenders.push(file);
    }
    expect(offenders).toEqual([]);

    for (const entry of ['src/main.tsx', 'src/App.tsx']) {
      const content = fs.readFileSync(path.join(ROOT, entry), 'utf8');
      expect(content).not.toMatch(/from\s+['"][^'"]*\/mcp[\/'"]/);
    }

    const viteConfig = fs.readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8');
    expect(viteConfig).not.toMatch(/resvg/i);
  });
  it('filters capabilities and keeps the compact payload free of descriptions', async () => {
    const compact = await runCli(['capabilities']);
    expect(compact.code).toBe(CLI_EXIT_CODES.ok);
    const compactJson = compact.json as { nodeTypes: Array<Record<string, unknown>> };
    expect(compactJson.nodeTypes.length).toBeGreaterThan(10);
    expect(compactJson.nodeTypes.every((node) => !('description' in node))).toBe(true);
    expect(compactJson.nodeTypes.some((node) => node.type === 'core.card.swimlane')).toBe(true);

    const full = await runCli(['capabilities', '--detail', 'full']);
    expect(full.code).toBe(CLI_EXIT_CODES.ok);
    const fullJson = full.json as { nodeTypes: Array<Record<string, unknown>> };
    expect(fullJson.nodeTypes.some((node) => 'description' in node)).toBe(true);

    const grouped = await runCli(['capabilities', '--group', '通用节点']);
    expect(grouped.code).toBe(CLI_EXIT_CODES.ok);
    const groupedTypes = (grouped.json as { nodeTypes: Array<{ group?: string }> }).nodeTypes;
    expect(groupedTypes.length).toBeGreaterThan(0);
    expect(groupedTypes.every((node) => node.group === '通用节点')).toBe(true);

    const extension = await runCli(['capabilities', '--extension', 'deep-learning']);
    expect(extension.code).toBe(CLI_EXIT_CODES.ok);
    const extensionTypes = (extension.json as { nodeTypes: Array<{ type: string }> }).nodeTypes;
    expect(extensionTypes.length).toBeGreaterThan(0);
    expect(extensionTypes.every((node) => node.type.startsWith('dl.'))).toBe(true);

    const unknownExtension = await runCli(['capabilities', '--extension', 'not-registered']);
    expect(unknownExtension.code).toBe(CLI_EXIT_CODES.usage);
    expect(unknownExtension.stderr).toContain('未注册的扩展');
  }, 60_000);
  it('serialises concurrent processes writing the same file (one wins, one HASH_CONFLICT)', async () => {
    const specPath = path.join(workDir, 'proc-spec.json');
    const flowPath = path.join(workDir, 'proc.flow.json');
    const opsPath = path.join(workDir, 'proc-ops.json');
    fs.writeFileSync(specPath, JSON.stringify({
      name: '双进程写入',
      autoLayout: false,
      nodes: [
        { id: 'p1', type: 'core.process', title: 'P1', position: { x: 0, y: 0 } },
        { id: 'p2', type: 'core.process', title: 'P2', position: { x: 260, y: 0 } },
      ],
      edges: [{ id: 'e_p1p2', source: 'p1', target: 'p2' }],
    }), 'utf8');
    expect((await runCli(['build', '--spec', specPath, '--out', flowPath])).code).toBe(CLI_EXIT_CODES.ok);

    const sharedHash = sha256Hex(fs.readFileSync(flowPath));
    fs.writeFileSync(opsPath, JSON.stringify([
      { op: 'updateNodeData', id: 'p1', patch: { title: '双进程写入结果' } },
    ]), 'utf8');

    const viteNodeBin = path.join(ROOT, 'node_modules/.bin/vite-node');
    expect(fs.existsSync(viteNodeBin)).toBe(true);
    const cliArgs = [
      '--script', CLI_PATH, 'apply-ops',
      '--in', flowPath, '--ops', opsPath,
      '--expected-hash', sharedHash,
    ];
    const [first, second] = await Promise.all([
      runChildProcess(viteNodeBin, cliArgs),
      runChildProcess(viteNodeBin, cliArgs),
    ]);
    const codes = [first.code, second.code].sort((left, right) => left - right);
    expect(codes).toEqual([CLI_EXIT_CODES.ok, CLI_EXIT_CODES.hashConflict]);

    const winner = first.code === CLI_EXIT_CODES.ok ? first : second;
    const loser = first.code === CLI_EXIT_CODES.hashConflict ? first : second;
    expect(loser.stdout).toContain('HASH_CONFLICT');

    const finalHash = sha256Hex(fs.readFileSync(flowPath));
    const start = winner.stdout.indexOf('{');
    const end = winner.stdout.lastIndexOf('}');
    const winnerJson = JSON.parse(winner.stdout.slice(start, end + 1)) as { fileHash: string };
    expect(winnerJson.fileHash).toBe(finalHash);
    const finalProject = JSON.parse(fs.readFileSync(flowPath, 'utf8')) as {
      graph: { nodes: Array<{ id: string; data: { title: string } }> };
    };
    expect(finalProject.graph.nodes.find((node) => node.id === 'p1')?.data.title).toBe('双进程写入结果');
    const leftovers = fs.readdirSync(workDir).filter((name) => name.endsWith('.tmp') || name.endsWith('.lock'));
    expect(leftovers).toEqual([]);
  }, 240_000);

  it('reads legacy nodes through the SDK so registry defaults match exactly', async () => {
    const flowPath = path.join(workDir, 'legacy.flow.json');
    const now = new Date().toISOString();
    fs.writeFileSync(flowPath, JSON.stringify({
      schemaVersion: '1.0.0',
      metadata: { id: 'legacy_project', name: 'Legacy', createdAt: now, updatedAt: now, enabledExtensions: [] },
      viewport: { x: 0, y: 0, zoom: 1 },
      graph: { nodes: [{ id: 'a', type: 'core.process', position: { x: 10, y: 20 }, data: { title: '旧节点', customProps: {} } }], edges: [] },
      annotations: { stickyNotes: [], groups: [], itemNotes: {} },
      extensionData: {},
    }, null, 2), 'utf8');

    const result = await runCli(['inspect', '--in', flowPath, '--detail', 'normal']);
    expect(result.code).toBe(CLI_EXIT_CODES.ok);
    type NormalNode = {
      id: string;
      size: { width: number; height: number };
      inputs: Array<{ id: string }>;
      outputs: Array<{ id: string }>;
      bbox: unknown;
      rotation: number;
    };
    const normal = result.json as { nodes: NormalNode[] };
    const node = normal.nodes[0];
    // 省略尺寸与端口的旧版节点必须按注册表默认值解析（与 SDK 完全一致）。
    expect(node.size).toEqual({ width: 180, height: 112 });
    expect(node.inputs.map((port) => port.id)).toEqual(['in']);
    expect(node.outputs.map((port) => port.id)).toEqual(['out']);

    const sdkNode = createAgentApi().getGraphSummary({ detail: 'normal', nodeIds: ['a'] }).nodes[0];
    expect(node).toEqual(sdkNode as unknown as NormalNode);
  }, 60_000);

  it('guards in-place writes with the read-time hash even without --expected-hash', async () => {
    const specPath = path.join(workDir, 'guard-spec.json');
    const flowPath = path.join(workDir, 'guard.flow.json');
    const opsPath = path.join(workDir, 'guard-ops.json');
    fs.writeFileSync(specPath, JSON.stringify({
      name: '并发防护',
      autoLayout: false,
      nodes: [
        { id: 'a', type: 'core.process', title: 'A', position: { x: 0, y: 0 } },
        { id: 'b', type: 'core.output', title: 'B', position: { x: 300, y: 0 } },
      ],
      edges: [{ id: 'e_ab', source: 'a', target: 'b' }],
    }), 'utf8');
    expect((await runCli(['build', '--spec', specPath, '--out', flowPath])).code).toBe(CLI_EXIT_CODES.ok);

    // CLI 读取到的旧快照（模拟：读取后、写入前，另一个进程提交了修改）
    const snapshot = fs.readFileSync(flowPath);
    const snapshotHash = sha256Hex(snapshot);
    fs.writeFileSync(opsPath, JSON.stringify([
      { op: 'updateNodeData', id: 'a', patch: { title: '来自旧快照' } },
    ]), 'utf8');

    const concurrent = JSON.parse(fs.readFileSync(flowPath, 'utf8')) as { metadata: { name: string } };
    concurrent.metadata.name = 'NEW_VERSION';
    fs.writeFileSync(flowPath, JSON.stringify(concurrent, null, 2), 'utf8');
    const concurrentHash = sha256Hex(fs.readFileSync(flowPath));
    expect(concurrentHash).not.toBe(snapshotHash);

    const stdout: string[] = [];
    const stderr: string[] = [];
    const staleIo = {
      ...createIo(stdout, stderr),
      // 只对项目文件返回旧快照，ops 等其它文件仍读取真实内容。
      readFile: (filePath: string) => (path.resolve(filePath) === path.resolve(flowPath)
        ? Buffer.from(snapshot).toString('utf8')
        : fs.readFileSync(path.resolve(filePath), 'utf8')),
      readFileBytes: (filePath: string) => (path.resolve(filePath) === path.resolve(flowPath)
        ? snapshot
        : fs.readFileSync(path.resolve(filePath))),
    };
    const code = await runAgentCli(['apply-ops', '--in', flowPath, '--ops', opsPath], staleIo);
    expect(code).toBe(CLI_EXIT_CODES.hashConflict);
    const output = JSON.parse(stdout[stdout.length - 1] ?? '{}') as {
      code: string;
      expectedHash: string;
      previousHash: string;
    };
    expect(output.code).toBe('HASH_CONFLICT');
    // 未显式传哈希时，默认使用读取时的哈希做锁内校验
    expect(output.expectedHash).toBe(snapshotHash);
    expect(output.previousHash).toBe(concurrentHash);
    expect(sha256Hex(fs.readFileSync(flowPath))).toBe(concurrentHash);
    expect(fs.readFileSync(flowPath, 'utf8')).toContain('NEW_VERSION');
    expect(fs.readFileSync(flowPath, 'utf8')).not.toContain('来自旧快照');
  }, 60_000);

  it('prevents two concurrent in-place writers from clobbering each other without an explicit hash', async () => {
    const specPath = path.join(workDir, 'race-spec.json');
    const flowPath = path.join(workDir, 'race.flow.json');
    const opsBPath = path.join(workDir, 'race-b-ops.json');
    fs.writeFileSync(specPath, JSON.stringify({
      name: 'OLD_VERSION',
      autoLayout: false,
      nodes: [
        { id: 'a', type: 'core.process', title: 'A', position: { x: 0, y: 0 } },
        { id: 'b', type: 'core.output', title: 'B', position: { x: 300, y: 0 } },
      ],
      edges: [{ id: 'e_ab', source: 'a', target: 'b' }],
    }), 'utf8');
    expect((await runCli(['build', '--spec', specPath, '--out', flowPath])).code).toBe(CLI_EXIT_CODES.ok);

    const originalBytes = fs.readFileSync(flowPath);
    const originalHash = sha256Hex(originalBytes);
    fs.writeFileSync(opsBPath, JSON.stringify([
      { op: 'setMetadata', patch: { name: 'NEW_VERSION' } },
      { op: 'updateNodeData', id: 'a', patch: { title: 'B_TITLE' } },
    ]), 'utf8');
    const opsA = JSON.stringify([{ op: 'setItemRotation', kind: 'node', id: 'b', rotation: 30 }]);

    const viteNodeBin = path.join(ROOT, 'node_modules/.bin/vite-node');
    // 预热 vite-node 缓存，缩短子进程启动时间，让并发窗口稳定落在「A 已读取、B 已提交」之间。
    expect((await runChildProcess(viteNodeBin, ['--script', CLI_PATH, 'capabilities'])).code).toBe(CLI_EXIT_CODES.ok);

    type RaceOutcome = 'conflict' | 'inconclusive' | 'bug';
    let outcome: RaceOutcome | null = null;
    let attempts = 0;
    while (outcome === null && attempts < 3) {
      attempts += 1;
      fs.writeFileSync(flowPath, originalBytes);
      const handle = startChildProcess(viteNodeBin, [
        '--script', CLI_PATH, 'apply-ops', '--in', flowPath, '--ops', '-',
      ]);
      await sleep(1500);
      const b = await runCli(['apply-ops', '--in', flowPath, '--ops', opsBPath]);
      expect(b.code).toBe(CLI_EXIT_CODES.ok);
      handle.child.stdin?.write(opsA);
      handle.child.stdin?.end();
      const a = await handle.result;
      const finalProject = JSON.parse(fs.readFileSync(flowPath, 'utf8')) as { metadata: { name: string } };
      if (a.code === CLI_EXIT_CODES.hashConflict) {
        expect(a.stdout).toContain(originalHash);
        outcome = 'conflict';
      } else if (a.code === CLI_EXIT_CODES.ok && finalProject.metadata.name === 'NEW_VERSION') {
        // 时序未命中：A 在 B 提交之后才读取文件；重置文件后重试。
        outcome = 'inconclusive';
      } else {
        outcome = 'bug';
      }
      if (outcome === 'inconclusive') outcome = null;
    }
    expect(outcome).toBe('conflict');

    const finalProject = JSON.parse(fs.readFileSync(flowPath, 'utf8')) as {
      metadata: { name: string };
      graph: { nodes: Array<{ id: string; data: { title: string }; rotation?: number }> };
    };
    expect(finalProject.metadata.name).toBe('NEW_VERSION');
    expect(finalProject.graph.nodes.find((node) => node.id === 'a')?.data.title).toBe('B_TITLE');
    expect(finalProject.graph.nodes.find((node) => node.id === 'b')?.rotation ?? 0).toBe(0);
    const leftovers = fs.readdirSync(workDir).filter((name) => name.endsWith('.tmp') || name.endsWith('.lock'));
    expect(leftovers).toEqual([]);
  }, 300_000);

  it('consumes slow chunked stdin without EAGAIN', async () => {
    const specPath = path.join(workDir, 'stdin-spec.json');
    const flowPath = path.join(workDir, 'stdin.flow.json');
    fs.writeFileSync(specPath, JSON.stringify({
      name: '管道输入',
      autoLayout: false,
      nodes: [
        { id: 'a', type: 'core.process', title: 'A', position: { x: 0, y: 0 } },
        { id: 'b', type: 'core.output', title: 'B', position: { x: 300, y: 0 } },
      ],
      edges: [{ id: 'e_ab', source: 'a', target: 'b' }],
    }), 'utf8');
    expect((await runCli(['build', '--spec', specPath, '--out', flowPath])).code).toBe(CLI_EXIT_CODES.ok);

    const opsText = JSON.stringify([{ op: 'updateNodeData', id: 'a', patch: { title: '分块管道写入' } }]);
    const midpoint = Math.floor(opsText.length / 2);
    const viteNodeBin = path.join(ROOT, 'node_modules/.bin/vite-node');
    const handle = startChildProcess(viteNodeBin, [
      '--script', CLI_PATH, 'apply-ops', '--in', flowPath, '--ops', '-',
    ]);
    // 先保持管道静默，再分块写入，复现「管道尚未提供数据」的慢速输入场景。
    await sleep(300);
    handle.child.stdin?.write(opsText.slice(0, midpoint));
    await sleep(150);
    handle.child.stdin?.write(opsText.slice(midpoint));
    await sleep(120);
    handle.child.stdin?.end();
    const child = await handle.result;
    expect(child.stderr).not.toContain('EAGAIN');
    expect(child.code).toBe(CLI_EXIT_CODES.ok);
    expect(child.stdout).toContain('fileHash');
    expect(fs.readFileSync(flowPath, 'utf8')).toContain('分块管道写入');
  }, 120_000);
});
