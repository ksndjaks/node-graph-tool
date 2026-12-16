/**
 * 自动修复布局（V2.5）。
 *
 * 纯规划器：只读 `FlowProjectFile`，在内存副本上迭代，返回可回放的 `AgentOperation[]` 与修复后的项目快照。
 * 四个单调门槛（每次接受修复步都必须同时满足）：
 * 1. `afterScore >= beforeScore`；
 * 2. `afterLint.errorCount <= beforeLint.errorCount`；
 * 3. 累计重叠穿透深度不增加；
 * 4. 至少一个指标严格改善（score / errorCount / warningCount / 穿透深度）。
 * 任一候选不达标就跳过并记录 `skippedReasons`，不会为了「看起来修好了」而回退质量。
 */
import type { CoreNode, Point } from '../types/graph';
import type { FlowProjectFile } from '../types/project';
import { cloneValue } from '../utils/id';
import { lintLayout } from './layoutLinter';
import type { LayoutLintCode, LayoutLintIssue, LayoutLintOptions, LayoutLintReport } from './layoutLinter';
import { scoreLayoutQuality, sumOverlapDepth } from './layoutScore';
import type {
  LayoutQualityScore,
  LayoutScoreOptions,
  LayoutScoreProfile,
  LayoutScoreWeights,
} from './layoutScore';
import type { AgentOperation } from './types';

export type AutoFixStopReason = 'clean' | 'converged' | 'no_improvement' | 'max_iterations' | 'all_locked';

export type AutoFixSkipCode =
  | LayoutLintCode
  | 'LABEL_OFFSET_UNAVAILABLE'
  | 'LOCKED'
  | 'SCOPE_LIMIT'
  | 'MAX_DISPLACEMENT_EXCEEDED'
  | 'NO_CANDIDATE'
  | 'MONOTONIC_GATE_FAILED';

export interface AutoFixSkippedReason {
  code: AutoFixSkipCode;
  itemIds: string[];
  reason: string;
}

/** 迭代步数默认值与上限：引擎 / SDK / CLI / MCP 统一口径。 */
export const DEFAULT_AUTO_FIX_ITERATIONS = 6;
export const MAX_AUTO_FIX_ITERATIONS = 20;

export interface AutoFixLayoutOptions {
  /** 最多接受多少个修复步（`iterations` 计数），默认 6，上限 20（超出按 20 处理）。 */
  maxIterations?: number;
  /** 允许扩尺寸修复（默认 true）；关闭后跳过 TEXT_OVERFLOW 的尺寸修复。 */
  allowResize?: boolean;
  /** 允许端口重排（默认 true）；关闭后跳过 PORT_CROWDING 的端口调整。 */
  allowPortReorientation?: boolean;
  /** 允许分组扩框（默认 true）；关闭后跳过 GROUP_MEMBER_OUTSIDE 的分组调整。 */
  allowGroupExpansion?: boolean;
  /** 锁定节点：禁止移动、缩放与改端口。 */
  lockedNodeIds?: string[];
  /** 锁定分组：分组框与其显式成员都不动；折叠分组的隐藏成员直接跳过。 */
  lockedGroupIds?: string[];
  profile?: LayoutScoreProfile;
  weights?: Partial<LayoutScoreWeights>;
  /** 完整评分配置（优先级高于 profile/weights 的便捷字段）。 */
  scoreOptions?: LayoutScoreOptions;
  /** 透传给 `lintLayout` 的选项。 */
  lintOptions?: LayoutLintOptions;
  /** 分离间距（px），默认 24，与 linter 的修复建议保持一致。 */
  overlapSeparationPx?: number;
  /** 单次修复允许的最大位移（px），默认 240，避免一次挪动整张图。 */
  maxDisplacementPx?: number;
}

