import { create } from 'zustand';
import type { StoreApi, UseBoundStore } from 'zustand';
import { detectCycle } from '../engine/dag';
import { getRotatedAABB, normalizeRotation } from '../engine/geometry';
import { computeDagreLayout } from '../engine/layout';
import { extensionRegistry, nodeRegistry, resolveNodePorts } from '../registry';
import type { GroupFrameAnnotation } from '../types/annotations';
import type { FlowExtension } from '../types/extension';
import type { CoreEdge, CoreNode, SelectionState, SelectableItemKind } from '../types/graph';
import type { FlowProjectFile, ProjectMetadata } from '../types/project';
import type {
  AutoLayoutOptions,
  DraftStorage,
  FlowDocumentSnapshot,
  FlowState,
  GroupMembershipUpdate,
  ItemDeltaUpdate,
  ItemPositionUpdate,
} from '../types/store';
import { cloneValue, createId, nowIso } from '../utils/id';
import {
  cancelPendingDraftSave,
  deserializeFlowProject,
  FLOW_SCHEMA_VERSION,
  loadDraft,
  saveDraftNow,
  validateFlowProject,
} from './persistence';

type HistorySnapshot = FlowDocumentSnapshot;

const HISTORY_LIMIT = 100;
const GROUP_PADDING = 24;

