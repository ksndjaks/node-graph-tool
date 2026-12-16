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
  Size,
  Viewport,
} from '../types/graph';
import type { CodeWorkspace, FlowProjectFile, ProjectMetadata } from '../types/project';
import type { AlignMode, AutoLayoutOptions, BatchErrorCode } from '../types/store';
import type { AutoFixLayoutOptions, AutoFixLayoutPlan } from './autoFixLayout';
import type { LayoutLintIssue, LayoutLintOptions, LayoutLintReport } from './layoutLinter';
import type { LayoutQualityScore, LayoutScoreOptions, LayoutScoreProfile } from './layoutScore';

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
  | {
      ok: false;
      code: AgentErrorCode;
      error: string;
      documentRevision?: number;
      /** Index of the batch operation that failed; omitted when the batch as a whole failed validation. */
      failedIndex?: number;
    };

/** Options for `loadPreset`: both core templates and extension presets are accepted. */
export interface AgentLoadPresetOptions {
  /** Reject the load when the document moved on since the caller last looked. */
  expectedRevision?: number;
}

/** Options for `autoFixLayout`; `dryRun` defaults to `true` at the MCP layer. */
export interface AgentAutoFixOptions extends AutoFixLayoutOptions {
  dryRun?: boolean;
  expectedRevision?: number;
}

/**
 * Auto-fix outcome. `plan` is the full preview (scores, lints, operations, skipped
 * reasons); `project` is only present when the change was actually committed.
 */
export interface AgentAutoFixResult {
  dryRun: boolean;
  changed: boolean;
  applied: boolean;
  plan: AutoFixLayoutPlan;
  project?: FlowProjectFile;
}

export interface AgentMutationOptions {
  expectedRevision?: number;
  /**
   * Runs the layout linter over the resulting document and attaches
   * `layoutWarnings` / `layoutLint`. Off by default so plain writes stay cheap.
   */
  includeLayoutWarnings?: boolean;
}

export interface AgentLayoutWarningPayload {
  /** Flat issue list, only present when `includeLayoutWarnings: true`. */
  layoutWarnings?: LayoutLintIssue[];
  /** Full lint report, only present when `includeLayoutWarnings: true`. */
  layoutLint?: LayoutLintReport;
}

export interface AgentLayoutLintResult {
  ok: true;
  documentRevision: number;
  report: LayoutLintReport;
}

/** Core technical template as advertised by `get_capabilities`. */
export interface AgentCorePresetSummary {
  id: string;
  name: string;
  description?: string;
  category?: string;
  recommendedProfile?: LayoutScoreProfile;
}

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
  /**
   * Core technical templates, kept separate from extension presets so an agent can
   * discover a template and build straight from it (`build_diagram({ presetId })`).
   * Empty when the query is filtered to one extension.
   */
  corePresets: AgentCorePresetSummary[];
  formats: {
    export: Array<'flow-json' | 'svg' | 'png-2d' | 'png-3d' | 'code'>;
    edgePathStyles: EdgePathStyle[];
    edgeArrowStyles: EdgeArrowStyle[];
    portSides: PortSide[];
    alignModes: AlignMode[];
  };
}

/** Filters shared by every capability query. */
export interface AgentCapabilitiesFilterOptions {
  /** Restrict node types to this registry group. */
  group?: string;
  /** Restrict node types and presets to this extension id. */
  extension?: string;
}

export interface AgentCompactCapabilitiesOptions extends AgentCapabilitiesFilterOptions {
  detail: 'compact';
}

export interface AgentFullCapabilitiesOptions extends AgentCapabilitiesFilterOptions {
  detail?: 'full';
}

export type AgentCapabilitiesOptions = AgentCompactCapabilitiesOptions | AgentFullCapabilitiesOptions;

/**
 * Token-lean node type descriptor. Ports are encoded as `id` strings with a `@side`
 * suffix only when they sit on a non-default side (inputs default to `left`, outputs to
 * `right`), e.g. `"in"`, `"aux@top"`.
 */
export interface AgentCompactNodeTypeCapability {
  type: string;
  label: string;
  group?: string;
  inputs?: string[];
  outputs?: string[];
}

export interface AgentCompactExtensionCapability {
  id: string;
  enabled: boolean;
  presets: string[];
}

/** Compact inventory: no descriptions, default sizes, icons or format tables. */
export interface AgentCompactCapabilitiesResult {
  ok: true;
  documentRevision: number;
  detail: 'compact';
  nodeTypes: AgentCompactNodeTypeCapability[];
  extensions: AgentCompactExtensionCapability[];
  /** Core technical template ids only. */
  corePresets: string[];
}

export interface AgentGraphCounts {
  nodes: number;
  edges: number;
  stickyNotes: number;
  groups: number;
  itemNotes: number;
}

export interface AgentGraphSummaryFilterOptions {
  /**
   * When set, `nodes` is narrowed to these ids and `edges` to the edges incident to
   * them. `counts` always describes the whole document.
   */
  nodeIds?: string[];
}

export interface AgentCompactGraphSummaryOptions extends AgentGraphSummaryFilterOptions {
  detail: 'compact';
}

export interface AgentNormalGraphSummaryOptions extends AgentGraphSummaryFilterOptions {
  detail: 'normal';
}

export interface AgentFullGraphSummaryOptions extends AgentGraphSummaryFilterOptions {
  detail?: 'full';
}

