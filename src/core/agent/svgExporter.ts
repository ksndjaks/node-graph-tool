import { getAnnotationColor } from '../annotations/colors';
import {
  computeEdgePathGeometry,
  getPortWorldAnchor,
  getRotatedAABB,
  normalizeRotation,
} from '../engine/geometry';
import { nodeRegistry, resolveNodePorts } from '../registry/nodeRegistry';
import { isSafeImageSrc } from '../store/persistence';
import type { GroupFrameAnnotation, ItemNotes, StickyNoteAnnotation } from '../types/annotations';
import type { GraphEvaluationResult } from '../types/extension';
import type { CoreEdge, CoreNode, EdgeArrowStyle, FlowPort } from '../types/graph';

export interface SvgExportInput {
  nodes: CoreNode[];
  edges: CoreEdge[];
  stickyNotes?: StickyNoteAnnotation[];
  groups?: GroupFrameAnnotation[];
  itemNotes?: ItemNotes;
  evaluation?: GraphEvaluationResult;
  padding?: number;
}

export interface SvgExportOutput {
  svg: string;
  width: number;
  height: number;
  viewBox: { x: number; y: number; width: number; height: number };
}

const DEFAULT_NODE_WIDTH = 180;
const DEFAULT_NODE_HEIGHT = 110;
const COLLAPSED_GROUP_HEIGHT = 48;
const DEFAULT_PADDING = 48;

export function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStringProp(props: Record<string, unknown>, keys: string[], fallback: string): string {
  for (const key of keys) {
    const value = props[key];
    if (typeof value === 'string' && value.trim().length > 0) return value;
  }
  return fallback;
}

