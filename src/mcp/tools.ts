import { Buffer } from 'node:buffer';
import { createAgentApi } from '../core/agent/agentApi';
import { lintLayout } from '../core/agent/layoutLinter';
import { PngRenderError, renderSvgToPng, sha256Hex } from '../core/agent/pngExporter';
import type { LayoutLintOptions, LayoutLintReport } from '../core/agent/layoutLinter';
import {
  WorkspaceFsError,
  loadProjectFileWithHash,
  readWorkspaceBridgeConfig,
  resolveSafeWorkspacePath,
  writeBinaryFileAtomic,
  writeProjectFileAtomic,
} from '../core/agent/workspaceFs';
import type { AtomicWriteFailure, WorkspaceBridgeConfig, WorkspaceFsErrorCode } from '../core/agent/workspaceFs';
import { runExtensionPipeline } from '../core/engine/pipeline';
import { headlessDeepLearningExtension } from '../../scripts/agent-cli';
import { extensionRegistry } from '../core/registry';
import { createFlowStore } from '../core/store';
import type { FlowStoreApi } from '../core/store';
import { serializeFlowProject } from '../core/store/persistence';
import type { FlowProjectFile } from '../core/types/project';
import type { AgentAutoFixResult, NodeGraphAgentApi, DiagramSpec, AgentOperation } from '../core/agent/types';
import { DEFAULT_AUTO_FIX_ITERATIONS, MAX_AUTO_FIX_ITERATIONS } from '../core/agent/autoFixLayout';
import type { AutoFixLayoutOptions } from '../core/agent/autoFixLayout';
import type { LayoutScoreOptions, LayoutScoreProfile, LayoutScoreWeights } from '../core/agent/layoutScore';
import { z } from 'zod';
import { callBridge, listBridgeSessions, normalizeBridgeConfig } from './bridgeClient';
import type { BridgeConfig } from './bridgeClient';
import type { McpBusinessError, McpToolContext, McpToolName, McpToolOutcome } from './types';
import { mcpError, mcpSuccess } from './types';

/** Thrown when the JSON arguments do not match a tool schema; the server turns it into -32602. */
export class McpInvalidArgumentsError extends Error {
  readonly issues: string[];

  constructor(toolName: string, issues: string[]) {
    super(`参数不合法（${toolName}）: ${issues.join('; ')}`);
    this.name = 'McpInvalidArgumentsError';
    this.issues = issues;
  }
}

export interface McpToolDefinition {
  name: McpToolName;
  title: string;
  description: string;
  /** JSON Schema advertised through `tools/list`. */
  inputSchema: Record<string, unknown>;
  run: (rawArguments: unknown, ctx: McpToolContext) => Promise<McpToolOutcome>;
}

const MODE_SCHEMA = z.enum(['file', 'browser']).default('file').describe(
  "'file' 读写工作区内的 .flow.json；'browser' 转发给正在运行的 Vite 开发页标签。",
);

const BROWSER_TARGET_SCHEMA = {
  sessionId: z.string().min(1).optional().describe('浏览器模式目标标签页；多个就绪标签页时必须显式指定。'),
  expectedRevision: z.number().int().nonnegative().optional().describe('浏览器模式下的乐观锁版本号。'),
  requestId: z.string().min(1).optional().describe('浏览器模式下的幂等请求 id，重试不会重复执行。'),
} as const;

const SUMMARY_LIMITS = {
  pngMaxPixels: 16_777_216,
} as const;

