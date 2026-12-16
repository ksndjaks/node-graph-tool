import {
  computeDagreLayout,
  detectCycle,
  getRotatedAABB,
  normalizeRotation,
  resolveNodeRect,
  runExtensionPipeline,
} from '../engine';
import { extensionRegistry, nodeRegistry, resolveNodePorts } from '../registry';
import { useFlowStore } from '../store';
import type { FlowStoreApi } from '../store';
import { serializeFlowProject } from '../store/persistence';
import type { GroupFrameAnnotation, ItemNoteAnnotation, StickyNoteAnnotation } from '../types/annotations';
import type { NodeTypeDefinition } from '../types/extension';
import type { CoreEdge, CoreNode, FlowPort, PortSide } from '../types/graph';
import type { FlowProjectFile } from '../types/project';
import type { FlowDocumentSnapshot, FlowState } from '../types/store';
import { cloneValue, createId, nowIso } from '../utils/id';
import { planAutoFixLayout } from './autoFixLayout';
import type { AutoFixLayoutPlan } from './autoFixLayout';
import { lintLayout as runLayoutLint } from './layoutLinter';
import type { LayoutLintOptions } from './layoutLinter';
import { scoreLayoutQuality } from './layoutScore';
import type { LayoutQualityScore, LayoutScoreOptions } from './layoutScore';
import { getCorePreset, listCorePresets } from '../presets';
import { exportGraphToSvg } from './svgExporter';
import type {
  AgentCapabilitiesFilterOptions,
  AgentCapabilitiesOptions,
  AgentCapabilitiesResult,
  AgentCompactCapabilitiesOptions,
  AgentCompactCapabilitiesResult,
  AgentCorePresetSummary,
  AgentCompactGraphSummaryOptions,
  AgentCompactGraphSummaryResult,
  AgentEvaluationErrorSummary,
  AgentFullCapabilitiesOptions,
  AgentFullGraphSummaryOptions,
  AgentGraphBBox,
  AgentGraphCounts,
  AgentGraphSummaryOptions,
  AgentGraphSummaryResult,
  AgentLayoutLintResult,
  AgentLayoutWarningPayload,
  AgentNormalGraphSummaryOptions,
  AgentActionResult,
  AgentAutoFixOptions,
  AgentAutoFixResult,
  AgentLoadPresetOptions,
  AgentNormalGraphSummaryResult,
  AgentNoteSummary,
  AgentNoteInput,
  AgentOperation,
  CapturePreviewPngOptions,
  DiagramEdgeSpec,
  DiagramSpec,
  NodeGraphAgentApi,
} from './types';

function createAgentPrefixedId(prefix: string): string {
  return createId(prefix).replace(`${prefix}-`, `${prefix}_`);
}

function toItemNote(
  note: string | AgentNoteInput,
  timestamp: string,
): ItemNoteAnnotation {
  if (typeof note === 'string') {
    return { content: note, updatedAt: timestamp };
  }
  return {
    content: note.content,
    ...(note.author ? { author: note.author } : {}),
    updatedAt: timestamp,
    ...(note.exportAsCodeComment !== undefined ? { exportAsCodeComment: note.exportAsCodeComment } : {}),
  };
}

function applyMembershipInDraft(
  draft: FlowDocumentSnapshot,
  kind: 'node' | 'sticky',
  itemId: string,
  targetGroupId: string | null,
): void {
  const timestamp = nowIso();
  if (targetGroupId !== null && !draft.groups.some((group) => group.id === targetGroupId)) {
    throw new Error(`目标分组不存在: ${targetGroupId}`);
  }
  const key = kind === 'node' ? 'memberNodeIds' : 'memberStickyIds';
  draft.groups = draft.groups.map((group) => {
    const current = group[key];
    const shouldContain = group.id === targetGroupId;
    const contains = current.includes(itemId);
    if (shouldContain === contains) return group;
    const nextIds = shouldContain
      ? [...current, itemId]
      : current.filter((id) => id !== itemId);
    return { ...group, [key]: nextIds, updatedAt: timestamp };
  });
}

function createCoreNodeFromInput(input: {
  id?: string;
  type: string;
  title?: string;
  position?: { x: number; y: number };
  width?: number;
  height?: number;
  rotation?: number;
  customProps?: Record<string, unknown>;
  inputs?: CoreNode['data']['inputs'];
  outputs?: CoreNode['data']['outputs'];
  style?: Record<string, string | number>;
  data?: Partial<CoreNode['data']>;
}): CoreNode {
  const definition = nodeRegistry.get(input.type);
  if (!definition) {
    throw new Error(`未注册的节点类型: ${input.type}`);
  }
  const id = input.id ?? createAgentPrefixedId(input.type.replace(/\./g, '_'));
  const base = nodeRegistry.createNode(input.type, input.position ?? { x: 0, y: 0 }, {
    id,
    width: input.width,
    height: input.height,
    data: {
      ...input.data,
      ...(input.title !== undefined ? { title: input.title } : {}),
      customProps: {
        ...(input.data?.customProps ? cloneValue(input.data.customProps) : {}),
        ...(input.customProps ? cloneValue(input.customProps) : {}),
      },
      ...(input.inputs !== undefined ? { inputs: cloneValue(input.inputs) } : {}),
      ...(input.outputs !== undefined ? { outputs: cloneValue(input.outputs) } : {}),
    },
  });
  if (input.rotation !== undefined) {
    base.rotation = normalizeRotation(input.rotation);
  }
  if (input.style !== undefined) {
    base.style = cloneValue(input.style);
  }
  return base;
}

function createCoreEdgeFromInput(
  input: (Partial<CoreEdge> | DiagramEdgeSpec) & { source: string; target: string },
): CoreEdge {
  const customStyle = input.style ? cloneValue(input.style) : undefined;
  const customData = 'data' in input && input.data ? cloneValue(input.data) : undefined;
  return {
    id: input.id ?? createAgentPrefixedId('edge'),
    source: input.source,
    target: input.target,
    sourceHandle: input.sourceHandle ?? null,
    targetHandle: input.targetHandle ?? null,
    type: ('type' in input ? input.type : undefined) ?? 'core.annotated',
    ...(input.pathStyle !== undefined ? { pathStyle: input.pathStyle } : {}),
    ...(input.arrowStyle !== undefined ? { arrowStyle: input.arrowStyle } : {}),
    ...(input.dashed !== undefined ? { dashed: input.dashed } : {}),
    ...(input.strokeColor !== undefined ? { strokeColor: input.strokeColor } : {}),
    ...(input.strokeWidth !== undefined ? { strokeWidth: input.strokeWidth } : {}),
    ...(input.label !== undefined ? { label: input.label } : {}),
    ...(input.animated !== undefined ? { animated: input.animated } : {}),
    ...(customStyle !== undefined ? { style: customStyle } : {}),
    ...(customData !== undefined ? { data: customData } : {}),
  };
}

