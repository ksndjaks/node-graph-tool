import { useFlowStore } from '../store';
import type { AutoFixLayoutOptions } from './autoFixLayout';
import type { LayoutScoreOptions, LayoutScoreProfile, LayoutScoreWeights } from './layoutScore';
import type { AgentErrorCode, AgentOperation, DiagramSpec, NodeGraphAgentApi } from './types';

interface BridgeBootstrapConfig {
  token: string;
  basePath: string;
}

/** One queued bridge command as the browser tab receives it. */
export interface BridgeCommandPayload {
  commandId: string;
  kind:
    | 'capabilities'
    | 'state'
    | 'lint'
    | 'score'
    | 'operations'
    | 'diagram'
    | 'preset'
    | 'auto-fix'
    | 'export';
  payload: Record<string, unknown>;
}

declare global {
  interface Window {
    __NODE_GRAPH_AGENT_BRIDGE__?: BridgeBootstrapConfig;
  }
}

function createSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Picks only the documented scoring fields out of an untrusted Bridge payload. */
function readScoreOptions(payload: Record<string, unknown>): LayoutScoreOptions {
  const options: LayoutScoreOptions = {};
  if (typeof payload.profile === 'string') options.profile = payload.profile as LayoutScoreProfile;
  if (typeof payload.weights === 'object' && payload.weights !== null) {
    options.weights = payload.weights as Partial<LayoutScoreWeights>;
  }
  return options;
}

/** Picks only the documented auto-fix fields out of an untrusted Bridge payload. */
function readAutoFixOptions(payload: Record<string, unknown>): AutoFixLayoutOptions {
  const options: AutoFixLayoutOptions = {};
  if (typeof payload.maxIterations === 'number') options.maxIterations = payload.maxIterations;
  if (typeof payload.overlapSeparationPx === 'number') options.overlapSeparationPx = payload.overlapSeparationPx;
  if (typeof payload.allowResize === 'boolean') options.allowResize = payload.allowResize;
  if (typeof payload.allowPortReorientation === 'boolean') options.allowPortReorientation = payload.allowPortReorientation;
  if (typeof payload.allowGroupExpansion === 'boolean') options.allowGroupExpansion = payload.allowGroupExpansion;
  if (typeof payload.maxDisplacementPx === 'number') options.maxDisplacementPx = payload.maxDisplacementPx;
  if (typeof payload.profile === 'string') options.profile = payload.profile as LayoutScoreProfile;
  if (typeof payload.weights === 'object' && payload.weights !== null) {
    options.weights = payload.weights as Partial<LayoutScoreWeights>;
  }
  if (typeof payload.scoreOptions === 'object' && payload.scoreOptions !== null) {
    options.scoreOptions = payload.scoreOptions as LayoutScoreOptions;
  }
  if (Array.isArray(payload.lockedNodeIds)) {
    options.lockedNodeIds = payload.lockedNodeIds.filter((value): value is string => typeof value === 'string');
  }
  if (Array.isArray(payload.lockedGroupIds)) {
    options.lockedGroupIds = payload.lockedGroupIds.filter((value): value is string => typeof value === 'string');
  }
  return options;
}

function statusForErrorCode(code: AgentErrorCode | undefined): number {
  switch (code) {
    case 'TRANSACTION_IN_PROGRESS':
    case 'REVISION_CONFLICT':
    case 'AMBIGUOUS_SESSION':
      return 409;
    case 'NO_READY_SESSION':
    case 'VIEWPORT_3D_UNAVAILABLE':
    case 'EXTENSION_UNAVAILABLE':
      return 503;
    case 'SESSION_NOT_FOUND':
      return 404;
    case 'UNAUTHORIZED':
      return 401;
    case 'FORBIDDEN_ORIGIN':
      return 403;
    case 'METHOD_NOT_ALLOWED':
      return 405;
    case 'EXECUTION_TIMEOUT':
      return 504;
    case 'VALIDATION_ERROR':
    case 'INVALID_PAYLOAD':
      return 400;
    default:
      return 500;
  }
}

