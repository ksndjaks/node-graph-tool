/**
 * 绘图质量评分（V2.5）。
 *
 * 纯函数：只读 `FlowProjectFile`，零 DOM、零 Store、无副作用，同一输入必得同一结果。
 * 扣分表固定 9 项（`PENALTY_METRICS` 顺序即输出顺序），分数钳制 `[0, 100]`：
 * `score = clamp(100 - Σ min(cap, count × weight), 0, 100)`。
 *
 * 口径与 `layoutLinter` 保持一致（同一个 `lintLayout` 判定重叠/溢出/穿线/标签/分组/端口/孤立），
 * 额外补充两项 linter 不做的结构性统计：真实连线路径的**交叉数**与**对齐误差**。
 */
import { computeEdgePathGeometry, getPortWorldAnchor, getRotatedAABB, resolveNodeRect } from '../engine/geometry';
import { resolveNodePorts } from '../registry';
import type { GroupFrameAnnotation } from '../types/annotations';
import type { CoreEdge, CoreNode, FlowPort, Point } from '../types/graph';
import type { FlowProjectFile } from '../types/project';
import { lintLayout } from './layoutLinter';
import type { LayoutLintOptions, LayoutLintReport } from './layoutLinter';

export type LayoutScoreProfile = 'default' | 'architecture' | 'flowchart' | 'er' | 'deep-learning';

export const LAYOUT_SCORE_PROFILES: LayoutScoreProfile[] = [
  'default',
  'architecture',
  'flowchart',
  'er',
  'deep-learning',
];

export const LAYOUT_SCORE_RULES_VERSION = '1.0.0';

export type LayoutScoreGrade = 'A' | 'B' | 'C' | 'D' | 'F';

/** 参与扣分的 9 项统计。 */
export type LayoutPenaltyMetric =
  | 'overlaps'
  | 'crossings'
  | 'edgeThroughNode'
  | 'labelOverlap'
  | 'textOverflow'
  | 'groupOutside'
  | 'portCrowding'
  | 'isolatedNodes'
  | 'alignmentIssues';

export const PENALTY_METRICS: LayoutPenaltyMetric[] = [
  'overlaps',
  'crossings',
  'edgeThroughNode',
  'labelOverlap',
  'textOverflow',
  'groupOutside',
  'portCrowding',
  'isolatedNodes',
  'alignmentIssues',
];

export type LayoutScoreWeights = Record<LayoutPenaltyMetric, number>;

/** 等级区间固定：A 90–100、B 80–89、C 70–79、D 60–69、F 0–59。 */
export const GRADE_THRESHOLDS: ReadonlyArray<{ grade: LayoutScoreGrade; min: number }> = [
  { grade: 'A', min: 90 },
  { grade: 'B', min: 80 },
  { grade: 'C', min: 70 },
  { grade: 'D', min: 60 },
  { grade: 'F', min: 0 },
];

/** 5 套公开 profile：数值即「每个问题扣多少分」，Agent 可据 scoreOptions.weights 覆盖。 */
export const PROFILE_WEIGHTS: Record<LayoutScoreProfile, LayoutScoreWeights> = {
  default: { overlaps: 12, crossings: 4, edgeThroughNode: 10, labelOverlap: 4, textOverflow: 6, groupOutside: 6, portCrowding: 3, isolatedNodes: 1, alignmentIssues: 1 },
  architecture: { overlaps: 14, crossings: 6, edgeThroughNode: 12, labelOverlap: 4, textOverflow: 6, groupOutside: 8, portCrowding: 3, isolatedNodes: 1, alignmentIssues: 1 },
  flowchart: { overlaps: 12, crossings: 5, edgeThroughNode: 12, labelOverlap: 5, textOverflow: 6, groupOutside: 5, portCrowding: 3, isolatedNodes: 2, alignmentIssues: 1 },
  er: { overlaps: 12, crossings: 3, edgeThroughNode: 10, labelOverlap: 3, textOverflow: 8, groupOutside: 8, portCrowding: 4, isolatedNodes: 1, alignmentIssues: 1 },
  'deep-learning': { overlaps: 12, crossings: 4, edgeThroughNode: 10, labelOverlap: 6, textOverflow: 7, groupOutside: 6, portCrowding: 5, isolatedNodes: 1, alignmentIssues: 1 },
};