function alignDraftItems(
  draft: FlowDocumentSnapshot,
  ids: string[],
  mode: 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom',
): void {
  const idSet = new Set(ids);
  const items = [
    ...draft.nodes.filter((node) => idSet.has(node.id)).map((node) => {
      const rect = { x: node.position.x, y: node.position.y, width: node.width ?? 180, height: node.height ?? 110 };
      return { kind: 'node' as const, id: node.id, aabb: getRotatedAABB(rect, node.rotation) };
    }),
    ...draft.stickyNotes.filter((sticky) => idSet.has(sticky.id)).map((sticky) => ({
      kind: 'sticky' as const,
      id: sticky.id,
      aabb: getRotatedAABB(sticky, sticky.rotation),
    })),
  ];
  if (items.length < 2) return;

  const minX = Math.min(...items.map((item) => item.aabb.minX));
  const maxX = Math.max(...items.map((item) => item.aabb.maxX));
  const minY = Math.min(...items.map((item) => item.aabb.minY));
  const maxY = Math.max(...items.map((item) => item.aabb.maxY));
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const deltaByKey = new Map<string, { dx: number; dy: number }>();

  for (const item of items) {
    let dx = 0;
    let dy = 0;
    if (mode === 'left') dx = minX - item.aabb.minX;
    else if (mode === 'center-x') dx = centerX - item.aabb.center.x;
    else if (mode === 'right') dx = maxX - item.aabb.maxX;
    else if (mode === 'top') dy = minY - item.aabb.minY;
    else if (mode === 'center-y') dy = centerY - item.aabb.center.y;
    else dy = maxY - item.aabb.maxY;
    deltaByKey.set(`${item.kind}:${item.id}`, { dx, dy });
  }

  draft.nodes = draft.nodes.map((node) => {
    const delta = deltaByKey.get(`node:${node.id}`);
    return delta ? { ...node, position: { x: node.position.x + delta.dx, y: node.position.y + delta.dy } } : node;
  });
  const timestamp = nowIso();
  draft.stickyNotes = draft.stickyNotes.map((sticky) => {
    const delta = deltaByKey.get(`sticky:${sticky.id}`);
    return delta ? { ...sticky, x: sticky.x + delta.dx, y: sticky.y + delta.dy, updatedAt: timestamp } : sticky;
  });
}

function distributeDraftItems(draft: FlowDocumentSnapshot, ids: string[], axis: 'x' | 'y'): void {
  const idSet = new Set(ids);
  const items = [
    ...draft.nodes.filter((node) => idSet.has(node.id)).map((node) => {
      const rect = { x: node.position.x, y: node.position.y, width: node.width ?? 180, height: node.height ?? 110 };
      return { kind: 'node' as const, id: node.id, aabb: getRotatedAABB(rect, node.rotation) };
    }),
    ...draft.stickyNotes.filter((sticky) => idSet.has(sticky.id)).map((sticky) => ({
      kind: 'sticky' as const,
      id: sticky.id,
      aabb: getRotatedAABB(sticky, sticky.rotation),
    })),
  ];
  if (items.length < 3) return;

  items.sort((a, b) => (axis === 'x' ? a.aabb.minX - b.aabb.minX : a.aabb.minY - b.aabb.minY));
  const first = items[0];
  const last = items[items.length - 1];
  const totalSpan = axis === 'x' ? last.aabb.maxX - first.aabb.minX : last.aabb.maxY - first.aabb.minY;
  const occupied = items.reduce((sum, item) => sum + (axis === 'x' ? item.aabb.width : item.aabb.height), 0);
  const gap = (totalSpan - occupied) / (items.length - 1);
  let cursor = axis === 'x' ? first.aabb.minX : first.aabb.minY;

  const deltaByKey = new Map<string, { dx: number; dy: number }>();
  for (const item of items) {
    if (axis === 'x') {
      deltaByKey.set(`${item.kind}:${item.id}`, { dx: cursor - item.aabb.minX, dy: 0 });
      cursor += item.aabb.width + gap;
    } else {
      deltaByKey.set(`${item.kind}:${item.id}`, { dx: 0, dy: cursor - item.aabb.minY });
      cursor += item.aabb.height + gap;
    }
  }

  draft.nodes = draft.nodes.map((node) => {
    const delta = deltaByKey.get(`node:${node.id}`);
    return delta ? { ...node, position: { x: node.position.x + delta.dx, y: node.position.y + delta.dy } } : node;
  });
  const timestamp = nowIso();
  draft.stickyNotes = draft.stickyNotes.map((sticky) => {
    const delta = deltaByKey.get(`sticky:${sticky.id}`);
    return delta ? { ...sticky, x: sticky.x + delta.dx, y: sticky.y + delta.dy, updatedAt: timestamp } : sticky;
  });
}

