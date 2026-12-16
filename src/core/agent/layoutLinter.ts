import type { GroupFrameAnnotation, StickyNoteAnnotation } from '../types/annotations';
import type { CoreEdge, CoreNode, FlowPort, Point, PortSide } from '../types/graph';
import type { FlowProjectFile } from '../types/project';
import {
  computeEdgePathGeometry,
  getPortWorldAnchor,
  getRotatedAABB,
  normalizeRotation,
  resolveNodeRect,
} from '../engine/geometry';
import { resolveNodePorts } from '../registry';
import type { AgentOperation } from './types';

/**
 * 空间布局体检引擎（V2.3 冻结契约）。
 *
 * 设计约束：
 * - 纯函数：只读取 `FlowProjectFile`，不写回、不依赖 DOM、浏览器全局对象或 Store；
 * - 仅复用 `src/core/engine/geometry.ts` 的几何口径（节点矩形、旋转 AABB、端口锚点、连线路径），
 *   保证诊断结论与画布渲染结果一致；
 * - 诊断结果只携带建议，不做任何自动修改；`suggestedOperations` 均为合法 `AgentOperation[]`。
 *
 * 误报排除口径：
 * - 泳道（`core.card.swimlane`）属于背景容器，不参与重叠、穿越、端口与孤立诊断；
 * - 分组框是背景，且折叠分组的隐藏成员不参与几何诊断；
 * - 连线自身起终点节点不参与穿越诊断；
 * - 仅边界贴合（穿透深度不超过 `overlapTolerancePx`）不计为重叠；
 * - 形状图形（`core.shape.*`）与卡片（`core.card.*`）默认豁免孤立节点诊断（可用
 *   `isolatedNodeExemptTypes` 覆盖）。
 *
 * 置信度与严重度口径：
 * - 精确几何（SAT、点内判定）可达 `high`；文本宽度、端口间距、标签尺寸为估算，最高 `medium`；
 * - `NODE_OVERLAP` / `EDGE_THROUGH_NODE` 为 `error`，其余为 `warning`；
 * - `ok` 表示 `issueCount === 0`（无任何结论），警告与错误计数分别由 `warningCount` / `errorCount` 提供。
 */
export type LayoutLintCode =
  | 'NODE_OVERLAP'
  | 'TEXT_OVERFLOW'
  | 'EDGE_THROUGH_NODE'
  | 'EDGE_LABEL_OVERLAP'
  | 'GROUP_MEMBER_OUTSIDE'
  | 'PORT_CROWDING'
  | 'ISOLATED_NODE';

export type LayoutLintSeverity = 'warning' | 'error';

export type LayoutLintConfidence = 'high' | 'medium' | 'low';

export interface LayoutLintIssue {
  code: LayoutLintCode;
  severity: LayoutLintSeverity;
  confidence: LayoutLintConfidence;
  message: string;
  itemIds: string[];
  metrics?: Record<string, number>;
  suggestedOperations?: AgentOperation[];
}

export interface LayoutLintReport {
  ok: boolean;
  issueCount: number;
  warningCount: number;
  errorCount: number;
  countsByCode: Record<LayoutLintCode, number>;
  issues: LayoutLintIssue[];
}

export interface LayoutLintOptions {
  /** 只运行指定诊断码（默认全部 7 类）。 */
  codes?: LayoutLintCode[];
  /** 截断返回的问题数量，便于大图只取前 N 条（默认不截断）。 */
  maxIssues?: number;
  /** 重叠判定容差（像素），不超过该深度视为仅边界贴合。 */
  overlapTolerancePx?: number;
  /** 重叠修复建议的最小分离间距（像素）。 */
  overlapSeparationPx?: number;
  /** 文本溢出判定的相对容差（默认 0.02，即超出 2% 以上才告警）。 */
  textOverflowTolerance?: number;
  /** 连线路径采样间距（像素），越小越精确。 */
  edgeSampleSpacingPx?: number;
  /** 连线穿越节点判定的边界安全边距（像素），路径需进入节点内部超过该距离才计为穿越。 */
  edgeNodeMarginPx?: number;
  /** 连线标签遮挡判定的贴合容差（像素）。 */
  edgeLabelTolerancePx?: number;
  /** 同侧端口最小间距（像素）。 */
  portMinSpacingPx?: number;
  /** 分组包住成员的留白（像素），用于修复建议。 */
  groupPaddingPx?: number;
  /** 关闭孤立节点诊断。 */
  ignoreIsolated?: boolean;
  /** 孤立节点诊断豁免的节点类型；提供后覆盖默认说明性图形豁免列表。 */
  isolatedNodeExemptTypes?: string[];
}

export const LAYOUT_LINT_CODES: LayoutLintCode[] = [
  'NODE_OVERLAP',
  'TEXT_OVERFLOW',
  'EDGE_THROUGH_NODE',
  'EDGE_LABEL_OVERLAP',
  'GROUP_MEMBER_OUTSIDE',
  'PORT_CROWDING',
  'ISOLATED_NODE',
];

const SWIMLANE_NODE_TYPE = 'core.card.swimlane';

/** 默认视为纯说明性的节点前缀：形状图形与卡片（结构/媒体）不参与孤立节点诊断。 */
const DECORATIVE_NODE_TYPE_PREFIXES = ['core.shape.', 'core.card.'];

/** 标题即图形内文字的节点：文本在形状内部居中排布。 */
const SHAPE_TEXT_NODE_TYPES = new Set([
  'core.shape.rect',
  'core.shape.ellipse',
  'core.shape.diamond',
  'core.shape.text',
  'core.shape.parallelogram',
  'core.shape.subprocess',
  'core.shape.document',
  'core.shape.callout',
]);

/** 流程节点：标题位于卡片首行，左侧有图标位、下方可能还有端口标签行。 */
const FLOW_NODE_TYPES = new Set([
  'core.input',
  'core.process',
  'core.condition',
  'core.merge',
  'core.output',
  'core.multiport',
]);

const LINE_HEIGHT_RATIO = 1.375;
const MAX_EDGE_SAMPLES = 480;
const EDGE_LABEL_FONT_SIZE = 11;
const EDGE_LABEL_MAX_WIDTH = 260;
const EDGE_LABEL_HEIGHT = 22;