export interface LayoutScoreMetrics {
  nodeCount: number;
  edgeCount: number;
  groupCount: number;
  stickyCount: number;
  overlaps: number;
  /** 累计重叠穿透深度（px），自动修复的单调收敛指标。 */
  overlapDepthPx: number;
  /** 轴对齐重叠面积合计（px²）；旋转节点不计入，避免把 SAT 面积误当矩形面积。 */
  overlapAreaPx: number;
  crossings: number;
  edgeThroughNode: number;
  labelOverlap: number;
  textOverflow: number;
  groupOutside: number;
  portCrowding: number;
  isolatedNodes: number;
  alignmentIssues: number;
}

export interface LayoutScorePenalty {
  metric: LayoutPenaltyMetric;
  count: number;
  weight: number;
  points: number;
  cap: number;
}

export interface LayoutQualityScore {
  score: number;
  grade: LayoutScoreGrade;
  profile: LayoutScoreProfile;
  metrics: LayoutScoreMetrics;
  penalties: LayoutScorePenalty[];
  weights: LayoutScoreWeights;
  rulesVersion: typeof LAYOUT_SCORE_RULES_VERSION;
  /** 与计数同源的 linter 报告（供调用方展示错误/警告构成，未做任何裁剪）。 */
  lint: Pick<LayoutLintReport, 'ok' | 'issueCount' | 'warningCount' | 'errorCount' | 'countsByCode'>;
}

export interface LayoutScoreOptions {
  profile?: LayoutScoreProfile;
  /** 覆盖单项权重；必须是非负有限数，非法值直接抛错而不是静默归零。 */
  weights?: Partial<LayoutScoreWeights>;
  /** 单项扣分上限，默认 60。 */
  maxPenaltyPerMetric?: number;
  /** 连线交叉检测的采样步长（px），越小越精确，默认 6。 */
  crossingSampleStepPx?: number;
  /** 端点接触豁免半径（px），默认 2。 */
  endpointTouchPx?: number;
  /** 视为「几乎对齐」容差（px），默认 4。 */
  alignmentNearMissPx?: number;
  /** 视为「精确对齐」容差（px），默认 0.5。 */
  alignmentExactPx?: number;
  /** 只统计部分扣分项（默认 9 项全开）。 */
  skipMetrics?: LayoutPenaltyMetric[];
  /** 透传给 `lintLayout` 的选项（重叠容差、采样间距等）。 */
  lintOptions?: LayoutLintOptions;
  /**
   * 复用一个已经算好的诊断报告，避免自动修复在每次候选评估里重复诊断。
   * 报告必须由同一份 `project` + `lintOptions` 得出，否则计数会失真。
   */
  lintReport?: LayoutLintReport;
}

const DEFAULT_MAX_PENALTY_PER_METRIC = 60;
const DEFAULT_CROSSING_SAMPLE_STEP_PX = 6;
const DEFAULT_ENDPOINT_TOUCH_PX = 2;
const DEFAULT_ALIGNMENT_NEAR_MISS_PX = 4;
const DEFAULT_ALIGNMENT_EXACT_PX = 0.5;
const MAX_CROSSING_SAMPLES = 96;

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface NodeBox {
  node: CoreNode;
  rect: { x: number; y: number; width: number; height: number };
  rotation: number;
  box: Box;
}