function matchDraftSizes(draft: FlowDocumentSnapshot, ids: string[], dimension: 'width' | 'height'): void {
  const ordered = ids
    .map((id) => {
      const node = draft.nodes.find((candidate) => candidate.id === id);
      if (node) return { kind: 'node' as const, id, width: node.width ?? 180, height: node.height ?? 110 };
      const sticky = draft.stickyNotes.find((candidate) => candidate.id === id);
      if (sticky) return { kind: 'sticky' as const, id, width: sticky.width, height: sticky.height };
      return null;
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
  if (ordered.length < 2) return;

  const targetValue = ordered[0][dimension];
  const idSet = new Set(ordered.map((item) => item.id));
  draft.nodes = draft.nodes.map((node) => (idSet.has(node.id) ? { ...node, [dimension]: targetValue } : node));
  const timestamp = nowIso();
  draft.stickyNotes = draft.stickyNotes.map((sticky) => (
    idSet.has(sticky.id) ? { ...sticky, [dimension]: targetValue, updatedAt: timestamp } : sticky
  ));
}

function applySingleOperation(draft: FlowDocumentSnapshot, op: AgentOperation): void {
  const timestamp = nowIso();
  switch (op.op) {
    case 'setMetadata': {
      draft.metadata = { ...draft.metadata, ...cloneValue(op.patch) };
      return;
    }
    case 'addNode': {
      const node = createCoreNodeFromInput(op.node);
      if (draft.nodes.some((candidate) => candidate.id === node.id)) {
        throw new Error(`节点 id 已存在: ${node.id}`);
      }
      draft.nodes.push(node);
      return;
    }
    case 'updateNode': {
      const idx = draft.nodes.findIndex((node) => node.id === op.id);
      if (idx === -1) throw new Error(`节点不存在: ${op.id}`);
      const patch = cloneValue(op.patch);
      if (typeof patch.rotation === 'number') patch.rotation = normalizeRotation(patch.rotation);
      draft.nodes[idx] = { ...draft.nodes[idx], ...patch, id: op.id };
      return;
    }
    case 'updateNodeData': {
      const idx = draft.nodes.findIndex((node) => node.id === op.id);
      if (idx === -1) throw new Error(`节点不存在: ${op.id}`);
      const current = draft.nodes[idx];
      const nextData = { ...current.data, ...cloneValue(op.patch) };
      const currentPorts = resolveNodePorts(current);
      const nextPorts = resolveNodePorts({ ...current, data: nextData });
      draft.nodes[idx] = { ...current, data: nextData };

      const removedEdgeIds = new Set<string>();
      if (Object.prototype.hasOwnProperty.call(op.patch, 'outputs')) {
        const keep = new Set(nextPorts.outputs.map((port) => port.id));
        const dropped = new Set(currentPorts.outputs.map((p) => p.id).filter((id) => !keep.has(id)));
        for (const edge of draft.edges) {
          if (edge.source === op.id && edge.sourceHandle != null && dropped.has(edge.sourceHandle)) {
            removedEdgeIds.add(edge.id);
          }
        }
      }
      if (Object.prototype.hasOwnProperty.call(op.patch, 'inputs')) {
        const keep = new Set(nextPorts.inputs.map((port) => port.id));
        const dropped = new Set(currentPorts.inputs.map((p) => p.id).filter((id) => !keep.has(id)));
        for (const edge of draft.edges) {
          if (edge.target === op.id && edge.targetHandle != null && dropped.has(edge.targetHandle)) {
            removedEdgeIds.add(edge.id);
          }
        }
      }
      if (removedEdgeIds.size > 0) {
        draft.edges = draft.edges.filter((edge) => !removedEdgeIds.has(edge.id));
        for (const edgeId of removedEdgeIds) delete draft.itemNotes[edgeId];
      }
      return;
    }
    case 'removeNodes': {
      const nodeIds = new Set(op.ids);
      const removedEdgeIds = new Set(
        draft.edges
          .filter((edge) => nodeIds.has(edge.source) || nodeIds.has(edge.target))
          .map((edge) => edge.id),
      );
      draft.nodes = draft.nodes.filter((node) => !nodeIds.has(node.id));
      draft.edges = draft.edges.filter((edge) => !removedEdgeIds.has(edge.id));
      draft.groups = draft.groups.map((group) => ({
        ...group,
        memberNodeIds: group.memberNodeIds.filter((id) => !nodeIds.has(id)),
      }));
      for (const id of [...nodeIds, ...removedEdgeIds]) delete draft.itemNotes[id];
      return;
    }
    case 'addEdge': {
      const edge = createCoreEdgeFromInput(op.edge);
      if (draft.edges.some((candidate) => candidate.id === edge.id)) {
        throw new Error(`连线 id 已存在: ${edge.id}`);
      }
      if (!draft.nodes.some((n) => n.id === edge.source) || !draft.nodes.some((n) => n.id === edge.target)) {
        throw new Error(`连线 ${edge.source} -> ${edge.target} 引用了不存在的节点`);
      }
      draft.edges.push(edge);
      return;
    }
    case 'updateEdge': {
      const idx = draft.edges.findIndex((edge) => edge.id === op.id);
      if (idx === -1) throw new Error(`连线不存在: ${op.id}`);
      draft.edges[idx] = { ...draft.edges[idx], ...cloneValue(op.patch), id: op.id };
      return;
    }
    case 'removeEdges': {
      const edgeIds = new Set(op.ids);
      draft.edges = draft.edges.filter((edge) => !edgeIds.has(edge.id));
      for (const edgeId of edgeIds) delete draft.itemNotes[edgeId];
      return;
    }
    case 'addSticky': {
      const id = op.sticky.id ?? createAgentPrefixedId('sticky');
      if (draft.stickyNotes.some((sticky) => sticky.id === id)) {
        throw new Error(`便利贴 id 已存在: ${id}`);
      }
      const sticky: StickyNoteAnnotation = {
        id,
        x: op.sticky.x,
        y: op.sticky.y,
        width: op.sticky.width ?? 200,
        height: op.sticky.height ?? 140,
        content: op.sticky.content,
        color: op.sticky.color ?? '#FEF3C7',
        ...(op.sticky.rotation !== undefined ? { rotation: normalizeRotation(op.sticky.rotation) } : {}),
        ...(op.sticky.author ? { author: op.sticky.author } : {}),
        createdAt: op.sticky.createdAt ?? timestamp,
        updatedAt: op.sticky.updatedAt ?? timestamp,
      };
      draft.stickyNotes.push(sticky);
      return;
    }
    case 'updateSticky': {
      const idx = draft.stickyNotes.findIndex((sticky) => sticky.id === op.id);
      if (idx === -1) throw new Error(`便利贴不存在: ${op.id}`);
      const patch = cloneValue(op.patch);
      if (typeof patch.rotation === 'number') patch.rotation = normalizeRotation(patch.rotation);
      draft.stickyNotes[idx] = { ...draft.stickyNotes[idx], ...patch, id: op.id, updatedAt: timestamp };
      return;
    }
    case 'removeStickies': {
      const stickyIds = new Set(op.ids);
      draft.stickyNotes = draft.stickyNotes.filter((sticky) => !stickyIds.has(sticky.id));
      draft.groups = draft.groups.map((group) => ({
        ...group,
        memberStickyIds: group.memberStickyIds.filter((id) => !stickyIds.has(id)),
      }));
      for (const id of stickyIds) delete draft.itemNotes[id];
      return;
    }
    case 'addGroup': {
      const id = op.group.id ?? createAgentPrefixedId('group');
      if (draft.groups.some((group) => group.id === id)) {
        throw new Error(`分组 id 已存在: ${id}`);
      }
      const group: GroupFrameAnnotation = {
        id,
        title: op.group.title ?? '新分组',
        ...(op.group.description ? { description: op.group.description } : {}),
        color: op.group.color ?? '#DBEAFE',
        collapsed: op.group.collapsed ?? false,
        memberNodeIds: [...(op.group.memberNodeIds ?? [])],
        memberStickyIds: [...(op.group.memberStickyIds ?? [])],
        x: op.group.x,
        y: op.group.y,
        width: op.group.width ?? 420,
        height: op.group.height ?? 280,
        createdAt: op.group.createdAt ?? timestamp,
        updatedAt: op.group.updatedAt ?? timestamp,
      };
      draft.groups.push(group);
      return;
    }
    case 'updateGroup': {
      const idx = draft.groups.findIndex((group) => group.id === op.id);
      if (idx === -1) throw new Error(`分组不存在: ${op.id}`);
      draft.groups[idx] = { ...draft.groups[idx], ...cloneValue(op.patch), id: op.id, updatedAt: timestamp };
      return;
    }
    case 'removeGroups': {
      const groupIds = new Set(op.ids);
      draft.groups = draft.groups.filter((group) => !groupIds.has(group.id));
      for (const id of groupIds) delete draft.itemNotes[id];
      return;
    }
    case 'setItemNote': {
      if (op.note === null) {
        delete draft.itemNotes[op.itemId];
      } else {
        draft.itemNotes[op.itemId] = {
          ...cloneValue(op.note),
          updatedAt: op.note.updatedAt ?? timestamp,
        };
      }
      return;
    }
    case 'setItemGroupMembership': {
      applyMembershipInDraft(draft, op.kind, op.itemId, op.targetGroupId);
      return;
    }
    case 'setItemRotation': {
      const rotation = normalizeRotation(op.rotation);
      if (op.kind === 'node') {
        const node = draft.nodes.find((candidate) => candidate.id === op.id);
        if (!node) throw new Error(`节点不存在: ${op.id}`);
        node.rotation = rotation;
      } else {
        const sticky = draft.stickyNotes.find((candidate) => candidate.id === op.id);
        if (!sticky) throw new Error(`便利贴不存在: ${op.id}`);
        sticky.rotation = rotation;
        sticky.updatedAt = timestamp;
      }
      return;
    }
    case 'setNodePortPosition': {
      const node = draft.nodes.find((candidate) => candidate.id === op.nodeId);
      if (!node) throw new Error(`节点不存在: ${op.nodeId}`);
      const resolved = resolveNodePorts(node);
      const key = op.kind === 'input' ? 'inputs' : 'outputs';
      const list = resolved[key];
      if (!list.some((port) => port.id === op.portId)) {
        throw new Error(`端口 ${op.portId} 不存在于节点 ${op.nodeId}`);
      }
      const clampedOffset = op.offset !== undefined && Number.isFinite(op.offset)
        ? Math.min(100, Math.max(0, op.offset))
        : undefined;
      node.data = {
        ...node.data,
        [key]: list.map((port) => {
          if (port.id !== op.portId) return { ...port };
          return {
            ...port,
            position: op.position,
            ...(clampedOffset !== undefined ? { offset: clampedOffset } : {}),
          };
        }),
      };
      return;
    }
    case 'alignItems': {
      alignDraftItems(draft, op.ids, op.mode);
      return;
    }
    case 'distributeItems': {
      distributeDraftItems(draft, op.ids, op.axis);
      return;
    }
    case 'matchSize': {
      matchDraftSizes(draft, op.ids, op.dimension);
      return;
    }
    case 'autoLayout': {
      if (draft.nodes.length === 0) return;
      const layout = computeDagreLayout(draft.nodes, draft.edges, op.options);
      draft.nodes = draft.nodes.map((node) => ({
        ...node,
        position: { ...layout.positions[node.id] },
      }));
      return;
    }
    case 'toggleExtension': {
      if (!extensionRegistry.get(op.id)) {
        throw new Error(`未注册的扩展: ${op.id}`);
      }
      const currentEnabled = draft.metadata.enabledExtensions.includes(op.id);
      const nextEnabled = op.enabled ?? !currentEnabled;
      draft.metadata = {
        ...draft.metadata,
        enabledExtensions: nextEnabled
          ? [...new Set([...draft.metadata.enabledExtensions, op.id])]
          : draft.metadata.enabledExtensions.filter((id) => id !== op.id),
      };
    }
  }
}

async function nextAnimationFrame(): Promise<void> {
  if (typeof requestAnimationFrame !== 'function') return;
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

async function waitForRenderSettled(): Promise<void> {
  await nextAnimationFrame();
  await nextAnimationFrame();
}

async function rasterizeSvgToPngDataUrl(
  svg: string,
  width: number,
  height: number,
  scale: number,
): Promise<string> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    throw new Error('当前无 DOM 环境，无法将 SVG 栅格化为 2D PNG');
  }
  const pixelWidth = Math.max(1, Math.round(width * scale));
  const pixelHeight = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法创建 2D Canvas 绘图上下文');
  }

  const encoded = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('SVG 栅格化加载失败'));
    img.src = encoded;
  });

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, pixelWidth, pixelHeight);
  ctx.drawImage(image, 0, 0, pixelWidth, pixelHeight);
  return canvas.toDataURL('image/png');
}