export type AgentGraphSummaryOptions =
  | AgentCompactGraphSummaryOptions
  | AgentNormalGraphSummaryOptions
  | AgentFullGraphSummaryOptions;

export interface AgentGraphBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface AgentCompactGraphNode {
  id: string;
  type: string;
  title: string;
  bbox: AgentGraphBBox;
  rotation: number;
}

export interface AgentCompactGraphEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle: string | null;
  targetHandle: string | null;
  label?: string;
}

export interface AgentCompactGraphSticky {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  /** First characters only: compact summaries never inline a whole note. */
  preview: string;
}

export interface AgentCompactGraphGroup {
  id: string;
  title: string;
  collapsed: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  memberNodeIds: string[];
  memberStickyIds: string[];
}

/** Orientation-only document summary: ids, geometry and topology, never payloads. */
export interface AgentCompactGraphSummaryResult {
  ok: true;
  documentRevision: number;
  detail: 'compact';
  metadata: Pick<ProjectMetadata, 'id' | 'name' | 'description'>;
  counts: AgentGraphCounts;
  nodes: AgentCompactGraphNode[];
  edges: AgentCompactGraphEdge[];
  stickyNotes: AgentCompactGraphSticky[];
  groups: AgentCompactGraphGroup[];
  itemNoteIds: string[];
}

export interface AgentNoteSummary {
  author?: string;
  exportAsCodeComment?: boolean;
  length: number;
  preview: string;
}

export interface AgentNormalPort {
  id: string;
  label?: string;
  position?: PortSide;
}

export interface AgentNormalGraphNode {
  id: string;
  type: string;
  title: string;
  position: Point;
  size: Size;
  rotation: number;
  bbox: AgentGraphBBox;
  inputs: AgentNormalPort[];
  outputs: AgentNormalPort[];
  /** Base64 payloads collapse to a placeholder and long text is truncated. */
  customProps: Record<string, unknown>;
  note?: AgentNoteSummary;
}

export interface AgentNormalGraphEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle: string | null;
  targetHandle: string | null;
  label?: string;
  pathStyle?: EdgePathStyle;
  arrowStyle?: EdgeArrowStyle;
  dashed?: boolean;
  strokeColor?: string;
  strokeWidth?: number;
  note?: AgentNoteSummary;
}

export interface AgentNormalGraphSticky {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  rotation: number;
  author?: string;
  content: string;
  contentLength: number;
  truncated: boolean;
}

export interface AgentNormalGraphGroup {
  id: string;
  title: string;
  description?: string;
  color: string;
  collapsed: boolean;
  memberNodeIds: string[];
  memberStickyIds: string[];
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AgentEvaluationErrorSummary {
  code: string;
  message: string;
  nodeId?: string;
  edgeId?: string;
  extensionId?: string;
}

/** Structural summary with ports, sanitized custom props and an error digest. */
export interface AgentNormalGraphSummaryResult {
  ok: true;
  documentRevision: number;
  detail: 'normal';
  metadata: ProjectMetadata;
  viewport: Viewport;
  counts: AgentGraphCounts;
  nodes: AgentNormalGraphNode[];
  edges: AgentNormalGraphEdge[];
  stickyNotes: AgentNormalGraphSticky[];
  groups: AgentNormalGraphGroup[];
  itemNotes: Record<string, AgentNoteSummary>;
  evaluationErrors: AgentEvaluationErrorSummary[];
  evaluationMetrics?: Record<string, number | string>;
}

export interface AgentGraphSummaryResult {
  ok: true;
  documentRevision: number;
  metadata: ProjectMetadata;
  viewport: Viewport;
  counts: AgentGraphCounts;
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
  getCapabilities(): AgentCapabilitiesResult;
  getCapabilities(options: AgentCompactCapabilitiesOptions): AgentCompactCapabilitiesResult;
  getCapabilities(options?: AgentFullCapabilitiesOptions): AgentCapabilitiesResult;
  getGraphSummary(): AgentGraphSummaryResult;
  getGraphSummary(options: AgentCompactGraphSummaryOptions): AgentCompactGraphSummaryResult;
  getGraphSummary(options: AgentNormalGraphSummaryOptions): AgentNormalGraphSummaryResult;
  getGraphSummary(options?: AgentFullGraphSummaryOptions): AgentGraphSummaryResult;
  /** Pure layout diagnostics for the current document; never mutates the project. */
  lintLayout(options?: LayoutLintOptions): AgentLayoutLintResult;
  /** Deterministic drawing-quality score; never mutates the project. */
  scoreLayout(options?: LayoutScoreOptions): AgentActionResult<{ score: LayoutQualityScore }>;
  /** Plans (and optionally applies) layout repairs; `dryRun` leaves the document untouched. */
  autoFixLayout(options?: AgentAutoFixOptions): AgentActionResult<AgentAutoFixResult>;
  buildDiagram: (
    spec: DiagramSpec,
    options?: AgentMutationOptions,
  ) => AgentActionResult<{ createdNodeIds: string[]; createdEdgeIds: string[]; project: FlowProjectFile } & AgentLayoutWarningPayload>;
  applyOperations: (
    operations: AgentOperation[],
    options?: AgentMutationOptions,
  ) => AgentActionResult<{ appliedCount: number; project: FlowProjectFile } & AgentLayoutWarningPayload>;
  loadPreset: (
    presetId: string,
    options?: AgentLoadPresetOptions,
  ) => AgentActionResult<{ presetId: string; project: FlowProjectFile; source: 'core' | 'extension' }>;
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
