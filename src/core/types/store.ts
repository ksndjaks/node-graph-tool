import type { ExtensionPipelineResult } from '../engine/pipeline';
import type { CoreEdge, CoreNode, PortSide, SelectableItemKind, SelectionState, Viewport } from './graph';
import type { GroupFrameAnnotation, ItemNoteAnnotation, ItemNotes, StickyNoteAnnotation } from './annotations';
import type { CodeWorkspace, FlowProjectFile, ProjectMetadata } from './project';
import type { FlowExtension } from './extension';

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type ItemPositionUpdate =
  | { kind: 'node'; id: string; position: { x: number; y: number } }
  | { kind: 'sticky'; id: string; position: { x: number; y: number } }
  | { kind: 'group'; id: string; position: { x: number; y: number } };

export type ItemDeltaUpdate =
  | { kind: 'node'; id: string; dx: number; dy: number }
  | { kind: 'sticky'; id: string; dx: number; dy: number }
  | { kind: 'group'; id: string; dx: number; dy: number };

export interface AutoLayoutOptions {
  direction?: 'TB' | 'BT' | 'LR' | 'RL';
  rankSep?: number;
  nodeSep?: number;
  marginX?: number;
  marginY?: number;
}

export interface FlowDocumentSnapshot {
  metadata: ProjectMetadata;
  nodes: CoreNode[];
  edges: CoreEdge[];
  stickyNotes: StickyNoteAnnotation[];
  groups: GroupFrameAnnotation[];
  itemNotes: ItemNotes;
  extensionData: Record<string, unknown>;
}

export interface TransactionState {
  baseSnapshot: FlowDocumentSnapshot;
}

export type ImportResult = { ok: true } | { ok: false; error: string };

export interface CreateGroupOptions {
  title?: string;
  description?: string;
  color?: string;
  nodeIds?: string[];
  stickyIds?: string[];
}

export interface FocusRequest {
  nodeId: string;
  revision: number;
}

export type BatchErrorCode = 'TRANSACTION_IN_PROGRESS' | 'REVISION_CONFLICT' | 'VALIDATION_ERROR';

export type AtomicBatchResult<T = void> =
  | { ok: true; documentRevision: number; value?: T }
  | { ok: false; code: BatchErrorCode; error: string };

export type AlignMode = 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom';

export interface GroupMembershipUpdate {
  kind: 'node' | 'sticky';
  id: string;
  targetGroupId: string | null;
}

export interface FlowState extends FlowDocumentSnapshot {
  viewport: Viewport;
  viewportRevision: number;
  documentRevision: number;
  extensionRevision: number;
  evaluation: ExtensionPipelineResult | undefined;
  selection: SelectionState;
  focusRequest: FocusRequest | null;
  codeWorkspace?: CodeWorkspace;
  undoStack: FlowDocumentSnapshot[];
  redoStack: FlowDocumentSnapshot[];
  transaction: TransactionState | null;
  setMetadata: (patch: Partial<Omit<ProjectMetadata, 'id' | 'createdAt'>>) => void;
  addNode: (node: CoreNode) => void;
  addNodes: (nodes: CoreNode[]) => void;
  updateNode: (id: string, patch: Partial<Omit<CoreNode, 'id'>>) => void;
  updateNodeData: (id: string, patch: Partial<CoreNode['data']>) => void;
  removeNodes: (ids: string[]) => void;
  addEdge: (edge: CoreEdge) => void;
  addEdges: (edges: CoreEdge[]) => void;
  updateEdge: (id: string, patch: Partial<Omit<CoreEdge, 'id'>>) => void;
  removeEdges: (ids: string[]) => void;
  addStickyNote: (stickyNote: StickyNoteAnnotation) => void;
  updateStickyNote: (id: string, patch: Partial<Omit<StickyNoteAnnotation, 'id'>>) => void;
  removeStickyNotes: (ids: string[]) => void;
  addGroup: (group: GroupFrameAnnotation) => void;
  updateGroup: (id: string, patch: Partial<Omit<GroupFrameAnnotation, 'id'>>) => void;
  removeGroups: (ids: string[]) => void;
  setItemNote: (itemId: string, note: ItemNoteAnnotation | null) => void;
  setSelection: (selection: SelectionState) => void;
  selectItem: (kind: SelectableItemKind, id: string, additive?: boolean) => void;
  clearSelection: () => void;
  setViewport: (viewport: Viewport) => void;
  restoreViewport: (viewport: Viewport) => void;
  importProject: (project: FlowProjectFile) => ImportResult;
  importProjectFromJson: (json: string) => ImportResult;
  exportProject: () => FlowProjectFile;
  newProject: () => void;
  restoreDraft: (storage?: DraftStorage) => ImportResult;
  saveDraft: (storage?: DraftStorage) => boolean;
  beginTransaction: () => void;
  commitTransaction: () => boolean;
  cancelTransaction: () => void;
  moveItemsSilent: (updates: ItemPositionUpdate[]) => void;
  applyDragDelta: (updates: ItemDeltaUpdate[]) => void;
  getGroupMemberIds: (groupId: string) => string[];
  getGroupMemberStickyIds: (groupId: string) => string[];
  getVisibleNodeIds: () => string[];
  getVisibleStickyIds: () => string[];
  createGroupFromSelection: (options?: CreateGroupOptions) => string | null;
  toggleGroupCollapse: (groupId: string) => void;
  applyAutoLayout: (options?: AutoLayoutOptions) => void;
  setExtensionData: (extensionId: string, data: unknown) => void;
  setEvaluation: (evaluation: ExtensionPipelineResult | undefined) => void;
  toggleExtension: (id: string, enabled?: boolean) => void;
  registerExtension: (extension: FlowExtension) => void;
  unregisterExtension: (id: string) => void;
  setCodeWorkspace: (codeWorkspace: CodeWorkspace | undefined) => void;
  requestFocusNode: (nodeId: string) => void;
  runAtomicBatch: <T = void>(
    executor: (draft: FlowDocumentSnapshot) => T,
    options?: { expectedRevision?: number },
  ) => AtomicBatchResult<T>;
  setItemGroupMembership: (kind: 'node' | 'sticky', itemId: string, targetGroupId: string | null) => void;
  commitDropWithGroupMembership: (updates: GroupMembershipUpdate[]) => void;
  setItemRotation: (kind: 'node' | 'sticky', id: string, rotation: number) => void;
  setNodePortPosition: (
    nodeId: string,
    kind: 'input' | 'output',
    portId: string,
    position: PortSide,
    offset?: number,
  ) => void;
  alignSelectedItems: (mode: AlignMode) => void;
  distributeSelectedItems: (axis: 'x' | 'y') => void;
  matchSelectedSize: (dimension: 'width' | 'height') => void;
  deleteSelection: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
}