function fail(
  code: McpBusinessError['code'],
  message: string,
  options: { retryable?: boolean; details?: Record<string, unknown> } = {},
): McpBusinessError {
  return mcpError(code, message, options);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

let headlessExtensionsRegistered = false;

/**
 * Registers the headless deep-learning definitions exactly once per process.
 * Shared registries stay read-only afterwards: no tool call registers or unregisters.
 */
export function registerHeadlessExtensionsOnce(): void {
  if (headlessExtensionsRegistered) return;
  headlessExtensionsRegistered = true;
  const store = createFlowStore({ isolated: true });
  store.getState().registerExtension(headlessDeepLearningExtension);
}

/** One isolated store + Agent SDK instance per tool call: no state leaks between calls. */
interface WorkspaceSession {
  store: FlowStoreApi;
  api: NodeGraphAgentApi;
}

function createWorkspaceSession(project?: FlowProjectFile): WorkspaceSession | McpBusinessError {
  const store = createFlowStore({ isolated: true });
  const api = createAgentApi({ store, isolated: true });
  if (project) {
    const imported = store.getState().importProject(project);
    if (!imported.ok) {
      return fail('INVALID_PROJECT', `无法载入项目：${imported.error}`, { retryable: false });
    }
  }
  return { store, api };
}

function isBusinessError(value: unknown): value is McpBusinessError {
  return typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false;
}

function countIssues(report: LayoutLintReport | undefined): Record<string, number> | undefined {
  if (!report) return undefined;
  return {
    warnings: report.warningCount,
    errors: report.errorCount,
    total: report.issueCount,
  };
}
const pointSchema = z.object({ x: z.number(), y: z.number() });

const portSchema = z.looseObject({
  id: z.string(),
  label: z.string().optional(),
  dataType: z.string().optional(),
  required: z.boolean().optional(),
  position: z.enum(['left', 'right', 'top', 'bottom']).optional(),
  offset: z.number().optional(),
});

const noteInputSchema = z.union([
  z.string(),
  z.looseObject({
    content: z.string(),
    author: z.string().optional(),
    exportAsCodeComment: z.boolean().optional(),
  }),
]);

const diagramNodeSchema = z.looseObject({
  id: z.string().optional(),
  type: z.string().describe('节点类型，例如 core.shape.rect 或 dl.conv2d；先用 get_capabilities 查。'),
  title: z.string().optional(),
  position: pointSchema.optional().describe('省略时由 autoLayout 或默认布局决定。'),
  width: z.number().optional(),
  height: z.number().optional(),
  rotation: z.number().optional().describe('顺时针角度，0-360。'),
  customProps: z.looseObject({}).optional(),
  inputs: z.array(portSchema).optional(),
  outputs: z.array(portSchema).optional(),
  style: z.looseObject({}).optional(),
  note: noteInputSchema.optional(),
});

const diagramEdgeSchema = z.looseObject({
  id: z.string().optional(),
  source: z.string(),
  target: z.string(),
  sourceHandle: z.string().nullable().optional(),
  targetHandle: z.string().nullable().optional(),
  label: z.string().optional(),
  pathStyle: z.enum(['bezier', 'straight', 'step', 'smoothstep']).optional(),
  arrowStyle: z.enum(['end', 'none', 'start', 'both']).optional(),
  dashed: z.boolean().optional(),
  strokeColor: z.string().optional(),
  strokeWidth: z.number().optional(),
  note: noteInputSchema.optional(),
});

const diagramStickySchema = z.looseObject({
  id: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  content: z.string(),
  color: z.string().optional(),
  rotation: z.number().optional(),
  author: z.string().optional(),
});

const diagramGroupSchema = z.looseObject({
  id: z.string().optional(),
  title: z.string(),
  description: z.string().optional(),
  color: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  collapsed: z.boolean().optional(),
  memberNodeIds: z.array(z.string()).optional(),
  memberStickyIds: z.array(z.string()).optional(),
  note: noteInputSchema.optional(),
});

const autoLayoutSchema = z.union([
  z.boolean(),
  z.looseObject({
    direction: z.enum(['TB', 'BT', 'LR', 'RL']).optional(),
    rankSep: z.number().optional(),
    nodeSep: z.number().optional(),
    marginX: z.number().optional(),
    marginY: z.number().optional(),
  }),
]);

const diagramSpecSchema = z.looseObject({
  name: z.string().optional(),
  description: z.string().optional(),
  replaceExisting: z.boolean().optional().describe('默认 true，会清空当前文档后再画。'),
  enabledExtensions: z.array(z.string()).optional(),
  autoLayout: autoLayoutSchema.optional(),
  nodes: z.array(diagramNodeSchema),
  edges: z.array(diagramEdgeSchema).optional(),
  stickyNotes: z.array(diagramStickySchema).optional(),
  groups: z.array(diagramGroupSchema).optional(),
});

/**
 * Operations stay structurally loose on purpose: the store validates each op and
 * reports `failedIndex` for the offending entry, which is more useful than a
 * 20-branch discriminated union in the JSON Schema.
 */
const agentOperationSchema = z.looseObject({
  op: z.string().describe('操作名，例如 addNode / updateNode / addEdge / updateNodeData / autoLayout。'),
});

const lintCodesSchema = z.array(z.enum([
  'NODE_OVERLAP',
  'TEXT_OVERFLOW',
  'EDGE_THROUGH_NODE',
  'EDGE_LABEL_OVERLAP',
  'GROUP_MEMBER_OUTSIDE',
  'PORT_CROWDING',
  'ISOLATED_NODE',
]));

const lintOptionsSchema = z.looseObject({
  codes: lintCodesSchema.optional().describe('只跑指定诊断码，默认全部 7 类。'),
  maxIssues: z.number().int().positive().optional(),
  ignoreIsolated: z.boolean().optional().describe('关闭孤立节点诊断。'),
  overlapTolerancePx: z.number().nonnegative().optional(),
  overlapSeparationPx: z.number().nonnegative().optional(),
  portMinSpacingPx: z.number().nonnegative().optional(),
  edgeSampleSpacingPx: z.number().positive().optional(),
  textOverflowTolerance: z.number().nonnegative().optional(),
});

const getCapabilitiesInput = z.object({
  mode: MODE_SCHEMA,
  detail: z.enum(['compact', 'full']).default('compact'),
  group: z.string().min(1).optional().describe('只返回该节点分组，例如 卷积与池化。'),
  extension: z.string().min(1).optional().describe('只返回该扩展贡献的节点与预设。'),
  ...BROWSER_TARGET_SCHEMA,
});

/** Profile names mirror `LayoutScoreProfile`; the tuple keeps `z.enum` literal-typed. */
const SCORE_PROFILES = ['default', 'architecture', 'flowchart', 'er', 'deep-learning'] as const satisfies readonly LayoutScoreProfile[];

const scoreProfileSchema = z.enum(SCORE_PROFILES).optional().describe(
  'default / architecture / flowchart / er / deep-learning，默认 default。',
);

const scoreWeightsSchema = z.record(z.string(), z.number()).optional().describe(
  '覆盖单项扣分权重（键为扣分项名，值必须是非负有限数）；非法权重返回参数错误。',
);

const buildDiagramInput = z.object({
  mode: MODE_SCHEMA,
  spec: diagramSpecSchema.optional().describe('声明式图 spec；与 presetId 严格二选一。'),
  presetId: z.string().min(1).optional().describe(
    '预设 id（先用 get_capabilities 看 corePresets / 扩展 presets）；与 spec 严格二选一。',
  ),
  outPath: z.string().min(1).optional().describe('file 模式下写出的 .flow.json 路径（相对工作区）；已存在时需 overwrite。'),
  overwrite: z.boolean().default(false).describe('显式覆盖已有 outPath；必须同时提供 expectedHash。'),
  expectedHash: z.string().regex(/^[0-9a-f]{64}$/).optional().describe('覆盖前该文件的 SHA-256，用于防止覆盖他人改动。'),
  includeLayoutWarnings: z.boolean().default(false).describe('勾选后附带布局体检计数。'),
  ...BROWSER_TARGET_SCHEMA,
}).refine((value) => (value.spec === undefined) !== (value.presetId === undefined), {
  message: 'spec 与 presetId 必须严格二选一：同时提供或同时缺失都不合法。',
  path: ['spec'],
});

/** Strict: an unknown key (e.g. the stale `options.profile`) fails with -32602 instead of no-op. */
const scoreLayoutInput = z.strictObject({
  mode: MODE_SCHEMA,
  path: z.string().min(1).optional().describe('file 模式下的 .flow.json 路径（相对工作区）。'),
  profile: scoreProfileSchema,
  weights: scoreWeightsSchema,
  includeDiagnostics: z.boolean().default(true).describe(
    '默认 true 返回完整扣分明细（metrics / penalties / weights）；false 只回评分、等级、profile 与诊断计数。',
  ),
  ...BROWSER_TARGET_SCHEMA,
});

const autoFixLayoutInput = z.strictObject({
  mode: MODE_SCHEMA,
  path: z.string().min(1).optional().describe('file 模式下的输入 .flow.json 路径（相对工作区）。'),
  dryRun: z.boolean().default(true).describe('默认 true 只预演；写回必须显式传 false。'),
  outPath: z.string().min(1).optional().describe('file 模式下的写出路径，默认原地覆盖输入文件。'),
  expectedHash: z.string().regex(/^[0-9a-f]{64}$/).optional().describe('输入快照的 SHA-256，失配返回 HASH_CONFLICT 且不写入。'),
  maxIterations: z.number().int().min(1).optional().describe(
    `最多接受的修复步数（默认 ${DEFAULT_AUTO_FIX_ITERATIONS}，上限 ${MAX_AUTO_FIX_ITERATIONS}，超出按上限处理）。`,
  ),
  maxDisplacementPx: z.number().positive().optional().describe('单次修复允许的最大位移（px），默认 240。'),
  overlapSeparationPx: z.number().nonnegative().optional().describe('重叠分离间距（px），默认 24。'),
  allowResize: z.boolean().optional().describe('允许调整节点尺寸修复文本溢出，默认 true；false 时跳过并在 skippedReasons 记录 SCOPE_LIMIT。'),
  allowPortReorientation: z.boolean().optional().describe('允许重排端口消除端口拥挤，默认 true。'),
  allowGroupExpansion: z.boolean().optional().describe('允许扩大分组框包住成员，默认 true。'),
  lockedNodeIds: z.array(z.string().min(1)).optional().describe('锁定节点：禁止移动、缩放与改端口。'),
  lockedGroupIds: z.array(z.string().min(1)).optional().describe('锁定分组：分组框与其显式成员都不动。'),
  profile: scoreProfileSchema,
  weights: scoreWeightsSchema,
  includeOperations: z.boolean().default(false).describe('回包附带完整 operations 列表（默认只给操作数）。'),
  includeDiagnostics: z.boolean().default(false).describe('回包附带完整 lint 报告与评分明细。'),
  ...BROWSER_TARGET_SCHEMA,
});

const inspectGraphInput = z.object({
  mode: MODE_SCHEMA,
  path: z.string().min(1).optional().describe('file 模式下的 .flow.json 路径（相对工作区）。'),
  detail: z.enum(['compact', 'normal', 'full']).default('compact'),
  nodeIds: z.array(z.string().min(1)).optional().describe('只返回这些节点及其关联边，counts 仍为全图。'),
  ...BROWSER_TARGET_SCHEMA,
});

const applyOperationsInput = z.object({
  mode: MODE_SCHEMA,
  path: z.string().min(1).optional().describe('file 模式下的输入 .flow.json 路径（相对工作区）。'),
  operations: z.array(agentOperationSchema),
  expectedHash: z.string().regex(/^[0-9a-f]{64}$/).optional().describe('输入文件当前的 SHA-256；失配返回 HASH_CONFLICT 且不写入。'),
  outPath: z.string().min(1).optional().describe('写出路径，默认原地覆盖输入文件。'),
  includeLayoutWarnings: z.boolean().default(false),
  ...BROWSER_TARGET_SCHEMA,
});

const lintLayoutInput = z.object({
  mode: MODE_SCHEMA,
  path: z.string().min(1).optional().describe('file 模式下的 .flow.json 路径；浏览器模式忽略。'),
  options: lintOptionsSchema.optional(),
  ...BROWSER_TARGET_SCHEMA,
});

const exportArtifactInput = z.object({
  mode: MODE_SCHEMA,
  path: z.string().min(1).optional().describe('file 模式下的输入 .flow.json 路径。'),
  format: z.enum(['svg', 'png', 'flow-json', 'pytorch', 'png-3d']),
  outPath: z.string().min(1).optional().describe('写出路径；png-3d 仅在浏览器模式下可用。'),
  scale: z.number().positive().max(8).default(2).describe('PNG 缩放倍率，默认 2。'),
  background: z.string().default('transparent').describe("'transparent' 或 CSS 颜色，例如 #f8fafc。"),
  returnImage: z.boolean().default(false).describe('true 时额外返回 MCP image 内容块（仅 PNG）。'),
  overwrite: z.boolean().default(false).describe('导出产物默认不覆盖已有文件；确认覆盖时置 true。'),
  fontFile: z.string().min(1).optional().describe('PNG 中文字体文件（相对工作区或绝对路径，必须在工作区内）。'),
  ...BROWSER_TARGET_SCHEMA,
});

const validateFileInput = z.object({
  mode: MODE_SCHEMA,
  path: z.string().min(1).describe('待校验的 .flow.json 路径（相对工作区）。'),
});

const listBrowserSessionsInput = z.object({});
/** Maps a shared workspace-layer error code onto an MCP business error. */
function mapFsCode(
  code: WorkspaceFsErrorCode,
  message: string,
  details?: Record<string, unknown>,
): McpBusinessError {
  switch (code) {
    case 'PATH_OUTSIDE_WORKSPACE':
      return fail('PATH_OUTSIDE_WORKSPACE', message, { retryable: false, details });
    case 'INVALID_PATH':
      return fail('INVALID_ARGUMENT', message, { retryable: false, details });
    case 'READ_FAILED':
      return fail(/ENOENT|no such file/i.test(message) ? 'FILE_NOT_FOUND' : 'IO_ERROR', message, {
        retryable: false,
        details,
      });
    case 'INVALID_PROJECT':
      return fail('INVALID_PROJECT', message, { retryable: false, details });
    case 'FILE_EXISTS':
      return fail('FILE_EXISTS', `${message}；如需覆盖请显式传 overwrite=true（项目文件还需 expectedHash）。`, {
        retryable: false,
        details,
      });
    case 'HASH_CONFLICT':
      return fail('HASH_CONFLICT', message, { retryable: true, details });
    case 'LOCK_TIMEOUT':
      return fail('IO_ERROR', message, { retryable: true, details });
    case 'BRIDGE_CONFIG_MISSING':
      return fail('BRIDGE_UNAVAILABLE', message, { retryable: true, details });
    case 'BRIDGE_CONFIG_INVALID':
    case 'BRIDGE_NOT_LOOPBACK':
      return fail('BRIDGE_UNAVAILABLE', message, { retryable: false, details });
    default:
      return fail('IO_ERROR', message, { retryable: false, details });
  }
}

/** Same mapping for the throwing half of the workspace layer. */
function mapWorkspaceError(error: unknown): McpBusinessError {
  if (error instanceof WorkspaceFsError) return mapFsCode(error.code, error.message, error.details);
  return fail('IO_ERROR', errorMessage(error), { retryable: false });
}

/** Maps Agent SDK error codes onto MCP business codes. */
function mapAgentErrorCode(code: string): McpBusinessError['code'] {
  switch (code) {
    case 'INVALID_PAYLOAD':
      return 'INVALID_ARGUMENT';
    case 'REVISION_CONFLICT':
      return 'REVISION_CONFLICT';
    case 'TRANSACTION_IN_PROGRESS':
      return 'TRANSACTION_IN_PROGRESS';
    case 'VALIDATION_ERROR':
      return 'VALIDATION_ERROR';
    case 'NO_READY_SESSION':
      return 'NO_READY_SESSION';
    case 'AMBIGUOUS_SESSION':
      return 'AMBIGUOUS_SESSION';
    case 'SESSION_NOT_FOUND':
      return 'SESSION_NOT_FOUND';
    case 'UNAUTHORIZED':
      return 'BRIDGE_UNAUTHORIZED';
    case 'VIEWPORT_3D_UNAVAILABLE':
      return 'VIEWPORT_3D_UNAVAILABLE';
    case 'EXTENSION_UNAVAILABLE':
      return 'UNSUPPORTED_OPERATION';
    default:
      return 'INTERNAL_ERROR';
  }
}

function mapAtomicFailure(result: AtomicWriteFailure): McpBusinessError {
  const details: Record<string, unknown> = {
    ...(result.expectedHash ? { expectedHash: result.expectedHash } : {}),
    ...(result.previousHash ? { currentHash: result.previousHash } : {}),
  };
  switch (result.code) {
    case 'HASH_CONFLICT':
      return fail('HASH_CONFLICT', result.error, { retryable: true, details });
    case 'FILE_EXISTS':
      return fail('FILE_EXISTS', `${result.error}；如需覆盖请显式传 overwrite=true（项目文件还需 expectedHash）。`, {
        retryable: false,
        details,
      });
    case 'PATH_OUTSIDE_WORKSPACE':
      return fail('PATH_OUTSIDE_WORKSPACE', result.error, { retryable: false, details });
    case 'LOCK_TIMEOUT':
      return fail('IO_ERROR', result.error, { retryable: true, details });
    default:
      return fail('IO_ERROR', result.error, { retryable: false, details });
  }
}

function countDocuments(project: FlowProjectFile): Record<string, number> {
  return {
    nodes: project.graph.nodes.length,
    edges: project.graph.edges.length,
    stickyNotes: project.annotations.stickyNotes.length,
    groups: project.annotations.groups.length,
    itemNotes: Object.keys(project.annotations.itemNotes).length,
  };
}

/**
 * Whitelists what a browser-mode mutation may return. The Bridge's raw payload carries the
 * whole project (including any Base64 image node data), which must never enter the context.
 */
function summarizeBrowserMutation(
  kind: 'diagram' | 'operations',
  sessionId: string | undefined,
  body: Record<string, unknown>,
): Record<string, unknown> {
  const project = body.project as FlowProjectFile | undefined;
  const documentRevision = typeof body.documentRevision === 'number' ? body.documentRevision : undefined;
  const layoutLint = body.layoutLint as LayoutLintReport | undefined;
  const summary: Record<string, unknown> = {
    ok: true,
    mode: 'browser',
    ...(sessionId ? { sessionId } : {}),
    ...(documentRevision !== undefined ? { documentRevision } : {}),
  };
  if (kind === 'diagram') {
    if (Array.isArray(body.createdNodeIds)) summary.createdNodeIds = body.createdNodeIds;
    if (Array.isArray(body.createdEdgeIds)) summary.createdEdgeIds = body.createdEdgeIds;
  } else if (typeof body.appliedCount === 'number') {
    summary.appliedCount = body.appliedCount;
  }
  if (project) summary.counts = countDocuments(project);
  if (layoutLint) summary.layoutWarnings = countIssues(layoutLint);
  return summary;
}

/**
 * A browser tab answers `/api/agent/score` with `{ ok, documentRevision, score }`.
 * Flatten it to the file-mode shape so `score` is a number in both modes.
 */
function flattenBrowserScore(
  sessionId: string | undefined,
  body: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const score = body.score;
  if (typeof score !== 'object' || score === null) return undefined;
  return {
    ok: true,
    mode: 'browser',
    ...(sessionId ? { sessionId } : {}),
    ...(typeof body.documentRevision === 'number' ? { documentRevision: body.documentRevision } : {}),
    ...(score as Record<string, unknown>),
  };
}

/** Headline-only score payload for `includeDiagnostics: false`. */
function compactScorePayload(score: Record<string, unknown>): Record<string, unknown> {
  const { metrics: _metrics, penalties: _penalties, weights: _weights, ...headline } = score;
  return headline;
}

function roundScore(value: number): number {
  return Math.round(value * 10) / 10;
}

function scoreOptionsFromArgs(args: {
  profile?: LayoutScoreProfile;
  weights?: Record<string, number>;
}): LayoutScoreOptions {
  return {
    ...(args.profile ? { profile: args.profile } : {}),
    ...(args.weights ? { weights: args.weights as Partial<LayoutScoreWeights> } : {}),
  };
}

function autoFixOptionsFromArgs(args: {
  profile?: LayoutScoreProfile;
  weights?: Record<string, number>;
  maxIterations?: number;
  maxDisplacementPx?: number;
  overlapSeparationPx?: number;
  lockedNodeIds?: string[];
  lockedGroupIds?: string[];
  allowResize?: boolean;
  allowPortReorientation?: boolean;
  allowGroupExpansion?: boolean;
}): AutoFixLayoutOptions {
  return {
    ...scoreOptionsFromArgs(args),
    ...(args.maxIterations !== undefined ? { maxIterations: args.maxIterations } : {}),
    ...(args.maxDisplacementPx !== undefined ? { maxDisplacementPx: args.maxDisplacementPx } : {}),
    ...(args.overlapSeparationPx !== undefined ? { overlapSeparationPx: args.overlapSeparationPx } : {}),
    ...(args.lockedNodeIds ? { lockedNodeIds: args.lockedNodeIds } : {}),
    ...(args.lockedGroupIds ? { lockedGroupIds: args.lockedGroupIds } : {}),
    ...(args.allowResize !== undefined ? { allowResize: args.allowResize } : {}),
    ...(args.allowPortReorientation !== undefined
      ? { allowPortReorientation: args.allowPortReorientation }
      : {}),
    ...(args.allowGroupExpansion !== undefined ? { allowGroupExpansion: args.allowGroupExpansion } : {}),
  };
}

/** Compact one-line score summary used in every text block. */
function describeScore(score: { score: number; grade: string; profile: string; lint: { errorCount: number; warningCount: number } }): string {
  return `${roundScore(score.score)} 分（${score.grade}，profile ${score.profile}），错误 ${score.lint.errorCount} / 警告 ${score.lint.warningCount}`;
}

/**
 * Context-lean auto-fix summary. Score/lint deltas are always included; the full operation
 * list and raw diagnostics only when the caller explicitly asks for them.
 */
function summarizeAutoFix(
  result: AgentAutoFixResult,
  options: { includeOperations: boolean; includeDiagnostics: boolean },
): Record<string, unknown> {
  const plan = result.plan;
  const summary: Record<string, unknown> = {
    ok: true,
    dryRun: result.dryRun,
    changed: result.changed,
    applied: result.applied,
    score: {
      before: roundScore(plan.beforeScore.score),
      after: roundScore(plan.afterScore.score),
      delta: roundScore(plan.afterScore.score - plan.beforeScore.score),
      beforeGrade: plan.beforeScore.grade,
      afterGrade: plan.afterScore.grade,
      profile: plan.afterScore.profile,
      rulesVersion: plan.afterScore.rulesVersion,
    },
    lint: {
      before: countIssues(plan.beforeLint),
      after: countIssues(plan.afterLint),
    },
    iterations: plan.iterations,
    converged: plan.converged,
    stopReason: plan.stopReason,
    operationCount: plan.operations.length,
    skippedReasons: plan.skippedReasons,
    ...(plan.lockedNodeIds.length > 0 ? { lockedNodeIds: plan.lockedNodeIds } : {}),
    ...(plan.lockedGroupIds.length > 0 ? { lockedGroupIds: plan.lockedGroupIds } : {}),
  };
  if (options.includeOperations) summary.operations = plan.operations;
  if (options.includeDiagnostics) {
    summary.beforeScore = plan.beforeScore;
    summary.afterScore = plan.afterScore;
    summary.beforeLint = plan.beforeLint;
    summary.afterLint = plan.afterLint;
  }
  return summary;
}

function describeAutoFix(result: AgentAutoFixResult, target?: string): string {
  const plan = result.plan;
  const before = `${roundScore(plan.beforeScore.score)} → ${roundScore(plan.afterScore.score)}`;
  if (!result.changed) {
    return `布局无需修复（stopReason: ${plan.stopReason}），当前 ${before.split(' → ')[1]} 分，未改动任何内容。`;
  }
  if (result.dryRun) {
    return `自动修复预演：${before} 分（${plan.beforeScore.grade}→${plan.afterScore.grade}），${plan.operations.length} 个操作，停止原因 ${plan.stopReason}；未写盘。`;
  }
  return `已自动修复${target ? ` ${target}` : ''}：${before} 分（${plan.beforeScore.grade}→${plan.afterScore.grade}），${plan.operations.length} 个操作，停止原因 ${plan.stopReason}。`;
}

/** Browser preset loads return the whole project; only counts may leave the tool. */
function summarizeBrowserPreset(
  sessionId: string | undefined,
  presetId: string,
  body: Record<string, unknown>,
): Record<string, unknown> {
  const project = body.project as FlowProjectFile | undefined;
  return {
    ok: true,
    mode: 'browser',
    presetId,
    ...(sessionId ? { sessionId } : {}),
    ...(typeof body.documentRevision === 'number' ? { documentRevision: body.documentRevision } : {}),
    ...(typeof body.source === 'string' ? { source: body.source } : {}),
    ...(project ? { counts: countDocuments(project) } : {}),
  };
}

function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, { io: 'input', target: 'draft-7' }) as Record<string, unknown>;
}

