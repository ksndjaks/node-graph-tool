import fs from 'node:fs';
import os from 'node:os';
import process from 'node:process';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  CORE_TECHNICAL_PRESETS,
  getCorePreset,
  listCorePresets,
} from '../presets';
import { lintLayout } from '../agent/layoutLinter';
import { LAYOUT_SCORE_PROFILES, scoreLayoutQuality } from '../agent/layoutScore';
import { deserializeFlowProject, serializeFlowProject } from '../store/persistence';
import { runAgentCli, sha256Hex, type CliIo } from '../../../scripts/agent-cli';

const ROOT = process.cwd();
const SPEC_PATH = path.join(ROOT, 'example/llama-decode-flow.spec.json');
const FLOW_PATH = path.join(ROOT, 'example/llama-decode-flow.flow.json');
const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function createDiskIo(): { io: CliIo; stdout: string[]; stderr: string[]; last: <T = Record<string, unknown>>() => T } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stdout: (text) => stdout.push(text),
    stderr: (text) => stderr.push(text),
    readFile: (filePath) => fs.readFileSync(filePath, 'utf8'),
    writeFile: (filePath, content) => {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, content, 'utf8');
    },
    readFileBytes: (filePath) => fs.readFileSync(filePath),
  };
  return {
    io,
    stdout,
    stderr,
    last: <T,>() => JSON.parse(stdout[stdout.length - 1] ?? '{}') as T,
  };
}

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ngt-presets-'));
  tempDirs.push(dir);
  return dir;
}

const EXPECTED_NODE_IDS: Record<string, string[]> = {
  'preset-microservices': ['svc_client', 'svc_gateway', 'svc_auth', 'svc_orders', 'svc_payments', 'svc_catalog', 'svc_bus', 'svc_worker', 'svc_orders_db'],
  'preset-database-er': ['er_users', 'er_orders', 'er_order_items', 'er_payments', 'er_products'],
  'preset-network-topology': ['net_internet', 'net_firewall', 'net_lb', 'net_web1', 'net_web2', 'net_app', 'net_db', 'net_cache'],
  'preset-cicd-pipeline': ['cicd_checkout', 'cicd_install', 'cicd_test', 'cicd_image', 'cicd_push', 'cicd_deploy', 'cicd_smoke', 'cicd_canary', 'cicd_promote', 'cicd_rollback'],
  'preset-llm-inference': ['llm_prompt', 'llm_tokenizer', 'llm_decoder', 'llm_logits', 'llm_sampler', 'llm_answer', 'llm_fallback'],
  'preset-agent-collaboration': ['agent_user', 'agent_orchestrator', 'agent_planner', 'agent_researcher', 'agent_critic', 'agent_tools', 'agent_executor', 'agent_memory', 'agent_output'],
  'preset-rag-pipeline': ['rag_docs', 'rag_chunker', 'rag_embedder', 'rag_vector_db', 'rag_question', 'rag_retriever', 'rag_reranker', 'rag_prompt', 'rag_llm', 'rag_answer'],
};