interface EdgePolyline {
  edge: CoreEdge;
  source: CoreNode;
  target: CoreNode;
  points: Point[];
  box: Box;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

const NUMBER_PATTERN = /-?\d+(?:\.\d+)?/g;

/** 把 `computeEdgePathGeometry` 输出的绝对 M/L/Q/C 路径拆成密集折线。 */
function pathToPolyline(pathData: string): Point[] {
  const points: Point[] = [];
  const commandPattern = /([MLQC])([^MLQC]*)/g;
  let current: Point = { x: 0, y: 0 };
  let match: RegExpExecArray | null = commandPattern.exec(pathData);
  while (match !== null) {
    const command = match[1];
    const numbers = (match[2].match(NUMBER_PATTERN) ?? []).map(Number);
    if (command === 'M' && numbers.length >= 2) {
      current = { x: numbers[0], y: numbers[1] };
      points.push({ ...current });
    } else if (command === 'L' && numbers.length >= 2) {
      current = { x: numbers[0], y: numbers[1] };
      points.push({ ...current });
    } else if (command === 'Q' && numbers.length >= 4) {
      const control: Point = { x: numbers[0], y: numbers[1] };
      const end: Point = { x: numbers[2], y: numbers[3] };
      const from = current;
      for (let stepIndex = 1; stepIndex <= 8; stepIndex += 1) {
        const t = stepIndex / 8;
        const oneMinus = 1 - t;
        points.push({
          x: oneMinus * oneMinus * from.x + 2 * oneMinus * t * control.x + t * t * end.x,
          y: oneMinus * oneMinus * from.y + 2 * oneMinus * t * control.y + t * t * end.y,
        });
      }
      current = end;
    } else if (command === 'C' && numbers.length >= 6) {
      const control1: Point = { x: numbers[0], y: numbers[1] };
      const control2: Point = { x: numbers[2], y: numbers[3] };
      const end: Point = { x: numbers[4], y: numbers[5] };
      const from = current;
      for (let stepIndex = 1; stepIndex <= 10; stepIndex += 1) {
        const t = stepIndex / 10;
        const oneMinus = 1 - t;
        const a = oneMinus ** 3;
        const b = 3 * oneMinus * oneMinus * t;
        const c = 3 * oneMinus * t * t;
        const d = t ** 3;
        points.push({
          x: a * from.x + b * control1.x + c * control2.x + d * end.x,
          y: a * from.y + b * control1.y + c * control2.y + d * end.y,
        });
      }
      current = end;
    }
    match = commandPattern.exec(pathData);
  }
  return points;
}

/** 按步长细分折线，供交叉判定使用（每段不超过 stepPx）。 */
function samplePolyline(polyline: Point[], stepPx: number): Point[] {
  if (polyline.length < 2) return polyline.map((point) => ({ ...point }));
  const step = Math.max(stepPx, 1);
  const sampled: Point[] = [{ ...polyline[0] }];
  for (let index = 1; index < polyline.length; index += 1) {
    const start = polyline[index - 1];
    const end = polyline[index];
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    const pieces = Math.min(MAX_CROSSING_SAMPLES, Math.max(1, Math.ceil(length / step)));
    for (let piece = 1; piece <= pieces; piece += 1) {
      const t = piece / pieces;
      sampled.push({ x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t });
    }
  }
  return sampled;
}

function collectNodeBoxes(project: FlowProjectFile): Map<string, NodeBox> {
  const boxes = new Map<string, NodeBox>();
  for (const node of project.graph.nodes) {
    const rect = resolveNodeRect(node);
    const rotation = node.rotation ?? 0;
    const aabb = getRotatedAABB(rect, rotation);
    boxes.set(node.id, {
      node,
      rect,
      rotation,
      box: { minX: aabb.minX, minY: aabb.minY, maxX: aabb.maxX, maxY: aabb.maxY },
    });
  }
  return boxes;
}

function collectHiddenNodeIds(groups: GroupFrameAnnotation[]): Set<string> {
  const hidden = new Set<string>();
  for (const group of groups) {
    if (!group.collapsed) continue;
    for (const id of group.memberNodeIds) hidden.add(id);
  }
  return hidden;
}

function resolveEdgePort(ports: FlowPort[], handleId: string | null | undefined, kind: 'input' | 'output'): FlowPort {
  if (handleId) {
    const matched = ports.find((port) => port.id === handleId);
    if (matched) return matched;
  }
  if (ports.length > 0) return ports[0];
  return { id: handleId ?? (kind === 'input' ? 'in' : 'out'), position: kind === 'input' ? 'left' : 'right' };
}

function polylineBox(points: Point[]): Box {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    if (point.x < minX) minX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.x > maxX) maxX = point.x;
    if (point.y > maxY) maxY = point.y;
  }
  return { minX, minY, maxX, maxY };
}