/** Resolves a path for reading; escapes and symlink tricks come back as business errors. */
async function resolveReadPath(
  ctx: McpToolContext,
  target: string,
): Promise<{ ok: true; path: string } | McpBusinessError> {
  const resolved = resolveSafeWorkspacePath(ctx.workspaceRoot, target);
  if (!resolved.ok) return mapFsCode(resolved.code, resolved.error);
  return { ok: true, path: resolved.path };
}

/** Loads a project file (single raw-bytes read + SHA-256) as a business error on failure. */
async function loadProjectOrFail(
  ctx: McpToolContext,
  target: string,
): Promise<{ ok: true; path: string; project: FlowProjectFile; fileHash: string } | McpBusinessError> {
  const loaded = loadProjectFileWithHash(target, { workspaceRoot: ctx.workspaceRoot });
  if (!loaded.ok) return mapFsCode(loaded.code, loaded.error);
  return { ok: true, path: loaded.path, project: loaded.project, fileHash: loaded.fileHash };
}

/** Reads the loopback Bridge discovery file; the token stays in memory only. */
async function requireBridge(
  ctx: McpToolContext,
): Promise<{ ok: true; config: BridgeConfig } | McpBusinessError> {
  let config: WorkspaceBridgeConfig;
  try {
    config = readWorkspaceBridgeConfig(ctx.bridgeConfigPath, { workspaceRoot: ctx.workspaceRoot });
  } catch (error) {
    return mapWorkspaceError(error);
  }
  const normalized = normalizeBridgeConfig(config);
  if (isBusinessError(normalized)) return normalized;
  return { ok: true, config: normalized };
}

