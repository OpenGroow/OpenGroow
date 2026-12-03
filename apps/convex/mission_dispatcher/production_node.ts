"use node";

import { callMcpToolDetailed, type McpToolResult } from "../mcp_node.js";

const MCP_PRODUCTION_TIMEOUT_MS = 30_000;

export type Endpoint = { mcpUrl: string; headers: Record<string, string> } | { call: (tool: string, args: Record<string, unknown>) => Promise<McpToolResult> };

/** A native tool call (ADR-094): the whole answer, `structuredContent` included, with the same timeout. */
export async function callNativeProductionTool(endpoint: Endpoint, tool: string, args: Record<string, unknown>): Promise<McpToolResult> {
  if ("call" in endpoint) return endpoint.call(tool, args);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MCP_PRODUCTION_TIMEOUT_MS);
  try {
    return await callMcpToolDetailed(endpoint.mcpUrl, tool, args, { headers: endpoint.headers, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}
