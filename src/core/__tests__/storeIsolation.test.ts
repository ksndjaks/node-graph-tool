import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentApi } from '../agent/agentApi';
import {
  assertSafeWorkspacePath,
  computeFileHash,
  loadProjectFileWithHash,
  readWorkspaceBridgeConfig,
  resolveSafeWorkspacePath,
  writeBinaryFileAtomic,
  writeProjectFileAtomic,
} from '../agent/workspaceFs';
import type { WorkspaceFsError } from '../agent/workspaceFs';
import { extensionRegistry, nodeRegistry } from '../registry';
import { createFlowStore, useFlowStore } from '../store';
import { AUTOSAVE_STORAGE_KEY, cancelPendingDraftSave } from '../store/persistence';
import type { ExtensionPipelineResult } from '../engine/pipeline';
import type { FlowExtension } from '../types/extension';
import type { FlowProjectFile } from '../types/project';
import { createMemoryStorage, makeNode, makeProject } from './helpers';

const ISOLATED_EXTENSION_ID = 'test.isolation';
const TIMESTAMP = '2024-01-01T00:00:00.000Z';

function createIsolationExtension(): FlowExtension {
  return {
    id: ISOLATED_EXTENSION_ID,
    name: 'Isolation test extension',
    nodeTypes: [{ type: 'test.isolation.node', label: 'Isolation node' }],
    agentCapabilities: {
      exportCode: ({ nodes }) => ({
        ok: true,
        code: nodes.map((node) => node.id).join(','),
        language: 'text',
      }),
    },
  };
}

function projectWith(name: string, nodeIds: string[], enabledExtensions: string[] = []): FlowProjectFile {
  return {
    schemaVersion: '1.0.0',
    metadata: { id: `project_${name}`, name, createdAt: TIMESTAMP, updatedAt: TIMESTAMP, enabledExtensions },
    viewport: { x: 0, y: 0, zoom: 1 },
    graph: { nodes: nodeIds.map((id, index) => makeNode(id, index * 260, 0)), edges: [] },
    annotations: { stickyNotes: [], groups: [], itemNotes: {} },
    extensionData: {},
  };
}

function emptyEvaluation(): ExtensionPipelineResult {
  return { values: {}, nodeResults: {}, edgeResults: {}, metrics: {}, errors: [], extensionResults: {} };
}

function unregisterGlobalTestExtension(): void {
  const extension = extensionRegistry.get(ISOLATED_EXTENSION_ID);
  for (const definition of extension?.nodeTypes ?? []) nodeRegistry.unregister(definition.type);
  extensionRegistry.unregister(ISOLATED_EXTENSION_ID);
}

