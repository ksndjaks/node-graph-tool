import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getRotatedAABB } from '../engine/geometry';
import type { ExtensionPipelineResult } from '../engine/pipeline';
import {
  CUSTOM_TEMPLATES_STORAGE_KEY,
  extensionRegistry,
  nodeRegistry,
  useCustomTemplateStore,
} from '../registry';
import type { FlowExtension } from '../types/extension';
import {
  AUTOSAVE_STORAGE_KEY,
  cancelPendingDraftSave,
  saveDraftNow,
  scheduleDraftSave,
} from '../store/persistence';
import { useFlowStore } from '../store/useFlowStore';
import {
  TEST_TIMESTAMP,
  createMemoryStorage,
  makeEdge,
  makeGroup,
  makeNode,
  makeSticky,
} from './helpers';

describe('useFlowStore', () => {
  beforeEach(() => {
    cancelPendingDraftSave();
    useFlowStore.getState().newProject();
  });

  afterEach(() => {
    cancelPendingDraftSave();
    useFlowStore.getState().unregisterExtension('test.extension');
    vi.useRealTimers();
  });

  it('deduplicates group/member drag deltas and commits one undo step', () => {
    const store = useFlowStore.getState();
    store.addNodes([makeNode('node_a', 10, 20), makeNode('node_b', 210, 20)]);
    store.addGroup(makeGroup('group_a', 0, 0, 500, 300, ['node_a', 'node_b']));
    const historyLength = useFlowStore.getState().undoStack.length;

    store.beginTransaction();
    store.applyDragDelta([
      { kind: 'group', id: 'group_a', dx: 30, dy: 40 },
      { kind: 'node', id: 'node_a', dx: 30, dy: 40 },
      { kind: 'node', id: 'node_a', dx: 30, dy: 40 },
    ]);
    expect(useFlowStore.getState().undoStack).toHaveLength(historyLength);
    expect(store.commitTransaction()).toBe(true);

    expect(useFlowStore.getState().nodes.find((node) => node.id === 'node_a')?.position)
      .toEqual({ x: 40, y: 60 });
    expect(useFlowStore.getState().nodes.find((node) => node.id === 'node_b')?.position)
      .toEqual({ x: 240, y: 60 });
    expect(useFlowStore.getState().groups[0]).toMatchObject({ x: 30, y: 40 });

    store.undo();
    expect(useFlowStore.getState().nodes.find((node) => node.id === 'node_a')?.position)
      .toEqual({ x: 10, y: 20 });
    expect(useFlowStore.getState().nodes.find((node) => node.id === 'node_b')?.position)
      .toEqual({ x: 210, y: 20 });
    expect(useFlowStore.getState().groups[0]).toMatchObject({ x: 0, y: 0 });

    store.redo();
    expect(useFlowStore.getState().nodes.find((node) => node.id === 'node_a')?.position)
      .toEqual({ x: 40, y: 60 });
  });

  it('deduplicates absolute position updates and lets explicit member positions win', () => {
    const store = useFlowStore.getState();
    store.addNodes([makeNode('node_a', 10, 20), makeNode('node_b', 210, 20)]);
    store.addGroup(makeGroup('group_a', 0, 0, 500, 300, ['node_a', 'node_b']));

    store.beginTransaction();
    store.moveItemsSilent([
      { kind: 'group', id: 'group_a', position: { x: 100, y: 50 } },
      { kind: 'node', id: 'node_a', position: { x: 30, y: 70 } },
      { kind: 'node', id: 'node_a', position: { x: 999, y: 999 } },
    ]);
    expect(store.commitTransaction()).toBe(true);

    expect(useFlowStore.getState().nodes.find((node) => node.id === 'node_a')?.position)
      .toEqual({ x: 30, y: 70 });
    expect(useFlowStore.getState().nodes.find((node) => node.id === 'node_b')?.position)
      .toEqual({ x: 310, y: 70 });
    expect(useFlowStore.getState().groups[0]).toMatchObject({ x: 100, y: 50 });
  });

  it('cancels transactions and discards empty transactions', () => {
    const store = useFlowStore.getState();
    store.addNode(makeNode('node_a'));
    const before = store.exportProject();
    const historyLength = useFlowStore.getState().undoStack.length;

    store.beginTransaction();
    store.updateNodeData('node_a', { title: '临时修改' });
    store.cancelTransaction();
    expect(store.exportProject()).toEqual(before);

    store.beginTransaction();
    expect(store.commitTransaction()).toBe(false);
    expect(useFlowStore.getState().undoStack).toHaveLength(historyLength);
  });

  it('keeps selection and viewport changes out of undo history', () => {
    const store = useFlowStore.getState();
    store.addNode(makeNode('node_a'));
    const historyLength = useFlowStore.getState().undoStack.length;

    store.setViewport({ x: 120, y: 80, zoom: 1.5 });
    store.selectItem('node', 'node_a');
    store.clearSelection();

    expect(useFlowStore.getState().undoStack).toHaveLength(historyLength);
    expect(useFlowStore.getState().viewport).toEqual({ x: 120, y: 80, zoom: 1.5 });
  });

  it('cascades node deletion and restores graph, notes, and group references in one undo', () => {
    const store = useFlowStore.getState();
    store.addNodes([makeNode('node_a'), makeNode('node_b', 220)]);
    store.addEdge(makeEdge('edge_ab', 'node_a', 'node_b'));
    store.addStickyNote(makeSticky('sticky_a', 0, 180));
    store.addGroup(makeGroup('group_a', 0, 0, 500, 360, ['node_a', 'node_b'], ['sticky_a']));
    store.setItemNote('node_a', { content: '节点批注', updatedAt: '2024-01-01T00:00:00.000Z' });
    store.setItemNote('edge_ab', { content: '连线批注', updatedAt: '2024-01-01T00:00:00.000Z' });
    store.setItemNote('sticky_a', { content: '便利贴批注', updatedAt: '2024-01-01T00:00:00.000Z' });
    store.setItemNote('group_a', { content: '分组批注', updatedAt: '2024-01-01T00:00:00.000Z' });
    store.selectItem('node', 'node_a');
    const before = store.exportProject();

    store.removeNodes(['node_a']);

    expect(useFlowStore.getState().nodes.map((node) => node.id)).toEqual(['node_b']);
    expect(useFlowStore.getState().edges).toEqual([]);
    expect(useFlowStore.getState().itemNotes).not.toHaveProperty('node_a');
    expect(useFlowStore.getState().itemNotes).not.toHaveProperty('edge_ab');
    expect(useFlowStore.getState().groups[0].memberNodeIds).toEqual(['node_b']);
    expect(useFlowStore.getState().selection.nodeIds).toEqual([]);

    store.undo();
    expect(store.exportProject()).toEqual(before);
  });

  it('deletes a mixed selection atomically and restores it in one undo', () => {
    const store = useFlowStore.getState();
    store.addNodes([makeNode('node_a'), makeNode('node_b', 220)]);
    store.addEdge(makeEdge('edge_ab', 'node_a', 'node_b'));
    store.addStickyNote(makeSticky('sticky_a', 0, 180));
    store.addGroup(makeGroup('group_a', 0, 0, 500, 360, ['node_a', 'node_b'], ['sticky_a']));
    store.setItemNote('node_a', { content: '节点批注', updatedAt: '2024-01-01T00:00:00.000Z' });
    const before = store.exportProject();

    store.selectItem('node', 'node_a');
    store.selectItem('node', 'node_b', true);
    store.selectItem('edge', 'edge_ab', true);
    store.selectItem('sticky', 'sticky_a', true);
    store.selectItem('group', 'group_a', true);
    store.deleteSelection();

    expect(useFlowStore.getState().nodes).toEqual([]);
    expect(useFlowStore.getState().edges).toEqual([]);
    expect(useFlowStore.getState().stickyNotes).toEqual([]);
    expect(useFlowStore.getState().groups).toEqual([]);
    expect(useFlowStore.getState().itemNotes).toEqual({});

    store.undo();
    expect(store.exportProject()).toEqual(before);
  });

  it('collapses groups, clears hidden selection, moves hidden members, and expands again', () => {
    const store = useFlowStore.getState();
    store.addNodes([makeNode('node_a', 10, 20), makeNode('node_b', 210, 20)]);
    store.addEdge(makeEdge('edge_ab', 'node_a', 'node_b'));
    store.addStickyNote(makeSticky('sticky_a', 10, 180));
    store.addGroup(makeGroup('group_a', 0, 0, 500, 360, ['node_a', 'node_b'], ['sticky_a']));
    store.selectItem('node', 'node_a');
    store.selectItem('node', 'node_b', true);
    store.selectItem('edge', 'edge_ab', true);
    store.selectItem('sticky', 'sticky_a', true);

    store.toggleGroupCollapse('group_a');

    expect(useFlowStore.getState().groups[0].collapsed).toBe(true);
    expect(store.getVisibleNodeIds()).toEqual([]);
    expect(store.getVisibleStickyIds()).toEqual([]);
    expect(useFlowStore.getState().selection).toMatchObject({
      primary: { kind: 'group', id: 'group_a' },
      nodeIds: [],
      edgeIds: [],
      stickyIds: [],
    });

    store.applyDragDelta([{ kind: 'group', id: 'group_a', dx: 10, dy: 20 }]);
    expect(useFlowStore.getState().nodes.find((node) => node.id === 'node_a')?.position)
      .toEqual({ x: 20, y: 40 });
    expect(useFlowStore.getState().nodes.find((node) => node.id === 'node_b')?.position)
      .toEqual({ x: 220, y: 40 });
    expect(useFlowStore.getState().stickyNotes[0]).toMatchObject({ x: 20, y: 200 });

    store.toggleGroupCollapse('group_a');
    expect(useFlowStore.getState().groups[0].collapsed).toBe(false);
    expect(store.getVisibleNodeIds().sort()).toEqual(['node_a', 'node_b']);
    expect(store.getVisibleStickyIds()).toEqual(['sticky_a']);
  });

  it('round-trips a complete .flow.json project without data loss', () => {
    const store = useFlowStore.getState();
    store.addNode(makeNode('node_a', 30, 40, {
      style: { border: '1px solid red' },
      customFlag: 'preserved',
    }));
    store.addNode(makeNode('node_b', 260, 40));
    store.addEdge(makeEdge('edge_ab', 'node_a', 'node_b', { label: 'A -> B' }));
    store.addStickyNote(makeSticky('sticky_a', 30, 220, { content: '**Markdown**' }));
    store.addGroup(makeGroup('group_a', 0, 0, 500, 380, ['node_a', 'node_b'], ['sticky_a']));
    store.setItemNote('node_a', {
      content: '# 批注\n\n- 完整保留',
      author: 'tester',
      updatedAt: '2024-01-01T00:00:00.000Z',
      exportAsCodeComment: true,
    });
    store.setExtensionData('demo', { nested: { value: 42 } });
    store.setCodeWorkspace({
      syncMode: 'manual',
      manualCode: '# manual',
      lastGeneratedCode: '# generated',
    });
    store.setViewport({ x: 123, y: -45, zoom: 1.75 });
    const exported = store.exportProject();

    store.newProject();
    expect(store.importProjectFromJson(JSON.stringify(exported))).toEqual({ ok: true });
    expect(store.exportProject()).toEqual(exported);
  });

  it('rejects invalid imports without changing project, history, or draft', () => {
    const store = useFlowStore.getState();
    store.addNode(makeNode('node_a'));
    const before = store.exportProject();
    const undoLength = useFlowStore.getState().undoStack.length;
    const redoLength = useFlowStore.getState().redoStack.length;
    const storage = createMemoryStorage();
    saveDraftNow(before, storage);
    const draftBefore = storage.read(AUTOSAVE_STORAGE_KEY);

    expect(store.importProjectFromJson('{invalid json').ok).toBe(false);
    expect(store.exportProject()).toEqual(before);
    expect(useFlowStore.getState().undoStack).toHaveLength(undoLength);
    expect(useFlowStore.getState().redoStack).toHaveLength(redoLength);
    expect(storage.read(AUTOSAVE_STORAGE_KEY)).toBe(draftBefore);

    const duplicateStickyProject = structuredClone(before);
    duplicateStickyProject.annotations.stickyNotes = [makeSticky('sticky_x'), makeSticky('sticky_x')];
    expect(store.importProject(duplicateStickyProject).ok).toBe(false);
    expect(store.exportProject()).toEqual(before);
    expect(storage.read(AUTOSAVE_STORAGE_KEY)).toBe(draftBefore);
  });

  it('rejects invalid render styles without changing project, history, or draft', () => {
    const store = useFlowStore.getState();
    store.addNodes([makeNode('node_a'), makeNode('node_b', 260)]);
    store.addEdge(makeEdge('edge_ab', 'node_a', 'node_b'));
    const before = store.exportProject();
    const undoLength = useFlowStore.getState().undoStack.length;
    const redoLength = useFlowStore.getState().redoStack.length;
    const storage = createMemoryStorage();
    saveDraftNow(before, storage);
    const draftBefore = storage.read(AUTOSAVE_STORAGE_KEY);

    const invalidNodeStyle = structuredClone(before);
    invalidNodeStyle.graph.nodes[0].style = 'invalid' as unknown as Record<string, string | number>;
    expect(store.importProject(invalidNodeStyle).ok).toBe(false);
    expect(store.exportProject()).toEqual(before);
    expect(useFlowStore.getState().undoStack).toHaveLength(undoLength);
    expect(useFlowStore.getState().redoStack).toHaveLength(redoLength);
    expect(storage.read(AUTOSAVE_STORAGE_KEY)).toBe(draftBefore);

    const invalidEdgeStyle = structuredClone(before);
    invalidEdgeStyle.graph.edges[0].style = 'invalid' as unknown as Record<string, string | number>;
    expect(store.importProjectFromJson(JSON.stringify(invalidEdgeStyle)).ok).toBe(false);
    expect(store.exportProject()).toEqual(before);
    expect(useFlowStore.getState().undoStack).toHaveLength(undoLength);
    expect(useFlowStore.getState().redoStack).toHaveLength(redoLength);
    expect(storage.read(AUTOSAVE_STORAGE_KEY)).toBe(draftBefore);
  });

  it('does not cancel a pending draft save when an import fails', () => {
    vi.useFakeTimers();
    const store = useFlowStore.getState();
    store.addNode(makeNode('node_a'));
    const current = store.exportProject();
    const scheduled = structuredClone(current);
    scheduled.metadata.name = '待写入草稿';
    const storage = createMemoryStorage();

    scheduleDraftSave(scheduled, storage, 100);
    expect(store.importProjectFromJson('{invalid json').ok).toBe(false);
    vi.advanceTimersByTime(100);

    const saved = JSON.parse(storage.read(AUTOSAVE_STORAGE_KEY) ?? '{}');
    expect(saved.metadata.name).toBe('待写入草稿');
    expect(store.exportProject()).toEqual(current);
  });

  it('discards zero-displacement transactions even when timestamps change', () => {
    const store = useFlowStore.getState();
    store.addNode(makeNode('node_a', 10, 20));
    store.addStickyNote(makeSticky('sticky_a', 30, 40));
    store.addGroup(makeGroup('group_a', 50, 60));
    const before = store.exportProject();
    const historyLength = useFlowStore.getState().undoStack.length;

    store.beginTransaction();
    store.moveItemsSilent([
      { kind: 'node', id: 'node_a', position: { x: 110, y: 120 } },
      { kind: 'sticky', id: 'sticky_a', position: { x: 130, y: 140 } },
      { kind: 'group', id: 'group_a', position: { x: 150, y: 160 } },
    ]);
    store.moveItemsSilent([
      { kind: 'node', id: 'node_a', position: { x: 10, y: 20 } },
      { kind: 'sticky', id: 'sticky_a', position: { x: 30, y: 40 } },
      { kind: 'group', id: 'group_a', position: { x: 50, y: 60 } },
    ]);

    expect(store.commitTransaction()).toBe(false);
    expect(useFlowStore.getState().undoStack).toHaveLength(historyLength);
    expect(store.exportProject()).toEqual(before);
  });

  it('removes edges and notes for deleted dynamic ports in one undo step', () => {
    const store = useFlowStore.getState();
    store.addNodes([
      makeNode('node_a', 0, 0, {
        data: {
          title: 'A',
          customProps: {},
          inputs: [{ id: 'in_keep' }, { id: 'in_drop' }],
          outputs: [{ id: 'out_keep' }, { id: 'out_drop' }],
        },
      }),
      makeNode('node_b', 260, 0, {
        data: {
          title: 'B',
          customProps: {},
          inputs: [{ id: 'in_b' }],
          outputs: [{ id: 'out_b' }],
        },
      }),
      makeNode('node_c', 0, 220),
    ]);
    store.addEdges([
      makeEdge('edge_keep_out', 'node_a', 'node_b', { sourceHandle: 'out_keep', targetHandle: 'in_b' }),
      makeEdge('edge_drop_out', 'node_a', 'node_b', { sourceHandle: 'out_drop', targetHandle: 'in_b' }),
      makeEdge('edge_keep_in', 'node_c', 'node_a', { sourceHandle: 'out', targetHandle: 'in_keep' }),
      makeEdge('edge_drop_in', 'node_c', 'node_a', { sourceHandle: 'out', targetHandle: 'in_drop' }),
    ]);
    store.setItemNote('edge_keep_out', { content: '保留', updatedAt: TEST_TIMESTAMP });
    store.setItemNote('edge_drop_out', { content: '删除输出', updatedAt: TEST_TIMESTAMP });
    store.setItemNote('edge_drop_in', { content: '删除输入', updatedAt: TEST_TIMESTAMP });
    store.selectItem('edge', 'edge_keep_out');
    store.selectItem('edge', 'edge_drop_out', true);
    const before = store.exportProject();
    const historyLength = useFlowStore.getState().undoStack.length;

    store.updateNodeData('node_a', {
      inputs: [{ id: 'in_keep' }],
      outputs: [{ id: 'out_keep' }],
    });

    expect(useFlowStore.getState().edges.map((edge) => edge.id)).toEqual(['edge_keep_out', 'edge_keep_in']);
    expect(useFlowStore.getState().itemNotes).toHaveProperty('edge_keep_out');
    expect(useFlowStore.getState().itemNotes).not.toHaveProperty('edge_drop_out');
    expect(useFlowStore.getState().itemNotes).not.toHaveProperty('edge_drop_in');
    expect(useFlowStore.getState().selection.edgeIds).toEqual(['edge_keep_out']);
    expect(useFlowStore.getState().selection.primary).toEqual({ kind: 'edge', id: 'edge_keep_out' });
    expect(useFlowStore.getState().undoStack).toHaveLength(historyLength + 1);

    store.undo();
    expect(store.exportProject()).toEqual(before);
  });

  it('cascades deletion of inherited registry default ports in one undo', () => {
    const store = useFlowStore.getState();
    store.addNodes([
      makeNode('node_a', 0, 0, {
        type: 'core.multiport',
        data: { title: 'A', customProps: {} },
      }),
      makeNode('node_b', 260, 0),
      makeNode('node_c', 0, 220),
    ]);
    store.addEdges([
      makeEdge('edge_keep_out', 'node_a', 'node_b', { sourceHandle: 'out-1', targetHandle: 'in' }),
      makeEdge('edge_drop_out', 'node_a', 'node_b', { sourceHandle: 'out-2', targetHandle: 'in' }),
      makeEdge('edge_keep_in', 'node_c', 'node_a', { sourceHandle: 'out', targetHandle: 'in-1' }),
      makeEdge('edge_drop_in', 'node_c', 'node_a', { sourceHandle: 'out', targetHandle: 'in-2' }),
    ]);
    store.setItemNote('edge_keep_out', { content: '保留', updatedAt: TEST_TIMESTAMP });
    store.setItemNote('edge_drop_out', { content: '删除输出', updatedAt: TEST_TIMESTAMP });
    store.setItemNote('edge_drop_in', { content: '删除输入', updatedAt: TEST_TIMESTAMP });
    store.selectItem('edge', 'edge_keep_out');
    store.selectItem('edge', 'edge_drop_out', true);
    store.selectItem('edge', 'edge_drop_in', true);
    const before = store.exportProject();
    const historyLength = useFlowStore.getState().undoStack.length;

    store.updateNodeData('node_a', {
      inputs: [{ id: 'in-1' }],
      outputs: [{ id: 'out-1' }],
    });

    expect(useFlowStore.getState().edges.map((edge) => edge.id)).toEqual(['edge_keep_out', 'edge_keep_in']);
    expect(useFlowStore.getState().itemNotes).toHaveProperty('edge_keep_out');
    expect(useFlowStore.getState().itemNotes).not.toHaveProperty('edge_drop_out');
    expect(useFlowStore.getState().itemNotes).not.toHaveProperty('edge_drop_in');
    expect(useFlowStore.getState().selection.edgeIds).toEqual(['edge_keep_out']);
    expect(useFlowStore.getState().selection.primary).toEqual({ kind: 'edge', id: 'edge_keep_out' });
    expect(useFlowStore.getState().undoStack).toHaveLength(historyLength + 1);

    store.undo();
    expect(store.exportProject()).toEqual(before);
  });

  it('keeps extension registry, revision, and evaluation in sync', () => {
    const store = useFlowStore.getState();
    const extension: FlowExtension = {
      id: 'test.extension',
      name: 'Test extension',
      nodeTypes: [{ type: 'test.node', label: 'Test node' }],
    };
    const initialRevision = useFlowStore.getState().extensionRevision;
    const historyLength = useFlowStore.getState().undoStack.length;

    store.registerExtension(extension);
    expect(nodeRegistry.get('test.node')).toBeDefined();
    expect(useFlowStore.getState().extensionRevision).toBe(initialRevision + 1);

    const evaluation: ExtensionPipelineResult = {
      values: {},
      nodeResults: {},
      edgeResults: {},
      metrics: {},
      errors: [],
      extensionResults: {},
    };
    store.setEvaluation(evaluation);
    expect(useFlowStore.getState().evaluation).toBe(evaluation);
    expect(useFlowStore.getState().undoStack).toHaveLength(historyLength);

    store.toggleExtension(extension.id, true);
    expect(extensionRegistry.isEnabled(extension.id)).toBe(true);
    expect(useFlowStore.getState().metadata.enabledExtensions).toContain(extension.id);
    expect(useFlowStore.getState().evaluation).toBeUndefined();
    expect(useFlowStore.getState().extensionRevision).toBe(initialRevision + 2);

    store.toggleExtension(extension.id, false);
    expect(extensionRegistry.isEnabled(extension.id)).toBe(false);
    expect(useFlowStore.getState().metadata.enabledExtensions).not.toContain(extension.id);
    expect(useFlowStore.getState().extensionRevision).toBe(initialRevision + 3);

    store.unregisterExtension(extension.id);
    expect(nodeRegistry.get('test.node')).toBeUndefined();
    expect(useFlowStore.getState().extensionRevision).toBe(initialRevision + 4);
  });

  it('syncs extension enablement on import and new project', () => {
    const store = useFlowStore.getState();
    const extension: FlowExtension = { id: 'test.extension', name: 'Test extension' };
    store.registerExtension(extension);
    store.setMetadata({ enabledExtensions: [extension.id] });
    const project = store.exportProject();

    store.newProject();
    expect(extensionRegistry.isEnabled(extension.id)).toBe(false);
    const revision = useFlowStore.getState().extensionRevision;

    expect(store.importProject(project).ok).toBe(true);
    expect(extensionRegistry.isEnabled(extension.id)).toBe(true);
    expect(useFlowStore.getState().extensionRevision).toBe(revision + 1);

    store.newProject();
    expect(extensionRegistry.isEnabled(extension.id)).toBe(false);
  });

  it('rejects edges that would turn the graph into a cycle', () => {
    const store = useFlowStore.getState();
    store.addNodes([makeNode('node_a'), makeNode('node_b', 220), makeNode('node_c', 440)]);
    store.addEdge(makeEdge('edge_ab', 'node_a', 'node_b'));
    store.addEdge(makeEdge('edge_bc', 'node_b', 'node_c'));
    const edgeCount = useFlowStore.getState().edges.length;
    const historyLength = useFlowStore.getState().undoStack.length;

    expect(() => store.addEdge(makeEdge('edge_ca', 'node_c', 'node_a'))).toThrow(/循环依赖/);
    expect(useFlowStore.getState().edges).toHaveLength(edgeCount);
    expect(useFlowStore.getState().undoStack).toHaveLength(historyLength);
  });

  it('tracks focusRequest without polluting undo/redo and resets it on import/newProject', () => {
    const store = useFlowStore.getState();
    store.addNodes([makeNode('node_a'), makeNode('node_b', 220)]);
    store.undo();

    const undoCount = useFlowStore.getState().undoStack.length;
    const redoCount = useFlowStore.getState().redoStack.length;
    expect(useFlowStore.getState().focusRequest).toBeNull();

    store.requestFocusNode('node_a');
    expect(useFlowStore.getState().focusRequest).toEqual({ nodeId: 'node_a', revision: 1 });
    expect(useFlowStore.getState().undoStack).toHaveLength(undoCount);
    expect(useFlowStore.getState().redoStack).toHaveLength(redoCount);

    store.requestFocusNode('node_a');
    expect(useFlowStore.getState().focusRequest).toEqual({ nodeId: 'node_a', revision: 2 });

    const exported = store.exportProject();
    expect(store.importProject(exported)).toEqual({ ok: true });
    expect(useFlowStore.getState().focusRequest).toBeNull();

    store.requestFocusNode('node_a');
    expect(useFlowStore.getState().focusRequest).toEqual({ nodeId: 'node_a', revision: 1 });
    store.newProject();
    expect(useFlowStore.getState().focusRequest).toBeNull();
  });

  it('uses explicit group membership so dragging an empty group never swallows unrelated items', () => {
    const store = useFlowStore.getState();
    store.addNode(makeNode('node_free', 40, 40));
    store.addStickyNote(makeSticky('sticky_free', 60, 160));
    store.addGroup(makeGroup('group_empty', 0, 0, 400, 360, [], []));

    expect(store.getGroupMemberIds('group_empty')).toEqual([]);
    expect(store.getGroupMemberStickyIds('group_empty')).toEqual([]);

    store.beginTransaction();
    store.applyDragDelta([{ kind: 'group', id: 'group_empty', dx: 120, dy: 80 }]);
    expect(store.commitTransaction()).toBe(true);

    expect(useFlowStore.getState().groups[0]).toMatchObject({ x: 120, y: 80 });
    expect(useFlowStore.getState().nodes[0].position).toEqual({ x: 40, y: 40 });
    expect(useFlowStore.getState().stickyNotes[0]).toMatchObject({ x: 60, y: 160 });
  });

  it('commits drag drop + group membership in one undo step and rolls back both on cancel', () => {
    const store = useFlowStore.getState();
    store.addNode(makeNode('node_a', 500, 40));
    store.addStickyNote(makeSticky('sticky_a', 500, 220));
    store.addGroup(makeGroup('group_a', 0, 0, 360, 360, [], []));
    const before = store.exportProject();

    // Esc cancels drag move before drop commit (rolls back position and leaves group empty)
    store.beginTransaction();
    store.moveItemsSilent([{ kind: 'node', id: 'node_a', position: { x: 40, y: 40 } }]);
    expect(useFlowStore.getState().transaction).not.toBeNull();
    store.cancelTransaction();
    expect(useFlowStore.getState().transaction).toBeNull();
    expect(store.exportProject()).toEqual(before);

    // Committed drop into group closes transaction, bumps documentRevision, allows immediate runAtomicBatch, and undoes in one step
    const revBeforeDrop = useFlowStore.getState().documentRevision;
    store.beginTransaction();
    store.moveItemsSilent([{ kind: 'node', id: 'node_a', position: { x: 40, y: 40 } }]);
    store.commitDropWithGroupMembership([{ kind: 'node', id: 'node_a', targetGroupId: 'group_a' }]);
    expect(useFlowStore.getState().transaction).toBeNull();
    expect(useFlowStore.getState().documentRevision).toBe(revBeforeDrop + 1);
    expect(useFlowStore.getState().nodes[0].position).toEqual({ x: 40, y: 40 });
    expect(store.getGroupMemberIds('group_a')).toEqual(['node_a']);

    const followUpBatch = store.runAtomicBatch((draft) => {
      draft.nodes.push(makeNode('node_follow', 300, 40));
    }, { expectedRevision: revBeforeDrop + 1 });
    expect(followUpBatch).toEqual({
      ok: true,
      documentRevision: revBeforeDrop + 2,
      value: undefined,
    });
    store.undo(); // undo followUpBatch

    store.undo(); // undo drop + group membership in one step
    expect(useFlowStore.getState().nodes[0].position).toEqual({ x: 500, y: 40 });
    expect(store.getGroupMemberIds('group_a')).toEqual([]);

    store.redo();
    expect(useFlowStore.getState().nodes[0].position).toEqual({ x: 40, y: 40 });
    expect(store.getGroupMemberIds('group_a')).toEqual(['node_a']);

    store.setItemGroupMembership('sticky', 'sticky_a', 'group_a');
    expect(store.getGroupMemberStickyIds('group_a')).toEqual(['sticky_a']);
    store.setItemGroupMembership('sticky', 'sticky_a', null);
    expect(store.getGroupMemberStickyIds('group_a')).toEqual([]);
  });

  it('enforces exclusive transactions, revision checks, and full rollback in runAtomicBatch', () => {
    const store = useFlowStore.getState();
    store.addNode(makeNode('node_a', 0, 0));
    const rev1 = useFlowStore.getState().documentRevision;
    expect(rev1).toBeGreaterThan(0);

    // Concurrent gesture blocks runAtomicBatch
    store.beginTransaction();
    const duringTx = store.runAtomicBatch((draft) => {
      draft.nodes.push(makeNode('node_b', 200, 0));
    });
    expect(duringTx).toEqual({
      ok: false,
      code: 'TRANSACTION_IN_PROGRESS',
      error: expect.any(String),
    });
    expect(useFlowStore.getState().nodes).toHaveLength(1);
    store.commitTransaction();

    // Revision mismatch rejected
    const conflict = store.runAtomicBatch((draft) => {
      draft.nodes.push(makeNode('node_b', 200, 0));
    }, { expectedRevision: rev1 - 1 });
    expect(conflict).toEqual({
      ok: false,
      code: 'REVISION_CONFLICT',
      error: expect.any(String),
    });
    expect(useFlowStore.getState().documentRevision).toBe(rev1);

    // Validation failure rolls back completely without touching history or draft
    const storage = createMemoryStorage();
    saveDraftNow(store.exportProject(), storage);
    const draftBefore = storage.read(AUTOSAVE_STORAGE_KEY);
    const historyBefore = useFlowStore.getState().undoStack.length;

    const invalidCycle = store.runAtomicBatch((draft) => {
      draft.nodes.push(makeNode('node_b', 200, 0));
      draft.edges.push(makeEdge('e1', 'node_a', 'node_b'), makeEdge('e2', 'node_b', 'node_a'));
    }, { expectedRevision: rev1 });
    expect(invalidCycle).toEqual({
      ok: false,
      code: 'VALIDATION_ERROR',
      error: expect.stringContaining('循环依赖'),
    });
    expect(useFlowStore.getState().nodes).toHaveLength(1);
    expect(useFlowStore.getState().undoStack).toHaveLength(historyBefore);
    expect(storage.read(AUTOSAVE_STORAGE_KEY)).toBe(draftBefore);

    // Valid batch commits atomically with one undo step and increments documentRevision
    const success = store.runAtomicBatch((draft) => {
      draft.nodes.push(makeNode('node_b', 220, 0));
      draft.edges.push(makeEdge('e1', 'node_a', 'node_b'));
      return draft.nodes.length;
    }, { expectedRevision: rev1 });
    expect(success).toEqual({
      ok: true,
      documentRevision: rev1 + 1,
      value: 2,
    });
    expect(useFlowStore.getState().documentRevision).toBe(rev1 + 1);
    expect(useFlowStore.getState().undoStack).toHaveLength(historyBefore + 1);

    store.undo();
    expect(useFlowStore.getState().nodes).toHaveLength(1);
    expect(useFlowStore.getState().documentRevision).toBe(rev1 + 2);
  });

  it('supports rotation, 4-side port repositioning (keeping edges), and rotated-AABB alignment/distribution/sizing', () => {
    const store = useFlowStore.getState();
    store.addNodes([
      makeNode('n1', 0, 0, { width: 100, height: 100 }),
      makeNode('n2', 300, 40, { width: 200, height: 100 }),
      makeNode('n3', 600, 80, { width: 120, height: 60 }),
    ]);
    store.addEdge(makeEdge('e12', 'n1', 'n2', { sourceHandle: 'out', targetHandle: 'in' }));
    store.addStickyNote(makeSticky('s1', 20, 200, { width: 140, height: 90 }));

    store.setItemRotation('node', 'n2', -45);
    expect(useFlowStore.getState().nodes.find((n) => n.id === 'n2')?.rotation).toBe(315);
    store.setItemRotation('sticky', 's1', 405);
    expect(useFlowStore.getState().stickyNotes[0].rotation).toBe(45);

    // Reposition output port preserves id & connected edge
    store.setNodePortPosition('n1', 'output', 'out', 'bottom', 30);
    const updatedN1 = useFlowStore.getState().nodes.find((n) => n.id === 'n1')!;
    expect(updatedN1.data.outputs?.[0]).toMatchObject({ id: 'out', position: 'bottom', offset: 30 });
    expect(useFlowStore.getState().edges).toHaveLength(1);

    // Rotate n1 45deg (100x100 -> AABB width ~141.42) and align n1 & n3 left by rotated AABB
    store.setItemRotation('node', 'n1', 45);
    store.selectItem('node', 'n1');
    store.selectItem('node', 'n3', true);
    store.alignSelectedItems('left');

    const n1AfterAlign = useFlowStore.getState().nodes.find((n) => n.id === 'n1')!;
    const n3AfterAlign = useFlowStore.getState().nodes.find((n) => n.id === 'n3')!;
    const aabb1 = getRotatedAABB({
      x: n1AfterAlign.position.x,
      y: n1AfterAlign.position.y,
      width: n1AfterAlign.width!,
      height: n1AfterAlign.height!,
    }, n1AfterAlign.rotation);
    const aabb3 = getRotatedAABB({
      x: n3AfterAlign.position.x,
      y: n3AfterAlign.position.y,
      width: n3AfterAlign.width!,
      height: n3AfterAlign.height!,
    }, n3AfterAlign.rotation);
    expect(aabb1.minX).toBeCloseTo(aabb3.minX, 4);

    // Distribute 3 nodes along X using rotated AABBs
    store.updateNode('n1', { position: { x: 0, y: 0 } });
    store.updateNode('n2', { position: { x: 120, y: 0 } });
    store.updateNode('n3', { position: { x: 700, y: 0 } });
    store.selectItem('node', 'n1');
    store.selectItem('node', 'n2', true);
    store.selectItem('node', 'n3', true);
    store.distributeSelectedItems('x');

    const distNodes = useFlowStore.getState().nodes;
    const boxes = ['n1', 'n2', 'n3'].map((id) => {
      const node = distNodes.find((candidate) => candidate.id === id)!;
      return getRotatedAABB({
        x: node.position.x,
        y: node.position.y,
        width: node.width!,
        height: node.height!,
      }, node.rotation);
    });
    const gap12 = boxes[1].minX - boxes[0].maxX;
    const gap23 = boxes[2].minX - boxes[1].maxX;
    expect(gap12).toBeCloseTo(gap23, 4);

    // Match size to primary (additive selectItem('node', 'n3', true) sets primary='n3' with width 120)
    store.selectItem('node', 'n1');
    store.selectItem('node', 'n3', true);
    store.matchSelectedSize('width');
    expect(useFlowStore.getState().nodes.find((n) => n.id === 'n1')?.width).toBe(120);
    store.undo();
    expect(useFlowStore.getState().nodes.find((n) => n.id === 'n1')?.width).toBe(100);
  });

  it('saves/instantiates self-contained custom node templates and cascades port deletions on core.merge/core.custom', () => {
    const store = useFlowStore.getState();

    // 1. Custom template save, instantiate, remove, and cross-session round-trip
    const sourceCustom = {
      ...nodeRegistry.createNode('core.custom', { x: 40, y: 60 }, {
        id: 'node_src_custom',
        data: {
          title: 'API 网关',
          customProps: {
            shapeVariant: 'hexagon',
            badge: 'GW',
            iconName: 'shield',
            accentColor: '#0ea5e9',
            fillColor: '#f0f9ff',
            strokeColor: '#0284c7',
            timeoutMs: 3000,
          },
          inputs: [{ id: 'in-req', label: '请求', position: 'left' }],
          outputs: [{ id: 'out-ok', label: '通过', position: 'right' }],
        },
      }),
      rotation: 30,
    };
    const templateStore = useCustomTemplateStore.getState();
    const saved = templateStore.saveTemplateFromNode(sourceCustom, '标准网关模板');
    expect(saved.id).toMatch(/^tpl_/);
    expect(useCustomTemplateStore.getState().templates.some((t) => t.id === saved.id)).toBe(true);

    const instance = useCustomTemplateStore.getState().createNodeFromTemplate(saved, { x: 200, y: 120 });
    expect(instance.id).toMatch(/^node_/);
    expect(instance.type).toBe('core.custom');
    expect(instance.position).toEqual({ x: 200, y: 120 });
    expect(instance.rotation).toBe(30);
    expect(instance.data.title).toBe('标准网关模板');
    expect(instance.data.customProps).toMatchObject({ shapeVariant: 'hexagon', badge: 'GW', timeoutMs: 3000 });

    // Remove template locally; the instantiated node remains self-contained in .flow.json
    useCustomTemplateStore.getState().removeTemplate(saved.id);
    expect(useCustomTemplateStore.getState().templates.some((t) => t.id === saved.id)).toBe(false);
    expect(CUSTOM_TEMPLATES_STORAGE_KEY).toBe('node-graph-tool:custom-templates:v1');

    store.addNode(instance);
    const exportedJson = JSON.stringify(store.exportProject());
    store.newProject();
    expect(store.importProjectFromJson(exportedJson)).toEqual({ ok: true });
    expect(useFlowStore.getState().nodes[0]).toEqual(instance);

    // 2. Dynamic port deletion cascade on core.merge and core.custom
    store.newProject();
    const mergeNode = nodeRegistry.createNode('core.merge', { x: 260, y: 60 }, { id: 'merge_1' });
    const customNode = nodeRegistry.createNode('core.custom', { x: 520, y: 60 }, {
      id: 'custom_1',
      data: {
        title: 'Custom',
        customProps: {},
        inputs: [{ id: 'in-keep' }, { id: 'in-drop' }],
        outputs: [{ id: 'out-1' }],
      },
    });
    const in1 = nodeRegistry.createNode('core.input', { x: 0, y: 20 }, { id: 'in_1' });
    const in2 = nodeRegistry.createNode('core.input', { x: 0, y: 140 }, { id: 'in_2' });
    store.addNodes([in1, in2, mergeNode, customNode]);
    store.addEdges([
      makeEdge('e_m1', 'in_1', 'merge_1', { sourceHandle: 'out', targetHandle: 'in-1' }),
      makeEdge('e_m2', 'in_2', 'merge_1', { sourceHandle: 'out', targetHandle: 'in-2' }),
      makeEdge('e_c1', 'merge_1', 'custom_1', { sourceHandle: 'out', targetHandle: 'in-drop' }),
    ]);
    store.setItemNote('e_m2', { content: '分支2连线批注', updatedAt: TEST_TIMESTAMP });
    store.setItemNote('e_c1', { content: '自定义删口批注', updatedAt: TEST_TIMESTAMP });
    const beforeCascade = store.exportProject();

    // Drop in-2 from core.merge -> deletes e_m2 and its note in one undo step
    store.updateNodeData('merge_1', { inputs: [{ id: 'in-1', label: '分支 1' }] });
    expect(useFlowStore.getState().edges.map((e) => e.id)).toEqual(['e_m1', 'e_c1']);
    expect(useFlowStore.getState().itemNotes).not.toHaveProperty('e_m2');

    // Drop in-drop from core.custom -> deletes e_c1 and its note in one undo step
    store.updateNodeData('custom_1', { inputs: [{ id: 'in-keep' }] });
    expect(useFlowStore.getState().edges.map((e) => e.id)).toEqual(['e_m1']);
    expect(useFlowStore.getState().itemNotes).not.toHaveProperty('e_c1');

    store.undo();
    store.undo();
    expect(store.exportProject()).toEqual(beforeCascade);
  });
});