/** 用真实端口锚点与 `computeEdgePathGeometry` 采样每条连线的画布路径。 */
function collectEdgePolylines(
  project: FlowProjectFile,
  boxes: Map<string, NodeBox>,
  hiddenNodeIds: Set<string>,
  stepPx: number,
): EdgePolyline[] {
  const polylines: EdgePolyline[] = [];
  for (const edge of project.graph.edges) {
    const source = boxes.get(edge.source);
    const target = boxes.get(edge.target);
    if (!source || !target) continue;
    if (hiddenNodeIds.has(edge.source) || hiddenNodeIds.has(edge.target)) continue;
    const sourcePorts = resolveNodePorts(source.node).outputs;
    const targetPorts = resolveNodePorts(target.node).inputs;
    const sourcePort = resolveEdgePort(sourcePorts, edge.sourceHandle, 'output');
    const targetPort = resolveEdgePort(targetPorts, edge.targetHandle, 'input');
    const sourceAnchor = getPortWorldAnchor(source.node, sourcePort, 'output', sourcePorts);
    const targetAnchor = getPortWorldAnchor(target.node, targetPort, 'input', targetPorts);
    const computed = computeEdgePathGeometry(sourceAnchor, targetAnchor, edge.pathStyle ?? 'bezier');
    const sampled = samplePolyline(pathToPolyline(computed.svgPath), stepPx);
    if (sampled.length < 2) continue;
    polylines.push({
      edge,
      source: source.node,
      target: target.node,
      points: sampled,
      box: polylineBox(sampled),
    });
  }
  return polylines;
}

function boxesOverlap(a: Box, b: Box, pad = 0): boolean {
  return a.minX - pad <= b.maxX && b.minX - pad <= a.maxX && a.minY - pad <= b.maxY && b.minY - pad <= a.maxY;
}

function pointsNear(a: Point, b: Point, eps: number): boolean {
  return Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;
}

/** 真交叉（非共线、非端点接触）；共线与平行一律返回 null。 */
function segmentIntersection(a1: Point, a2: Point, b1: Point, b2: Point): Point | null {
  const d1x = a2.x - a1.x;
  const d1y = a2.y - a1.y;
  const d2x = b2.x - b1.x;
  const d2y = b2.y - b1.y;
  const denominator = d1x * d2y - d1y * d2x;
  if (Math.abs(denominator) < 1e-9) return null;
  const t = ((b1.x - a1.x) * d2y - (b1.y - a1.y) * d2x) / denominator;
  const u = ((b1.x - a1.x) * d1y - (b1.y - a1.y) * d1x) / denominator;
  if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) return null;
  return { x: a1.x + d1x * t, y: a1.y + d1y * t };
}

function sharesEndpointNode(a: EdgePolyline, b: EdgePolyline): boolean {
  const sourceA = a.edge.source;
  const targetA = a.edge.target;
  const sourceB = b.edge.source;
  const targetB = b.edge.target;
  return sourceA === sourceB || targetA === targetB || sourceA === targetB || targetA === sourceB;
}

/**
 * 真实连线路径的交叉数。
 *
 * 排除项与契约一致：共享端点节点、重合（共线）线段、端点接触（距任一端点 <= touchPx）。
 * 同一条连线内部的自交不计（折线自身相邻段共享顶点，本来也不算真交叉）。
 */
function countCrossings(polylines: EdgePolyline[], touchPx: number): number {
  let crossings = 0;
  for (let i = 0; i < polylines.length; i += 1) {
    for (let j = i + 1; j < polylines.length; j += 1) {
      const first = polylines[i];
      const second = polylines[j];
      if (sharesEndpointNode(first, second)) continue;
      if (!boxesOverlap(first.box, second.box, touchPx)) continue;
      // 端点接触只豁免「连线真正的两端」（端口锚点），采样顶点不算端点。
      const endpoints: Point[] = [
        first.points[0],
        first.points[first.points.length - 1],
        second.points[0],
        second.points[second.points.length - 1],
      ];
      const hits: Point[] = [];
      for (let a = 1; a < first.points.length; a += 1) {
        const a1 = first.points[a - 1];
        const a2 = first.points[a];
        for (let b = 1; b < second.points.length; b += 1) {
          const b1 = second.points[b - 1];
          const b2 = second.points[b];
          const hit = segmentIntersection(a1, a2, b1, b2);
          if (!hit) continue;
          if (endpoints.some((endpoint) => pointsNear(hit, endpoint, touchPx))) continue;
          if (hits.some((existing) => pointsNear(existing, hit, touchPx * 1.5))) continue;
          hits.push(hit);
        }
      }
      crossings += hits.length;
    }
  }
  return crossings;
}