function buildBrowserQuery(args: { sessionId?: string; requestId?: string; expectedRevision?: number }): URLSearchParams {
  const search = new URLSearchParams();
  if (args.sessionId) search.set('sessionId', args.sessionId);
  if (args.requestId) search.set('requestId', args.requestId);
  if (args.expectedRevision !== undefined) search.set('expectedRevision', String(args.expectedRevision));
  return search;
}

function browserBody(args: { sessionId?: string; requestId?: string; expectedRevision?: number }): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (args.sessionId) body.sessionId = args.sessionId;
  if (args.requestId) body.requestId = args.requestId;
  if (args.expectedRevision !== undefined) body.expectedRevision = args.expectedRevision;
  return body;
}

function writeTextPayload(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'utf8'));
}

function decodePngDataUrl(dataUrl: string): Uint8Array | null {
  const marker = 'base64,';
  const index = dataUrl.indexOf(marker);
  if (index === -1) return null;
  try {
    return new Uint8Array(Buffer.from(dataUrl.slice(index + marker.length), 'base64'));
  } catch {
    return null;
  }
}

function mapPngError(error: unknown): McpBusinessError {
  if (error instanceof PngRenderError) {
    const code = error.code === 'EMPTY_SVG' ? 'INVALID_PROJECT' : 'PNG_RENDER_FAILED';
    return fail(code, error.message, { retryable: false, details: { pngCode: error.code, ...(error.detail ?? {}) } });
  }
  return fail('PNG_RENDER_FAILED', errorMessage(error), { retryable: false });
}

function mapEvaluationError(error: { code: string; message: string; nodeId?: string; edgeId?: string; extensionId?: string }): Record<string, unknown> {
  return {
    code: error.code,
    message: error.message,
    ...(error.nodeId ? { nodeId: error.nodeId } : {}),
    ...(error.edgeId ? { edgeId: error.edgeId } : {}),
    ...(error.extensionId ? { extensionId: error.extensionId } : {}),
  };
}

async function runGetCapabilities(
  args: z.output<typeof getCapabilitiesInput>,
  ctx: McpToolContext,
): Promise<McpToolOutcome> {
  if (args.mode === 'browser') {
    const bridge = await requireBridge(ctx);
    if (isBusinessError(bridge)) return bridge;
    const search = buildBrowserQuery(args);
    search.set('detail', args.detail);
    if (args.group) search.set('group', args.group);
    if (args.extension) search.set('extension', args.extension);
    const result = await callBridge(ctx, bridge.config, `/api/agent/capabilities?${search.toString()}`);
    if (!result.ok) return result;
    return mcpSuccess(`已从浏览器标签页读取 ${args.detail} 能力清单。`, result.body);
  }
  const session = createWorkspaceSession();
  if (isBusinessError(session)) return session;
  const capabilities = args.detail === 'compact'
    ? session.api.getCapabilities({ detail: 'compact', group: args.group, extension: args.extension })
    : session.api.getCapabilities({ detail: 'full', group: args.group, extension: args.extension });
  return mcpSuccess(
    `${args.detail === 'compact' ? '精简' : '完整'}能力清单：${capabilities.nodeTypes.length} 个节点类型 / ${capabilities.extensions.length} 个扩展。`,
    capabilities as unknown as Record<string, unknown>,
  );
}

