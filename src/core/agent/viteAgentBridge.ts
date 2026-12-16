import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import type { Plugin, ViteDevServer } from 'vite';
import { LAYOUT_SCORE_PROFILES } from './layoutScore';

export interface BridgeRequest {
  url?: string;
  originalUrl?: string;
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
  once?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array | string>;
}

export interface BridgeResponse {
  statusCode: number;
  setHeader(name: string, value: string): void;
  end(chunk?: string | Uint8Array): void;
}

export type BridgeErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN_ORIGIN'
  | 'METHOD_NOT_ALLOWED'
  | 'INVALID_PAYLOAD'
  | 'NO_READY_SESSION'
  | 'AMBIGUOUS_SESSION'
  | 'SESSION_NOT_FOUND'
  | 'TRANSACTION_IN_PROGRESS'
  | 'REVISION_CONFLICT'
  | 'VIEWPORT_3D_UNAVAILABLE'
  | 'EXECUTION_TIMEOUT'
  | 'VALIDATION_ERROR'
  | 'EXTENSION_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export interface BridgeSessionInfo {
  sessionId: string;
  projectId: string;
  projectName: string;
  documentRevision: number;
  ready: boolean;
  has3dViewport: boolean;
  registeredAt: number;
  lastSeenAt: number;
}

export interface BridgeCommand {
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

export interface AgentBridgeOptions {
  token?: string;
  bridgeFilePath?: string;
  commandTimeoutMs?: number;
  sessionTtlMs?: number;
  dedupeTtlMs?: number;
  pollTimeoutMs?: number;
}

interface PendingCommandEntry {
  resolve: (result: { status: number; body: Record<string, unknown> }) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PollWaiter {
  resolve: (commands: BridgeCommand[]) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface SessionState extends BridgeSessionInfo {
  commandQueue: BridgeCommand[];
  pollWaiter: PollWaiter | null;
  pendingCommands: Map<string, PendingCommandEntry>;
  serialTail: Promise<void>;
}

interface DedupeEntry {
  expiresAt: number;
  promise: Promise<{ status: number; body: Record<string, unknown> }>;
}

const DEFAULT_COMMAND_TIMEOUT_MS = 15_000;
const DEFAULT_SESSION_TTL_MS = 15_000;
const DEFAULT_DEDUPE_TTL_MS = 300_000;
const DEFAULT_POLL_TIMEOUT_MS = 20_000;
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

type BridgeReadCommandKind = 'capabilities' | 'state' | 'lint' | 'score';

const READ_DETAIL_VALUES: Record<'capabilities' | 'state', readonly string[]> = {
  capabilities: ['compact', 'full'],
  state: ['compact', 'normal', 'full'],
};

/**
 * Translates GET query parameters (`detail`, `group`, `extension`, `nodeIds`) into the
 * command payload the browser tab receives, so the two sides share one filter contract.
 */
function readQueryPayload(
  kind: BridgeReadCommandKind,
  searchParams: URLSearchParams,
): { ok: true; payload: Record<string, unknown> } | { ok: false; error: string } {
  const payload: Record<string, unknown> = {};
  if (kind !== 'lint' && kind !== 'score') {
    const detail = searchParams.get('detail')?.trim() ?? '';
    if (detail) {
      const allowed = READ_DETAIL_VALUES[kind];
      if (!allowed.includes(detail)) {
        return { ok: false, error: `detail 必须是 ${allowed.join(' / ')} 之一` };
      }
      payload.detail = detail;
    }
  }
  const group = searchParams.get('group')?.trim() ?? '';
  if (group) payload.group = group;
  const extension = searchParams.get('extension')?.trim() ?? '';
  if (extension) payload.extension = extension;
  const nodeIds = [...new Set(searchParams.getAll('nodeIds')
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter((value) => value.length > 0))];
  if (nodeIds.length > 0) payload.nodeIds = nodeIds;
  if (kind === 'score') {
    // Scoring config is part of the dedupe identity: `profile` and `weights` must travel
    // as query parameters (the GET cache key keeps them), never as body fields.
    const profile = searchParams.get('profile')?.trim() ?? '';
    if (profile) {
      if (!(LAYOUT_SCORE_PROFILES as string[]).includes(profile)) {
        return { ok: false, error: `profile 必须是 ${LAYOUT_SCORE_PROFILES.join(' / ')} 之一` };
      }
      payload.profile = profile;
    }
    const weights = searchParams.get('weights')?.trim() ?? '';
    if (weights) {
      let parsedWeights: unknown;
      try {
        parsedWeights = JSON.parse(weights);
      } catch {
        return { ok: false, error: 'weights 必须是 JSON 对象字符串' };
      }
      if (typeof parsedWeights !== 'object' || parsedWeights === null || Array.isArray(parsedWeights)) {
        return { ok: false, error: 'weights 必须是 JSON 对象字符串' };
      }
      payload.weights = parsedWeights;
    }
  }
  return { ok: true, payload };
}

export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = address.trim().toLowerCase();
  return normalized === '127.0.0.1'
    || normalized === '::1'
    || normalized === '::ffff:127.0.0.1';
}

export function isLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const endBracket = trimmed.indexOf(']');
    if (endBracket === -1) return false;
    const hostPart = trimmed.slice(0, endBracket + 1);
    const rest = trimmed.slice(endBracket + 1);
    if (rest && !/^:\d+$/.test(rest)) return false;
    return LOOPBACK_HOSTS.has(hostPart);
  }
  const [hostname, port, extra] = trimmed.split(':');
  if (extra !== undefined) return false;
  if (port !== undefined && !/^\d+$/.test(port)) return false;
  return LOOPBACK_HOSTS.has(hostname);
}

