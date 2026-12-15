import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TEST_TIMESTAMP,
  createMemoryStorage,
  makeEdge,
  makeNode,
} from '../../../core/__tests__/helpers';
import {
  AUTOSAVE_STORAGE_KEY,
  cancelPendingDraftSave,
  initializeFlowPersistence,
  serializeFlowProject,
} from '../../../core/store/persistence';
import { useFlowStore } from '../../../core/store/useFlowStore';
import {
  applyGeneratedCode,
  applyManualEdit,
  createInitialCodeWorkspace,
  getActiveCode,
  hasGraphDiverged,
  resyncFromGraph,
} from '../codegen/syncStateMachine';

describe('codeWorkspace sync state machine & persistence', () => {
  beforeEach(() => {
    cancelPendingDraftSave();
    useFlowStore.getState().newProject();
  });

  afterEach(() => {
    cancelPendingDraftSave();
    vi.useRealTimers();
  });

  it('transitions cleanly through Auto -> Manual -> Graph update -> Diff -> Resync', () => {
    const generatedV1 = 'class CustomModel(nn.Module):\n    # v1\n    pass\n';
    const generatedV2 = 'class CustomModel(nn.Module):\n    # v2\n    pass\n';
    const generatedV3 = 'class CustomModel(nn.Module):\n    # v3\n    pass\n';
    const manualV1 = 'class CustomModel(nn.Module):\n    # manual override\n    pass\n';

    let workspace = createInitialCodeWorkspace(generatedV1);
    expect(workspace).toEqual({
      syncMode: 'auto',
      manualCode: null,
      lastGeneratedCode: generatedV1,
    });
    expect(getActiveCode(workspace, generatedV1)).toBe(generatedV1);
    expect(hasGraphDiverged(workspace)).toBe(false);

    // Graph updates in auto mode overwrite lastGeneratedCode and keep manualCode=null.
    workspace = applyGeneratedCode(workspace, generatedV2);
    expect(workspace).toEqual({
      syncMode: 'auto',
      manualCode: null,
      lastGeneratedCode: generatedV2,
    });
    expect(getActiveCode(workspace, generatedV2)).toBe(generatedV2);
    expect(hasGraphDiverged(workspace)).toBe(false);

    // User manually edits code -> switches to manual mode.
    workspace = applyManualEdit(workspace, manualV1, generatedV2);
    expect(workspace).toEqual({
      syncMode: 'manual',
      manualCode: manualV1,
      lastGeneratedCode: generatedV2,
    });
    expect(getActiveCode(workspace, generatedV2)).toBe(manualV1);
    expect(hasGraphDiverged(workspace)).toBe(true);

    // Subsequent graph edits update lastGeneratedCode without overwriting manualCode or switching to auto.
    workspace = applyGeneratedCode(workspace, generatedV3);
    expect(workspace).toEqual({
      syncMode: 'manual',
      manualCode: manualV1,
      lastGeneratedCode: generatedV3,
    });
    expect(getActiveCode(workspace, generatedV3)).toBe(manualV1);
    expect(hasGraphDiverged(workspace)).toBe(true);
    expect(workspace.lastGeneratedCode).not.toBe(workspace.manualCode);

    // Explicit resync discards manual divergence and restores auto sync mode.
    workspace = resyncFromGraph(generatedV3);
    expect(workspace).toEqual({
      syncMode: 'auto',
      manualCode: null,
      lastGeneratedCode: generatedV3,
    });
    expect(getActiveCode(workspace, generatedV3)).toBe(generatedV3);
    expect(hasGraphDiverged(workspace)).toBe(false);
  });

  it('handles undefined workspace and empty manual edits safely', () => {
    expect(getActiveCode(undefined, '# fallback')).toBe('# fallback');
    expect(hasGraphDiverged(undefined)).toBe(false);
    expect(applyGeneratedCode(undefined, '# init')).toEqual({
      syncMode: 'auto',
      manualCode: null,
      lastGeneratedCode: '# init',
    });

    const clearedManual = applyManualEdit(undefined, '', '# generated');
    expect(clearedManual).toEqual({
      syncMode: 'manual',
      manualCode: '',
      lastGeneratedCode: '# generated',
    });
    expect(getActiveCode(clearedManual, '# generated')).toBe('');
    expect(hasGraphDiverged(clearedManual)).toBe(true);
  });

  it('isolates setCodeWorkspace from undoStack/redoStack and preserves it across canvas undo/redo', () => {
    const store = useFlowStore.getState();
    store.addNode(makeNode('node_a', 0, 0));
    store.addNode(makeNode('node_b', 200, 0));
    store.undo();

    const undoCountBefore = useFlowStore.getState().undoStack.length;
    const redoCountBefore = useFlowStore.getState().redoStack.length;
    expect(undoCountBefore).toBe(1);
    expect(redoCountBefore).toBe(1);

    const autoWorkspace = createInitialCodeWorkspace('# generated v1');
    store.setCodeWorkspace(autoWorkspace);
    expect(useFlowStore.getState().undoStack).toHaveLength(undoCountBefore);
    expect(useFlowStore.getState().redoStack).toHaveLength(redoCountBefore);

    const manualWorkspace = applyManualEdit(autoWorkspace, '# hand-edited model', '# generated v1');
    store.setCodeWorkspace(manualWorkspace);
    expect(useFlowStore.getState().undoStack).toHaveLength(undoCountBefore);
    expect(useFlowStore.getState().redoStack).toHaveLength(redoCountBefore);

    // Canvas redo and undo must not overwrite or clear codeWorkspace.
    store.redo();
    expect(useFlowStore.getState().nodes.map((node) => node.id)).toEqual(['node_a', 'node_b']);
    expect(useFlowStore.getState().codeWorkspace).toEqual(manualWorkspace);

    store.undo();
    store.undo();
    expect(useFlowStore.getState().nodes).toEqual([]);
    expect(useFlowStore.getState().codeWorkspace).toEqual(manualWorkspace);

    // Cancelling a canvas transaction must also keep codeWorkspace intact.
    store.addNode(makeNode('node_c', 50, 50));
    store.beginTransaction();
    store.updateNodeData('node_c', { title: '临时标题' });
    store.setCodeWorkspace(applyGeneratedCode(manualWorkspace, '# generated v2'));
    store.cancelTransaction();
    expect(useFlowStore.getState().nodes[0].data.title).toBe('node_c');
    expect(useFlowStore.getState().codeWorkspace).toEqual({
      syncMode: 'manual',
      manualCode: '# hand-edited model',
      lastGeneratedCode: '# generated v2',
    });
  });

  it('auto-saves codeWorkspace & itemNotes to draft storage and restores them on reload and .flow.json round-trip', () => {
    vi.useFakeTimers();
    const storage = createMemoryStorage();
    const dispose = initializeFlowPersistence(useFlowStore, {
      storage,
      delayMs: 50,
      autoRestore: false,
    });

    const store = useFlowStore.getState();
    store.addNodes([makeNode('dl_in', 0, 0), makeNode('dl_fc', 240, 0)]);
    store.addEdge(makeEdge('e1', 'dl_in', 'dl_fc'));
    store.setItemNote('dl_fc', {
      content: '核心分类头\n需保留注释',
      author: 'tester',
      updatedAt: TEST_TIMESTAMP,
      exportAsCodeComment: true,
    });
    store.setItemNote('dl_in', {
      content: '仅画布内部备注',
      updatedAt: TEST_TIMESTAMP,
      exportAsCodeComment: false,
    });

    const manualWorkspace = {
      syncMode: 'manual' as const,
      manualCode: 'class CustomModel(nn.Module):\n    # manual code\n    pass\n',
      lastGeneratedCode: 'class CustomModel(nn.Module):\n    # auto code\n    pass\n',
    };
    store.setCodeWorkspace(manualWorkspace);

    vi.advanceTimersByTime(50);
    dispose();

    const savedRaw = storage.read(AUTOSAVE_STORAGE_KEY);
    expect(savedRaw).toBeTruthy();
    const savedJson = JSON.parse(savedRaw!);
    expect(savedJson.codeWorkspace).toEqual(manualWorkspace);
    expect(savedJson.annotations.itemNotes.dl_fc.exportAsCodeComment).toBe(true);
    expect(savedJson.annotations.itemNotes.dl_in.exportAsCodeComment).toBe(false);

    const exported = store.exportProject();
    const serializedProject = serializeFlowProject(exported);

    // Simulate browser reload from empty store -> draft auto-restore.
    store.newProject();
    expect(useFlowStore.getState().codeWorkspace).toBeUndefined();

    const disposeReloaded = initializeFlowPersistence(useFlowStore, {
      storage,
      delayMs: 50,
      autoRestore: true,
    });
    try {
      expect(useFlowStore.getState().codeWorkspace).toEqual(manualWorkspace);
      expect(useFlowStore.getState().itemNotes.dl_fc).toMatchObject({
        content: '核心分类头\n需保留注释',
        exportAsCodeComment: true,
      });
      expect(useFlowStore.getState().itemNotes.dl_in).toMatchObject({
        content: '仅画布内部备注',
        exportAsCodeComment: false,
      });

      // Graph changes after reload still preserve manualCode.
      const afterGraphEdit = applyGeneratedCode(
        useFlowStore.getState().codeWorkspace,
        'class CustomModel(nn.Module):\n    # updated after reload\n    pass\n',
      );
      expect(afterGraphEdit.syncMode).toBe('manual');
      expect(afterGraphEdit.manualCode).toBe(manualWorkspace.manualCode);
    } finally {
      disposeReloaded();
    }

    // Verify full .flow.json export/import round-trip.
    store.newProject();
    expect(store.importProjectFromJson(serializedProject)).toEqual({ ok: true });
    expect(store.exportProject()).toEqual(exported);
    expect(useFlowStore.getState().codeWorkspace).toEqual(manualWorkspace);
  });
});
