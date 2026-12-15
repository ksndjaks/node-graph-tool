import type { CoreEdge, CoreNode } from '../types/graph';
import type { GroupFrameAnnotation, StickyNoteAnnotation } from '../types/annotations';
import type { FlowProjectFile } from '../types/project';
import type { DraftStorage } from '../types/store';

export const TEST_TIMESTAMP = '2024-01-01T00:00:00.000Z';

export function makeNode(id: string, x = 0, y = 0, overrides: Partial<CoreNode> = {}): CoreNode {
  return {
    id,
    type: 'core.process',
    position: { x, y },
    data: {
      title: id,
      customProps: {},
      inputs: [{ id: 'in', label: '输入' }],
      outputs: [{ id: 'out', label: '输出' }],
    },
    width: 180,
    height: 110,
    ...overrides,
  };
}

export function makeEdge(id: string, source: string, target: string, overrides: Partial<CoreEdge> = {}): CoreEdge {
  return {
    id,
    source,
    target,
    sourceHandle: 'out',
    targetHandle: 'in',
    type: 'core.annotated',
    ...overrides,
  };
}

export function makeSticky(
  id: string,
  x = 0,
  y = 0,
  overrides: Partial<StickyNoteAnnotation> = {},
): StickyNoteAnnotation {
  return {
    id,
    x,
    y,
    width: 180,
    height: 120,
    content: `# ${id}`,
    color: '#fef08a',
    createdAt: TEST_TIMESTAMP,
    updatedAt: TEST_TIMESTAMP,
    ...overrides,
  };
}

export function makeGroup(
  id: string,
  x = 0,
  y = 0,
  width = 600,
  height = 400,
  memberNodeIds: string[] = [],
  memberStickyIds: string[] = [],
  overrides: Partial<GroupFrameAnnotation> = {},
): GroupFrameAnnotation {
  return {
    id,
    x,
    y,
    width,
    height,
    title: id,
    color: '#bfdbfe',
    collapsed: false,
    memberNodeIds,
    memberStickyIds,
    createdAt: TEST_TIMESTAMP,
    updatedAt: TEST_TIMESTAMP,
    ...overrides,
  };
}

export function makeProject(overrides: Partial<FlowProjectFile> = {}): FlowProjectFile {
  return {
    schemaVersion: '1.0.0',
    metadata: {
      id: 'project_test',
      name: '测试项目',
      createdAt: TEST_TIMESTAMP,
      updatedAt: TEST_TIMESTAMP,
      enabledExtensions: [],
    },
    viewport: { x: 10, y: 20, zoom: 1.25 },
    graph: {
      nodes: [makeNode('node_a', 30, 40), makeNode('node_b', 260, 40)],
      edges: [makeEdge('edge_ab', 'node_a', 'node_b')],
    },
    annotations: {
      stickyNotes: [makeSticky('sticky_a', 30, 220)],
      groups: [makeGroup('group_a', 0, 0, 500, 380, ['node_a', 'node_b'], ['sticky_a'])],
      itemNotes: {
        node_a: {
          content: '节点批注',
          author: 'tester',
          updatedAt: TEST_TIMESTAMP,
          exportAsCodeComment: true,
        },
      },
    },
    extensionData: { demo: { enabled: true } },
    codeWorkspace: {
      syncMode: 'manual',
      manualCode: '# manual code',
      lastGeneratedCode: '# generated code',
    },
    ...overrides,
  };
}

export function createMemoryStorage(initial: Record<string, string> = {}): DraftStorage & {
  read: (key: string) => string | null;
} {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
    read: (key) => values.get(key) ?? null,
  };
}