describe('isolated flow store (V2.4 无头多项目隔离)', () => {
  afterEach(() => {
    cancelPendingDraftSave();
    unregisterGlobalTestExtension();
  });

  it('两个隔离实例的扩展启用、求值、历史与手工代码零串扰', () => {
    const extension = createIsolationExtension();
    const storeA = createFlowStore({ isolated: true });
    const storeB = createFlowStore({ isolated: true });
    storeA.getState().registerExtension(extension);
    storeB.getState().registerExtension(extension);

    expect(storeA.getState().importProject(projectWith('generic', ['a1', 'a2'])).ok).toBe(true);
    expect(storeB.getState().importProject(projectWith('deep-learning', ['b1'], [ISOLATED_EXTENSION_ID])).ok).toBe(true);

    // 启用状态只属于各自 metadata；全局注册表启用位从未被隔离实例改写
    expect(storeA.getState().metadata.enabledExtensions).toEqual([]);
    expect(storeB.getState().metadata.enabledExtensions).toEqual([ISOLATED_EXTENSION_ID]);
    expect(extensionRegistry.isEnabled(ISOLATED_EXTENSION_ID)).toBe(false);

    const evaluationA = emptyEvaluation();
    const evaluationB = emptyEvaluation();
    storeA.getState().setEvaluation(evaluationA);
    storeB.getState().setEvaluation(evaluationB);
    expect(storeA.getState().evaluation).toBe(evaluationA);
    expect(storeB.getState().evaluation).toBe(evaluationB);

    storeA.getState().addNode(makeNode('a3', 600, 0));
    expect(storeA.getState().nodes.map((node) => node.id)).toEqual(['a1', 'a2', 'a3']);
    expect(storeB.getState().nodes.map((node) => node.id)).toEqual(['b1']);
    expect(storeB.getState().undoStack).toHaveLength(0);

    storeA.getState().undo();
    expect(storeA.getState().nodes.map((node) => node.id)).toEqual(['a1', 'a2']);
    expect(storeB.getState().nodes.map((node) => node.id)).toEqual(['b1']);

    storeA.getState().setCodeWorkspace({ syncMode: 'manual', manualCode: '# project A', lastGeneratedCode: '' });
    storeB.getState().setCodeWorkspace({ syncMode: 'auto', manualCode: null, lastGeneratedCode: 'generated B' });
    expect(storeA.getState().codeWorkspace?.manualCode).toBe('# project A');
    expect(storeB.getState().codeWorkspace?.lastGeneratedCode).toBe('generated B');

    // 浏览器单例（全局 Store）完全未被隔离实例污染
    expect(useFlowStore.getState().nodes).toEqual([]);
    expect(useFlowStore.getState().metadata.enabledExtensions).toEqual([]);
    expect(useFlowStore.getState().codeWorkspace).toBeUndefined();
  });

  it('createAgentApi({ store }) 的全部读写只落在注入实例上', async () => {
    const storeA = createFlowStore({ isolated: true });
    const storeB = createFlowStore({ isolated: true });
    expect(storeA.getState().importProject(projectWith('A', ['a1'])).ok).toBe(true);
    expect(storeB.getState().importProject(projectWith('B', ['b1'])).ok).toBe(true);

    const apiA = createAgentApi({ store: storeA, isolated: true });
    const apiB = createAgentApi({ store: storeB, isolated: true });

    const builtA = apiA.buildDiagram({
      name: 'A',
      autoLayout: false,
      nodes: [{ id: 'a2', type: 'core.process', position: { x: 260, y: 0 } }],
    });
    expect(builtA.ok).toBe(true);
    expect(storeA.getState().nodes.map((node) => node.id)).toEqual(['a2']);
    expect(storeB.getState().nodes.map((node) => node.id)).toEqual(['b1']);
    expect(useFlowStore.getState().nodes).toEqual([]);

    const summaryA = apiA.getGraphSummary();
    const summaryB = apiB.getGraphSummary();
    expect(summaryA.metadata.name).toBe('A');
    expect(summaryB.metadata.name).toBe('B');
    expect(summaryA.documentRevision).toBe(storeA.getState().documentRevision);
    expect(apiA.lintLayout().report.countsByCode.NODE_OVERLAP).toBe(0);

    // 无头模式没有 DOM：截图必须显式失败，不得静默读取全局 Store 或画布
    const captured = await apiA.capturePreviewPng({ target: 'canvas2d' });
    expect(captured.ok).toBe(false);
    if (!captured.ok) expect(captured.code).toBe('INTERNAL_ERROR');
  });

  it('已启用扩展按 store metadata 解析，全局启用位不再影响判定', async () => {
    const storeWithExtension = createFlowStore({ isolated: true });
    storeWithExtension.getState().registerExtension(createIsolationExtension());
    expect(storeWithExtension.getState().importProject(
      projectWith('dl', ['d1'], [ISOLATED_EXTENSION_ID]),
    ).ok).toBe(true);

    const storeWithout = createFlowStore({ isolated: true });
    expect(storeWithout.getState().importProject(projectWith('plain', ['p1'])).ok).toBe(true);

    // 全局启用位为 true（模拟浏览器标签页），隔离实例仍按自己的 metadata 判定
    extensionRegistry.setEnabled(ISOLATED_EXTENSION_ID, true);

    const apiWith = createAgentApi({ store: storeWithExtension, isolated: true });
    const apiWithout = createAgentApi({ store: storeWithout, isolated: true });

    const enabled = await apiWith.exportCode();
    expect(enabled).toMatchObject({ ok: true, extensionId: ISOLATED_EXTENSION_ID });
    if (enabled.ok) expect(enabled.code).toBe('d1');

    const refused = await apiWithout.exportCode();
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.code).toBe('EXTENSION_UNAVAILABLE');

    const capsWith = apiWith.getCapabilities();
    const capsWithout = apiWithout.getCapabilities();
    expect(capsWith.extensions.find((item) => item.id === ISOLATED_EXTENSION_ID)?.enabled).toBe(true);
    expect(capsWithout.extensions.find((item) => item.id === ISOLATED_EXTENSION_ID)?.enabled).toBe(false);

    // 定义与节点类型是共享只读注册表：两个实例都能看到该节点类型
    expect(nodeRegistry.get('test.isolation.node')).toBeDefined();
    extensionRegistry.setEnabled(ISOLATED_EXTENSION_ID, false);
  });

  it('隔离实例不读写 localStorage 草稿，显式传入 storage 时仍可用', () => {
    const store = createFlowStore({ isolated: true });
    expect(store.getState().saveDraft()).toBe(false);
    const restored = store.getState().restoreDraft();
    expect(restored.ok).toBe(false);
    if (!restored.ok) expect(restored.error).toContain('隔离实例');

    const storage = createMemoryStorage();
    expect(store.getState().importProject(projectWith('draft', ['x1'])).ok).toBe(true);
    expect(store.getState().saveDraft(storage)).toBe(true);
    expect(storage.read(AUTOSAVE_STORAGE_KEY)).toContain('x1');
  });

  it('隔离实例共享只读定义注册表，重复注册幂等且卸载不动全局定义', () => {
    const extension = createIsolationExtension();
    const storeA = createFlowStore({ isolated: true });
    const storeB = createFlowStore({ isolated: true });
    storeA.getState().registerExtension(extension);
    storeB.getState().registerExtension(extension);
    expect(extensionRegistry.get(ISOLATED_EXTENSION_ID)?.name).toBe(extension.name);
    expect(nodeRegistry.get('test.isolation.node')?.label).toBe('Isolation node');

    storeB.getState().toggleExtension(ISOLATED_EXTENSION_ID, true);
    expect(storeB.getState().metadata.enabledExtensions).toEqual([ISOLATED_EXTENSION_ID]);
    storeB.getState().unregisterExtension(ISOLATED_EXTENSION_ID);
    expect(storeB.getState().metadata.enabledExtensions).toEqual([]);
    expect(extensionRegistry.get(ISOLATED_EXTENSION_ID)).toBeDefined();
    expect(nodeRegistry.get('test.isolation.node')).toBeDefined();
  });

  it('两个隔离实例可并行推进互不阻塞', async () => {
    const storeA = createFlowStore({ isolated: true });
    const storeB = createFlowStore({ isolated: true });
    storeA.getState().registerExtension(createIsolationExtension());
    storeB.getState().registerExtension(createIsolationExtension());
    storeA.getState().importProject(projectWith('A', ['a1'], [ISOLATED_EXTENSION_ID]));
    storeB.getState().importProject(projectWith('B', ['b1'], [ISOLATED_EXTENSION_ID]));

    const apiA = createAgentApi({ store: storeA, isolated: true });
    const apiB = createAgentApi({ store: storeB, isolated: true });
    const [codeA, codeB] = await Promise.all([apiA.exportCode(), apiB.exportCode()]);
    expect(codeA.ok && codeA.code).toBe('a1');
    expect(codeB.ok && codeB.code).toBe('b1');
  });

  it('隔离实例的元数据与历史初始状态相互独立', () => {
    const storeA = createFlowStore({ isolated: true });
    const storeB = createFlowStore({ isolated: true });
    storeA.getState().setMetadata({ name: 'only A' });
    expect(storeA.getState().metadata.name).toBe('only A');
    expect(storeB.getState().metadata.name).not.toBe('only A');
    expect(storeA.getState().undoStack).not.toBe(storeB.getState().undoStack);
    expect(storeA.getState().metadata).not.toBe(storeB.getState().metadata);
  });

  it('默认（非隔离）实例仍同步全局启用位，隔离语义是显式选择', () => {
    const store = createFlowStore();
    store.getState().registerExtension(createIsolationExtension());
    expect(store.getState().importProject(projectWith('browser', ['b1'], [ISOLATED_EXTENSION_ID])).ok).toBe(true);
    expect(store.getState().nodes.length).toBeGreaterThan(0);
    // 浏览器单例行为不变：启用位同步写回全局注册表
    expect(extensionRegistry.isEnabled(ISOLATED_EXTENSION_ID)).toBe(true);
    expect(useFlowStore.getState).toBeTypeOf('function');
  });
});