function centerOf(rect: { x: number; y: number; width: number; height: number }): Point {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/**
 * 对齐误差：仅统计「相连、都在分组外、都未旋转」的节点对，且恰好一个轴落在 (exact, near] 区间。
 * 旋转节点、泳道/分组布局、刻意错开的设计因此不会被误罚。
 */
function countAlignmentIssues(
  project: FlowProjectFile,
  boxes: Map<string, NodeBox>,
  hiddenNodeIds: Set<string>,
  nearMissPx: number,
  exactPx: number,
): number {
  const grouped = new Set<string>();
  for (const group of project.annotations.groups) {
    for (const id of group.memberNodeIds) grouped.add(id);
  }
  const eligible = (node: CoreNode | undefined): node is CoreNode => {
    if (!node) return false;
    if (hiddenNodeIds.has(node.id) || grouped.has(node.id)) return false;
    return (node.rotation ?? 0) === 0;
  };
  const seen = new Set<string>();
  let issues = 0;
  for (const edge of project.graph.edges) {
    if (edge.source === edge.target) continue;
    const source = boxes.get(edge.source);
    const target = boxes.get(edge.target);
    if (!source || !target) continue;
    if (!eligible(source.node) || !eligible(target.node)) continue;
    const pairKey = edge.source < edge.target ? `${edge.source}|${edge.target}` : `${edge.target}|${edge.source}`;
    if (seen.has(pairKey)) continue;
    seen.add(pairKey);
    const a = centerOf(source.rect);
    const b = centerOf(target.rect);
    const dx = Math.abs(a.x - b.x);
    const dy = Math.abs(a.y - b.y);
    const xAligned = dx <= exactPx;
    const yAligned = dy <= exactPx;
    if (xAligned && yAligned) continue;
    const xNear = !xAligned && dx <= nearMissPx;
    const yNear = !yAligned && dy <= nearMissPx;
    if (xNear !== yNear) issues += 1;
  }
  return issues;
}

/** 轴对齐重叠面积合计（旋转节点按 0 计；仅统计穿透超过容差的对）。 */
function computeOverlapArea(boxes: NodeBox[], tolerancePx: number): number {
  const candidates = boxes.filter((item) => (item.node.rotation ?? 0) === 0);
  let area = 0;
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      const a = candidates[i].rect;
      const b = candidates[j].rect;
      const overlapWidth = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const overlapHeight = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      if (overlapWidth <= tolerancePx || overlapHeight <= tolerancePx) continue;
      area += overlapWidth * overlapHeight;
    }
  }
  return area;
}

/** 累计重叠穿透深度，自动修复的单调门槛之一（与评分同源）。 */
export function sumOverlapDepth(report: LayoutLintReport): number {
  let total = 0;
  for (const issue of report.issues) {
    if (issue.code !== 'NODE_OVERLAP') continue;
    const depth = issue.metrics?.overlapDepthPx;
    if (typeof depth === 'number' && Number.isFinite(depth)) total += depth;
  }
  return roundTo(total, 2);
}

/** 分数 → 等级（区间固定，边界值向下取整到最近等级）。 */
export function gradeForScore(score: number): LayoutScoreGrade {
  const bounded = Math.max(0, Math.min(100, score));
  for (const threshold of GRADE_THRESHOLDS) {
    if (bounded >= threshold.min) return threshold.grade;
  }
  return 'F';
}