const DEFAULT_OVERLAP_TOLERANCE_PX = 0.5;
const DEFAULT_OVERLAP_SEPARATION_PX = 24;
const DEFAULT_TEXT_OVERFLOW_TOLERANCE = 0.02;
const DEFAULT_EDGE_SAMPLE_SPACING_PX = 8;
const DEFAULT_EDGE_NODE_MARGIN_PX = 3;
const DEFAULT_EDGE_LABEL_TOLERANCE_PX = 2;
const DEFAULT_PORT_MIN_SPACING_PX = 16;
const DEFAULT_GROUP_PADDING_PX = 12;

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface NodeGeometry {
  node: CoreNode;
  rect: { x: number; y: number; width: number; height: number };
  rotation: number;
  box: Box;
  polygon: Point[];
}

interface ResolvedOptions {
  codes: LayoutLintCode[];
  maxIssues: number;
  overlapTolerancePx: number;
  overlapSeparationPx: number;
  textOverflowTolerance: number;
  edgeSampleSpacingPx: number;
  edgeNodeMarginPx: number;
  edgeLabelTolerancePx: number;
  portMinSpacingPx: number;
  groupPaddingPx: number;
  ignoreIsolated: boolean;
  isolatedNodeExemptTypes: Set<string> | null;
}

interface LintContext {
  edges: CoreEdge[];
  groups: GroupFrameAnnotation[];
  stickyNotes: StickyNoteAnnotation[];
  nodeOrder: Map<string, number>;
  hiddenNodeIds: Set<string>;
  foreground: NodeGeometry[];
  geometryById: Map<string, NodeGeometry>;
  options: ResolvedOptions;
  issues: LayoutLintIssue[];
}

function resolveOptions(options: LayoutLintOptions): ResolvedOptions {
  const requested = options.codes && options.codes.length > 0
    ? LAYOUT_LINT_CODES.filter((code) => options.codes!.includes(code))
    : [...LAYOUT_LINT_CODES];
  return {
    codes: requested,
    maxIssues: options.maxIssues ?? Number.POSITIVE_INFINITY,
    overlapTolerancePx: options.overlapTolerancePx ?? DEFAULT_OVERLAP_TOLERANCE_PX,
    overlapSeparationPx: options.overlapSeparationPx ?? DEFAULT_OVERLAP_SEPARATION_PX,
    textOverflowTolerance: options.textOverflowTolerance ?? DEFAULT_TEXT_OVERFLOW_TOLERANCE,
    edgeSampleSpacingPx: options.edgeSampleSpacingPx ?? DEFAULT_EDGE_SAMPLE_SPACING_PX,
    edgeNodeMarginPx: options.edgeNodeMarginPx ?? DEFAULT_EDGE_NODE_MARGIN_PX,
    edgeLabelTolerancePx: options.edgeLabelTolerancePx ?? DEFAULT_EDGE_LABEL_TOLERANCE_PX,
    portMinSpacingPx: options.portMinSpacingPx ?? DEFAULT_PORT_MIN_SPACING_PX,
    groupPaddingPx: options.groupPaddingPx ?? DEFAULT_GROUP_PADDING_PX,
    ignoreIsolated: options.ignoreIsolated ?? false,
    isolatedNodeExemptTypes: options.isolatedNodeExemptTypes
      ? new Set(options.isolatedNodeExemptTypes)
      : null,
  };
}

