export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export type PortSide = 'left' | 'right' | 'top' | 'bottom';

export type EdgePathStyle = 'bezier' | 'straight' | 'step' | 'smoothstep';

export type EdgeArrowStyle = 'end' | 'none' | 'start' | 'both';

export interface FlowPort {
  id: string;
  label?: string;
  dataType?: string;
  required?: boolean;
  position?: PortSide;
  offset?: number;
}

export interface CoreNodeData {
  title: string;
  description?: string;
  customProps: Record<string, unknown>;
  /** Dynamic ports are persisted with the node and never derived from DOM state. */
  inputs?: FlowPort[];
  outputs?: FlowPort[];
  [key: string]: unknown;
}

/** All node coordinates are absolute world coordinates. React Flow parentId is intentionally absent. */
export interface CoreNode {
  id: string;
  type: string;
  position: Point;
  data: CoreNodeData;
  width?: number;
  height?: number;
  rotation?: number;
  selected?: boolean;
  dragging?: boolean;
  style?: Record<string, string | number>;
  [key: string]: unknown;
}

export interface CoreEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  type?: string;
  pathStyle?: EdgePathStyle;
  arrowStyle?: EdgeArrowStyle;
  dashed?: boolean;
  strokeColor?: string;
  strokeWidth?: number;
  label?: string;
  animated?: boolean;
  selected?: boolean;
  style?: Record<string, string | number>;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

export type SelectableItemKind = 'node' | 'edge' | 'sticky' | 'group';

export interface SelectionState {
  primary: { kind: SelectableItemKind; id: string } | null;
  nodeIds: string[];
  edgeIds: string[];
  stickyIds: string[];
  groupIds: string[];
}

export const EMPTY_SELECTION: SelectionState = {
  primary: null,
  nodeIds: [],
  edgeIds: [],
  stickyIds: [],
  groupIds: [],
};