async function runListBrowserSessions(
  _args: z.output<typeof listBrowserSessionsInput>,
  ctx: McpToolContext,
): Promise<McpToolOutcome> {
  const bridge = await requireBridge(ctx);
  if (isBusinessError(bridge)) return bridge;
  const listed = await listBridgeSessions(ctx, bridge.config);
  if (!listed.ok) return listed;
  return mcpSuccess(
    `本地 Bridge（${bridge.config.baseUrl}）上有 ${listed.sessions.length} 个标签页会话。`,
    { ok: true, bridge: { baseUrl: bridge.config.baseUrl }, sessions: listed.sessions },
  );
}

async function runBuildDiagram(
  args: z.output<typeof buildDiagramInput>,
  ctx: McpToolContext,
): Promise<McpToolOutcome> {
  if (args.mode === 'browser') {
    const bridge = await requireBridge(ctx);
    if (isBusinessError(bridge)) return bridge;
    if (args.presetId) {
      const presetBody = { ...browserBody(args), presetId: args.presetId };
      const presetResult = await callBridge(ctx, bridge.config, '/api/agent/preset', {
        method: 'POST',
        body: presetBody,
      });
      if (!presetResult.ok) return presetResult;
      const presetSummary = summarizeBrowserPreset(args.sessionId, args.presetId, presetResult.body);
      const presetCounts = presetSummary.counts as Record<string, number> | undefined;
      return mcpSuccess(
        presetCounts
          ? `浏览器标签页已加载预设 ${args.presetId}：${presetCounts.nodes} 个节点 / ${presetCounts.edges} 条连线。`
          : `浏览器标签页已加载预设 ${args.presetId}。`,
        presetSummary,
      );
    }
    const body = {
      ...browserBody(args),
      spec: args.spec,
      includeLayoutWarnings: args.includeLayoutWarnings,
    };
    const result = await callBridge(ctx, bridge.config, '/api/agent/diagram', { method: 'POST', body });
    if (!result.ok) return result;
    const summary = summarizeBrowserMutation('diagram', args.sessionId, result.body);
    const counts = summary.counts as Record<string, number> | undefined;
    return mcpSuccess(
      counts
        ? `浏览器标签页已按 spec 重建图：${counts.nodes} 个节点 / ${counts.edges} 条连线。`
        : '浏览器标签页已按 spec 重建图。',
      summary,
    );
  }
  if (!args.outPath) {
    return fail('INVALID_ARGUMENT', 'file 模式需要 outPath：请指定要写出的 .flow.json 路径（相对工作区）。');
  }
  if (args.overwrite && !args.expectedHash) {
    return fail('INVALID_ARGUMENT', '覆盖已有文件时必须同时提供 expectedHash：先 inspect_graph 读取当前哈希。');
  }
  const session = createWorkspaceSession();
  if (isBusinessError(session)) return session;
  // Exactly one source: a frozen core/extension preset, or an inline spec.
  let project: FlowProjectFile;
  let documentRevision: number;
  let createdNodeIds: string[] | undefined;
  let createdEdgeIds: string[] | undefined;
  let layoutLint: LayoutLintReport | undefined;
  if (args.presetId) {
    const loaded = session.api.loadPreset(args.presetId);
    if (!loaded.ok) {
      return fail(mapAgentErrorCode(loaded.code), loaded.error, {
        details: { agentCode: loaded.code, presetId: args.presetId },
      });
    }
    project = loaded.project;
    documentRevision = loaded.documentRevision;
  } else {
    const built = session.api.buildDiagram(args.spec as DiagramSpec, {
      includeLayoutWarnings: args.includeLayoutWarnings,
    });
    if (!built.ok) {
      return fail(mapAgentErrorCode(built.code), built.error, {
        details: {
          agentCode: built.code,
          ...(built.failedIndex !== undefined ? { failedIndex: built.failedIndex } : {}),
        },
      });
    }
    project = built.project;
    documentRevision = built.documentRevision;
    createdNodeIds = built.createdNodeIds;
    createdEdgeIds = built.createdEdgeIds;
    layoutLint = built.layoutLint;
  }
  const written = await writeProjectFileAtomic({
    path: args.outPath,
    workspaceRoot: ctx.workspaceRoot,
    project: project,
    ...(args.overwrite && args.expectedHash ? { expectedHash: args.expectedHash } : {}),
    createOnly: !args.overwrite,
  });
  if (!written.ok) return mapAtomicFailure(written);
  const counts = countDocuments(project);
  return mcpSuccess(
    `已${args.presetId ? `加载预设 ${args.presetId} 并` : ''}写出 ${args.outPath}：${counts.nodes} 个节点 / ${counts.edges} 条连线，哈希 ${written.fileHash}。`,
    {
      ok: true, mode: 'file', outPath: written.path, fileHash: written.fileHash,
      documentRevision,
      ...(args.presetId ? { presetId: args.presetId } : {}),
      counts,
      ...(createdNodeIds ? { createdNodeIds } : {}),
      ...(createdEdgeIds ? { createdEdgeIds } : {}),
      ...(layoutLint ? { layoutWarnings: countIssues(layoutLint) } : {}),
    },
  );
}

async function runInspectGraph(
  args: z.output<typeof inspectGraphInput>,
  ctx: McpToolContext,
): Promise<McpToolOutcome> {
  if (args.mode === 'browser') {
    const bridge = await requireBridge(ctx);
    if (isBusinessError(bridge)) return bridge;
    const search = buildBrowserQuery(args);
    search.set('detail', args.detail);
    if (args.nodeIds && args.nodeIds.length > 0) search.set('nodeIds', args.nodeIds.join(','));
    const result = await callBridge(ctx, bridge.config, `/api/agent/state?${search.toString()}`);
    if (!result.ok) return result;
    return mcpSuccess(`已读取浏览器标签页的 ${args.detail} 图摘要。`, result.body);
  }
  if (!args.path) {
    return fail('INVALID_ARGUMENT', 'file 模式需要 path：请指定要读取的 .flow.json 路径。');
  }
  const loaded = await loadProjectOrFail(ctx, args.path);
  if (isBusinessError(loaded)) return loaded;
  const session = createWorkspaceSession(loaded.project);
  if (isBusinessError(session)) return session;
  const summary = args.detail === 'compact'
    ? session.api.getGraphSummary({ detail: 'compact', nodeIds: args.nodeIds })
    : args.detail === 'normal'
      ? session.api.getGraphSummary({ detail: 'normal', nodeIds: args.nodeIds })
      : session.api.getGraphSummary({ nodeIds: args.nodeIds });
  const structured = {
    ...(summary as unknown as Record<string, unknown>),
    path: loaded.path,
    fileHash: loaded.fileHash,
  };
  return mcpSuccess(
    `已读取 ${args.path}：${summary.counts.nodes} 个节点 / ${summary.counts.edges} 条连线（${args.detail}）。`,
    structured,
  );
}
interface ArtifactWriteResult {
  ok: true;
  summary: Record<string, unknown>;
}

async function writeArtifactBytes(
  ctx: McpToolContext,
  bytes: Uint8Array,
  options: { outPath?: string; overwrite: boolean },
): Promise<ArtifactWriteResult | McpBusinessError> {
  const sha256 = sha256Hex(bytes);
  const byteLength = bytes.byteLength;
  if (!options.outPath) {
    return { ok: true, summary: { outPath: null, byteLength, sha256 } };
  }
  const written = await writeBinaryFileAtomic({
    path: options.outPath,
    workspaceRoot: ctx.workspaceRoot,
    bytes,
    createOnly: !options.overwrite,
  });
  if (!written.ok) return mapAtomicFailure(written);
  return { ok: true, summary: { outPath: written.path, byteLength, sha256: written.fileHash } };
}