describe('核心技术图模板注册表', () => {
  it('登记 7 套技术图模板且元数据完整', () => {
    expect(CORE_TECHNICAL_PRESETS).toHaveLength(7);
    expect(listCorePresets()).toHaveLength(7);
    const ids = CORE_TECHNICAL_PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(Object.keys(EXPECTED_NODE_IDS));
    for (const preset of CORE_TECHNICAL_PRESETS) {
      expect(preset.name.length).toBeGreaterThan(0);
      expect(preset.description.length).toBeGreaterThan(0);
      expect(preset.category.length).toBeGreaterThan(0);
      expect(LAYOUT_SCORE_PROFILES).toContain(preset.recommendedProfile);
      expect(typeof preset.create).toBe('function');
    }
    for (const summary of listCorePresets()) {
      expect(summary).not.toHaveProperty('create');
      expect(summary).not.toHaveProperty('spec');
    }
    expect(getCorePreset('preset-rag-pipeline')?.id).toBe('preset-rag-pipeline');
    expect(getCorePreset('preset-does-not-exist')).toBeUndefined();
  });

  it('每个工厂返回独立副本，节点/端口/分组数组零共享', () => {
    for (const preset of CORE_TECHNICAL_PRESETS) {
      const original = preset.create();
      const originalTitle = String(original.graph.nodes[0].data.title ?? '');
      const originalNodeCount = original.graph.nodes.length;
      const originalGroupMembers = [...(original.annotations.groups[0]?.memberNodeIds ?? [])];
      const originalStickyContent = original.annotations.stickyNotes[0]?.content ?? '';

      const mutated = preset.create();
      mutated.graph.nodes[0].data.title = 'MUTATED_TITLE';
      mutated.graph.nodes[0].position = { x: -999, y: -999 };
      mutated.graph.nodes.splice(1, 1);
      if (mutated.annotations.groups[0]) mutated.annotations.groups[0].memberNodeIds.push('ghost');
      if (mutated.annotations.stickyNotes[0]) mutated.annotations.stickyNotes[0].content = 'MUTATED';

      const fresh = preset.create();
      expect(fresh).not.toBe(mutated);
      expect(fresh.graph.nodes).not.toBe(mutated.graph.nodes);
      expect(fresh.graph.nodes[0].data.title).toBe(originalTitle);
      expect(fresh.graph.nodes.length).toBe(originalNodeCount);
      expect(fresh.annotations.groups[0]?.memberNodeIds ?? []).toEqual(originalGroupMembers);
      expect(fresh.annotations.groups[0]?.memberNodeIds ?? []).not.toContain('ghost');
      expect(fresh.annotations.stickyNotes[0]?.content ?? '').toBe(originalStickyContent);
    }
  });

  it('使用稳定语义节点 ID，重复加载不变', () => {
    for (const preset of CORE_TECHNICAL_PRESETS) {
      const first = preset.create().graph.nodes.map((node) => node.id);
      const second = preset.create().graph.nodes.map((node) => node.id);
      expect(first).toEqual(second);
      expect(first).toEqual(EXPECTED_NODE_IDS[preset.id]);
      expect(new Set(first).size).toBe(first.length);

      const project = preset.create();
      const nodeIds = new Set(first);
      const stickyIds = new Set(project.annotations.stickyNotes.map((note) => note.id));
      for (const edge of project.graph.edges) {
        expect(nodeIds.has(edge.source), `${preset.id} edge ${edge.id} source`).toBe(true);
        expect(nodeIds.has(edge.target), `${preset.id} edge ${edge.id} target`).toBe(true);
      }
      for (const group of project.annotations.groups) {
        for (const memberId of group.memberNodeIds) {
          expect(nodeIds.has(memberId), `${preset.id} group ${group.id} member ${memberId}`).toBe(true);
        }
        for (const memberId of group.memberStickyIds) {
          expect(stickyIds.has(memberId), `${preset.id} group ${group.id} sticky ${memberId}`).toBe(true);
        }
      }
    }
  });

  it('默认权重与推荐 profile 下均零诊断、零重叠、评分达到 88 分门槛', () => {
    for (const preset of CORE_TECHNICAL_PRESETS) {
      const project = preset.create();
      const report = lintLayout(project);
      expect(report.errorCount, `${preset.id} lint errors`).toBe(0);
      expect(report.countsByCode.NODE_OVERLAP ?? 0, `${preset.id} overlap diagnostics`).toBe(0);
      for (const profile of ['default', preset.recommendedProfile] as const) {
        const score = scoreLayoutQuality(project, { profile });
        expect(score.profile).toBe(profile);
        expect(score.score, `${preset.id}@${profile}`).toBeGreaterThanOrEqual(88);
        expect(score.lint.errorCount).toBe(0);
        expect(score.metrics.overlaps).toBe(0);
        expect(['A', 'B']).toContain(score.grade);
      }
    }
  });
});


