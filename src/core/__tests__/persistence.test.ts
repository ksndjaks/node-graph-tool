import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_NODE_TYPES, nodeRegistry } from '../registry';
import {
  AUTOSAVE_STORAGE_KEY,
  cancelPendingDraftSave,
  deserializeFlowProject,
  FlowProjectValidationError,
  initializeFlowPersistence,
  loadDraft,
  saveDraftNow,
  scheduleDraftSave,
  serializeFlowProject,
  validateFlowProject,
} from '../store/persistence';
import { useFlowStore } from '../store/useFlowStore';
import { createMemoryStorage, makeNode, makeProject, makeSticky } from './helpers';

describe('flow project persistence', () => {
  beforeEach(() => {
    cancelPendingDraftSave();
    useFlowStore.getState().newProject();
  });

  afterEach(() => {
    cancelPendingDraftSave();
    vi.useRealTimers();
  });

  it('rejects duplicate sticky-note and group ids', () => {
    const project = makeProject();
    project.annotations.stickyNotes.push({ ...project.annotations.stickyNotes[0] });
    project.annotations.groups.push({ ...project.annotations.groups[0] });

    const result = validateFlowProject(project);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('annotations.stickyNotes 中存在重复 id: sticky_a');
      expect(result.error).toContain('annotations.groups 中存在重复 id: group_a');
    }
  });

  it('rejects missing fields and invalid values', () => {
    const missingName = makeProject();
    delete (missingName.metadata as Partial<typeof missingName.metadata>).name;
    expect(validateFlowProject(missingName).ok).toBe(false);

    const invalidViewport = makeProject();
    invalidViewport.viewport.zoom = 0;
    expect(validateFlowProject(invalidViewport).ok).toBe(false);

    const invalidSticky = makeProject();
    invalidSticky.annotations.stickyNotes = [makeSticky('sticky_bad', 0, 0, { width: -1 })];
    expect(validateFlowProject(invalidSticky).ok).toBe(false);

    const invalidWorkspace = makeProject();
    invalidWorkspace.codeWorkspace = {
      syncMode: 'manual',
      manualCode: undefined as unknown as string,
      lastGeneratedCode: '',
    };
    expect(validateFlowProject(invalidWorkspace).ok).toBe(false);
  });

  it('rejects edges when the node list is empty', () => {
    const project = makeProject();
    project.graph.nodes = [];

    const result = validateFlowProject(project);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('graph.edges[0] 引用了不存在的节点');
  });

  it('rejects non-string rendered fields', () => {
    const project = makeProject();
    project.graph.nodes[0].data.description = { invalid: true } as unknown as string;
    project.graph.edges[0].label = { invalid: true } as unknown as string;
    project.annotations.groups[0].description = { invalid: true } as unknown as string;
    project.annotations.stickyNotes[0].author = { invalid: true } as unknown as string;

    const result = validateFlowProject(project);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('graph.nodes[0].data.description 必须是字符串');
      expect(result.error).toContain('graph.edges[0].label 必须是字符串');
      expect(result.error).toContain('annotations.groups[0].description 必须是字符串');
      expect(result.error).toContain('annotations.stickyNotes[0].author 必须是字符串');
    }
  });

  it('rejects invalid node and edge render fields', () => {
    const invalidNodeStyle = makeProject();
    invalidNodeStyle.graph.nodes[0].style = 'invalid' as unknown as Record<string, string | number>;
    const nodeStyleResult = validateFlowProject(invalidNodeStyle);
    expect(nodeStyleResult.ok).toBe(false);
    if (!nodeStyleResult.ok) expect(nodeStyleResult.error).toContain('graph.nodes[0].style 必须是普通对象');

    const invalidEdgeStyle = makeProject();
    invalidEdgeStyle.graph.edges[0].style = { opacity: Number.POSITIVE_INFINITY } as unknown as Record<string, string | number>;
    const edgeStyleResult = validateFlowProject(invalidEdgeStyle);
    expect(edgeStyleResult.ok).toBe(false);
    if (!edgeStyleResult.ok) expect(edgeStyleResult.error).toContain('graph.edges[0].style.opacity 必须是字符串或有限数值');

    const invalidEdgeFields = makeProject();
    invalidEdgeFields.graph.edges[0].type = 42 as unknown as string;
    invalidEdgeFields.graph.edges[0].animated = 'yes' as unknown as boolean;
    invalidEdgeFields.graph.edges[0].data = [] as unknown as Record<string, unknown>;
    const edgeFieldsResult = validateFlowProject(invalidEdgeFields);
    expect(edgeFieldsResult.ok).toBe(false);
    if (!edgeFieldsResult.ok) {
      expect(edgeFieldsResult.error).toContain('graph.edges[0].type 必须是字符串');
      expect(edgeFieldsResult.error).toContain('graph.edges[0].animated 必须是布尔值');
      expect(edgeFieldsResult.error).toContain('graph.edges[0].data 必须是普通对象');
    }
  });

  it('rejects id conflicts across renderable item types', () => {
    const project = makeProject();
    project.annotations.stickyNotes[0].id = project.graph.nodes[0].id;
    project.annotations.groups[0].memberStickyIds = [];

    const result = validateFlowProject(project);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('跨类型 id 冲突: node_a (node, sticky)');
  });

  it('rejects dangling group member references', () => {
    const project = makeProject();
    project.annotations.groups[0].memberNodeIds = ['missing_node'];
    project.annotations.groups[0].memberStickyIds = ['missing_sticky'];

    const result = validateFlowProject(project);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('annotations.groups[0].memberNodeIds 引用了不存在的节点: missing_node');
      expect(result.error).toContain('annotations.groups[0].memberStickyIds 引用了不存在的便利贴: missing_sticky');
    }
  });

  it('falls back to an empty project when a stored draft is invalid', () => {
    const project = makeProject();
    project.graph.nodes = [];
    const storage = createMemoryStorage({ [AUTOSAVE_STORAGE_KEY]: JSON.stringify(project) });
    useFlowStore.getState().addNode(makeNode('node_before_restore'));

    const dispose = initializeFlowPersistence(useFlowStore, { storage });

    expect(useFlowStore.getState().nodes).toEqual([]);
    expect(storage.read(AUTOSAVE_STORAGE_KEY)).toBeNull();
    dispose();
  });

  it('serializes and deserializes a complete project losslessly', () => {
    const project = makeProject();
    const json = serializeFlowProject(project);

    expect(JSON.parse(json)).toEqual(project);
    expect(deserializeFlowProject(json)).toEqual(project);
    expect(() => serializeFlowProject({ ...project, schemaVersion: '2.0.0' } as never))
      .toThrow(FlowProjectValidationError);
  });

  it('debounces draft saves and cancels pending writes', () => {
    vi.useFakeTimers();
    const storage = createMemoryStorage();
    const first = makeProject();
    const second = makeProject();
    second.metadata.name = '第二个项目';

    scheduleDraftSave(first, storage, 100);
    vi.advanceTimersByTime(99);
    expect(storage.read(AUTOSAVE_STORAGE_KEY)).toBeNull();

    vi.advanceTimersByTime(1);
    expect(loadDraft(storage)?.metadata.name).toBe(first.metadata.name);

    scheduleDraftSave(second, storage, 100);
    vi.advanceTimersByTime(50);
    cancelPendingDraftSave();
    vi.advanceTimersByTime(100);
    expect(loadDraft(storage)?.metadata.name).toBe(first.metadata.name);
  });

  it('restores a draft before subscribing and autosaves later changes', () => {
    vi.useFakeTimers();
    const storage = createMemoryStorage();
    const draft = makeProject();
    draft.metadata.name = '恢复的草稿';
    saveDraftNow(draft, storage);

    const dispose = initializeFlowPersistence(useFlowStore, { storage, delayMs: 50 });
    expect(useFlowStore.getState().metadata.name).toBe('恢复的草稿');

    useFlowStore.getState().setMetadata({ name: '更新后的项目' });
    vi.advanceTimersByTime(50);
    expect(loadDraft(storage)?.metadata.name).toBe('更新后的项目');

    dispose();
    useFlowStore.getState().setMetadata({ name: 'dispose 后' });
    vi.advanceTimersByTime(100);
    expect(loadDraft(storage)?.metadata.name).toBe('更新后的项目');
  });

  it('ignores malformed drafts and handles storage failures', () => {
    const storage = createMemoryStorage({ [AUTOSAVE_STORAGE_KEY]: '{invalid json' });
    expect(loadDraft(storage)).toBeNull();

    const throwingStorage = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
      removeItem: () => { throw new Error('blocked'); },
    };
    expect(saveDraftNow(makeProject(), throwingStorage)).toBe(false);
  });

  it('round-trips V2 rotation, port sides/offsets, edge styles, and keeps legacy files backward-compatible', () => {
    const project = makeProject();
    project.graph.nodes[0].rotation = 45;
    project.graph.nodes[0].data.outputs = [{ id: 'out', label: '输出', position: 'bottom', offset: 35 }];
    project.graph.edges[0].pathStyle = 'smoothstep';
    project.graph.edges[0].arrowStyle = 'both';
    project.graph.edges[0].dashed = true;
    project.graph.edges[0].strokeColor = '#2563eb';
    project.graph.edges[0].strokeWidth = 3;
    project.annotations.stickyNotes[0].rotation = 315;

    const json = serializeFlowProject(project);
    expect(deserializeFlowProject(json)).toEqual(project);

    // Legacy file without V2 fields & empty group member lists stays valid
    const legacy = makeProject();
    legacy.annotations.groups[0].memberNodeIds = [];
    legacy.annotations.groups[0].memberStickyIds = [];
    const legacyResult = validateFlowProject(legacy);
    expect(legacyResult.ok).toBe(true);
  });

  it('rejects invalid V2 rotation, port position/offset, and edge style fields', () => {
    const badNode = makeProject();
    badNode.graph.nodes[0].rotation = Number.POSITIVE_INFINITY;
    expect(validateFlowProject(badNode).ok).toBe(false);

    const badPort = makeProject();
    badPort.graph.nodes[0].data.outputs = [
      { id: 'out', position: 'diagonal' as never, offset: 150 },
    ];
    const portResult = validateFlowProject(badPort);
    expect(portResult.ok).toBe(false);
    if (!portResult.ok) {
      expect(portResult.error).toContain('position');
      expect(portResult.error).toContain('offset');
    }

    const badEdge = makeProject();
    badEdge.graph.edges[0].pathStyle = 'zigzag' as never;
    badEdge.graph.edges[0].arrowStyle = 'triple' as never;
    badEdge.graph.edges[0].dashed = 'yes' as unknown as boolean;
    badEdge.graph.edges[0].strokeWidth = 0;
    const edgeResult = validateFlowProject(badEdge);
    expect(edgeResult.ok).toBe(false);
    if (!edgeResult.ok) {
      expect(edgeResult.error).toContain('pathStyle');
      expect(edgeResult.error).toContain('arrowStyle');
      expect(edgeResult.error).toContain('dashed');
      expect(edgeResult.error).toContain('strokeWidth');
    }
  });

  it('registers and round-trips all 11 V2.2 flowchart, structured card, and custom nodes', () => {
    const newTypes = [
      'core.output',
      'core.merge',
      'core.shape.parallelogram',
      'core.shape.subprocess',
      'core.shape.document',
      'core.shape.callout',
      'core.card.table',
      'core.card.swimlane',
      'core.card.image',
      'core.card.code',
      'core.custom',
    ];
    expect(BUILT_IN_NODE_TYPES).toHaveLength(22);

    const project = makeProject();
    project.annotations.groups = [];
    project.graph.edges = [];
    project.annotations.itemNotes = {};
    project.graph.nodes = newTypes.map((type, index) => {
      const def = nodeRegistry.get(type);
      expect(def).toBeDefined();
      expect(def?.accentColor).toBeTruthy();
      expect(def?.iconKey).toBeTruthy();
      return nodeRegistry.createNode(type, { x: index * 220, y: 40 }, { id: `v22_${index}` });
    });

    const imageNode = project.graph.nodes.find((n) => n.type === 'core.card.image')!;
    imageNode.data.customProps.src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

    const json = serializeFlowProject(project);
    const restored = deserializeFlowProject(json);
    expect(restored.graph.nodes).toEqual(project.graph.nodes);

    const httpsImageProject = makeProject();
    httpsImageProject.graph.nodes = [
      nodeRegistry.createNode('core.card.image', { x: 0, y: 0 }, {
        id: 'img_https',
        data: { title: 'Arch', customProps: { src: 'https://example.com/arch.png', fit: 'cover', showCaption: false } },
      }),
    ];
    httpsImageProject.graph.edges = [];
    httpsImageProject.annotations.groups = [];
    httpsImageProject.annotations.itemNotes = {};
    expect(validateFlowProject(httpsImageProject).ok).toBe(true);
  });

  it('rejects unsafe image URIs and malformed V2.2 structured node customProps', () => {
    const baseWithNode = (type: string, customProps: Record<string, unknown>) => {
      const project = makeProject();
      project.graph.edges = [];
      project.annotations.groups = [];
      project.annotations.itemNotes = {};
      project.graph.nodes = [nodeRegistry.createNode(type, { x: 0, y: 0 }, { id: 'test_node', data: { title: type, customProps } })];
      return project;
    };

    expect(validateFlowProject(baseWithNode('core.card.image', { src: 'javascript:alert(1)' })).ok).toBe(false);
    expect(validateFlowProject(baseWithNode('core.card.image', { src: 'data:text/html,<script>1</script>' })).ok).toBe(false);
    expect(validateFlowProject(baseWithNode('core.card.image', { src: 'ftp://example.com/a.png' })).ok).toBe(false);
    expect(validateFlowProject(baseWithNode('core.card.image', { src: '', fit: 'stretch' })).ok).toBe(false);

    expect(validateFlowProject(baseWithNode('core.card.table', { rows: 'invalid' })).ok).toBe(false);
    expect(validateFlowProject(baseWithNode('core.card.table', { rows: [{ id: '', name: 'x', type: 'int', pk: 'yes' }] })).ok).toBe(false);

    expect(validateFlowProject(baseWithNode('core.card.swimlane', { orientation: 'diagonal' })).ok).toBe(false);
    expect(validateFlowProject(baseWithNode('core.card.swimlane', { lanes: [{ id: 'l1', title: 123 }] })).ok).toBe(false);

    expect(validateFlowProject(baseWithNode('core.card.code', { language: 'ruby', showLineNumbers: 'yes' })).ok).toBe(false);
    expect(validateFlowProject(baseWithNode('core.shape.callout', { tailDirection: 'center' })).ok).toBe(false);
    expect(validateFlowProject(baseWithNode('core.custom', { shapeVariant: 'star', badge: 42 })).ok).toBe(false);
  });
});