async function runApplyOperations(
  args: z.output<typeof applyOperationsInput>,
  ctx: McpToolContext,
): Promise<McpToolOutcome> {
  if (args.mode === 'browser') {
    const bridge = await requireBridge(ctx);
    if (isBusinessError(bridge)) return bridge;
    const body = {
      ...browserBody(args),
      operations: args.operations,
      includeLayoutWarnings: args.includeLayoutWarnings,
    };
    const result = await callBridge(ctx, bridge.config, '/api/agent/operations', { method: 'POST', body });
    if (!result.ok) return result;
    const summary = summarizeBrowserMutation('operations', args.sessionId, result.body);
    const appliedCount = typeof summary.appliedCount === 'number' ? summary.appliedCount : undefined;
    return mcpSuccess(
      appliedCount !== undefined
        ? `浏览器标签页已应用 ${appliedCount} 个操作。`
        : '浏览器标签页已应用操作。',
      summary,
    );
  }
  if (!args.path) {
    return fail('INVALID_ARGUMENT', 'file 模式需要 path：请指定输入 .flow.json 路径。');
  }
  const loaded = await loadProjectOrFail(ctx, args.path);
  if (isBusinessError(loaded)) return loaded;
  // The caller's expectation must match the snapshot we actually read — in both modes.
  // Without this, saving to a new path would silently accept a stale hash.
  if (args.expectedHash !== undefined && args.expectedHash !== loaded.fileHash) {
    return fail('HASH_CONFLICT', '输入文件的哈希与 expectedHash 不一致，请重新 inspect_graph 后再提交。', {
      retryable: true,
      details: { expectedHash: args.expectedHash, currentHash: loaded.fileHash },
    });
  }
  const session = createWorkspaceSession(loaded.project);
  if (isBusinessError(session)) return session;
  const applied = session.api.applyOperations(args.operations as AgentOperation[], {
    includeLayoutWarnings: args.includeLayoutWarnings,
  });
  if (!applied.ok) {
    return fail(mapAgentErrorCode(applied.code), applied.error, {
      retryable: applied.code === 'REVISION_CONFLICT',
      details: {
        agentCode: applied.code,
        ...(applied.failedIndex !== undefined ? { failedIndex: applied.failedIndex } : {}),
      },
    });
  }
  const inPlace = args.outPath === undefined;
  const outTarget = args.outPath ?? args.path;
  // In-place writes always guard with the snapshot we read: without it two concurrent
  // no-hash writers would both report success while one silently dropped the other's change.
  const guardHash = inPlace ? (args.expectedHash ?? loaded.fileHash) : undefined;
  const written = await writeProjectFileAtomic({
    path: outTarget,
    workspaceRoot: ctx.workspaceRoot,
    project: applied.project,
    ...(guardHash ? { expectedHash: guardHash } : {}),
    createOnly: !inPlace,
  });
  if (!written.ok) return mapAtomicFailure(written);
  const counts = countDocuments(applied.project);
  return mcpSuccess(
    `已${inPlace ? '原地更新' : '写出'} ${outTarget}：应用 ${applied.appliedCount} 个操作，哈希 ${written.fileHash}。`,
    {
      ok: true, mode: 'file', outPath: written.path, inPlace,
      fileHash: written.fileHash,
      previousHash: written.previousHash ?? loaded.fileHash,
      documentRevision: applied.documentRevision,
      appliedCount: applied.appliedCount,
      counts,
      ...(applied.layoutLint ? { layoutWarnings: countIssues(applied.layoutLint) } : {}),
    },
  );
}

async function runLintLayout(
  args: z.output<typeof lintLayoutInput>,
  ctx: McpToolContext,
): Promise<McpToolOutcome> {
  if (args.mode === 'browser') {
    const bridge = await requireBridge(ctx);
    if (isBusinessError(bridge)) return bridge;
    const search = buildBrowserQuery(args);
    const result = await callBridge(ctx, bridge.config, `/api/agent/lint?${search.toString()}`);
    if (!result.ok) return result;
    return mcpSuccess('已从浏览器标签页取得布局体检报告。', result.body);
  }
  if (!args.path) {
    return fail('INVALID_ARGUMENT', 'file 模式需要 path。');
  }
  const loaded = await loadProjectOrFail(ctx, args.path);
  if (isBusinessError(loaded)) return loaded;
  const report = lintLayout(loaded.project, (args.options ?? {}) as LayoutLintOptions);
  return mcpSuccess(
    `布局体检：${report.issueCount} 个问题（错误 ${report.errorCount} / 警告 ${report.warningCount}）。`,
    { ok: true, path: loaded.path, fileHash: loaded.fileHash, ...(report as unknown as Record<string, unknown>) },
  );
}

async function runScoreLayout(
  args: z.output<typeof scoreLayoutInput>,
  ctx: McpToolContext,
): Promise<McpToolOutcome> {
  if (args.mode === 'browser') {
    const bridge = await requireBridge(ctx);
    if (isBusinessError(bridge)) return bridge;
    const search = buildBrowserQuery(args);
    // Scoring config belongs in the query string: the GET dedupe key keeps all of it.
    if (args.profile) search.set('profile', args.profile);
    if (args.weights) search.set('weights', JSON.stringify(args.weights));
    const result = await callBridge(ctx, bridge.config, `/api/agent/score?${search.toString()}`);
    if (!result.ok) return result;
    const score = result.body.score as Parameters<typeof describeScore>[0] | undefined;
    const flattened = flattenBrowserScore(args.sessionId, result.body);
    const structured = flattened && !args.includeDiagnostics
      ? compactScorePayload(flattened)
      : (flattened ?? result.body);
    return mcpSuccess(
      score ? `浏览器标签页评分：${describeScore(score)}。` : '已从浏览器标签页取得评分。',
      structured,
    );
  }
  if (!args.path) {
    return fail('INVALID_ARGUMENT', 'file 模式需要 path：请指定要评分的 .flow.json 路径。');
  }
  const loaded = await loadProjectOrFail(ctx, args.path);
  if (isBusinessError(loaded)) return loaded;
  const session = createWorkspaceSession(loaded.project);
  if (isBusinessError(session)) return session;
  const scored = session.api.scoreLayout(scoreOptionsFromArgs(args));
  if (!scored.ok) {
    return fail(mapAgentErrorCode(scored.code), scored.error, { details: { agentCode: scored.code } });
  }
  const score = scored.score;
  return mcpSuccess(`评分：${describeScore(score)}。`, {
    ok: true,
    mode: 'file',
    path: loaded.path,
    fileHash: loaded.fileHash,
    documentRevision: scored.documentRevision,
    score: score.score,
    grade: score.grade,
    profile: score.profile,
    rulesVersion: score.rulesVersion,
    lint: score.lint,
    ...(args.includeDiagnostics
      ? { metrics: score.metrics, penalties: score.penalties, weights: score.weights }
      : {}),
  });
}

async function runAutoFixLayout(
  args: z.output<typeof autoFixLayoutInput>,
  ctx: McpToolContext,
): Promise<McpToolOutcome> {
  const options = autoFixOptionsFromArgs(args);
  const scope = { includeOperations: args.includeOperations, includeDiagnostics: args.includeDiagnostics };
  if (args.mode === 'browser') {
    const bridge = await requireBridge(ctx);
    if (isBusinessError(bridge)) return bridge;
    const body = { ...browserBody(args), ...options, dryRun: args.dryRun };
    const result = await callBridge(ctx, bridge.config, '/api/agent/auto-fix', { method: 'POST', body });
    if (!result.ok) return result;
    const applied = result.body as unknown as { ok: true; documentRevision: number } & AgentAutoFixResult;
    const summary = {
      ...summarizeAutoFix(applied, scope),
      mode: 'browser',
      ...(args.sessionId ? { sessionId: args.sessionId } : {}),
      documentRevision: applied.documentRevision,
    };
    return mcpSuccess(`浏览器标签页${describeAutoFix(applied)}`, summary);
  }
  if (!args.path) {
    return fail('INVALID_ARGUMENT', 'file 模式需要 path：请指定要修复的 .flow.json 路径。');
  }
  const loaded = await loadProjectOrFail(ctx, args.path);
  if (isBusinessError(loaded)) return loaded;
  if (args.expectedHash !== undefined && args.expectedHash !== loaded.fileHash) {
    return fail('HASH_CONFLICT', '输入文件的哈希与 expectedHash 不一致，请重新 inspect_graph 后再提交。', {
      retryable: true,
      details: { expectedHash: args.expectedHash, currentHash: loaded.fileHash },
    });
  }
  const session = createWorkspaceSession(loaded.project);
  if (isBusinessError(session)) return session;
  const fixed = session.api.autoFixLayout({ ...options, dryRun: args.dryRun });
  if (!fixed.ok) {
    return fail(mapAgentErrorCode(fixed.code), fixed.error, {
      details: {
        agentCode: fixed.code,
        ...(fixed.failedIndex !== undefined ? { failedIndex: fixed.failedIndex } : {}),
      },
    });
  }
  const base = summarizeAutoFix(fixed, scope);
  if (args.dryRun || !fixed.changed) {
    return mcpSuccess(describeAutoFix(fixed), {
      ...base,
      mode: 'file',
      path: loaded.path,
      fileHash: loaded.fileHash,
      documentRevision: fixed.documentRevision,
    });
  }
  const project = fixed.project;
  if (!project) {
    return fail('INTERNAL_ERROR', '自动修复报告已改动但缺少写回的项目快照。', { retryable: false });
  }
  const inPlace = args.outPath === undefined;
  const target = args.outPath ?? args.path;
  // In-place writes are guarded by the snapshot we read; a new path is created only
  // (its hash has nothing to do with the source file), mirroring `apply_operations`.
  const written = await writeProjectFileAtomic({
    path: target,
    workspaceRoot: ctx.workspaceRoot,
    project,
    ...(inPlace ? { expectedHash: args.expectedHash ?? loaded.fileHash } : {}),
    createOnly: !inPlace,
  });
  if (!written.ok) return mapAtomicFailure(written);
  return mcpSuccess(describeAutoFix(fixed, target), {
    ...base,
    mode: 'file',
    outPath: written.path,
    inPlace,
    fileHash: written.fileHash,
    previousHash: written.previousHash ?? loaded.fileHash,
    documentRevision: fixed.documentRevision,
  });
}