describe('llama-decode-flow 示例基准', () => {
  const spec = JSON.parse(fs.readFileSync(SPEC_PATH, 'utf8')) as {
    nodes: Array<{ id: string; type: string; title: string; position: { x: number; y: number } }>;
    edges: Array<{ id: string; source: string; target: string }>;
    groups: Array<{ id: string; memberNodeIds: string[]; title: string }>;
    stickyNotes: Array<{ id: string; content: string }>;
  };
  const flow = deserializeFlowProject(fs.readFileSync(FLOW_PATH, 'utf8'));

  it('spec 与 flow 的节点 ID、类型、标题、坐标及边拓扑逐项一致', () => {
    expect(flow.graph.nodes.map((node) => node.id)).toEqual(spec.nodes.map((node) => node.id));
    expect(flow.graph.nodes.map((node) => node.type)).toEqual(spec.nodes.map((node) => node.type));
    expect(flow.graph.nodes.map((node) => String(node.data.title ?? ''))).toEqual(spec.nodes.map((node) => node.title));
    expect(flow.graph.nodes.map((node) => ({ x: node.position.x, y: node.position.y }))).toEqual(spec.nodes.map((node) => node.position));
    expect(flow.graph.edges.map((edge) => `${edge.id}:${edge.source}->${edge.target}`).sort())
      .toEqual(spec.edges.map((edge) => `${edge.id}:${edge.source}->${edge.target}`).sort());
    const specGroups = new Map(spec.groups.map((group) => [group.id, [...group.memberNodeIds].sort()]));
    for (const group of flow.annotations.groups) {
      expect(specGroups.get(group.id), `group ${group.id}`).toEqual([...group.memberNodeIds].sort());
    }
    expect(flow.annotations.groups.length).toBe(spec.groups.length);
    expect(flow.annotations.stickyNotes.map((note) => note.content)).toEqual(spec.stickyNotes.map((note) => note.content));
  });

  it('示例项目零诊断，默认与 flowchart 评分均达到 88 分', () => {
    const report = lintLayout(flow);
    expect(report.issueCount).toBe(0);
    for (const profile of ['default', 'flowchart'] as const) {
      const score = scoreLayoutQuality(flow, { profile });
      expect(score.score).toBeGreaterThanOrEqual(88);
      expect(score.lint.errorCount).toBe(0);
    }
  });
});