function assertFiniteNonNegative(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label} 必须是非负有限数，收到: ${String(value)}`);
  }
}

function resolveWeights(options: LayoutScoreOptions): LayoutScoreWeights {
  const profile = options.profile ?? 'default';
  if (!LAYOUT_SCORE_PROFILES.includes(profile)) {
    throw new Error(`未知的评分配置: ${String(profile)}`);
  }
  const base = PROFILE_WEIGHTS[profile];
  const weights: LayoutScoreWeights = { ...base };
  if (options.weights) {
    for (const key of PENALTY_METRICS) {
      const override = options.weights[key];
      if (override === undefined) continue;
      assertFiniteNonNegative(override, `weights.${key}`);
      weights[key] = override;
    }
  }
  return weights;
}

function countOverlapDepth(report: LayoutLintReport): number {
  return sumOverlapDepth(report);
}

/**
 * 对一张项目图做确定性质量评分。
 *
 * 输入不被修改；同一 `project` + `options` 必得同一结果。
 */
export function scoreLayoutQuality(
  project: FlowProjectFile,
  options: LayoutScoreOptions = {},
): LayoutQualityScore {
  const profile = options.profile ?? 'default';
  const weights = resolveWeights(options);
  const cap = options.maxPenaltyPerMetric ?? DEFAULT_MAX_PENALTY_PER_METRIC;
  assertFiniteNonNegative(cap, 'maxPenaltyPerMetric');
  const stepPx = options.crossingSampleStepPx ?? DEFAULT_CROSSING_SAMPLE_STEP_PX;
  const touchPx = options.endpointTouchPx ?? DEFAULT_ENDPOINT_TOUCH_PX;
  const nearMissPx = options.alignmentNearMissPx ?? DEFAULT_ALIGNMENT_NEAR_MISS_PX;
  const exactPx = options.alignmentExactPx ?? DEFAULT_ALIGNMENT_EXACT_PX;
  const skipped = new Set(options.skipMetrics ?? []);

  const lint = options.lintReport ?? lintLayout(project, options.lintOptions);
  const boxes = collectNodeBoxes(project);
  const hiddenNodeIds = collectHiddenNodeIds(project.annotations.groups);
  const tolerancePx = options.lintOptions?.overlapTolerancePx ?? 0.5;

  const metrics: LayoutScoreMetrics = {
    nodeCount: project.graph.nodes.length,
    edgeCount: project.graph.edges.length,
    groupCount: project.annotations.groups.length,
    stickyCount: project.annotations.stickyNotes.length,
    overlaps: skipped.has('overlaps') ? 0 : lint.countsByCode.NODE_OVERLAP,
    overlapDepthPx: skipped.has('overlaps') ? 0 : countOverlapDepth(lint),
    overlapAreaPx: skipped.has('overlaps')
      ? 0
      : roundTo(computeOverlapArea([...boxes.values()], tolerancePx), 2),
    crossings: skipped.has('crossings')
      ? 0
      : countCrossings(
        collectEdgePolylines(project, boxes, hiddenNodeIds, stepPx),
        touchPx,
      ),
    edgeThroughNode: skipped.has('edgeThroughNode') ? 0 : lint.countsByCode.EDGE_THROUGH_NODE,
    labelOverlap: skipped.has('labelOverlap') ? 0 : lint.countsByCode.EDGE_LABEL_OVERLAP,
    textOverflow: skipped.has('textOverflow') ? 0 : lint.countsByCode.TEXT_OVERFLOW,
    groupOutside: skipped.has('groupOutside') ? 0 : lint.countsByCode.GROUP_MEMBER_OUTSIDE,
    portCrowding: skipped.has('portCrowding') ? 0 : lint.countsByCode.PORT_CROWDING,
    isolatedNodes: skipped.has('isolatedNodes') ? 0 : lint.countsByCode.ISOLATED_NODE,
    alignmentIssues: skipped.has('alignmentIssues')
      ? 0
      : countAlignmentIssues(project, boxes, hiddenNodeIds, nearMissPx, exactPx),
  };

  const penalties: LayoutScorePenalty[] = [];
  let total = 0;
  for (const metric of PENALTY_METRICS) {
    const count = skipped.has(metric) ? 0 : metrics[metric];
    const weight = weights[metric];
    const points = count > 0 ? roundTo(Math.min(cap, count * weight), 2) : 0;
    total += points;
    penalties.push({ metric, count, weight, points, cap });
  }

  const score = Math.max(0, Math.min(100, roundTo(100 - total, 1)));
  return {
    score,
    grade: gradeForScore(score),
    profile,
    metrics,
    penalties,
    weights,
    rulesVersion: LAYOUT_SCORE_RULES_VERSION,
    lint: {
      ok: lint.ok,
      issueCount: lint.issueCount,
      warningCount: lint.warningCount,
      errorCount: lint.errorCount,
      countsByCode: { ...lint.countsByCode },
    },
  };
}
