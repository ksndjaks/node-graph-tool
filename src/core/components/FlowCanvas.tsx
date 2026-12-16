import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import {
  Background,
  BackgroundVariant,
  MarkerType,
  MiniMap,
  Panel,
  ReactFlow,
  useReactFlow,
  useStore,
  useUpdateNodeInternals,
  type Connection,
  type Edge,
  type EdgeTypes,
  type Node,
  type NodeTypes,
  type ReactFlowProps,
  type Viewport,
} from '@xyflow/react';
import { Maximize2, Minus, Plus, Sparkles, Upload } from 'lucide-react';
import { COLLAPSED_GROUP_HEIGHT, StickyNoteNode, GroupFrameNode } from '../annotations';
import { detectCycle, findTargetGroupForPoint, getRotatedAABB } from '../engine';
import { CORE_TECHNICAL_PRESETS } from '../presets';
import { extensionRegistry, nodeRegistry } from '../registry';
import { useFlowStore } from '../store';
import { useThemeStore } from '../store/theme';
import type {
  CoreEdge,
  ExtensionPreset,
  GroupMembershipUpdate,
  ItemPositionUpdate,
  SelectableItemKind,
  SelectionState,
} from '../types';
import { createId } from '../utils/id';
import { AnnotatedEdge } from './AnnotatedEdge';
import { GenericNode, isSafeImageSrc } from './GenericNode';
import { createPaletteItem, PALETTE_DRAG_MIME, type PaletteItem } from './NodePalette';
import type { NoticeTone } from './TopToolbar';

export interface FlowCanvasProps {
  onExport: () => void;
  onNotice: (message: string, tone?: NoticeTone) => void;
}

type FlowGraphNode = Node<Record<string, unknown>>;

const nodeTypes = {
  'core.generic': GenericNode,
  'core.sticky': StickyNoteNode,
  'core.group': GroupFrameNode,
} as unknown as NodeTypes;

const edgeTypes = {
  'core.annotated': AnnotatedEdge,
} as unknown as EdgeTypes;

function itemKey(kind: SelectableItemKind, id: string): string {
  return `${kind}:${id}`;
}

function flowNodeKind(node: Node): SelectableItemKind {
  if (node.type === 'core.group') return 'group';
  if (node.type === 'core.sticky') return 'sticky';
  return 'node';
}

function selectionEquals(a: SelectionState, b: SelectionState): boolean {
  const samePrimary = a.primary?.kind === b.primary?.kind && a.primary?.id === b.primary?.id;
  return samePrimary
    && a.nodeIds.length === b.nodeIds.length
    && a.nodeIds.every((id, index) => id === b.nodeIds[index])
    && a.edgeIds.length === b.edgeIds.length
    && a.edgeIds.every((id, index) => id === b.edgeIds[index])
    && a.stickyIds.length === b.stickyIds.length
    && a.stickyIds.every((id, index) => id === b.stickyIds[index])
    && a.groupIds.length === b.groupIds.length
    && a.groupIds.every((id, index) => id === b.groupIds[index]);
}

function selectionListKey(kind: SelectableItemKind): 'nodeIds' | 'edgeIds' | 'stickyIds' | 'groupIds' {
  return kind === 'node'
    ? 'nodeIds'
    : kind === 'edge'
      ? 'edgeIds'
      : kind === 'sticky'
        ? 'stickyIds'
        : 'groupIds';
}

function ensureSelectionPrimary(selection: SelectionState): void {
  if (selection.primary) return;
  if (selection.nodeIds[0]) selection.primary = { kind: 'node', id: selection.nodeIds[0] };
  else if (selection.edgeIds[0]) selection.primary = { kind: 'edge', id: selection.edgeIds[0] };
  else if (selection.stickyIds[0]) selection.primary = { kind: 'sticky', id: selection.stickyIds[0] };
  else if (selection.groupIds[0]) selection.primary = { kind: 'group', id: selection.groupIds[0] };
}

function buildDragSnapshot(
  state: ReturnType<typeof useFlowStore.getState>,
  activeNode: Node,
  draggedNodes: Node[],
): Map<string, ItemPositionUpdate> {
  const snapshot = new Map<string, ItemPositionUpdate>();
  const nodesById = new Map(state.nodes.map((node) => [node.id, node]));
  const stickyById = new Map(state.stickyNotes.map((sticky) => [sticky.id, sticky]));
  const groupsById = new Map(state.groups.map((group) => [group.id, group]));

  const addNode = (id: string) => {
    const node = nodesById.get(id);
    if (node) snapshot.set(itemKey('node', id), { kind: 'node', id, position: { ...node.position } });
  };
  const addSticky = (id: string) => {
    const sticky = stickyById.get(id);
    if (sticky) snapshot.set(itemKey('sticky', id), { kind: 'sticky', id, position: { x: sticky.x, y: sticky.y } });
  };
  const addGroup = (id: string) => {
    const group = groupsById.get(id);
    if (group) snapshot.set(itemKey('group', id), { kind: 'group', id, position: { x: group.x, y: group.y } });
  };

  for (const node of draggedNodes.length > 0 ? draggedNodes : [activeNode]) {
    const kind = flowNodeKind(node);
    if (kind === 'group') addGroup(node.id);
    else if (kind === 'sticky') addSticky(node.id);
    else addNode(node.id);
  }

  for (const entry of [...snapshot.values()]) {
    if (entry.kind !== 'group') continue;
    for (const memberId of state.getGroupMemberIds(entry.id)) addNode(memberId);
    for (const memberId of state.getGroupMemberStickyIds(entry.id)) addSticky(memberId);
  }

  return snapshot;
}

