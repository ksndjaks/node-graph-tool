import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createAgentApi } from '../src/core/agent/agentApi';
import {
  DEFAULT_AUTO_FIX_ITERATIONS,
  MAX_AUTO_FIX_ITERATIONS,
  planAutoFixLayout,
  type AutoFixLayoutPlan,
} from '../src/core/agent/autoFixLayout';
import { lintLayout } from '../src/core/agent/layoutLinter';
import {
  LAYOUT_SCORE_PROFILES,
  scoreLayoutQuality,
  type LayoutQualityScore,
  type LayoutScoreProfile,
} from '../src/core/agent/layoutScore';
import { computeFileHash, writeBinaryFileAtomic, writeProjectFileAtomic } from '../src/core/agent/workspaceFs';
import { listCorePresets } from '../src/core/presets/index';
import { runExtensionPipeline } from '../src/core/engine/pipeline';
import { extensionRegistry } from '../src/core/registry';
import { useFlowStore } from '../src/core/store';
import { deserializeFlowProject } from '../src/core/store/persistence';
import type { AgentOperation, DiagramSpec } from '../src/core/agent/types';
import type { LayoutLintReport } from '../src/core/agent/layoutLinter';
import type { FlowExtension } from '../src/core/types/extension';
import { generatePyTorchCode } from '../src/extensions/deep-learning/codegen';
import { evaluateDeepLearningGraph } from '../src/extensions/deep-learning/engine';
import { operatorRegistry, toCoreNodeTypeDefinition } from '../src/extensions/deep-learning/operators';
import { DEEP_LEARNING_PRESETS } from '../src/extensions/deep-learning/presets';
import { invokeViewport3DCapture } from '../src/extensions/deep-learning/views/viewport3dCapture';

export const headlessDeepLearningExtension: FlowExtension = {
  id: 'deep-learning',
  name: '深度学习建模',
  version: '0.2.0',
  description: 'CNN / Transformer 算子注册、静态张量 Shape 推导与模型算力汇总',
  nodeTypes: operatorRegistry.list().map(toCoreNodeTypeDefinition),
  evaluateGraph: evaluateDeepLearningGraph,
  presets: DEEP_LEARNING_PRESETS,
  agentCapabilities: {
    exportCode: ({ nodes, edges, itemNotes, evaluation, codeWorkspace }) => {
      if (codeWorkspace?.syncMode === 'manual' && codeWorkspace.manualCode !== null) {
        return {
          ok: true,
          code: codeWorkspace.manualCode,
          language: 'python',
          syncMode: 'manual',
        };
      }
      const generated = generatePyTorchCode({ nodes, edges, itemNotes, evaluation });
      return {
        ok: generated.ok,
        code: generated.code,
        language: 'python',
        syncMode: codeWorkspace?.syncMode ?? 'auto',
        ...(generated.errors.length > 0 ? { error: generated.errors.join('\n') } : {}),
      };
    },
    capturePreviewPng: () => invokeViewport3DCapture(),
    describeCapabilities: () => ({
      operators: operatorRegistry.list().map((operator) => operator.type),
      codeLanguage: 'python',
      supports3dViewport: true,
    }),
  },
};

/** CLI 退出码：供 CI 与端到端测试稳定断言。 */
export const CLI_EXIT_CODES = {
  ok: 0,
  usage: 1,
  hashConflict: 2,
  lockTimeout: 3,
  pixelLimit: 4,
} as const;

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  readFile: (filePath: string) => string;
  writeFile: (filePath: string, content: string) => void;
  /** 读取原始字节（fileHash / 二进制输入）；缺省时按 UTF-8 编码 readFile 结果。 */
  readFileBytes?: (filePath: string) => Uint8Array;
  /** 写出原始字节（render-png）；缺省时二进制命令会报错。 */
  writeFileBytes?: (filePath: string, data: Uint8Array) => void;
  /** 异步读取标准输入至 EOF（apply-ops --ops -），避免慢速管道 EAGAIN。 */
  readStdin?: () => Promise<string>;
}

type InspectDetail = 'compact' | 'normal' | 'full';

interface GraphSummaryQueryOptions {
  detail: InspectDetail;
  nodeIds?: string[];
}

interface CapabilitiesQueryOptions {
  detail: 'compact' | 'full';
  group?: string;
  extension?: string;
}

type GraphSummaryQuery = (options: GraphSummaryQueryOptions) => unknown;
type CapabilitiesQuery = (options: CapabilitiesQueryOptions) => unknown;

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(`${text}\n`),
  stderr: (text) => process.stderr.write(`${text}\n`),
  readFile: (filePath) => fs.readFileSync(path.resolve(filePath), 'utf8'),
  writeFile: (filePath, content) => {
    const resolved = path.resolve(filePath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, content, 'utf8');
  },
  readFileBytes: (filePath) => fs.readFileSync(path.resolve(filePath)),
  writeFileBytes: (filePath, data) => {
    const resolved = path.resolve(filePath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, data);
  },
  readStdin: readStdinAsync,
};

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = args[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { positional, flags };
}