export interface AutoFixLayoutPlan {
  /** 是否有任何可回放的修复操作。 */
  changed: boolean;
  /** 实际被接受的修复步数量（不超过 `maxIterations`）。 */
  iterations: number;
  /** 是否已经收敛（`clean` 或 `converged`）。 */
  converged: boolean;
  stopReason: AutoFixStopReason;
  /** 按接受顺序排列的合法 `AgentOperation`，可直接喂给 `applyOperations`。 */
  operations: AgentOperation[];
  beforeLint: LayoutLintReport;
  afterLint: LayoutLintReport;
  beforeScore: LayoutQualityScore;
  afterScore: LayoutQualityScore;
  skippedReasons: AutoFixSkippedReason[];
  /** 应用 `operations` 后的项目快照（未改动时等于输入副本）。 */
  fixedProject: FlowProjectFile;
  lockedNodeIds: string[];
  lockedGroupIds: string[];
}

const DEFAULT_MAX_ITERATIONS = DEFAULT_AUTO_FIX_ITERATIONS;
const DEFAULT_SEPARATION_PX = 24;
const DEFAULT_MAX_DISPLACEMENT_PX = 240;

/** 只实现本规划器真正会产出的三类操作，语义与 `agentApi.applySingleOperation` 对齐。 */
function applyPlanOperations(project: FlowProjectFile, operations: AgentOperation[]): FlowProjectFile {
  const next = cloneValue(project);
  for (const operation of operations) {
    if (operation.op === 'updateNode') {
      const index = next.graph.nodes.findIndex((node) => node.id === operation.id);
      if (index === -1) continue;
      const patch = cloneValue(operation.patch);
      next.graph.nodes[index] = { ...next.graph.nodes[index], ...patch, id: operation.id };
      continue;
    }
    if (operation.op === 'updateGroup') {
      const index = next.annotations.groups.findIndex((group) => group.id === operation.id);
      if (index === -1) continue;
      next.annotations.groups[index] = { ...next.annotations.groups[index], ...cloneValue(operation.patch), id: operation.id };
      continue;
    }
    if (operation.op === 'setNodePortPosition') {
      const node = next.graph.nodes.find((candidate) => candidate.id === operation.nodeId);
      if (!node) continue;
      const key = operation.kind === 'input' ? 'inputs' : 'outputs';
      const current = (node.data[key] as Array<Record<string, unknown>> | undefined) ?? [];
      const offset = operation.offset !== undefined && Number.isFinite(operation.offset)
        ? Math.min(100, Math.max(0, operation.offset))
        : undefined;
      const ports = current.map((port) => {
        if (port.id !== operation.portId) return { ...port };
        return { ...port, position: operation.position, ...(offset !== undefined ? { offset } : {}) };
      });
      node.data = { ...node.data, [key]: ports };
    }
  }
  return next;
}

interface FixContext {
  lockedNodeIds: Set<string>;
  lockedGroupIds: Set<string>;
  separationPx: number;
  maxDisplacementPx: number;
  allowResize: boolean;
  allowPortReorientation: boolean;
  allowGroupExpansion: boolean;
}

function createFixContext(project: FlowProjectFile, options: AutoFixLayoutOptions): FixContext {
  const lockedNodeIds = new Set(options.lockedNodeIds ?? []);
  const lockedGroupIds = new Set(options.lockedGroupIds ?? []);
  for (const group of project.annotations.groups) {
    if (!lockedGroupIds.has(group.id)) continue;
    for (const nodeId of group.memberNodeIds) lockedNodeIds.add(nodeId);
  }
  return {
    lockedNodeIds,
    lockedGroupIds,
    separationPx: options.overlapSeparationPx ?? DEFAULT_SEPARATION_PX,
    maxDisplacementPx: options.maxDisplacementPx ?? DEFAULT_MAX_DISPLACEMENT_PX,
    allowResize: options.allowResize !== false,
    allowPortReorientation: options.allowPortReorientation !== false,
    allowGroupExpansion: options.allowGroupExpansion !== false,
  };
}

type BlockedKind = 'lock' | 'scope' | 'limit' | 'unsupported';

interface FilteredOperations {
  kept: AgentOperation[];
  blocked?: { kind: BlockedKind; reason: string; code: AutoFixSkipCode };
}