const PORT_DEFAULT_SIDE: Record<'input' | 'output', PortSide> = { input: 'left', output: 'right' };
const COMPACT_PREVIEW_CHARS = 80;
const NORMAL_PREVIEW_CHARS = 120;
const NORMAL_TEXT_LIMIT = 512;
const MAX_CUSTOM_VALUE_DEPTH = 3;
const BASE64_DATA_URI_PATTERN = /^data:[\w.+-]+\/[\w.+-]+;base64,/i;

/**
 * Encodes ports as `id` strings, appending `@side` only for non-default sides, so a
 * compact capability listing stays small without losing port placement.
 */
function encodeCompactPortIds(ports: FlowPort[] | undefined, kind: 'input' | 'output'): string[] | undefined {
  if (!ports || ports.length === 0) return undefined;
  const fallback = PORT_DEFAULT_SIDE[kind];
  return ports.map((port) => (port.position && port.position !== fallback ? `${port.id}@${port.position}` : port.id));
}

function normalizeNodeIdFilter(nodeIds: string[] | undefined): string[] | undefined {
  if (!nodeIds) return undefined;
  const unique = [...new Set(nodeIds
    .filter((id): id is string => typeof id === 'string')
    .map((id) => id.trim())
    .filter((id) => id.length > 0))];
  return unique.length > 0 ? unique : undefined;
}

function summarizeText(text: string, limit: number): string {
  const flattened = text.replace(/\s+/g, ' ').trim();
  if (flattened.length <= limit) return flattened;
  return `${flattened.slice(0, limit)}…`;
}

function summarizeNote(note: ItemNoteAnnotation | undefined): AgentNoteSummary | undefined {
  if (!note) return undefined;
  return {
    ...(note.author !== undefined ? { author: note.author } : {}),
    ...(note.exportAsCodeComment !== undefined ? { exportAsCodeComment: note.exportAsCodeComment } : {}),
    length: note.content.length,
    preview: summarizeText(note.content, NORMAL_PREVIEW_CHARS),
  };
}

/** Collapses embedded base64 payloads and truncates oversized text such as code blobs. */
function sanitizeCustomValue(value: unknown, depth: number): unknown {
  if (typeof value === 'string') {
    if (BASE64_DATA_URI_PATTERN.test(value)) return `[base64 omitted: ${value.length} chars]`;
    if (value.length > NORMAL_TEXT_LIMIT) return `${value.slice(0, NORMAL_TEXT_LIMIT)}…[${value.length} chars]`;
    return value;
  }
  if (Array.isArray(value)) {
    if (depth >= MAX_CUSTOM_VALUE_DEPTH) return `[${value.length} items]`;
    return value.map((item) => sanitizeCustomValue(item, depth + 1));
  }
  if (value !== null && typeof value === 'object') {
    if (depth >= MAX_CUSTOM_VALUE_DEPTH) return '[object]';
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => [key, sanitizeCustomValue(item, depth + 1)]));
  }
  return value;
}

function sanitizeCustomProps(props: Record<string, unknown> | undefined): Record<string, unknown> {
  const source = props ?? {};
  return Object.fromEntries(Object.entries(source).map(([key, value]) => [key, sanitizeCustomValue(value, 0)]));
}

function toGraphBBox(rect: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number }): AgentGraphBBox {
  return { minX: rect.minX, minY: rect.minY, maxX: rect.maxX, maxY: rect.maxY, width: rect.width, height: rect.height };
}

function resolveNodeBBox(node: CoreNode): AgentGraphBBox {
  return toGraphBBox(getRotatedAABB(resolveNodeRect(node), node.rotation));
}

function listCapabilityNodeDefinitions(options?: AgentCapabilitiesFilterOptions): NodeTypeDefinition[] {
  let definitions = nodeRegistry.list();
  const group = options?.group?.trim();
  if (group) definitions = definitions.filter((definition) => definition.group === group);
  const extensionId = options?.extension?.trim();
  if (extensionId) {
    const owned = new Set((extensionRegistry.get(extensionId)?.nodeTypes ?? []).map((nodeType) => nodeType.type));
    definitions = definitions.filter((definition) => owned.has(definition.type));
  }
  return definitions;
}

function listCapabilityExtensions(extensionId: string | undefined) {
  const target = extensionId?.trim();
  const extensions = extensionRegistry.list();
  return target ? extensions.filter((extension) => extension.id === target) : extensions;
}

/** Runs the layout linter over a snapshot of the given store without touching it. */
function lintSnapshot(state: FlowState, options?: LayoutLintOptions): AgentLayoutLintResult {
  return {
    ok: true,
    documentRevision: state.documentRevision,
    report: runLayoutLint(state.exportProject(), options),
  };
}

function buildLayoutWarnings(project: FlowProjectFile, includeLayoutWarnings: boolean | undefined): AgentLayoutWarningPayload {
  if (!includeLayoutWarnings) return {};
  const report = runLayoutLint(project);
  return { layoutWarnings: report.issues, layoutLint: report };
}

/**
 * Core technical templates as advertised by `get_capabilities`.
 * They belong to no extension, so an extension-filtered query hides them.
 */
function listCorePresetSummaries(
  options?: AgentCapabilitiesFilterOptions,
): AgentCorePresetSummary[] {
  if (options?.extension) return [];
  return listCorePresets().map((preset) => ({
    id: preset.id,
    name: preset.name,
    ...(preset.description !== undefined ? { description: preset.description } : {}),
    ...(preset.category !== undefined ? { category: preset.category } : {}),
    ...(preset.recommendedProfile !== undefined
      ? { recommendedProfile: preset.recommendedProfile }
      : {}),
  }));
}