async function hasMounted3dViewport(api: NodeGraphAgentApi): Promise<boolean> {
  if (typeof document !== 'undefined') {
    const container = document.querySelector<HTMLElement>('[data-testid="tensor-viewport-3d"]');
    if (!container || !container.isConnected) return false;
    const rect = container.getBoundingClientRect();
    return container.offsetParent !== null && rect.width > 0 && rect.height > 0;
  }
  const caps = api.getCapabilities();
  return caps.extensions.some((ext) => ext.enabled && ext.capabilities?.has3dViewport === true);
}

function readTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readNodeIdList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids = [...new Set(value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0))];
  return ids.length > 0 ? ids : undefined;
}

/** Executes one queued bridge command against the tab's Agent SDK. */
export async function executeBridgeCommand(
  api: NodeGraphAgentApi,
  command: BridgeCommandPayload,
): Promise<{ status: number; response: Record<string, unknown> }> {
  const payload = command.payload ?? {};
  try {
    switch (command.kind) {
      case 'capabilities': {
        const group = readTrimmedString(payload.group);
        const extension = readTrimmedString(payload.extension);
        const capabilities = payload.detail === 'compact'
          ? api.getCapabilities({ detail: 'compact', group, extension })
          : api.getCapabilities({ detail: 'full', group, extension });
        return { status: 200, response: capabilities as unknown as Record<string, unknown> };
      }
      case 'state': {
        const nodeIds = readNodeIdList(payload.nodeIds);
        const summary = payload.detail === 'compact'
          ? api.getGraphSummary({ detail: 'compact', nodeIds })
          : payload.detail === 'normal'
            ? api.getGraphSummary({ detail: 'normal', nodeIds })
            : api.getGraphSummary({ nodeIds });
        return { status: 200, response: summary as unknown as Record<string, unknown> };
      }
      case 'lint': {
        return { status: 200, response: api.lintLayout() as unknown as Record<string, unknown> };
      }
      case 'operations': {
        const expectedRevision = typeof payload.expectedRevision === 'number'
          ? payload.expectedRevision
          : undefined;
        const result = api.applyOperations(
          payload.operations as AgentOperation[],
          { expectedRevision, includeLayoutWarnings: payload.includeLayoutWarnings === true },
        );
        return {
          status: result.ok ? 200 : statusForErrorCode(result.code),
          response: result as unknown as Record<string, unknown>,
        };
      }
      case 'diagram': {
        const expectedRevision = typeof payload.expectedRevision === 'number'
          ? payload.expectedRevision
          : undefined;
        const result = api.buildDiagram(
          payload.spec as DiagramSpec,
          { expectedRevision, includeLayoutWarnings: payload.includeLayoutWarnings === true },
        );
        return {
          status: result.ok ? 200 : statusForErrorCode(result.code),
          response: result as unknown as Record<string, unknown>,
        };
      }
      case 'score': {
        const result = api.scoreLayout(readScoreOptions(payload));
        return {
          status: result.ok ? 200 : statusForErrorCode(result.code),
          response: result as unknown as Record<string, unknown>,
        };
      }
      case 'preset': {
        const expectedRevision = typeof payload.expectedRevision === 'number'
          ? payload.expectedRevision
          : undefined;
        const result = api.loadPreset(
          String(payload.presetId ?? ''),
          expectedRevision !== undefined ? { expectedRevision } : undefined,
        );
        return {
          status: result.ok ? 200 : statusForErrorCode(result.code),
          response: result as unknown as Record<string, unknown>,
        };
      }
      case 'auto-fix': {
        const expectedRevision = typeof payload.expectedRevision === 'number'
          ? payload.expectedRevision
          : undefined;
        const result = api.autoFixLayout({
          ...readAutoFixOptions(payload),
          dryRun: payload.dryRun !== false,
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        });
        return {
          status: result.ok ? 200 : statusForErrorCode(result.code),
          response: result as unknown as Record<string, unknown>,
        };
      }
      case 'export': {
        const format = String(payload.format ?? '');
        if (format === 'flow-json') {
          return { status: 200, response: api.exportFlowJson() as unknown as Record<string, unknown> };
        }
        if (format === 'svg') {
          return { status: 200, response: api.exportSvg() as unknown as Record<string, unknown> };
        }
        if (format === 'code') {
          const result = await api.exportCode();
          return {
            status: result.ok ? 200 : statusForErrorCode(result.code),
            response: result as unknown as Record<string, unknown>,
          };
        }
        if (format === 'png-2d' || format === 'png-3d') {
          const result = await api.capturePreviewPng({
            target: format === 'png-2d' ? 'canvas2d' : 'viewport3d',
            width: typeof payload.width === 'number' ? payload.width : undefined,
            height: typeof payload.height === 'number' ? payload.height : undefined,
            scale: typeof payload.scale === 'number' ? payload.scale : undefined,
          });
          return {
            status: result.ok ? 200 : statusForErrorCode(result.code),
            response: result as unknown as Record<string, unknown>,
          };
        }
        return {
          status: 400,
          response: { ok: false, code: 'INVALID_PAYLOAD', error: `不支持的导出格式: ${format}` },
        };
      }
    }
  } catch (error) {
    return {
      status: 500,
      response: {
        ok: false,
        code: 'INTERNAL_ERROR',
        error: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

/** Connects the current browser tab to the local Vite Agent Bridge after draft restoration. */
export function startBrowserAgentBridge(api: NodeGraphAgentApi): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const bootstrap = window.__NODE_GRAPH_AGENT_BRIDGE__;
  if (!bootstrap?.token || !bootstrap?.basePath) return () => undefined;

  const sessionId = createSessionId();
  const basePath = bootstrap.basePath.replace(/\/+$/, '');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Agent-Token': bootstrap.token,
  };
  let stopped = false;

  const sessionSnapshot = async () => {
    const state = useFlowStore.getState();
    return {
      sessionId,
      projectId: state.metadata.id,
      projectName: state.metadata.name,
      documentRevision: state.documentRevision,
      ready: true,
      has3dViewport: await hasMounted3dViewport(api),
    };
  };

  const postBridge = async (route: string, body: Record<string, unknown>): Promise<void> => {
    await fetch(`${basePath}/_bridge/${route}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  };

  const pollLoop = async (): Promise<void> => {
    try {
      await postBridge('register', await sessionSnapshot());
    } catch {
      // Dev bridge may be unavailable in non-serve environments.
      return;
    }

    while (!stopped) {
      try {
        const res = await fetch(`${basePath}/_bridge/poll?sessionId=${encodeURIComponent(sessionId)}`, {
          method: 'GET',
          headers: { 'X-Agent-Token': bootstrap.token },
        });
        if (!res.ok) {
          if (res.status === 404) {
            await postBridge('register', await sessionSnapshot());
          } else {
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
          continue;
        }
        const data = (await res.json()) as { commands?: BridgeCommandPayload[] };
        for (const command of data.commands ?? []) {
          const outcome = await executeBridgeCommand(api, command);
          await postBridge('result', {
            sessionId,
            commandId: command.commandId,
            status: outcome.status,
            response: outcome.response,
          });
        }
      } catch {
        if (!stopped) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
    }
  };

  const heartbeatTimer = window.setInterval(() => {
    if (stopped) return;
    void sessionSnapshot()
      .then((snap) => postBridge('heartbeat', snap))
      .catch(() => undefined);
  }, 5000);

  const handleUnload = () => {
    stopped = true;
    window.clearInterval(heartbeatTimer);
    void fetch(`${basePath}/_bridge/unregister`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ sessionId }),
      keepalive: true,
    }).catch(() => undefined);
  };

  window.addEventListener('pagehide', handleUnload);
  void pollLoop();

  return () => {
    stopped = true;
    window.clearInterval(heartbeatTimer);
    window.removeEventListener('pagehide', handleUnload);
    void postBridge('unregister', { sessionId }).catch(() => undefined);
  };
}