/** 过滤掉触碰锁定对象、越限位移或不支持的操作；被挡下时给出可读原因。 */
function filterOperations(
  ctx: FixContext,
  project: FlowProjectFile,
  operations: AgentOperation[],
): FilteredOperations {
  const kept: AgentOperation[] = [];
  let blocked: FilteredOperations['blocked'];
  const block = (kind: BlockedKind, code: AutoFixSkipCode, reason: string): void => {
    blocked ??= { kind, code, reason };
  };
  for (const operation of operations) {
    if (operation.op === 'updateNode' || operation.op === 'setNodePortPosition' || operation.op === 'updateNodeData') {
      const nodeId = operation.op === 'setNodePortPosition' ? operation.nodeId : operation.id;
      if (ctx.lockedNodeIds.has(nodeId)) {
        block('lock', 'LOCKED', '节点已锁定');
        continue;
      }
      if (operation.op === 'setNodePortPosition' && !ctx.allowPortReorientation) {
        block('scope', 'SCOPE_LIMIT', '未开启 allowPortReorientation，跳过端口重排');
        continue;
      }
      const sizePatch = operation.op === 'updateNode'
        ? (operation.patch as { width?: number; height?: number })
        : undefined;
      if (!ctx.allowResize && sizePatch && (sizePatch.width !== undefined || sizePatch.height !== undefined)) {
        block('scope', 'SCOPE_LIMIT', '未开启 allowResize，跳过扩尺寸修复');
        continue;
      }
      const nextPosition = operation.op === 'updateNode'
        ? (operation.patch as { position?: Point }).position
        : undefined;
      if (nextPosition) {
        const node = project.graph.nodes.find((candidate) => candidate.id === nodeId);
        if (node) {
          const dx = Math.abs(nextPosition.x - node.position.x);
          const dy = Math.abs(nextPosition.y - node.position.y);
          if (Math.hypot(dx, dy) > ctx.maxDisplacementPx) {
            block(
              'limit',
              'MAX_DISPLACEMENT_EXCEEDED',
              `单步位移超过上限（${Math.round(Math.hypot(dx, dy))}px > ${ctx.maxDisplacementPx}px）`,
            );
            continue;
          }
        }
      }
      kept.push(operation);
      continue;
    }
    if (operation.op === 'updateGroup' || operation.op === 'addGroup' || operation.op === 'removeGroups') {
      const groupId = operation.op === 'updateGroup' ? operation.id : undefined;
      if (groupId !== undefined && ctx.lockedGroupIds.has(groupId)) {
        block('lock', 'LOCKED', '分组已锁定');
        continue;
      }
      if (!ctx.allowGroupExpansion) {
        block('scope', 'SCOPE_LIMIT', '未开启 allowGroupExpansion，跳过分组扩框');
        continue;
      }
      kept.push(operation);
      continue;
    }
    block('unsupported', 'NO_CANDIDATE', '不支持的修复操作');
  }
  return { kept, ...(blocked !== undefined ? { blocked } : {}) };
}

interface FixStep {
  code: LayoutLintCode;
  itemIds: string[];
  operations: AgentOperation[];
}

function stepKey(step: FixStep): string {
  return JSON.stringify([step.code, step.operations]);
}

