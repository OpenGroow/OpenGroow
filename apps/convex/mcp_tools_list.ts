import type { Tool } from "@modelcontextprotocol/client";
import { openMcpConnection } from "./mcp_client.js";
import { McpToolError } from "./mcp_errors.js";

// The tools of an MCP server as discovery stores them (ADR-094, #273), read with the SDK client (mcp_client.ts). Not a
// "use node" module: the install actions use it.

/** A tool as a server describes it, schemas kept as canonical JSON strings (Convex refuses stored `$ref` / `$defs` keys). */
export type NativeTool = {
  name: string;
  description?: string;
  inputSchemaJson: string;
  outputSchemaJson?: string;
  executionJson?: string;
};

/**
 * Why a server could not be read. `retryable`: asking again later may succeed (unreachable, 5xx, timeout, 429).
 * `authRequired`: the server answered 401/403, which only credentials can change (#268).
 */
export class McpDiscoveryError extends Error {
  constructor(message: string, readonly retryable: boolean, readonly authRequired = false) {
    super(message);
    this.name = "McpDiscoveryError";
  }
}

/** JSON with sorted keys and no whitespace: the same content always gives the same text, hence the same fingerprint. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, child]) => [key, sortKeys(child)]),
    );
  }
  return value;
}

const TIMEOUT_MS = 20_000;

/**
 * Lists every tool of the server. Credentials in `headers` are sent, never kept.
 */
export async function listMcpTools(url: string, headers: Record<string, string> = {}): Promise<NativeTool[]> {
  const connection = openMcpConnection(url, { headers, timeoutMs: TIMEOUT_MS });
  try {
    const tools = new Map((await connection.listTools()).map((tool) => [tool.name, toNativeTool(tool)]));
    return [...tools.values()];
  } catch (error) {
    if (!(error instanceof McpToolError)) throw error;
    throw discoveryErrorOf(error);
  } finally {
    await connection.close();
  }
}

function discoveryErrorOf({ message, kind, status }: McpToolError): McpDiscoveryError {
  const authRequired = status === 401 || status === 403;
  const retryable = kind === "timeout" || kind === "network" || (status !== undefined && (status >= 500 || status === 408 || status === 429));
  return new McpDiscoveryError(message, retryable, authRequired);
}

function toNativeTool(tool: Tool): NativeTool {
  return {
    name: tool.name,
    ...(tool.description === undefined ? {} : { description: tool.description }),
    inputSchemaJson: canonicalJson(tool.inputSchema),
    ...(tool.outputSchema && typeof tool.outputSchema === "object" ? { outputSchemaJson: canonicalJson(tool.outputSchema) } : {}),
  };
}