describe('workspaceFs 沙箱与原子写入', () => {
  let workspaceRoot: string;
  let outsideRoot: string;

  beforeEach(() => {
    workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'node-graph-ws-'));
    outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'node-graph-outside-'));
  });

  afterEach(() => {
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
    fs.rmSync(outsideRoot, { recursive: true, force: true });
  });

  function captureError(run: () => unknown): WorkspaceFsError {
    try {
      run();
    } catch (error) {
      return error as WorkspaceFsError;
    }
    throw new Error('expected a WorkspaceFsError');
  }

  function onDiskHash(target: string): string {
    return computeFileHash(fs.readFileSync(target));
  }

  it('computeFileHash 与 SHA-256 标准向量一致', () => {
    expect(computeFileHash('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(computeFileHash('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(computeFileHash(new TextEncoder().encode('abc'))).toBe(computeFileHash('abc'));
  });

  it('拒绝 ../ 越界与符号链接逃逸', () => {
    expect(resolveSafeWorkspacePath(workspaceRoot, 'src/app.flow.json')).toMatchObject({ ok: true });
    expect(resolveSafeWorkspacePath(workspaceRoot, '../escape.flow.json')).toMatchObject({
      ok: false,
      code: 'PATH_OUTSIDE_WORKSPACE',
    });

    fs.writeFileSync(path.join(outsideRoot, 'secret.json'), '{}');
    fs.symlinkSync(path.join(outsideRoot, 'secret.json'), path.join(workspaceRoot, 'leak.json'));
    expect(resolveSafeWorkspacePath(workspaceRoot, 'leak.json')).toMatchObject({
      ok: false,
      code: 'PATH_OUTSIDE_WORKSPACE',
    });

    // 不存在的目标文件经由「指向工作区外的符号链接父目录」逃逸
    fs.symlinkSync(outsideRoot, path.join(workspaceRoot, 'escape-dir'));
    expect(resolveSafeWorkspacePath(workspaceRoot, 'escape-dir/new.flow.json')).toMatchObject({
      ok: false,
      code: 'PATH_OUTSIDE_WORKSPACE',
    });

    // 指向工作区内部的符号链接仍然允许
    fs.mkdirSync(path.join(workspaceRoot, 'real-dir'));
    fs.symlinkSync(path.join(workspaceRoot, 'real-dir'), path.join(workspaceRoot, 'alias-dir'));
    const inside = resolveSafeWorkspacePath(workspaceRoot, 'alias-dir/new.flow.json');
    expect(inside.ok).toBeTruthy();
    if (inside.ok) expect(inside.path.startsWith(fs.realpathSync(workspaceRoot))).toBe(true);

    expect(() => assertSafeWorkspacePath(workspaceRoot, '../escape.flow.json')).toThrowError(/越界/);
  });

  it('读取项目文件时哈希与正文来自同一字节快照', () => {
    const project = makeProject();
    const target = path.join(workspaceRoot, 'demo.flow.json');
    fs.writeFileSync(target, JSON.stringify(project, null, 2));

    const loaded = loadProjectFileWithHash(target);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.hash).toBe(onDiskHash(target));
    expect(loaded.fileHash).toBe(loaded.hash);
    expect(loaded.project.graph.nodes).toHaveLength(project.graph.nodes.length);
    expect(loaded.text).toContain(project.metadata.name);

    expect(loadProjectFileWithHash(path.join(workspaceRoot, 'missing.flow.json'))).toMatchObject({
      ok: false,
      code: 'READ_FAILED',
    });

    fs.writeFileSync(path.join(workspaceRoot, 'broken.flow.json'), '{ not json');
    expect(loadProjectFileWithHash(path.join(workspaceRoot, 'broken.flow.json'))).toMatchObject({
      ok: false,
      code: 'INVALID_PROJECT',
    });

    expect(loadProjectFileWithHash('../outside.flow.json', { workspaceRoot })).toMatchObject({
      ok: false,
      code: 'PATH_OUTSIDE_WORKSPACE',
    });
  });

  it('原子写入：创建、覆盖、createOnly 与哈希守卫', async () => {
    const project = makeProject();
    const target = path.join(workspaceRoot, 'nested', 'demo.flow.json');

    const created = await writeProjectFileAtomic({ path: target, project, workspaceRoot });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.created).toBe(true);
    expect(created.previousHash).toBeNull();
    expect(created.hash).toBe(onDiskHash(created.path));
    expect(created.fileHash).toBe(created.hash);
    expect(created.currentHash).toBe(created.hash);
    expect(fs.readdirSync(path.dirname(created.path))).toEqual(['demo.flow.json']);

    const secondProject = { ...project, metadata: { ...project.metadata, name: 'v2' } };
    const overwritten = await writeProjectFileAtomic({ path: target, project: secondProject, workspaceRoot });
    expect(overwritten.ok).toBe(true);
    if (!overwritten.ok) return;
    expect(overwritten.created).toBe(false);
    expect(overwritten.previousHash).toBe(created.hash);

    const guarded = await writeProjectFileAtomic({ path: target, project, workspaceRoot, createOnly: true });
    expect(guarded).toMatchObject({ ok: false, code: 'FILE_EXISTS' });
    if (!guarded.ok) expect(guarded.currentHash).toBe(overwritten.hash);

    const conflicting = await writeProjectFileAtomic({
      path: target,
      project,
      workspaceRoot,
      expectedHash: '0'.repeat(64),
    });
    expect(conflicting).toMatchObject({ ok: false, code: 'HASH_CONFLICT' });
    if (!conflicting.ok) expect(conflicting.currentHash).toBe(overwritten.hash);
    expect(onDiskHash(target)).toBe(overwritten.hash);

    const matched = await writeProjectFileAtomic({
      path: target,
      project,
      workspaceRoot,
      expectedHash: overwritten.hash,
    });
    expect(matched.ok).toBe(true);
  });

  it('写入同样受工作区沙箱约束', async () => {
    const project = makeProject();
    const blocked = await writeProjectFileAtomic({
      path: '../escape.flow.json',
      project,
      workspaceRoot,
    });
    expect(blocked).toMatchObject({ ok: false, code: 'PATH_OUTSIDE_WORKSPACE' });
    expect(fs.existsSync(path.join(path.dirname(workspaceRoot), 'escape.flow.json'))).toBe(false);
  });

  it('锁被占用时超时返回 LOCK_TIMEOUT，过期锁可自动接管', async () => {
    const project = makeProject();
    const target = path.join(workspaceRoot, 'locked.flow.json');
    const lockPath = `${target}.lock`;

    fs.writeFileSync(lockPath, JSON.stringify({ pid: 1 }));
    const timedOut = await writeProjectFileAtomic({
      path: target,
      project,
      workspaceRoot,
      lockTimeoutMs: 40,
      lockPollMs: 5,
      lockStaleMs: 0,
    });
    expect(timedOut).toMatchObject({ ok: false, code: 'LOCK_TIMEOUT' });
    expect(fs.existsSync(target)).toBe(false);
    fs.unlinkSync(lockPath);

    fs.writeFileSync(lockPath, JSON.stringify({ pid: 1 }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const recovered = await writeProjectFileAtomic({
      path: target,
      project,
      workspaceRoot,
      lockTimeoutMs: 500,
      lockPollMs: 5,
      lockStaleMs: 1,
    });
    expect(recovered.ok).toBe(true);
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('并发写入只有一个胜者，失败方拿到 HASH_CONFLICT', async () => {
    const project = makeProject();
    const target = path.join(workspaceRoot, 'race.flow.json');
    const seed = await writeProjectFileAtomic({ path: target, project, workspaceRoot });
    expect(seed.ok).toBe(true);
    if (!seed.ok) return;

    const variant = (name: string) => ({ ...project, metadata: { ...project.metadata, name } });
    const results = await Promise.all([
      writeProjectFileAtomic({ path: target, project: variant('writer-1'), workspaceRoot, expectedHash: seed.hash }),
      writeProjectFileAtomic({ path: target, project: variant('writer-2'), workspaceRoot, expectedHash: seed.hash }),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    const failure = results.find((result) => !result.ok);
    expect(failure).toBeDefined();
    if (failure && !failure.ok) expect(failure.code).toBe('HASH_CONFLICT');

    const after = loadProjectFileWithHash(target);
    expect(after.ok).toBe(true);
    if (after.ok) {
      expect(['writer-1', 'writer-2']).toContain(after.project.metadata.name);
      expect(fs.readdirSync(workspaceRoot).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    }
  });

  it('二进制写入与 createOnly 覆盖保护', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const written = await writeBinaryFileAtomic({ path: 'preview.png', bytes, workspaceRoot });
    expect(written.ok).toBe(true);
    if (!written.ok) return;
    expect([...fs.readFileSync(written.path)]).toEqual([...bytes]);
    expect(written.hash).toBe(computeFileHash(bytes));

    const again = await writeBinaryFileAtomic({ path: 'preview.png', bytes, workspaceRoot, createOnly: true });
    expect(again).toMatchObject({ ok: false, code: 'FILE_EXISTS' });
  });

  it('Bridge 配置读取只接受回环地址并给出精确错误码', () => {
    const configPath = path.join(workspaceRoot, '.agent-bridge.json');
    fs.writeFileSync(configPath, JSON.stringify({
      host: '127.0.0.1',
      port: 5173,
      url: 'http://127.0.0.1:5173',
      token: 'loopback-token',
      pid: 42,
    }));

    const config = readWorkspaceBridgeConfig(configPath);
    expect(config).toMatchObject({ host: '127.0.0.1', port: 5173, url: 'http://127.0.0.1:5173', pid: 42 });
    expect(config.token).toBe('loopback-token');
    expect(readWorkspaceBridgeConfig(configPath, { workspaceRoot }).url).toBe('http://127.0.0.1:5173');

    fs.writeFileSync(configPath, JSON.stringify({
      host: '10.0.0.5',
      port: 5173,
      url: 'http://10.0.0.5:5173',
      token: 'remote-token',
    }));
    expect(captureError(() => readWorkspaceBridgeConfig(configPath)).code).toBe('BRIDGE_NOT_LOOPBACK');

    fs.writeFileSync(configPath, '{ broken');
    expect(captureError(() => readWorkspaceBridgeConfig(configPath)).code).toBe('BRIDGE_CONFIG_INVALID');

    fs.unlinkSync(configPath);
    expect(captureError(() => readWorkspaceBridgeConfig(configPath)).code).toBe('BRIDGE_CONFIG_MISSING');

    // 配置文件本体是逃逸符号链接时，带 workspaceRoot 的读取必须拒绝
    const outsideConfig = path.join(outsideRoot, 'bridge.json');
    fs.writeFileSync(outsideConfig, JSON.stringify({
      host: '127.0.0.1',
      port: 5173,
      url: 'http://127.0.0.1:5173',
      token: 'leak',
    }));
    fs.symlinkSync(outsideConfig, configPath);
    const leak = captureError(() => readWorkspaceBridgeConfig(configPath, { workspaceRoot }));
    expect(leak.code).toBe('PATH_OUTSIDE_WORKSPACE');
  });
});
