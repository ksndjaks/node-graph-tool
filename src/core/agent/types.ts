import type {
  GroupFrameAnnotation,
  ItemNoteAnnotation,
  ItemNotes,
  StickyNoteAnnotation,
} from '../types/annotations';
import type { GraphEvaluationResult } from '../types/extension';
import type {
  CoreEdge,
  CoreNode,
  EdgeArrowStyle,
  EdgePathStyle,
  FlowPort,
  Point,
  PortSide,
  Viewport,
} from '../types/graph';
import type { CodeWorkspace, FlowProjectFile, ProjectMetadata } from '../types/project';
import type { AlignMode, AutoLayoutOptions, BatchErrorCode } from '../types/store';

export type AgentErrorCode =
  | BatchErrorCode
  | 'UNAUTHORIZED'
  | 'FORBIDDEN_ORIGIN'
  | 'METHOD_NOT_ALLOWED'
  | 'INVALID_PAYLOAD'
  | 'NO_READY_SESSION'
  | 'AMBIGUOUS_SESSION'
  | 'SESSION_NOT_FOUND'
  | 'VIEWPORT_3D_UNAVAILABLE'
  | 'EXECUTION_TIMEOUT'
  | 'EXTENSION_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export interface AgentNoteInput {
  content: string;
  author?: string;
  exportAsCodeComment?: boolean;
}

export type AgentOperation =
  | { op: 'setMetadata'; patch: Partial<Omit<ProjectMetadata, 'id' | 'createdAt'>> }
  | { op: 'addNode'; node: Partial<CoreNode> & { type: string; position: Point } }
  | { op: 'updateNode'; id: string; patch: Partial<Omit<CoreNode, 'id'>> }
  | { op: 'updateNodeData'; id: string; patch: Partial<CoreNode['data']> }
  | { op: 'removeNodes'; ids: string[] }
  | { op: 'addEdge'; edge: Partial<CoreEdge> & { source: string; target: string } }
  | { op: 'updateEdge'; id: string; patch: Partial<Omit<CoreEdge, 'id'>> }
  | { op: 'removeEdges'; ids: string[] }
  | { op: 'addSticky'; sticky: Partial<StickyNoteAnnotation> & { x: number; y: number; content: string } }
  | { op: 'updateSticky'; id: string; patch: Partial<Omit<StickyNoteAnnotation, 'id'>> }
  | { op: 'removeStickies'; ids: string[] }
  | { op: 'addGroup'; group: Partial<GroupFrameAnnotation> & { x: number; y: number } }
  | { op: 'updateGroup'; id: string; patch: Partial<Omit<GroupFrameAnnotation, 'id'>> }
  | { op: 'removeGroups'; ids: string[] }
  | { op: 'setItemNote'; itemId: string; note: ItemNoteAnnotation | null }
  | { op: 'setItemGroupMembership'; kind: 'node' | 'sticky'; itemId: string; targetGroupId: string | null }
  | { op: 'setItemRotation'; kind: 'node' | 'sticky'; id: string; rotation: number }
  | { op: 'setNodePortPosition'; nodeId: string; kind: 'input' | 'output'; portId: string; position: PortSide; offset?: number }
  | { op: 'alignItems'; ids: string[]; mode: AlignMode }
  | { op: 'distributeItems'; ids: string[]; axis: 'x' | 'y' }
  | { op: 'matchSize'; ids: string[]; dimension: 'width' | 'height' }
  | { op: 'autoLayout'; options?: AutoLayoutOptions }
  | { op: 'toggleExtension'; id: string; enabled?: boolean };

export interface DiagramNodeSpec {
  id?: string;
  type: string;
  title?: string;
  position?: Point;
  width?: number;
  height?: number;
  rotation?: number;
  customProps?: Record<string, unknown>;
  inputs?: FlowPort[];
  outputs?: FlowPort[];
  style?: Record<string, string | number>;
  note?: string | AgentNoteInput;
}

export interface DiagramEdgeSpec {
  id?: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  label?: string;
  pathStyle?: EdgePathStyle;
  arrowStyle?: EdgeArrowStyle;
  dashed?: boolean;
  strokeColor?: string;
  strokeWidth?: number;
  animated?: boolean;
  style?: Record<string, string | number>;
  note?: string | AgentNoteInput;
}