function buildCapabilities(
  state: FlowState,
  options?: AgentCapabilitiesOptions,
): AgentCapabilitiesResult | AgentCompactCapabilitiesResult {
  const enabledSet = new Set(state.metadata.enabledExtensions);
  const definitions = listCapabilityNodeDefinitions(options);
  const extensions = listCapabilityExtensions(options?.extension);

  if (options?.detail === 'compact') {
    return {
      ok: true,
      documentRevision: state.documentRevision,
      detail: 'compact',
      nodeTypes: definitions.map((definition) => ({
        type: definition.type,
        label: definition.label,
        ...(definition.group !== undefined ? { group: definition.group } : {}),
        ...(definition.inputs?.length ? { inputs: encodeCompactPortIds(definition.inputs, 'input') } : {}),
        ...(definition.outputs?.length ? { outputs: encodeCompactPortIds(definition.outputs, 'output') } : {}),
      })),
      extensions: extensions.map((extension) => ({
        id: extension.id,
        enabled: enabledSet.has(extension.id),
        presets: (extension.presets ?? []).map((preset) => preset.id),
      })),
      corePresets: listCorePresetSummaries(options).map((preset) => preset.id),
    };
  }

  return {
    ok: true,
    documentRevision: state.documentRevision,
    nodeTypes: definitions.map((definition) => ({
      type: definition.type,
      label: definition.label,
      group: definition.group,
      description: definition.description,
      defaultSize: definition.defaultSize,
      accentColor: definition.accentColor,
      iconKey: definition.iconKey,
      defaultCustomProps: definition.defaultData?.customProps
        ? cloneValue(definition.defaultData.customProps)
        : undefined,
      inputs: definition.inputs,
      outputs: definition.outputs,
      supportsDynamicPorts: definition.supportsDynamicPorts,
    })),
    extensions: extensions.map((extension) => ({
      id: extension.id,
      name: extension.name,
      version: extension.version,
      enabled: enabledSet.has(extension.id),
      presets: (extension.presets ?? []).map((preset) => ({
        id: preset.id,
        name: preset.name,
        description: preset.description,
      })),
      capabilities: extension.agentCapabilities?.describeCapabilities?.(),
    })),
    corePresets: listCorePresetSummaries(options),
    formats: {
      export: ['flow-json', 'svg', 'png-2d', 'png-3d', 'code'],
      edgePathStyles: ['bezier', 'straight', 'step', 'smoothstep'],
      edgeArrowStyles: ['end', 'none', 'start', 'both'],
      portSides: ['left', 'right', 'top', 'bottom'] satisfies PortSide[],
      alignModes: ['left', 'center-x', 'right', 'top', 'center-y', 'bottom'],
    },
  };
}

function buildGraphSummary(
  state: FlowState,
  options?: AgentGraphSummaryOptions,
): AgentGraphSummaryResult | AgentCompactGraphSummaryResult | AgentNormalGraphSummaryResult {
  const nodeIdFilter = normalizeNodeIdFilter(options?.nodeIds);
  const nodeSet = nodeIdFilter ? new Set(nodeIdFilter) : null;
  const nodes = nodeSet ? state.nodes.filter((node) => nodeSet.has(node.id)) : state.nodes;
  const edges = nodeSet
    ? state.edges.filter((edge) => nodeSet.has(edge.source) || nodeSet.has(edge.target))
    : state.edges;
  const returnedEdgeIds = new Set(edges.map((edge) => edge.id));
  // counts always describe the whole document, even when nodeIds narrows the payload.
  const counts: AgentGraphCounts = {
    nodes: state.nodes.length,
    edges: state.edges.length,
    stickyNotes: state.stickyNotes.length,
    groups: state.groups.length,
    itemNotes: Object.keys(state.itemNotes).length,
  };
  const includeItemNote = (id: string): boolean => !nodeSet || nodeSet.has(id) || returnedEdgeIds.has(id);
  const detail = options?.detail ?? 'full';

  if (detail === 'compact') {
    return {
      ok: true,
      documentRevision: state.documentRevision,
      detail: 'compact',
      metadata: {
        id: state.metadata.id,
        name: state.metadata.name,
        ...(state.metadata.description !== undefined ? { description: state.metadata.description } : {}),
      },
      counts,
      nodes: nodes.map((node) => ({
        id: node.id,
        type: node.type,
        title: node.data.title,
        bbox: resolveNodeBBox(node),
        rotation: normalizeRotation(node.rotation),
      })),
      edges: edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: edge.sourceHandle ?? null,
        targetHandle: edge.targetHandle ?? null,
        ...(edge.label !== undefined ? { label: summarizeText(edge.label, COMPACT_PREVIEW_CHARS) } : {}),
      })),
      stickyNotes: state.stickyNotes.map((sticky) => ({
        id: sticky.id,
        x: sticky.x,
        y: sticky.y,
        width: sticky.width,
        height: sticky.height,
        rotation: normalizeRotation(sticky.rotation),
        preview: summarizeText(sticky.content, COMPACT_PREVIEW_CHARS),
      })),
      groups: state.groups.map((group) => ({
        id: group.id,
        title: group.title,
        collapsed: group.collapsed,
        x: group.x,
        y: group.y,
        width: group.width,
        height: group.height,
        memberNodeIds: [...group.memberNodeIds],
        memberStickyIds: [...group.memberStickyIds],
      })),
      itemNoteIds: Object.keys(state.itemNotes).filter(includeItemNote),
    };
  }

  if (detail === 'normal') {
    const evaluationErrors: AgentEvaluationErrorSummary[] = (state.evaluation?.errors ?? []).map((error) => ({
      code: error.code,
      message: error.message,
      ...(error.nodeId !== undefined ? { nodeId: error.nodeId } : {}),
      ...(error.edgeId !== undefined ? { edgeId: error.edgeId } : {}),
      ...(error.extensionId !== undefined ? { extensionId: error.extensionId } : {}),
    }));
    const itemNotes: Record<string, AgentNoteSummary> = {};
    for (const [id, note] of Object.entries(state.itemNotes)) {
      if (!includeItemNote(id)) continue;
      const summary = summarizeNote(note);
      if (summary) itemNotes[id] = summary;
    }
    return {
      ok: true,
      documentRevision: state.documentRevision,
      detail: 'normal',
      metadata: cloneValue(state.metadata),
      viewport: cloneValue(state.viewport),
      counts,
      nodes: nodes.map((node) => {
        const rect = resolveNodeRect(node);
        const ports = resolveNodePorts(node);
        const note = summarizeNote(state.itemNotes[node.id]);
        return {
          id: node.id,
          type: node.type,
          title: node.data.title,
          position: { ...node.position },
          size: { width: rect.width, height: rect.height },
          rotation: normalizeRotation(node.rotation),
          bbox: toGraphBBox(getRotatedAABB(rect, node.rotation)),
          inputs: ports.inputs.map((port) => ({
            id: port.id,
            ...(port.label !== undefined ? { label: port.label } : {}),
            ...(port.position !== undefined ? { position: port.position } : {}),
          })),
          outputs: ports.outputs.map((port) => ({
            id: port.id,
            ...(port.label !== undefined ? { label: port.label } : {}),
            ...(port.position !== undefined ? { position: port.position } : {}),
          })),
          customProps: sanitizeCustomProps(node.data.customProps),
          ...(note !== undefined ? { note } : {}),
        };
      }),
      edges: edges.map((edge) => {
        const note = summarizeNote(state.itemNotes[edge.id]);
        return {
          id: edge.id,
          source: edge.source,
          target: edge.target,
          sourceHandle: edge.sourceHandle ?? null,
          targetHandle: edge.targetHandle ?? null,
          ...(edge.label !== undefined ? { label: edge.label } : {}),
          ...(edge.pathStyle !== undefined ? { pathStyle: edge.pathStyle } : {}),
          ...(edge.arrowStyle !== undefined ? { arrowStyle: edge.arrowStyle } : {}),
          ...(edge.dashed !== undefined ? { dashed: edge.dashed } : {}),
          ...(edge.strokeColor !== undefined ? { strokeColor: edge.strokeColor } : {}),
          ...(edge.strokeWidth !== undefined ? { strokeWidth: edge.strokeWidth } : {}),
          ...(note !== undefined ? { note } : {}),
        };
      }),
      stickyNotes: state.stickyNotes.map((sticky) => ({
        id: sticky.id,
        x: sticky.x,
        y: sticky.y,
        width: sticky.width,
        height: sticky.height,
        color: sticky.color,
        rotation: normalizeRotation(sticky.rotation),
        ...(sticky.author !== undefined ? { author: sticky.author } : {}),
        content: sticky.content.length > NORMAL_TEXT_LIMIT
          ? `${sticky.content.slice(0, NORMAL_TEXT_LIMIT)}…`
          : sticky.content,
        contentLength: sticky.content.length,
        truncated: sticky.content.length > NORMAL_TEXT_LIMIT,
      })),
      groups: state.groups.map((group) => ({
        id: group.id,
        title: group.title,
        ...(group.description !== undefined ? { description: group.description } : {}),
        color: group.color,
        collapsed: group.collapsed,
        memberNodeIds: [...group.memberNodeIds],
        memberStickyIds: [...group.memberStickyIds],
        x: group.x,
        y: group.y,
        width: group.width,
        height: group.height,
      })),
      itemNotes,
      evaluationErrors,
      ...(state.evaluation?.metrics ? { evaluationMetrics: cloneValue(state.evaluation.metrics) } : {}),
    };
  }

  const itemNotes = nodeSet
    ? Object.fromEntries(Object.entries(state.itemNotes).filter(([id]) => includeItemNote(id)))
    : state.itemNotes;
  return {
    ok: true,
    documentRevision: state.documentRevision,
    metadata: cloneValue(state.metadata),
    viewport: cloneValue(state.viewport),
    counts,
    nodes: cloneValue(nodes),
    edges: cloneValue(edges),
    stickyNotes: cloneValue(state.stickyNotes),
    groups: cloneValue(state.groups),
    itemNotes: cloneValue(itemNotes),
    evaluation: state.evaluation ? cloneValue(state.evaluation) : undefined,
    codeWorkspace: state.codeWorkspace ? cloneValue(state.codeWorkspace) : undefined,
  };
}

