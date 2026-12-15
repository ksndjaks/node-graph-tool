import type { CoreEdge, CoreNode, Viewport } from './graph';
import type { GroupFrameAnnotation, ItemNotes, StickyNoteAnnotation } from './annotations';

export interface ProjectMetadata {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
  enabledExtensions: string[];
}

export interface CodeWorkspace {
  syncMode: 'auto' | 'manual';
  manualCode: string | null;
  lastGeneratedCode: string;
}

export interface FlowProjectFile {
  schemaVersion: '1.0.0';
  metadata: ProjectMetadata;
  viewport: Viewport;
  graph: {
    nodes: CoreNode[];
    edges: CoreEdge[];
  };
  annotations: {
    stickyNotes: StickyNoteAnnotation[];
    groups: GroupFrameAnnotation[];
    itemNotes: ItemNotes;
  };
  extensionData: Record<string, unknown>;
  codeWorkspace?: CodeWorkspace;
}