describe('CLI presets / score / auto-fix', () => {
  it('presets 命令列出 7 套核心模板与深度学习扩展预设', async () => {
    const { io, last } = createDiskIo();
    const code = await runAgentCli(['presets'], io);
    expect(code).toBe(0);
    const payload = last<{
      total: number;
      corePresets: Array<{ id: string; name: string; recommendedProfile: string }>;
      extensions: Array<{ id: string; presets: Array<{ id: string }> }>;
    }>();
    expect(payload.corePresets.map((preset) => preset.id)).toEqual(CORE_TECHNICAL_PRESETS.map((preset) => preset.id));
    expect(payload.total).toBe(7 + payload.extensions.flatMap((extension) => extension.presets).length);
    const deepLearning = payload.extensions.find((extension) => extension.id === 'deep-learning');
    expect(deepLearning?.presets.length).toBe(3);
  });

  it('score 未达到 --min-score 时返回非零退出码并保留结构化评分', async () => {
    const { io, last } = createDiskIo();
    const passCode = await runAgentCli(['score', '--in', FLOW_PATH, '--min-score', '90'], io);
    expect(passCode).toBe(0);
    const pass = last<{ score: number; meetsMinScore: boolean; grade: string }>();
    expect(pass.meetsMinScore).toBe(true);
    expect(pass.score).toBeGreaterThanOrEqual(90);

    const dir = makeTempDir();
    const dirtyPath = path.join(dir, 'dirty-score.flow.json');
    const dirty = deserializeFlowProject(fs.readFileSync(FLOW_PATH, 'utf8'));
    const batch = dirty.graph.nodes.find((node) => node.id === 'ld_batch');
    const memory = dirty.graph.nodes.find((node) => node.id === 'ld_memory');
    memory!.position = { x: batch!.position.x + 60, y: batch!.position.y + 40 };
    fs.writeFileSync(dirtyPath, serializeFlowProject(dirty), 'utf8');
    const failCode = await runAgentCli(['score', '--in', dirtyPath, '--min-score', '95'], io);
    expect(failCode).toBe(1);
    const failed = last<{ score: number; meetsMinScore: boolean; minScore: number }>();
    expect(failed.meetsMinScore).toBe(false);
    expect(failed.minScore).toBe(95);
    expect(failed.score).toBeLessThan(95);
  });

  it('auto-fix 预演不写盘；实际修复收敛且二次运行零改动；哈希过期立即冲突', async () => {
    const dir = makeTempDir();
    const target = path.join(dir, 'dirty.flow.json');
    const project = deserializeFlowProject(fs.readFileSync(FLOW_PATH, 'utf8'));
    const batch = project.graph.nodes.find((node) => node.id === 'ld_batch');
    const memory = project.graph.nodes.find((node) => node.id === 'ld_memory');
    expect(batch && memory).toBeTruthy();
    memory!.position = { x: batch!.position.x + 60, y: batch!.position.y + 40 };
    fs.writeFileSync(target, serializeFlowProject(project), 'utf8');
    const dirtyHash = sha256Hex(fs.readFileSync(target));
    expect(lintLayout(project).issueCount).toBeGreaterThan(0);

    const { io, last } = createDiskIo();
    expect(await runAgentCli(['auto-fix', '--in', target, '--dry-run'], io)).toBe(0);
    const dry = last<{ dryRun: boolean; changed: boolean; wouldWrite: boolean; written: boolean }>();
    expect(dry).toMatchObject({ dryRun: true, changed: true, wouldWrite: true, written: false });
    expect(sha256Hex(fs.readFileSync(target))).toBe(dirtyHash);

    expect(await runAgentCli(['auto-fix', '--in', target, '--dry-run', '--max-iterations', '99'], io)).toBe(0);
    const capped = last<{ maxIterations: number; dryRun: boolean; changed: boolean }>();
    expect(capped).toMatchObject({ dryRun: true, changed: true, maxIterations: 20 });

    expect(await runAgentCli(['auto-fix', '--in', target, '--dry-run', '--no-resize'], io)).toBe(0);
    const noResize = last<{ dryRun: boolean; changed: boolean; written: boolean }>();
    expect(noResize).toMatchObject({ dryRun: true, changed: true, written: false });

    expect(await runAgentCli(['auto-fix', '--in', target], io)).toBe(0);
    const real = last<{ dryRun: boolean; changed: boolean; written: boolean; previousHash: string; fileHash: string }>();
    expect(real).toMatchObject({ dryRun: false, changed: true, written: true });
    expect(real.previousHash).toBe(dirtyHash);
    expect(real.fileHash).not.toBe(dirtyHash);
    const fixed = deserializeFlowProject(fs.readFileSync(target, 'utf8'));
    expect(lintLayout(fixed).issueCount).toBe(0);

    expect(await runAgentCli(['auto-fix', '--in', target], io)).toBe(0);
    const second = last<{ changed: boolean; written: boolean; stopReason: string }>();
    expect(second).toMatchObject({ changed: false, written: false, stopReason: 'clean' });

    const staleCode = await runAgentCli(['auto-fix', '--in', target, '--expected-hash', '0'.repeat(64)], io);
    expect(staleCode).toBe(2);
    const stale = last<{ ok: boolean; code: string; currentHash: string }>();
    expect(stale.ok).toBe(false);
    expect(stale.code).toBe('HASH_CONFLICT');
    expect(stale.currentHash).toBe(sha256Hex(fs.readFileSync(target)));
  });
});