/** 与连线方向垂直的四个轴向候选，用于把被穿过的节点挪开。 */
function edgeThroughNodeSteps(
  project: FlowProjectFile,
  issue: LayoutLintIssue,
  ctx: FixContext,
): FixStep[] {
  const edgeId = issue.itemIds[0];
  const nodeId = issue.itemIds[1];
  if (!edgeId || !nodeId) return [];
  const edge = project.graph.edges.find((candidate) => candidate.id === edgeId);
  const node = project.graph.nodes.find((candidate) => candidate.id === nodeId);
  if (!edge || !node) return [];
  const source = project.graph.nodes.find((candidate) => candidate.id === edge.source);
  const target = project.graph.nodes.find((candidate) => candidate.id === edge.target);
  if (!source || !target) return [];
  const depth = issue.metrics?.penetrationDepthPx ?? 8;
  const distance = Math.min(ctx.maxDisplacementPx, Math.max(depth + ctx.separationPx, 16));

  const dx = target.position.x - source.position.x;
  const dy = target.position.y - source.position.y;
  const horizontalFirst = Math.abs(dx) >= Math.abs(dy);
  const moves: Array<{ x: number; y: number; label: string }> = horizontalFirst
    ? [ { x: 0, y: -distance, label: '上移' }, { x: 0, y: distance, label: '下移' }, { x: -distance, y: 0, label: '左移' }, { x: distance, y: 0, label: '右移' } ]
    : [ { x: -distance, y: 0, label: '左移' }, { x: distance, y: 0, label: '右移' }, { x: 0, y: -distance, label: '上移' }, { x: 0, y: distance, label: '下移' } ];

  const steps: FixStep[] = [];
  for (const move of moves) {
    steps.push({
      code: 'EDGE_THROUGH_NODE',
      itemIds: issue.itemIds,
      operations: [{
        op: 'updateNode',
        id: nodeId,
        patch: {
          position: {
            x: Math.round((node.position.x + move.x) * 100) / 100,
            y: Math.round((node.position.y + move.y) * 100) / 100,
          },
        },
      }],
    });
  }
  return steps;
}