/** 异步读取 process.stdin 至 EOF：慢速或分块管道下不会触发同步读取的 EAGAIN。 */
function readStdinAsync(): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin || stdin.destroyed || stdin.readableEnded) {
      resolve('');
      return;
    }
    let text = '';
    let settled = false;
    stdin.setEncoding('utf8');
    stdin.on('data', (chunk: string) => { text += chunk; });
    stdin.on('end', () => {
      settled = true;
      resolve(text);
    });
    stdin.on('error', (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    stdin.resume();
  });
}

async function readStdinFrom(io: CliIo): Promise<string> {
  return io.readStdin ? io.readStdin() : readStdinAsync();
}

function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** 原始字节 SHA-256（64 位小写十六进制；复用 workspaceFs 的哈希口径）。 */
export const sha256Hex = computeFileHash;


function readFileHash(filePath: string): string | null {
  try {
    return sha256Hex(fs.readFileSync(filePath));
  } catch {
    return null;
  }
}

interface LoadedDocument {
  filePath: string;
  text: string;
  bytes: Uint8Array;
  fileHash: string;
}

const utf8Decoder = new TextDecoder('utf-8');

function loadDocument(io: CliIo, filePath: string): LoadedDocument {
  // 只读取一次原始字节：fileHash 与正文来自同一份快照，避免两次读取之间被并发替换。
  const bytes = io.readFileBytes ? io.readFileBytes(filePath) : encodeUtf8(io.readFile(filePath));
  return { filePath, text: utf8Decoder.decode(bytes), bytes, fileHash: sha256Hex(bytes) };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type ReadableFlag = string | boolean | undefined;

function stringFlag(value: ReadableFlag): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function numberFlag(value: ReadableFlag): number | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function splitListFlag(value: ReadableFlag): string[] {
  const raw = stringFlag(value);
  if (!raw) return [];
  const separator = path.delimiter;
  return raw
    .split(',')
    .flatMap((item) => (separator.length > 0 ? item.split(separator) : [item]))
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function normalizeHash(value: ReadableFlag): string | undefined {
  const raw = stringFlag(value);
  return raw ? raw.toLowerCase() : undefined;
}

// ----------------------------------------------------------------
// 原子写入：复用 workspaceFs 的锁 / 哈希 / 临时文件实现
// ----------------------------------------------------------------

export interface AtomicWriteOptions {
  targetPath: string;
  data: Uint8Array;
  expectedHash?: string;
  createOnly?: boolean;
  lockTimeoutMs?: number;
  lockPollMs?: number;
  lockStaleMs?: number;
}

export type AtomicWriteResult =
  | { ok: true; target: string; previousHash: string | null; fileHash: string }
  | {
      ok: false;
      code: 'HASH_CONFLICT' | 'LOCK_TIMEOUT' | 'FILE_EXISTS' | 'WRITE_FAILED';
      error: string;
      expectedHash?: string;
      previousHash?: string | null;
    };

/** 原始字节原子写入（CLI 与测试共用；锁与哈希语义统一来自 workspaceFs）。 */
export async function writeFileAtomic(options: AtomicWriteOptions): Promise<AtomicWriteResult> {
  const result = await writeBinaryFileAtomic({
    path: options.targetPath,
    bytes: options.data,
    ...(options.expectedHash !== undefined ? { expectedHash: options.expectedHash } : {}),
    ...(options.createOnly !== undefined ? { createOnly: options.createOnly } : {}),
    ...(options.lockTimeoutMs !== undefined ? { lockTimeoutMs: options.lockTimeoutMs } : {}),
    ...(options.lockPollMs !== undefined ? { lockPollMs: options.lockPollMs } : {}),
    ...(options.lockStaleMs !== undefined ? { lockStaleMs: options.lockStaleMs } : {}),
  });
  if (result.ok) {
    return { ok: true, target: result.path, previousHash: result.previousHash, fileHash: result.fileHash };
  }
  const code = result.code === 'HASH_CONFLICT' || result.code === 'LOCK_TIMEOUT' || result.code === 'FILE_EXISTS'
    ? result.code
    : 'WRITE_FAILED';
  return {
    ok: false,
    code,
    error: result.error,
    ...(result.expectedHash !== undefined ? { expectedHash: result.expectedHash } : {}),
    ...(result.previousHash !== undefined ? { previousHash: result.previousHash } : {}),
  };
}

function ensureHeadlessExtensionsRegistered(): void {
  if (!extensionRegistry.get(headlessDeepLearningExtension.id)) {
    useFlowStore.getState().registerExtension(headlessDeepLearningExtension);
  }
}

async function refreshPipelineEvaluation(): Promise<void> {
  const state = useFlowStore.getState();
  const enabledExtensions = extensionRegistry
    .list()
    .filter((ext) => state.metadata.enabledExtensions.includes(ext.id));
  if (enabledExtensions.length === 0) {
    state.setEvaluation(undefined);
    return;
  }
  const evaluation = await runExtensionPipeline(
    { nodes: state.nodes, edges: state.edges },
    enabledExtensions,
    state.extensionData,
  );
  state.setEvaluation(evaluation);
}

function writeOutput(content: string, outPath: string | boolean | undefined, io: CliIo): void {
  if (typeof outPath === 'string' && outPath.length > 0) {
    io.writeFile(outPath, content);
    return;
  }
  io.stdout(content);
}

function emitJson(io: CliIo, payload: unknown, outPath?: string | boolean | undefined): void {
  writeOutput(JSON.stringify(payload, null, 2), outPath, io);
}

function formatLintReportText(report: LayoutLintReport): string {
  const lines = [`布局体检: ${report.issueCount} 项诊断（${report.errorCount} error / ${report.warningCount} warning）`];
  if (report.issues.length === 0) {
    lines.push('未发现布局问题。');
    return lines.join('\n');
  }
  for (const issue of report.issues) {
    lines.push(`[${issue.severity}] ${issue.code} (confidence=${issue.confidence}) items=${issue.itemIds.join(',') || '-'}`);
    const suggested = issue.suggestedOperations && issue.suggestedOperations.length > 0
      ? `；建议操作 ${issue.suggestedOperations.length} 条`
      : '';
    const metrics = issue.metrics ? ` metrics=${JSON.stringify(issue.metrics)}` : '';
    lines.push(`  ${issue.message}${metrics}${suggested}`);
  }
  return lines.join('\n');
}

function lintExitCode(report: LayoutLintReport, failOn: string | undefined): number {
  if (failOn === 'error') return report.errorCount > 0 ? CLI_EXIT_CODES.usage : CLI_EXIT_CODES.ok;
  if (failOn === 'warning') return report.issueCount > 0 ? CLI_EXIT_CODES.usage : CLI_EXIT_CODES.ok;
  return CLI_EXIT_CODES.ok;
}

function parseOperations(raw: string): AgentOperation[] {
  const parsed: unknown = JSON.parse(raw);
  if (Array.isArray(parsed)) return parsed as AgentOperation[];
  if (parsed !== null && typeof parsed === 'object') {
    const operations = (parsed as { operations?: unknown }).operations;
    if (Array.isArray(operations)) return operations as AgentOperation[];
  }
  throw new Error('操作文件必须是 AgentOperation[] 数组或 { operations: AgentOperation[] } 对象');
}

function resolveFailedIndex(
  api: ReturnType<typeof createAgentApi>,
  projectText: string,
  operations: AgentOperation[],
  result: { ok: false; error: string },
): number | undefined {
  const provided = (result as { failedIndex?: unknown }).failedIndex;
  if (typeof provided === 'number' && Number.isInteger(provided) && provided >= 0) return provided;
  // 兼容未返回 failedIndex 的旧实现：在干净项目上逐条重放定位下标（仅用于报错，不会写文件）。
  const reimported = api.importProject(projectText);
  if (!reimported.ok) return undefined;
  for (let index = 0; index < operations.length; index += 1) {
    const single = api.applyOperations([operations[index]]);
    if (!single.ok) return index;
  }
  return undefined;
}

function usageText(): string {
  return [
    '用法: npm run agent -- <command> [options]',
    '',
    '可用命令:',
    '  capabilities [--group <name>] [--extension <id>] [--detail compact|full] [--compact] [--out file.json]',
    '                                                   输出可用节点类型、扩展与格式能力（默认紧凑输出）',
    '  presets [--out file.json]                         列出核心技术图模板与扩展预设',
    '  build [--spec spec.json | --preset id] [--out out.flow.json] [--svg out.svg] [--py out.py]',
    '                                                   声明式成图或加载预设并导出产物',
    '  inspect --in project.flow.json [--detail compact|normal|full] [--nodes id1,id2] [--compact] [--out file.json]',
    '                                                   输出图摘要（含原始字节 SHA-256 fileHash）',
    '  lint --in project.flow.json [--format json|text] [--fail-on warning|error] [--out file]',
    '                                                   空间布局体检（7 类诊断码）',
    '  apply-ops --in project.flow.json --ops ops.json|- [--out out.flow.json] [--expected-hash <sha256>] [--lint]',
    '                                                   原子批量应用操作（同目录临时文件 + 独占锁 + 锁内哈希校验 + rename）',
    '  score --in project.flow.json [--profile default|architecture|flowchart|er|deep-learning] [--min-score 88]',
    '             [--out file]                          绘图质量评分（未达 --min-score 时退出码 1，仍输出结构化 JSON）',
    '  auto-fix --in project.flow.json [--dry-run] [--out out.flow.json] [--expected-hash <sha256>]',
    '             [--lock-nodes id1,id2] [--lock-groups id1,id2] [--max-iterations 6] [--profile <p>]',
    '             [--no-resize] [--no-port-reorient] [--no-group-expand]',
    '                                                   自动修复布局（四条单调门槛；原地写回默认带快照哈希守卫）',
    '  validate --in project.flow.json                  校验 .flow.json 结构并运行扩展求值',
    '  render-svg [--in project.flow.json | --preset id] [--out out.svg]',
    '                                                   无头渲染导出矢量 SVG',
    '  render-png [--in project.flow.json | --preset id] --out preview.png [--scale 2] [--bg transparent|#f8fafc]',
    '             [--font-file <path>] [--font-dir <dir>] [--max-pixels <n>] [--no-system-fonts]',
    '                                                   无头栅格化导出 PNG（中文字体诊断 + 资源/像素限额）',
    '  export-py [--in project.flow.json | --preset id] [--out out.py]',
    '                                                   导出 PyTorch nn.Module 代码',
    '',
    '退出码: 0 成功 / 1 用法或校验失败 / 2 HASH_CONFLICT / 3 LOCK_TIMEOUT / 4 PIXEL_LIMIT_EXCEEDED',
  ].join('\n');
}

function scoreSummary(score: LayoutQualityScore) {
  return {
    score: score.score,
    grade: score.grade,
    profile: score.profile,
    metrics: score.metrics,
    penalties: score.penalties,
  };
}

function lintCounts(report: LayoutLintReport) {
  return {
    issueCount: report.issueCount,
    warningCount: report.warningCount,
    errorCount: report.errorCount,
    countsByCode: report.countsByCode,
  };
}

function planSummary(plan: AutoFixLayoutPlan) {
  return {
    changed: plan.changed,
    iterations: plan.iterations,
    converged: plan.converged,
    stopReason: plan.stopReason,
    operationsCount: plan.operations.length,
    lockedNodeIds: plan.lockedNodeIds,
    lockedGroupIds: plan.lockedGroupIds,
    beforeLint: lintCounts(plan.beforeLint),
    afterLint: lintCounts(plan.afterLint),
    before: scoreSummary(plan.beforeScore),
    after: scoreSummary(plan.afterScore),
    skippedReasons: plan.skippedReasons,
  };
}

function resolveScoreProfile(io: CliIo, value: string | undefined): LayoutScoreProfile | undefined {
  const profile = value ?? 'default';
  if (!LAYOUT_SCORE_PROFILES.includes(profile as LayoutScoreProfile)) {
    io.stderr(`未知的评分配置: ${profile}（可选 ${LAYOUT_SCORE_PROFILES.join(' | ')}）`);
    return undefined;
  }
  return profile as LayoutScoreProfile;
}
export async function runAgentCli(argv: string[], io: CliIo = defaultIo): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    io.stdout(usageText());
    return CLI_EXIT_CODES.ok;
  }

  ensureHeadlessExtensionsRegistered();
  useFlowStore.getState().newProject();
  const api = createAgentApi();
  const { positional, flags } = parseFlags(rest);

  if (command === 'capabilities') {
    const detailFlag = stringFlag(flags.detail);
    if (detailFlag !== undefined && detailFlag !== 'compact' && detailFlag !== 'full') {
      io.stderr('capabilities 的 --detail 仅支持 compact | full');
      return CLI_EXIT_CODES.usage;
    }
    const detail: 'compact' | 'full' = flags.compact === true ? 'compact' : (detailFlag === 'full' ? 'full' : 'compact');
    const group = stringFlag(flags.group);
    const extensionId = stringFlag(flags.extension);
    if (extensionId && !extensionRegistry.get(extensionId)) {
      io.stderr(`未注册的扩展: ${extensionId}`);
      return CLI_EXIT_CODES.usage;
    }
    // 直接复用 SDK 能力查询：过滤、精简字段与浏览器端完全一致。
    const query = api.getCapabilities as unknown as CapabilitiesQuery;
    const payload = query({
      detail,
      ...(group ? { group } : {}),
      ...(extensionId ? { extension: extensionId } : {}),
    });
    emitJson(io, payload, flags.out);
    return CLI_EXIT_CODES.ok;
  }

  if (command === 'presets') {
    const extensions = extensionRegistry.list().map((extension) => ({
      id: extension.id,
      name: extension.name,
      enabled: useFlowStore.getState().metadata.enabledExtensions.includes(extension.id),
      presets: (extension.presets ?? []).map((preset) => ({
        id: preset.id,
        name: preset.name,
        ...(preset.description ? { description: preset.description } : {}),
      })),
    }));
    const corePresets = listCorePresets();
    const presetTotal = corePresets.length + extensions.reduce((sum, extension) => sum + extension.presets.length, 0);
    emitJson(io, { ok: true, total: presetTotal, corePresets, extensions }, flags.out);
    return CLI_EXIT_CODES.ok;
  }

  if (command === 'build') {
    const presetFlag = stringFlag(flags.preset);
    const specPath = stringFlag(flags.spec) ?? positional[0];
    if (!presetFlag && !specPath) {
      io.stderr('build 需要提供 --spec <spec.json> 或 --preset <presetId>');
      return CLI_EXIT_CODES.usage;
    }

    if (presetFlag) {
      const loaded = api.loadPreset(presetFlag);
      if (!loaded.ok) {
        io.stderr(loaded.error);
        return CLI_EXIT_CODES.usage;
      }
    } else if (specPath) {
      const spec = JSON.parse(io.readFile(specPath)) as DiagramSpec;
      const built = api.buildDiagram(spec);
      if (!built.ok) {
        io.stderr(built.error);
        return CLI_EXIT_CODES.usage;
      }
    }

    await refreshPipelineEvaluation();

    if (typeof flags.svg === 'string') {
      io.writeFile(flags.svg, api.exportSvg().svg);
    }
    if (typeof flags.py === 'string') {
      const code = await api.exportCode();
      if (!code.ok) {
        io.stderr(code.error);
        return CLI_EXIT_CODES.usage;
      }
      io.writeFile(flags.py, code.code);
    }

    const exported = api.exportFlowJson();
    const outPath = stringFlag(flags.out);
    if (outPath) io.writeFile(outPath, exported.json);
    if (!outPath && !flags.svg && !flags.py) {
      io.stdout(exported.json);
      return CLI_EXIT_CODES.ok;
    }
    emitJson(io, {
      ok: true,
      documentRevision: exported.documentRevision,
      nodes: exported.project.graph.nodes.length,
      edges: exported.project.graph.edges.length,
      ...(outPath ? { out: outPath, fileHash: sha256Hex(encodeUtf8(exported.json)) } : {}),
    });
    return CLI_EXIT_CODES.ok;
  }

  const inputPath = stringFlag(flags.in) ?? positional[0];
  const presetId = stringFlag(flags.preset);

  if (command === 'score') {
    if (!inputPath) {
      io.stderr('score 需要提供 --in <project.flow.json>');
      return CLI_EXIT_CODES.usage;
    }
    const profile = resolveScoreProfile(io, stringFlag(flags.profile));
    if (!profile) return CLI_EXIT_CODES.usage;
    const minScore = numberFlag(flags['min-score']);
    if (flags['min-score'] !== undefined && minScore === undefined) {
      io.stderr('--min-score 需要一个 0-100 的数字');
      return CLI_EXIT_CODES.usage;
    }
    if (minScore !== undefined && (minScore < 0 || minScore > 100)) {
      io.stderr('--min-score 必须在 0-100 之间');
      return CLI_EXIT_CODES.usage;
    }
    try {
      const loaded = loadDocument(io, inputPath);
      const project = deserializeFlowProject(loaded.text);
      const score = scoreLayoutQuality(project, { profile });
      const meetsMinScore = minScore === undefined ? undefined : score.score >= minScore;
      emitJson(io, {
        ok: true,
        fileHash: loaded.fileHash,
        ...score,
        ...(minScore !== undefined ? { minScore, meetsMinScore } : {}),
      }, flags.out);
      return meetsMinScore === false ? CLI_EXIT_CODES.usage : CLI_EXIT_CODES.ok;
    } catch (error) {
      io.stderr(`score 失败: ${errorMessage(error)}`);
      return CLI_EXIT_CODES.usage;
    }
  }

  if (command === 'auto-fix') {
    if (!inputPath) {
      io.stderr('auto-fix 需要提供 --in <project.flow.json>');
      return CLI_EXIT_CODES.usage;
    }
    const profile = resolveScoreProfile(io, stringFlag(flags.profile));
    if (!profile) return CLI_EXIT_CODES.usage;
    const requestedMaxIterations = numberFlag(flags['max-iterations']);
    if (flags['max-iterations'] !== undefined
      && (requestedMaxIterations === undefined || !Number.isInteger(requestedMaxIterations) || requestedMaxIterations < 0)) {
      io.stderr('--max-iterations 需要一个非负整数');
      return CLI_EXIT_CODES.usage;
    }
    const maxIterations = requestedMaxIterations === undefined
      ? DEFAULT_AUTO_FIX_ITERATIONS
      : Math.min(requestedMaxIterations, MAX_AUTO_FIX_ITERATIONS);
    const expectedHash = normalizeHash(flags['expected-hash']);
    const dryRun = flags['dry-run'] === true;
    try {
      const loaded = loadDocument(io, inputPath);
      if (expectedHash !== undefined && expectedHash !== loaded.fileHash) {
        emitJson(io, {
          ok: false,
          code: 'HASH_CONFLICT',
          error: '输入文件哈希与 expectedHash 不一致，请重新读取后再提交',
          expectedHash,
          currentHash: loaded.fileHash,
          fileHash: loaded.fileHash,
        });
        return CLI_EXIT_CODES.hashConflict;
      }
      const project = deserializeFlowProject(loaded.text);
      const plan = planAutoFixLayout(project, {
        profile,
        maxIterations,
        lockedNodeIds: splitListFlag(flags['lock-nodes']),
        lockedGroupIds: splitListFlag(flags['lock-groups']),
        allowResize: flags['no-resize'] !== true,
        allowPortReorientation: flags['no-port-reorient'] !== true,
        allowGroupExpansion: flags['no-group-expand'] !== true,
      });
      const targetPath = stringFlag(flags.out) ?? inputPath;
      const inPlace = path.resolve(targetPath) === path.resolve(inputPath);
      if (dryRun || !plan.changed) {
        emitJson(io, {
          ok: true,
          dryRun,
          target: targetPath,
          wouldWrite: plan.changed,
          written: false,
          maxIterations,
          ...planSummary(plan),
          fileHash: loaded.fileHash,
        });
        return CLI_EXIT_CODES.ok;
      }
      // 原地写回即使未显式传 --expected-hash，也用读取时的快照哈希做锁内校验。
      const writeExpectedHash = inPlace ? (expectedHash ?? loaded.fileHash) : undefined;
      const write = await writeProjectFileAtomic({
        path: targetPath,
        project: plan.fixedProject,
        ...(writeExpectedHash !== undefined ? { expectedHash: writeExpectedHash } : {}),
      });
      if (!write.ok) {
        emitJson(io, {
          ok: false,
          code: write.code,
          error: write.error,
          expectedHash: write.expectedHash,
          previousHash: write.previousHash,
        });
        if (write.code === 'HASH_CONFLICT') return CLI_EXIT_CODES.hashConflict;
        if (write.code === 'LOCK_TIMEOUT') return CLI_EXIT_CODES.lockTimeout;
        return CLI_EXIT_CODES.usage;
      }
      emitJson(io, {
        ok: true,
        dryRun: false,
        target: write.path,
        inPlace,
        hashGuarded: writeExpectedHash !== undefined,
        written: true,
        maxIterations,
        ...planSummary(plan),
        previousHash: write.previousHash,
        fileHash: write.fileHash,
      });
      return CLI_EXIT_CODES.ok;
    } catch (error) {
      io.stderr(`auto-fix 失败: ${errorMessage(error)}`);
      return CLI_EXIT_CODES.usage;
    }
  }
  if (command === 'validate') {
    if (!inputPath) {
      io.stderr('validate 需要提供 --in <project.flow.json>');
      return CLI_EXIT_CODES.usage;
    }
    try {
      const parsed = deserializeFlowProject(io.readFile(inputPath));
      const imported = api.importProject(parsed);
      if (!imported.ok) {
        io.stderr(imported.error);
        return CLI_EXIT_CODES.usage;
      }
      await refreshPipelineEvaluation();
      const summary = api.getGraphSummary();
      const evalErrors = summary.evaluation?.errors ?? [];
      emitJson(io, {
        ok: evalErrors.length === 0,
        documentRevision: summary.documentRevision,
        counts: summary.counts,
        evaluationErrors: evalErrors,
      });
      return evalErrors.length === 0 ? CLI_EXIT_CODES.ok : CLI_EXIT_CODES.usage;
    } catch (error) {
      io.stderr(`validate 失败: ${errorMessage(error)}`);
      return CLI_EXIT_CODES.usage;
    }
  }

  if (command === 'inspect') {
    if (!inputPath) {
      io.stderr('inspect 需要提供 --in <project.flow.json>');
      return CLI_EXIT_CODES.usage;
    }
    const detailFlag = stringFlag(flags.detail);
    const detail = flags.compact === true ? 'compact' : detailFlag;
    if (detail !== undefined && detail !== 'compact' && detail !== 'normal' && detail !== 'full') {
      io.stderr('inspect 的 --detail 仅支持 compact | normal | full');
      return CLI_EXIT_CODES.usage;
    }
    try {
      const loaded = loadDocument(io, inputPath);
      const imported = api.importProject(loaded.text);
      if (!imported.ok) {
        io.stderr(imported.error);
        return CLI_EXIT_CODES.usage;
      }
      const nodeIds = splitListFlag(flags.nodes);
      // 直接复用 SDK 的分级查询，CLI 只在最外层附加 fileHash，避免两套字段口径。
      const query = api.getGraphSummary as unknown as GraphSummaryQuery;
      const summary = query({
        detail: (detail ?? 'compact') as InspectDetail,
        ...(nodeIds.length > 0 ? { nodeIds } : {}),
      });
      emitJson(io, { ...(summary as Record<string, unknown>), fileHash: loaded.fileHash }, flags.out);
      return CLI_EXIT_CODES.ok;
    } catch (error) {
      io.stderr(`inspect 失败: ${errorMessage(error)}`);
      return CLI_EXIT_CODES.usage;
    }
  }

  if (command === 'lint') {
    if (!inputPath) {
      io.stderr('lint 需要提供 --in <project.flow.json>');
      return CLI_EXIT_CODES.usage;
    }
    const format = stringFlag(flags.format) ?? 'json';
    if (format !== 'json' && format !== 'text') {
      io.stderr('lint 的 --format 仅支持 json | text');
      return CLI_EXIT_CODES.usage;
    }
    const failOn = stringFlag(flags['fail-on']);
    if (failOn !== undefined && failOn !== 'warning' && failOn !== 'error') {
      io.stderr('lint 的 --fail-on 仅支持 warning | error');
      return CLI_EXIT_CODES.usage;
    }
    try {
      const loaded = loadDocument(io, inputPath);
      const parsed = deserializeFlowProject(loaded.text);
      const imported = api.importProject(parsed);
      if (!imported.ok) {
        io.stderr(imported.error);
        return CLI_EXIT_CODES.usage;
      }
      const report = lintLayout(imported.project);
      if (format === 'text') {
        writeOutput(formatLintReportText(report), flags.out, io);
      } else {
        emitJson(io, { ...report, fileHash: loaded.fileHash, documentRevision: imported.documentRevision }, flags.out);
      }
      return lintExitCode(report, failOn);
    } catch (error) {
      io.stderr(`lint 失败: ${errorMessage(error)}`);
      return CLI_EXIT_CODES.usage;
    }
  }

  if (command === 'apply-ops') {
    const inPath = inputPath;
    const opsPath = stringFlag(flags.ops);
    if (!inPath) {
      io.stderr('apply-ops 需要提供 --in <project.flow.json>');
      return CLI_EXIT_CODES.usage;
    }
    if (!opsPath) {
      io.stderr('apply-ops 需要提供 --ops <ops.json|->');
      return CLI_EXIT_CODES.usage;
    }
    const expectedHash = normalizeHash(flags['expected-hash']);
    const lockTimeoutMs = numberFlag(flags['lock-timeout']);
    try {
      const loaded = loadDocument(io, inPath);
      if (expectedHash !== undefined && expectedHash !== loaded.fileHash) {
        emitJson(io, {
          ok: false,
          code: 'HASH_CONFLICT',
          expectedHash,
          previousHash: loaded.fileHash,
          fileHash: loaded.fileHash,
        });
        return CLI_EXIT_CODES.hashConflict;
      }

      const imported = api.importProject(loaded.text);
      if (!imported.ok) {
        io.stderr(imported.error);
        return CLI_EXIT_CODES.usage;
      }

      const opsRaw = opsPath === '-' ? await readStdinFrom(io) : io.readFile(opsPath);
      const operations = parseOperations(opsRaw);
      if (operations.length === 0) {
        io.stderr('apply-ops 的操作列表为空');
        return CLI_EXIT_CODES.usage;
      }

      const applied = api.applyOperations(operations);
      if (!applied.ok) {
        const failedIndex = resolveFailedIndex(api, loaded.text, operations, applied);
        emitJson(io, {
          ok: false,
          code: 'OPERATION_FAILED',
          failedIndex,
          error: applied.error,
          appliedCount: 0,
          fileHash: loaded.fileHash,
          previousHash: loaded.fileHash,
        });
        return CLI_EXIT_CODES.usage;
      }

      const report = flags.lint === true ? lintLayout(applied.project) : undefined;
      const exported = api.exportFlowJson();
      const targetPath = stringFlag(flags.out) ?? inPath;
      const inPlace = path.resolve(targetPath) === path.resolve(inPath);
      // 原地写回时，即使未显式传 --expected-hash，也用读取时的哈希在锁内校验：
      // 读取后若有其它进程提交了修改，这里返回 HASH_CONFLICT 而不是覆盖较新改动。
      const writeExpectedHash = expectedHash ?? (inPlace ? loaded.fileHash : undefined);
      const write = await writeProjectFileAtomic({
        path: targetPath,
        project: exported.project,
        ...(writeExpectedHash !== undefined ? { expectedHash: writeExpectedHash } : {}),
        ...(lockTimeoutMs !== undefined ? { lockTimeoutMs } : {}),
      });
      if (!write.ok) {
        emitJson(io, {
          ok: false,
          code: write.code,
          error: write.error,
          expectedHash: write.expectedHash,
          previousHash: write.previousHash,
          fileHash: readFileHash(inPath),
        });
        if (write.code === 'HASH_CONFLICT') return CLI_EXIT_CODES.hashConflict;
        if (write.code === 'LOCK_TIMEOUT') return CLI_EXIT_CODES.lockTimeout;
        return CLI_EXIT_CODES.usage;
      }

      emitJson(io, {
        ok: true,
        target: write.path,
        inPlace,
        hashGuarded: writeExpectedHash !== undefined,
        documentRevision: applied.documentRevision,
        appliedCount: operations.length,
        previousHash: write.previousHash,
        fileHash: write.fileHash,
        counts: {
          nodes: exported.project.graph.nodes.length,
          edges: exported.project.graph.edges.length,
        },
        ...(report ? { lint: report } : {}),
      });
      return CLI_EXIT_CODES.ok;
    } catch (error) {
      io.stderr(`apply-ops 失败: ${errorMessage(error)}`);
      return CLI_EXIT_CODES.usage;
    }
  }

  if (command === 'render-png') {
    const outPath = stringFlag(flags.out);
    if (!outPath) {
      io.stderr('render-png 需要提供 --out <preview.png>');
      return CLI_EXIT_CODES.usage;
    }
    if (presetId) {
      const loaded = api.loadPreset(presetId);
      if (!loaded.ok) {
        io.stderr(loaded.error);
        return CLI_EXIT_CODES.usage;
      }
    } else if (inputPath) {
      const imported = api.importProject(io.readFile(inputPath));
      if (!imported.ok) {
        io.stderr(imported.error);
        return CLI_EXIT_CODES.usage;
      }
    } else {
      io.stderr('render-png 需要提供 --in <project.flow.json> 或 --preset <presetId>');
      return CLI_EXIT_CODES.usage;
    }

    await refreshPipelineEvaluation();
    const svg = api.exportSvg().svg;

    let pngModule: typeof import('../src/core/agent/pngExporter');
    try {
      pngModule = await import('../src/core/agent/pngExporter');
    } catch (error) {
      io.stderr(`无法加载 PNG 导出器（@resvg/resvg-js 是否已安装？）: ${errorMessage(error)}`);
      return CLI_EXIT_CODES.usage;
    }

    try {
      const result = pngModule.renderSvgToPng({
        svg,
        scale: numberFlag(flags.scale),
        background: stringFlag(flags.bg) ?? 'transparent',
        fontFiles: splitListFlag(flags['font-file']),
        fontDirs: splitListFlag(flags['font-dir']),
        maxPixels: numberFlag(flags['max-pixels']),
        loadSystemFonts: flags['no-system-fonts'] !== true,
        detectSystemFonts: flags['no-system-fonts'] !== true,
        allowLocalImageFiles: flags['allow-local-images'] === true,
      });
      const write = await writeBinaryFileAtomic({ path: outPath, bytes: result.png });
      if (!write.ok) {
        emitJson(io, { ok: false, code: write.code, error: write.error });
        return CLI_EXIT_CODES.usage;
      }
      emitJson(io, {
        ok: true,
        out: write.path,
        width: result.width,
        height: result.height,
        scale: result.scale,
        byteLength: result.byteLength,
        fileHash: write.fileHash,
        background: result.background,
        fonts: {
          files: result.fonts.files,
          systemFonts: result.fonts.systemFonts,
          cjkAvailable: result.fonts.cjkAvailable,
        },
        diagnostics: result.diagnostics,
      });
      return CLI_EXIT_CODES.ok;
    } catch (error) {
      if (error instanceof pngModule.PngRenderError) {
        emitJson(io, { ok: false, code: error.code, error: error.message, detail: error.detail });
        return error.code === 'PIXEL_LIMIT_EXCEEDED'
          ? CLI_EXIT_CODES.pixelLimit
          : CLI_EXIT_CODES.usage;
      }
      io.stderr(`render-png 失败: ${errorMessage(error)}`);
      return CLI_EXIT_CODES.usage;
    }
  }

  if (command === 'render-svg' || command === 'export-py') {
    if (presetId) {
      const loaded = api.loadPreset(presetId);
      if (!loaded.ok) {
        io.stderr(loaded.error);
        return CLI_EXIT_CODES.usage;
      }
    } else if (inputPath) {
      const imported = api.importProject(io.readFile(inputPath));
      if (!imported.ok) {
        io.stderr(imported.error);
        return CLI_EXIT_CODES.usage;
      }
    } else {
      io.stderr(`${command} 需要提供 --in <project.flow.json> 或 --preset <presetId>`);
      return CLI_EXIT_CODES.usage;
    }

    await refreshPipelineEvaluation();

    if (command === 'render-svg') {
      const svgResult = api.exportSvg();
      writeOutput(svgResult.svg, flags.out, io);
      return CLI_EXIT_CODES.ok;
    }

    const codeResult = await api.exportCode();
    if (!codeResult.ok) {
      io.stderr(codeResult.error);
      return CLI_EXIT_CODES.usage;
    }
    writeOutput(codeResult.code, flags.out, io);
    return CLI_EXIT_CODES.ok;
  }

  io.stderr(`未知命令: ${command}\n\n${usageText()}`);
  return CLI_EXIT_CODES.usage;
}

/**
 * 无状态 CLI 入口：不再通过 `process.argv` 与 `import.meta.url` 比较来猜测是否被直接执行。
 * 打包产物、`node_modules/.bin` 符号链接与 `vite-node` 开发模式都由薄入口无条件调用本函数。
 */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  return runAgentCli(argv);
}