function movedSnapshot(snapshot: Map<string, ItemPositionUpdate>, dx: number, dy: number): ItemPositionUpdate[] {
  const updates: ItemPositionUpdate[] = [];
  for (const entry of snapshot.values()) {
    const position = { x: entry.position.x + dx, y: entry.position.y + dy };
    if (entry.kind === 'node') updates.push({ kind: 'node', id: entry.id, position });
    else if (entry.kind === 'sticky') updates.push({ kind: 'sticky', id: entry.id, position });
    else updates.push({ kind: 'group', id: entry.id, position });
  }
  return updates;
}

function computeDragEntryCenter(
  entry: ItemPositionUpdate,
  dx: number,
  dy: number,
  state: ReturnType<typeof useFlowStore.getState>,
  measuredById: Record<string, { width: number; height: number }>,
): { x: number; y: number } | null {
  const nextX = entry.position.x + dx;
  const nextY = entry.position.y + dy;
  if (entry.kind === 'node') {
    const storeNode = state.nodes.find((candidate) => candidate.id === entry.id);
    if (!storeNode) return null;
    const measured = measuredById[storeNode.id];
    return getRotatedAABB({
      x: nextX,
      y: nextY,
      width: measured?.width ?? storeNode.width ?? 180,
      height: measured?.height ?? storeNode.height ?? 110,
    }, storeNode.rotation).center;
  }
  if (entry.kind === 'sticky') {
    const storeSticky = state.stickyNotes.find((candidate) => candidate.id === entry.id);
    if (!storeSticky) return null;
    return getRotatedAABB({
      x: nextX,
      y: nextY,
      width: storeSticky.width,
      height: storeSticky.height,
    }, storeSticky.rotation).center;
  }
  return null;
}