function dedupeSkipped(reasons: AutoFixSkippedReason[]): AutoFixSkippedReason[] {
  const seen = new Set<string>();
  const result: AutoFixSkippedReason[] = [];
  for (const reason of reasons) {
    const key = `${reason.code}|${reason.itemIds.join(',')}|${reason.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(reason);
  }
  return result;
}

/** 四条单调门槛 + 至少一项严格改善。 */
function passesMonotonicGates(
  beforeScore: LayoutQualityScore,
  afterScore: LayoutQualityScore,
  beforeLint: LayoutLintReport,
  afterLint: LayoutLintReport,
): boolean {
  const depthBefore = sumOverlapDepth(beforeLint);
  const depthAfter = sumOverlapDepth(afterLint);
  if (afterScore.score < beforeScore.score) return false;
  if (afterLint.errorCount > beforeLint.errorCount) return false;
  if (depthAfter > depthBefore) return false;
  return (
    afterScore.score > beforeScore.score
    || afterLint.errorCount < beforeLint.errorCount
    || afterLint.warningCount < beforeLint.warningCount
    || depthAfter < depthBefore
  );
}

/** 每个迭代轮最多评估的候选步数，防止病态输入拖垮单次调用。 */
const MAX_STEPS_PER_ITERATION = 60;

/**
 * 规划布局自动修复。
 *
 * 返回的 `operations` 可直接回放（`createAgentApi().applyOperations` / MCP `apply_operations`），
 * 回放后的项目与 `fixedProject` 一致，评分与 `afterScore` 逐字段一致。
 */
export function planAutoFixLayout(
  project: FlowProjectFile,
  options: AutoFixLayoutOptions = {},
): AutoFixLayoutPlan {
  const requestedIterations = options.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  if (!Number.isFinite(requestedIterations) || requestedIterations < 0) {
    throw new Error(`maxIterations 必须是非负有限数，收到: ${String(requestedIterations)}`);
  }
  // 上限 20：与 SDK / CLI / MCP 的描述保持一致，超出按上限处理而不是报错。
  const maxIterations = Math.min(MAX_AUTO_FIX_ITERATIONS, Math.floor(requestedIterations));
  const scoreOptions: LayoutScoreOptions = {
    ...(options.scoreOptions ?? {}),
    ...(options.profile !== undefined ? { profile: options.profile } : {}),
    ...(options.weights !== undefined ? { weights: options.weights } : {}),
  };
  const ctx = createFixContext(project, options);

  const beforeLint = lintLayout(project, options.lintOptions);
  const beforeScore = scoreLayoutQuality(project, { ...scoreOptions, lintReport: beforeLint });
  const skipped: AutoFixSkippedReason[] = [];
  const operations: AgentOperation[] = [];

  let current = cloneValue(project);
  let currentLint = beforeLint;
  let currentScore = beforeScore;
  let iterations = 0;
  let stopReason: AutoFixStopReason = 'clean';

  if (beforeLint.issueCount > 0) {
    stopReason = 'no_improvement';
    while (iterations < maxIterations) {
      const steps: FixStep[] = [];
      const seenSteps = new Set<string>();
      let withoutSteps = 0;
      let lockBlocked = 0;

      for (const issue of currentLint.issues) {
        if (issue.code === 'ISOLATED_NODE') {
          skipped.push({ code: issue.code, itemIds: issue.itemIds, reason: '孤立节点属于语义问题，不做几何修复' });
          continue;
        }
        if (issue.code === 'EDGE_LABEL_OVERLAP') {
          skipped.push({ code: issue.code, itemIds: issue.itemIds, reason: '连线标签暂无独立偏移字段，无法安全避让' });
          continue;
        }
        const suggested: FixStep[] = issue.suggestedOperations && issue.suggestedOperations.length > 0
          ? [{ code: issue.code, itemIds: issue.itemIds, operations: issue.suggestedOperations }]
          : [];
        const candidates: FixStep[] = issue.code === 'EDGE_THROUGH_NODE'
          ? edgeThroughNodeSteps(current, issue, ctx)
          : issue.code === 'NODE_OVERLAP'
            ? [...suggested, ...overlapSeparationSteps(current, issue, ctx)]
            : suggested;
        if (candidates.length === 0) {
          withoutSteps += 1;
          skipped.push({ code: issue.code, itemIds: issue.itemIds, reason: '没有可用的修复建议' });
          continue;
        }
        let pushedForIssue = 0;
        let issueBlocked: FilteredOperations['blocked'];
        for (const candidate of candidates) {
          const filtered = filterOperations(ctx, current, candidate.operations);
          if (filtered.blocked !== undefined) issueBlocked ??= filtered.blocked;
          if (filtered.kept.length === 0) continue;
          const step: FixStep = { ...candidate, operations: filtered.kept };
          const key = stepKey(step);
          if (seenSteps.has(key)) continue;
          seenSteps.add(key);
          steps.push(step);
          pushedForIssue += 1;
          if (filtered.blocked !== undefined) {
            skipped.push({
              code: filtered.blocked.code,
              itemIds: candidate.itemIds,
              reason: filtered.blocked.reason,
            });
          }
        }
        if (pushedForIssue === 0) {
          withoutSteps += 1;
          // 只有真正的锁定阻挡才算 all_locked；位移上限 / 作用范围关闭应落到 no_improvement。
          if (issueBlocked?.kind === 'lock') lockBlocked += 1;
          skipped.push({
            code: issueBlocked?.code ?? 'NO_CANDIDATE',
            itemIds: issue.itemIds,
            reason: issueBlocked?.reason ?? '没有可用的修复建议',
          });
        }
      }

      if (steps.length === 0) {
        stopReason = lockBlocked > 0 && lockBlocked === withoutSteps ? 'all_locked' : 'no_improvement';
        break;
      }

      let progressed = false;
      for (const step of steps.slice(0, MAX_STEPS_PER_ITERATION)) {
        const candidateProject = applyPlanOperations(current, step.operations);
        const candidateLint = lintLayout(candidateProject, options.lintOptions);
        const candidateScore = scoreLayoutQuality(candidateProject, { ...scoreOptions, lintReport: candidateLint });
        if (!passesMonotonicGates(currentScore, candidateScore, currentLint, candidateLint)) {
          skipped.push({
            code: 'MONOTONIC_GATE_FAILED',
            itemIds: step.itemIds,
            reason: '候选修复未通过单调门槛（评分/错误数/穿透深度未同时改善）',
          });
          continue;
        }
        current = candidateProject;
        currentLint = candidateLint;
        currentScore = candidateScore;
        operations.push(...step.operations);
        iterations += 1;
        progressed = true;
        break;
      }

      if (!progressed) {
        stopReason = 'no_improvement';
        break;
      }
      if (currentLint.issueCount === 0) {
        stopReason = 'converged';
        break;
      }
      if (iterations >= maxIterations) {
        stopReason = 'max_iterations';
        break;
      }
    }
  }

  return {
    changed: operations.length > 0,
    iterations,
    converged: stopReason === 'clean' || stopReason === 'converged',
    stopReason,
    operations,
    beforeLint,
    afterLint: currentLint,
    beforeScore,
    afterScore: currentScore,
    skippedReasons: dedupeSkipped(skipped),
    fixedProject: current,
    lockedNodeIds: [...ctx.lockedNodeIds],
    lockedGroupIds: [...ctx.lockedGroupIds],
  };
}

/** 一个节点沿四个轴向离开另一个节点所需的最小位移。 */
function separationMoves(
  node: CoreNode,
  other: CoreNode,
  separationPx: number,
): Array<{ delta: Point; distance: number }> {
  const width = node.width ?? 180;
  const height = node.height ?? 110;
  const otherWidth = other.width ?? 180;
  const otherHeight = other.height ?? 110;
  return [
    { x: other.position.x + otherWidth + separationPx - node.position.x, y: 0 },
    { x: -(node.position.x + width + separationPx - other.position.x), y: 0 },
    { x: 0, y: other.position.y + otherHeight + separationPx - node.position.y },
    { x: 0, y: -(node.position.y + height + separationPx - other.position.y) },
  ]
    .map((delta) => ({ delta, distance: Math.hypot(delta.x, delta.y) }))
    .filter((candidate) => candidate.distance > 0.5)
    .sort((a, b) => a.distance - b.distance);
}

function moveNodeStep(node: CoreNode, delta: Point, itemIds: string[]): FixStep {
  return {
    code: 'NODE_OVERLAP',
    itemIds,
    operations: [{
      op: 'updateNode',
      id: node.id,
      patch: {
        position: {
          x: Math.round((node.position.x + delta.x) * 100) / 100,
          y: Math.round((node.position.y + delta.y) * 100) / 100,
        },
      },
    }],
  };
}

/**
 * 重叠分离候选：优先单侧推开；若单侧位移超限，改用**双方分摊**（各移一半），
 * 这样同坐标重叠的大尺寸 ER 表在默认位移上限内也能分开。
 */
function overlapSeparationSteps(
  project: FlowProjectFile,
  issue: LayoutLintIssue,
  ctx: FixContext,
): FixStep[] {
  const [firstId, secondId] = issue.itemIds;
  if (!firstId || !secondId) return [];
  const first = project.graph.nodes.find((candidate) => candidate.id === firstId);
  const second = project.graph.nodes.find((candidate) => candidate.id === secondId);
  if (!first || !second) return [];

  // 锁定过滤交给 filterOperations，被锁定时能记录可读原因，而不是静默少一个候选。
  const singles: Array<{ node: CoreNode; delta: Point; distance: number }> = [
    ...separationMoves(second, first, ctx.separationPx).map((move) => ({ node: second, ...move })),
    ...separationMoves(first, second, ctx.separationPx).map((move) => ({ node: first, ...move })),
  ];
  const fitting = singles.filter((move) => move.distance <= ctx.maxDisplacementPx);
  if (fitting.length > 0) {
    return fitting.slice(0, 4).map((move) => moveNodeStep(move.node, move.delta, issue.itemIds));
  }

  const best = singles[0];
  if (!best) return [];
  const half: Point = { x: best.delta.x / 2, y: best.delta.y / 2 };
  return [
    {
      code: 'NODE_OVERLAP',
      itemIds: issue.itemIds,
      operations: [
        {
          op: 'updateNode',
          id: first.id,
          patch: {
            position: {
              x: Math.round((first.position.x - half.x) * 100) / 100,
              y: Math.round((first.position.y - half.y) * 100) / 100,
            },
          },
        },
        {
          op: 'updateNode',
          id: second.id,
          patch: {
            position: {
              x: Math.round((second.position.x + half.x) * 100) / 100,
              y: Math.round((second.position.y + half.y) * 100) / 100,
            },
          },
        },
      ],
    },
    // 同时保留一个单侧候选，让「确实超限」被如实记录为 MAX_DISPLACEMENT_EXCEEDED。
    moveNodeStep(best.node, best.delta, issue.itemIds),
  ];
}
