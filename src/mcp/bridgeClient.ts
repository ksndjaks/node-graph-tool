import type { McpBusinessError, McpErrorCode, McpToolContext } from './types';
import { mcpError } from './types';

/** Loopback-only Bridge endpoint plus its bearer token (never logged, never returned). */
export interface BridgeConfig {
  baseUrl: string;
  token: string;
}

export interface BridgeSessionSummary {
  sessionId: string;
  projectId: string;
  projectName: string;
  documentRevision: number;
  ready: boolean;
  has3dViewport: boolean;
  registeredAt: number;
  lastSeenAt: number;
}

export type BridgeCallResult =
  | { ok: true; status: number; body: Record<string, unknown> }
  | McpBusinessError;

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** Bridge error codes (protocol level) mapped onto MCP business codes. */
const BRIDGE_CODE_MAP: Record<string, McpErrorCode> = {
  UNAUTHORIZED: 'BRIDGE_UNAUTHORIZED',
  FORBIDDEN_ORIGIN: 'BRIDGE_UNAUTHORIZED',
  METHOD_NOT_ALLOWED: 'UNSUPPORTED_OPERATION',
  INVALID_PAYLOAD: 'INVALID_ARGUMENT',
  NO_READY_SESSION: 'NO_READY_SESSION',
  AMBIGUOUS_SESSION: 'AMBIGUOUS_SESSION',
  SESSION_NOT_FOUND: 'SESSION_NOT_FOUND',
  TRANSACTION_IN_PROGRESS: 'TRANSACTION_IN_PROGRESS',
  REVISION_CONFLICT: 'REVISION_CONFLICT',
  HASH_CONFLICT: 'HASH_CONFLICT',
  LOCK_TIMEOUT: 'IO_ERROR',
  VIEWPORT_3D_UNAVAILABLE: 'VIEWPORT_3D_UNAVAILABLE',
  EXECUTION_TIMEOUT: 'BRIDGE_UNAVAILABLE',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  EXTENSION_UNAVAILABLE: 'UNSUPPORTED_OPERATION',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
};

/** Only explicit loopback hosts may be contacted: `0.0.0.0`, LAN IPs and DNS names are refused. */
export function isLoopbackBridgeUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  return LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase());
}

function bridgeFailure(code: McpErrorCode, message: string, details?: Record<string, unknown>): McpBusinessError {
  return mcpError(code, message, { retryable: false, ...(details ? { details } : {}) });
}

/**
 * Builds a usable Bridge config from the dev-server discovery file.
 * The token never appears in an error message or a returned payload.
 */
export function normalizeBridgeConfig(raw: unknown): BridgeConfig | McpBusinessError {
  if (typeof raw !== 'object' || raw === null) {
    return bridgeFailure('BRIDGE_UNAVAILABLE', 'Bridge 配置文件内容无效，请确认 Vite 开发服务正在运行。');
  }
  const record = raw as Record<string, unknown>;
  const token = typeof record.token === 'string' ? record.token.trim() : '';
  if (token.length === 0) {
    return bridgeFailure('BRIDGE_UNAVAILABLE', 'Bridge 配置文件缺少鉴权令牌，请重新启动 Vite 开发服务。');
  }
  const candidates: string[] = [];
  if (typeof record.url === 'string' && record.url.trim().length > 0) candidates.push(record.url.trim());
  const host = typeof record.host === 'string' ? record.host.trim() : '';
  const port = typeof record.port === 'number' ? record.port : Number(record.port);
  if (host.length > 0 && Number.isFinite(port) && port > 0) {
    const normalizedHost = host === '::1' ? '[::1]' : host;
    candidates.push(`http://${normalizedHost}:${port}`);
  }
  for (const candidate of candidates) {
    if (!isLoopbackBridgeUrl(candidate)) continue;
    return { baseUrl: candidate.replace(/\/+$/, ''), token };
  }
  return bridgeFailure('BRIDGE_UNAVAILABLE', 'Bridge 地址不是回环地址，已拒绝连接。');
}

/** Copies a Bridge `details` object (array values are dropped: they are not machine-readable codes). */
function pickBridgeDetails(body: Record<string, unknown>): Record<string, unknown> {
  const details = body.details;
  if (typeof details !== 'object' || details === null || Array.isArray(details)) return {};
  return details as Record<string, unknown>;
}