function readNumberProp(props: Record<string, unknown>, keys: string[], fallback: number): number {
  for (const key of keys) {
    const value = props[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return fallback;
}

function readBooleanProp(props: Record<string, unknown>, keys: string[], fallback: boolean): boolean {
  for (const key of keys) {
    const value = props[key];
    if (typeof value === 'boolean') return value;
  }
  return fallback;
}

function portLocalPoint(
  width: number,
  height: number,
  port: FlowPort,
  kind: 'input' | 'output',
  allSidePorts: FlowPort[],
): { x: number; y: number } {
  const fallbackSide = kind === 'input' ? 'left' : 'right';
  const side = port.position ?? fallbackSide;
  let localPercent: number;
  if (typeof port.offset === 'number' && Number.isFinite(port.offset)) {
    localPercent = Math.min(100, Math.max(0, port.offset));
  } else {
    const sameSide = allSidePorts.filter((candidate) => (candidate.position ?? fallbackSide) === side);
    const index = sameSide.findIndex((candidate) => candidate.id === port.id);
    localPercent = index >= 0 && sameSide.length > 0
      ? ((index + 1) / (sameSide.length + 1)) * 100
      : 50;
  }
  const t = localPercent / 100;
  if (side === 'left') return { x: 0, y: t * height };
  if (side === 'right') return { x: width, y: t * height };
  if (side === 'top') return { x: t * width, y: 0 };
  return { x: t * width, y: height };
}

function resolvePort(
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
    offset: 50,
  };
}

function sanitizeColorId(color: string): string {
  return color.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function splitLines(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n');
}

function readNodeEvalMetadata(
  evaluation: GraphEvaluationResult | undefined,
  nodeId: string,
): { summaryText?: string; formattedOutputShape?: string; status?: string } {
  const raw = evaluation?.nodeResults?.[nodeId];
  if (!isRecord(raw)) return {};
  return {
    summaryText: typeof raw.summaryText === 'string' ? raw.summaryText : undefined,
    formattedOutputShape: typeof raw.formattedOutputShape === 'string' ? raw.formattedOutputShape : undefined,
    status: typeof raw.status === 'string' ? raw.status : undefined,
  };
}

function readEdgeEvalLabel(
  evaluation: GraphEvaluationResult | undefined,
  edgeId: string,
): { text?: string; isError: boolean } {
  const raw = evaluation?.edgeResults?.[edgeId];
  if (!isRecord(raw)) return { isError: false };
  const status = typeof raw.status === 'string' ? raw.status : undefined;
  const formattedShape = typeof raw.formattedShape === 'string' ? raw.formattedShape : undefined;
  return {
    text: formattedShape,
    isError: status === 'error',
  };
}

function resolveNodeDimensions(node: CoreNode): { width: number; height: number; accentColor?: string } {
  const definition = nodeRegistry.get(node.type);
  return {
    width: node.width ?? definition?.defaultSize?.width ?? DEFAULT_NODE_WIDTH,
    height: node.height ?? definition?.defaultSize?.height ?? DEFAULT_NODE_HEIGHT,
    accentColor: definition?.accentColor,
  };
}

function renderNodePorts(node: CoreNode, width: number, height: number): string {
  const x = node.position.x;
  const y = node.position.y;
  const ports = resolveNodePorts(node);
  const inputs = node.data.inputs ?? ports.inputs;
  const outputs = node.data.outputs ?? ports.outputs;
  const parts: string[] = [];

  for (const port of inputs) {
    const local = portLocalPoint(width, height, port, 'input', inputs);
    parts.push(
      `<circle cx="${round(x + local.x)}" cy="${round(y + local.y)}" r="4.5" fill="#94a3b8" stroke="#ffffff" stroke-width="1.5" />`,
    );
  }
  for (const port of outputs) {
    const local = portLocalPoint(width, height, port, 'output', outputs);
    parts.push(
      `<circle cx="${round(x + local.x)}" cy="${round(y + local.y)}" r="4.5" fill="#6366f1" stroke="#ffffff" stroke-width="1.5" />`,
    );
  }
  return parts.join('');
}

function buildCalloutPath(
  x: number,
  y: number,
  width: number,
  height: number,
  tailDirection: string,
): { path: string; textBox: { x: number; y: number; width: number; height: number } } {
  const tail = Math.min(18, Math.max(10, Math.min(width, height) * 0.18));
  const tailSpan = Math.min(24, Math.max(14, width * 0.16));

  if (tailDirection === 'bottom-right') {
    const bh = Math.max(24, height - tail);
    const tailStart = Math.max(12, width - Math.min(44, width * 0.3));
    const tailEnd = Math.min(width - 12, tailStart + tailSpan);
    const tipX = Math.min(width - 8, tailEnd - 4);
    return {
      path: `M ${round(x)} ${round(y)} L ${round(x + width)} ${round(y)} L ${round(x + width)} ${round(y + bh)} L ${round(x + tailEnd)} ${round(y + bh)} L ${round(x + tipX)} ${round(y + height)} L ${round(x + tailStart)} ${round(y + bh)} L ${round(x)} ${round(y + bh)} Z`,
      textBox: { x, y, width, height: bh },
    };
  }

  if (tailDirection === 'top-left') {
    const by = y + tail;
    const bh = Math.max(24, height - tail);
    const tailStart = Math.min(24, width * 0.18);
    const tailEnd = Math.min(width - 12, tailStart + tailSpan);
    const tipX = Math.max(8, tailStart - 4);
    return {
      path: `M ${round(x)} ${round(by)} L ${round(x + tailStart)} ${round(by)} L ${round(x + tipX)} ${round(y)} L ${round(x + tailEnd)} ${round(by)} L ${round(x + width)} ${round(by)} L ${round(x + width)} ${round(y + height)} L ${round(x)} ${round(y + height)} Z`,
      textBox: { x, y: by, width, height: bh },
    };
  }

  if (tailDirection === 'top-right') {
    const by = y + tail;
    const bh = Math.max(24, height - tail);
    const tailStart = Math.max(12, width - Math.min(44, width * 0.3));
    const tailEnd = Math.min(width - 12, tailStart + tailSpan);
    const tipX = Math.min(width - 8, tailEnd - 4);
    return {
      path: `M ${round(x)} ${round(by)} L ${round(x + tailStart)} ${round(by)} L ${round(x + tipX)} ${round(y)} L ${round(x + tailEnd)} ${round(by)} L ${round(x + width)} ${round(by)} L ${round(x + width)} ${round(y + height)} L ${round(x)} ${round(y + height)} Z`,
      textBox: { x, y: by, width, height: bh },
    };
  }

  if (tailDirection === 'left') {
    const bx = x + tail;
    const bw = Math.max(24, width - tail);
    const midY = y + height / 2;
    const half = Math.min(11, Math.max(6, height * 0.14));
    return {
      path: `M ${round(bx)} ${round(y)} L ${round(x + width)} ${round(y)} L ${round(x + width)} ${round(y + height)} L ${round(bx)} ${round(y + height)} L ${round(bx)} ${round(midY + half)} L ${round(x)} ${round(midY)} L ${round(bx)} ${round(midY - half)} Z`,
      textBox: { x: bx, y, width: bw, height },
    };
  }

  if (tailDirection === 'right') {
    const bw = Math.max(24, width - tail);
    const bxEnd = x + bw;
    const midY = y + height / 2;
    const half = Math.min(11, Math.max(6, height * 0.14));
    return {
      path: `M ${round(x)} ${round(y)} L ${round(bxEnd)} ${round(y)} L ${round(bxEnd)} ${round(midY - half)} L ${round(x + width)} ${round(midY)} L ${round(bxEnd)} ${round(midY + half)} L ${round(bxEnd)} ${round(y + height)} L ${round(x)} ${round(y + height)} Z`,
      textBox: { x, y, width: bw, height },
    };
  }

  // Default: 'bottom-left'
  const bh = Math.max(24, height - tail);
  const tailStart = Math.min(24, width * 0.18);
  const tailEnd = Math.min(width - 12, tailStart + tailSpan);
  const tipX = Math.max(8, tailStart - 4);
  return {
    path: `M ${round(x)} ${round(y)} L ${round(x + width)} ${round(y)} L ${round(x + width)} ${round(y + bh)} L ${round(x + tailEnd)} ${round(y + bh)} L ${round(x + tipX)} ${round(y + height)} L ${round(x + tailStart)} ${round(y + bh)} L ${round(x)} ${round(y + bh)} Z`,
    textBox: { x, y, width, height: bh },
  };
}

function renderShapeNode(node: CoreNode, width: number, height: number, hasError: boolean): string {
  const x = node.position.x;
  const y = node.position.y;
  const cx = x + width / 2;
  const cy = y + height / 2;
  const props = node.data.customProps ?? {};
  const defaultFill = node.type === 'core.shape.callout' ? '#fef3c7' : '#ffffff';
  const defaultStroke = node.type === 'core.shape.callout' ? '#d97706' : '#334155';
  const fillColor = readStringProp(props, ['fillColor', 'fill', 'backgroundColor'], defaultFill);
  const strokeColor = hasError
    ? '#ef4444'
    : readStringProp(props, ['strokeColor', 'stroke', 'borderColor'], defaultStroke);
  const strokeWidth = readNumberProp(props, ['strokeWidth'], 2);
  const dashed = readBooleanProp(props, ['dashed'], false);
  const textColor = readStringProp(props, ['textColor', 'color'], '#0f172a');
  const fontSize = readNumberProp(props, ['fontSize'], node.type === 'core.shape.callout' ? 13 : 14);
  const dashAttr = dashed ? ' stroke-dasharray="6 4"' : '';
  const titleLines = splitLines(node.data.title ?? '');

  const renderCenteredText = (textX = cx, textY = cy, size = fontSize): string => {
    const startY = textY - ((titleLines.length - 1) * size * 1.2) / 2;
    return titleLines
      .map((line, index) => (
        `<text x="${round(textX)}" y="${round(startY + index * size * 1.2)}" text-anchor="middle" dominant-baseline="central" font-size="${round(size)}" font-weight="600" fill="${escapeXml(textColor)}">${escapeXml(line)}</text>`
      ))
      .join('');
  };

  if (node.type === 'core.shape.rect') {
    const cornerRadius = readNumberProp(props, ['borderRadius', 'rx'], 8);
    return `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}" rx="${round(cornerRadius)}" fill="${escapeXml(fillColor)}" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}"${dashAttr} />${renderCenteredText()}`;
  }

  if (node.type === 'core.shape.ellipse') {
    return `<ellipse cx="${round(cx)}" cy="${round(cy)}" rx="${round(width / 2)}" ry="${round(height / 2)}" fill="${escapeXml(fillColor)}" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}"${dashAttr} />${renderCenteredText()}`;
  }

  if (node.type === 'core.shape.diamond') {
    const points = `${round(cx)},${round(y)} ${round(x + width)},${round(cy)} ${round(cx)},${round(y + height)} ${round(x)},${round(cy)}`;
    return `<polygon points="${points}" fill="${escapeXml(fillColor)}" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}" stroke-linejoin="round"${dashAttr} />${renderCenteredText()}`;
  }

  if (node.type === 'core.shape.parallelogram') {
    const skew = Math.min(24, width * 0.16);
    const points = `${round(x + skew)},${round(y)} ${round(x + width)},${round(y)} ${round(x + width - skew)},${round(y + height)} ${round(x)},${round(y + height)}`;
    return `<polygon points="${points}" fill="${escapeXml(fillColor)}" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}" stroke-linejoin="round"${dashAttr} />${renderCenteredText()}`;
  }

  if (node.type === 'core.shape.subprocess') {
    const inset = Math.min(18, Math.max(10, width * 0.1));
    return [
      `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}" rx="6" fill="${escapeXml(fillColor)}" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}"${dashAttr} />`,
      `<line x1="${round(x + inset)}" y1="${round(y)}" x2="${round(x + inset)}" y2="${round(y + height)}" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}"${dashAttr} />`,
      `<line x1="${round(x + width - inset)}" y1="${round(y)}" x2="${round(x + width - inset)}" y2="${round(y + height)}" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}"${dashAttr} />`,
      renderCenteredText(),
    ].join('');
  }

  if (node.type === 'core.shape.document') {
    const waveAmp = Math.min(12, height * 0.14);
    const baseY = y + height - waveAmp;
    const path = `M ${round(x)} ${round(y)} L ${round(x + width)} ${round(y)} L ${round(x + width)} ${round(baseY)} C ${round(x + width * 0.72)} ${round(baseY - waveAmp * 1.4)}, ${round(x + width * 0.28)} ${round(baseY + waveAmp * 1.4)}, ${round(x)} ${round(baseY)} Z`;
    return `<path d="${path}" fill="${escapeXml(fillColor)}" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}" stroke-linejoin="round"${dashAttr} />${renderCenteredText(cx, cy - waveAmp * 0.35)}`;
  }

  if (node.type === 'core.shape.callout') {
    const tailDirection = readStringProp(props, ['tailDirection'], 'bottom-left');
    const callout = buildCalloutPath(x, y, width, height, tailDirection);
    const textCenterX = callout.textBox.x + callout.textBox.width / 2;
    const textCenterY = callout.textBox.y + callout.textBox.height / 2;
    return `<path d="${callout.path}" fill="${escapeXml(fillColor)}" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}" stroke-linejoin="round"${dashAttr} />${renderCenteredText(textCenterX, textCenterY)}`;
  }

  if (node.type === 'core.shape.text') {
    const bg = readStringProp(props, ['fillColor', 'fill'], 'transparent');
    const bgRect = bg !== 'transparent' && bg !== 'none'
      ? `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}" rx="6" fill="${escapeXml(bg)}" />`
      : '';
    return `${bgRect}${renderCenteredText()}`;
  }

  if (
    node.type === 'core.shape.line'
    || node.type === 'core.shape.arrow'
    || node.type === 'core.shape.double_arrow'
  ) {
    const lineY = cy;
    const arrowSize = Math.max(8, strokeWidth * 3.5);
    const hasStartArrow = node.type === 'core.shape.double_arrow';
    const hasEndArrow = node.type === 'core.shape.arrow' || node.type === 'core.shape.double_arrow';
    const x1 = hasStartArrow ? x + arrowSize * 0.85 : x;
    const x2 = hasEndArrow ? x + width - arrowSize * 0.85 : x + width;
    const parts: string[] = [
      `<line x1="${round(x1)}" y1="${round(lineY)}" x2="${round(x2)}" y2="${round(lineY)}" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}" stroke-linecap="round"${dashAttr} />`,
    ];
    if (hasEndArrow) {
      const tipX = x + width;
      const baseX = tipX - arrowSize;
      parts.push(
        `<polygon points="${round(tipX)},${round(lineY)} ${round(baseX)},${round(lineY - arrowSize * 0.45)} ${round(baseX)},${round(lineY + arrowSize * 0.45)}" fill="${escapeXml(strokeColor)}" />`,
      );
    }
    if (hasStartArrow) {
      const tipX = x;
      const baseX = tipX + arrowSize;
      parts.push(
        `<polygon points="${round(tipX)},${round(lineY)} ${round(baseX)},${round(lineY - arrowSize * 0.45)} ${round(baseX)},${round(lineY + arrowSize * 0.45)}" fill="${escapeXml(strokeColor)}" />`,
      );
    }
    if (node.data.title.trim().length > 0) {
      parts.push(renderCenteredText(cx, lineY - 14, Math.min(fontSize, 12)));
    }
    return parts.join('');
  }

  return '';
}

function renderOutputNode(node: CoreNode, width: number, height: number, hasError: boolean): string {
  const x = node.position.x;
  const y = node.position.y;
  const cx = x + width / 2;
  const cy = y + height / 2;
  const rx = Math.min(width, height) / 2;
  const borderColor = hasError ? '#ef4444' : '#e11d48';
  const strokeWidth = hasError ? 2 : 1.75;
  const title = node.data.title || '结束 / 输出';
  const outputLabel = readStringProp(node.data.customProps ?? {}, ['outputLabel'], '');

  return [
    `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}" rx="${round(rx)}" fill="#ffffff" stroke="${borderColor}" stroke-width="${round(strokeWidth)}" />`,
    `<rect x="${round(cx - 22)}" y="${round(y + 12)}" width="44" height="16" rx="8" fill="#ffe4e6" />`,
    `<text x="${round(cx)}" y="${round(y + 20)}" text-anchor="middle" dominant-baseline="central" font-size="10" font-weight="700" fill="#be123c">输出</text>`,
    `<text x="${round(cx)}" y="${round(outputLabel ? cy + 4 : cy + 8)}" text-anchor="middle" dominant-baseline="central" font-size="13" font-weight="600" fill="#0f172a">${escapeXml(title)}</text>`,
    outputLabel
      ? `<text x="${round(cx)}" y="${round(cy + 22)}" text-anchor="middle" dominant-baseline="central" font-size="11" fill="#64748b">${escapeXml(outputLabel)}</text>`
      : '',
    renderNodePorts(node, width, height),
  ].join('');
}

function renderMergeNode(node: CoreNode, width: number, height: number, hasError: boolean): string {
  const x = node.position.x;
  const y = node.position.y;
  const borderColor = hasError ? '#ef4444' : '#cbd5e1';
  const accent = hasError ? '#ef4444' : '#0ea5e9';
  const strokeWidth = hasError ? 2 : 1.5;
  const strategy = readStringProp(node.data.customProps ?? {}, ['strategy'], 'any');

  return [
    `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}" rx="12" fill="#ffffff" stroke="${borderColor}" stroke-width="${round(strokeWidth)}" />`,
    `<rect x="${round(x + 2)}" y="${round(y + 12)}" width="4" height="${round(Math.max(24, height - 24))}" rx="2" fill="${accent}" />`,
    `<rect x="${round(x + 14)}" y="${round(y + 12)}" width="42" height="18" rx="6" fill="#e0f2fe" />`,
    `<text x="${round(x + 35)}" y="${round(y + 21)}" text-anchor="middle" dominant-baseline="central" font-size="10.5" font-weight="700" fill="#0369a1">汇合</text>`,
    `<text x="${round(x + 14)}" y="${round(y + 48)}" font-size="13" font-weight="600" fill="#0f172a">${escapeXml(node.data.title || '汇合')}</text>`,
    `<text x="${round(x + 14)}" y="${round(y + 68)}" font-size="11" fill="#64748b">${escapeXml(`策略: ${strategy}`)}</text>`,
    renderNodePorts(node, width, height),
  ].join('');
}

function renderTableNode(node: CoreNode, width: number, height: number, hasError: boolean): string {
  const x = node.position.x;
  const y = node.position.y;
  const borderColor = hasError ? '#ef4444' : '#cbd5e1';
  const strokeWidth = hasError ? 2 : 1.5;
  const props = node.data.customProps ?? {};
  const rawRows = Array.isArray(props.rows) ? props.rows : [];
  const rows = rawRows
    .filter(isRecord)
    .map((row) => ({
      name: typeof row.name === 'string' ? row.name : '',
      type: typeof row.type === 'string' ? row.type : '',
      pk: Boolean(row.pk),
    }));

  const headerHeight = 36;
  const rowHeight = 24;
  const maxVisibleRows = Math.max(1, Math.floor((height - headerHeight - 8) / rowHeight));
  const visibleRows = rows.slice(0, maxVisibleRows);

  const parts: string[] = [
    `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}" rx="12" fill="#ffffff" stroke="${borderColor}" stroke-width="${round(strokeWidth)}" />`,
    `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${headerHeight}" rx="12" fill="#eff6ff" />`,
    `<rect x="${round(x)}" y="${round(y + 24)}" width="${round(width)}" height="12" fill="#eff6ff" />`,
    `<line x1="${round(x)}" y1="${round(y + headerHeight)}" x2="${round(x + width)}" y2="${round(y + headerHeight)}" stroke="#bfdbfe" stroke-width="1" />`,
    `<text x="${round(x + 12)}" y="${round(y + 22)}" font-size="12.5" font-weight="700" fill="#1e3a8a">${escapeXml(node.data.title || 'table')}</text>`,
    `<text x="${round(x + width - 12)}" y="${round(y + 22)}" text-anchor="end" font-size="10.5" font-weight="600" fill="#2563eb">ER 表</text>`,
  ];

  visibleRows.forEach((row, index) => {
    const ry = y + headerHeight + index * rowHeight;
    if (index > 0) {
      parts.push(`<line x1="${round(x + 8)}" y1="${round(ry)}" x2="${round(x + width - 8)}" y2="${round(ry)}" stroke="#f1f5f9" stroke-width="1" />`);
    }
    const nameOffset = row.pk ? 42 : 12;
    if (row.pk) {
      parts.push(
        `<rect x="${round(x + 10)}" y="${round(ry + 5)}" width="24" height="14" rx="4" fill="#fef3c7" stroke="#f59e0b" stroke-width="0.8" />`,
        `<text x="${round(x + 22)}" y="${round(ry + 12.5)}" text-anchor="middle" dominant-baseline="central" font-size="9.5" font-weight="700" fill="#b45309">PK</text>`,
      );
    }
    parts.push(
      `<text x="${round(x + nameOffset)}" y="${round(ry + 13)}" dominant-baseline="central" font-size="11.5" font-weight="600" fill="#0f172a">${escapeXml(row.name)}</text>`,
      `<text x="${round(x + width - 12)}" y="${round(ry + 13)}" text-anchor="end" dominant-baseline="central" font-size="11" font-family="SFMono-Regular, Consolas, monospace" fill="#64748b">${escapeXml(row.type)}</text>`,
    );
  });

  if (rows.length > visibleRows.length) {
    parts.push(
      `<text x="${round(x + width / 2)}" y="${round(y + height - 10)}" text-anchor="middle" font-size="10.5" fill="#64748b">${escapeXml(`+${rows.length - visibleRows.length} 更多字段`)}</text>`,
    );
  }

  parts.push(renderNodePorts(node, width, height));
  return parts.join('');
}

function renderSwimlaneNode(node: CoreNode, width: number, height: number, hasError: boolean): string {
  const x = node.position.x;
  const y = node.position.y;
  const borderColor = hasError ? '#ef4444' : '#7c3aed';
  const strokeWidth = hasError ? 2 : 1.75;
  const props = node.data.customProps ?? {};
  const orientation = props.orientation === 'vertical' ? 'vertical' : 'horizontal';
  const rawLanes = Array.isArray(props.lanes) ? props.lanes.filter(isRecord) : [];
  const lanes = rawLanes.length > 0
    ? rawLanes.map((lane, index) => ({
        title: typeof lane.title === 'string' ? lane.title : `泳道 ${index + 1}`,
        color: typeof lane.color === 'string' && lane.color.trim().length > 0 ? lane.color : undefined,
      }))
    : [{ title: '泳道 1', color: '#ede9fe' }];

  const headerH = 34;
  const bodyY = y + headerH;
  const bodyH = Math.max(40, height - headerH);

  const parts: string[] = [
    `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}" rx="12" fill="#f8fafc" fill-opacity="0.72" stroke="${borderColor}" stroke-width="${round(strokeWidth)}" />`,
    `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${headerH}" rx="12" fill="#ede9fe" />`,
    `<rect x="${round(x)}" y="${round(y + 22)}" width="${round(width)}" height="12" fill="#ede9fe" />`,
    `<line x1="${round(x)}" y1="${round(bodyY)}" x2="${round(x + width)}" y2="${round(bodyY)}" stroke="#c4b5fd" stroke-width="1" />`,
    `<text x="${round(x + 14)}" y="${round(y + 21)}" font-size="12.5" font-weight="700" fill="#4c1d95">${escapeXml(node.data.title || '泳道框')}</text>`,
    `<text x="${round(x + width - 14)}" y="${round(y + 21)}" text-anchor="end" font-size="11" font-weight="500" fill="#6d28d9">${escapeXml(orientation === 'vertical' ? '纵向泳道' : '横向泳道')}</text>`,
  ];

  if (orientation === 'horizontal') {
    const laneH = bodyH / lanes.length;
    const stripW = Math.min(116, Math.max(72, width * 0.22));
    lanes.forEach((lane, index) => {
      const ly = bodyY + index * laneH;
      if (lane.color) {
        parts.push(
          `<rect x="${round(x + 1)}" y="${round(ly)}" width="${round(width - 2)}" height="${round(laneH)}" fill="${escapeXml(lane.color)}" fill-opacity="0.28" />`,
        );
      }
      if (index > 0) {
        parts.push(`<line x1="${round(x)}" y1="${round(ly)}" x2="${round(x + width)}" y2="${round(ly)}" stroke="#cbd5e1" stroke-width="1.2" />`);
      }
      parts.push(
        `<line x1="${round(x + stripW)}" y1="${round(ly)}" x2="${round(x + stripW)}" y2="${round(ly + laneH)}" stroke="#cbd5e1" stroke-width="1" />`,
        `<text x="${round(x + stripW / 2)}" y="${round(ly + laneH / 2)}" text-anchor="middle" dominant-baseline="central" font-size="11.5" font-weight="600" fill="#334155">${escapeXml(lane.title)}</text>`,
      );
    });
  } else {
    const laneW = width / lanes.length;
    const stripH = 28;
    lanes.forEach((lane, index) => {
      const lx = x + index * laneW;
      if (lane.color) {
        parts.push(
          `<rect x="${round(lx)}" y="${round(bodyY)}" width="${round(laneW)}" height="${round(bodyH - 1)}" fill="${escapeXml(lane.color)}" fill-opacity="0.28" />`,
        );
      }
      if (index > 0) {
        parts.push(`<line x1="${round(lx)}" y1="${round(bodyY)}" x2="${round(lx)}" y2="${round(y + height)}" stroke="#cbd5e1" stroke-width="1.2" />`);
      }
      parts.push(
        `<line x1="${round(lx)}" y1="${round(bodyY + stripH)}" x2="${round(lx + laneW)}" y2="${round(bodyY + stripH)}" stroke="#cbd5e1" stroke-width="1" />`,
        `<text x="${round(lx + laneW / 2)}" y="${round(bodyY + stripH / 2)}" text-anchor="middle" dominant-baseline="central" font-size="11.5" font-weight="600" fill="#334155">${escapeXml(lane.title)}</text>`,
      );
    });
  }

  parts.push(renderNodePorts(node, width, height));
  return parts.join('');
}

interface SvgDefsCollector {
  defsMap: Map<string, string>;
  allocateClipId: (prefix: string) => string;
}

function renderImageNode(
  node: CoreNode,
  width: number,
  height: number,
  hasError: boolean,
  defs: SvgDefsCollector,
): string {
  const x = node.position.x;
  const y = node.position.y;
  const borderColor = hasError ? '#ef4444' : '#cbd5e1';
  const strokeWidth = hasError ? 2 : 1.5;
  const props = node.data.customProps ?? {};
  const src = typeof props.src === 'string' ? props.src.trim() : '';
  const alt = typeof props.alt === 'string' && props.alt.trim().length > 0
    ? props.alt.trim()
    : (node.data.title || '图片预览');
  const fit = props.fit === 'cover' ? 'cover' : 'contain';
  const showCaption = typeof props.showCaption === 'boolean' ? props.showCaption : true;

  const captionHeight = showCaption ? Math.min(28, height * 0.35) : 0;
  const padX = Math.min(8, width / 4);
  const padY = Math.min(8, height / 4);
  const imgX = x + padX;
  const imgY = y + padY;
  const imgW = Math.max(0, width - padX * 2);
  const imgH = Math.max(0, height - padY * 2 - captionHeight);
  const hasSafeSrc = src.length > 0 && isSafeImageSrc(src);

  const parts: string[] = [
    `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}" rx="12" fill="#ffffff" stroke="${borderColor}" stroke-width="${round(strokeWidth)}" />`,
  ];

  if (hasSafeSrc) {
    const clipId = defs.allocateClipId('clip-img');
    defs.defsMap.set(
      clipId,
      `<clipPath id="${escapeXml(clipId)}"><rect x="${round(imgX)}" y="${round(imgY)}" width="${round(imgW)}" height="${round(imgH)}" rx="8" /></clipPath>`,
    );
    const preserveAspectRatio = fit === 'cover' ? 'xMidYMid slice' : 'xMidYMid meet';
    parts.push(
      `<rect x="${round(imgX)}" y="${round(imgY)}" width="${round(imgW)}" height="${round(imgH)}" rx="8" fill="#f8fafc" />`,
      `<image x="${round(imgX)}" y="${round(imgY)}" width="${round(imgW)}" height="${round(imgH)}" href="${escapeXml(src)}" preserveAspectRatio="${preserveAspectRatio}" clip-path="url(#${escapeXml(clipId)})" />`,
    );
  } else {
    const midX = imgX + imgW / 2;
    const midY = imgY + imgH / 2;
    const statusLabel = src.length > 0 ? '图片地址无效' : alt;
    parts.push(
      `<rect x="${round(imgX)}" y="${round(imgY)}" width="${round(imgW)}" height="${round(imgH)}" rx="8" fill="#f8fafc" stroke="#cbd5e1" stroke-dasharray="5 4" stroke-width="1.2" />`,
      `<rect x="${round(midX - 16)}" y="${round(midY - 22)}" width="32" height="24" rx="4" fill="none" stroke="#94a3b8" stroke-width="1.5" />`,
      `<circle cx="${round(midX - 7)}" cy="${round(midY - 14)}" r="2.5" fill="#94a3b8" />`,
      `<path d="M ${round(midX - 12)} ${round(midY - 2)} L ${round(midX - 3)} ${round(midY - 10)} L ${round(midX + 4)} ${round(midY - 4)} L ${round(midX + 10)} ${round(midY - 9)} L ${round(midX + 14)} ${round(midY - 2)}" fill="none" stroke="#94a3b8" stroke-width="1.5" stroke-linejoin="round" />`,
      `<text x="${round(midX)}" y="${round(midY + 14)}" text-anchor="middle" dominant-baseline="central" font-size="11" fill="#64748b">${escapeXml(statusLabel)}</text>`,
    );
  }

  if (showCaption) {
    parts.push(
      `<text x="${round(x + width / 2)}" y="${round(y + height - 12)}" text-anchor="middle" dominant-baseline="central" font-size="11.5" font-weight="500" fill="#334155">${escapeXml(alt)}</text>`,
    );
  }

  parts.push(renderNodePorts(node, width, height));
  return parts.join('');
}

function renderCodeNode(
  node: CoreNode,
  width: number,
  height: number,
  hasError: boolean,
  defs: SvgDefsCollector,
): string {
  const x = node.position.x;
  const y = node.position.y;
  const borderColor = hasError ? '#ef4444' : '#334155';
  const strokeWidth = hasError ? 2 : 1.5;
  const props = node.data.customProps ?? {};
  const language = readStringProp(props, ['language'], 'text');
  const code = typeof props.code === 'string' ? props.code : '';
  const showLineNumbers = readBooleanProp(props, ['showLineNumbers'], true);

  const headerH = Math.min(34, height);
  const lineHeight = 16;
  const lines = splitLines(code);
  const maxLines = Math.max(1, Math.floor((height - headerH - 16) / lineHeight));
  const visibleLines = lines.slice(0, maxLines);

  const padX = Math.min(8, width / 4);
  const padBottom = Math.min(8, height / 4);
  const bodyX = x + padX;
  const bodyW = Math.max(0, width - padX * 2);
  const bodyY = Math.min(y + height, y + headerH + 2);
  const bodyH = Math.max(0, y + height - padBottom - bodyY);
  const clipId = defs.allocateClipId('clip-code');
  defs.defsMap.set(
    clipId,
    `<clipPath id="${escapeXml(clipId)}"><rect x="${round(bodyX)}" y="${round(bodyY)}" width="${round(bodyW)}" height="${round(bodyH)}" rx="6" /></clipPath>`,
  );

  const langBadgeW = Math.min(66, Math.max(24, width - 24));
  const langBadgeX = x + width - Math.min(12, width / 4) - langBadgeW;

  const parts: string[] = [
    `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}" rx="12" fill="#0f172a" stroke="${borderColor}" stroke-width="${round(strokeWidth)}" />`,
    `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(headerH)}" rx="12" fill="#1e293b" />`,
    headerH >= 22 ? `<rect x="${round(x)}" y="${round(y + 22)}" width="${round(width)}" height="${round(headerH - 22)}" fill="#1e293b" />` : '',
    `<line x1="${round(x)}" y1="${round(y + headerH)}" x2="${round(x + width)}" y2="${round(y + headerH)}" stroke="#334155" stroke-width="1" />`,
    `<text x="${round(x + padX + 4)}" y="${round(y + Math.min(21, headerH * 0.62))}" font-size="12" font-weight="600" fill="#f1f5f9">${escapeXml(node.data.title || '代码片段')}</text>`,
    `<rect x="${round(langBadgeX)}" y="${round(y + 8)}" width="${round(langBadgeW)}" height="18" rx="6" fill="#334155" />`,
    `<text x="${round(langBadgeX + langBadgeW / 2)}" y="${round(y + 17)}" text-anchor="middle" dominant-baseline="central" font-size="10" font-weight="700" fill="#93c5fd">${escapeXml(language.toUpperCase())}</text>`,
  ];

  const codeStartX = showLineNumbers ? x + 36 : x + 12;
  const codeBodyParts: string[] = [];
  visibleLines.forEach((line, index) => {
    const ly = y + headerH + 18 + index * lineHeight;
    if (showLineNumbers) {
      codeBodyParts.push(
        `<text x="${round(x + 26)}" y="${round(ly)}" text-anchor="end" font-family="SFMono-Regular, Consolas, monospace" font-size="10.5" fill="#64748b">${index + 1}</text>`,
      );
    }
    codeBodyParts.push(
      `<text x="${round(codeStartX)}" y="${round(ly)}" xml:space="preserve" font-family="SFMono-Regular, Consolas, monospace" font-size="11" fill="#e2e8f0">${escapeXml(line)}</text>`,
    );
  });
  parts.push(`<g clip-path="url(#${escapeXml(clipId)})">${codeBodyParts.join('')}</g>`);

  parts.push(renderNodePorts(node, width, height));
  return parts.join('');
}

const CUSTOM_STYLE_KEYS = new Set([
  'shapeVariant',
  'badge',
  'iconName',
  'accentColor',
  'fillColor',
  'strokeColor',
]);

const CUSTOM_ICON_PATHS = new Map<string, string>([
  ['sparkles', '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" /><path d="M20 3v4" /><path d="M22 5h-4" /><path d="M4 17v2" /><path d="M5 18H3" />'],
  ['box', '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" /><path d="m3.3 7 8.7 5 8.7-5" /><path d="M12 22V12" />'],
  ['cpu', '<rect width="16" height="16" x="4" y="4" rx="2" /><rect width="6" height="6" x="9" y="9" rx="1" /><path d="M15 2v2" /><path d="M15 20v2" /><path d="M2 15h2" /><path d="M2 9h2" /><path d="M20 15h2" /><path d="M20 9h2" /><path d="M9 2v2" /><path d="M9 20v2" />'],
  ['database', '<ellipse cx="12" cy="5" rx="9" ry="3" /><path d="M3 5V19A9 3 0 0 0 21 19V5" /><path d="M3 12A9 3 0 0 0 21 12" />'],
  ['globe', '<circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" /><path d="M2 12h20" />'],
  ['server', '<rect width="20" height="8" x="2" y="2" rx="2" ry="2" /><rect width="20" height="8" x="2" y="14" rx="2" ry="2" /><line x1="6" x2="6.01" y1="6" y2="6" /><line x1="6" x2="6.01" y1="18" y2="18" />'],
  ['shield', '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />'],
  ['zap', '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />'],
  ['layers', '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z" /><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65" /><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65" />'],
  ['code', '<path d="m18 16 4-4-4-4" /><path d="m6 8-4 4 4 4" /><path d="m14.5 4-5 16" />'],
  ['workflow', '<rect width="8" height="8" x="3" y="3" rx="2" /><path d="M7 11v4a2 2 0 0 0 2 2h4" /><rect width="8" height="8" x="13" y="13" rx="2" />'],
  ['message', '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />'],
]);

function renderCustomIconBadge(
  iconName: string,
  boxX: number,
  boxY: number,
  accentColor: string,
  circular = false,
): string {
  const customPaths = CUSTOM_ICON_PATHS.get(iconName);
  const resolvedName = customPaths ? iconName : 'sparkles';
  const paths = customPaths ?? CUSTOM_ICON_PATHS.get('sparkles')!;
  const rx = circular ? 12 : 6;
  return [
    `<rect x="${round(boxX)}" y="${round(boxY)}" width="24" height="24" rx="${rx}" fill="${escapeXml(accentColor)}" fill-opacity="0.14" />`,
    `<svg x="${round(boxX + 5)}" y="${round(boxY + 5)}" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="${escapeXml(accentColor)}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" data-custom-icon="${escapeXml(resolvedName)}">${paths}</svg>`,
  ].join('');
}

function renderCustomNode(node: CoreNode, width: number, height: number, hasError: boolean): string {
  const x = node.position.x;
  const y = node.position.y;
  const cx = x + width / 2;
  const cy = y + height / 2;
  const props = node.data.customProps ?? {};
  const shapeVariant = readStringProp(props, ['shapeVariant'], 'card');
  const badge = typeof props.badge === 'string' ? props.badge.trim() : '';
  const iconName = readStringProp(props, ['iconName'], 'sparkles');
  const accentColor = readStringProp(props, ['accentColor'], '#4f46e5');
  const fillColor = readStringProp(props, ['fillColor'], '#ffffff');
  const strokeColor = hasError
    ? '#ef4444'
    : readStringProp(props, ['strokeColor'], accentColor);
  const strokeWidth = hasError ? 2 : 1.75;
  const title = node.data.title || '自定义节点';

  const parts: string[] = [];

  if (shapeVariant === 'pill') {
    const rx = Math.min(width, height) / 2;
    parts.push(`<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}" rx="${round(rx)}" fill="${escapeXml(fillColor)}" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}" />`);
  } else if (shapeVariant === 'rect') {
    parts.push(
      `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}" rx="6" fill="${escapeXml(fillColor)}" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}" />`,
      `<rect x="${round(x + 2)}" y="${round(y + 8)}" width="4" height="${round(Math.max(24, height - 16))}" rx="2" fill="${escapeXml(accentColor)}" />`,
    );
  } else if (shapeVariant === 'diamond') {
    const points = `${round(cx)},${round(y)} ${round(x + width)},${round(cy)} ${round(cx)},${round(y + height)} ${round(x)},${round(cy)}`;
    parts.push(`<polygon points="${points}" fill="${escapeXml(fillColor)}" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}" stroke-linejoin="round" />`);
  } else if (shapeVariant === 'hexagon') {
    const dx = Math.min(24, width * 0.16);
    const points = `${round(x + dx)},${round(y)} ${round(x + width - dx)},${round(y)} ${round(x + width)},${round(cy)} ${round(x + width - dx)},${round(y + height)} ${round(x + dx)},${round(y + height)} ${round(x)},${round(cy)}`;
    parts.push(`<polygon points="${points}" fill="${escapeXml(fillColor)}" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}" stroke-linejoin="round" />`);
  } else {
    // 'card'
    parts.push(
      `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}" rx="12" fill="${escapeXml(fillColor)}" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}" />`,
      `<rect x="${round(x + 2)}" y="${round(y + 10)}" width="4" height="${round(Math.max(24, height - 20))}" rx="2" fill="${escapeXml(accentColor)}" />`,
    );
  }

  if (shapeVariant === 'card' || shapeVariant === 'rect') {
    const headerH = 42;
    parts.push(
      renderCustomIconBadge(iconName, x + 14, y + 9, accentColor, false),
      `<text x="${round(x + 44)}" y="${round(y + 21)}" dominant-baseline="central" font-size="13" font-weight="600" fill="#0f172a">${escapeXml(title)}</text>`,
      `<line x1="${round(x)}" y1="${round(y + headerH)}" x2="${round(x + width)}" y2="${round(y + headerH)}" stroke="#f1f5f9" stroke-width="1" />`,
    );
    if (badge) {
      const badgeW = Math.min(84, Math.max(44, badge.length * 7.5 + 14));
      parts.push(
        `<rect x="${round(x + width - badgeW - 10)}" y="${round(y + 12)}" width="${round(badgeW)}" height="18" rx="9" fill="${escapeXml(accentColor)}" fill-opacity="0.14" />`,
        `<text x="${round(x + width - badgeW / 2 - 10)}" y="${round(y + 21)}" text-anchor="middle" dominant-baseline="central" font-size="10.5" font-weight="700" fill="${escapeXml(accentColor)}">${escapeXml(badge)}</text>`,
      );
    }

    const extraEntries = Object.entries(props)
      .filter(([key, val]) => !CUSTOM_STYLE_KEYS.has(key) && val !== undefined && val !== '')
      .slice(0, 3);
    extraEntries.forEach(([key, val], index) => {
      const rowY = y + headerH + 18 + index * 16;
      if (rowY > y + height - 10) return;
      const formatted = typeof val === 'object' ? JSON.stringify(val) : String(val);
      parts.push(
        `<text x="${round(x + 14)}" y="${round(rowY)}" font-size="11" fill="#475569">${escapeXml(`${key}: ${formatted}`)}</text>`,
      );
    });
  } else if (shapeVariant === 'pill') {
    const iconBoxX = x + 16;
    parts.push(
      renderCustomIconBadge(iconName, iconBoxX, cy - 12, accentColor, true),
      `<text x="${round(badge ? cx - 6 : cx + 8)}" y="${round(cy)}" text-anchor="middle" dominant-baseline="central" font-size="13" font-weight="600" fill="#0f172a">${escapeXml(title)}</text>`,
    );
    if (badge) {
      const badgeW = Math.min(72, Math.max(42, badge.length * 7.2 + 12));
      parts.push(
        `<rect x="${round(x + width - badgeW - 14)}" y="${round(cy - 9)}" width="${round(badgeW)}" height="18" rx="9" fill="${escapeXml(accentColor)}" fill-opacity="0.14" />`,
        `<text x="${round(x + width - badgeW / 2 - 14)}" y="${round(cy)}" text-anchor="middle" dominant-baseline="central" font-size="10.5" font-weight="700" fill="${escapeXml(accentColor)}">${escapeXml(badge)}</text>`,
      );
    }
  } else {
    // 'diamond' | 'hexagon'
    const iconY = badge ? cy - 34 : cy - 24;
    const titleY = badge ? cy + 2 : cy + 12;
    parts.push(
      renderCustomIconBadge(iconName, cx - 12, iconY, accentColor, false),
      `<text x="${round(cx)}" y="${round(titleY)}" text-anchor="middle" dominant-baseline="central" font-size="13" font-weight="600" fill="#0f172a">${escapeXml(title)}</text>`,
    );
    if (badge) {
      const badgeW = Math.min(88, Math.max(44, badge.length * 7.2 + 14));
      parts.push(
        `<rect x="${round(cx - badgeW / 2)}" y="${round(cy + 14)}" width="${round(badgeW)}" height="18" rx="9" fill="${escapeXml(accentColor)}" fill-opacity="0.14" />`,
        `<text x="${round(cx)}" y="${round(cy + 23)}" text-anchor="middle" dominant-baseline="central" font-size="10.5" font-weight="700" fill="${escapeXml(accentColor)}">${escapeXml(badge)}</text>`,
      );
    }
  }

  parts.push(renderNodePorts(node, width, height));
  return parts.join('');
}

function renderCardNode(
  node: CoreNode,
  width: number,
  height: number,
  hasError: boolean,
  evaluation: GraphEvaluationResult | undefined,
): string {
  const x = node.position.x;
  const y = node.position.y;
  const borderColor = hasError ? '#ef4444' : '#cbd5e1';
  const strokeWidth = hasError ? 2 : 1.5;
  const evalMeta = readNodeEvalMetadata(evaluation, node.id);
  const isPending = evalMeta.status === 'pending';

  const parts: string[] = [
    `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}" rx="12" fill="#ffffff" stroke="${escapeXml(borderColor)}" stroke-width="${round(strokeWidth)}" />`,
    `<line x1="${round(x)}" y1="${round(y + 38)}" x2="${round(x + width)}" y2="${round(y + 38)}" stroke="#f1f5f9" stroke-width="1" />`,
    `<text x="${round(x + 12)}" y="${round(y + 18)}" font-size="12" font-weight="600" fill="#0f172a">${escapeXml(node.data.title || node.id)}</text>`,
    `<text x="${round(x + 12)}" y="${round(y + 31)}" font-size="10" fill="#64748b">${escapeXml(node.type)}</text>`,
  ];

  const footerText = evalMeta.formattedOutputShape
    ? `${evalMeta.formattedOutputShape}${evalMeta.summaryText ? ` · ${evalMeta.summaryText}` : ''}`
    : evalMeta.summaryText;
  if (footerText) {
    const pillColor = hasError ? '#fef2f2' : isPending ? '#fffbeb' : '#eef2ff';
    const textColor = hasError ? '#dc2626' : isPending ? '#b45309' : '#4338ca';
    parts.push(
      `<rect x="${round(x + 10)}" y="${round(y + height - 28)}" width="${round(Math.max(40, width - 20))}" height="20" rx="6" fill="${pillColor}" />`,
      `<text x="${round(x + 16)}" y="${round(y + height - 15)}" font-size="10.5" font-weight="500" fill="${textColor}">${escapeXml(footerText)}</text>`,
    );
  }

  parts.push(renderNodePorts(node, width, height));
  return parts.join('');
}

export function exportGraphToSvg(input: SvgExportInput): SvgExportOutput {
  const nodes = input.nodes ?? [];
  const edges = input.edges ?? [];
  const stickyNotes = input.stickyNotes ?? [];
  const groups = input.groups ?? [];
  const itemNotes = input.itemNotes ?? {};
  const padding = input.padding ?? DEFAULT_PADDING;

  const hiddenNodeIds = new Set<string>();
  const hiddenStickyIds = new Set<string>();
  for (const group of groups) {
    if (!group.collapsed) continue;
    for (const id of group.memberNodeIds) hiddenNodeIds.add(id);
    for (const id of group.memberStickyIds) hiddenStickyIds.add(id);
  }

  const visibleNodes = nodes.filter((node) => !hiddenNodeIds.has(node.id));
  const visibleStickies = stickyNotes.filter((sticky) => !hiddenStickyIds.has(sticky.id));
  const visibleEdges = edges.filter((edge) => !hiddenNodeIds.has(edge.source) && !hiddenNodeIds.has(edge.target));
  const nodeById = new Map(visibleNodes.map((node) => [node.id, node]));

  const errorNodeIds = new Set(
    (input.evaluation?.errors ?? [])
      .map((error) => error.nodeId)
      .filter((id): id is string => typeof id === 'string'),
  );
  const errorEdgeIds = new Set(
    (input.evaluation?.errors ?? [])
      .map((error) => error.edgeId)
      .filter((id): id is string => typeof id === 'string'),
  );

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const expandRect = (rx: number, ry: number, rw: number, rh: number, rotation?: number) => {
    const aabb = getRotatedAABB({ x: rx, y: ry, width: rw, height: rh }, rotation);
    minX = Math.min(minX, aabb.minX);
    minY = Math.min(minY, aabb.minY);
    maxX = Math.max(maxX, aabb.maxX);
    maxY = Math.max(maxY, aabb.maxY);
  };

  for (const group of groups) {
    expandRect(group.x, group.y, group.width, group.collapsed ? COLLAPSED_GROUP_HEIGHT : group.height);
  }
  for (const node of visibleNodes) {
    const { width, height } = resolveNodeDimensions(node);
    expandRect(
      node.position.x,
      node.position.y,
      width,
      height,
      node.rotation,
    );
  }
  for (const sticky of visibleStickies) {
    expandRect(sticky.x, sticky.y, sticky.width, sticky.height, sticky.rotation);
  }

  const viewBox = Number.isFinite(minX)
    ? {
        x: Math.floor(minX - padding),
        y: Math.floor(minY - padding),
        width: Math.max(240, Math.ceil(maxX - minX + padding * 2)),
        height: Math.max(160, Math.ceil(maxY - minY + padding * 2)),
      }
    : { x: 0, y: 0, width: 800, height: 500 };

  const markerDefs = new Map<string, string>();
  let clipSequence = 0;
  const defsCollector: SvgDefsCollector = {
    defsMap: markerDefs,
    allocateClipId: (prefix) => {
      clipSequence += 1;
      return `${prefix}-${clipSequence}`;
    },
  };
  const ensureArrowMarkers = (color: string): { endId: string; startId: string } => {
    const safeId = sanitizeColorId(color);
    const endId = `arrow-end-${safeId}`;
    const startId = `arrow-start-${safeId}`;
    if (!markerDefs.has(endId)) {
      markerDefs.set(
        endId,
        `<marker id="${escapeXml(endId)}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="${escapeXml(color)}" /></marker>`,
      );
    }
    if (!markerDefs.has(startId)) {
      markerDefs.set(
        startId,
        `<marker id="${escapeXml(startId)}" viewBox="0 0 10 10" refX="1.5" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 10 1.5 L 1.5 5 L 10 8.5 z" fill="${escapeXml(color)}" /></marker>`,
      );
    }
    return { endId, startId };
  };

  const groupMarkup = groups
    .map((group) => {
      const palette = getAnnotationColor(group.color);
      const height = group.collapsed ? COLLAPSED_GROUP_HEIGHT : group.height;
      const memberCount = group.memberNodeIds.length + group.memberStickyIds.length;
      const parts = [
        `<rect x="${round(group.x)}" y="${round(group.y)}" width="${round(group.width)}" height="${round(height)}" rx="12" fill="${escapeXml(palette.surface)}" fill-opacity="0.72" stroke="${escapeXml(palette.border)}" stroke-width="2" />`,
        `<rect x="${round(group.x)}" y="${round(group.y)}" width="${round(group.width)}" height="36" rx="12" fill="${escapeXml(palette.background)}" />`,
        `<text x="${round(group.x + 14)}" y="${round(group.y + 22)}" font-size="13" font-weight="700" fill="${escapeXml(palette.text)}">${escapeXml(group.title)}</text>`,
        `<text x="${round(group.x + group.width - 14)}" y="${round(group.y + 22)}" text-anchor="end" font-size="11" font-weight="500" fill="${escapeXml(palette.text)}">${escapeXml(`${memberCount} 项`)}</text>`,
      ];
      if (!group.collapsed && group.description) {
        parts.push(
          `<text x="${round(group.x + 14)}" y="${round(group.y + 52)}" font-size="11" fill="${escapeXml(palette.text)}" fill-opacity="0.8">${escapeXml(group.description)}</text>`,
        );
      }
      return `<g data-group-id="${escapeXml(group.id)}">${parts.join('')}</g>`;
    })
    .join('');

  const edgeMarkup = visibleEdges
    .map((edge) => {
      const sourceNode = nodeById.get(edge.source);
      const targetNode = nodeById.get(edge.target);
      if (!sourceNode || !targetNode) return '';

      const sourcePorts = sourceNode.data.outputs ?? resolveNodePorts(sourceNode).outputs;
      const targetPorts = targetNode.data.inputs ?? resolveNodePorts(targetNode).inputs;
      const sourcePort = resolvePort(sourcePorts, edge.sourceHandle, 'output');
      const targetPort = resolvePort(targetPorts, edge.targetHandle, 'input');

      const sourceAnchor = getPortWorldAnchor(sourceNode, sourcePort, 'output', sourcePorts);
      const targetAnchor = getPortWorldAnchor(targetNode, targetPort, 'input', targetPorts);
      const pathGeometry = computeEdgePathGeometry(sourceAnchor, targetAnchor, edge.pathStyle ?? 'bezier');

      const edgeEval = readEdgeEvalLabel(input.evaluation, edge.id);
      const isError = errorEdgeIds.has(edge.id) || edgeEval.isError;
      const strokeColor = edge.strokeColor
        ?? (typeof edge.style?.stroke === 'string' ? edge.style.stroke : undefined)
        ?? (isError ? '#ef4444' : '#64748b');
      const strokeWidth = edge.strokeWidth
        ?? (typeof edge.style?.strokeWidth === 'number' ? edge.style.strokeWidth : 1.75);
      const dashAttr = edge.dashed ? ' stroke-dasharray="6 4"' : '';

      const arrowStyle: EdgeArrowStyle = edge.arrowStyle ?? 'end';
      const markers = ensureArrowMarkers(strokeColor);
      const markerStartAttr = arrowStyle === 'start' || arrowStyle === 'both'
        ? ` marker-start="url(#${escapeXml(markers.startId)})"`
        : '';
      const markerEndAttr = arrowStyle === 'end' || arrowStyle === 'both'
        ? ` marker-end="url(#${escapeXml(markers.endId)})"`
        : '';

      const parts = [
        `<path d="${escapeXml(pathGeometry.svgPath)}" fill="none" stroke="${escapeXml(strokeColor)}" stroke-width="${round(strokeWidth)}" stroke-linecap="round"${dashAttr}${markerStartAttr}${markerEndAttr} />`,
      ];

      const note = itemNotes[edge.id];
      const labelPieces = [edge.label, edgeEval.text, note?.content ? `📝 ${splitLines(note.content)[0]}` : undefined]
        .filter((piece): piece is string => typeof piece === 'string' && piece.trim().length > 0);
      if (labelPieces.length > 0) {
        const labelText = labelPieces.join(' · ');
        const pillWidth = Math.max(44, Math.min(260, labelText.length * 7.2 + 18));
        parts.push(
          `<rect x="${round(pathGeometry.labelPoint.x - pillWidth / 2)}" y="${round(pathGeometry.labelPoint.y - 11)}" width="${round(pillWidth)}" height="22" rx="11" fill="#ffffff" stroke="${escapeXml(isError ? '#fca5a5' : '#cbd5e1')}" stroke-width="1" />`,
          `<text x="${round(pathGeometry.labelPoint.x)}" y="${round(pathGeometry.labelPoint.y + 3.5)}" text-anchor="middle" font-size="10.5" font-weight="500" fill="${escapeXml(isError ? '#dc2626' : '#334155')}">${escapeXml(labelText)}</text>`,
        );
      }

      return `<g data-edge-id="${escapeXml(edge.id)}">${parts.join('')}</g>`;
    })
    .join('');

  const renderSingleNodeMarkup = (node: CoreNode): string => {
    const { width, height } = resolveNodeDimensions(node);
    const cx = node.position.x + width / 2;
    const cy = node.position.y + height / 2;
    const rotation = normalizeRotation(node.rotation);
    const hasError = errorNodeIds.has(node.id);
    let body: string;
    if (node.type.startsWith('core.shape.')) {
      body = renderShapeNode(node, width, height, hasError);
    } else if (node.type === 'core.output') {
      body = renderOutputNode(node, width, height, hasError);
    } else if (node.type === 'core.merge') {
      body = renderMergeNode(node, width, height, hasError);
    } else if (node.type === 'core.card.table') {
      body = renderTableNode(node, width, height, hasError);
    } else if (node.type === 'core.card.swimlane') {
      body = renderSwimlaneNode(node, width, height, hasError);
    } else if (node.type === 'core.card.image') {
      body = renderImageNode(node, width, height, hasError, defsCollector);
    } else if (node.type === 'core.card.code') {
      body = renderCodeNode(node, width, height, hasError, defsCollector);
    } else if (node.type === 'core.custom') {
      body = renderCustomNode(node, width, height, hasError);
    } else {
      body = renderCardNode(node, width, height, hasError, input.evaluation);
    }
    const transformAttr = rotation !== 0
      ? ` transform="rotate(${round(rotation)}, ${round(cx)}, ${round(cy)})"`
      : '';
    return `<g data-node-id="${escapeXml(node.id)}"${transformAttr}>${body}</g>`;
  };

  const swimlaneMarkup = visibleNodes
    .filter((node) => node.type === 'core.card.swimlane')
    .map(renderSingleNodeMarkup)
    .join('');

  const nodeMarkup = visibleNodes
    .filter((node) => node.type !== 'core.card.swimlane')
    .map(renderSingleNodeMarkup)
    .join('');

  const stickyMarkup = visibleStickies
    .map((sticky) => {
      const palette = getAnnotationColor(sticky.color);
      const cx = sticky.x + sticky.width / 2;
      const cy = sticky.y + sticky.height / 2;
      const rotation = normalizeRotation(sticky.rotation);
      const transformAttr = rotation !== 0
        ? ` transform="rotate(${round(rotation)}, ${round(cx)}, ${round(cy)})"`
        : '';
      const lines = splitLines(sticky.content).slice(0, 8);
      const textLines = lines
        .map((line, index) => (
          `<text x="${round(sticky.x + 12)}" y="${round(sticky.y + 28 + index * 16)}" font-size="11.5" fill="${escapeXml(palette.text)}">${escapeXml(line)}</text>`
        ))
        .join('');
      return `<g data-sticky-id="${escapeXml(sticky.id)}"${transformAttr}><rect x="${round(sticky.x)}" y="${round(sticky.y)}" width="${round(sticky.width)}" height="${round(sticky.height)}" rx="12" fill="${escapeXml(palette.background)}" stroke="${escapeXml(palette.border)}" stroke-width="1.5" />${textLines}</g>`;
    })
    .join('');

  const defsMarkup = markerDefs.size > 0
    ? `<defs>${[...markerDefs.values()].join('')}</defs>`
    : '';

  const svg = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${viewBox.width}" height="${viewBox.height}" viewBox="${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif">`,
    defsMarkup,
    `<rect x="${viewBox.x}" y="${viewBox.y}" width="${viewBox.width}" height="${viewBox.height}" fill="#f8fafc" />`,
    groupMarkup,
    swimlaneMarkup,
    edgeMarkup,
    nodeMarkup,
    stickyMarkup,
    `</svg>`,
  ].join('');

  return {
    svg,
    width: viewBox.width,
    height: viewBox.height,
    viewBox,
  };
}
