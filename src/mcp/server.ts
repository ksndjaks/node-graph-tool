import path from 'node:path';
import process from 'node:process';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  MCP_TOOL_DEFINITIONS,
  McpInvalidArgumentsError,
  getMcpToolDefinition,
  registerHeadlessExtensionsOnce,
} from './tools';
import type { McpToolContext, McpToolOutcome } from './types';

export interface McpServerOptions {
  /** Sandbox root for every path argument. Defaults to `process.cwd()`. */
  workspaceRoot?: string;
  /** Bridge discovery file; defaults to `<workspaceRoot>/.agent-bridge.json`. */
  bridgeConfigPath?: string;
  serverName?: string;
  serverVersion?: string;
  /** Injected for tests. */
  env?: Record<string, string | undefined>;
  /** Injected for tests. */
  fetchImpl?: typeof fetch;
}

export interface McpServerHandle {
  server: Server;
  context: McpToolContext;
  toolNames: string[];
  close: () => Promise<void>;
}

const SERVER_NAME = 'node-graph-tool';
const SERVER_VERSION = '0.1.0';

/** Everything the server writes goes to stderr: stdout carries JSON-RPC only. */
function logToStderr(message: string): void {
  process.stderr.write(`${message}\n`);
}

function toCallToolResult(outcome: McpToolOutcome): CallToolResult {
  if (outcome.ok) {
    return {
      content: [
        { type: 'text', text: outcome.text },
        ...(outcome.image
          ? [{ type: 'image' as const, data: outcome.image.data, mimeType: outcome.image.mimeType }]
          : []),
      ],
      structuredContent: outcome.structured,
    };
  }
  return {
    isError: true,
    content: [{ type: 'text', text: outcome.message }],
    structuredContent: {
      ok: false,
      code: outcome.code,
      retryable: outcome.retryable,
      ...(outcome.details ?? {}),
    },
  };
}

/**
 * Builds the MCP server without connecting a transport, so tests (and the thin
 * `scripts/bin-mcp.ts` entry) can drive it directly.
 */
export function createMcpServer(options: McpServerOptions = {}): McpServerHandle {
  registerHeadlessExtensionsOnce();
  const workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
  const context: McpToolContext = {
    workspaceRoot,
    bridgeConfigPath: path.resolve(options.bridgeConfigPath ?? path.join(workspaceRoot, '.agent-bridge.json')),
    fetchImpl: options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init)),
    env: options.env ?? process.env,
  };

  const server = new Server(
    { name: options.serverName ?? SERVER_NAME, version: options.serverVersion ?? SERVER_VERSION },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: MCP_TOOL_DEFINITIONS.map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const definition = getMcpToolDefinition(request.params.name);
    // Unknown tool name is a protocol error (-32602), never an isError result.
    if (!definition) {
      throw new McpError(ErrorCode.InvalidParams, `未知工具: ${request.params.name}`);
    }
    try {
      const outcome = await definition.run(request.params.arguments ?? {}, context);
      return toCallToolResult(outcome);
    } catch (error) {
      // Invalid arguments are also protocol errors; anything else becomes a business error.
      if (error instanceof McpInvalidArgumentsError) {
        throw new McpError(ErrorCode.InvalidParams, error.message);
      }
      return toCallToolResult({
        ok: false,
        code: 'INTERNAL_ERROR',
        message: error instanceof Error ? error.message : String(error),
        retryable: false,
      });
    }
  });

  return {
    server,
    context,
    toolNames: MCP_TOOL_DEFINITIONS.map((tool) => tool.name),
    close: () => server.close(),
  };
}

/** Connects the server to stdio; called by the packaged `node-graph-mcp` binary. */
export async function startMcpStdioServer(options: McpServerOptions = {}): Promise<McpServerHandle> {
  const handle = createMcpServer(options);
  const transport = new StdioServerTransport();
  await handle.server.connect(transport);
  logToStderr(`node-graph-mcp 已就绪：工作区 ${handle.context.workspaceRoot}，工具 ${handle.toolNames.length} 个。`);
  return handle;
}