/** Maps a non-2xx Bridge response body onto an MCP business error. */
export function toBridgeError(status: number, body: Record<string, unknown>): McpBusinessError {
  const rawCode = typeof body.code === 'string' ? body.code : '';
  const mapped = BRIDGE_CODE_MAP[rawCode]
    ?? (status === 401 ? 'BRIDGE_UNAUTHORIZED' : status === 404 ? 'SESSION_NOT_FOUND' : status === 409 ? 'AMBIGUOUS_SESSION' : 'BRIDGE_UNAVAILABLE');
  const message = typeof body.error === 'string' && body.error.length > 0
    ? body.error
    : `Bridge 请求失败（HTTP ${status}）。`;
  const details: Record<string, unknown> = rawCode ? { bridgeCode: rawCode, status } : { status };
  // Conflict codes stay top-level and retryable: the agent re-reads the revision and retries.
  const retryable = mapped === 'BRIDGE_UNAVAILABLE'
    || mapped === 'REVISION_CONFLICT'
    || mapped === 'TRANSACTION_IN_PROGRESS'
    || mapped === 'HASH_CONFLICT'
    || rawCode === 'EXECUTION_TIMEOUT';
  return {
    ok: false,
    code: mapped,
    message,
    retryable,
    details: { ...details, ...pickBridgeDetails(body) },
  };
}

/**
 * One authenticated Bridge request. Redirects are never followed (a redirect would
 * silently leave the loopback origin), and the token is confined to the header.
 */
export async function callBridge(
  ctx: McpToolContext,
  config: BridgeConfig,
  pathname: string,
  init: { method: 'GET' | 'POST'; body?: Record<string, unknown> } = { method: 'GET' },
): Promise<BridgeCallResult> {
  if (!isLoopbackBridgeUrl(config.baseUrl)) {
    return bridgeFailure('BRIDGE_UNAVAILABLE', 'Bridge 地址不是回环地址，已拒绝连接。');
  }
  const headers: Record<string, string> = {
    'X-Agent-Token': config.token,
    Accept: 'application/json',
  };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';

  let response: Response;
  try {
    response = await ctx.fetchImpl(`${config.baseUrl}${pathname}`, {
      method: init.method,
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      redirect: 'manual',
    });
  } catch (error) {
    return {
      ok: false,
      code: 'BRIDGE_UNAVAILABLE',
      message: `无法连接本地 Bridge（${error instanceof Error ? error.message : String(error)}），请确认 Vite 开发服务正在运行。`,
      retryable: true,
    };
  }

  if (response.status >= 300 && response.status < 400) {
    return bridgeFailure('BRIDGE_UNAVAILABLE', 'Bridge 返回了重定向响应，出于安全考虑已拒绝跟随。');
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed = await response.json() as unknown;
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    if (response.ok) {
      return bridgeFailure('BRIDGE_UNAVAILABLE', `Bridge 返回了非 JSON 响应（HTTP ${response.status}）。`);
    }
  }

  if (!response.ok) return toBridgeError(response.status, body);
  return { ok: true, status: response.status, body };
}

/** Reads the live tab list; tolerates the Bridge being down without throwing. */
export async function listBridgeSessions(
  ctx: McpToolContext,
  config: BridgeConfig,
): Promise<{ ok: true; sessions: BridgeSessionSummary[] } | McpBusinessError> {
  const result = await callBridge(ctx, config, '/api/agent/sessions');
  if (!result.ok) return result;
  const raw = Array.isArray(result.body.sessions) ? result.body.sessions : [];
  const sessions = raw.map((entry) => {
    const record = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    return {
      sessionId: typeof record.sessionId === 'string' ? record.sessionId : '',
      projectId: typeof record.projectId === 'string' ? record.projectId : '',
      projectName: typeof record.projectName === 'string' ? record.projectName : '',
      documentRevision: typeof record.documentRevision === 'number' ? record.documentRevision : 0,
      ready: record.ready !== false,
      has3dViewport: record.has3dViewport === true,
      registeredAt: typeof record.registeredAt === 'number' ? record.registeredAt : 0,
      lastSeenAt: typeof record.lastSeenAt === 'number' ? record.lastSeenAt : 0,
    } satisfies BridgeSessionSummary;
  });
  return { ok: true, sessions };
}

/**
 * Picks the explicit `sessionId` or the single ready tab.
 * Several ready tabs without an explicit id is an error, never a silent guess.
 */
export function selectBridgeSession(
  sessions: BridgeSessionSummary[],
  requestedSessionId: string | undefined,
): { ok: true; session: BridgeSessionSummary } | McpBusinessError {
  const ready = sessions.filter((session) => session.ready);
  if (requestedSessionId) {
    const match = sessions.find((session) => session.sessionId === requestedSessionId);
    if (!match || !match.ready) {
      return bridgeFailure('SESSION_NOT_FOUND', `未找到就绪的浏览器标签页会话: ${requestedSessionId}`, {
        sessionId: requestedSessionId,
        availableSessionIds: ready.map((session) => session.sessionId),
      });
    }
    return { ok: true, session: match };
  }
  if (ready.length === 0) {
    return bridgeFailure('NO_READY_SESSION', '当前没有已就绪的浏览器标签页会话，请先打开开发页面。');
  }
  if (ready.length > 1) {
    return bridgeFailure('AMBIGUOUS_SESSION', `存在 ${ready.length} 个就绪标签页，请显式指定 sessionId。`, {
      availableSessionIds: ready.map((session) => session.sessionId),
    });
  }
  return { ok: true, session: ready[0] };
}
