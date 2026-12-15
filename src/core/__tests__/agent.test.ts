import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentApi } from '../agent/agentApi';
import { exportGraphToSvg } from '../agent/svgExporter';
import {
  createAgentBridgeController,
  removeBridgeDiscoveryFile,
  writeBridgeDiscoveryFile,
} from '../agent/viteAgentBridge';
import { computeEdgePathGeometry, getPortWorldAnchor } from '../engine/geometry';
import { extensionRegistry } from '../registry';
import { useFlowStore } from '../store';
import { cancelPendingDraftSave } from '../store/persistence';
import { registerViewport3DCapture } from '../../extensions/deep-learning/views/viewport3dCapture';
import { headlessDeepLearningExtension, runAgentCli } from '../../../scripts/agent-cli';

async function startTestBridgeServer(options?: { token?: string; sessionTtlMs?: number }) {
  const controller = createAgentBridgeController(options);
  const server = http.createServer((req, res) => {
    void controller.middleware(req, res, () => {
      res.statusCode = 404;
      res.end('Not Found');
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind test HTTP server');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    controller,
    server,
    baseUrl,
    token: controller.token,
    close: async () => {
      controller.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function httpJson(
  url: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers ?? {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

describe('AI Agent SDK, SVG exporter, Vite Bridge, and headless CLI', () => {
  beforeEach(() => {
    cancelPendingDraftSave();
    useFlowStore.getState().newProject();
    if (!extensionRegistry.get(headlessDeepLearningExtension.id)) {
      useFlowStore.getState().registerExtension(headlessDeepLearningExtension);
    }
  });

  afterEach(() => {
    cancelPendingDraftSave();
  });

  it('builds diagrams declaratively and enforces atomic batch transaction & revision conflict guards', () => {
    const api = createAgentApi();
    const initialRev = api.getGraphSummary().documentRevision;

    const built = api.buildDiagram({
      name: 'Agent 架构图',
      autoLayout: false,
      nodes: [
        {
          id: 'rect_1',
          type: 'core.shape.rect',
          title: 'Service <A> & "B"',
          position: { x: 40, y: 80 },
          rotation: 45,
          outputs: [{ id: 'out-right', label: 'Out', position: 'right' }],
        },
        {
          id: 'diamond_1',
          type: 'core.shape.diamond',
          title: 'Router',
          position: { x: 340, y: 120 },
          inputs: [{ id: 'in-top', label: 'In', position: 'top' }],
        },
      ],
      edges: [
        {
          id: 'edge_1',
          source: 'rect_1',
          target: 'diamond_1',
          sourceHandle: 'out-right',
          targetHandle: 'in-top',
          pathStyle: 'bezier',
          arrowStyle: 'both',
          dashed: true,
          strokeColor: '#2563eb',
          label: 'x > 0 & y < 1',
        },
      ],
      groups: [
        {
          id: 'grp_1',
          title: 'Core <Group>',
          memberNodeIds: ['rect_1', 'diamond_1'],
        },
      ],
    });

    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.documentRevision).toBe(initialRev + 1);
    expect(built.createdNodeIds).toEqual(['rect_1', 'diamond_1']);
    expect(useFlowStore.getState().groups[0].memberNodeIds).toEqual(['rect_1', 'diamond_1']);

    // Stale expectedRevision is rejected with REVISION_CONFLICT without mutating state.
    const conflict = api.applyOperations(
      [{ op: 'setItemRotation', kind: 'node', id: 'rect_1', rotation: 90 }],
      { expectedRevision: initialRev },
    );
    expect(conflict).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
    expect(useFlowStore.getState().nodes[0].rotation).toBe(45);

    // Active gesture transaction rejects concurrent Agent mutations with TRANSACTION_IN_PROGRESS.
    useFlowStore.getState().beginTransaction();
    const txConflict = api.applyOperations(
      [{ op: 'setItemRotation', kind: 'node', id: 'rect_1', rotation: 90 }],
    );
    expect(txConflict).toMatchObject({ ok: false, code: 'TRANSACTION_IN_PROGRESS' });
    useFlowStore.getState().cancelTransaction();

    // Validation error inside batch rolls back all earlier operations in that batch.
    const revBeforeFail = api.getGraphSummary().documentRevision;
    const rolledBack = api.applyOperations([
      { op: 'setItemRotation', kind: 'node', id: 'rect_1', rotation: 135 },
      { op: 'addEdge', edge: { source: 'rect_1', target: 'non_existent_node' } },
    ]);
    expect(rolledBack).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
    expect(api.getGraphSummary().documentRevision).toBe(revBeforeFail);
    expect(useFlowStore.getState().nodes[0].rotation).toBe(45);

    // Undo reverts the entire buildDiagram in one step.
    useFlowStore.getState().undo();
    expect(useFlowStore.getState().nodes).toEqual([]);
  });

  it('exports valid XML-escaped SVG matching geometry.ts 45-degree edge curves', () => {
    const api = createAgentApi();
    const built = api.buildDiagram({
      name: 'SVG 45deg',
      autoLayout: false,
      nodes: [
        {
          id: 'src',
          type: 'core.shape.rect',
          title: '<Input & "Quote">',
          position: { x: 100, y: 100 },
          width: 160,
          height: 100,
          rotation: 45,
          outputs: [{ id: 'out-right', position: 'right', offset: 50 }],
        },
        {
          id: 'dst',
          type: 'core.shape.arrow',
          title: "Arrow 'X'",
          position: { x: 420, y: 140 },
          width: 180,
          height: 48,
          inputs: [{ id: 'start', position: 'left', offset: 50 }],
        },
      ],
      edges: [
        {
          id: 'e_rot',
          source: 'src',
          target: 'dst',
          sourceHandle: 'out-right',
          targetHandle: 'start',
          pathStyle: 'bezier',
          arrowStyle: 'both',
          dashed: true,
          label: 'A < B & C',
        },
      ],
      stickyNotes: [
        {
          id: 'sticky_1',
          x: 80,
          y: 280,
          content: 'Note with <script>alert(1)</script> & "quotes"',
          rotation: 15,
        },
      ],
    });
    expect(built.ok).toBe(true);

    const state = useFlowStore.getState();
    const srcNode = state.nodes.find((n) => n.id === 'src')!;
    const dstNode = state.nodes.find((n) => n.id === 'dst')!;
    const expectedPath = computeEdgePathGeometry(
      getPortWorldAnchor(srcNode, srcNode.data.outputs![0], 'output', srcNode.data.outputs),
      getPortWorldAnchor(dstNode, dstNode.data.inputs![0], 'input', dstNode.data.inputs),
      'bezier',
    );

    const exported = exportGraphToSvg({
      nodes: state.nodes,
      edges: state.edges,
      stickyNotes: state.stickyNotes,
      groups: state.groups,
      itemNotes: state.itemNotes,
    });

    expect(exported.svg).toContain(`d="${expectedPath.svgPath}"`);
    expect(exported.svg).toContain('transform="rotate(45, 180, 150)"');
    expect(exported.svg).toContain('stroke-dasharray="6 4"');
    expect(exported.svg).toContain('marker-start="url(#arrow-start-');
    expect(exported.svg).toContain('marker-end="url(#arrow-end-');
    expect(exported.svg).toContain('&lt;Input &amp; &quot;Quote&quot;&gt;');
    expect(exported.svg).toContain('Arrow &apos;X&apos;');
    expect(exported.svg).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(exported.svg).not.toContain('<script>');
  });

  it('enforces Bridge token/origin/method security, multi-tab session routing, and requestId deduplication', async () => {
    const bridge = await startTestBridgeServer();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ng-bridge-'));
    const discoveryPath = path.join(tmpDir, '.agent-bridge.json');

    try {
      writeBridgeDiscoveryFile(discoveryPath, {
        host: '127.0.0.1',
        port: 5173,
        url: bridge.baseUrl,
        token: bridge.token,
        pid: process.pid,
      });
      const stat = fs.statSync(discoveryPath);
      expect(stat.mode & 0o777).toBe(0o600);

      // Missing token -> 401 UNAUTHORIZED.
      const unauth = await httpJson(`${bridge.baseUrl}/api/agent/sessions`);
      expect(unauth.status).toBe(401);
      expect(unauth.json.code).toBe('UNAUTHORIZED');

      // Disallowed Origin (external site AND another localhost port) -> 403 FORBIDDEN_ORIGIN.
      const badOrigin = await httpJson(`${bridge.baseUrl}/api/agent/sessions`, {
        headers: {
          'X-Agent-Token': bridge.token,
          Origin: 'https://evil.example.com',
        },
      });
      expect(badOrigin.status).toBe(403);
      expect(badOrigin.json.code).toBe('FORBIDDEN_ORIGIN');

      const otherPortOrigin = await httpJson(`${bridge.baseUrl}/api/agent/sessions`, {
        headers: {
          'X-Agent-Token': bridge.token,
          Origin: 'http://127.0.0.1:9999',
        },
      });
      expect(otherPortOrigin.status).toBe(403);
      expect(otherPortOrigin.json.code).toBe('FORBIDDEN_ORIGIN');

      // Same-origin header matching Host:port -> 200 OK.
      const sameOrigin = await httpJson(`${bridge.baseUrl}/api/agent/sessions`, {
        headers: {
          'X-Agent-Token': bridge.token,
          Origin: bridge.baseUrl,
        },
      });
      expect(sameOrigin.status).toBe(200);
      expect(sameOrigin.json.ok).toBe(true);

      // Wrong HTTP method -> 405 METHOD_NOT_ALLOWED.
      const wrongMethod = await httpJson(`${bridge.baseUrl}/api/agent/operations`, {
        method: 'GET',
        headers: { 'X-Agent-Token': bridge.token },
      });
      expect(wrongMethod.status).toBe(405);
      expect(wrongMethod.json.code).toBe('METHOD_NOT_ALLOWED');

      // Zero ready sessions -> 503 NO_READY_SESSION.
      const noSession = await httpJson(`${bridge.baseUrl}/api/agent/capabilities`, {
        headers: { 'X-Agent-Token': bridge.token },
      });
      expect(noSession.status).toBe(503);
      expect(noSession.json.code).toBe('NO_READY_SESSION');

      // Register two browser sessions.
      const authHeaders = { 'X-Agent-Token': bridge.token };
      await httpJson(`${bridge.baseUrl}/api/agent/_bridge/register`, {
        method: 'POST',
        headers: authHeaders,
        body: { sessionId: 'tab-1', projectId: 'p1', projectName: 'Tab 1', documentRevision: 1 },
      });
      await httpJson(`${bridge.baseUrl}/api/agent/_bridge/register`, {
        method: 'POST',
        headers: authHeaders,
        body: { sessionId: 'tab-2', projectId: 'p2', projectName: 'Tab 2', documentRevision: 2 },
      });

      // Multiple ready sessions without sessionId -> 409 AMBIGUOUS_SESSION.
      const ambiguous = await httpJson(`${bridge.baseUrl}/api/agent/capabilities`, {
        headers: authHeaders,
      });
      expect(ambiguous.status).toBe(409);
      expect(ambiguous.json.code).toBe('AMBIGUOUS_SESSION');

      // Unknown sessionId -> 404 SESSION_NOT_FOUND.
      const missingSession = await httpJson(`${bridge.baseUrl}/api/agent/state?sessionId=missing`, {
        headers: authHeaders,
      });
      expect(missingSession.status).toBe(404);
      expect(missingSession.json.code).toBe('SESSION_NOT_FOUND');

      // Simulate tab-2 polling and handling an operation once; retry with same requestId deduplicates.
      let executedCount = 0;
      const tab2Worker = (async () => {
        const polled = await httpJson(`${bridge.baseUrl}/api/agent/_bridge/poll?sessionId=tab-2`, {
          headers: authHeaders,
        });
        const commands = polled.json.commands as Array<{ commandId: string }>;
        expect(commands).toHaveLength(1);
        executedCount += 1;
        await httpJson(`${bridge.baseUrl}/api/agent/_bridge/result`, {
          method: 'POST',
          headers: authHeaders,
          body: {
            sessionId: 'tab-2',
            commandId: commands[0].commandId,
            status: 200,
            response: { ok: true, documentRevision: 3, appliedCount: 1 },
          },
        });
      })();

      const firstOp = await httpJson(`${bridge.baseUrl}/api/agent/operations`, {
        method: 'POST',
        headers: authHeaders,
        body: {
          sessionId: 'tab-2',
          requestId: 'req-dedupe-1',
          operations: [{ op: 'setMetadata', patch: { name: 'Updated' } }],
        },
      });
      await tab2Worker;
      expect(firstOp.status).toBe(200);
      expect(firstOp.json).toMatchObject({ ok: true, documentRevision: 3, requestId: 'req-dedupe-1' });

      // Retry same requestId -> returns cached response without dispatching a second command.
      const retryOp = await httpJson(`${bridge.baseUrl}/api/agent/operations`, {
        method: 'POST',
        headers: authHeaders,
        body: {
          sessionId: 'tab-2',
          requestId: 'req-dedupe-1',
          operations: [{ op: 'setMetadata', patch: { name: 'Updated' } }],
        },
      });
      expect(retryOp.status).toBe(200);
      expect(retryOp.json).toMatchObject({ ok: true, documentRevision: 3, requestId: 'req-dedupe-1' });
      expect(executedCount).toBe(1);

      removeBridgeDiscoveryFile(discoveryPath, bridge.token);
      expect(fs.existsSync(discoveryPath)).toBe(false);
    } finally {
      await bridge.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('wires deepLearningExtension.agentCapabilities for PyTorch code export and 3D PNG capture', async () => {
    const api = createAgentApi();
    const loaded = api.loadPreset('preset-resnet-block');
    expect(loaded.ok).toBe(true);

    const codeResult = await api.exportCode();
    expect(codeResult.ok).toBe(true);
    if (codeResult.ok) {
      expect(codeResult.language).toBe('python');
      expect(codeResult.code).toContain('class CustomModel(nn.Module)');
      expect(codeResult.code).toContain('# [Note]');
    }

    // Without mounted 3D viewport, capturePreviewPng returns VIEWPORT_3D_UNAVAILABLE.
    const unavailable = await api.capturePreviewPng({ target: 'viewport3d' });
    expect(unavailable).toMatchObject({ ok: false, code: 'VIEWPORT_3D_UNAVAILABLE' });

    // With registered 3D capture callback returning null (e.g. collapsed/hidden), returns VIEWPORT_3D_UNAVAILABLE.
    const unregisterCollapsed = registerViewport3DCapture(() => null);
    try {
      const collapsed = await api.capturePreviewPng({ target: 'viewport3d' });
      expect(collapsed).toMatchObject({ ok: false, code: 'VIEWPORT_3D_UNAVAILABLE' });
    } finally {
      unregisterCollapsed();
    }

    // With registered 3D capture callback, capturePreviewPng returns the PNG data URL.
    const unregister = registerViewport3DCapture(() => 'data:image/png;base64,iVBORw0KGgo=');
    try {
      const captured = await api.capturePreviewPng({ target: 'viewport3d' });
      expect(captured).toMatchObject({
        ok: true,
        target: 'viewport3d',
        mimeType: 'image/png',
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      });
    } finally {
      unregister();
    }
  });

  it('prevents screenshot revision mislabeling under concurrent edits and returns REVISION_CONFLICT on continuous churn', async () => {
    const built = createAgentApi().buildDiagram({
      name: 'Concurrent Capture',
      autoLayout: false,
      nodes: [{ id: 'n1', type: 'core.shape.rect', title: 'V1', position: { x: 0, y: 0 } }],
    });
    expect(built.ok).toBe(true);
    const revBefore = useFlowStore.getState().documentRevision;

    // Case 1: Concurrent edit happens during the first async rasterize; retry settles on new revision and matches SVG content.
    let rasterizeCalls = 0;
    const apiRetry = createAgentApi({
      waitForRenderSettled: async () => undefined,
      rasterizeSvg: async (svg) => {
        rasterizeCalls += 1;
        if (rasterizeCalls === 1) {
          expect(svg).toContain('>V1<');
          useFlowStore.getState().updateNodeData('n1', { title: 'V2' });
          return 'data:image/png;base64,STALE_V1';
        }
        expect(svg).toContain('>V2<');
        return 'data:image/png;base64,FRESH_V2';
      },
    });

    const settled = await apiRetry.capturePreviewPng({ target: 'canvas2d' });
    expect(rasterizeCalls).toBe(2);
    expect(settled).toMatchObject({
      ok: true,
      target: 'canvas2d',
      documentRevision: revBefore + 1,
      dataUrl: 'data:image/png;base64,FRESH_V2',
    });

    // Case 2: Concurrent edits continue on every attempt -> returns REVISION_CONFLICT instead of stale image + newer revision.
    let counter = 0;
    const apiChurn = createAgentApi({
      waitForRenderSettled: async () => undefined,
      rasterizeSvg: async () => {
        counter += 1;
        useFlowStore.getState().updateNodeData('n1', { title: `Churn_${counter}` });
        return `data:image/png;base64,CHURN_${counter}`;
      },
    });

    const conflicted = await apiChurn.capturePreviewPng({ target: 'canvas2d' });
    expect(counter).toBe(4);
    expect(conflicted).toMatchObject({
      ok: false,
      code: 'REVISION_CONFLICT',
    });
  });

  it('runs the pure Node headless CLI for capabilities, build, validate, render-svg, and export-py', async () => {
    const files = new Map<string, string>();
    const outLogs: string[] = [];
    const errLogs: string[] = [];
    const io = {
      stdout: (text: string) => { outLogs.push(text); },
      stderr: (text: string) => { errLogs.push(text); },
      readFile: (filePath: string) => {
        const val = files.get(filePath);
        if (val === undefined) throw new Error(`Missing test file: ${filePath}`);
        return val;
      },
      writeFile: (filePath: string, content: string) => {
        files.set(filePath, content);
      },
    };

    expect(await runAgentCli(['capabilities'], io)).toBe(0);
    const caps = JSON.parse(outLogs.pop()!) as { nodeTypes: Array<{ type: string }> };
    expect(caps.nodeTypes.some((n) => n.type === 'core.shape.rect')).toBe(true);
    expect(caps.nodeTypes.some((n) => n.type === 'dl.conv2d')).toBe(true);

    files.set('spec.json', JSON.stringify({
      name: 'CLI CNN',
      nodes: [
        { id: 'in', type: 'dl.input', customProps: { mode: 'image', batch_size: 1, channels: 3, height: 16, width: 16 } },
        { id: 'conv', type: 'dl.conv2d', customProps: { in_channels: 3, out_channels: 8, kernel_size: 3, stride: 1, padding: 1 } },
      ],
      edges: [{ id: 'e1', source: 'in', target: 'conv' }],
    }));

    expect(await runAgentCli(['build', '--spec', 'spec.json', '--out', 'model.flow.json', '--svg', 'model.svg', '--py', 'model.py'], io)).toBe(0);
    expect(files.get('model.svg')).toContain('<svg');
    expect(files.get('model.svg')).toContain('[B, 8, 16, 16]');
    expect(files.get('model.py')).toContain('nn.Conv2d(3, 8');
    expect(errLogs).toEqual([]);

    expect(await runAgentCli(['validate', '--in', 'model.flow.json'], io)).toBe(0);
    const validated = JSON.parse(outLogs.pop()!) as { ok: boolean; evaluationErrors: unknown[] };
    expect(validated.ok).toBe(true);
    expect(validated.evaluationErrors).toEqual([]);

    expect(await runAgentCli(['render-svg', '--in', 'model.flow.json', '--out', 're.svg'], io)).toBe(0);
    expect(files.get('re.svg')).toContain('<svg');

    expect(await runAgentCli(['export-py', '--in', 'model.flow.json', '--out', 're.py'], io)).toBe(0);
    expect(files.get('re.py')).toContain('class CustomModel(nn.Module)');
  });

  it('exports pure-vector XML-escaped SVG and validates all 11 new built-in nodes & core.custom', async () => {
    const api = createAgentApi();
    const caps = api.getCapabilities();
    const expectedTypes = [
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
    for (const nodeType of expectedTypes) {
      expect(caps.nodeTypes.some((item) => item.type === nodeType)).toBe(true);
    }
    const tableCap = caps.nodeTypes.find((item) => item.type === 'core.card.table');
    expect(Array.isArray(tableCap?.defaultCustomProps?.rows)).toBe(true);

    const safePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

    const unsafeReject = api.buildDiagram({
      name: 'Unsafe Image Reject',
      autoLayout: false,
      nodes: [
        {
          id: 'bad_img',
          type: 'core.card.image',
          position: { x: 0, y: 0 },
          customProps: { src: 'javascript:alert(1)' },
        },
      ],
    });
    expect(unsafeReject).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });

    const built = api.buildDiagram({
      name: 'V2.2 全部新增节点',
      autoLayout: false,
      nodes: [
        {
          id: 'swim',
          type: 'core.card.swimlane',
          title: '处理泳道 <A>',
          position: { x: 0, y: 0 },
          width: 960,
          height: 520,
          customProps: {
            orientation: 'vertical',
            lanes: [
              { id: 'l1', title: '前端 & 客户端', color: '#e0e7ff' },
              { id: 'l2', title: '后端服务', color: '#dbeafe' },
            ],
          },
        },
        {
          id: 'para',
          type: 'core.shape.parallelogram',
          title: '输入数据集',
          position: { x: 40, y: 80 },
        },
        {
          id: 'sub',
          type: 'core.shape.subprocess',
          title: '鉴权子流程',
          position: { x: 240, y: 80 },
        },
        {
          id: 'doc',
          type: 'core.shape.document',
          title: '审计日志.md',
          position: { x: 440, y: 80 },
        },
        {
          id: 'callout',
          type: 'core.shape.callout',
          title: '注意 <边界>',
          position: { x: 640, y: 80 },
          customProps: { tailDirection: 'top-right' },
        },
        {
          id: 'merge',
          type: 'core.merge',
          title: '分支汇合',
          position: { x: 40, y: 220 },
          customProps: { strategy: 'all' },
        },
        {
          id: 'tbl',
          type: 'core.card.table',
          title: 'orders <v2>',
          position: { x: 260, y: 210 },
          customProps: {
            rows: [
              { id: 'r1', name: '<id>', type: 'uuid', pk: true },
              { id: 'r2', name: 'payload', type: 'varchar&text', pk: false },
            ],
          },
        },
        {
          id: 'img',
          type: 'core.card.image',
          title: '架构图',
          position: { x: 540, y: 210 },
          customProps: { src: safePng, alt: 'Preview <PNG>', fit: 'cover', showCaption: true },
        },
        {
          id: 'code',
          type: 'core.card.code',
          title: '校验脚本',
          position: { x: 40, y: 360 },
          customProps: {
            language: 'python',
            code: 'if a < b:\n    print("ok & safe")',
            showLineNumbers: true,
          },
        },
        {
          id: 'custom_hex',
          type: 'core.custom',
          title: '网关 <Hex>',
          position: { x: 360, y: 370 },
          width: 210,
          height: 130,
          rotation: 30,
          customProps: {
            shapeVariant: 'hexagon',
            badge: 'GATE',
            iconName: 'shield',
            accentColor: '#4f46e5',
            fillColor: '#ffffff',
            strokeColor: '#4f46e5',
          },
        },
        {
          id: 'out',
          type: 'core.output',
          title: '完成输出',
          position: { x: 640, y: 380 },
          customProps: { outputLabel: 'HTTP 200' },
        },
      ],
      edges: [
        { id: 'e_merge_tbl', source: 'merge', target: 'tbl', label: 'join' },
        { id: 'e_custom_out', source: 'custom_hex', target: 'out', label: 'done' },
      ],
    });
    expect(built.ok).toBe(true);

    const exported = api.exportSvg();
    expect(exported.ok).toBe(true);
    const { svg } = exported;

    // Swimlane renders behind edges and foreground nodes.
    const swimIdx = svg.indexOf('data-node-id="swim"');
    const edgeIdx = svg.indexOf('data-edge-id="e_merge_tbl"');
    const tblIdx = svg.indexOf('data-node-id="tbl"');
    expect(swimIdx).toBeGreaterThan(-1);
    expect(edgeIdx).toBeGreaterThan(swimIdx);
    expect(tblIdx).toBeGreaterThan(edgeIdx);

    // Every new node type and XML escaping check.
    expect(svg).toContain('处理泳道 &lt;A&gt;');
    expect(svg).toContain('前端 &amp; 客户端');
    expect(svg).toContain('纵向泳道');
    expect(svg).toContain('注意 &lt;边界&gt;');
    expect(svg).toContain('PK');
    expect(svg).toContain('&lt;id&gt;');
    expect(svg).toContain('varchar&amp;text');
    expect(svg).toContain(`<image`);
    expect(svg).toContain(`href="${safePng}"`);
    expect(svg).toContain('Preview &lt;PNG&gt;');
    expect(svg).toContain('PYTHON');
    expect(svg).toContain('print(&quot;ok &amp; safe&quot;)');
    expect(svg).toMatch(/<clipPath id="clip-code-\d+"/);
    expect(svg).toMatch(/clip-path="url\(#clip-code-\d+\)"/);
    expect(svg).toContain('GATE');
    expect(svg).toContain('data-custom-icon="shield"');
    expect(svg).toContain('网关 &lt;Hex&gt;');
    expect(svg).toContain('transform="rotate(30, 465, 435)"');
    expect(svg).toContain('HTTP 200');
    expect(svg).toContain('策略: all');

    // Direct svgExporter call also refuses unsafe image URI if passed malformed node data.
    const unsafeDirectSvg = exportGraphToSvg({
      nodes: [
        {
          id: 'unsafe_direct',
          type: 'core.card.image',
          position: { x: 0, y: 0 },
          data: { title: 'Bad', customProps: { src: 'data:text/html;base64,PHNjcmlwdD4=' } },
        },
      ],
      edges: [],
    });
    expect(unsafeDirectSvg.svg).not.toContain('<image');
    expect(unsafeDirectSvg.svg).toContain('图片地址无效');

    // Headless CLI build & SVG export with core.custom and table nodes.
    const files = new Map<string, string>();
    const cliOut: string[] = [];
    const cliErr: string[] = [];
    const io = {
      stdout: (text: string) => { cliOut.push(text); },
      stderr: (text: string) => { cliErr.push(text); },
      readFile: (filePath: string) => {
        const value = files.get(filePath);
        if (value === undefined) throw new Error(`Missing test file: ${filePath}`);
        return value;
      },
      writeFile: (filePath: string, content: string) => {
        files.set(filePath, content);
      },
    };
    files.set('v22-spec.json', JSON.stringify({
      name: 'V2.2 CLI Spec',
      nodes: [
        {
          id: 'c1',
          type: 'core.custom',
          title: 'CLI Custom Card',
          customProps: { shapeVariant: 'card', badge: 'SERVICE', iconName: 'server', region: 'cn-east' },
        },
        {
          id: 'code_long',
          type: 'core.card.code',
          title: 'Long SQL',
          width: 260,
          height: 160,
          customProps: {
            language: 'sql',
            code: 'SELECT id, email, created_at, updated_at, payload_json, audit_trail FROM core_orders WHERE status = "active";',
            showLineNumbers: true,
          },
        },
        {
          id: 'out1',
          type: 'core.output',
          title: 'Done',
        },
      ],
      edges: [{ id: 'e_cli', source: 'c1', target: 'out1' }],
    }));

    expect(await runAgentCli(['build', '--spec', 'v22-spec.json', '--out', 'v22.flow.json', '--svg', 'v22.svg'], io)).toBe(0);
    expect(cliErr).toEqual([]);
    const cliSvg = files.get('v22.svg')!;
    expect(cliSvg).toContain('CLI Custom Card');
    expect(cliSvg).toContain('SERVICE');
    expect(cliSvg).toContain('data-custom-icon="server"');
    expect(cliSvg).toContain('region: cn-east');
    expect(cliSvg).toMatch(/<clipPath id="clip-code-\d+"/);
    expect(cliSvg).toMatch(/clip-path="url\(#clip-code-\d+\)"/);
    expect(files.get('v22.flow.json')).toContain('"core.custom"');

    // Regression tests: collision-free clipPath IDs for "query/A" vs "query_A",
    // strict narrow-card clip clamping, and prototype-chain safe iconName fallback.
    const edgeCaseSvg = exportGraphToSvg({
      nodes: [
        {
          id: 'query/A',
          type: 'core.card.code',
          position: { x: 10, y: 20 },
          width: 220,
          height: 120,
          data: { title: 'Query A', customProps: { language: 'sql', code: 'SELECT 1;' } },
        },
        {
          id: 'query_A',
          type: 'core.card.code',
          position: { x: 260, y: 20 },
          width: 220,
          height: 120,
          data: { title: 'Query B', customProps: { language: 'sql', code: 'SELECT 2;' } },
        },
        {
          id: 'narrow_code',
          type: 'core.card.code',
          position: { x: 500, y: 20 },
          width: 24,
          height: 30,
          data: { title: 'Tiny', customProps: { language: 'sql', code: 'SELECT 3;' } },
        },
        {
          id: 'proto_custom',
          type: 'core.custom',
          position: { x: 10, y: 180 },
          width: 200,
          height: 120,
          data: {
            title: 'Proto Fallback',
            customProps: { shapeVariant: 'card', iconName: 'constructor' },
          },
        },
      ],
      edges: [],
    }).svg;

    const clipIds = [...edgeCaseSvg.matchAll(/<clipPath id="(clip-code-\d+)"/g)].map((m) => m[1]);
    expect(clipIds).toEqual(['clip-code-1', 'clip-code-2', 'clip-code-3']);
    expect(new Set(clipIds).size).toBe(3);

    // Narrow card clip rect stays strictly inside [500..524, 20..50].
    const narrowClipMatch = edgeCaseSvg.match(
      /<clipPath id="clip-code-3"><rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/,
    );
    expect(narrowClipMatch).not.toBeNull();
    const [, nx, ny, nw, nh] = narrowClipMatch!.map(Number);
    expect(nx).toBeGreaterThanOrEqual(500);
    expect(nx + nw).toBeLessThanOrEqual(524);
    expect(ny).toBeGreaterThanOrEqual(20);
    expect(ny + nh).toBeLessThanOrEqual(50);

    // Prototype key "constructor" safely falls back to sparkles instead of rendering empty icon paths.
    expect(edgeCaseSvg).toContain('data-custom-icon="sparkles"');
    expect(edgeCaseSvg).not.toContain('data-custom-icon="constructor"');
    expect(edgeCaseSvg).not.toContain('function Object()');
  });
});
