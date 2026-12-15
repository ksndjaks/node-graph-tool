import type { ReactNode } from 'react';
import type { ItemNotes } from './annotations';
import type { CoreEdge, CoreNode, CoreNodeData, FlowPort, Size } from './graph';
import type { CodeWorkspace, FlowProjectFile } from './project';

export interface NodeTypeDefinition {
  type: string;
  label: string;
  description?: string;
  group?: string;
  accentColor?: string;
  iconKey?: string;
  defaultSize?: Size;
  defaultData?: Partial<Omit<CoreNodeData, 'customProps'>> & {
    customProps?: Record<string, unknown>;
  };
  inputs?: FlowPort[];
  outputs?: FlowPort[];
  supportsDynamicPorts?: boolean;
}

export interface GraphEvaluationError {
  code: string;
  message: string;
  extensionId?: string;
  nodeId?: string;
  edgeId?: string;
  details?: Record<string, unknown>;
}

export interface GraphEvaluationResult {
  values?: Record<string, unknown>;
  nodeResults?: Record<string, unknown>;
  edgeResults?: Record<string, unknown>;
  metrics?: Record<string, number | string>;
  errors?: GraphEvaluationError[];
}

export interface GraphEvaluationContext {
  nodes: CoreNode[];
  edges: CoreEdge[];
  extensionData: Record<string, unknown>;
  previous?: GraphEvaluationResult;
}

export type GraphEvaluator = (
  context: GraphEvaluationContext,
) => GraphEvaluationResult | void | Promise<GraphEvaluationResult | void>;

export type EdgeValidator = (context: {
  edge: CoreEdge;
  source: CoreNode | undefined;
  target: CoreNode | undefined;
  nodes: CoreNode[];
  edges: CoreEdge[];
  extensionData: Record<string, unknown>;
}) => string | null;

export interface NodeBadgeContext {
  node: CoreNode;
  evaluation?: GraphEvaluationResult;
  extensionData: Record<string, unknown>;
}

export interface EdgeLabelContext {
  edge: CoreEdge;
  evaluation?: GraphEvaluationResult;
  extensionData: Record<string, unknown>;
}

export interface ExtensionRenderContext {
  node?: CoreNode;
  edge?: CoreEdge;
  evaluation?: GraphEvaluationResult;
  extensionData: Record<string, unknown>;
}

export interface ExtensionPanelDefinition {
  id: string;
  title: string;
  position?: 'left' | 'right' | 'bottom';
  order?: number;
  render: (context: ExtensionRenderContext) => ReactNode;
}

export interface ExtensionStatusItem {
  id: string;
  label: string | ((context: ExtensionRenderContext) => ReactNode);
  order?: number;
}

export interface ExtensionPreset {
  id: string;
  name: string;
  description?: string;
  create: () => FlowProjectFile;
}

export interface ExtensionAgentCodeExportContext {
  nodes: CoreNode[];
  edges: CoreEdge[];
  itemNotes: ItemNotes;
  evaluation?: GraphEvaluationResult;
  codeWorkspace?: CodeWorkspace;
}

export interface ExtensionAgentCodeExportResult {
  ok: boolean;
  code: string;
  language: string;
  syncMode?: string;
  error?: string;
}

export interface ExtensionAgentCapabilities {
  exportCode?: (ctx: ExtensionAgentCodeExportContext) => ExtensionAgentCodeExportResult;
  capturePreviewPng?: () => Promise<string | null> | string | null;
  describeCapabilities?: () => Record<string, unknown>;
}

/** Extensions may contribute UI and evaluators, but core code never imports an extension module. */
export interface FlowExtension {
  id: string;
  name: string;
  version?: string;
  description?: string;
  nodeTypes?: NodeTypeDefinition[];
  edgeValidators?: EdgeValidator[];
  evaluateGraph?: GraphEvaluator;
  renderNodeBadge?: (context: NodeBadgeContext) => ReactNode;
  renderEdgeLabel?: (context: EdgeLabelContext) => ReactNode;
  inspectorPanels?: ExtensionPanelDefinition[];
  additionalPanels?: ExtensionPanelDefinition[];
  statusItems?: ExtensionStatusItem[];
  presets?: ExtensionPreset[];
  agentCapabilities?: ExtensionAgentCapabilities;
}