export interface DiagramStickySpec {
  id?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  content: string;
  color?: string;
  rotation?: number;
  author?: string;
}

export interface DiagramGroupSpec {
  id?: string;
  title: string;
  description?: string;
  color?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  collapsed?: boolean;
  memberNodeIds?: string[];
  memberStickyIds?: string[];
  note?: string | AgentNoteInput;
}

export interface DiagramSpec {
  name?: string;
  description?: string;
  replaceExisting?: boolean;
  enabledExtensions?: string[];
  autoLayout?: boolean | AutoLayoutOptions;
  nodes: DiagramNodeSpec[];
  edges?: DiagramEdgeSpec[];
  stickyNotes?: DiagramStickySpec[];
  groups?: DiagramGroupSpec[];
}

export type AgentActionResult<T> =
  | ({ ok: true; documentRevision: number } & T)
  | { ok: false; code: AgentErrorCode; error: string; documentRevision?: number };

export interface AgentCapabilitiesResult {
  ok: true;
  documentRevision: number;
  nodeTypes: Array<{
    type: string;
    label: string;
    group?: string;
    description?: string;
    defaultSize?: { width: number; height: number };
    accentColor?: string;
    iconKey?: string;
    defaultCustomProps?: Record<string, unknown>;
    inputs?: FlowPort[];
    outputs?: FlowPort[];
    supportsDynamicPorts?: boolean;
  }>;
  extensions: Array<{
    id: string;
    name: string;
    version?: string;
    enabled: boolean;
    presets: Array<{ id: string; name: string; description?: string }>;
    capabilities?: Record<string, unknown>;
  }>;
  formats: {
    export: Array<'flow-json' | 'svg' | 'png-2d' | 'png-3d' | 'code'>;
    edgePathStyles: EdgePathStyle[];
    edgeArrowStyles: EdgeArrowStyle[];
    portSides: PortSide[];
    alignModes: AlignMode[];
  };
}

export interface AgentGraphSummaryResult {
  ok: true;
  documentRevision: number;
  metadata: ProjectMetadata;
  viewport: Viewport;
  counts: {
    nodes: number;
    edges: number;
    stickyNotes: number;
    groups: number;
    itemNotes: number;
  };
  nodes: CoreNode[];
  edges: CoreEdge[];
  stickyNotes: StickyNoteAnnotation[];
  groups: GroupFrameAnnotation[];
  itemNotes: ItemNotes;
  evaluation?: GraphEvaluationResult;
  codeWorkspace?: CodeWorkspace;
}

export interface CapturePreviewPngOptions {
  target: 'canvas2d' | 'viewport3d';
  width?: number;
  height?: number;
  scale?: number;
}

export interface NodeGraphAgentApi {
  getCapabilities: () => AgentCapabilitiesResult;
  getGraphSummary: () => AgentGraphSummaryResult;
  buildDiagram: (
    spec: DiagramSpec,
    options?: { expectedRevision?: number },
  ) => AgentActionResult<{ createdNodeIds: string[]; createdEdgeIds: string[]; project: FlowProjectFile }>;
  applyOperations: (
    operations: AgentOperation[],
    options?: { expectedRevision?: number },
  ) => AgentActionResult<{ appliedCount: number; project: FlowProjectFile }>;
  loadPreset: (presetId: string) => AgentActionResult<{ presetId: string; project: FlowProjectFile }>;
  importProject: (project: FlowProjectFile | string) => AgentActionResult<{ project: FlowProjectFile }>;
  exportFlowJson: () => { ok: true; documentRevision: number; project: FlowProjectFile; json: string };
  exportSvg: () => { ok: true; documentRevision: number; svg: string };
  exportCode: () => Promise<
    | { ok: true; documentRevision: number; extensionId: string; code: string; language: string; syncMode?: string }
    | { ok: false; code: AgentErrorCode; error: string; documentRevision: number }
  >;
  capturePreviewPng: (options: CapturePreviewPngOptions) => Promise<
    | { ok: true; documentRevision: number; target: 'canvas2d' | 'viewport3d'; dataUrl: string; mimeType: 'image/png' }
    | { ok: false; code: AgentErrorCode; error: string; documentRevision: number }
  >;
}