function emptySelection(): SelectionState {
  return {
    primary: null,
    nodeIds: [],
    edgeIds: [],
    stickyIds: [],
    groupIds: [],
  };
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function createPrefixedId(prefix: 'node' | 'edge' | 'sticky' | 'group'): string {
  return createId(prefix).replace(`${prefix}-`, `${prefix}_`);
}

function createMetadata(name = '未命名项目'): ProjectMetadata {
  const timestamp = nowIso();
  return {
    id: createId('project').replace('project-', 'project_'),
    name,
    createdAt: timestamp,
    updatedAt: timestamp,
    enabledExtensions: [],
  };
}

function snapshotDocument(state: FlowState): HistorySnapshot {
  return cloneValue({
    metadata: state.metadata,
    nodes: state.nodes,
    edges: state.edges,
    stickyNotes: state.stickyNotes,
    groups: state.groups,
    itemNotes: state.itemNotes,
    extensionData: state.extensionData,
  });
}

function documentFields(snapshot: HistorySnapshot): HistorySnapshot {
  return cloneValue({
    metadata: snapshot.metadata,
    nodes: snapshot.nodes,
    edges: snapshot.edges,
    stickyNotes: snapshot.stickyNotes,
    groups: snapshot.groups,
    itemNotes: snapshot.itemNotes,
    extensionData: snapshot.extensionData,
  });
}

function documentComparisonValue(snapshot: HistorySnapshot): unknown {
  return {
    metadata: { ...snapshot.metadata, updatedAt: undefined },
    nodes: snapshot.nodes,
    edges: snapshot.edges,
    stickyNotes: snapshot.stickyNotes.map((sticky) => ({ ...sticky, updatedAt: undefined })),
    groups: snapshot.groups.map((group) => ({ ...group, updatedAt: undefined })),
    itemNotes: Object.fromEntries(
      Object.entries(snapshot.itemNotes).map(([id, note]) => [id, { ...note, updatedAt: undefined }]),
    ),
    extensionData: snapshot.extensionData,
  };
}

function documentsEqual(left: HistorySnapshot, right: HistorySnapshot): boolean {
  return JSON.stringify(documentComparisonValue(left)) === JSON.stringify(documentComparisonValue(right));
}

function selectionDocument(state: FlowState): HistorySnapshot {
  return {
    metadata: state.metadata,
    nodes: state.nodes,
    edges: state.edges,
    stickyNotes: state.stickyNotes,
    groups: state.groups,
    itemNotes: state.itemNotes,
    extensionData: state.extensionData,
  };
}

function normalizeSelection(document: HistorySnapshot, selection: SelectionState): SelectionState {
  const nodeIds = new Set(document.nodes.map((node) => node.id));
  const edgeIds = new Set(document.edges.map((edge) => edge.id));
  const stickyIds = new Set(document.stickyNotes.map((sticky) => sticky.id));
  const groupIds = new Set(document.groups.map((group) => group.id));

  const normalized: SelectionState = {
    primary: selection.primary ? { ...selection.primary } : null,
    nodeIds: unique(selection.nodeIds.filter((id) => nodeIds.has(id))),
    edgeIds: unique(selection.edgeIds.filter((id) => edgeIds.has(id))),
    stickyIds: unique(selection.stickyIds.filter((id) => stickyIds.has(id))),
    groupIds: unique(selection.groupIds.filter((id) => groupIds.has(id))),
  };

  const primary = normalized.primary;
  const primaryExists = primary
    ? (primary.kind === 'node' && normalized.nodeIds.includes(primary.id))
      || (primary.kind === 'edge' && normalized.edgeIds.includes(primary.id))
      || (primary.kind === 'sticky' && normalized.stickyIds.includes(primary.id))
      || (primary.kind === 'group' && normalized.groupIds.includes(primary.id))
    : false;
  if (primaryExists) return normalized;

  const first = normalized.nodeIds[0]
    ? { kind: 'node' as const, id: normalized.nodeIds[0] }
    : normalized.edgeIds[0]
      ? { kind: 'edge' as const, id: normalized.edgeIds[0] }
      : normalized.stickyIds[0]
        ? { kind: 'sticky' as const, id: normalized.stickyIds[0] }
        : normalized.groupIds[0]
          ? { kind: 'group' as const, id: normalized.groupIds[0] }
          : null;
  normalized.primary = first;
  return normalized;
}

function hasItem(document: HistorySnapshot, kind: SelectableItemKind, id: string): boolean {
  if (kind === 'node') return document.nodes.some((node) => node.id === id);
  if (kind === 'edge') return document.edges.some((edge) => edge.id === id);
  if (kind === 'sticky') return document.stickyNotes.some((sticky) => sticky.id === id);
  return document.groups.some((group) => group.id === id);
}

function nodeBounds(node: CoreNode): { x: number; y: number; width: number; height: number } {
  return {
    x: node.position.x,
    y: node.position.y,
    width: node.width ?? 180,
    height: node.height ?? 110,
  };
}

function resolveGroupMemberIds(document: HistorySnapshot, group: GroupFrameAnnotation): string[] {
  const existing = new Set(document.nodes.map((node) => node.id));
  return unique(group.memberNodeIds.filter((id) => existing.has(id)));
}

function resolveGroupMemberStickyIds(document: HistorySnapshot, group: GroupFrameAnnotation): string[] {
  const existing = new Set(document.stickyNotes.map((sticky) => sticky.id));
  return unique(group.memberStickyIds.filter((id) => existing.has(id)));
}

function applyMembershipUpdates(
  document: HistorySnapshot,
  updates: GroupMembershipUpdate[],
): HistorySnapshot {
  if (updates.length === 0) return document;
  const timestamp = nowIso();
  const groupIds = new Set(document.groups.map((group) => group.id));
  let nextGroups = document.groups;
  let changed = false;

  for (const update of updates) {
    if (!hasItem(document, update.kind, update.id)) continue;
    if (update.targetGroupId !== null && !groupIds.has(update.targetGroupId)) continue;

    nextGroups = nextGroups.map((group) => {
      const listKey = update.kind === 'node' ? 'memberNodeIds' : 'memberStickyIds';
      const currentList = group[listKey];
      const filtered = currentList.filter((memberId) => memberId !== update.id);
      const nextList = group.id === update.targetGroupId
        ? unique([...filtered, update.id])
        : filtered;
      if (nextList.length === currentList.length && nextList.every((id, idx) => id === currentList[idx])) {
        return group;
      }
      changed = true;
      return {
        ...group,
        [listKey]: nextList,
        updatedAt: timestamp,
      };
    });
  }

  return changed ? { ...document, groups: nextGroups } : document;
}

function dedupePositionUpdates(document: HistorySnapshot, updates: ItemPositionUpdate[]): ItemPositionUpdate[] {
  const byKey = new Map<string, ItemPositionUpdate>();
  for (const update of updates) {
    if (!hasItem(document, update.kind, update.id)) continue;
    if (!Number.isFinite(update.position.x) || !Number.isFinite(update.position.y)) continue;
    const key = `${update.kind}:${update.id}`;
    if (!byKey.has(key)) byKey.set(key, cloneValue(update));
  }

  for (const update of [...byKey.values()]) {
    if (update.kind !== 'group') continue;
    const group = document.groups.find((candidate) => candidate.id === update.id);
    if (!group) continue;
    const dx = update.position.x - group.x;
    const dy = update.position.y - group.y;
    for (const nodeId of resolveGroupMemberIds(document, group)) {
      const key = `node:${nodeId}`;
      if (byKey.has(key)) continue;
      const node = document.nodes.find((candidate) => candidate.id === nodeId);
      if (!node) continue;
      byKey.set(key, {
        kind: 'node',
        id: nodeId,
        position: { x: node.position.x + dx, y: node.position.y + dy },
      });
    }
    for (const stickyId of resolveGroupMemberStickyIds(document, group)) {
      const key = `sticky:${stickyId}`;
      if (byKey.has(key)) continue;
      const sticky = document.stickyNotes.find((candidate) => candidate.id === stickyId);
      if (!sticky) continue;
      byKey.set(key, {
        kind: 'sticky',
        id: stickyId,
        position: { x: sticky.x + dx, y: sticky.y + dy },
      });
    }
  }

  return [...byKey.values()];
}

function dedupeDeltaUpdates(document: HistorySnapshot, updates: ItemDeltaUpdate[]): ItemDeltaUpdate[] {
  const byKey = new Map<string, ItemDeltaUpdate>();
  for (const update of updates) {
    if (!hasItem(document, update.kind, update.id)) continue;
    if (!Number.isFinite(update.dx) || !Number.isFinite(update.dy)) continue;
    const key = `${update.kind}:${update.id}`;
    if (!byKey.has(key)) byKey.set(key, { ...update });
  }

  for (const update of [...byKey.values()]) {
    if (update.kind !== 'group') continue;
    const group = document.groups.find((candidate) => candidate.id === update.id);
    if (!group) continue;
    for (const nodeId of resolveGroupMemberIds(document, group)) {
      const key = `node:${nodeId}`;
      if (byKey.has(key)) continue;
      byKey.set(key, { kind: 'node', id: nodeId, dx: update.dx, dy: update.dy });
    }
    for (const stickyId of resolveGroupMemberStickyIds(document, group)) {
      const key = `sticky:${stickyId}`;
      if (byKey.has(key)) continue;
      byKey.set(key, { kind: 'sticky', id: stickyId, dx: update.dx, dy: update.dy });
    }
  }

  return [...byKey.values()];
}

function applyPositionUpdates(document: HistorySnapshot, updates: ItemPositionUpdate[]): HistorySnapshot {
  let nodes = document.nodes;
  let stickyNotes = document.stickyNotes;
  let groups = document.groups;
  const timestamp = nowIso();

  for (const update of updates) {
    if (update.kind === 'node') {
      nodes = nodes.map((node) => node.id === update.id
        ? { ...node, position: { ...update.position } }
        : node);
    } else if (update.kind === 'sticky') {
      stickyNotes = stickyNotes.map((sticky) => sticky.id === update.id
        ? { ...sticky, ...update.position, updatedAt: timestamp }
        : sticky);
    } else {
      groups = groups.map((group) => group.id === update.id
        ? { ...group, ...update.position, updatedAt: timestamp }
        : group);
    }
  }

  return { ...document, nodes, stickyNotes, groups };
}

function applyDeltaUpdates(document: HistorySnapshot, updates: ItemDeltaUpdate[]): HistorySnapshot {
  return applyPositionUpdates(document, updates.map((update) => ({
    kind: update.kind,
    id: update.id,
    position: (() => {
      if (update.kind === 'node') {
        const node = document.nodes.find((candidate) => candidate.id === update.id)!;
        return { x: node.position.x + update.dx, y: node.position.y + update.dy };
      }
      if (update.kind === 'sticky') {
        const sticky = document.stickyNotes.find((candidate) => candidate.id === update.id)!;
        return { x: sticky.x + update.dx, y: sticky.y + update.dy };
      }
      const group = document.groups.find((candidate) => candidate.id === update.id)!;
      return { x: group.x + update.dx, y: group.y + update.dy };
    })(),
  })));
}

function removeItemsFromDocument(
  document: HistorySnapshot,
  ids: { nodeIds: string[]; edgeIds: string[]; stickyIds: string[]; groupIds: string[] },
): HistorySnapshot {
  const nodeIds = new Set(ids.nodeIds);
  const stickyIds = new Set(ids.stickyIds);
  const groupIds = new Set(ids.groupIds);
  const explicitEdgeIds = new Set(ids.edgeIds);
  const edgeIds = new Set([
    ...explicitEdgeIds,
    ...document.edges
      .filter((edge) => nodeIds.has(edge.source) || nodeIds.has(edge.target))
      .map((edge) => edge.id),
  ]);
  const removedItemIds = new Set([
    ...nodeIds,
    ...edgeIds,
    ...stickyIds,
    ...groupIds,
  ]);
  const timestamp = nowIso();

  const groups = document.groups
    .filter((group) => !groupIds.has(group.id))
    .map((group) => {
      const memberNodeIds = group.memberNodeIds.filter((id) => !nodeIds.has(id));
      const memberStickyIds = group.memberStickyIds.filter((id) => !stickyIds.has(id));
      if (memberNodeIds.length === group.memberNodeIds.length
        && memberStickyIds.length === group.memberStickyIds.length) return group;
      return { ...group, memberNodeIds, memberStickyIds, updatedAt: timestamp };
    });

  return {
    ...document,
    nodes: document.nodes.filter((node) => !nodeIds.has(node.id)),
    edges: document.edges.filter((edge) => !edgeIds.has(edge.id)),
    stickyNotes: document.stickyNotes.filter((sticky) => !stickyIds.has(sticky.id)),
    groups,
    itemNotes: Object.fromEntries(
      Object.entries(document.itemNotes).filter(([id]) => !removedItemIds.has(id)),
    ),
  };
}

function validateEdge(document: HistorySnapshot, edge: CoreEdge): void {
  if (!document.nodes.some((node) => node.id === edge.source)
    || !document.nodes.some((node) => node.id === edge.target)) {
    throw new Error(`连线 ${edge.source} -> ${edge.target} 引用了不存在的节点`);
  }
  const cycle = detectCycle(document.nodes, [...document.edges, edge]);
  if (cycle) throw new Error(`连线会创建循环依赖: ${cycle.join(' -> ')}`);
}

function syncExtensionRegistry(enabledExtensions: string[]): void {
  const enabled = new Set(enabledExtensions);
  for (const extension of extensionRegistry.list()) {
    extensionRegistry.setEnabled(extension.id, enabled.has(extension.id));
  }
}

export interface CreateFlowStoreOptions {
  /**
   * 无头/隔离模式（MCP、CLI、并行测试）：
   * - 启用状态只写入本实例的 `metadata.enabledExtensions`，绝不改写全局 `extensionRegistry` 启用位；
   * - 不读写 `localStorage` 草稿（`restoreDraft` / `saveDraft` 需显式传入 `storage`）；
   * - 仍可共享只读的扩展定义与节点定义注册表：`registerExtension` 只在缺失时登记，重复调用幂等。
   */
  isolated?: boolean;
}

export type FlowStoreApi = UseBoundStore<StoreApi<FlowState>>;

/** 创建一套独立状态、历史栈、事务与求值结果，用于无头多项目并发。 */
export function createFlowStore(options: CreateFlowStoreOptions = {}): FlowStoreApi {
  const isolated = options.isolated === true;
  const initialMetadata = createMetadata();
  /** 只有非隔离实例才把启用状态镜像到全局注册表，供浏览器 UI 的 `getEnabled()` 读取。 */
  const syncEnabledExtensions = (enabledExtensions: string[]): void => {
    if (isolated) return;
    syncExtensionRegistry(enabledExtensions);
  };

  const store = create<FlowState>()((set, get) => {
  const applyDocumentChange = (nextDocument: HistorySnapshot): boolean => {
    const state = get();
    const current = snapshotDocument(state);
    const next = documentFields(nextDocument);
    if (documentsEqual(current, next)) return false;

    const touched: HistorySnapshot = {
      ...next,
      metadata: { ...next.metadata, updatedAt: nowIso() },
    };
    if (state.transaction) {
      set({ ...documentFields(touched), transaction: state.transaction });
    } else {
      set({
        ...documentFields(touched),
        documentRevision: state.documentRevision + 1,
        undoStack: [...state.undoStack, current].slice(-HISTORY_LIMIT),
        redoStack: [],
      });
    }
    return true;
  };

  const removeItems = (ids: {
    nodeIds: string[];
    edgeIds: string[];
    stickyIds: string[];
    groupIds: string[];
  }): void => {
    const state = get();
    const current = selectionDocument(state);
    const next = removeItemsFromDocument(current, ids);
    if (!applyDocumentChange(next)) return;
    const updated = get();
    set({ selection: normalizeSelection(selectionDocument(updated), updated.selection) });
  };

  return {
    metadata: initialMetadata,
    nodes: [],
    edges: [],
    stickyNotes: [],
    groups: [],
    itemNotes: {},
    extensionData: {},
    viewport: { x: 0, y: 0, zoom: 1 },
    viewportRevision: 0,
    documentRevision: 0,
    extensionRevision: 0,
    evaluation: undefined,
    selection: emptySelection(),
    focusRequest: null,
    undoStack: [],
    redoStack: [],
    transaction: null,

    setMetadata: (patch) => {
      const state = get();
      applyDocumentChange({
        ...selectionDocument(state),
        metadata: { ...state.metadata, ...cloneValue(patch) },
      });
    },

    addNode: (node) => {
      const state = get();
      if (state.nodes.some((candidate) => candidate.id === node.id)) {
        throw new Error(`节点 id 已存在: ${node.id}`);
      }
      applyDocumentChange({
        ...selectionDocument(state),
        nodes: [...state.nodes, cloneValue(node)],
      });
    },

    addNodes: (nodes) => {
      const state = get();
      const existing = new Set(state.nodes.map((node) => node.id));
      const incoming = new Set<string>();
      for (const node of nodes) {
        if (existing.has(node.id) || incoming.has(node.id)) {
          throw new Error(`节点 id 已存在: ${node.id}`);
        }
        incoming.add(node.id);
      }
      if (nodes.length === 0) return;
      applyDocumentChange({
        ...selectionDocument(state),
        nodes: [...state.nodes, ...cloneValue(nodes)],
      });
    },

    updateNode: (id, patch) => {
      const state = get();
      const nodes = state.nodes.map((node) => node.id === id
        ? { ...node, ...cloneValue(patch), id: node.id }
        : node);
      if (!nodes.some((node) => node.id === id)) return;
      applyDocumentChange({ ...selectionDocument(state), nodes });
    },

    updateNodeData: (id, patch) => {
      const state = get();
      const current = state.nodes.find((node) => node.id === id);
      if (!current) return;
      const nextData = { ...current.data, ...cloneValue(patch) };
      const currentPorts = resolveNodePorts(current);
      const nextPorts = resolveNodePorts({ ...current, data: nextData });
      const nodes = state.nodes.map((node) => node.id === id
        ? { ...node, data: nextData }
        : node);
      let document: HistorySnapshot = { ...selectionDocument(state), nodes };
      const removedEdgeIds = new Set<string>();

      if (Object.prototype.hasOwnProperty.call(patch, 'outputs')) {
        const nextPortIds = new Set(nextPorts.outputs.map((port) => port.id));
        const removedPortIds = new Set(currentPorts.outputs
          .map((port) => port.id)
          .filter((portId) => !nextPortIds.has(portId)));
        for (const edge of document.edges) {
          if (edge.source === id && edge.sourceHandle != null && removedPortIds.has(edge.sourceHandle)) {
            removedEdgeIds.add(edge.id);
          }
        }
      }

      if (Object.prototype.hasOwnProperty.call(patch, 'inputs')) {
        const nextPortIds = new Set(nextPorts.inputs.map((port) => port.id));
        const removedPortIds = new Set(currentPorts.inputs
          .map((port) => port.id)
          .filter((portId) => !nextPortIds.has(portId)));
        for (const edge of document.edges) {
          if (edge.target === id && edge.targetHandle != null && removedPortIds.has(edge.targetHandle)) {
            removedEdgeIds.add(edge.id);
          }
        }
      }

      if (removedEdgeIds.size > 0) {
        document = removeItemsFromDocument(document, {
          nodeIds: [],
          edgeIds: [...removedEdgeIds],
          stickyIds: [],
          groupIds: [],
        });
      }
      if (!applyDocumentChange(document)) return;
      const updated = get();
      set({ selection: normalizeSelection(selectionDocument(updated), updated.selection) });
    },

    removeNodes: (ids) => removeItems({ nodeIds: ids, edgeIds: [], stickyIds: [], groupIds: [] }),

    addEdge: (edge) => {
      const state = get();
      if (state.edges.some((candidate) => candidate.id === edge.id)) {
        throw new Error(`连线 id 已存在: ${edge.id}`);
      }
      const document = selectionDocument(state);
      validateEdge(document, edge);
      applyDocumentChange({ ...document, edges: [...document.edges, cloneValue(edge)] });
    },

    addEdges: (edges) => {
      const state = get();
      const document = selectionDocument(state);
      const existing = new Set(document.edges.map((edge) => edge.id));
      const incoming = new Set<string>();
      for (const edge of edges) {
        if (existing.has(edge.id) || incoming.has(edge.id)) {
          throw new Error(`连线 id 已存在: ${edge.id}`);
        }
        incoming.add(edge.id);
      }
      const next = { ...document, edges: [...document.edges, ...cloneValue(edges)] };
      for (const edge of edges) validateEdge(document, edge);
      const cycle = detectCycle(next.nodes, next.edges);
      if (cycle) throw new Error(`连线会创建循环依赖: ${cycle.join(' -> ')}`);
      if (edges.length === 0) return;
      applyDocumentChange(next);
    },

    updateEdge: (id, patch) => {
      const state = get();
      const document = selectionDocument(state);
      const current = document.edges.find((edge) => edge.id === id);
      if (!current) return;
      const nextEdge = { ...current, ...cloneValue(patch), id };
      const next = {
        ...document,
        edges: document.edges.map((edge) => edge.id === id ? nextEdge : edge),
      };
      validateEdge({
        ...document,
        edges: document.edges.filter((edge) => edge.id !== id),
      }, nextEdge);
      applyDocumentChange(next);
    },

    removeEdges: (ids) => removeItems({ nodeIds: [], edgeIds: ids, stickyIds: [], groupIds: [] }),

    addStickyNote: (stickyNote) => {
      const state = get();
      if (state.stickyNotes.some((sticky) => sticky.id === stickyNote.id)) {
        throw new Error(`便利贴 id 已存在: ${stickyNote.id}`);
      }
      applyDocumentChange({
        ...selectionDocument(state),
        stickyNotes: [...state.stickyNotes, cloneValue(stickyNote)],
      });
    },

    updateStickyNote: (id, patch) => {
      const state = get();
      const stickyNotes = state.stickyNotes.map((sticky) => sticky.id === id
        ? { ...sticky, ...cloneValue(patch), id: sticky.id, updatedAt: nowIso() }
        : sticky);
      if (!stickyNotes.some((sticky) => sticky.id === id)) return;
      applyDocumentChange({ ...selectionDocument(state), stickyNotes });
    },

    removeStickyNotes: (ids) => removeItems({ nodeIds: [], edgeIds: [], stickyIds: ids, groupIds: [] }),

    addGroup: (group) => {
      const state = get();
      if (state.groups.some((candidate) => candidate.id === group.id)) {
        throw new Error(`分组 id 已存在: ${group.id}`);
      }
      applyDocumentChange({
        ...selectionDocument(state),
        groups: [...state.groups, cloneValue(group)],
      });
    },

    updateGroup: (id, patch) => {
      const state = get();
      const groups = state.groups.map((group) => group.id === id
        ? { ...group, ...cloneValue(patch), id: group.id, updatedAt: nowIso() }
        : group);
      if (!groups.some((group) => group.id === id)) return;
      applyDocumentChange({ ...selectionDocument(state), groups });
    },

    removeGroups: (ids) => removeItems({ nodeIds: [], edgeIds: [], stickyIds: [], groupIds: ids }),

    setItemNote: (itemId, note) => {
      const state = get();
      const itemNotes = { ...state.itemNotes };
      if (note === null) delete itemNotes[itemId];
      else itemNotes[itemId] = cloneValue(note);
      applyDocumentChange({ ...selectionDocument(state), itemNotes });
    },

    setSelection: (selection) => {
      const state = get();
      set({ selection: normalizeSelection(selectionDocument(state), selection) });
    },

    selectItem: (kind, id, additive = false) => {
      const state = get();
      if (!hasItem(selectionDocument(state), kind, id)) return;
      const listKey = kind === 'node'
        ? 'nodeIds'
        : kind === 'edge'
          ? 'edgeIds'
          : kind === 'sticky'
            ? 'stickyIds'
            : 'groupIds';
      const current = state.selection[listKey];
      const alreadySelected = current.includes(id);
      const next: SelectionState = additive
        ? {
            ...state.selection,
            nodeIds: [...state.selection.nodeIds],
            edgeIds: [...state.selection.edgeIds],
            stickyIds: [...state.selection.stickyIds],
            groupIds: [...state.selection.groupIds],
          }
        : emptySelection();

      if (additive && alreadySelected) {
        next[listKey] = current.filter((candidate) => candidate !== id);
      } else {
        next[listKey] = unique([...next[listKey], id]);
      }
      next.primary = alreadySelected && additive ? null : { kind, id };
      set({ selection: normalizeSelection(selectionDocument(state), next) });
    },

    clearSelection: () => set({ selection: emptySelection() }),

    setViewport: (viewport) => {
      if (!Number.isFinite(viewport.x) || !Number.isFinite(viewport.y)
        || !Number.isFinite(viewport.zoom) || viewport.zoom <= 0) return;
      set({ viewport: { ...viewport } });
    },

    restoreViewport: (viewport) => {
      get().setViewport(viewport);
      set((state) => ({ viewportRevision: state.viewportRevision + 1 }));
    },

    importProject: (project) => {
      const validated = validateFlowProject(project);
      if (!validated.ok) return { ok: false, error: validated.error };
      const cycle = detectCycle(validated.value.graph.nodes, validated.value.graph.edges);
      if (cycle) return { ok: false, error: `项目中存在循环依赖: ${cycle.join(' -> ')}` };

      if (!isolated) cancelPendingDraftSave();
      const imported = validated.value;
      set({
        metadata: cloneValue(imported.metadata),
        nodes: cloneValue(imported.graph.nodes),
        edges: cloneValue(imported.graph.edges),
        stickyNotes: cloneValue(imported.annotations.stickyNotes),
        groups: cloneValue(imported.annotations.groups),
        itemNotes: cloneValue(imported.annotations.itemNotes),
        extensionData: cloneValue(imported.extensionData),
        codeWorkspace: imported.codeWorkspace ? cloneValue(imported.codeWorkspace) : undefined,
        viewport: cloneValue(imported.viewport),
        viewportRevision: get().viewportRevision + 1,
        documentRevision: get().documentRevision + 1,
        extensionRevision: get().extensionRevision + 1,
        evaluation: undefined,
        selection: emptySelection(),
        focusRequest: null,
        undoStack: [],
        redoStack: [],
        transaction: null,
      });
      syncEnabledExtensions(imported.metadata.enabledExtensions);
      return { ok: true };
    },

    importProjectFromJson: (json) => {
      try {
        return get().importProject(deserializeFlowProject(json));
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },

    exportProject: () => {
      const state = get();
      const project: FlowProjectFile = {
        schemaVersion: FLOW_SCHEMA_VERSION,
        metadata: cloneValue(state.metadata),
        viewport: cloneValue(state.viewport),
        graph: {
          nodes: cloneValue(state.nodes),
          edges: cloneValue(state.edges),
        },
        annotations: {
          stickyNotes: cloneValue(state.stickyNotes),
          groups: cloneValue(state.groups),
          itemNotes: cloneValue(state.itemNotes),
        },
        extensionData: cloneValue(state.extensionData),
      };
      if (state.codeWorkspace !== undefined) project.codeWorkspace = cloneValue(state.codeWorkspace);
      return project;
    },

    newProject: () => {
      if (!isolated) cancelPendingDraftSave();
      const metadata = createMetadata();
      set({
        metadata,
        nodes: [],
        edges: [],
        stickyNotes: [],
        groups: [],
        itemNotes: {},
        extensionData: {},
        codeWorkspace: undefined,
        viewport: { x: 0, y: 0, zoom: 1 },
        viewportRevision: get().viewportRevision + 1,
        documentRevision: get().documentRevision + 1,
        extensionRevision: get().extensionRevision + 1,
        evaluation: undefined,
        selection: emptySelection(),
        focusRequest: null,
        undoStack: [],
        redoStack: [],
        transaction: null,
      });
      syncEnabledExtensions([]);
    },

    restoreDraft: (storage?: DraftStorage) => {
      if (isolated && storage === undefined) {
        return { ok: false, error: '隔离实例不读取 localStorage 草稿，请显式传入 storage' };
      }
      const draft = loadDraft(storage);
      if (!draft) return { ok: false, error: '没有可恢复的草稿' };
      return get().importProject(draft);
    },

    saveDraft: (storage?: DraftStorage) => {
      if (isolated && storage === undefined) return false;
      const saved = saveDraftNow(get().exportProject(), storage);
      if (saved && !isolated) cancelPendingDraftSave();
      return saved;
    },

    beginTransaction: () => {
      if (get().transaction) return;
      set({ transaction: { baseSnapshot: snapshotDocument(get()) } });
    },

    commitTransaction: () => {
      const state = get();
      if (!state.transaction) return false;
      const current = snapshotDocument(state);
      if (documentsEqual(current, state.transaction.baseSnapshot)) {
        set({ ...documentFields(state.transaction.baseSnapshot), transaction: null });
        return false;
      }
      set({
        transaction: null,
        documentRevision: state.documentRevision + 1,
        undoStack: [...state.undoStack, cloneValue(state.transaction.baseSnapshot)].slice(-HISTORY_LIMIT),
        redoStack: [],
      });
      return true;
    },

    cancelTransaction: () => {
      const state = get();
      if (!state.transaction) return;
      const restored = documentFields(state.transaction.baseSnapshot);
      set({
        ...restored,
        transaction: null,
        selection: normalizeSelection(restored, state.selection),
      });
      syncEnabledExtensions(restored.metadata.enabledExtensions);
    },

    moveItemsSilent: (updates) => {
      const state = get();
      const document = selectionDocument(state);
      const deduped = dedupePositionUpdates(document, updates);
      applyDocumentChange(applyPositionUpdates(document, deduped));
    },

    applyDragDelta: (updates) => {
      const state = get();
      const document = selectionDocument(state);
      const deduped = dedupeDeltaUpdates(document, updates);
      applyDocumentChange(applyDeltaUpdates(document, deduped));
    },

    getGroupMemberIds: (groupId) => {
      const state = get();
      const group = state.groups.find((candidate) => candidate.id === groupId);
      return group ? resolveGroupMemberIds(selectionDocument(state), group) : [];
    },

    getGroupMemberStickyIds: (groupId) => {
      const state = get();
      const group = state.groups.find((candidate) => candidate.id === groupId);
      return group ? resolveGroupMemberStickyIds(selectionDocument(state), group) : [];
    },

    getVisibleNodeIds: () => {
      const state = get();
      const document = selectionDocument(state);
      const hidden = new Set<string>();
      for (const group of document.groups) {
        if (!group.collapsed) continue;
        for (const id of resolveGroupMemberIds(document, group)) hidden.add(id);
      }
      return document.nodes.filter((node) => !hidden.has(node.id)).map((node) => node.id);
    },

    getVisibleStickyIds: () => {
      const state = get();
      const document = selectionDocument(state);
      const hidden = new Set<string>();
      for (const group of document.groups) {
        if (!group.collapsed) continue;
        for (const id of resolveGroupMemberStickyIds(document, group)) hidden.add(id);
      }
      return document.stickyNotes.filter((sticky) => !hidden.has(sticky.id)).map((sticky) => sticky.id);
    },

    createGroupFromSelection: (options = {}) => {
      const state = get();
      const document = selectionDocument(state);
      const nodeIds = unique((options.nodeIds ?? state.selection.nodeIds)
        .filter((id) => document.nodes.some((node) => node.id === id)));
      const stickyIds = unique((options.stickyIds ?? state.selection.stickyIds)
        .filter((id) => document.stickyNotes.some((sticky) => sticky.id === id)));
      if (nodeIds.length === 0 && stickyIds.length === 0) return null;

      const boxes = [
        ...document.nodes.filter((node) => nodeIds.includes(node.id)).map(nodeBounds),
        ...document.stickyNotes.filter((sticky) => stickyIds.includes(sticky.id)),
      ];
      const minX = Math.min(...boxes.map((box) => box.x));
      const minY = Math.min(...boxes.map((box) => box.y));
      const maxX = Math.max(...boxes.map((box) => box.x + box.width));
      const maxY = Math.max(...boxes.map((box) => box.y + box.height));
      const timestamp = nowIso();
      const group: GroupFrameAnnotation = {
        id: createPrefixedId('group'),
        title: options.title ?? '新分组',
        description: options.description,
        color: options.color ?? '#3b82f6',
        collapsed: false,
        memberNodeIds: nodeIds,
        memberStickyIds: stickyIds,
        x: minX - GROUP_PADDING,
        y: minY - GROUP_PADDING,
        width: maxX - minX + GROUP_PADDING * 2,
        height: maxY - minY + GROUP_PADDING * 2,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      applyDocumentChange({ ...document, groups: [...document.groups, group] });
      get().selectItem('group', group.id);
      return group.id;
    },

    toggleGroupCollapse: (groupId) => {
      const state = get();
      const document = selectionDocument(state);
      const group = document.groups.find((candidate) => candidate.id === groupId);
      if (!group) return;

      if (!group.collapsed) {
        const memberNodeIds = resolveGroupMemberIds(document, group);
        const memberStickyIds = resolveGroupMemberStickyIds(document, group);
        const timestamp = nowIso();
        applyDocumentChange({
          ...document,
          groups: document.groups.map((candidate) => candidate.id === groupId
            ? { ...candidate, collapsed: true, memberNodeIds, memberStickyIds, updatedAt: timestamp }
            : candidate),
        });

        const hiddenNodes = new Set(memberNodeIds);
        const hiddenStickies = new Set(memberStickyIds);
        const hiddenEdges = new Set(document.edges
          .filter((edge) => hiddenNodes.has(edge.source) || hiddenNodes.has(edge.target))
          .map((edge) => edge.id));
        const updated = get();
        const selection: SelectionState = {
          primary: updated.selection.primary ? { ...updated.selection.primary } : null,
          nodeIds: updated.selection.nodeIds.filter((id) => !hiddenNodes.has(id)),
          edgeIds: updated.selection.edgeIds.filter((id) => !hiddenEdges.has(id)),
          stickyIds: updated.selection.stickyIds.filter((id) => !hiddenStickies.has(id)),
          groupIds: [...updated.selection.groupIds],
        };
        if (selection.primary) {
          const primary = selection.primary;
          const hidden = (primary.kind === 'node' && hiddenNodes.has(primary.id))
            || (primary.kind === 'edge' && hiddenEdges.has(primary.id))
            || (primary.kind === 'sticky' && hiddenStickies.has(primary.id));
          if (hidden) {
            selection.primary = { kind: 'group', id: groupId };
            selection.groupIds = unique([...selection.groupIds, groupId]);
          }
        }
        set({ selection: normalizeSelection(selectionDocument(updated), selection) });
      } else {
        applyDocumentChange({
          ...document,
          groups: document.groups.map((candidate) => candidate.id === groupId
            ? { ...candidate, collapsed: false, updatedAt: nowIso() }
            : candidate),
        });
      }
    },

    applyAutoLayout: (options?: AutoLayoutOptions) => {
      const state = get();
      const document = selectionDocument(state);
      if (document.nodes.length === 0) return;
      const layout = computeDagreLayout(document.nodes, document.edges, options);
      const nodes = document.nodes.map((node) => ({
        ...node,
        position: { ...layout.positions[node.id] },
      }));
      const timestamp = nowIso();
      const groups = document.groups.map((group) => {
        const memberNodeIds = resolveGroupMemberIds(document, group);
        const memberStickyIds = resolveGroupMemberStickyIds(document, group);
        const boxes = [
          ...nodes.filter((node) => memberNodeIds.includes(node.id)).map(nodeBounds),
          ...document.stickyNotes.filter((sticky) => memberStickyIds.includes(sticky.id)),
        ];
        if (boxes.length === 0) return group;
        const minX = Math.min(...boxes.map((box) => box.x));
        const minY = Math.min(...boxes.map((box) => box.y));
        const maxX = Math.max(...boxes.map((box) => box.x + box.width));
        const maxY = Math.max(...boxes.map((box) => box.y + box.height));
        return {
          ...group,
          x: minX - GROUP_PADDING,
          y: minY - GROUP_PADDING,
          width: Math.max(group.width, maxX - minX + GROUP_PADDING * 2),
          height: Math.max(group.height, maxY - minY + GROUP_PADDING * 2),
          updatedAt: timestamp,
        };
      });
      applyDocumentChange({ ...document, nodes, groups });
    },

    setExtensionData: (extensionId, data) => {
      const state = get();
      applyDocumentChange({
        ...selectionDocument(state),
        extensionData: { ...state.extensionData, [extensionId]: cloneValue(data) },
      });
    },

    setEvaluation: (evaluation) => set({ evaluation }),

    toggleExtension: (id, enabled) => {
      if (!extensionRegistry.get(id)) return;
      const state = get();
      const currentlyEnabled = isolated
        ? state.metadata.enabledExtensions.includes(id)
        : extensionRegistry.isEnabled(id);
      const nextEnabled = enabled ?? !currentlyEnabled;
      // 隔离实例只改自己的 metadata，全局启用位保持只读，避免并发实例互相串扰。
      if (!isolated) extensionRegistry.setEnabled(id, nextEnabled);
      const enabledExtensions = nextEnabled
        ? unique([...state.metadata.enabledExtensions, id])
        : state.metadata.enabledExtensions.filter((extensionId) => extensionId !== id);
      get().setMetadata({ enabledExtensions });
      syncEnabledExtensions(enabledExtensions);
      set((current) => ({ extensionRevision: current.extensionRevision + 1, evaluation: undefined }));
    },

    registerExtension: (extension: FlowExtension) => {
      // 定义与节点类型共享只读注册表：仅在缺失时登记，重复调用（含每次工具调用）不产生副作用。
      if (!extensionRegistry.get(extension.id)) extensionRegistry.register(extension);
      for (const definition of extension.nodeTypes ?? []) {
        if (!nodeRegistry.get(definition.type)) nodeRegistry.register(definition);
      }
      syncEnabledExtensions(get().metadata.enabledExtensions);
      set((state) => ({ extensionRevision: state.extensionRevision + 1, evaluation: undefined }));
    },

    unregisterExtension: (id) => {
      const extension = extensionRegistry.get(id);
      if (!extension) return;
      // 隔离实例不得卸载共享定义，否则会破坏同进程的其它实例；只清自己的启用位。
      if (!isolated) {
        for (const definition of extension.nodeTypes ?? []) nodeRegistry.unregister(definition.type);
        extensionRegistry.unregister(id);
      }
      const state = get();
      const enabledExtensions = state.metadata.enabledExtensions.filter((extensionId) => extensionId !== id);
      if (enabledExtensions.length !== state.metadata.enabledExtensions.length) {
        get().setMetadata({ enabledExtensions });
      }
      syncEnabledExtensions(enabledExtensions);
      set((current) => ({ extensionRevision: current.extensionRevision + 1, evaluation: undefined }));
    },

    setCodeWorkspace: (codeWorkspace) => {
      const next = codeWorkspace ? cloneValue(codeWorkspace) : undefined;
      const current = get().codeWorkspace;
      if (current === undefined && next === undefined) return;
      if (
        current !== undefined
        && next !== undefined
        && current.syncMode === next.syncMode
        && current.manualCode === next.manualCode
        && current.lastGeneratedCode === next.lastGeneratedCode
      ) {
        return;
      }
      set({ codeWorkspace: next });
    },

    requestFocusNode: (nodeId) => {
      set((state) => ({
        focusRequest: {
          nodeId,
          revision: (state.focusRequest?.revision ?? 0) + 1,
        },
      }));
    },

    runAtomicBatch: (executor, options) => {
      const state = get();
      if (state.transaction !== null) {
        return {
          ok: false,
          code: 'TRANSACTION_IN_PROGRESS',
          error: '当前存在未完成的交互事务，无法提交批处理',
        };
      }
      if (options?.expectedRevision !== undefined && options.expectedRevision !== state.documentRevision) {
        return {
          ok: false,
          code: 'REVISION_CONFLICT',
          error: `文档版本冲突：期望 ${options.expectedRevision}，当前为 ${state.documentRevision}`,
        };
      }

      const current = snapshotDocument(state);
      const draft = cloneValue(current);
      let value: ReturnType<typeof executor>;
      try {
        value = executor(draft);
      } catch (error) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          error: error instanceof Error ? error.message : String(error),
        };
      }

      const candidateProject: FlowProjectFile = {
        schemaVersion: FLOW_SCHEMA_VERSION,
        metadata: cloneValue(draft.metadata),
        viewport: cloneValue(state.viewport),
        graph: {
          nodes: cloneValue(draft.nodes),
          edges: cloneValue(draft.edges),
        },
        annotations: {
          stickyNotes: cloneValue(draft.stickyNotes),
          groups: cloneValue(draft.groups),
          itemNotes: cloneValue(draft.itemNotes),
        },
        extensionData: cloneValue(draft.extensionData),
      };
      if (state.codeWorkspace !== undefined) {
        candidateProject.codeWorkspace = cloneValue(state.codeWorkspace);
      }
      const validated = validateFlowProject(candidateProject);
      if (!validated.ok) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          error: validated.error,
        };
      }

      const cycle = detectCycle(draft.nodes, draft.edges);
      if (cycle) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          error: `批处理会创建循环依赖: ${cycle.join(' -> ')}`,
        };
      }

      const next = documentFields(draft);
      if (documentsEqual(current, next)) {
        return { ok: true, documentRevision: state.documentRevision, value };
      }

      const touched: HistorySnapshot = {
        ...next,
        metadata: { ...next.metadata, updatedAt: nowIso() },
      };
      const restored = documentFields(touched);
      const nextRevision = state.documentRevision + 1;
      const extensionsChanged = JSON.stringify(current.metadata.enabledExtensions)
        !== JSON.stringify(restored.metadata.enabledExtensions);

      set({
        ...restored,
        documentRevision: nextRevision,
        undoStack: [...state.undoStack, current].slice(-HISTORY_LIMIT),
        redoStack: [],
        selection: normalizeSelection(restored, state.selection),
        ...(extensionsChanged
          ? { extensionRevision: state.extensionRevision + 1, evaluation: undefined }
          : {}),
      });
      syncEnabledExtensions(restored.metadata.enabledExtensions);
      return { ok: true, documentRevision: nextRevision, value };
    },

    setItemGroupMembership: (kind, itemId, targetGroupId) => {
      const state = get();
      const document = selectionDocument(state);
      applyDocumentChange(applyMembershipUpdates(document, [{ kind, id: itemId, targetGroupId }]));
    },

    commitDropWithGroupMembership: (updates) => {
      const state = get();
      const document = selectionDocument(state);
      applyDocumentChange(applyMembershipUpdates(document, updates));
      if (get().transaction) {
        get().commitTransaction();
      }
    },

    setItemRotation: (kind, id, rotation) => {
      const state = get();
      const document = selectionDocument(state);
      const normalized = normalizeRotation(rotation);
      if (kind === 'node') {
        if (!document.nodes.some((node) => node.id === id)) return;
        const nodes = document.nodes.map((node) => node.id === id
          ? { ...node, rotation: normalized }
          : node);
        applyDocumentChange({ ...document, nodes });
        return;
      }
      if (!document.stickyNotes.some((sticky) => sticky.id === id)) return;
      const timestamp = nowIso();
      const stickyNotes = document.stickyNotes.map((sticky) => sticky.id === id
        ? { ...sticky, rotation: normalized, updatedAt: timestamp }
        : sticky);
      applyDocumentChange({ ...document, stickyNotes });
    },

    setNodePortPosition: (nodeId, kind, portId, position, offset) => {
      const state = get();
      const document = selectionDocument(state);
      const node = document.nodes.find((candidate) => candidate.id === nodeId);
      if (!node) return;
      const resolved = resolveNodePorts(node);
      const key = kind === 'input' ? 'inputs' : 'outputs';
      const targetList = resolved[key];
      if (!targetList.some((port) => port.id === portId)) return;

      const clampedOffset = offset !== undefined && Number.isFinite(offset)
        ? Math.min(100, Math.max(0, offset))
        : undefined;
      const nextList = targetList.map((port) => {
        if (port.id !== portId) return { ...port };
        const nextPort = { ...port, position };
        if (clampedOffset !== undefined) {
          nextPort.offset = clampedOffset;
        }
        return nextPort;
      });
      const nodes = document.nodes.map((candidate) => candidate.id === nodeId
        ? { ...candidate, data: { ...candidate.data, [key]: nextList } }
        : candidate);
      applyDocumentChange({ ...document, nodes });
    },

    alignSelectedItems: (mode) => {
      const state = get();
      const document = selectionDocument(state);
      const selectedNodes = document.nodes.filter((node) => state.selection.nodeIds.includes(node.id));
      const selectedStickies = document.stickyNotes.filter((sticky) => state.selection.stickyIds.includes(sticky.id));
      const items = [
        ...selectedNodes.map((node) => {
          const rect = nodeBounds(node);
          return { kind: 'node' as const, id: node.id, x: rect.x, y: rect.y, aabb: getRotatedAABB(rect, node.rotation) };
        }),
        ...selectedStickies.map((sticky) => ({
          kind: 'sticky' as const,
          id: sticky.id,
          x: sticky.x,
          y: sticky.y,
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

      const updates: ItemPositionUpdate[] = items.map((item) => {
        let dx = 0;
        let dy = 0;
        if (mode === 'left') dx = minX - item.aabb.minX;
        else if (mode === 'center-x') dx = centerX - item.aabb.center.x;
        else if (mode === 'right') dx = maxX - item.aabb.maxX;
        else if (mode === 'top') dy = minY - item.aabb.minY;
        else if (mode === 'center-y') dy = centerY - item.aabb.center.y;
        else dy = maxY - item.aabb.maxY;

        return {
          kind: item.kind,
          id: item.id,
          position: { x: item.x + dx, y: item.y + dy },
        };
      });
      applyDocumentChange(applyPositionUpdates(document, updates));
    },

    distributeSelectedItems: (axis) => {
      const state = get();
      const document = selectionDocument(state);
      const selectedNodes = document.nodes.filter((node) => state.selection.nodeIds.includes(node.id));
      const selectedStickies = document.stickyNotes.filter((sticky) => state.selection.stickyIds.includes(sticky.id));
      const items = [
        ...selectedNodes.map((node) => {
          const rect = nodeBounds(node);
          return { kind: 'node' as const, id: node.id, x: rect.x, y: rect.y, aabb: getRotatedAABB(rect, node.rotation) };
        }),
        ...selectedStickies.map((sticky) => ({
          kind: 'sticky' as const,
          id: sticky.id,
          x: sticky.x,
          y: sticky.y,
          aabb: getRotatedAABB(sticky, sticky.rotation),
        })),
      ];
      if (items.length < 3) return;

      const sorted = [...items].sort((left, right) => {
        const diff = axis === 'x'
          ? left.aabb.center.x - right.aabb.center.x
          : left.aabb.center.y - right.aabb.center.y;
        return diff !== 0 ? diff : left.id.localeCompare(right.id);
      });

      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const totalSpan = sorted.reduce(
        (sum, item) => sum + (axis === 'x' ? item.aabb.width : item.aabb.height),
        0,
      );
      const overallSpan = axis === 'x'
        ? last.aabb.maxX - first.aabb.minX
        : last.aabb.maxY - first.aabb.minY;
      const gap = (overallSpan - totalSpan) / (sorted.length - 1);

      let cursor = (axis === 'x' ? first.aabb.minX + first.aabb.width : first.aabb.minY + first.aabb.height) + gap;
      const updates: ItemPositionUpdate[] = [];
      for (let i = 1; i < sorted.length - 1; i += 1) {
        const item = sorted[i];
        if (axis === 'x') {
          const dx = cursor - item.aabb.minX;
          updates.push({ kind: item.kind, id: item.id, position: { x: item.x + dx, y: item.y } });
          cursor += item.aabb.width + gap;
        } else {
          const dy = cursor - item.aabb.minY;
          updates.push({ kind: item.kind, id: item.id, position: { x: item.x, y: item.y + dy } });
          cursor += item.aabb.height + gap;
        }
      }
      applyDocumentChange(applyPositionUpdates(document, updates));
    },

    matchSelectedSize: (dimension) => {
      const state = get();
      const document = selectionDocument(state);
      const selectedNodes = document.nodes.filter((node) => state.selection.nodeIds.includes(node.id));
      const selectedStickies = document.stickyNotes.filter((sticky) => state.selection.stickyIds.includes(sticky.id));
      const items = [
        ...selectedNodes.map((node) => ({
          kind: 'node' as const,
          id: node.id,
          width: node.width ?? 180,
          height: node.height ?? 110,
        })),
        ...selectedStickies.map((sticky) => ({
          kind: 'sticky' as const,
          id: sticky.id,
          width: sticky.width,
          height: sticky.height,
        })),
      ];
      if (items.length < 2) return;

      const primary = state.selection.primary;
      const reference = (primary && (primary.kind === 'node' || primary.kind === 'sticky')
        ? items.find((item) => item.kind === primary.kind && item.id === primary.id)
        : undefined) ?? items[0];
      const targetValue = reference[dimension];
      const timestamp = nowIso();

      const nodes = document.nodes.map((node) => (
        state.selection.nodeIds.includes(node.id)
          ? { ...node, [dimension]: targetValue }
          : node
      ));
      const stickyNotes = document.stickyNotes.map((sticky) => (
        state.selection.stickyIds.includes(sticky.id)
          ? { ...sticky, [dimension]: targetValue, updatedAt: timestamp }
          : sticky
      ));
      applyDocumentChange({ ...document, nodes, stickyNotes });
    },

    deleteSelection: () => {
      const state = get();
      removeItems({
        nodeIds: state.selection.nodeIds,
        edgeIds: state.selection.edgeIds,
        stickyIds: state.selection.stickyIds,
        groupIds: state.selection.groupIds,
      });
    },

    undo: () => {
      let state = get();
      if (state.transaction) {
        get().commitTransaction();
        state = get();
      }
      if (state.undoStack.length === 0) return;
      const previous = cloneValue(state.undoStack[state.undoStack.length - 1]);
      const current = snapshotDocument(state);
      const restored = documentFields(previous);
      set({
        ...restored,
        documentRevision: state.documentRevision + 1,
        undoStack: state.undoStack.slice(0, -1),
        redoStack: [...state.redoStack, current].slice(-HISTORY_LIMIT),
        transaction: null,
        selection: normalizeSelection(restored, state.selection),
      });
      syncEnabledExtensions(restored.metadata.enabledExtensions);
    },

    redo: () => {
      const state = get();
      if (state.redoStack.length === 0) return;
      const next = cloneValue(state.redoStack[state.redoStack.length - 1]);
      const current = snapshotDocument(state);
      const restored = documentFields(next);
      set({
        ...restored,
        documentRevision: state.documentRevision + 1,
        undoStack: [...state.undoStack, current].slice(-HISTORY_LIMIT),
        redoStack: state.redoStack.slice(0, -1),
        transaction: null,
        selection: normalizeSelection(restored, state.selection),
      });
      syncEnabledExtensions(restored.metadata.enabledExtensions);
    },

    canUndo: () => get().undoStack.length > 0,
    canRedo: () => get().redoStack.length > 0,
  };
  });

  return store;
}

/** 浏览器单例；无头进程请改用 `createFlowStore({ isolated: true })`。 */
export const useFlowStore = createFlowStore();
