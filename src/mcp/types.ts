/**
 * Shared contracts for the Node Graph MCP server.
 *
 * The tool handlers under `tools.ts` are protocol-agnostic: they return a
 * {@link McpToolOutcome}, and `server.ts` maps it onto MCP `CallToolResult` content
 * blocks. That keeps the business layer testable without a transport.
 */

export const MCP_TOOL_NAMES = [
  'get_capabilities',
  'list_browser_sessions',
  'build_diagram',
  'inspect_graph',
  'apply_operations',
  'lint_layout',
  'score_layout',
  'auto_fix_layout',
  'export_artifact',
  'validate_file',
] as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

/** `file` reads and writes `.flow.json` on disk; `browser` proxies to a live dev-server tab. */
export type McpMode = 'file' | 'browser';

export type McpInspectDetail = 'compact' | 'normal' | 'full';

export type McpCapabilityDetail = 'compact' | 'full';

export type McpExportFormat = 'svg' | 'png' | 'flow-json' | 'pytorch' | 'png-3d';

/**
 * Business error codes. These are returned inside a normal JSON-RPC response with
 * `isError: true` so a client can branch on them; protocol-level failures (unknown
 * tool, malformed JSON-RPC) never reach this layer.
 */
export type McpErrorCode =
  | 'INVALID_ARGUMENT'
  | 'FILE_NOT_FOUND'
  | 'FILE_EXISTS'
  | 'PATH_OUTSIDE_WORKSPACE'
  | 'HASH_CONFLICT'
  | 'REVISION_CONFLICT'
  | 'TRANSACTION_IN_PROGRESS'
  | 'INVALID_PROJECT'
  | 'VALIDATION_ERROR'
  | 'UNSUPPORTED_OPERATION'
  | 'UNSUPPORTED_FORMAT'
  | 'BRIDGE_UNAVAILABLE'
  | 'BRIDGE_UNAUTHORIZED'
  | 'NO_READY_SESSION'
  | 'SESSION_NOT_FOUND'
  | 'AMBIGUOUS_SESSION'
  | 'VIEWPORT_3D_UNAVAILABLE'
  | 'PNG_RENDER_FAILED'
  | 'IO_ERROR'
  | 'INTERNAL_ERROR';

export interface McpBusinessError {
  ok: false;
  code: McpErrorCode;
  /** Short, already user-facing sentence (Chinese, matching the rest of the tool). */
  message: string;
  /** True when re-running the same call may succeed (e.g. after a fresh inspect). */
  retryable: boolean;
  /** Machine-readable extras such as `currentHash`, `expectedHash` or `sessionId`. */
  details?: Record<string, unknown>;
}

export interface McpImagePayload {
  /** Base64 PNG bytes; sent once, as an MCP `image` content block. */
  data: string;
  mimeType: 'image/png';
}

export interface McpSuccessOutcome {
  ok: true;
  /** Structured, context-lean payload (no base64 images, no full projects). */
  structured: Record<string, unknown>;
  /** One-line human summary printed as the text content block. */
  text: string;
  /** Optional image content block (PNG exports only). */
  image?: McpImagePayload;
}

export type McpToolOutcome = McpSuccessOutcome | McpBusinessError;

export function mcpError(
  code: McpErrorCode,
  message: string,
  options: { retryable?: boolean; details?: Record<string, unknown> } = {},
): McpBusinessError {
  return {
    ok: false,
    code,
    message,
    retryable: options.retryable === true,
    ...(options.details ? { details: options.details } : {}),
  };
}

export function mcpSuccess(
  text: string,
  structured: Record<string, unknown>,
  image?: McpImagePayload,
): McpSuccessOutcome {
  return { ok: true, text, structured, ...(image ? { image } : {}) };
}

/** Runtime context every tool handler receives. */
export interface McpToolContext {
  /** Sandbox root; every path argument must resolve inside it. */
  workspaceRoot: string;
  /** Path of the local dev-server Bridge discovery file (`.agent-bridge.json`). */
  bridgeConfigPath: string;
  /** Injected for tests: replaces global `fetch` when talking to the Bridge. */
  fetchImpl: typeof fetch;
  /** Injected for tests: raw environment for font discovery. */
  env: Record<string, string | undefined>;
}