const BROWSER_EXPORT_FORMATS: Record<string, string> = {
  svg: 'svg',
  png: 'png-2d',
  'flow-json': 'flow-json',
  pytorch: 'code',
  'png-3d': 'png-3d',
};

const EXPORT_CONTENT_KEYS: Record<string, 'svg' | 'json' | 'code'> = {
  svg: 'svg',
  'flow-json': 'json',
  pytorch: 'code',
};

async function runBrowserExport(
  args: z.output<typeof exportArtifactInput>,
  ctx: McpToolContext,
): Promise<McpToolOutcome> {
  const bridge = await requireBridge(ctx);
  if (isBusinessError(bridge)) return bridge;
  const format = BROWSER_EXPORT_FORMATS[args.format];
  if (!format) {
    return fail('UNSUPPORTED_FORMAT', `浏览器模式不支持导出格式：${args.format}`);
  }
  if ((args.format === 'png' || args.format === 'png-3d') && !args.outPath && !args.returnImage) {
    return fail('INVALID_ARGUMENT', '导出 PNG 需要 outPath 或 returnImage: true（PNG 不会以 Base64 塞进文本）。');
  }
  const body = {
    ...browserBody(args),
    format,
    ...(args.format === 'png' || args.format === 'png-3d' ? { scale: args.scale } : {}),
  };
  const result = await callBridge(ctx, bridge.config, '/api/agent/export', { method: 'POST', body });
  if (!result.ok) return result;

  if (args.format === 'png' || args.format === 'png-3d') {
    const dataUrl = typeof result.body.dataUrl === 'string' ? result.body.dataUrl : '';
    if (!dataUrl) return fail('PNG_RENDER_FAILED', '浏览器标签页未返回 PNG 数据。');
    const bytes = decodePngDataUrl(dataUrl);
    if (!bytes) return fail('PNG_RENDER_FAILED', '浏览器标签页返回的 PNG 数据无法解析。');
    const written = await writeArtifactBytes(ctx, bytes, { outPath: args.outPath, overwrite: args.overwrite });
    if (isBusinessError(written)) return written;
    const markerIndex = dataUrl.indexOf('base64,');
    const base64 = markerIndex === -1 ? '' : dataUrl.slice(markerIndex + 7);
    return mcpSuccess(
      `已从浏览器标签页导出 ${args.format}（${bytes.byteLength} 字节）。`,
      { ok: true, mode: 'browser', format: args.format, ...written.summary },
      args.returnImage && base64.length > 0 ? { data: base64, mimeType: 'image/png' } : undefined,
    );
  }

  const contentKey = EXPORT_CONTENT_KEYS[args.format];
  const content = typeof result.body[contentKey] === 'string' ? result.body[contentKey] as string : '';
  if (content.length === 0) {
    return fail('INTERNAL_ERROR', `浏览器标签页未返回 ${args.format} 内容。`, { retryable: true });
  }
  const written = await writeArtifactBytes(ctx, writeTextPayload(content), {
    outPath: args.outPath,
    overwrite: args.overwrite,
  });
  if (isBusinessError(written)) return written;
  return mcpSuccess(
    `已从浏览器标签页导出 ${args.format}。`,
    {
      ok: true, mode: 'browser', format: args.format,
      ...written.summary,
      ...(args.outPath ? {} : { content }),
    },
  );
}

async function runExportArtifact(
  args: z.output<typeof exportArtifactInput>,
  ctx: McpToolContext,
): Promise<McpToolOutcome> {
  if (args.mode === 'browser') return runBrowserExport(args, ctx);
  if (!args.path) {
    return fail('INVALID_ARGUMENT', 'file 模式需要 path：请指定输入 .flow.json 路径。');
  }
  if (args.format === 'png-3d') {
    return fail('UNSUPPORTED_FORMAT', 'png-3d 只能在浏览器模式下导出（需要挂载的 3D 视口）。');
  }
  if (args.format === 'png' && !args.outPath && !args.returnImage) {
    return fail('INVALID_ARGUMENT', '导出 PNG 需要 outPath 或 returnImage: true（PNG 不会以 Base64 塞进文本）。');
  }
  const loaded = await loadProjectOrFail(ctx, args.path);
  if (isBusinessError(loaded)) return loaded;
  const session = createWorkspaceSession(loaded.project);
  if (isBusinessError(session)) return session;

  if (args.format === 'png') {
    let fontFiles: string[] = [];
    if (args.fontFile) {
      const resolvedFont = await resolveReadPath(ctx, args.fontFile);
      if (!resolvedFont.ok) return resolvedFont;
      fontFiles = [resolvedFont.path];
    }
    const svgResult = session.api.exportSvg();
    let rendered;
    try {
      rendered = renderSvgToPng({
        svg: svgResult.svg,
        scale: args.scale,
        background: args.background,
        ...(fontFiles.length > 0 ? { fontFiles } : {}),
        maxPixels: SUMMARY_LIMITS.pngMaxPixels,
        env: ctx.env,
      });
    } catch (error) {
      return mapPngError(error);
    }
    const written = await writeArtifactBytes(ctx, rendered.png, {
      outPath: args.outPath,
      overwrite: args.overwrite,
    });
    if (isBusinessError(written)) return written;
    return mcpSuccess(
      `已生成 PNG（${rendered.width}x${rendered.height}，${rendered.byteLength} 字节）。`,
      {
        ok: true, mode: 'file', format: 'png',
        ...written.summary,
        width: rendered.width,
        height: rendered.height,
        scale: rendered.scale,
        background: rendered.background,
        cjkFontAvailable: rendered.fonts.cjkAvailable,
        diagnostics: rendered.diagnostics.map((item) => ({
          code: item.code,
          severity: item.severity,
          message: item.message,
        })),
      },
      args.returnImage ? { data: Buffer.from(rendered.png).toString('base64'), mimeType: 'image/png' } : undefined,
    );
  }

  if (args.format === 'svg') {
    const svgResult = session.api.exportSvg();
    const written = await writeArtifactBytes(ctx, writeTextPayload(svgResult.svg), {
      outPath: args.outPath,
      overwrite: args.overwrite,
    });
    if (isBusinessError(written)) return written;
    return mcpSuccess(
      `已导出 SVG。`,
      { ok: true, mode: 'file', format: 'svg', ...written.summary, ...(args.outPath ? {} : { content: svgResult.svg }) },
    );
  }

  if (args.format === 'flow-json') {
    const json = serializeFlowProject(session.store.getState().exportProject());
    const written = await writeArtifactBytes(ctx, writeTextPayload(json), {
      outPath: args.outPath,
      overwrite: args.overwrite,
    });
    if (isBusinessError(written)) return written;
    return mcpSuccess(
      `已导出 flow-json。`,
      { ok: true, mode: 'file', format: 'flow-json', ...written.summary, ...(args.outPath ? {} : { content: json }) },
    );
  }

  const code = await session.api.exportCode();
  if (!code.ok) {
    return fail(mapAgentErrorCode(code.code), code.error, { details: { agentCode: code.code } });
  }
  const written = await writeArtifactBytes(ctx, writeTextPayload(code.code), {
    outPath: args.outPath,
    overwrite: args.overwrite,
  });
  if (isBusinessError(written)) return written;
  return mcpSuccess(
    `已导出 ${code.language} 代码（扩展 ${code.extensionId}）。`,
    {
      ok: true, mode: 'file', format: 'pytorch',
      ...written.summary,
      language: code.language,
      extensionId: code.extensionId,
      ...(args.outPath ? {} : { content: code.code }),
    },
  );
}