export interface AgentApiDeps {
  /**
   * 注入的 Store 实例。无头进程请传 `createFlowStore({ isolated: true })`，
   * 缺省使用浏览器单例 `useFlowStore`。
   */
  store?: FlowStoreApi;
  /** 无头/隔离语义：不依赖浏览器渲染与全局扩展启用位。 */
  isolated?: boolean;
  waitForRenderSettled?: () => Promise<void>;
  rasterizeSvg?: (svg: string, width: number, height: number, scale: number) => Promise<string>;
}

const MAX_CAPTURE_RETRIES = 3;

export function createAgentApi(deps: AgentApiDeps = {}): NodeGraphAgentApi {
  // 所有读写只走注入实例，绝不隐式落到全局 useFlowStore（并行 MCP/CLI 串扰的根因）。
  const store = deps.store ?? useFlowStore;
  const isolated = deps.isolated === true;
  const settleRender = deps.waitForRenderSettled ?? waitForRenderSettled;
  const rasterizeSvg = deps.rasterizeSvg ?? rasterizeSvgToPngDataUrl;
  const getState = (): FlowState => store.getState();

  function capabilities(): AgentCapabilitiesResult;
  function capabilities(options: AgentCompactCapabilitiesOptions): AgentCompactCapabilitiesResult;
  function capabilities(options?: AgentFullCapabilitiesOptions): AgentCapabilitiesResult;
  function capabilities(
    options?: AgentCapabilitiesOptions,
  ): AgentCapabilitiesResult | AgentCompactCapabilitiesResult {
    return buildCapabilities(getState(), options);
  }

  function summary(): AgentGraphSummaryResult;
  function summary(options: AgentCompactGraphSummaryOptions): AgentCompactGraphSummaryResult;
  function summary(options: AgentNormalGraphSummaryOptions): AgentNormalGraphSummaryResult;
  function summary(options?: AgentFullGraphSummaryOptions): AgentGraphSummaryResult;
  function summary(
    options?: AgentGraphSummaryOptions,
  ): AgentGraphSummaryResult | AgentCompactGraphSummaryResult | AgentNormalGraphSummaryResult {
    return buildGraphSummary(getState(), options);
  }

  function describeError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  function scoreLayout(
    options?: LayoutScoreOptions,
  ): AgentActionResult<{ score: LayoutQualityScore }> {
    const state = getState();
    try {
      return {
        ok: true as const,
        documentRevision: state.documentRevision,
        score: scoreLayoutQuality(state.exportProject(), options),
      };
    } catch (error) {
      return {
        ok: false as const,
        code: 'VALIDATION_ERROR' as const,
        error: describeError(error),
        documentRevision: state.documentRevision,
      };
    }
  }

  function autoFixLayout(options?: AgentAutoFixOptions): AgentActionResult<AgentAutoFixResult> {
    const state = getState();
    if (state.transaction !== null) {
      return {
        ok: false as const,
        code: 'TRANSACTION_IN_PROGRESS' as const,
        error: '当前存在未完成的交互事务，无法自动修复布局',
        documentRevision: state.documentRevision,
      };
    }
    const dryRun = options?.dryRun !== false;
    let plan: AutoFixLayoutPlan;
    try {
      plan = planAutoFixLayout(state.exportProject(), options);
    } catch (error) {
      return {
        ok: false as const,
        code: 'VALIDATION_ERROR' as const,
        error: describeError(error),
        documentRevision: state.documentRevision,
      };
    }
    if (dryRun || !plan.changed || plan.operations.length === 0) {
      return {
        ok: true as const,
        documentRevision: state.documentRevision,
        dryRun,
        changed: plan.changed,
        applied: false,
        plan,
      };
    }
    // One atomic batch keeps the whole repair as a single undo step in the browser.
    const batch = state.runAtomicBatch((draft) => {
      for (const operation of plan.operations) applySingleOperation(draft, operation);
    }, { expectedRevision: options?.expectedRevision });
    if (!batch.ok) {
      return {
        ok: false as const,
        code: batch.code,
        error: batch.error,
        documentRevision: getState().documentRevision,
      };
    }
    return {
      ok: true as const,
      documentRevision: batch.documentRevision,
      dryRun: false,
      changed: true,
      applied: true,
      plan,
      project: getState().exportProject(),
    };
  }

  return {
    getCapabilities: capabilities,
    getGraphSummary: summary,
    lintLayout: (options?: LayoutLintOptions) => lintSnapshot(getState(), options),
    scoreLayout,
    autoFixLayout,

    applyOperations(operations, options) {
      if (!Array.isArray(operations)) {
        return { ok: false, code: 'INVALID_PAYLOAD', error: 'operations 必须是数组' };
      }
      const failure: { failedIndex?: number } = {};
      const batch = getState().runAtomicBatch((draft) => {
        for (let index = 0; index < operations.length; index += 1) {
          const operation = operations[index];
          try {
            applySingleOperation(draft, operation);
            // Attribute "would create a cycle" to the edge operation that caused it.
            if (operation.op === 'addEdge' || operation.op === 'updateEdge') {
              const cycle = detectCycle(draft.nodes, draft.edges);
              if (cycle) throw new Error(`批处理会创建循环依赖: ${cycle.join(' -> ')}`);
            }
          } catch (error) {
            failure.failedIndex = index;
            throw error;
          }
        }
      }, options);

      if (!batch.ok) {
        return {
          ok: false,
          code: batch.code,
          error: batch.error,
          ...(failure.failedIndex !== undefined ? { failedIndex: failure.failedIndex } : {}),
          documentRevision: getState().documentRevision,
        };
      }
      const project = getState().exportProject();
      return {
        ok: true,
        documentRevision: batch.documentRevision,
        appliedCount: operations.length,
        project,
        ...buildLayoutWarnings(project, options?.includeLayoutWarnings),
      };
    },

    buildDiagram(spec: DiagramSpec, options) {
      if (!spec || typeof spec !== 'object' || !Array.isArray(spec.nodes)) {
        return { ok: false, code: 'INVALID_PAYLOAD', error: 'spec.nodes 必须是数组' };
      }

      const batch = getState().runAtomicBatch((draft) => {
        const timestamp = nowIso();
        const replaceExisting = spec.replaceExisting !== false;
        if (replaceExisting) {
          draft.nodes = [];
          draft.edges = [];
          draft.stickyNotes = [];
          draft.groups = [];
          draft.itemNotes = {};
        }
        if (spec.name !== undefined) draft.metadata = { ...draft.metadata, name: spec.name };
        if (spec.description !== undefined) draft.metadata = { ...draft.metadata, description: spec.description };

        if (spec.enabledExtensions !== undefined) {
          for (const extId of spec.enabledExtensions) {
            if (!extensionRegistry.get(extId)) throw new Error(`未注册的扩展: ${extId}`);
          }
          draft.metadata = { ...draft.metadata, enabledExtensions: [...new Set(spec.enabledExtensions)] };
        } else if (
          spec.nodes.some((node) => node.type.startsWith('dl.'))
          && extensionRegistry.get('deep-learning')
        ) {
          draft.metadata = {
            ...draft.metadata,
            enabledExtensions: [...new Set([...draft.metadata.enabledExtensions, 'deep-learning'])],
          };
        }

        const createdNodeIds: string[] = [];
        for (const nodeSpec of spec.nodes) {
          const created = createCoreNodeFromInput(nodeSpec);
          if (draft.nodes.some((existing) => existing.id === created.id)) {
            throw new Error(`节点 id 冲突: ${created.id}`);
          }
          draft.nodes.push(created);
          createdNodeIds.push(created.id);
          if (nodeSpec.note !== undefined) {
            draft.itemNotes[created.id] = toItemNote(nodeSpec.note, timestamp);
          }
        }

        const createdEdgeIds: string[] = [];
        for (const edgeSpec of spec.edges ?? []) {
          const edge = createCoreEdgeFromInput(edgeSpec);
          if (draft.edges.some((existing) => existing.id === edge.id)) {
            throw new Error(`连线 id 冲突: ${edge.id}`);
          }
          if (!draft.nodes.some((n) => n.id === edge.source) || !draft.nodes.some((n) => n.id === edge.target)) {
            throw new Error(`连线 ${edge.source} -> ${edge.target} 引用了不存在的节点`);
          }
          draft.edges.push(edge);
          createdEdgeIds.push(edge.id);
          if (edgeSpec.note !== undefined) {
            draft.itemNotes[edge.id] = toItemNote(edgeSpec.note, timestamp);
          }
        }

        const cycle = detectCycle(draft.nodes, draft.edges);
        if (cycle) {
          throw new Error(`成图包含循环依赖: ${cycle.join(' -> ')}`);
        }

        const shouldAutoLayout = spec.autoLayout !== false
          && (Boolean(spec.autoLayout) || spec.nodes.some((node) => node.position === undefined));
        if (shouldAutoLayout && draft.nodes.length > 0) {
          const layoutOptions = typeof spec.autoLayout === 'object' ? spec.autoLayout : { direction: 'LR' as const };
          const layout = computeDagreLayout(draft.nodes, draft.edges, layoutOptions);
          draft.nodes = draft.nodes.map((node) => ({
            ...node,
            position: { ...layout.positions[node.id] },
          }));
        }

        for (let index = 0; index < (spec.stickyNotes ?? []).length; index += 1) {
          const stickySpec = spec.stickyNotes![index];
          const stickyId = stickySpec.id ?? createAgentPrefixedId('sticky');
          draft.stickyNotes.push({
            id: stickyId,
            x: stickySpec.x ?? 40 + index * 220,
            y: stickySpec.y ?? 360,
            width: stickySpec.width ?? 200,
            height: stickySpec.height ?? 140,
            content: stickySpec.content,
            color: stickySpec.color ?? '#FEF3C7',
            ...(stickySpec.rotation !== undefined ? { rotation: normalizeRotation(stickySpec.rotation) } : {}),
            ...(stickySpec.author ? { author: stickySpec.author } : {}),
            createdAt: timestamp,
            updatedAt: timestamp,
          });
        }

        for (const groupSpec of spec.groups ?? []) {
          const groupId = groupSpec.id ?? createAgentPrefixedId('group');
          const memberNodeIds = [...(groupSpec.memberNodeIds ?? [])];
          const memberStickyIds = [...(groupSpec.memberStickyIds ?? [])];

          let gx = groupSpec.x;
          let gy = groupSpec.y;
          let gw = groupSpec.width;
          let gh = groupSpec.height;

          if (gx === undefined || gy === undefined || gw === undefined || gh === undefined) {
            const boxes = [
              ...draft.nodes
                .filter((node) => memberNodeIds.includes(node.id))
                .map((node) => getRotatedAABB({
                  x: node.position.x,
                  y: node.position.y,
                  width: node.width ?? 180,
                  height: node.height ?? 110,
                }, node.rotation)),
              ...draft.stickyNotes
                .filter((sticky) => memberStickyIds.includes(sticky.id))
                .map((sticky) => getRotatedAABB(sticky, sticky.rotation)),
            ];
            if (boxes.length > 0) {
              const pad = 28;
              const minX = Math.min(...boxes.map((b) => b.minX));
              const minY = Math.min(...boxes.map((b) => b.minY));
              const maxX = Math.max(...boxes.map((b) => b.maxX));
              const maxY = Math.max(...boxes.map((b) => b.maxY));
              gx = gx ?? minX - pad;
              gy = gy ?? minY - pad - 24;
              gw = gw ?? maxX - minX + pad * 2;
              gh = gh ?? maxY - minY + pad * 2 + 24;
            }
          }

          draft.groups.push({
            id: groupId,
            title: groupSpec.title,
            ...(groupSpec.description ? { description: groupSpec.description } : {}),
            color: groupSpec.color ?? '#DBEAFE',
            collapsed: groupSpec.collapsed ?? false,
            memberNodeIds,
            memberStickyIds,
            x: gx ?? 0,
            y: gy ?? 0,
            width: gw ?? 420,
            height: gh ?? 280,
            createdAt: timestamp,
            updatedAt: timestamp,
          });
          if (groupSpec.note !== undefined) {
            draft.itemNotes[groupId] = toItemNote(groupSpec.note, timestamp);
          }
        }

        return { createdNodeIds, createdEdgeIds };
      }, options);

      if (!batch.ok) {
        return {
          ok: false,
          code: batch.code,
          error: batch.error,
          documentRevision: getState().documentRevision,
        };
      }
      const project = getState().exportProject();
      return {
        ok: true,
        documentRevision: batch.documentRevision,
        createdNodeIds: batch.value!.createdNodeIds,
        createdEdgeIds: batch.value!.createdEdgeIds,
        project,
        ...buildLayoutWarnings(project, options?.includeLayoutWarnings),
      };
    },

    loadPreset(presetId: string, options?: AgentLoadPresetOptions) {
      const state = getState();
      if (state.transaction !== null) {
        return {
          ok: false,
          code: 'TRANSACTION_IN_PROGRESS',
          error: '当前存在未完成的交互事务，无法加载预设',
          documentRevision: state.documentRevision,
        };
      }
      // Optimistic lock: a stale browser request must never overwrite newer canvas edits.
      if (
        options?.expectedRevision !== undefined
        && options.expectedRevision !== state.documentRevision
      ) {
        return {
          ok: false,
          code: 'REVISION_CONFLICT',
          error: `文档版本冲突：期望 ${options.expectedRevision}，当前为 ${state.documentRevision}`,
          documentRevision: state.documentRevision,
        };
      }
      const corePreset = getCorePreset(presetId);
      const extensionPreset = corePreset
        ? undefined
        : extensionRegistry
          .list()
          .flatMap((extension) => extension.presets ?? [])
          .find((candidate) => candidate.id === presetId);
      if (!corePreset && !extensionPreset) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          error: `未找到预设模板: ${presetId}`,
          documentRevision: state.documentRevision,
        };
      }
      const imported = state.importProject(corePreset ? corePreset.create() : extensionPreset!.create());
      if (!imported.ok) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          error: imported.error,
          documentRevision: getState().documentRevision,
        };
      }
      return {
        ok: true,
        documentRevision: getState().documentRevision,
        presetId,
        project: getState().exportProject(),
        source: corePreset ? 'core' as const : 'extension' as const,
      };
    },

    importProject(projectOrJson) {
      const state = getState();
      if (state.transaction !== null) {
        return {
          ok: false,
          code: 'TRANSACTION_IN_PROGRESS',
          error: '当前存在未完成的交互事务，无法导入项目',
          documentRevision: state.documentRevision,
        };
      }
      const imported = typeof projectOrJson === 'string'
        ? state.importProjectFromJson(projectOrJson)
        : state.importProject(projectOrJson);
      if (!imported.ok) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          error: imported.error,
          documentRevision: getState().documentRevision,
        };
      }
      return {
        ok: true,
        documentRevision: getState().documentRevision,
        project: getState().exportProject(),
      };
    },

    exportFlowJson() {
      const state = getState();
      const project = state.exportProject();
      return {
        ok: true,
        documentRevision: state.documentRevision,
        project,
        json: serializeFlowProject(project),
      };
    },

    exportSvg() {
      const state = getState();
      const rendered = exportGraphToSvg({
        nodes: state.nodes,
        edges: state.edges,
        stickyNotes: state.stickyNotes,
        groups: state.groups,
        itemNotes: state.itemNotes,
        evaluation: state.evaluation,
      });
      return {
        ok: true,
        documentRevision: state.documentRevision,
        svg: rendered.svg,
      };
    },

    async exportCode() {
      for (let attempt = 0; attempt <= MAX_CAPTURE_RETRIES; attempt += 1) {
        const state = getState();
        const snapshotRevision = state.documentRevision;
        const enabledExtensions = extensionRegistry
          .list()
          .filter((extension) => state.metadata.enabledExtensions.includes(extension.id));
        const exporter = enabledExtensions.find((extension) => extension.agentCapabilities?.exportCode);
        if (!exporter?.agentCapabilities?.exportCode) {
          return {
            ok: false,
            code: 'EXTENSION_UNAVAILABLE',
            error: '当前未启用支持代码导出的扩展',
            documentRevision: snapshotRevision,
          };
        }

        let evaluation = state.evaluation;
        if (!evaluation) {
          evaluation = await runExtensionPipeline(
            { nodes: state.nodes, edges: state.edges },
            enabledExtensions,
            state.extensionData,
          );
          if (getState().documentRevision !== snapshotRevision) {
            continue;
          }
        }

        const exported = exporter.agentCapabilities.exportCode({
          nodes: state.nodes,
          edges: state.edges,
          itemNotes: state.itemNotes,
          evaluation,
          codeWorkspace: state.codeWorkspace,
        });

        if (getState().documentRevision !== snapshotRevision) {
          continue;
        }

        if (!exported.ok) {
          return {
            ok: false,
            code: 'VALIDATION_ERROR',
            error: exported.error ?? '代码生成失败',
            documentRevision: snapshotRevision,
          };
        }

        return {
          ok: true,
          documentRevision: snapshotRevision,
          extensionId: exporter.id,
          code: exported.code,
          language: exported.language,
          syncMode: exported.syncMode,
        };
      }

      return {
        ok: false,
        code: 'REVISION_CONFLICT',
        error: '导出代码期间图文档持续并发变更，请稍后重试',
        documentRevision: getState().documentRevision,
      };
    },

    async capturePreviewPng(options: CapturePreviewPngOptions) {
      if (isolated) {
        // 无头进程没有 DOM/WebGL：显式失败，避免静默回退到全局 Store 或浏览器画布。
        return {
          ok: false,
          code: options.target === 'viewport3d' ? 'VIEWPORT_3D_UNAVAILABLE' : 'INTERNAL_ERROR',
          error: '无头/隔离模式不支持 DOM 截图，请使用 exportSvg + Node PNG 导出器',
          documentRevision: getState().documentRevision,
        };
      }
      for (let attempt = 0; attempt <= MAX_CAPTURE_RETRIES; attempt += 1) {
        await settleRender();
        const state = getState();
        const snapshotRevision = state.documentRevision;

        if (options.target === 'viewport3d') {
          const enabledExtensions = extensionRegistry
            .list()
            .filter((extension) => state.metadata.enabledExtensions.includes(extension.id));
          const provider = enabledExtensions.find((extension) => extension.agentCapabilities?.capturePreviewPng);
          if (!provider?.agentCapabilities?.capturePreviewPng) {
            return {
              ok: false,
              code: 'VIEWPORT_3D_UNAVAILABLE',
              error: '当前未启用 3D 视口扩展或不支持 3D 截图',
              documentRevision: snapshotRevision,
            };
          }
          const dataUrl = await provider.agentCapabilities.capturePreviewPng();
          if (getState().documentRevision !== snapshotRevision) {
            continue;
          }
          if (!dataUrl) {
            return {
              ok: false,
              code: 'VIEWPORT_3D_UNAVAILABLE',
              error: '3D 视口未挂载、被折叠隐藏或 WebGL 上下文不可用',
              documentRevision: snapshotRevision,
            };
          }
          return {
            ok: true,
            documentRevision: snapshotRevision,
            target: 'viewport3d',
            dataUrl,
            mimeType: 'image/png',
          };
        }

        const rendered = exportGraphToSvg({
          nodes: state.nodes,
          edges: state.edges,
          stickyNotes: state.stickyNotes,
          groups: state.groups,
          itemNotes: state.itemNotes,
          evaluation: state.evaluation,
        });
        try {
          const width = options.width ?? rendered.width;
          const height = options.height ?? rendered.height;
          const scale = options.scale ?? 2;
          const dataUrl = await rasterizeSvg(rendered.svg, width, height, scale);
          if (getState().documentRevision !== snapshotRevision) {
            continue;
          }
          return {
            ok: true,
            documentRevision: snapshotRevision,
            target: 'canvas2d',
            dataUrl,
            mimeType: 'image/png',
          };
        } catch (error) {
          return {
            ok: false,
            code: 'INTERNAL_ERROR',
            error: error instanceof Error ? error.message : String(error),
            documentRevision: snapshotRevision,
          };
        }
      }

      return {
        ok: false,
        code: 'REVISION_CONFLICT',
        error: '截图期间图文档持续并发变更，请稍后重试',
        documentRevision: getState().documentRevision,
      };
    },
  };
}

declare global {
  interface Window {
    __NODE_GRAPH_AGENT__?: NodeGraphAgentApi;
  }
}

export function installGlobalAgentApi(): NodeGraphAgentApi {
  const api = createAgentApi();
  if (typeof window !== 'undefined') {
    window.__NODE_GRAPH_AGENT__ = api;
  }
  return api;
}
