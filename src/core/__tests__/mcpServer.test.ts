import fs from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { selectBridgeSession } from '../../mcp/bridgeClient';
import type { BridgeSessionSummary } from '../../mcp/bridgeClient';
import { createMcpServer } from '../../mcp/server';
import { MCP_TOOL_NAMES } from '../../mcp/types';
import { extensionRegistry } from '../registry';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const VITE_NODE_BIN = path.join(ROOT, 'node_modules/.bin/vite-node');
const TOKEN = 'test-token-should-never-leak';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

interface ToolEnvelope {
  content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

const DEMO_SPEC = {
  name: 'probe',
  nodes: [
    {
      id: 'n_in',
      type: 'dl.input',
      position: { x: 40, y: 100 },
      customProps: { mode: 'image', batch_size: 1, channels: 3, height: 32, width: 32 },
    },
    {
      id: 'n_conv',
      type: 'dl.conv2d',
      position: { x: 340, y: 100 },
      customProps: { in_channels: 3, out_channels: 16, kernel_size: 3, stride: 1, padding: 1, bias: true },
    },
    {
      id: 'n_relu',
      type: 'dl.relu',
      position: { x: 640, y: 100 },
      customProps: { inplace: false },
    },
  ],
  edges: [
    { id: 'e1', source: 'n_in', target: 'n_conv' },
    { id: 'e2', source: 'n_conv', target: 'n_relu' },
  ],
};

const RACE_SPEC = {
  nodes: [
    { id: 'r_a', type: 'dl.relu', position: { x: 20, y: 20 }, customProps: { inplace: false } },
    { id: 'r_b', type: 'dl.relu', position: { x: 320, y: 20 }, customProps: { inplace: false } },
  ],
  edges: [{ id: 'r_e1', source: 'r_a', target: 'r_b' }],
};

let workspaceRoot = '';

function createWorkspace(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'node-graph-mcp-'));
}

function removeWorkspace(target: string): void {
  fs.rmSync(target, { recursive: true, force: true });
}

interface ServerSession {
  call: (name: string, args?: Record<string, unknown>) => Promise<ToolEnvelope>;
  list: () => Promise<Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }>>;
  close: () => Promise<void>;
}

/** Drives the real MCP server over an in-memory transport (same handlers as stdio). */
async function connectServer(
  workspace: string = workspaceRoot,
  overrides: { fetchImpl?: typeof fetch } = {},
): Promise<ServerSession> {
  const handle = createMcpServer({ workspaceRoot: workspace, ...overrides });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(serverTransport);
  const client = new Client({ name: 'mcp-test', version: '0.0.1' }, { capabilities: {} });
  await client.connect(clientTransport);
  return {
    call: async (name, args = {}) => (await client.callTool({ name, arguments: args })) as ToolEnvelope,
    list: async () => (await client.listTools()).tools as Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }>,
    close: async () => {
      await client.close();
      await handle.close();
    },
  };
}

beforeEach(() => {
  workspaceRoot = createWorkspace();
});

afterEach(() => {
  removeWorkspace(workspaceRoot);
});

describe('MCP tools/list', () => {
  it('advertises exactly the ten documented tools with object input schemas', async () => {
    const session = await connectServer();
    try {
      const tools = await session.list();
      expect(tools.map((tool) => tool.name).sort()).toEqual([...MCP_TOOL_NAMES].sort());
      expect(tools).toHaveLength(10);
      for (const tool of tools) {
        expect(tool.description ?? '').not.toHaveLength(0);
        expect(tool.inputSchema.type).toBe('object');
      }
      const apply = tools.find((tool) => tool.name === 'apply_operations');
      const properties = apply?.inputSchema.properties as Record<string, unknown>;
      expect(Object.keys(properties)).toEqual(expect.arrayContaining(['path', 'operations', 'expectedHash']));

      // The auto-fix schema is the single authored source of the iteration and scope contract.
      const fix = tools.find((tool) => tool.name === 'auto_fix_layout');
      const fixProps = fix?.inputSchema.properties as Record<string, Record<string, unknown>>;
      expect(String(fixProps.maxIterations?.description)).toContain('默认 6');
      expect(String(fixProps.maxIterations?.description)).toContain('上限 20');
      for (const flag of ['allowResize', 'allowPortReorientation', 'allowGroupExpansion']) {
        expect(fixProps[flag]?.type).toBe('boolean');
      }
      for (const key of ['profile', 'weights', 'includeOperations', 'includeDiagnostics']) {
        expect(fixProps[key]).toBeDefined();
      }
    } finally {
      await session.close();
    }
  });
});