async function runValidateFile(
  args: z.output<typeof validateFileInput>,
  ctx: McpToolContext,
): Promise<McpToolOutcome> {
  if (args.mode === 'browser') {
    return fail('UNSUPPORTED_OPERATION', 'validate_file 只支持 file 模式：请先把项目同步成本地文件。');
  }
  const loaded = await loadProjectOrFail(ctx, args.path);
  if (isBusinessError(loaded)) return loaded;
  const session = createWorkspaceSession(loaded.project);
  if (isBusinessError(session)) return session;
  const state = session.store.getState();
  const enabled = extensionRegistry.list().filter((extension) =>
    state.metadata.enabledExtensions.includes(extension.id));
  let errors: Array<{ code: string; message: string; nodeId?: string; edgeId?: string; extensionId?: string }>;
  try {
    const evaluation = await runExtensionPipeline(
      { nodes: state.nodes, edges: state.edges },
      enabled,
      state.extensionData,
    );
    errors = evaluation.errors;
  } catch (error) {
    return fail('VALIDATION_ERROR', `扩展求值失败：${errorMessage(error)}`, { retryable: false });
  }
  const valid = errors.length === 0;
  return mcpSuccess(
    valid ? `${args.path} 校验通过。` : `${args.path} 校验发现 ${errors.length} 个问题。`,
    {
      ok: true,
      valid,
      path: loaded.path,
      fileHash: loaded.fileHash,
      counts: countDocuments(loaded.project),
      enabledExtensions: state.metadata.enabledExtensions,
      evaluationErrors: errors.map(mapEvaluationError),
    },
  );
}
function runWithSchema<S extends z.ZodType>(
  name: McpToolName,
  schema: S,
  handler: (args: z.output<S>, ctx: McpToolContext) => Promise<McpToolOutcome>,
): (rawArguments: unknown, ctx: McpToolContext) => Promise<McpToolOutcome> {
  return async (rawArguments, ctx) => {
    const parsed = schema.safeParse(rawArguments ?? {});
    if (!parsed.success) {
      throw new McpInvalidArgumentsError(
        name,
        parsed.error.issues.map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : '(root)'}: ${issue.message}`),
      );
    }
    try {
      return await handler(parsed.data as z.output<S>, ctx);
    } catch (error) {
      return fail('INTERNAL_ERROR', errorMessage(error), { retryable: false });
    }
  };
}

/** The ten tools advertised through `tools/list`, in the documented order. */
export const MCP_TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: 'get_capabilities',
    title: '节点与扩展能力清单',
    description:
      "列出可用节点类型、扩展与预设。detail=compact 只给类型/标签/分组/端口 id（省 token），detail=full 含默认尺寸、图标与导出格式表。先用它确认节点类型再画图。mode=file 读本地注册表，mode=browser 读指定标签页（多个就绪标签页时必须给 sessionId）。",
    inputSchema: toJsonSchema(getCapabilitiesInput),
    run: runWithSchema('get_capabilities', getCapabilitiesInput, runGetCapabilities),
  },
  {
    name: 'list_browser_sessions',
    title: '列出浏览器标签页会话',
    description:
      "列出本地 Vite Bridge 上注册的浏览器标签页：sessionId、项目名、文档版本、是否有 3D 视口。调用任何 mode=browser 的工具前先用它确认目标，避免多标签页歧义。Bridge 未启动时返回 BRIDGE_UNAVAILABLE（可重试）。",
    inputSchema: toJsonSchema(listBrowserSessionsInput),
    run: runWithSchema('list_browser_sessions', listBrowserSessionsInput, runListBrowserSessions),
  },
  {
    name: 'build_diagram',
    title: '声明式重建图',
    description:
      "按 spec 重建整张图（默认 replaceExisting=true），或用 presetId 直接加载模板（spec 与 presetId 严格二选一）。file 模式写入 outPath：默认拒绝覆盖已有文件，覆盖需 overwrite=true 且 expectedHash 命中；成功只返回计数、文档版本与文件 SHA-256，不回灌整份项目。browser 模式推送到实时标签页。完成后建议再调用 score_layout / lint_layout 自检。",
    inputSchema: toJsonSchema(buildDiagramInput),
    run: runWithSchema('build_diagram', buildDiagramInput, runBuildDiagram),
  },
  {
    name: 'inspect_graph',
    title: '读取图摘要与文件哈希',
    description:
      "读取图摘要并返回文件 SHA-256（后续 apply_operations 用作 expectedHash）。detail=compact 只给 id/标题/包围盒/旋转与拓扑；normal 补端口、脱敏属性与求值错误；full 给原始结构。nodeIds 可只取目标节点及其关联边，counts 始终是全图。",
    inputSchema: toJsonSchema(inspectGraphInput),
    run: runWithSchema('inspect_graph', inspectGraphInput, runInspectGraph),
  },
  {
    name: 'apply_operations',
    title: '原子批量修改图',
    description:
      "在现有图上原子地应用一组操作（addNode/updateNode/updateNodeData/addEdge/removeNodes/autoLayout 等）。任一操作失败则整批回滚并返回 failedIndex。file 模式默认原地写回，强烈建议传 expectedHash（来自 inspect_graph）；失配返回 HASH_CONFLICT 且不改文件。browser 模式推送到标签页。",
    inputSchema: toJsonSchema(applyOperationsInput),
    run: runWithSchema('apply_operations', applyOperationsInput, runApplyOperations),
  },
  {
    name: 'lint_layout',
    title: '布局体检',
    description:
      "运行 7 类布局诊断：节点重叠、文本溢出、连线穿节点、连线标签遮挡、分组成员越界、端口过密、孤立节点。返回问题列表（含 code/severity/confidence 与可选的 suggestedOperations 修复建议），只诊断不修改任何文件。",
    inputSchema: toJsonSchema(lintLayoutInput),
    run: runWithSchema('lint_layout', lintLayoutInput, runLintLayout),
  },
  {
    name: 'score_layout',
    title: '绘图质量评分',
    description:
      "按公开规则给布局打分（0-100，等级 A/B/C/D/F）：重叠、交叉、穿节点、标签遮挡、分组越界、端口拥挤、孤立节点等扣分项逐项透明。profile 可选 default/architecture/flowchart/er/deep-learning，weights 可覆盖单项权重（非负有限数，非法值返回参数错误）。只读：绝不修改文件。file 模式读 path，browser 模式读指定标签页。",
    inputSchema: toJsonSchema(scoreLayoutInput),
    run: runWithSchema('score_layout', scoreLayoutInput, runScoreLayout),
  },
  {
    name: 'auto_fix_layout',
    title: '自动修复布局',
    description:
      "规划并可选地应用布局修复：消重叠、解溢出与端口拥挤、扩分组框，每个修复步都必须同时满足分数不降、错误数不增、累计重叠穿透深度不增且至少一项严格改善，否则停机。dryRun 默认 true（只预演：不改文件、版本号与 Undo）；传 false 才写回，file 模式默认原地并带快照哈希守卫，browser 模式走一次原子事务（一步 Undo）。默认回包只给评分变化、诊断计数、操作数与 skippedReasons；完整列表用 includeOperations / includeDiagnostics。",
    inputSchema: toJsonSchema(autoFixLayoutInput),
    run: runWithSchema('auto_fix_layout', autoFixLayoutInput, runAutoFixLayout),
  },
  {
    name: 'export_artifact',
    title: '导出派生产物',
    description:
      "导出 svg / png / flow-json / pytorch 代码；png-3d 仅浏览器模式可用。PNG 只通过 MCP image 内容块返回（returnImage=true）或写入 outPath，绝不在文本里重复 Base64。file 模式从 path 读取项目，browser 模式从标签页导出。",
    inputSchema: toJsonSchema(exportArtifactInput),
    run: runWithSchema('export_artifact', exportArtifactInput, runExportArtifact),
  },
  {
    name: 'validate_file',
    title: '校验项目文件与扩展求值',
    description:
      "校验 .flow.json 结构与已启用扩展的求值结果（例如张量形状、通道数），返回 valid 与 evaluationErrors 清单；结构非法直接返回 isError。只支持 file 模式。",
    inputSchema: toJsonSchema(validateFileInput),
    run: runWithSchema('validate_file', validateFileInput, runValidateFile),
  },
];

export function getMcpToolDefinition(name: string): McpToolDefinition | undefined {
  return MCP_TOOL_DEFINITIONS.find((tool) => tool.name === name);
}