function compareIds(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function roundTo(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function createEmptyCounts(): Record<LayoutLintCode, number> {
  return {
    NODE_OVERLAP: 0,
    TEXT_OVERFLOW: 0,
    EDGE_THROUGH_NODE: 0,
    EDGE_LABEL_OVERLAP: 0,
    GROUP_MEMBER_OUTSIDE: 0,
    PORT_CROWDING: 0,
    ISOLATED_NODE: 0,
  };
}

function buildPolygon(rect: { x: number; y: number; width: number; height: number }, rotation: number): Point[] {
  const width = Math.max(0, rect.width);
  const height = Math.max(0, rect.height);
  const centerX = rect.x + width / 2;
  const centerY = rect.y + height / 2;
  const radians = (normalizeRotation(rotation) * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  return [
    { x: -halfWidth, y: -halfHeight },
    { x: halfWidth, y: -halfHeight },
    { x: halfWidth, y: halfHeight },
    { x: -halfWidth, y: halfHeight },
  ].map((corner) => ({
    x: centerX + corner.x * cos - corner.y * sin,
    y: centerY + corner.x * sin + corner.y * cos,
  }));
}

function toBox(aabb: { minX: number; minY: number; maxX: number; maxY: number }): Box {
  return { minX: aabb.minX, minY: aabb.minY, maxX: aabb.maxX, maxY: aabb.maxY };
}

function buildNodeGeometry(node: CoreNode): NodeGeometry {
  const rect = resolveNodeRect(node);
  const rotation = normalizeRotation(node.rotation);
  return {
    node,
    rect,
    rotation,
    box: toBox(getRotatedAABB(rect, rotation)),
    polygon: buildPolygon(rect, rotation),
  };
}

function boxesOverlap(a: Box, b: Box): boolean {
  return a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
}

function boxContainsBox(outer: Box, inner: Box, tolerance: number): boolean {
  return inner.minX >= outer.minX - tolerance
    && inner.minY >= outer.minY - tolerance
    && inner.maxX <= outer.maxX + tolerance
    && inner.maxY <= outer.maxY + tolerance;
}

function boxOfRect(rect: { x: number; y: number; width: number; height: number }): Box {
  return { minX: rect.x, minY: rect.y, maxX: rect.x + rect.width, maxY: rect.y + rect.height };
}

function projectPolygon(polygon: Point[], axis: Point): { min: number; max: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const point of polygon) {
    const value = point.x * axis.x + point.y * axis.y;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return { min, max };
}

/**
 * 精确 SAT 相交深度：返回两个凸多边形在所有分离轴上的最小穿透距离。
 * 返回 0 表示分离或仅边界贴合（不误报）。
 */
function satPenetration(a: Point[], b: Point[]): number {
  let minOverlap = Number.POSITIVE_INFINITY;
  for (const polygon of [a, b]) {
    for (let index = 0; index < polygon.length; index += 1) {
      const start = polygon[index];
      const end = polygon[(index + 1) % polygon.length];
      const edgeX = end.x - start.x;
      const edgeY = end.y - start.y;
      const length = Math.hypot(edgeX, edgeY);
      if (length < 1e-9) continue;
      const axis: Point = { x: -edgeY / length, y: edgeX / length };
      const projectedA = projectPolygon(a, axis);
      const projectedB = projectPolygon(b, axis);
      const overlap = Math.min(projectedA.max, projectedB.max) - Math.max(projectedA.min, projectedB.min);
      if (overlap <= 0) return 0;
      if (overlap < minOverlap) minOverlap = overlap;
    }
  }
  return Number.isFinite(minOverlap) ? minOverlap : 0;
}

function containsPoint(polygon: Point[], point: Point): boolean {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const current = polygon[index];
    const before = polygon[previous];
    if ((current.y > point.y) === (before.y > point.y)) continue;
    const crossing = ((before.x - current.x) * (point.y - current.y)) / (before.y - current.y) + current.x;
    if (point.x < crossing) inside = !inside;
  }
  return inside;
}

function distanceToSegment(point: Point, start: Point, end: Point): number {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  if (lengthSquared < 1e-12) return Math.hypot(point.x - start.x, point.y - start.y);
  const raw = ((point.x - start.x) * deltaX + (point.y - start.y) * deltaY) / lengthSquared;
  const t = Math.max(0, Math.min(1, raw));
  return Math.hypot(point.x - (start.x + deltaX * t), point.y - (start.y + deltaY * t));
}

/** 采样点进入节点多边形内部的深度（到边界的最近距离）；在外部返回 0。 */
function polygonPenetration(polygon: Point[], point: Point): number {
  if (!containsPoint(polygon, point)) return 0;
  let nearest = Number.POSITIVE_INFINITY;
  for (let index = 0; index < polygon.length; index += 1) {
    const distance = distanceToSegment(point, polygon[index], polygon[(index + 1) % polygon.length]);
    if (distance < nearest) nearest = distance;
  }
  return Number.isFinite(nearest) ? nearest : 0;
}

const WIDE_CHAR_RANGES: Array<[number, number]> = [
  [0x1100, 0x115f],
  [0x2e80, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f],
  [0x1f900, 0x1f9ff],
  [0x20000, 0x3fffd],
];

function isWideCodePoint(codePoint: number): boolean {
  for (const [start, end] of WIDE_CHAR_RANGES) {
    if (codePoint >= start && codePoint <= end) return true;
  }
  return false;
}

/** 单字符宽度估算（em 单位）：CJK/全角/emoji 记 1em，拉丁字符按字形宽度分档。 */
function charAdvanceEm(char: string): number {
  const codePoint = char.codePointAt(0) ?? 0;
  if (isWideCodePoint(codePoint)) return 1;
  if (char === ' ') return 0.32;
  if ("iljI|!.,:;'`₀₁₂".includes(char)) return 0.31;
  if ('WMQ@%&'.includes(char)) return 0.86;
  if (char >= 'A' && char <= 'Z') return 0.66;
  if (char >= '0' && char <= '9') return 0.56;
  return 0.53;
}

function estimateTextWidth(text: string, fontSize: number): number {
  let em = 0;
  for (const char of text) em += charAdvanceEm(char);
  return em * fontSize;
}

/** 换行 token 化：CJK 逐字可断，西文按词成组，空白单独成 token。 */
function tokenizeForWrap(text: string): string[] {
  const tokens: string[] = [];
  let buffer = '';
  const flush = () => {
    if (buffer.length > 0) {
      tokens.push(buffer);
      buffer = '';
    }
  };
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (char === ' ') {
      flush();
      tokens.push(' ');
      continue;
    }
    if (isWideCodePoint(codePoint)) {
      flush();
      tokens.push(char);
      continue;
    }
    buffer += char;
  }
  flush();
  return tokens;
}

interface TextBlockMeasurement {
  lines: number;
  requiredHeight: number;
  longestLineWidth: number;
  widestTokenWidth: number;
}

function measureTextBlock(text: string, fontSize: number, maxWidth: number): TextBlockMeasurement {
  const hardLines = text.split(/\r?\n/);
  const available = Math.max(8, maxWidth);
  let lines = 0;
  let longestLineWidth = 0;
  let widestTokenWidth = 0;

  for (const hardLine of hardLines) {
    const tokens = tokenizeForWrap(hardLine);
    if (tokens.length === 0) {
      lines += 1;
      continue;
    }
    let lineWidth = 0;
    let lineStarted = false;
    for (const token of tokens) {
      const tokenWidth = estimateTextWidth(token, fontSize);
      if (tokenWidth > widestTokenWidth) widestTokenWidth = tokenWidth;
      if (tokenWidth > available) {
        if (lineStarted) {
          lines += 1;
          longestLineWidth = Math.max(longestLineWidth, lineWidth);
        }
        lines += 1;
        longestLineWidth = Math.max(longestLineWidth, tokenWidth);
        lineWidth = 0;
        lineStarted = false;
        continue;
      }
      if (lineStarted && lineWidth + tokenWidth > available) {
        lines += 1;
        longestLineWidth = Math.max(longestLineWidth, lineWidth);
        lineWidth = tokenWidth;
      } else {
        lineWidth += tokenWidth;
      }
      lineStarted = true;
    }
    if (lineStarted) {
      lines += 1;
      longestLineWidth = Math.max(longestLineWidth, lineWidth);
    }
  }

  const totalLines = Math.max(1, lines);
  return {
    lines: totalLines,
    requiredHeight: totalLines * fontSize * LINE_HEIGHT_RATIO,
    longestLineWidth,
    widestTokenWidth,
  };
}

function readFontSize(node: CoreNode): number {
  const raw = node.data.customProps?.fontSize;
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(11, Math.min(48, raw));
  return 14;
}

/** 标题文本可用区域的内边距；返回 null 表示该节点类型不做文本溢出诊断。 */
function resolveTitleArea(node: CoreNode): { paddingX: number; paddingY: number } | null {
  if (node.type === 'core.shape.text') return { paddingX: 16, paddingY: 8 };
  if (SHAPE_TEXT_NODE_TYPES.has(node.type)) return { paddingX: 24, paddingY: 16 };
  if (node.type === 'core.custom') return { paddingX: 40, paddingY: 48 };
  if (FLOW_NODE_TYPES.has(node.type)) return { paddingX: 56, paddingY: 44 };
  return null;
}

const PATH_TOKEN_PATTERN = /([MLCQZmlcqz])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;

function tokenizePathData(pathData: string): Array<string | number> {
  const tokens: Array<string | number> = [];
  PATH_TOKEN_PATTERN.lastIndex = 0;
  let match = PATH_TOKEN_PATTERN.exec(pathData);
  while (match !== null) {
    tokens.push(match[1] !== undefined ? match[1] : Number(match[2]));
    match = PATH_TOKEN_PATTERN.exec(pathData);
  }
  return tokens;
}

function lerpPoint(start: Point, end: Point, t: number): Point {
  return { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t };
}

function cubicPoint(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const inverse = 1 - t;
  const a = inverse * inverse * inverse;
  const b = 3 * inverse * inverse * t;
  const c = 3 * inverse * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

function quadPoint(p0: Point, p1: Point, p2: Point, t: number): Point {
  const inverse = 1 - t;
  const a = inverse * inverse;
  const b = 2 * inverse * t;
  const c = t * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x,
    y: a * p0.y + b * p1.y + c * p2.y,
  };
}

/**
 * 将 SVG path 展开成折线（曲线按固定步长细分）。
 * 直接复用 `computeEdgePathGeometry` 生成的 path，因此与画布渲染的连线完全一致。
 */
function pathToPolyline(pathData: string): Point[] {
  const tokens = tokenizePathData(pathData);
  const polyline: Point[] = [];
  let current: Point = { x: 0, y: 0 };
  let command = '';
  let index = 0;

  const read = (): number => {
    const value = tokens[index];
    index += 1;
    return typeof value === 'number' ? value : Number.NaN;
  };

  while (index < tokens.length) {
    const token = tokens[index];
    if (typeof token === 'string') {
      command = token;
      index += 1;
      continue;
    }
    const relative = command === command.toLowerCase();
    const base = relative ? current : { x: 0, y: 0 };
    if (command === 'M' || command === 'm' || command === 'L' || command === 'l') {
      const x = read();
      const y = read();
      if (!Number.isFinite(x) || !Number.isFinite(y)) break;
      current = { x: base.x + x, y: base.y + y };
      polyline.push(current);
      if (command === 'M' || command === 'm') command = relative ? 'l' : 'L';
      continue;
    }
    if (command === 'C' || command === 'c') {
      const c1x = read();
      const c1y = read();
      const c2x = read();
      const c2y = read();
      const x = read();
      const y = read();
      if (![c1x, c1y, c2x, c2y, x, y].every((value) => Number.isFinite(value))) break;
      const from = current;
      const control1: Point = { x: base.x + c1x, y: base.y + c1y };
      const control2: Point = { x: base.x + c2x, y: base.y + c2y };
      const end: Point = { x: base.x + x, y: base.y + y };
      for (let step = 1; step <= 16; step += 1) {
        polyline.push(cubicPoint(from, control1, control2, end, step / 16));
      }
      current = end;
      continue;
    }
    if (command === 'Q' || command === 'q') {
      const cx = read();
      const cy = read();
      const x = read();
      const y = read();
      if (![cx, cy, x, y].every((value) => Number.isFinite(value))) break;
      const from = current;
      const control: Point = { x: base.x + cx, y: base.y + cy };
      const end: Point = { x: base.x + x, y: base.y + y };
      for (let step = 1; step <= 8; step += 1) {
        polyline.push(quadPoint(from, control, end, step / 8));
      }
      current = end;
      continue;
    }
    command = '';
    index += 1;
  }

  return polyline;
}

/** 按弧长重采样折线，控制单条连线的检测点数量。 */
function resamplePolyline(polyline: Point[], spacing: number): Point[] {
  if (polyline.length === 0) return [];
  if (polyline.length === 1) return [polyline[0]];
  let totalLength = 0;
  for (let index = 1; index < polyline.length; index += 1) {
    totalLength += Math.hypot(polyline[index].x - polyline[index - 1].x, polyline[index].y - polyline[index - 1].y);
  }
  if (totalLength < 1e-6) return [polyline[0]];
  const step = Math.max(spacing, totalLength / MAX_EDGE_SAMPLES, 1);
  const samples: Point[] = [polyline[0]];
  let travelled = 0;
  let nextSample = step;
  for (let index = 1; index < polyline.length; index += 1) {
    const start = polyline[index - 1];
    const end = polyline[index];
    const segmentLength = Math.hypot(end.x - start.x, end.y - start.y);
    if (segmentLength < 1e-9) continue;
    while (nextSample <= travelled + segmentLength + 1e-9) {
      samples.push(lerpPoint(start, end, (nextSample - travelled) / segmentLength));
      nextSample += step;
    }
    travelled += segmentLength;
  }
  const last = polyline[polyline.length - 1];
  const tail = samples[samples.length - 1];
  if (Math.hypot(last.x - tail.x, last.y - tail.y) > 1e-6) samples.push(last);
  return samples;
}

function samplePath(pathData: string, spacing: number): Point[] {
  return resamplePolyline(pathToPolyline(pathData), spacing);
}
function titleOf(node: CoreNode): string {
  const title = typeof node.data.title === 'string' ? node.data.title.trim() : '';
  return title.length > 0 ? title : node.id;
}

function collectHiddenNodeIds(groups: GroupFrameAnnotation[]): Set<string> {
  const hidden = new Set<string>();
  for (const group of groups) {
    if (!group.collapsed) continue;
    for (const id of group.memberNodeIds) hidden.add(id);
  }
  return hidden;
}

/** 与 `AnnotatedEdge.resolvePort` 保持一致：未知 handle 回退到首个端口，再回退到默认端口。 */
function resolveEdgePort(
  ports: FlowPort[],
  handleId: string | null | undefined,
  kind: 'input' | 'output',
): FlowPort {
  if (handleId) {
    const matched = ports.find((port) => port.id === handleId);
    if (matched) return matched;
  }
  if (ports.length > 0) return ports[0];
  return {
    id: handleId ?? (kind === 'input' ? 'in' : 'out'),
    position: kind === 'input' ? 'left' : 'right',
  };
}

interface EdgeGeometry {
  edge: CoreEdge;
  source: CoreNode;
  target: CoreNode;
  svgPath: string;
  labelPoint: Point;
}

function resolveEdgeGeometry(ctx: LintContext, edge: CoreEdge): EdgeGeometry | null {
  const source = ctx.geometryById.get(edge.source);
  const target = ctx.geometryById.get(edge.target);
  if (!source || !target) return null;
  if (ctx.hiddenNodeIds.has(source.node.id) || ctx.hiddenNodeIds.has(target.node.id)) return null;
  const sourcePorts = resolveNodePorts(source.node).outputs;
  const targetPorts = resolveNodePorts(target.node).inputs;
  const sourcePort = resolveEdgePort(sourcePorts, edge.sourceHandle, 'output');
  const targetPort = resolveEdgePort(targetPorts, edge.targetHandle, 'input');
  const sourceAnchor = getPortWorldAnchor(source.node, sourcePort, 'output', sourcePorts);
  const targetAnchor = getPortWorldAnchor(target.node, targetPort, 'input', targetPorts);
  const computed = computeEdgePathGeometry(sourceAnchor, targetAnchor, edge.pathStyle ?? 'bezier');
  return {
    edge,
    source: source.node,
    target: target.node,
    svgPath: computed.svgPath,
    labelPoint: computed.labelPoint,
  };
}

function orderPair(
  ctx: LintContext,
  a: NodeGeometry,
  b: NodeGeometry,
): [NodeGeometry, NodeGeometry] {
  const indexA = ctx.nodeOrder.get(a.node.id) ?? 0;
  const indexB = ctx.nodeOrder.get(b.node.id) ?? 0;
  return indexA <= indexB ? [a, b] : [b, a];
}

function boxArea(box: Box): number {
  return Math.max(1, box.maxX - box.minX) * Math.max(1, box.maxY - box.minY);
}

/**
 * 最小位移分离建议：把面积更小的一侧推到四个方向中最近的一侧，并逐个候选校验：
 * 不能产生新的重叠、不能把分组内成员推离分组框、位移不得脱离节点自身尺度。
 * 任一候选都不可行时不给建议（宁缺毋滥）。
 */
function buildOverlapSeparationOperations(
  ctx: LintContext,
  first: NodeGeometry,
  second: NodeGeometry,
): AgentOperation[] | undefined {
  const firstArea = boxArea(first.box);
  const secondArea = boxArea(second.box);
  let mover = first;
  let anchor = second;
  if (firstArea > secondArea) {
    mover = second;
    anchor = first;
  } else if (firstArea === secondArea) {
    const [earlier, later] = orderPair(ctx, first, second);
    mover = later;
    anchor = earlier;
  }

  const gap = ctx.options.overlapSeparationPx;
  const centerDeltaX = (mover.box.minX + mover.box.maxX) - (anchor.box.minX + anchor.box.maxX);
  const centerDeltaY = (mover.box.minY + mover.box.maxY) - (anchor.box.minY + anchor.box.maxY);
  const maxShift = Math.max(mover.rect.width, mover.rect.height) * 2 + gap;
  const candidates = [
    { deltaX: anchor.box.maxX - mover.box.minX + gap, deltaY: 0, preferred: centerDeltaX >= 0 },
    { deltaX: anchor.box.minX - mover.box.maxX - gap, deltaY: 0, preferred: centerDeltaX < 0 },
    { deltaX: 0, deltaY: anchor.box.maxY - mover.box.minY + gap, preferred: centerDeltaY >= 0 },
    { deltaX: 0, deltaY: anchor.box.minY - mover.box.maxY - gap, preferred: centerDeltaY < 0 },
  ]
    .map((candidate) => ({ ...candidate, cost: Math.abs(candidate.deltaX) + Math.abs(candidate.deltaY) }))
    .filter((candidate) => candidate.cost <= maxShift)
    .sort((a, b) => (a.cost - b.cost) || (Number(b.preferred) - Number(a.preferred)));

  const memberGroups = ctx.groups.filter(
    (group) => !group.collapsed && group.memberNodeIds.includes(mover.node.id),
  );

  for (const candidate of candidates) {
    const nextPosition = {
      x: roundTo(mover.node.position.x + candidate.deltaX),
      y: roundTo(mover.node.position.y + candidate.deltaY),
    };
    const nextRect = {
      x: nextPosition.x,
      y: nextPosition.y,
      width: mover.rect.width,
      height: mover.rect.height,
    };
    const nextBox = toBox(getRotatedAABB(nextRect, mover.rotation));
    const nextPolygon = buildPolygon(nextRect, mover.rotation);

    let blocked = false;
    for (const other of ctx.foreground) {
      if (other.node.id === mover.node.id) continue;
      if (!boxesOverlap(nextBox, other.box)) continue;
      if (satPenetration(nextPolygon, other.polygon) > ctx.options.overlapTolerancePx) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    for (const group of memberGroups) {
      if (!boxContainsBox(boxOfRect(group), nextBox, 0.5)) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;

    return [{ op: 'updateNode', id: mover.node.id, patch: { position: nextPosition } }];
  }
  return undefined;
}

function checkNodeOverlap(ctx: LintContext): void {
  if (ctx.foreground.length < 2) return;
  const sorted = [...ctx.foreground].sort(
    (a, b) => (a.box.minX - b.box.minX)
      || (a.box.minY - b.box.minY)
      || compareIds(a.node.id, b.node.id),
  );
  let activeStart = 0;
  for (let index = 1; index < sorted.length; index += 1) {
    const current = sorted[index];
    while (activeStart < index && sorted[activeStart].box.maxX <= current.box.minX) activeStart += 1;
    for (let other = activeStart; other < index; other += 1) {
      const candidate = sorted[other];
      if (candidate.box.maxX <= current.box.minX) continue;
      if (!boxesOverlap(candidate.box, current.box)) continue;
      const penetration = satPenetration(candidate.polygon, current.polygon);
      if (penetration <= ctx.options.overlapTolerancePx) continue;
      const [earlier, later] = orderPair(ctx, candidate, current);
      const issue: LayoutLintIssue = {
        code: 'NODE_OVERLAP',
        severity: 'error',
        confidence: penetration >= 2 ? 'high' : 'medium',
        message: `节点「${titleOf(earlier.node)}」与「${titleOf(later.node)}」重叠约 ${roundTo(penetration, 1)}px`,
        itemIds: [earlier.node.id, later.node.id],
        metrics: { overlapDepthPx: roundTo(penetration, 2) },
      };
      const operations = buildOverlapSeparationOperations(ctx, candidate, current);
      if (operations) issue.suggestedOperations = operations;
      ctx.issues.push(issue);
    }
  }
}

function checkTextOverflow(ctx: LintContext): void {
  for (const geometry of ctx.foreground) {
    const node = geometry.node;
    const area = resolveTitleArea(node);
    if (!area) continue;
    const title = typeof node.data.title === 'string' ? node.data.title : '';
    if (title.trim().length === 0) continue;

    const fontSize = readFontSize(node);
    const availableWidth = Math.max(8, geometry.rect.width - area.paddingX);
    const availableHeight = Math.max(8, geometry.rect.height - area.paddingY);
    const measurement = measureTextBlock(title, fontSize, availableWidth);
    const heightRatio = measurement.requiredHeight / availableHeight;
    const widthRatio = measurement.widestTokenWidth / availableWidth;
    const ratio = Math.max(heightRatio, widthRatio);
    if (ratio <= 1 + ctx.options.textOverflowTolerance) continue;

    const widthDriven = widthRatio >= heightRatio;
    const message = widthDriven
      ? `节点「${titleOf(node)}」标题行宽约 ${Math.round(measurement.widestTokenWidth)}px，超出可用宽度 ${Math.round(availableWidth)}px`
      : `节点「${titleOf(node)}」标题预计 ${measurement.lines} 行（约 ${Math.round(measurement.requiredHeight)}px），超出可用高度 ${Math.round(availableHeight)}px`;

    const patch: { width?: number; height?: number } = {};
    if (heightRatio > 1) patch.height = Math.ceil(measurement.requiredHeight + area.paddingY + 2);
    if (widthRatio > 1) patch.width = Math.ceil(measurement.widestTokenWidth + area.paddingX + 2);

    const issue: LayoutLintIssue = {
      code: 'TEXT_OVERFLOW',
      severity: 'warning',
      confidence: ratio >= 1.3 ? 'medium' : 'low',
      message,
      itemIds: [node.id],
      metrics: {
        estimatedLines: measurement.lines,
        fontSize,
        availableWidthPx: roundTo(availableWidth, 1),
        availableHeightPx: roundTo(availableHeight, 1),
        requiredHeightPx: roundTo(measurement.requiredHeight, 1),
        requiredWidthPx: roundTo(measurement.widestTokenWidth, 1),
        overflowRatio: roundTo(ratio, 3),
      },
    };
    if (Object.keys(patch).length > 0) {
      issue.suggestedOperations = [{ op: 'updateNode', id: node.id, patch }];
    }
    ctx.issues.push(issue);
  }
}

function checkEdgesThroughNodes(ctx: LintContext): void {
  for (const edge of ctx.edges) {
    const resolved = resolveEdgeGeometry(ctx, edge);
    if (!resolved) continue;
    const samples = samplePath(resolved.svgPath, ctx.options.edgeSampleSpacingPx);
    if (samples.length === 0) continue;

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const point of samples) {
      if (point.x < minX) minX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.x > maxX) maxX = point.x;
      if (point.y > maxY) maxY = point.y;
    }
    const sampleBox: Box = { minX, minY, maxX, maxY };

    for (const geometry of ctx.foreground) {
      if (geometry.node.id === resolved.source.id || geometry.node.id === resolved.target.id) continue;
      if (!boxesOverlap(sampleBox, geometry.box)) continue;
      let deepest = 0;
      for (const point of samples) {
        if (point.x < geometry.box.minX || point.x > geometry.box.maxX) continue;
        if (point.y < geometry.box.minY || point.y > geometry.box.maxY) continue;
        const penetration = polygonPenetration(geometry.polygon, point);
        if (penetration > deepest) deepest = penetration;
      }
      if (deepest <= ctx.options.edgeNodeMarginPx) continue;
      ctx.issues.push({
        code: 'EDGE_THROUGH_NODE',
        severity: 'error',
        confidence: deepest >= 8 ? 'high' : 'medium',
        message: `连线 ${resolved.source.id} → ${resolved.target.id} 穿过节点「${titleOf(geometry.node)}」（进入约 ${roundTo(deepest, 1)}px）`,
        itemIds: [edge.id, geometry.node.id],
        metrics: { penetrationDepthPx: roundTo(deepest, 2) },
      });
    }
  }
}

function checkEdgeLabelOverlap(ctx: LintContext): void {
  const labels: Array<{ edge: CoreEdge; box: Box }> = [];
  for (const edge of ctx.edges) {
    const label = typeof edge.label === 'string' ? edge.label.trim() : '';
    if (label.length === 0) continue;
    const resolved = resolveEdgeGeometry(ctx, edge);
    if (!resolved) continue;
    const width = Math.min(EDGE_LABEL_MAX_WIDTH, estimateTextWidth(label, EDGE_LABEL_FONT_SIZE) * 1.03 + 22);
    const height = EDGE_LABEL_HEIGHT;
    labels.push({
      edge,
      box: {
        minX: resolved.labelPoint.x - width / 2,
        minY: resolved.labelPoint.y - height / 2,
        maxX: resolved.labelPoint.x + width / 2,
        maxY: resolved.labelPoint.y + height / 2,
      },
    });
  }
  if (labels.length < 2) return;

  const sorted = [...labels].sort((a, b) => (a.box.minX - b.box.minX) || compareIds(a.edge.id, b.edge.id));
  let activeStart = 0;
  for (let index = 1; index < sorted.length; index += 1) {
    const current = sorted[index];
    while (activeStart < index && sorted[activeStart].box.maxX <= current.box.minX) activeStart += 1;
    for (let other = activeStart; other < index; other += 1) {
      const candidate = sorted[other];
      if (candidate.box.maxX <= current.box.minX) continue;
      const overlapX = Math.min(candidate.box.maxX, current.box.maxX) - Math.max(candidate.box.minX, current.box.minX);
      const overlapY = Math.min(candidate.box.maxY, current.box.maxY) - Math.max(candidate.box.minY, current.box.minY);
      if (overlapX <= ctx.options.edgeLabelTolerancePx) continue;
      if (overlapY <= ctx.options.edgeLabelTolerancePx) continue;
      const ordered = (ctx.nodeOrder.get(candidate.edge.source) ?? 0) <= (ctx.nodeOrder.get(current.edge.source) ?? 0)
        ? [candidate.edge, current.edge]
        : [current.edge, candidate.edge];
      ctx.issues.push({
        code: 'EDGE_LABEL_OVERLAP',
        severity: 'warning',
        confidence: 'medium',
        message: `连线标签「${String(ordered[0].label ?? '')}」与「${String(ordered[1].label ?? '')}」互相遮挡`,
        itemIds: [ordered[0].id, ordered[1].id],
        metrics: {
          overlapWidthPx: roundTo(overlapX, 1),
          overlapHeightPx: roundTo(overlapY, 1),
        },
      });
    }
  }
}

function checkGroupMembersOutside(ctx: LintContext): void {
  const stickyById = new Map(ctx.stickyNotes.map((sticky) => [sticky.id, sticky]));
  for (const group of ctx.groups) {
    if (group.collapsed) continue;
    const groupBox = boxOfRect(group);
    const members: Array<{ id: string; box: Box }> = [];
    for (const id of group.memberNodeIds) {
      const geometry = ctx.geometryById.get(id);
      if (!geometry || ctx.hiddenNodeIds.has(id)) continue;
      members.push({ id, box: geometry.box });
    }
    for (const id of group.memberStickyIds) {
      const sticky = stickyById.get(id);
      if (!sticky) continue;
      members.push({ id, box: toBox(getRotatedAABB(sticky, sticky.rotation)) });
    }
    if (members.length === 0) continue;

    const outside = members.filter((member) => !boxContainsBox(groupBox, member.box, 0.5));
    if (outside.length === 0) continue;

    let minX = groupBox.minX;
    let minY = groupBox.minY;
    let maxX = groupBox.maxX;
    let maxY = groupBox.maxY;
    for (const member of members) {
      if (member.box.minX < minX) minX = member.box.minX;
      if (member.box.minY < minY) minY = member.box.minY;
      if (member.box.maxX > maxX) maxX = member.box.maxX;
      if (member.box.maxY > maxY) maxY = member.box.maxY;
    }

    const padding = ctx.options.groupPaddingPx;
    const nextX = Math.floor(minX - padding);
    const nextY = Math.floor(minY - padding);
    const nextWidth = Math.ceil(maxX + padding) - nextX;
    const nextHeight = Math.ceil(maxY + padding) - nextY;

    const issue: LayoutLintIssue = {
      code: 'GROUP_MEMBER_OUTSIDE',
      severity: 'warning',
      confidence: 'high',
      message: `分组「${group.title}」有 ${outside.length} 个成员超出分组边界，建议扩展分组框`,
      itemIds: [group.id, ...outside.map((member) => member.id)],
      metrics: {
        outsideCount: outside.length,
        memberCount: members.length,
      },
    };
    const unchanged = Math.abs(nextX - group.x) <= 0.5
      && Math.abs(nextY - group.y) <= 0.5
      && Math.abs(nextWidth - group.width) <= 0.5
      && Math.abs(nextHeight - group.height) <= 0.5;
    if (!unchanged) {
      issue.suggestedOperations = [{
        op: 'updateGroup',
        id: group.id,
        patch: { x: nextX, y: nextY, width: nextWidth, height: nextHeight },
      }];
    }
    ctx.issues.push(issue);
  }
}
const PORT_SIDES: PortSide[] = ['left', 'right', 'top', 'bottom'];

const PORT_SIDE_LABELS: Record<PortSide, string> = {
  left: '左',
  right: '右',
  top: '上',
  bottom: '下',
};

interface PortEntry {
  port: FlowPort;
  kind: 'input' | 'output';
  side: PortSide;
}

function checkPortCrowding(ctx: LintContext): void {
  for (const geometry of ctx.foreground) {
    const node = geometry.node;
    const ports = resolveNodePorts(node);
    const entries: PortEntry[] = [
      ...ports.inputs.map((port) => ({
        port,
        kind: 'input' as const,
        side: (port.position ?? 'left') as PortSide,
      })),
      ...ports.outputs.map((port) => ({
        port,
        kind: 'output' as const,
        side: (port.position ?? 'right') as PortSide,
      })),
    ];
    if (entries.length < 2) continue;

    for (const side of PORT_SIDES) {
      const sameSide = entries.filter((entry) => entry.side === side);
      if (sameSide.length < 2) continue;
      const anchors = sameSide.map((entry) => ({
        entry,
        anchor: getPortWorldAnchor(
          node,
          entry.port,
          entry.kind,
          entry.kind === 'input' ? ports.inputs : ports.outputs,
        ),
      }));
      const verticalSide = side === 'left' || side === 'right';
      const axisSize = verticalSide ? geometry.rect.height : geometry.rect.width;
      // 排序与间距一律用端口在本侧的百分比位置换算，旋转节点不会因为世界坐标投影而误报。
      const ordered = [...anchors].sort(
        (a, b) => (a.anchor.localPercent - b.anchor.localPercent)
          || compareIds(a.entry.port.id, b.entry.port.id),
      );
      let minGap = Number.POSITIVE_INFINITY;
      for (let index = 1; index < ordered.length; index += 1) {
        const gap = ((ordered[index].anchor.localPercent - ordered[index - 1].anchor.localPercent) / 100) * axisSize;
        if (gap < minGap) minGap = gap;
      }
      // 0.5px 容差：修复建议把间距拉到阈值时，避免浮点误差导致重复告警。
      if (!(minGap < ctx.options.portMinSpacingPx - 0.5)) continue;
      const requiredSize = Math.ceil(ctx.options.portMinSpacingPx * (ordered.length + 1));
      const hasExplicitOffset = ordered.some(
        (item) => typeof item.entry.port.offset === 'number' && Number.isFinite(item.entry.port.offset),
      );

      const operations: AgentOperation[] = [];
      if (hasExplicitOffset) {
        const total = ordered.length;
        for (let index = 0; index < total; index += 1) {
          const item = ordered[index];
          operations.push({
            op: 'setNodePortPosition',
            nodeId: node.id,
            kind: item.entry.kind,
            portId: item.entry.port.id,
            position: side,
            offset: roundTo(((index + 1) / (total + 1)) * 100, 2),
          });
        }
      }
      if (requiredSize > axisSize + 0.5) {
        operations.unshift({
          op: 'updateNode',
          id: node.id,
          patch: verticalSide ? { height: requiredSize } : { width: requiredSize },
        });
      }

      const issue: LayoutLintIssue = {
        code: 'PORT_CROWDING',
        severity: 'warning',
        confidence: 'medium',
        message: `节点「${titleOf(node)}」${PORT_SIDE_LABELS[side]}侧 ${ordered.length} 个端口最小间距约 ${roundTo(minGap, 1)}px，低于 ${ctx.options.portMinSpacingPx}px`,
        itemIds: [node.id],
        metrics: {
          portCount: ordered.length,
          minGapPx: roundTo(minGap, 2),
          minSpacingPx: ctx.options.portMinSpacingPx,
        },
      };
      if (operations.length > 0) issue.suggestedOperations = operations;
      ctx.issues.push(issue);
    }
  }
}

function isIsolatedExempt(node: CoreNode, exemptTypes: Set<string> | null): boolean {
  if (exemptTypes) return exemptTypes.has(node.type);
  return DECORATIVE_NODE_TYPE_PREFIXES.some((prefix) => node.type.startsWith(prefix));
}

function checkIsolatedNodes(ctx: LintContext): void {
  if (ctx.options.ignoreIsolated) return;
  const connected = new Set<string>();
  for (const edge of ctx.edges) {
    connected.add(edge.source);
    connected.add(edge.target);
  }
  for (const geometry of ctx.foreground) {
    const node = geometry.node;
    if (connected.has(node.id)) continue;
    if (isIsolatedExempt(node, ctx.options.isolatedNodeExemptTypes)) continue;
    ctx.issues.push({
      code: 'ISOLATED_NODE',
      severity: 'warning',
      confidence: 'high',
      message: `节点「${titleOf(node)}」没有任何连线`,
      itemIds: [node.id],
    });
  }
}

function sortIssues(issues: LayoutLintIssue[]): LayoutLintIssue[] {
  const codeIndex = new Map(LAYOUT_LINT_CODES.map((code, index) => [code, index]));
  return [...issues].sort((a, b) => {
    const codeOrder = (codeIndex.get(a.code) ?? 0) - (codeIndex.get(b.code) ?? 0);
    if (codeOrder !== 0) return codeOrder;
    return compareIds(a.itemIds.join('|'), b.itemIds.join('|'));
  });
}

function buildReport(issues: LayoutLintIssue[]): LayoutLintReport {
  const countsByCode = createEmptyCounts();
  let errorCount = 0;
  for (const issue of issues) {
    countsByCode[issue.code] += 1;
    if (issue.severity === 'error') errorCount += 1;
  }
  return {
    ok: issues.length === 0,
    issueCount: issues.length,
    warningCount: issues.length - errorCount,
    errorCount,
    countsByCode,
    issues,
  };
}

/**
 * 对整张图做一次只读布局体检。
 *
 * 7 类诊断口径见 `LAYOUT_LINT_CODES`；`ok` 为 `issueCount === 0`，
 * 是否因警告失败由调用方（CLI `--fail-on`）自行决定。
 */
export function lintLayout(
  project: FlowProjectFile,
  options: LayoutLintOptions = {},
): LayoutLintReport {
  const resolved = resolveOptions(options);
  const nodes = project.graph?.nodes ?? [];
  const edges = project.graph?.edges ?? [];
  const groups = project.annotations?.groups ?? [];
  const stickyNotes = project.annotations?.stickyNotes ?? [];
  const hiddenNodeIds = collectHiddenNodeIds(groups);
  const geometries = nodes.map(buildNodeGeometry);
  const geometryById = new Map(geometries.map((geometry) => [geometry.node.id, geometry]));
  const nodeOrder = new Map(nodes.map((node, index) => [node.id, index]));
  const foreground = geometries.filter(
    (geometry) => geometry.node.type !== SWIMLANE_NODE_TYPE && !hiddenNodeIds.has(geometry.node.id),
  );

  const context: LintContext = {
    edges,
    groups,
    stickyNotes,
    nodeOrder,
    hiddenNodeIds,
    foreground,
    geometryById,
    options: resolved,
    issues: [],
  };

  const enabled = new Set(resolved.codes);
  if (enabled.has('NODE_OVERLAP')) checkNodeOverlap(context);
  if (enabled.has('TEXT_OVERFLOW')) checkTextOverflow(context);
  if (enabled.has('EDGE_THROUGH_NODE')) checkEdgesThroughNodes(context);
  if (enabled.has('EDGE_LABEL_OVERLAP')) checkEdgeLabelOverlap(context);
  if (enabled.has('GROUP_MEMBER_OUTSIDE')) checkGroupMembersOutside(context);
  if (enabled.has('PORT_CROWDING')) checkPortCrowding(context);
  if (enabled.has('ISOLATED_NODE')) checkIsolatedNodes(context);

  const limit = Number.isFinite(resolved.maxIssues)
    ? Math.max(0, Math.floor(resolved.maxIssues))
    : Number.POSITIVE_INFINITY;
  const issues = sortIssues(context.issues).slice(0, limit);
  return buildReport(issues);
}