describe('MCP file mode closed loop', () => {
  it('builds, inspects, patches, lints, validates and exports a project', async () => {
    const session = await connectServer();
    try {
      const caps = await session.call('get_capabilities', { detail: 'compact' });
      expect(caps.isError).toBeUndefined();
      const nodeTypes = caps.structuredContent?.nodeTypes as Array<{ type: string }>;
      expect(nodeTypes.length).toBeGreaterThan(10);
      expect(nodeTypes.some((entry) => entry.type === 'dl.conv2d')).toBe(true);
      expect(JSON.stringify(caps.structuredContent)).not.toContain('defaultSize');

      const built = await session.call('build_diagram', {
        spec: DEMO_SPEC,
        outPath: 'demo.flow.json',
        includeLayoutWarnings: true,
      });
      expect(built.isError).toBeUndefined();
      const hash = String(built.structuredContent?.fileHash);
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      expect(built.structuredContent?.counts).toEqual(expect.objectContaining({ nodes: 3, edges: 2 }));
      // Context keeps summaries only: the project body is never echoed back.
      expect(JSON.stringify(built.structuredContent)).not.toContain('customProps');
      expect(fs.existsSync(path.join(workspaceRoot, 'demo.flow.json'))).toBe(true);

      const inspected = await session.call('inspect_graph', { path: 'demo.flow.json', detail: 'normal' });
      expect(inspected.isError).toBeUndefined();
      expect(inspected.structuredContent?.fileHash).toBe(hash);
      expect(inspected.structuredContent?.counts).toEqual(expect.objectContaining({ nodes: 3, edges: 2 }));

      const applied = await session.call('apply_operations', {
        path: 'demo.flow.json',
        expectedHash: hash,
        operations: [
          { op: 'setMetadata', patch: { name: 'demo-renamed' } },
          { op: 'addSticky', sticky: { x: 24, y: 420, content: '训练备注' } },
        ],
      });
      expect(applied.isError).toBeUndefined();
      expect(applied.structuredContent?.appliedCount).toBe(2);
      const nextHash = String(applied.structuredContent?.fileHash);
      expect(nextHash).not.toBe(hash);
      expect(nextHash).toBe(String(applied.structuredContent?.fileHash));
      expect(JSON.stringify(applied.structuredContent)).not.toContain('customProps');

      const focused = await session.call('inspect_graph', {
        path: 'demo.flow.json',
        detail: 'compact',
        nodeIds: ['n_relu'],
      });
      expect(focused.isError).toBeUndefined();
      const focusedNodes = focused.structuredContent?.nodes as Array<{ id: string }>;
      expect(focusedNodes.map((node) => node.id)).toEqual(['n_relu']);
      expect(focused.structuredContent?.counts).toEqual(expect.objectContaining({ nodes: 3 }));

      const lint = await session.call('lint_layout', { path: 'demo.flow.json' });
      expect(lint.isError).toBeUndefined();
      expect(typeof lint.structuredContent?.issueCount).toBe('number');

      const validated = await session.call('validate_file', { path: 'demo.flow.json' });
      expect(validated.isError).toBeUndefined();
      expect(validated.structuredContent?.valid).toBe(true);
      expect(validated.structuredContent?.evaluationErrors).toEqual([]);

      const svg = await session.call('export_artifact', { path: 'demo.flow.json', format: 'svg' });
      expect(svg.isError).toBeUndefined();
      expect(String(svg.structuredContent?.content)).toContain('<svg');

      const json = await session.call('export_artifact', { path: 'demo.flow.json', format: 'flow-json' });
      expect(json.isError).toBeUndefined();
      const exported = JSON.parse(String(json.structuredContent?.content)) as { graph: { nodes: unknown[] } };
      expect(exported.graph.nodes).toHaveLength(3);

      const code = await session.call('export_artifact', { path: 'demo.flow.json', format: 'pytorch' });
      expect(code.isError).toBeUndefined();
      expect(String(code.structuredContent?.content)).toContain('import torch');

      const png = await session.call('export_artifact', {
        path: 'demo.flow.json',
        format: 'png',
        outPath: 'out/demo.png',
        returnImage: true,
        scale: 1,
      });
      expect(png.isError).toBeUndefined();
      const imageBlocks = png.content.filter((block) => block.type === 'image');
      expect(imageBlocks).toHaveLength(1);
      expect(imageBlocks[0].mimeType).toBe('image/png');
      expect((imageBlocks[0].data ?? '').length).toBeGreaterThan(64);
      // PNG travels once, as an image block: never duplicated as base64 text.
      expect(String(png.content[0]?.text)).not.toContain('base64');
      expect(JSON.stringify(png.structuredContent)).not.toContain('base64');
      const pngBytes = fs.readFileSync(path.join(workspaceRoot, 'out/demo.png'));
      expect(bytesEqual(pngBytes.subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
      expect(png.structuredContent?.byteLength).toBe(pngBytes.byteLength);

      const png3d = await session.call('export_artifact', { path: 'demo.flow.json', format: 'png-3d' });
      expect(png3d.isError).toBe(true);
      expect(png3d.structuredContent?.code).toBe('UNSUPPORTED_FORMAT');
    } finally {
      await session.close();
    }
  }, 60_000);
  it('supports full detail, filtered capabilities, explicit overwrite and out-of-place writes', async () => {
    const session = await connectServer();
    try {
      const full = await session.call('get_capabilities', { detail: 'full' });
      expect(full.isError).toBeUndefined();
      const fullNodes = full.structuredContent?.nodeTypes as Array<Record<string, unknown>>;
      expect(fullNodes.length).toBeGreaterThan(10);
      expect(JSON.stringify(full.structuredContent)).toContain('defaultSize');

      const grouped = await session.call('get_capabilities', { detail: 'compact', extension: 'deep-learning' });
      expect(grouped.isError).toBeUndefined();
      const groupedTypes = grouped.structuredContent?.nodeTypes as Array<{ type: string }>;
      expect(groupedTypes.every((entry) => entry.type.startsWith('dl.'))).toBe(true);

      const first = await session.call('build_diagram', { spec: DEMO_SPEC, outPath: 'loop.flow.json' });
      expect(first.isError).toBeUndefined();
      const hash = String(first.structuredContent?.fileHash);

      const overwritten = await session.call('build_diagram', {
        spec: { ...DEMO_SPEC, name: 'overwritten' },
        outPath: 'loop.flow.json',
        overwrite: true,
        expectedHash: hash,
      });
      expect(overwritten.isError).toBeUndefined();
      expect(overwritten.structuredContent?.fileHash).not.toBe(hash);

      const outOfPlace = await session.call('apply_operations', {
        path: 'loop.flow.json',
        outPath: 'loop-2.flow.json',
        operations: [{ op: 'setMetadata', patch: { name: 'second' } }],
      });
      expect(outOfPlace.isError).toBeUndefined();
      expect(outOfPlace.structuredContent?.inPlace).toBe(false);
      expect(fs.existsSync(path.join(workspaceRoot, 'loop-2.flow.json'))).toBe(true);

      const secondWrite = await session.call('apply_operations', {
        path: 'loop.flow.json',
        outPath: 'loop-2.flow.json',
        operations: [{ op: 'setMetadata', patch: { name: 'third' } }],
      });
      expect(secondWrite.isError).toBe(true);
      expect(secondWrite.structuredContent?.code).toBe('FILE_EXISTS');

      const lintWithOptions = await session.call('lint_layout', {
        path: 'loop.flow.json',
        options: { codes: ['ISOLATED_NODE'], maxIssues: 5 },
      });
      expect(lintWithOptions.isError).toBeUndefined();
      const issues = lintWithOptions.structuredContent?.issues as Array<{ code: string }>;
      expect(issues.every((issue) => issue.code === 'ISOLATED_NODE')).toBe(true);
    } finally {
      await session.close();
    }
  }, 60_000);
});

describe('MCP score and auto-fix', () => {
  const OVERLAP_SPEC = {
    name: 'overlap',
    autoLayout: false,
    nodes: [
      { id: 'ov_a', type: 'core.shape.rect', title: 'A', position: { x: 80, y: 80 } },
      { id: 'ov_b', type: 'core.shape.rect', title: 'B', position: { x: 140, y: 120 } },
    ],
  };

  it('scores a project and repairs it under the default snapshot guard', async () => {
    const session = await connectServer();
    try {
      const built = await session.call('build_diagram', { spec: OVERLAP_SPEC, outPath: 'overlap.flow.json' });
      expect(built.isError).toBeUndefined();
      const hash = String(built.structuredContent?.fileHash);
      const filePath = path.join(workspaceRoot, 'overlap.flow.json');
      const beforeBytes = fs.readFileSync(filePath, 'utf8');

      const scored = await session.call('score_layout', { path: 'overlap.flow.json' });
      expect(scored.isError).toBeUndefined();
      expect(typeof scored.structuredContent?.score).toBe('number');
      expect(String(scored.structuredContent?.grade)).toMatch(/^[A-F]$/);
      expect((scored.structuredContent?.penalties as unknown[]).length).toBeGreaterThan(0);
      expect(scored.structuredContent?.fileHash).toBe(hash);

      // includeDiagnostics=false keeps the headline only, without dropping any parameter.
      const headline = await session.call('score_layout', { path: 'overlap.flow.json', includeDiagnostics: false });
      expect(headline.isError).toBeUndefined();
      expect(typeof headline.structuredContent?.score).toBe('number');
      expect(headline.structuredContent?.penalties).toBeUndefined();
      expect(headline.structuredContent?.metrics).toBeUndefined();
      expect(headline.structuredContent?.lint).toBeDefined();

      // Illegal weights are reported, never silently ignored.
      const invalid = await session.call('score_layout', { path: 'overlap.flow.json', weights: { overlaps: -3 } });
      expect(invalid.isError).toBe(true);
      expect(invalid.structuredContent?.code).toBe('VALIDATION_ERROR');

      // dryRun defaults to true: preview only, file untouched.
      const preview = await session.call('auto_fix_layout', { path: 'overlap.flow.json' });
      expect(preview.isError).toBeUndefined();
      expect(preview.structuredContent).toMatchObject({ dryRun: true, changed: true, applied: false });
      expect(preview.structuredContent?.operationCount as number).toBeGreaterThan(0);
      expect(Array.isArray(preview.structuredContent?.skippedReasons)).toBe(true);
      expect(fs.readFileSync(filePath, 'utf8')).toBe(beforeBytes);

      // Explicit apply writes back guarded by the hash we read.
      const applied = await session.call('auto_fix_layout', { path: 'overlap.flow.json', dryRun: false });
      expect(applied.isError).toBeUndefined();
      expect(applied.structuredContent).toMatchObject({ dryRun: false, applied: true, inPlace: true });
      const nextHash = String(applied.structuredContent?.fileHash);
      expect(nextHash).not.toBe(hash);
      expect(applied.structuredContent?.previousHash).toBe(hash);
      const afterBytes = fs.readFileSync(filePath, 'utf8');
      expect(afterBytes).not.toBe(beforeBytes);

      // The second pass converges and therefore writes nothing.
      const converged = await session.call('auto_fix_layout', { path: 'overlap.flow.json', dryRun: false });
      expect(converged.isError).toBeUndefined();
      expect(converged.structuredContent).toMatchObject({ changed: false, applied: false });
      expect(fs.readFileSync(filePath, 'utf8')).toBe(afterBytes);

      // A stale guard refuses the write instead of clobbering newer content.
      const stale = await session.call('auto_fix_layout', { path: 'overlap.flow.json', dryRun: false, expectedHash: hash });
      expect(stale.isError).toBe(true);
      expect(stale.structuredContent?.code).toBe('HASH_CONFLICT');
      expect(fs.readFileSync(filePath, 'utf8')).toBe(afterBytes);

      // Saving to a brand-new path must not validate the target against the source hash.
      const source = await session.call('build_diagram', { spec: OVERLAP_SPEC, outPath: 'source.flow.json' });
      expect(source.isError).toBeUndefined();
      const sourcePath = path.join(workspaceRoot, 'source.flow.json');
      const sourceBytes = fs.readFileSync(sourcePath, 'utf8');
      const saved = await session.call('auto_fix_layout', {
        path: 'source.flow.json',
        outPath: 'fixed.flow.json',
        dryRun: false,
      });
      expect(saved.isError).toBeUndefined();
      expect(saved.structuredContent).toMatchObject({ applied: true, inPlace: false });
      expect(saved.structuredContent?.outPath).toBe(path.join(workspaceRoot, 'fixed.flow.json'));
      expect(fs.existsSync(path.join(workspaceRoot, 'fixed.flow.json'))).toBe(true);
      expect(fs.readFileSync(sourcePath, 'utf8')).toBe(sourceBytes);

      // An out-of-place target is create-only: existing files are never overwritten.
      const clobber = await session.call('auto_fix_layout', {
        path: 'source.flow.json',
        outPath: 'fixed.flow.json',
        dryRun: false,
      });
      expect(clobber.isError).toBe(true);
      expect(clobber.structuredContent?.code).toBe('FILE_EXISTS');

      // A wrong expectedHash blocks the call before anything is planned or written.
      const badGuard = await session.call('auto_fix_layout', {
        path: 'source.flow.json',
        outPath: 'never.flow.json',
        dryRun: false,
        expectedHash: 'a'.repeat(64),
      });
      expect(badGuard.isError).toBe(true);
      expect(badGuard.structuredContent?.code).toBe('HASH_CONFLICT');
      expect(fs.existsSync(path.join(workspaceRoot, 'never.flow.json'))).toBe(false);
    } finally {
      await session.close();
    }
  }, 60_000);

  it('builds from a core preset only when spec and presetId are exclusive', async () => {
    const session = await connectServer();
    try {
      await expect(
        session.call('build_diagram', { spec: DEMO_SPEC, presetId: 'preset-rag-pipeline', outPath: 'both.flow.json' }),
      ).rejects.toMatchObject({ code: -32602 });
      await expect(session.call('build_diagram', { outPath: 'none.flow.json' })).rejects.toMatchObject({ code: -32602 });

      const built = await session.call('build_diagram', { presetId: 'preset-rag-pipeline', outPath: 'rag.flow.json' });
      expect(built.isError).toBeUndefined();
      expect(built.structuredContent?.presetId).toBe('preset-rag-pipeline');
      expect((built.structuredContent?.counts as { nodes: number }).nodes).toBeGreaterThan(0);

      const scored = await session.call('score_layout', { path: 'rag.flow.json' });
      expect(scored.isError).toBeUndefined();
      expect(Number(scored.structuredContent?.score)).toBeGreaterThanOrEqual(88);
    } finally {
      await session.close();
    }
  }, 60_000);
});

describe('MCP two-layer error protocol', () => {
  it('returns protocol errors for unknown tools and invalid arguments', async () => {
    const session = await connectServer();
    try {
      await expect(session.call('nope', {})).rejects.toMatchObject({ code: -32602 });
      await expect(
        session.call('build_diagram', { spec: { nodes: 'not-an-array' }, outPath: 'x.flow.json' }),
      ).rejects.toMatchObject({ code: -32602 });
      await expect(session.call('export_artifact', { path: 'a.json', format: 'exe' })).rejects.toMatchObject({
        code: -32602,
      });
      // Stale documented spellings must fail loudly instead of silently falling back to defaults.
      await expect(
        session.call('score_layout', { path: 'a.flow.json', options: { profile: 'architecture' } }),
      ).rejects.toMatchObject({ code: -32602 });
      await expect(
        session.call('auto_fix_layout', { path: 'a.flow.json', returnOperations: true }),
      ).rejects.toMatchObject({ code: -32602 });
    } finally {
      await session.close();
    }
  });

  it('returns isError results with machine-readable codes for business failures', async () => {
    const session = await connectServer();
    try {
      const missing = await session.call('inspect_graph', { path: 'nope.flow.json' });
      expect(missing.isError).toBe(true);
      expect(missing.structuredContent?.code).toBe('FILE_NOT_FOUND');
      expect(typeof missing.content[0]?.text).toBe('string');

      const escape = await session.call('inspect_graph', { path: '../outside.flow.json' });
      expect(escape.isError).toBe(true);
      expect(escape.structuredContent?.code).toBe('PATH_OUTSIDE_WORKSPACE');

      const outsideDir = createWorkspace();
      try {
        const outsideFile = path.join(outsideDir, 'secret.flow.json');
        fs.writeFileSync(outsideFile, '{}', 'utf8');
        fs.symlinkSync(outsideFile, path.join(workspaceRoot, 'linked.flow.json'));
        const symlinked = await session.call('inspect_graph', { path: 'linked.flow.json' });
        expect(symlinked.isError).toBe(true);
        expect(symlinked.structuredContent?.code).toBe('PATH_OUTSIDE_WORKSPACE');

        const writeEscape = await session.call('build_diagram', {
          spec: DEMO_SPEC,
          outPath: path.join(outsideDir, 'escape.flow.json'),
        });
        expect(writeEscape.isError).toBe(true);
        expect(writeEscape.structuredContent?.code).toBe('PATH_OUTSIDE_WORKSPACE');
        expect(fs.existsSync(path.join(outsideDir, 'escape.flow.json'))).toBe(false);
      } finally {
        removeWorkspace(outsideDir);
      }

      const created = await session.call('build_diagram', { spec: DEMO_SPEC, outPath: 'demo.flow.json' });
      expect(created.isError).toBeUndefined();
      const overwriteWithoutHash = await session.call('build_diagram', {
        spec: DEMO_SPEC,
        outPath: 'demo.flow.json',
        overwrite: true,
      });
      expect(overwriteWithoutHash.isError).toBe(true);
      expect(overwriteWithoutHash.structuredContent?.code).toBe('INVALID_ARGUMENT');

      const fileExists = await session.call('build_diagram', { spec: DEMO_SPEC, outPath: 'demo.flow.json' });
      expect(fileExists.isError).toBe(true);
      expect(fileExists.structuredContent?.code).toBe('FILE_EXISTS');

      const staleHash = await session.call('apply_operations', {
        path: 'demo.flow.json',
        expectedHash: 'f'.repeat(64),
        operations: [{ op: 'setMetadata', patch: { name: 'nope' } }],
      });
      expect(staleHash.isError).toBe(true);
      expect(staleHash.structuredContent?.code).toBe('HASH_CONFLICT');
      expect(staleHash.structuredContent?.retryable).toBe(true);
      expect(String(staleHash.structuredContent?.currentHash)).toMatch(/^[0-9a-f]{64}$/);

      const browserValidate = await session.call('validate_file', { path: 'demo.flow.json', mode: 'browser' });
      expect(browserValidate.isError).toBe(true);
      expect(browserValidate.structuredContent?.code).toBe('UNSUPPORTED_OPERATION');

      const badNode = await session.call('build_diagram', {
        spec: { nodes: [{ id: 'x', type: 'nope.nope', position: { x: 0, y: 0 } }] },
        outPath: 'bad.flow.json',
      });
      expect(badNode.isError).toBe(true);
      expect(fs.existsSync(path.join(workspaceRoot, 'bad.flow.json'))).toBe(false);

      const invalidProject = path.join(workspaceRoot, 'broken.flow.json');
      fs.writeFileSync(invalidProject, '{"hello":1}', 'utf8');
      const broken = await session.call('inspect_graph', { path: 'broken.flow.json' });
      expect(broken.isError).toBe(true);
      expect(broken.structuredContent?.code).toBe('INVALID_PROJECT');
    } finally {
      await session.close();
    }
  }, 60_000);

  it('rejects a stale expectedHash even when saving to a new path', async () => {
    const session = await connectServer();
    try {
      const created = await session.call('build_diagram', { spec: DEMO_SPEC, outPath: 'stale-src.flow.json' });
      expect(created.isError).toBeUndefined();
      const currentHash = String(created.structuredContent?.fileHash);

      const stale = await session.call('apply_operations', {
        path: 'stale-src.flow.json',
        outPath: 'stale-out.flow.json',
        expectedHash: '0'.repeat(64),
        operations: [{ op: 'setMetadata', patch: { name: 'stale' } }],
      });
      expect(stale.isError).toBe(true);
      expect(stale.structuredContent?.code).toBe('HASH_CONFLICT');
      expect(stale.structuredContent?.retryable).toBe(true);
      expect(String(stale.structuredContent?.currentHash)).toBe(currentHash);
      expect(fs.existsSync(path.join(workspaceRoot, 'stale-out.flow.json'))).toBe(false);

      const fresh = await session.call('apply_operations', {
        path: 'stale-src.flow.json',
        outPath: 'stale-out.flow.json',
        expectedHash: currentHash,
        operations: [{ op: 'setMetadata', patch: { name: 'fresh' } }],
      });
      expect(fresh.isError).toBeUndefined();
      expect(fs.existsSync(path.join(workspaceRoot, 'stale-out.flow.json'))).toBe(true);
    } finally {
      await session.close();
    }
  }, 60_000);
});

describe('MCP per-call isolation', () => {
  it('runs concurrent multi-workspace and multi-call sessions without cross-talk', async () => {
    const workspaceA = createWorkspace();
    const workspaceB = createWorkspace();
    const globalEnabledBefore = extensionRegistry.isEnabled('deep-learning');
    try {
      const sessionA = await connectServer(workspaceA);
      const sessionB = await connectServer(workspaceB);
      try {
        const specA = {
          ...DEMO_SPEC,
          nodes: DEMO_SPEC.nodes.map((node) => ({ ...node, id: `a_${node.id}` })),
          edges: [
            { id: 'a_e1', source: 'a_n_in', target: 'a_n_conv' },
            { id: 'a_e2', source: 'a_n_conv', target: 'a_n_relu' },
          ],
        };
        const specB = {
          ...DEMO_SPEC,
          nodes: DEMO_SPEC.nodes.slice(0, 2).map((node) => ({ ...node, id: `b_${node.id}` })),
          edges: [{ id: 'b_e1', source: 'b_n_in', target: 'b_n_conv' }],
        };
        const [builtA, builtB] = await Promise.all([
          sessionA.call('build_diagram', { spec: specA, outPath: 'a.flow.json' }),
          sessionB.call('build_diagram', { spec: specB, outPath: 'b.flow.json' }),
        ]);
        expect(builtA.isError).toBeUndefined();
        expect(builtB.isError).toBeUndefined();
        expect(builtA.structuredContent?.counts).toEqual(expect.objectContaining({ nodes: 3, edges: 2 }));
        expect(builtB.structuredContent?.counts).toEqual(expect.objectContaining({ nodes: 2, edges: 1 }));
        expect(builtA.structuredContent?.fileHash).not.toBe(builtB.structuredContent?.fileHash);

        // Each workspace only ever sees its own document.
        const fileA = fs.readFileSync(path.join(workspaceA, 'a.flow.json'), 'utf8');
        const fileB = fs.readFileSync(path.join(workspaceB, 'b.flow.json'), 'utf8');
        expect(fileA).toContain('a_n_conv');
        expect(fileA).not.toContain('b_n_conv');
        expect(fileB).toContain('b_n_conv');
        expect(fileB).not.toContain('a_n_conv');

        // Two concurrent calls in one server stay independent too.
        const [lintA, validateB] = await Promise.all([
          sessionA.call('lint_layout', { path: 'a.flow.json' }),
          sessionB.call('validate_file', { path: 'b.flow.json' }),
        ]);
        expect(lintA.isError).toBeUndefined();
        expect(validateB.isError).toBeUndefined();
        expect(validateB.structuredContent?.valid).toBe(true);

        const escapeFromB = await sessionB.call('inspect_graph', { path: path.join(workspaceA, 'a.flow.json') });
        expect(escapeFromB.isError).toBe(true);
        expect(escapeFromB.structuredContent?.code).toBe('PATH_OUTSIDE_WORKSPACE');
      } finally {
        await sessionA.close();
        await sessionB.close();
      }
      // Isolated stores never flip the process-wide enabled bit.
      expect(extensionRegistry.isEnabled('deep-learning')).toBe(globalEnabledBefore);
    } finally {
      removeWorkspace(workspaceA);
      removeWorkspace(workspaceB);
    }
  }, 60_000);
});interface FakeBridgeRequest {
  pathname: string;
  method: string;
  token: string | undefined;
  body: Record<string, unknown> | null;
}

interface FakeBridge {
  url: string;
  port: number;
  requests: FakeBridgeRequest[];
  close: () => Promise<void>;
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify(body));
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of request) {
    chunks.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
  }
  if (chunks.length === 0) return null;
  const raw = Buffer.concat(chunks).toString('utf8');
  if (raw.length === 0) return null;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Minimal loopback Bridge stand-in: token check, two ready tabs, PNG 3D capture, one redirect route. */
async function startFakeBridge(): Promise<FakeBridge> {
  const requests: FakeBridgeRequest[] = [];
  const server = createServer((request, response) => {
    void (async () => {
      const body = await readJsonBody(request);
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const tokenHeader = request.headers['x-agent-token'];
      requests.push({
        pathname: url.pathname,
        method: request.method ?? 'GET',
        token: typeof tokenHeader === 'string' ? tokenHeader : undefined,
        body,
      });
      if (tokenHeader !== TOKEN) {
        sendJson(response, 401, { ok: false, code: 'UNAUTHORIZED', error: '令牌无效' });
        return;
      }
      if (url.pathname === '/api/agent/sessions') {
        sendJson(response, 200, {
          ok: true,
          sessions: [
            {
              sessionId: 'tab-a',
              projectId: 'p-a',
              projectName: '标签 A',
              documentRevision: 3,
              ready: true,
              has3dViewport: false,
              registeredAt: 1,
              lastSeenAt: 2,
            },
            {
              sessionId: 'tab-b',
              projectId: 'p-b',
              projectName: '标签 B',
              documentRevision: 5,
              ready: true,
              has3dViewport: true,
              registeredAt: 3,
              lastSeenAt: 4,
            },
          ],
        });
        return;
      }
      if (url.pathname === '/api/agent/capabilities') {
        const sessionId = url.searchParams.get('sessionId');
        if (!sessionId) {
          sendJson(response, 409, {
            ok: false,
            code: 'AMBIGUOUS_SESSION',
            error: '存在 2 个就绪标签页，请显式指定 sessionId',
            details: { availableSessionIds: ['tab-a', 'tab-b'] },
          });
          return;
        }
        sendJson(response, 200, {
          ok: true,
          documentRevision: 3,
          detail: 'compact',
          sessionId,
          nodeTypes: [{ type: 'core.input', label: '输入', group: '通用' }],
          extensions: [],
          counts: { nodes: 1, edges: 0 },
        });
        return;
      }
      if (url.pathname === '/api/agent/score') {
        const sessionId = url.searchParams.get('sessionId');
        if (!sessionId) {
          sendJson(response, 409, { ok: false, code: 'AMBIGUOUS_SESSION', error: '缺少 sessionId' });
          return;
        }
        const profile = url.searchParams.get('profile') ?? 'default';
        const weights = url.searchParams.get('weights');
        sendJson(response, 200, {
          ok: true,
          documentRevision: 7,
          score: {
            score: 88.5,
            grade: 'B',
            profile,
            metrics: { overlaps: 1 },
            penalties: [],
            weights: weights ? JSON.parse(weights) : {},
            rulesVersion: '1.0.0',
            lint: { ok: false, issueCount: 2, errorCount: 1, warningCount: 1, countsByCode: {} },
          },
        });
        return;
      }
      if (url.pathname === '/api/agent/auto-fix') {
        const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : undefined;
        if (!sessionId) {
          sendJson(response, 409, { ok: false, code: 'AMBIGUOUS_SESSION', error: '缺少 sessionId' });
          return;
        }
        if (body?.expectedRevision === 1) {
          sendJson(response, 409, {
            ok: false,
            code: 'REVISION_CONFLICT',
            error: '文档版本冲突：期望 1，当前为 6',
          });
          return;
        }
        // A real tab answers with the full plan, `fixedProject` and Base64 image data included.
        sendJson(response, 200, {
          ok: true,
          documentRevision: 6,
          dryRun: body?.dryRun !== false,
          changed: true,
          applied: false,
          plan: {
            changed: true,
            iterations: 2,
            converged: true,
            stopReason: 'converged',
            operations: [{ op: 'updateNode', id: 'n_img', changes: { position: { x: 12, y: 12 } } }],
            beforeLint: { issues: [], issueCount: 3, errorCount: 1, warningCount: 2, ok: false, countsByCode: {} },
            afterLint: { issues: [], issueCount: 0, errorCount: 0, warningCount: 0, ok: true, countsByCode: {} },
            beforeScore: { score: 81.2, grade: 'B', profile: 'default', rulesVersion: '1.0.0' },
            afterScore: { score: 92.4, grade: 'A', profile: 'default', rulesVersion: '1.0.0' },
            skippedReasons: [{ code: 'NODE_OVERLAP', itemIds: ['n_img'], reason: '节点已锁定' }],
            lockedNodeIds: [],
            lockedGroupIds: [],
            fixedProject: {
              version: 1,
              graph: {
                nodes: [{ id: 'n_img', type: 'core.image', data: { customProps: { imageBase64: TINY_PNG_BASE64 } } }],
                edges: [],
              },
              annotations: { stickyNotes: [], groups: [], itemNotes: {} },
            },
          },
        });
        return;
      }
      if (url.pathname === '/api/agent/preset') {
        const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : undefined;
        if (!sessionId) {
          sendJson(response, 409, { ok: false, code: 'AMBIGUOUS_SESSION', error: '缺少 sessionId' });
          return;
        }
        sendJson(response, 200, {
          ok: true,
          documentRevision: 4,
          presetId: body?.presetId,
          source: 'core',
          project: {
            version: 1,
            graph: {
              nodes: [{ id: 'n_img', type: 'core.image', data: { customProps: { imageBase64: TINY_PNG_BASE64 } } }],
              edges: [],
            },
            annotations: { stickyNotes: [], groups: [], itemNotes: {} },
          },
        });
        return;
      }
      if (url.pathname === '/api/agent/state') {
        // Bridge must never be followed across origins.
        response.statusCode = 302;
        response.setHeader('Location', 'http://127.0.0.1:1/api/agent/state');
        response.end();
        return;
      }
      if (url.pathname === '/api/agent/diagram' || url.pathname === '/api/agent/operations') {
        const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : undefined;
        if (!sessionId) {
          sendJson(response, 409, { ok: false, code: 'AMBIGUOUS_SESSION', error: '缺少 sessionId' });
          return;
        }
        // A real Bridge answers with the whole project, Base64 image data included.
        sendJson(response, 200, {
          ok: true,
          documentRevision: 12,
          project: {
            version: 1,
            metadata: {
              id: 'p-b',
              name: '标签 B 项目',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
              enabledExtensions: ['deep-learning'],
            },
            graph: {
              nodes: [
                {
                  id: 'n_img',
                  type: 'core.image',
                  position: { x: 0, y: 0 },
                  data: { title: '参考图', customProps: { imageBase64: TINY_PNG_BASE64 } },
                },
              ],
              edges: [],
            },
            annotations: { stickyNotes: [], groups: [], itemNotes: {} },
            extensionData: {},
          },
          ...(url.pathname === '/api/agent/diagram'
            ? { createdNodeIds: ['n_img'], createdEdgeIds: [] }
            : { appliedCount: 1 }),
          layoutLint: { issues: [], issueCount: 0, errorCount: 0, warningCount: 0 },
        });
        return;
      }
      if (url.pathname === '/api/agent/export') {
        const format = String(body?.format ?? '');
        const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : undefined;
        if (!sessionId) {
          sendJson(response, 409, { ok: false, code: 'AMBIGUOUS_SESSION', error: '缺少 sessionId' });
          return;
        }
        if (format === 'png-3d') {
          sendJson(response, 200, {
            ok: true,
            documentRevision: 9,
            target: 'viewport3d',
            dataUrl: `data:image/png;base64,${TINY_PNG_BASE64}`,
            mimeType: 'image/png',
          });
          return;
        }
        if (format === 'svg') {
          sendJson(response, 200, { ok: true, documentRevision: 9, svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' });
          return;
        }
        sendJson(response, 400, { ok: false, code: 'INVALID_PAYLOAD', error: `不支持的导出格式: ${format}` });
        return;
      }
      sendJson(response, 404, { ok: false, code: 'SESSION_NOT_FOUND', error: '未找到路由' });
    })();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => { resolve(); });
  });
  const address = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${address.port}`,
    port: address.port,
    requests,
    close: () => new Promise<void>((resolve) => { server.close(() => { resolve(); }); }),
  };
}

function writeBridgeConfig(workspace: string, config: Record<string, unknown>): void {
  fs.writeFileSync(path.join(workspace, '.agent-bridge.json'), JSON.stringify(config, null, 2), 'utf8');
}

describe('MCP browser mode over the loopback Bridge', () => {
  it('routes to explicit tabs, returns PNG image blocks and never leaks the token', async () => {
    const bridge = await startFakeBridge();
    try {
      writeBridgeConfig(workspaceRoot, { url: bridge.url, host: '127.0.0.1', port: bridge.port, token: TOKEN });
      const session = await connectServer();
      try {
        const listed = await session.call('list_browser_sessions');
        expect(listed.isError).toBeUndefined();
        const sessions = listed.structuredContent?.sessions as Array<{ sessionId: string }>;
        expect(sessions.map((entry) => entry.sessionId)).toEqual(['tab-a', 'tab-b']);
        expect(JSON.stringify(listed)).not.toContain(TOKEN);

        const ambiguous = await session.call('get_capabilities', { mode: 'browser', detail: 'compact' });
        expect(ambiguous.isError).toBe(true);
        expect(ambiguous.structuredContent?.code).toBe('AMBIGUOUS_SESSION');
        expect(ambiguous.structuredContent?.availableSessionIds).toEqual(['tab-a', 'tab-b']);

        const targeted = await session.call('get_capabilities', {
          mode: 'browser',
          detail: 'compact',
          sessionId: 'tab-a',
        });
        expect(targeted.isError).toBeUndefined();
        expect(targeted.structuredContent?.sessionId).toBe('tab-a');

        const png3d = await session.call('export_artifact', {
          mode: 'browser',
          format: 'png-3d',
          sessionId: 'tab-b',
          returnImage: true,
          outPath: 'shots/scene.png',
        });
        expect(png3d.isError).toBeUndefined();
        const image = png3d.content.find((block) => block.type === 'image');
        expect(image?.data).toBe(TINY_PNG_BASE64);
        expect(image?.mimeType).toBe('image/png');
        expect(JSON.stringify(png3d.structuredContent)).not.toContain('base64');
        const written = fs.readFileSync(path.join(workspaceRoot, 'shots/scene.png'));
        expect(bytesEqual(written, Buffer.from(TINY_PNG_BASE64, 'base64'))).toBe(true);

        const svg = await session.call('export_artifact', {
          mode: 'browser',
          format: 'svg',
          sessionId: 'tab-a',
        });
        expect(svg.isError).toBeUndefined();
        expect(String(svg.structuredContent?.content)).toContain('<svg');

        const redirected = await session.call('inspect_graph', {
          mode: 'browser',
          detail: 'compact',
          sessionId: 'tab-a',
        });
        expect(redirected.isError).toBe(true);
        expect(redirected.structuredContent?.code).toBe('BRIDGE_UNAVAILABLE');

        for (const response of [listed, targeted, png3d, svg, redirected]) {
          expect(JSON.stringify(response)).not.toContain(TOKEN);
        }
        expect(bridge.requests.every((entry) => entry.token === TOKEN)).toBe(true);
        expect(bridge.requests.some((entry) => entry.pathname === '/api/agent/export')).toBe(true);
      } finally {
        await session.close();
      }
    } finally {
      await bridge.close();
    }
  }, 60_000);

  it('summarizes score, auto-fix and preset Bridge payloads without projects or Base64', async () => {
    const bridge = await startFakeBridge();
    try {
      writeBridgeConfig(workspaceRoot, { url: bridge.url, host: '127.0.0.1', port: bridge.port, token: TOKEN });
      const session = await connectServer();
      try {
        const scored = await session.call('score_layout', {
          mode: 'browser',
          sessionId: 'tab-a',
          profile: 'architecture',
          weights: { overlaps: 2 },
        });
        expect(scored.isError).toBeUndefined();
        // Browser scores use the file-mode flattened shape: `score` is a number in both modes.
        expect(scored.structuredContent).toMatchObject({ ok: true, mode: 'browser', sessionId: 'tab-a' });
        expect(typeof scored.structuredContent?.score).toBe('number');
        expect(scored.structuredContent?.grade).toBe('B');
        expect(scored.structuredContent?.profile).toBe('architecture');
        expect(scored.structuredContent?.weights).toEqual({ overlaps: 2 });
        expect(scored.structuredContent?.rulesVersion).toBe('1.0.0');
        expect(scored.structuredContent?.lint).toMatchObject({ errorCount: 1, warningCount: 1 });
        expect(scored.structuredContent?.documentRevision).toBe(7);
        expect(bridge.requests.some((entry) => entry.pathname === '/api/agent/score')).toBe(true);

        const fixed = await session.call('auto_fix_layout', {
          mode: 'browser',
          sessionId: 'tab-a',
          profile: 'architecture',
        });
        expect(fixed.isError).toBeUndefined();
        expect(fixed.structuredContent).toMatchObject({
          changed: true,
          applied: false,
          stopReason: 'converged',
          operationCount: 1,
        });
        expect(fixed.structuredContent?.score).toMatchObject({ before: 81.2, after: 92.4, delta: 11.2 });
        expect(JSON.stringify(fixed.structuredContent)).not.toContain('fixedProject');
        expect(JSON.stringify(fixed.structuredContent)).not.toContain('base64');

        const preset = await session.call('build_diagram', {
          mode: 'browser',
          sessionId: 'tab-a',
          presetId: 'preset-rag-pipeline',
        });
        expect(preset.isError).toBeUndefined();
        expect(preset.structuredContent).toMatchObject({ presetId: 'preset-rag-pipeline', source: 'core' });
        expect((preset.structuredContent?.counts as { nodes: number }).nodes).toBe(1);
        expect(JSON.stringify(preset.structuredContent)).not.toContain('base64');
      } finally {
        await session.close();
      }
    } finally {
      await bridge.close();
    }
  }, 60_000);

  it('keeps conflict codes top-level and retryable while forwarding the scope switches', async () => {
    const bridge = await startFakeBridge();
    try {
      writeBridgeConfig(workspaceRoot, { url: bridge.url, host: '127.0.0.1', port: bridge.port, token: TOKEN });
      const session = await connectServer();
      try {
        const conflict = await session.call('auto_fix_layout', {
          mode: 'browser',
          sessionId: 'tab-a',
          expectedRevision: 1,
          dryRun: false,
        });
        expect(conflict.isError).toBe(true);
        expect(conflict.structuredContent?.code).toBe('REVISION_CONFLICT');
        expect(conflict.structuredContent?.retryable).toBe(true);
        expect(conflict.structuredContent?.bridgeCode).toBe('REVISION_CONFLICT');

        const scoped = await session.call('auto_fix_layout', {
          mode: 'browser',
          sessionId: 'tab-a',
          allowResize: false,
          allowPortReorientation: false,
          allowGroupExpansion: false,
          maxIterations: 6,
        });
        expect(scoped.isError).toBeUndefined();
        const sent = bridge.requests.filter((entry) => entry.pathname === '/api/agent/auto-fix').at(-1);
        expect(sent?.body).toMatchObject({
          allowResize: false,
          allowPortReorientation: false,
          allowGroupExpansion: false,
          maxIterations: 6,
          dryRun: true,
        });
      } finally {
        await session.close();
      }
    } finally {
      await bridge.close();
    }
  }, 60_000);

  it('refuses non-loopback and missing Bridge configuration', async () => {
    const session = await connectServer();
    try {
      const missing = await session.call('list_browser_sessions');
      expect(missing.isError).toBe(true);
      expect(missing.structuredContent?.code).toBe('BRIDGE_UNAVAILABLE');
      expect(missing.structuredContent?.retryable).toBe(true);

      writeBridgeConfig(workspaceRoot, { url: 'http://10.0.0.5:7777', token: TOKEN });
      const remote = await session.call('list_browser_sessions');
      expect(remote.isError).toBe(true);
      expect(remote.structuredContent?.code).toBe('BRIDGE_UNAVAILABLE');
      expect(JSON.stringify(remote)).not.toContain(TOKEN);

      writeBridgeConfig(workspaceRoot, { url: 'http://127.0.0.1:1', token: '' });
      const noToken = await session.call('list_browser_sessions');
      expect(noToken.isError).toBe(true);
      expect(noToken.structuredContent?.code).toBe('BRIDGE_UNAVAILABLE');
    } finally {
      await session.close();
    }
  }, 60_000);
});interface StdioSession {
  send: (payload: Record<string, unknown>) => void;
  waitFor: (id: number, timeoutMs?: number) => Promise<Record<string, unknown>>;
  stdoutLines: () => string[];
  nonJsonLines: () => string[];
  stderrText: () => string;
  close: () => void;
}

/** Spawns the real `scripts/bin-mcp.ts` entry over pipes, exactly like an MCP client would. */
function spawnStdioServer(workspace: string): StdioSession {
  const child = spawn(VITE_NODE_BIN, ['--script', 'scripts/bin-mcp.ts', '--workspace', workspace], {
    cwd: ROOT,
    env: { ...process.env },
  });
  child.stdin?.on('error', () => { /* the child may exit early during teardown */ });
  const lines: string[] = [];
  const nonJson: string[] = [];
  const pending = new Map<number, (value: Record<string, unknown>) => void>();
  let buffer = '';
  let stderrBuffer = '';
  child.stdout?.on('data', (chunk: Uint8Array) => {
    buffer += Buffer.from(chunk).toString('utf8');
    const parts = buffer.split('\n');
    buffer = parts.pop() ?? '';
    for (const part of parts) {
      const line = part.trim();
      if (line.length === 0) continue;
      lines.push(line);
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        nonJson.push(line);
        continue;
      }
      const id = parsed.id;
      if (typeof id === 'number') {
        const resolve = pending.get(id);
        if (resolve) {
          pending.delete(id);
          resolve(parsed);
        }
      }
    }
  });
  child.stderr?.on('data', (chunk: Uint8Array) => {
    stderrBuffer += Buffer.from(chunk).toString('utf8');
  });
  return {
    send: (payload) => { child.stdin?.write(`${JSON.stringify(payload)}\n`); },
    waitFor: (id, timeoutMs = 90_000) => new Promise<Record<string, unknown>>((resolve, reject) => {
      pending.set(id, resolve);
      setTimeout(() => {
        pending.delete(id);
        reject(new Error(`等待 JSON-RPC 响应超时（id=${id}）`));
      }, timeoutMs);
    }),
    stdoutLines: () => [...lines],
    nonJsonLines: () => [...nonJson],
    stderrText: () => stderrBuffer,
    close: () => { child.kill('SIGKILL'); },
  };
}

describe('MCP stdio transport', () => {
  it('initializes, lists tools and serves calls with a protocol-only stdout', async () => {
    const session = spawnStdioServer(workspaceRoot);
    try {
      session.send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'vitest', version: '0.0.1' },
        },
      });
      session.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      const init = await session.waitFor(1);
      const initResult = init.result as { capabilities?: { tools?: unknown }; serverInfo?: { name?: string } };
      expect(initResult.capabilities?.tools).toBeDefined();
      expect(initResult.serverInfo?.name).toBe('node-graph-tool');

      session.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      const listed = await session.waitFor(2);
      const tools = (listed.result as { tools: Array<{ name: string; inputSchema: { type?: string } }> }).tools;
      expect(tools.map((tool) => tool.name).sort()).toEqual([...MCP_TOOL_NAMES].sort());
      expect(tools.every((tool) => tool.inputSchema.type === 'object')).toBe(true);

      session.send({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'get_capabilities', arguments: { detail: 'compact' } },
      });
      const called = await session.waitFor(3);
      const callResult = called.result as ToolEnvelope;
      expect(callResult.isError).toBeUndefined();
      expect(JSON.stringify(callResult.structuredContent)).toContain('dl.conv2d');

      session.send({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'nope', arguments: {} },
      });
      const unknown = await session.waitFor(4);
      expect((unknown.error as { code?: number } | undefined)?.code).toBe(-32602);

      session.send({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'build_diagram', arguments: { spec: { nodes: 'not-an-array' } } },
      });
      const invalid = await session.waitFor(5);
      expect((invalid.error as { code?: number } | undefined)?.code).toBe(-32602);

      session.send({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'inspect_graph', arguments: { path: 'missing.flow.json' } },
      });
      const business = await session.waitFor(6);
      const businessResult = business.result as ToolEnvelope;
      expect(businessResult.isError).toBe(true);
      expect(businessResult.structuredContent?.code).toBe('FILE_NOT_FOUND');

      // stdout carries JSON-RPC frames only; every log line goes to stderr.
      expect(session.nonJsonLines()).toEqual([]);
      const protocolLines = session.stdoutLines();
      expect(protocolLines.length).toBeGreaterThanOrEqual(6);
      for (const line of protocolLines) {
        const parsed = JSON.parse(line) as { jsonrpc?: string; id?: number };
        expect(parsed.jsonrpc).toBe('2.0');
        expect(typeof parsed.id).toBe('number');
      }
      expect(session.stderrText()).toContain('node-graph-mcp');
    } finally {
      session.close();
    }
  }, 120_000);

  it('never silently drops concurrent no-hash writes', async () => {
    const seed = await connectServer();
    try {
      const built = await seed.call('build_diagram', { spec: RACE_SPEC, outPath: 'race.flow.json' });
      expect(built.isError).toBeUndefined();
    } finally {
      await seed.close();
    }

    const session = spawnStdioServer(workspaceRoot);
    try {
      session.send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'vitest', version: '0.0.1' },
        },
      });
      session.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      await session.waitFor(1);

      for (let round = 1; round <= 3; round += 1) {
        const nameId = 100 + round * 2;
        const rotationId = nameId + 1;
        const label = `round-${round}`;
        const rotation = round * 15;
        // Both calls leave in one burst: two handlers read the file concurrently.
        session.send({
          jsonrpc: '2.0',
          id: nameId,
          method: 'tools/call',
          params: {
            name: 'apply_operations',
            arguments: { path: 'race.flow.json', operations: [{ op: 'setMetadata', patch: { name: label } }] },
          },
        });
        session.send({
          jsonrpc: '2.0',
          id: rotationId,
          method: 'tools/call',
          params: {
            name: 'apply_operations',
            arguments: {
              path: 'race.flow.json',
              operations: [{ op: 'setItemRotation', kind: 'node', id: 'r_b', rotation }],
            },
          },
        });
        const [nameResponse, rotationResponse] = await Promise.all([
          session.waitFor(nameId),
          session.waitFor(rotationId),
        ]);
        const nameResult = nameResponse.result as ToolEnvelope;
        const rotationResult = rotationResponse.result as ToolEnvelope;
        const document = JSON.parse(
          fs.readFileSync(path.join(workspaceRoot, 'race.flow.json'), 'utf8'),
        ) as {
          metadata: { name: string };
          graph: { nodes: Array<{ id: string; rotation?: number }> };
        };
        // At least one writer wins; the loser must admit HASH_CONFLICT instead of claiming success.
        expect(nameResult.isError !== true || rotationResult.isError !== true).toBe(true);

        const outcomes: Array<{ result: ToolEnvelope; applied: () => boolean }> = [
          { result: nameResult, applied: () => document.metadata.name === label },
          {
            result: rotationResult,
            applied: () => (document.graph.nodes.find((node) => node.id === 'r_b')?.rotation ?? 0) === rotation,
          },
        ];
        for (const outcome of outcomes) {
          if (outcome.result.isError === true) {
            expect(outcome.result.structuredContent?.code).toBe('HASH_CONFLICT');
            expect(outcome.result.structuredContent?.retryable).toBe(true);
          } else {
            // A reported success must be visible on disk once both writers finished.
            expect(outcome.applied()).toBe(true);
          }
        }
      }
    } finally {
      session.close();
    }
  }, 120_000);
});

describe('Bridge session selection policy', () => {
  const makeSession = (sessionId: string, ready = true): BridgeSessionSummary => ({
    sessionId,
    projectId: `p-${sessionId}`,
    projectName: sessionId,
    documentRevision: 1,
    ready,
    has3dViewport: false,
    registeredAt: 0,
    lastSeenAt: 0,
  });

  it('never guesses between several ready tabs', () => {
    const sessions = [makeSession('tab-a'), makeSession('tab-b')];
    const ambiguous = selectBridgeSession(sessions, undefined);
    expect(ambiguous.ok).toBe(false);
    if (!ambiguous.ok) {
      expect(ambiguous.code).toBe('AMBIGUOUS_SESSION');
      expect(ambiguous.details?.availableSessionIds).toEqual(['tab-a', 'tab-b']);
    }

    const explicit = selectBridgeSession(sessions, 'tab-b');
    expect(explicit.ok).toBe(true);
    if (explicit.ok) expect(explicit.session.sessionId).toBe('tab-b');

    const single = selectBridgeSession([makeSession('tab-a', false), makeSession('tab-b')], undefined);
    expect(single.ok).toBe(true);
    if (single.ok) expect(single.session.sessionId).toBe('tab-b');

    const none = selectBridgeSession([makeSession('tab-a', false)], undefined);
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.code).toBe('NO_READY_SESSION');

    const unknown = selectBridgeSession(sessions, 'tab-z');
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.code).toBe('SESSION_NOT_FOUND');
  });
});describe('MCP browser mutation payloads', () => {
  it('keeps Bridge project bodies and image data out of the tool response', async () => {
    const bridge = await startFakeBridge();
    try {
      writeBridgeConfig(workspaceRoot, { url: bridge.url, host: '127.0.0.1', port: bridge.port, token: TOKEN });
      const session = await connectServer();
      try {
        const built = await session.call('build_diagram', {
          mode: 'browser',
          spec: DEMO_SPEC,
          sessionId: 'tab-b',
        });
        expect(built.isError).toBeUndefined();
        const builtRaw = JSON.stringify(built);
        expect(builtRaw).not.toContain('base64');
        expect(builtRaw).not.toContain('customProps');
        expect(builtRaw).not.toContain('imageBase64');
        expect(builtRaw).not.toContain('"project"');
        expect(built.structuredContent?.sessionId).toBe('tab-b');
        expect(built.structuredContent?.documentRevision).toBe(12);
        expect(built.structuredContent?.createdNodeIds).toEqual(['n_img']);
        expect(built.structuredContent?.counts).toEqual(expect.objectContaining({ nodes: 1, edges: 0 }));

        const applied = await session.call('apply_operations', {
          mode: 'browser',
          sessionId: 'tab-b',
          operations: [{ op: 'setMetadata', patch: { name: 'browser-edit' } }],
        });
        expect(applied.isError).toBeUndefined();
        const appliedRaw = JSON.stringify(applied);
        expect(appliedRaw).not.toContain('base64');
        expect(appliedRaw).not.toContain('customProps');
        expect(appliedRaw).not.toContain('"project"');
        expect(applied.structuredContent?.appliedCount).toBe(1);
        expect(applied.structuredContent?.documentRevision).toBe(12);
        expect(applied.structuredContent?.counts).toEqual(expect.objectContaining({ nodes: 1 }));
      } finally {
        await session.close();
      }
    } finally {
      await bridge.close();
    }
  }, 60_000);
});describe('MCP concurrent writes', () => {
  it('never loses a no-hash write: the loser must report HASH_CONFLICT', async () => {
    const session = await connectServer();
    try {
      const built = await session.call('build_diagram', { spec: RACE_SPEC, outPath: 'race.flow.json' });
      expect(built.isError).toBeUndefined();
      for (let round = 1; round <= 3; round += 1) {
        const label = `round-${round}`;
        const rotation = round * 15;
        const [nameResult, rotationResult] = await Promise.all([
          session.call('apply_operations', {
            path: 'race.flow.json',
            operations: [{ op: 'setMetadata', patch: { name: label } }],
          }),
          session.call('apply_operations', {
            path: 'race.flow.json',
            operations: [{ op: 'setItemRotation', kind: 'node', id: 'r_b', rotation }],
          }),
        ]);
        const document = JSON.parse(
          fs.readFileSync(path.join(workspaceRoot, 'race.flow.json'), 'utf8'),
        ) as {
          metadata: { name: string };
          graph: { nodes: Array<{ id: string; rotation?: number }> };
        };
        expect(nameResult.isError !== true || rotationResult.isError !== true).toBe(true);
        const outcomes: Array<{ result: ToolEnvelope; applied: () => boolean }> = [
          { result: nameResult, applied: () => document.metadata.name === label },
          {
            result: rotationResult,
            applied: () => (document.graph.nodes.find((node) => node.id === 'r_b')?.rotation ?? 0) === rotation,
          },
        ];
        for (const outcome of outcomes) {
          if (outcome.result.isError === true) {
            expect(outcome.result.structuredContent?.code).toBe('HASH_CONFLICT');
            expect(outcome.result.structuredContent?.retryable).toBe(true);
          } else {
            expect(outcome.applied()).toBe(true);
          }
        }
      }
    } finally {
      await session.close();
    }
  }, 60_000);
});