function normalizeHostWithDefaultPort(host: string, protocol: string): string {
  const lower = host.trim().toLowerCase();
  if (protocol === 'http:' && lower.endsWith(':80')) {
    return lower.slice(0, -3);
  }
  if (protocol === 'https:' && lower.endsWith(':443')) {
    return lower.slice(0, -4);
  }
  return lower;
}

export function isLoopbackOriginHeader(
  originHeader: string | undefined,
  hostHeader?: string | undefined,
): boolean {
  if (originHeader === undefined) return true;
  if (!hostHeader || !isLoopbackHostHeader(hostHeader)) return false;
  try {
    const parsed = new URL(originHeader);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return false;
    const normalizedReqHost = normalizeHostWithDefaultPort(hostHeader, parsed.protocol);
    return parsed.host.toLowerCase() === normalizedReqHost;
  } catch {
    return false;
  }
}

function constantTimeTokenMatch(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const left = Buffer.from(provided, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function extractToken(req: BridgeRequest): string | undefined {
  const headers = req.headers ?? {};
  const headerToken = headers['x-agent-token'];
  if (typeof headerToken === 'string' && headerToken.trim().length > 0) {
    return headerToken.trim();
  }
  const auth = headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return undefined;
}

function sendJson(res: BridgeResponse, status: number, body: Record<string, unknown>): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function errorBody(
  code: BridgeErrorCode,
  error: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ok: false,
    code,
    error,
    ...extra,
  };
}

async function readJsonBody(req: BridgeRequest): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; error: string }> {
  const chunks: Buffer[] = [];
  let total = 0;
  const iterable = req as AsyncIterable<Uint8Array | string>;
  if (typeof iterable[Symbol.asyncIterator] === 'function') {
    for await (const chunk of iterable) {
      const buffer = typeof chunk === 'string'
        ? Buffer.from(chunk, 'utf8')
        : Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk);
      total += buffer.length;
      if (total > MAX_BODY_BYTES) {
        return { ok: false, error: '请求体过大' };
      }
      chunks.push(buffer);
    }
  } else if (typeof req.on === 'function') {
    await new Promise<void>((resolve, reject) => {
      req.on?.('data', (chunk: unknown) => {
        const buffer = typeof chunk === 'string'
          ? Buffer.from(chunk, 'utf8')
          : Buffer.isBuffer(chunk)
            ? chunk
            : Buffer.from(chunk as Uint8Array);
        total += buffer.length;
        if (total > MAX_BODY_BYTES) {
          reject(new Error('请求体过大'));
          return;
        }
        chunks.push(buffer);
      });
      req.on?.('end', () => resolve());
      req.on?.('error', (err: unknown) => reject(err));
    });
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw.length === 0) return { ok: true, value: {} };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: 'JSON 请求体必须是对象' };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch (error) {
    return { ok: false, error: `JSON 解析失败: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export function createAgentBridgeController(options: AgentBridgeOptions = {}) {
  const token = options.token ?? crypto.randomBytes(32).toString('hex');
  const commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  const dedupeTtlMs = options.dedupeTtlMs ?? DEFAULT_DEDUPE_TTL_MS;
  const pollTimeoutMs = options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;

  const sessions = new Map<string, SessionState>();
  const dedupeCache = new Map<string, DedupeEntry>();

  const pruneExpired = (now = Date.now()): void => {
    for (const [id, session] of sessions) {
      if (!session.pollWaiter && session.pendingCommands.size === 0 && now - session.lastSeenAt > sessionTtlMs) {
        sessions.delete(id);
      }
    }
    for (const [key, entry] of dedupeCache) {
      if (entry.expiresAt <= now) dedupeCache.delete(key);
    }
  };

  const toPublicSession = (session: SessionState): BridgeSessionInfo => ({
    sessionId: session.sessionId,
    projectId: session.projectId,
    projectName: session.projectName,
    documentRevision: session.documentRevision,
    ready: session.ready,
    has3dViewport: session.has3dViewport,
    registeredAt: session.registeredAt,
    lastSeenAt: session.lastSeenAt,
  });

  const resolveTargetSession = (
    requestedSessionId: string | undefined,
  ): { ok: true; session: SessionState } | { ok: false; status: number; code: BridgeErrorCode; error: string; details?: Record<string, unknown> } => {
    pruneExpired();
    if (requestedSessionId) {
      const session = sessions.get(requestedSessionId);
      if (!session || !session.ready) {
        return {
          ok: false,
          status: 404,
          code: 'SESSION_NOT_FOUND',
          error: `未找到就绪的标签页会话: ${requestedSessionId}`,
        };
      }
      return { ok: true, session };
    }

    const readySessions = [...sessions.values()].filter((session) => session.ready);
    if (readySessions.length === 0) {
      return {
        ok: false,
        status: 503,
        code: 'NO_READY_SESSION',
        error: '当前没有已就绪的浏览器标签页会话',
      };
    }
    if (readySessions.length > 1) {
      return {
        ok: false,
        status: 409,
        code: 'AMBIGUOUS_SESSION',
        error: `存在 ${readySessions.length} 个就绪标签页，请在请求中显式指定 sessionId`,
        details: { availableSessionIds: readySessions.map((session) => session.sessionId) },
      };
    }
    return { ok: true, session: readySessions[0] };
  };

  const dispatchToSession = (
    session: SessionState,
    kind: BridgeCommand['kind'],
    payload: Record<string, unknown>,
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const runTask = () => new Promise<{ status: number; body: Record<string, unknown> }>((resolve) => {
      const commandId = crypto.randomUUID();
      const timer = setTimeout(() => {
        session.pendingCommands.delete(commandId);
        resolve({
          status: 504,
          body: errorBody('EXECUTION_TIMEOUT', `标签页 ${session.sessionId} 执行命令超时`, {
            sessionId: session.sessionId,
          }),
        });
      }, commandTimeoutMs);

      session.pendingCommands.set(commandId, {
        resolve: (result) => {
          clearTimeout(timer);
          resolve(result);
        },
        timer,
      });

      const command: BridgeCommand = { commandId, kind, payload };
      if (session.pollWaiter) {
        const waiter = session.pollWaiter;
        session.pollWaiter = null;
        clearTimeout(waiter.timer);
        waiter.resolve([command]);
      } else {
        session.commandQueue.push(command);
      }
    });

    const resultPromise = session.serialTail.then(runTask, runTask);
    session.serialTail = resultPromise.then(() => undefined, () => undefined);
    return resultPromise;
  };

  const executeWithDedupe = async (
    pathname: string,
    requestedSessionId: string | undefined,
    requestId: string | undefined,
    task: () => Promise<{ status: number; body: Record<string, unknown> }>,
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    pruneExpired();
    if (!requestId) return task();

    const cacheKey = `${pathname}:${requestedSessionId ?? '*'}:${requestId}`;
    const existing = dedupeCache.get(cacheKey);
    if (existing && existing.expiresAt > Date.now()) {
      return existing.promise;
    }

    const promise = task().then((result) => ({
      status: result.status,
      body: { ...result.body, requestId },
    }));
    dedupeCache.set(cacheKey, {
      expiresAt: Date.now() + dedupeTtlMs,
      promise,
    });
    return promise;
  };

  const middleware = async (
    req: BridgeRequest,
    res: BridgeResponse,
    next: () => void,
  ): Promise<void> => {
    const rawUrl = req.originalUrl ?? req.url ?? '/';
    const headers = req.headers ?? {};
    const parsedUrl = new URL(rawUrl, 'http://localhost');
    const pathname = parsedUrl.pathname;
    if (!pathname.startsWith('/api/agent')) {
      next();
      return;
    }

    if (!isLoopbackAddress(req.socket?.remoteAddress)) {
      sendJson(res, 403, errorBody('FORBIDDEN_ORIGIN', 'Bridge 仅允许来自回环地址的本地访问'));
      return;
    }
    if (!isLoopbackHostHeader(typeof headers.host === 'string' ? headers.host : undefined)) {
      sendJson(res, 403, errorBody('FORBIDDEN_ORIGIN', '非法 Host 请求头，仅允许回环地址'));
      return;
    }
    if (!isLoopbackOriginHeader(
      typeof headers.origin === 'string' ? headers.origin : undefined,
      typeof headers.host === 'string' ? headers.host : undefined,
    )) {
      sendJson(res, 403, errorBody('FORBIDDEN_ORIGIN', '非法 Origin 请求头，仅允许同源开发服务访问'));
      return;
    }
    if (!constantTimeTokenMatch(extractToken(req), token)) {
      sendJson(res, 401, errorBody('UNAUTHORIZED', '缺少或无效的 X-Agent-Token 鉴权令牌'));
      return;
    }

    const method = (req.method ?? 'GET').toUpperCase();

    // Internal browser bridge endpoints
    if (pathname === '/api/agent/_bridge/register' || pathname === '/api/agent/_bridge/heartbeat') {
      if (method !== 'POST') {
        sendJson(res, 405, errorBody('METHOD_NOT_ALLOWED', '该接口仅支持 POST 请求'));
        return;
      }
      const parsed = await readJsonBody(req);
      if (!parsed.ok) {
        sendJson(res, 400, errorBody('INVALID_PAYLOAD', parsed.error));
        return;
      }
      const body = parsed.value;
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
      if (!sessionId) {
        sendJson(res, 400, errorBody('INVALID_PAYLOAD', 'sessionId 必须是非空字符串'));
        return;
      }
      const now = Date.now();
      const existing = sessions.get(sessionId);
      const next: SessionState = existing ?? {
        sessionId,
        projectId: typeof body.projectId === 'string' ? body.projectId : '',
        projectName: typeof body.projectName === 'string' ? body.projectName : '未命名项目',
        documentRevision: typeof body.documentRevision === 'number' ? body.documentRevision : 0,
        ready: body.ready !== false,
        has3dViewport: Boolean(body.has3dViewport),
        registeredAt: now,
        lastSeenAt: now,
        commandQueue: [],
        pollWaiter: null,
        pendingCommands: new Map(),
        serialTail: Promise.resolve(),
      };
      next.projectId = typeof body.projectId === 'string' ? body.projectId : next.projectId;
      next.projectName = typeof body.projectName === 'string' ? body.projectName : next.projectName;
      if (typeof body.documentRevision === 'number') next.documentRevision = body.documentRevision;
      if (typeof body.ready === 'boolean') next.ready = body.ready;
      if (typeof body.has3dViewport === 'boolean') next.has3dViewport = body.has3dViewport;
      next.lastSeenAt = now;
      sessions.set(sessionId, next);
      sendJson(res, 200, { ok: true, session: toPublicSession(next) });
      return;
    }

    if (pathname === '/api/agent/_bridge/unregister') {
      if (method !== 'POST') {
        sendJson(res, 405, errorBody('METHOD_NOT_ALLOWED', '该接口仅支持 POST 请求'));
        return;
      }
      const parsed = await readJsonBody(req);
      if (!parsed.ok) {
        sendJson(res, 400, errorBody('INVALID_PAYLOAD', parsed.error));
        return;
      }
      const sessionId = typeof parsed.value.sessionId === 'string' ? parsed.value.sessionId.trim() : '';
      const session = sessions.get(sessionId);
      if (session) {
        if (session.pollWaiter) {
          clearTimeout(session.pollWaiter.timer);
          session.pollWaiter.resolve([]);
          session.pollWaiter = null;
        }
        for (const pending of session.pendingCommands.values()) {
          clearTimeout(pending.timer);
          pending.resolve({
            status: 404,
            body: errorBody('SESSION_NOT_FOUND', `标签页会话已注销: ${sessionId}`, { sessionId }),
          });
        }
        session.pendingCommands.clear();
        sessions.delete(sessionId);
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/agent/_bridge/poll') {
      if (method !== 'GET') {
        sendJson(res, 405, errorBody('METHOD_NOT_ALLOWED', '该接口仅支持 GET 请求'));
        return;
      }
      const sessionId = parsedUrl.searchParams.get('sessionId')?.trim() ?? '';
      const session = sessions.get(sessionId);
      if (!session) {
        sendJson(res, 404, errorBody('SESSION_NOT_FOUND', `未知标签页会话: ${sessionId}`));
        return;
      }
      session.lastSeenAt = Date.now();
      if (session.commandQueue.length > 0) {
        const commands = session.commandQueue.splice(0, session.commandQueue.length);
        sendJson(res, 200, { ok: true, commands });
        return;
      }
      if (session.pollWaiter) {
        clearTimeout(session.pollWaiter.timer);
        session.pollWaiter.resolve([]);
        session.pollWaiter = null;
      }
      const commands = await new Promise<BridgeCommand[]>((resolve) => {
        const timer = setTimeout(() => {
          if (session.pollWaiter?.resolve === resolve) {
            session.pollWaiter = null;
          }
          resolve([]);
        }, pollTimeoutMs);
        session.pollWaiter = { resolve, timer };
        req.once?.('close', () => {
          clearTimeout(timer);
          if (session.pollWaiter?.resolve === resolve) {
            session.pollWaiter = null;
          }
          resolve([]);
        });
      });
      session.lastSeenAt = Date.now();
      sendJson(res, 200, { ok: true, commands });
      return;
    }

    if (pathname === '/api/agent/_bridge/result') {
      if (method !== 'POST') {
        sendJson(res, 405, errorBody('METHOD_NOT_ALLOWED', '该接口仅支持 POST 请求'));
        return;
      }
      const parsed = await readJsonBody(req);
      if (!parsed.ok) {
        sendJson(res, 400, errorBody('INVALID_PAYLOAD', parsed.error));
        return;
      }
      const { sessionId, commandId, status, response } = parsed.value;
      if (typeof sessionId !== 'string' || typeof commandId !== 'string' || typeof response !== 'object' || response === null) {
        sendJson(res, 400, errorBody('INVALID_PAYLOAD', '缺少 sessionId / commandId / response'));
        return;
      }
      const session = sessions.get(sessionId);
      if (!session) {
        sendJson(res, 404, errorBody('SESSION_NOT_FOUND', `未知标签页会话: ${sessionId}`));
        return;
      }
      session.lastSeenAt = Date.now();
      const pending = session.pendingCommands.get(commandId);
      if (pending) {
        session.pendingCommands.delete(commandId);
        pending.resolve({
          status: typeof status === 'number' ? status : 200,
          body: response as Record<string, unknown>,
        });
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    // Public Agent API routes
    if (pathname === '/api/agent/sessions') {
      if (method !== 'GET') {
        sendJson(res, 405, errorBody('METHOD_NOT_ALLOWED', 'GET /api/agent/sessions 仅支持 GET'));
        return;
      }
      pruneExpired();
      sendJson(res, 200, {
        ok: true,
        sessions: [...sessions.values()].map(toPublicSession),
      });
      return;
    }

    if (
      pathname === '/api/agent/capabilities'
      || pathname === '/api/agent/state'
      || pathname === '/api/agent/lint'
      || pathname === '/api/agent/score'
    ) {
      if (method !== 'GET') {
        sendJson(res, 405, errorBody('METHOD_NOT_ALLOWED', `${pathname} 仅支持 GET 请求`));
        return;
      }
      const requestedSessionId = parsedUrl.searchParams.get('sessionId')?.trim() || undefined;
      const requestId = parsedUrl.searchParams.get('requestId')?.trim()
        || (typeof headers['x-request-id'] === 'string' ? headers['x-request-id'].trim() : undefined);
      const kind: BridgeCommand['kind'] = pathname === '/api/agent/capabilities'
        ? 'capabilities'
        : pathname === '/api/agent/state'
          ? 'state'
          : pathname === '/api/agent/score'
            ? 'score'
            : 'lint';
      const queryPayload = readQueryPayload(kind, parsedUrl.searchParams);
      if (!queryPayload.ok) {
        sendJson(res, 400, errorBody('INVALID_PAYLOAD', queryPayload.error));
        return;
      }
      // Filters are part of the dedupe identity: the same requestId must not replay a
      // compact answer for a later full query.
      const dedupeParams = new URLSearchParams(parsedUrl.searchParams);
      dedupeParams.delete('sessionId');
      dedupeParams.delete('requestId');
      dedupeParams.sort();
      const dedupeScope = dedupeParams.toString().length > 0
        ? `${pathname}?${dedupeParams.toString()}`
        : pathname;

      const result = await executeWithDedupe(dedupeScope, requestedSessionId, requestId, async () => {
        const resolved = resolveTargetSession(requestedSessionId);
        if (!resolved.ok) {
          return {
            status: resolved.status,
            body: errorBody(resolved.code, resolved.error, resolved.details ? { details: resolved.details } : {}),
          };
        }
        return dispatchToSession(resolved.session, kind, queryPayload.payload);
      });
      sendJson(res, result.status, result.body);
      return;
    }

    if (
      pathname === '/api/agent/operations'
      || pathname === '/api/agent/diagram'
      || pathname === '/api/agent/preset'
      || pathname === '/api/agent/auto-fix'
      || pathname === '/api/agent/export'
    ) {
      if (method !== 'POST') {
        sendJson(res, 405, errorBody('METHOD_NOT_ALLOWED', `${pathname} 写操作仅支持 JSON POST 请求`));
        return;
      }
      const parsed = await readJsonBody(req);
      if (!parsed.ok) {
        sendJson(res, 400, errorBody('INVALID_PAYLOAD', parsed.error));
        return;
      }
      const body = parsed.value;
      const requestedSessionId = typeof body.sessionId === 'string' && body.sessionId.trim().length > 0
        ? body.sessionId.trim()
        : parsedUrl.searchParams.get('sessionId')?.trim() || undefined;
      const requestId = typeof body.requestId === 'string' && body.requestId.trim().length > 0
        ? body.requestId.trim()
        : typeof headers['x-request-id'] === 'string' && headers['x-request-id'].trim().length > 0
          ? headers['x-request-id'].trim()
          : undefined;

      const kindMap = {
        '/api/agent/operations': 'operations',
        '/api/agent/diagram': 'diagram',
        '/api/agent/preset': 'preset',
        '/api/agent/auto-fix': 'auto-fix',
        '/api/agent/export': 'export',
      } as const;
      const kind = kindMap[pathname as keyof typeof kindMap];

      if (kind === 'operations' && !Array.isArray(body.operations)) {
        sendJson(res, 400, errorBody('INVALID_PAYLOAD', 'operations 必须是数组'));
        return;
      }
      if (kind === 'diagram' && (typeof body.spec !== 'object' || body.spec === null)) {
        sendJson(res, 400, errorBody('INVALID_PAYLOAD', 'diagram 接口需要提供 spec 对象'));
        return;
      }
      if (kind === 'preset' && (typeof body.presetId !== 'string' || body.presetId.trim().length === 0)) {
        sendJson(res, 400, errorBody('INVALID_PAYLOAD', 'preset 接口需要提供非空字符串 presetId'));
        return;
      }
      if (kind === 'auto-fix') {
        if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
          sendJson(res, 400, errorBody('INVALID_PAYLOAD', 'auto-fix.dryRun 必须是布尔值'));
          return;
        }
        const maxIterations = body.maxIterations;
        if (
          maxIterations !== undefined
          && (typeof maxIterations !== 'number' || !Number.isInteger(maxIterations) || maxIterations < 1)
        ) {
          sendJson(res, 400, errorBody('INVALID_PAYLOAD', 'auto-fix.maxIterations 必须是 >= 1 的整数'));
          return;
        }
        for (const key of ['allowResize', 'allowPortReorientation', 'allowGroupExpansion'] as const) {
          if (body[key] !== undefined && typeof body[key] !== 'boolean') {
            sendJson(res, 400, errorBody('INVALID_PAYLOAD', `auto-fix.${key} 必须是布尔值`));
            return;
          }
        }
        for (const key of ['lockedNodeIds', 'lockedGroupIds'] as const) {
          const value = body[key];
          if (
            value !== undefined
            && (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string'))
          ) {
            sendJson(res, 400, errorBody('INVALID_PAYLOAD', `auto-fix.${key} 必须是字符串数组`));
            return;
          }
        }
      }
      const expectedRevision = body.expectedRevision;
      if (
        expectedRevision !== undefined
        && (typeof expectedRevision !== 'number'
          || !Number.isInteger(expectedRevision)
          || expectedRevision < 0)
      ) {
        sendJson(res, 400, errorBody('INVALID_PAYLOAD', 'expectedRevision 必须是非负整数'));
        return;
      }
      if (kind === 'export') {
        const format = body.format;
        if (format !== 'flow-json' && format !== 'svg' && format !== 'png-2d' && format !== 'png-3d' && format !== 'code') {
          sendJson(res, 400, errorBody('INVALID_PAYLOAD', 'export.format 必须是 flow-json / svg / png-2d / png-3d / code 之一'));
          return;
        }
      }
      const includeLayoutWarnings = body.includeLayoutWarnings;
      if (includeLayoutWarnings !== undefined && typeof includeLayoutWarnings !== 'boolean') {
        sendJson(res, 400, errorBody('INVALID_PAYLOAD', 'includeLayoutWarnings 必须是布尔值'));
        return;
      }
      const commandPayload = (kind === 'operations' || kind === 'diagram') && includeLayoutWarnings !== undefined
        ? { ...body, includeLayoutWarnings }
        : body;

      const result = await executeWithDedupe(pathname, requestedSessionId, requestId, async () => {
        const resolved = resolveTargetSession(requestedSessionId);
        if (!resolved.ok) {
          return {
            status: resolved.status,
            body: errorBody(resolved.code, resolved.error, resolved.details ? { details: resolved.details } : {}),
          };
        }
        return dispatchToSession(resolved.session, kind, commandPayload);
      });
      sendJson(res, result.status, result.body);
      return;
    }

    sendJson(res, 404, errorBody('INVALID_PAYLOAD', `未知 Agent Bridge 路由: ${pathname}`));
  };

  const dispose = (): void => {
    for (const session of sessions.values()) {
      if (session.pollWaiter) {
        clearTimeout(session.pollWaiter.timer);
        session.pollWaiter.resolve([]);
        session.pollWaiter = null;
      }
      for (const pending of session.pendingCommands.values()) {
        clearTimeout(pending.timer);
        pending.resolve({
          status: 503,
          body: errorBody('NO_READY_SESSION', 'Bridge 服务已关闭'),
        });
      }
      session.pendingCommands.clear();
    }
    sessions.clear();
    dedupeCache.clear();
  };

  return {
    token,
    middleware,
    dispose,
    getSessions: () => [...sessions.values()].map(toPublicSession),
  };
}

export function writeBridgeDiscoveryFile(
  filePath: string,
  info: { host: string; port: number; url: string; token: string; pid: number },
): void {
  const payload = {
    ...info,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
}

export function removeBridgeDiscoveryFile(filePath: string, expectedToken: string): void {
  try {
    if (!fs.existsSync(filePath)) return;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as { token?: string };
    if (parsed.token === expectedToken) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Best-effort cleanup on server shutdown.
  }
}

export function agentBridgeVitePlugin(options: AgentBridgeOptions = {}): Plugin {
  const bridge = createAgentBridgeController(options);
  const bridgeFilePath = options.bridgeFilePath ?? path.resolve(process.cwd(), '.agent-bridge.json');

  return {
    name: 'node-graph-agent-bridge',
    apply: 'serve',
    configureServer(server: ViteDevServer) {
      server.middlewares.use((req, res, next) => {
        void bridge.middleware(req, res, next);
      });

      const httpServer = server.httpServer;
      if (httpServer) {
        httpServer.once('listening', () => {
          const address = httpServer.address();
          if (address && typeof address === 'object') {
            const host = address.address === '::' || address.address === '0.0.0.0' || address.address === '::1'
              ? '127.0.0.1'
              : address.address;
            writeBridgeDiscoveryFile(bridgeFilePath, {
              host,
              port: address.port,
              url: `http://${host}:${address.port}`,
              token: bridge.token,
              pid: process.pid,
            });
          }
        });
        httpServer.once('close', () => {
          bridge.dispose();
          removeBridgeDiscoveryFile(bridgeFilePath, bridge.token);
        });
      }
    },
    transformIndexHtml(html) {
      const bootstrap = JSON.stringify({
        token: bridge.token,
        basePath: '/api/agent',
      });
      return html.replace(
        '<head>',
        `<head>\n    <script>window.__NODE_GRAPH_AGENT_BRIDGE__ = ${bootstrap};</script>`,
      );
    },
  };
}