export function FlowCanvas({ onExport, onNotice }: FlowCanvasProps) {
  const {
    setViewport,
    setCenter,
    getZoom,
    zoomIn,
    zoomOut,
    zoomTo,
    fitView,
    screenToFlowPosition,
  } = useReactFlow();
  const updateNodeInternals = useUpdateNodeInternals();
  const nodes = useFlowStore((state) => state.nodes);
  const edges = useFlowStore((state) => state.edges);
  const stickyNotes = useFlowStore((state) => state.stickyNotes);
  const groups = useFlowStore((state) => state.groups);
  const selection = useFlowStore((state) => state.selection);
  const focusRequest = useFlowStore((state) => state.focusRequest);
  const viewportRevision = useFlowStore((state) => state.viewportRevision);
  const extensionRevision = useFlowStore((state) => state.extensionRevision);
  const enabledExtensions = useFlowStore((state) => state.metadata.enabledExtensions);
  const projectId = useFlowStore((state) => state.metadata.id);
  const theme = useThemeStore((state) => state.theme);
  const liveZoom = useStore((state) => state.transform[2]);
  const [flowReady, setFlowReady] = useState(false);
  const importFileInputRef = useRef<HTMLInputElement>(null);
  const [measurements, setMeasurements] = useState<{
    projectId: string;
    byId: Record<string, { width: number; height: number }>;
  }>({ projectId, byId: {} });
  const measuredById = measurements.projectId === projectId ? measurements.byId : {};
  const measuredByIdRef = useRef(measuredById);
  measuredByIdRef.current = measuredById;
  const lastHandledFocusRevisionRef = useRef(0);
  const dragSnapshot = useRef<Map<string, ItemPositionUpdate> | null>(null);
  const dragStartPosition = useRef<{ id: string; position: { x: number; y: number } } | null>(null);
  const [dropTargetGroupId, setDropTargetGroupId] = useState<string | null>(null);

  const hiddenNodeIds = useMemo(() => {
    const hidden = new Set<string>();
    for (const group of groups) {
      if (!group.collapsed) continue;
      for (const id of group.memberNodeIds) hidden.add(id);
    }
    return hidden;
  }, [groups]);

  const hiddenStickyIds = useMemo(() => {
    const hidden = new Set<string>();
    for (const group of groups) {
      if (!group.collapsed) continue;
      for (const id of group.memberStickyIds) hidden.add(id);
    }
    return hidden;
  }, [groups]);

  const visibleCoreNodes = useMemo(
    () => nodes.filter((node) => !hiddenNodeIds.has(node.id)),
    [nodes, hiddenNodeIds],
  );
  const visibleCoreNodeIdsKey = useMemo(
    () => JSON.stringify(visibleCoreNodes.map((node) => node.id)),
    [visibleCoreNodes],
  );
  const visibleCoreNodeIds = useMemo(
    () => JSON.parse(visibleCoreNodeIdsKey) as string[],
    [visibleCoreNodeIdsKey],
  );
  const visibleCorePortsSignature = useMemo(
    () => JSON.stringify(visibleCoreNodes.map((node) => [
      node.id,
      node.rotation ?? 0,
      node.width ?? null,
      node.height ?? null,
      node.data.inputs ?? null,
      node.data.outputs ?? null,
    ])),
    [visibleCoreNodes],
  );

  const flowNodes = useMemo<FlowGraphNode[]>(() => {
    const groupNodes: FlowGraphNode[] = groups.map((group) => {
      const height = group.collapsed ? COLLAPSED_GROUP_HEIGHT : group.height;
      return {
        id: group.id,
        type: 'core.group',
        position: { x: group.x, y: group.y },
        data: { groupId: group.id, isDropTarget: dropTargetGroupId === group.id },
        width: group.width,
        height,
        measured: group.collapsed
          ? { width: group.width, height: COLLAPSED_GROUP_HEIGHT }
          : measuredById[group.id],
        selected: selection.groupIds.includes(group.id),
        draggable: true,
        connectable: false,
        zIndex: -10,
        style: { width: group.width, height },
      };
    });

    const coreNodes: FlowGraphNode[] = visibleCoreNodes
      .map((node) => ({
        id: node.id,
        type: 'core.generic',
        position: { ...node.position },
        data: { ...node.data, nodeId: node.id },
        width: node.width,
        height: node.height,
        measured: measuredById[node.id],
        selected: selection.nodeIds.includes(node.id),
        draggable: true,
        connectable: true,
        zIndex: node.type === 'core.card.swimlane' ? -5 : selection.nodeIds.includes(node.id) ? 2 : 0,
        style: node.style,
      }));

    const stickyNodes: FlowGraphNode[] = stickyNotes
      .filter((sticky) => !hiddenStickyIds.has(sticky.id))
      .map((sticky) => ({
        id: sticky.id,
        type: 'core.sticky',
        position: { x: sticky.x, y: sticky.y },
        data: { stickyId: sticky.id },
        width: sticky.width,
        height: sticky.height,
        measured: measuredById[sticky.id],
        selected: selection.stickyIds.includes(sticky.id),
        draggable: true,
        connectable: false,
        zIndex: selection.stickyIds.includes(sticky.id) ? 12 : 10,
        style: { width: sticky.width, height: sticky.height },
      }));

    return [...groupNodes, ...coreNodes, ...stickyNodes];
  }, [groups, visibleCoreNodes, stickyNotes, selection, hiddenStickyIds, measuredById, dropTargetGroupId]);

  const flowEdges = useMemo<Edge[]>(() => {
    return edges
      .filter((edge) => !hiddenNodeIds.has(edge.source) && !hiddenNodeIds.has(edge.target))
      .map((edge) => ({
        ...edge,
        type: 'core.annotated',
        data: { ...edge.data, edgeId: edge.id },
        selected: selection.edgeIds.includes(edge.id),
        style: { stroke: '#94a3b8', strokeWidth: 1.5, ...edge.style },
        markerEnd: (edge as Edge).markerEnd ?? { type: MarkerType.ArrowClosed, width: 16, height: 16, color: '#94a3b8' },
      }));
  }, [edges, selection, hiddenNodeIds]);

  const applyStoredViewport = useCallback(() => {
    const viewport = useFlowStore.getState().viewport;
    setViewport(viewport, { duration: 0 });
  }, [setViewport]);

  useEffect(() => {
    if (flowReady) applyStoredViewport();
  }, [flowReady, viewportRevision, applyStoredViewport]);

  useEffect(() => {
    if (!flowReady || visibleCoreNodeIds.length === 0) return;
    const frame = requestAnimationFrame(() => updateNodeInternals(visibleCoreNodeIds));
    return () => cancelAnimationFrame(frame);
  }, [flowReady, viewportRevision, visibleCoreNodeIds, visibleCorePortsSignature, updateNodeInternals]);

  useEffect(() => {
    if (!focusRequest) {
      lastHandledFocusRevisionRef.current = 0;
      return;
    }
    if (!flowReady || focusRequest.revision <= lastHandledFocusRevisionRef.current) return;
    lastHandledFocusRevisionRef.current = focusRequest.revision;

    const state = useFlowStore.getState();
    const targetNode = state.nodes.find((node) => node.id === focusRequest.nodeId);
    if (!targetNode) return;

    const liveZoom = getZoom();
    const currentZoom = Number.isFinite(liveZoom) && liveZoom > 0 ? liveZoom : state.viewport.zoom;
    const zoom = Math.max(currentZoom, 0.9);

    const collapsedGroup = state.groups.find(
      (group) => group.collapsed
        && (group.memberNodeIds.includes(targetNode.id)
          || state.getGroupMemberIds(group.id).includes(targetNode.id)),
    );
    if (collapsedGroup) {
      const cx = collapsedGroup.x + collapsedGroup.width / 2;
      const cy = collapsedGroup.y + COLLAPSED_GROUP_HEIGHT / 2;
      void setCenter(cx, cy, { zoom, duration: 250 });
      return;
    }

    const measured = measuredByIdRef.current[targetNode.id];
    const width = measured?.width ?? targetNode.width ?? 180;
    const height = measured?.height ?? targetNode.height ?? 110;
    const cx = targetNode.position.x + width / 2;
    const cy = targetNode.position.y + height / 2;
    void setCenter(cx, cy, { zoom, duration: 250 });
  }, [flowReady, focusRequest, setCenter, getZoom]);

  const handleMoveEnd = useCallback<NonNullable<ReactFlowProps['onMoveEnd']>>((_event, viewport: Viewport) => {
    const current = useFlowStore.getState().viewport;
    if (Math.abs(current.x - viewport.x) > 0.001
      || Math.abs(current.y - viewport.y) > 0.001
      || Math.abs(current.zoom - viewport.zoom) > 0.0001) {
      useFlowStore.getState().setViewport(viewport);
    }
  }, []);

  const handleNodesChange = useCallback<NonNullable<ReactFlowProps['onNodesChange']>>((changes) => {
    const state = useFlowStore.getState();
    let nextSelection: SelectionState | null = null;
    const measuredChanges = new Map<string, { width: number; height: number }>();

    for (const change of changes) {
      if (change.type === 'select') {
        if (!nextSelection) {
          nextSelection = {
            primary: state.selection.primary ? { ...state.selection.primary } : null,
            nodeIds: [...state.selection.nodeIds],
            edgeIds: [...state.selection.edgeIds],
            stickyIds: [...state.selection.stickyIds],
            groupIds: [...state.selection.groupIds],
          };
        }
        const kind = state.groups.some((group) => group.id === change.id)
          ? 'group'
          : state.stickyNotes.some((sticky) => sticky.id === change.id)
            ? 'sticky'
            : state.nodes.some((node) => node.id === change.id)
              ? 'node'
              : null;
        if (!kind) continue;
        const listKey = selectionListKey(kind);
        if (change.selected) {
          if (!nextSelection[listKey].includes(change.id)) nextSelection[listKey].push(change.id);
          nextSelection.primary = { kind, id: change.id };
        } else {
          nextSelection[listKey] = nextSelection[listKey].filter((id) => id !== change.id);
          if (nextSelection.primary?.kind === kind && nextSelection.primary.id === change.id) {
            nextSelection.primary = null;
          }
        }
      } else if (change.type === 'dimensions') {
        if (!change.dimensions) continue;
        const { width, height } = change.dimensions;
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) continue;
        const group = state.groups.find((candidate) => candidate.id === change.id);
        if (group?.collapsed) continue;
        measuredChanges.set(change.id, { width, height });
      }
    }

    if (nextSelection) {
      ensureSelectionPrimary(nextSelection);
      if (!selectionEquals(state.selection, nextSelection)) state.setSelection(nextSelection);
    }

    if (measuredChanges.size > 0) {
      setMeasurements((current) => {
        const currentById = current.projectId === projectId ? current.byId : {};
        let next = currentById;
        for (const [id, size] of measuredChanges) {
          const existing = currentById[id];
          if (existing?.width === size.width && existing?.height === size.height) continue;
          if (next === currentById) next = { ...currentById };
          next[id] = size;
        }
        return next === currentById ? current : { projectId, byId: next };
      });
    }
  }, [projectId]);

  const handleEdgesChange = useCallback<NonNullable<ReactFlowProps['onEdgesChange']>>((changes) => {
    const state = useFlowStore.getState();
    let nextSelection: SelectionState | null = null;
    for (const change of changes) {
      if (change.type !== 'select') continue;
      if (!nextSelection) {
        nextSelection = {
          primary: state.selection.primary ? { ...state.selection.primary } : null,
          nodeIds: [...state.selection.nodeIds],
          edgeIds: [...state.selection.edgeIds],
          stickyIds: [...state.selection.stickyIds],
          groupIds: [...state.selection.groupIds],
        };
      }
      if (change.selected) {
        if (!nextSelection.edgeIds.includes(change.id)) nextSelection.edgeIds.push(change.id);
        nextSelection.primary = { kind: 'edge', id: change.id };
      } else {
        nextSelection.edgeIds = nextSelection.edgeIds.filter((id) => id !== change.id);
        if (nextSelection.primary?.kind === 'edge' && nextSelection.primary.id === change.id) {
          nextSelection.primary = null;
        }
      }
    }
    if (nextSelection) {
      ensureSelectionPrimary(nextSelection);
      if (!selectionEquals(state.selection, nextSelection)) state.setSelection(nextSelection);
    }
  }, []);

  const handleNodeDragStart = useCallback<NonNullable<ReactFlowProps['onNodeDragStart']>>((_event, node, draggedNodes) => {
    const state = useFlowStore.getState();
    state.beginTransaction();
    dragSnapshot.current = buildDragSnapshot(state, node, draggedNodes);
    dragStartPosition.current = { id: node.id, position: { ...node.position } };
  }, []);

  const handleNodeDrag = useCallback<NonNullable<ReactFlowProps['onNodeDrag']>>((_event, node) => {
    const snapshot = dragSnapshot.current;
    const start = dragStartPosition.current;
    if (!snapshot || !start || start.id !== node.id) return;
    const dx = node.position.x - start.position.x;
    const dy = node.position.y - start.position.y;
    const state = useFlowStore.getState();
    state.moveItemsSilent(movedSnapshot(snapshot, dx, dy));

    const hasGroupInDrag = [...snapshot.values()].some((entry) => entry.kind === 'group');
    if (hasGroupInDrag) {
      setDropTargetGroupId(null);
      return;
    }

    const activeKind = flowNodeKind(node);
    const activeEntry = snapshot.get(itemKey(activeKind, node.id))
      ?? [...snapshot.values()].find((entry) => entry.kind !== 'group');
    if (!activeEntry || activeEntry.kind === 'group') {
      setDropTargetGroupId(null);
      return;
    }

    const center = computeDragEntryCenter(activeEntry, dx, dy, state, measuredByIdRef.current);
    const targetGroup = center ? findTargetGroupForPoint(center, state.groups) : null;
    setDropTargetGroupId(targetGroup?.id ?? null);
  }, []);

  const handleNodeDragStop = useCallback<NonNullable<ReactFlowProps['onNodeDragStop']>>((_event, node) => {
    const snapshot = dragSnapshot.current;
    const start = dragStartPosition.current;
    const state = useFlowStore.getState();
    let dx = 0;
    let dy = 0;
    if (snapshot && start && start.id === node.id) {
      dx = node.position.x - start.position.x;
      dy = node.position.y - start.position.y;
      state.moveItemsSilent(movedSnapshot(snapshot, dx, dy));
    }

    const hasGroupInDrag = snapshot
      ? [...snapshot.values()].some((entry) => entry.kind === 'group')
      : false;
    const moved = Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6;

    if (snapshot && !hasGroupInDrag && moved) {
      const latestState = useFlowStore.getState();
      const membershipUpdates: GroupMembershipUpdate[] = [];
      for (const entry of snapshot.values()) {
        if (entry.kind === 'group') continue;
        const center = computeDragEntryCenter(entry, dx, dy, latestState, measuredByIdRef.current);
        if (!center) continue;
        const targetGroup = findTargetGroupForPoint(center, latestState.groups);
        membershipUpdates.push({
          kind: entry.kind,
          id: entry.id,
          targetGroupId: targetGroup?.id ?? null,
        });
      }
      if (membershipUpdates.length > 0) {
        latestState.commitDropWithGroupMembership(membershipUpdates);
      } else {
        latestState.commitTransaction();
      }
    } else {
      useFlowStore.getState().commitTransaction();
    }

    setDropTargetGroupId(null);
    dragSnapshot.current = null;
    dragStartPosition.current = null;
  }, []);

  const cancelDrag = useCallback(() => {
    const hadSnapshot = Boolean(dragSnapshot.current);
    setDropTargetGroupId(null);
    dragSnapshot.current = null;
    dragStartPosition.current = null;
    if (hadSnapshot) useFlowStore.getState().cancelTransaction();
  }, []);

  useEffect(() => () => {
    if (dragSnapshot.current || dragStartPosition.current) {
      dragSnapshot.current = null;
      dragStartPosition.current = null;
      useFlowStore.getState().cancelTransaction();
    }
  }, []);

  const handleConnect = useCallback((connection: Connection) => {
    const state = useFlowStore.getState();
    const source = state.nodes.find((node) => node.id === connection.source);
    const target = state.nodes.find((node) => node.id === connection.target);
    if (!source || !target) {
      onNotice('连线端点不存在', 'error');
      return;
    }
    if (source.id === target.id) {
      onNotice('节点不能连接到自身', 'error');
      return;
    }

    const duplicate = state.edges.some((edge) => edge.source === connection.source
      && edge.target === connection.target
      && (edge.sourceHandle ?? null) === (connection.sourceHandle ?? null)
      && (edge.targetHandle ?? null) === (connection.targetHandle ?? null));
    if (duplicate) {
      onNotice('这条连线已经存在', 'info');
      return;
    }

    const edge: CoreEdge = {
      id: createId('edge').replace('edge-', 'edge_'),
      source: connection.source,
      target: connection.target,
      sourceHandle: connection.sourceHandle,
      targetHandle: connection.targetHandle,
      type: 'core.annotated',
    };

    let validationError: string | null = null;
    for (const extension of extensionRegistry.getEnabled()) {
      for (const validator of extension.edgeValidators ?? []) {
        const error = validator({
          edge,
          source,
          target,
          nodes: state.nodes,
          edges: state.edges,
          extensionData: state.extensionData,
        });
        if (error) {
          validationError = error;
          break;
        }
      }
      if (validationError) break;
    }

    if (!validationError) {
      const cycle = detectCycle(state.nodes, [...state.edges, edge]);
      if (cycle) validationError = `连线会形成循环依赖：${cycle.join(' → ')}`;
    }

    if (validationError) {
      onNotice(validationError, 'error');
      return;
    }

    state.addEdge(edge);
  }, [onNotice]);

  const handleDrop = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault();
    const raw = event.dataTransfer.getData(PALETTE_DRAG_MIME) || event.dataTransfer.getData('application/reactflow');
    if (!raw) return;

    try {
      const item = JSON.parse(raw) as PaletteItem;
      if (!item || !['node', 'sticky', 'group', 'custom-template'].includes(item.kind)) return;
      if (item.kind === 'node' && !nodeRegistry.get(item.type)) throw new Error(`未注册的节点类型：${item.type}`);
      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      createPaletteItem(item, position);
    } catch (error) {
      onNotice(error instanceof Error ? error.message : '无法创建拖入的对象', 'error');
    }
  }, [onNotice, screenToFlowPosition]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dragSnapshot.current) {
        event.preventDefault();
        cancelDrag();
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tagName = target.tagName.toLowerCase();
        if (tagName === 'input' || tagName === 'textarea' || tagName === 'select' || target.isContentEditable) return;
      }

      const command = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (command && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) useFlowStore.getState().redo();
        else useFlowStore.getState().undo();
        return;
      }
      if (command && key === 'y') {
        event.preventDefault();
        useFlowStore.getState().redo();
        return;
      }
      if (command && key === 's') {
        event.preventDefault();
        onExport();
        return;
      }
      if (!command && (event.key === 'Delete' || event.key === 'Backspace')) {
        event.preventDefault();
        useFlowStore.getState().deleteSelection();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onExport, cancelDrag]);

  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tagName = target.tagName.toLowerCase();
        if (tagName === 'input' || tagName === 'textarea' || tagName === 'select' || target.isContentEditable) return;
      }

      const items = event.clipboardData?.items;
      if (!items || items.length === 0) return;

      const imageItem = Array.from(items).find((item) => item.kind === 'file' && item.type.startsWith('image/'));
      if (!imageItem) return;

      const state = useFlowStore.getState();
      const primaryId = state.selection.primary?.kind === 'node'
        ? state.selection.primary.id
        : state.selection.nodeIds.length === 1
          ? state.selection.nodeIds[0]
          : null;
      if (!primaryId) return;

      const selectedNode = state.nodes.find((candidate) => candidate.id === primaryId);
      if (!selectedNode || selectedNode.type !== 'core.card.image') return;

      const file = imageItem.getAsFile();
      if (!file) return;

      event.preventDefault();

      if (!/^image\/(png|jpeg|jpg|gif|webp|svg\+xml)$/i.test(file.type)) {
        onNotice('不支持的图片格式（仅支持 PNG/JPG/GIF/WebP/SVG）', 'error');
        return;
      }
      if (file.size > 2 * 1024 * 1024) {
        onNotice('粘贴图片大小不能超过 2MB', 'error');
        return;
      }

      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        if (!isSafeImageSrc(result)) {
          onNotice('图片数据安全校验失败', 'error');
          return;
        }
        const latest = useFlowStore.getState().nodes.find((candidate) => candidate.id === selectedNode.id);
        if (!latest) return;
        useFlowStore.getState().updateNodeData(selectedNode.id, {
          customProps: {
            ...(latest.data.customProps ?? {}),
            src: result,
          },
        });
        onNotice('已粘贴图片到节点', 'success');
      };
      reader.onerror = () => {
        onNotice('读取剪贴板图片失败', 'error');
      };
      reader.readAsDataURL(file);
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [onNotice]);

  const isEmpty = nodes.length === 0 && stickyNotes.length === 0 && groups.length === 0;
  const availablePresets = useMemo(
    () => extensionRegistry.list().flatMap((extension) => (extension.presets ?? []).map((preset) => ({
      extensionId: extension.id,
      extensionName: extension.name,
      preset,
    }))),
    [extensionRevision],
  );

  const handleLoadStarterPreset = useCallback((preset: ExtensionPreset) => {
    try {
      const result = useFlowStore.getState().importProject(preset.create());
      if (!result.ok) {
        onNotice(result.error, 'error');
        return;
      }
      onNotice(`已加载预设「${preset.name}」`, 'success');
    } catch (error) {
      onNotice(error instanceof Error ? error.message : '加载预设失败', 'error');
    }
  }, [onNotice]);

  const handleLoadCoreStarterPreset = useCallback((presetId: string) => {
    const preset = CORE_TECHNICAL_PRESETS.find((candidate) => candidate.id === presetId);
    if (!preset) return;
    try {
      const result = useFlowStore.getState().importProject(preset.create());
      if (!result.ok) {
        onNotice(result.error, 'error');
        return;
      }
      onNotice(`已加载技术图模板「${preset.name}」`, 'success');
    } catch (error) {
      onNotice(error instanceof Error ? error.message : '加载模板失败', 'error');
    }
  }, [onNotice]);

  const handleAddStarterNode = useCallback(() => {
    const preferDl = enabledExtensions.includes('deep-learning') && Boolean(nodeRegistry.get('dl.input'));
    const starterType = preferDl ? 'dl.input' : 'core.input';
    const def = nodeRegistry.get(starterType);
    const canvas = document.querySelector<HTMLElement>('.react-flow');
    const rect = canvas?.getBoundingClientRect();
    const screenPoint = rect
      ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    const flowPoint = screenToFlowPosition(screenPoint);
    createPaletteItem(
      {
        kind: 'node',
        type: starterType,
        label: def?.label ?? '输入',
        description: def?.description,
        group: def?.group,
      },
      { x: flowPoint.x - 95, y: flowPoint.y - 60 },
    );
  }, [enabledExtensions, screenToFlowPosition]);

  const handleImportStarterFile = useCallback(async (file: File | undefined) => {
    if (!file) return;
    try {
      const json = await file.text();
      const result = useFlowStore.getState().importProjectFromJson(json);
      if (!result.ok) {
        onNotice(result.error, 'error');
        return;
      }
      onNotice(`已导入 ${file.name}`, 'success');
    } catch (error) {
      onNotice(error instanceof Error ? error.message : '导入失败', 'error');
    } finally {
      if (importFileInputRef.current) importFileInputRef.current.value = '';
    }
  }, [onNotice]);

  // XYDrag skips the position update on the threshold-crossing event. Starting
  // on pointerdown keeps the full gesture delta, including a drag back to origin.
  return (
    <div
      className="relative h-full w-full bg-slate-100 dark:bg-slate-950"
      onDrop={handleDrop}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
      }}
    >
      <ReactFlow<FlowGraphNode, Edge>
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onInit={() => {
          setFlowReady(true);
          applyStoredViewport();
        }}
        onMoveEnd={handleMoveEnd}
        onNodeDragStart={handleNodeDragStart}
        onNodeDrag={handleNodeDrag}
        onNodeDragStop={handleNodeDragStop}
        onConnect={handleConnect}
        onPaneClick={() => useFlowStore.getState().clearSelection()}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        nodeDragThreshold={0}
        elevateNodesOnSelect={false}
        fitView={false}
        minZoom={0.2}
        maxZoom={2.5}
        selectionKeyCode="Shift"
        multiSelectionKeyCode={['Meta', 'Control']}
        deleteKeyCode={null}
        defaultEdgeOptions={{
          type: 'core.annotated',
          markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: '#94a3b8' },
        }}
        connectionLineStyle={{ stroke: '#6366f1', strokeWidth: 1.5 }}
        className="bg-slate-100 dark:bg-slate-950"
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={18}
          size={1}
          color={theme === 'dark' ? '#334155' : '#cbd5e1'}
        />

        <Panel position="bottom-left" className="!m-3">
          <div
            className="flex items-center gap-0.5 rounded-full border border-slate-200/90 bg-white/90 px-1.5 py-1 text-[11px] font-medium text-slate-700 shadow-md backdrop-blur-sm dark:border-slate-700/90 dark:bg-slate-900/90 dark:text-slate-200"
            data-testid="canvas-zoom-capsule"
          >
            <button
              type="button"
              onClick={() => void zoomOut({ duration: 150 })}
              className="flex h-6 w-6 items-center justify-center rounded-full text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
              aria-label="缩小"
              title="缩小"
            >
              <Minus size={13} />
            </button>
            <button
              type="button"
              onClick={() => void zoomTo(1, { duration: 150 })}
              className="min-w-[46px] rounded-full px-1.5 py-0.5 text-center text-[11px] font-semibold tabular-nums text-slate-700 transition-colors hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
              aria-label="重置缩放为 100%"
              title="点击重置缩放为 100%"
            >
              {Math.round((Number.isFinite(liveZoom) && liveZoom > 0 ? liveZoom : 1) * 100)}%
            </button>
            <button
              type="button"
              onClick={() => void zoomIn({ duration: 150 })}
              className="flex h-6 w-6 items-center justify-center rounded-full text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
              aria-label="放大"
              title="放大"
            >
              <Plus size={13} />
            </button>
            <div className="mx-0.5 h-3.5 w-px bg-slate-200 dark:bg-slate-700" />
            <button
              type="button"
              onClick={() => void fitView({ padding: 0.18, duration: 220 })}
              className="flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
              aria-label="适应视图"
              title="适应视图"
            >
              <Maximize2 size={12} />
              <span>适应视图</span>
            </button>
          </div>
        </Panel>

        {!isEmpty ? (
          <MiniMap
            pannable
            zoomable
            nodeStrokeWidth={2}
            style={{ width: 156, height: 108 }}
            nodeColor={(rfNode) => {
              if (rfNode.type === 'core.group') return theme === 'dark' ? '#334155' : '#cbd5e1';
              if (rfNode.type === 'core.sticky') return theme === 'dark' ? '#ca8a04' : '#fcd34d';
              const storeNode = useFlowStore.getState().nodes.find((candidate) => candidate.id === rfNode.id);
              const accent = storeNode ? nodeRegistry.get(storeNode.type)?.accentColor : undefined;
              return accent ?? (theme === 'dark' ? '#818cf8' : '#6366f1');
            }}
            maskColor={theme === 'dark' ? 'rgba(15,23,42,0.72)' : 'rgba(241,245,249,0.72)'}
            className="!rounded-xl !border !border-slate-200/80 !bg-white/80 !shadow-md backdrop-blur-sm dark:!border-slate-700/80 dark:!bg-slate-900/80"
          />
        ) : null}
      </ReactFlow>

      {isEmpty ? (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6">
          <div
            className="pointer-events-auto w-full max-w-md rounded-2xl border border-slate-200/90 bg-white/95 p-5 shadow-xl backdrop-blur-md dark:border-slate-700/90 dark:bg-slate-900/95"
            data-testid="empty-canvas-onboarding"
          >
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
                <Sparkles size={18} />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">开始编排你的节点图</h3>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  选择快速入口立即体验，或从左侧节点库拖入组件。
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-2.5">
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-700 dark:bg-slate-800/60">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                  <Sparkles size={13} />
                  <span>技术图模板</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {CORE_TECHNICAL_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleLoadCoreStarterPreset(preset.id)}
                      title={preset.description}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 shadow-sm transition-colors hover:bg-indigo-600 hover:text-white dark:border-slate-600 dark:bg-slate-700 dark:text-slate-200 dark:hover:bg-indigo-600 dark:hover:text-white"
                    >
                      {preset.name}
                    </button>
                  ))}
                </div>
              </div>
              {availablePresets.length > 0 ? (
                <div className="rounded-xl border border-indigo-100 bg-indigo-50/50 p-3 dark:border-indigo-900/60 dark:bg-indigo-950/30">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                    <Sparkles size={13} />
                    <span>一键加载预设模板</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {availablePresets.map(({ extensionId, preset }) => (
                      <button
                        key={`${extensionId}:${preset.id}`}
                        type="button"
                        onClick={() => handleLoadStarterPreset(preset)}
                        className="rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-indigo-700 shadow-sm transition-colors hover:bg-indigo-600 hover:text-white dark:border-indigo-700 dark:bg-slate-800 dark:text-indigo-200 dark:hover:bg-indigo-600 dark:hover:text-white"
                      >
                        {preset.name}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleAddStarterNode}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-medium text-slate-700 shadow-sm transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-indigo-500 dark:hover:bg-slate-700"
                >
                  <Plus size={14} />
                  <span>添加第一个节点</span>
                </button>
                <button
                  type="button"
                  onClick={() => importFileInputRef.current?.click()}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-medium text-slate-700 shadow-sm transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-indigo-500 dark:hover:bg-slate-700"
                >
                  <Upload size={14} />
                  <span>导入 .flow.json</span>
                </button>
              </div>
              <input
                ref={importFileInputRef}
                type="file"
                accept=".json,.flow.json,application/json"
                className="hidden"
                onChange={(event) => void handleImportStarterFile(event.target.files?.[0])}
              />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
