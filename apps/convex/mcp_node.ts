"use node";

// Shared client for calling MCP tools over the streamable-http transport via
// JSON-RPC. An MCP server may answer tools/call with either a plain JSON body or a
// text/event-stream (SSE) body, so both paths must be handled. Used by the
// project-agent activation flow and by mission publishing.

import { McpToolError, type McpErrorEnvelope } from "./mcp_errors.js";

export type McpContentBlock = { type: string; text?: string; [key: string]: unknown };

type McpToolResponse = {
  result?: { content?: McpContentBlock[]; structuredContent?: unknown; isError?: boolean };
  error?: { message?: string };
};

/** Everything a native MCP answers to `tools/call`. JSON Pointers of a Manifest v4 declaration address `structuredContent`. */
export type McpToolResult = {
  /** The answer's `structuredContent`; for a text-only JSON answer, the parsed text block. */
  structuredContent: unknown;
  content: McpContentBlock[];
  isError: boolean;
};

type McpCallOptions = { headers?: Record<string, string>; signal?: AbortSignal };

/** Historical entry point: the bare structured value of a successful call. */
export async function callMcpTool(
  serverUrl: string,
  toolName: string,
  toolArgs: Record<string, unknown>,
  options: McpCallOptions = {},
): Promise<unknown> {
  return (await callMcpToolDetailed(serverUrl, toolName, toolArgs, options)).structuredContent;
}

/**
 * Calls a tool and keeps `structuredContent`, `content` and `isError`. `isError: true` throws an
 * `McpToolError` whose `envelope` is the error object (from `structuredContent`, else the parsed text).
 */
export async function callMcpToolDetailed(
  serverUrl: string,
  toolName: string,
  toolArgs: Record<string, unknown>,
  options: McpCallOptions = {},
): Promise<McpToolResult> {
  const response = await fetch(serverUrl, {
    method: "POST",
    signal: options.signal,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...options.headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: toolName, arguments: toolArgs },
    }),
  });
  if (!response.ok) {
    throw new McpToolError(`MCP call to ${toolName} failed: ${response.status} ${response.statusText}`, {
      status: response.status,
    });
  }

  const contentType = response.headers.get("content-type") ?? "";
  let data: McpToolResponse;
  if (contentType.includes("text/event-stream")) {
    const text = await response.text();
    const dataLine = text.split("\n").find((line) => line.startsWith("data:"));
    if (!dataLine) {
      throw new McpToolError(`MCP call to ${toolName}: no data line in SSE response`);
    }
    const rawData = dataLine.slice("data:".length).trim();
    try {
      data = JSON.parse(rawData) as McpToolResponse;
    } catch {
      throw new McpToolError(`MCP call to ${toolName} failed (SSE): ${rawData}`);
    }
  } else {
    data = (await response.json()) as McpToolResponse;
  }

  if (data.error) {
    throw new McpToolError(`MCP tool error in ${toolName}: ${data.error.message ?? JSON.stringify(data.error)}`);
  }
  const result = data.result;
  const content = result?.content ?? [];
  const text = content.find((c) => c.type === "text")?.text;
  const structured = result?.structuredContent;
  const hasStructured = structured !== undefined && structured !== null;
  if (!hasStructured && !text) {
    throw new McpToolError(`MCP tool ${toolName} returned no text content`);
  }
  if (result?.isError) {
    const envelope = isPlainObject(structured) ? (structured as McpErrorEnvelope) : parseEnvelope(text ?? "");
    throw new McpToolError(`MCP tool error in ${toolName}: ${text ?? JSON.stringify(structured)}`, { envelope });
  }
  if (hasStructured) return { structuredContent: structured, content, isError: false };
  try {
    return { structuredContent: JSON.parse(text as string) as unknown, content, isError: false };
  } catch {
    throw new McpToolError(`MCP tool ${toolName} returned non-JSON text: ${text}`);
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function parseEnvelope(text: string): McpErrorEnvelope | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (isPlainObject(parsed)) return parsed as McpErrorEnvelope;
  } catch {
    // Unreadable: no envelope, classified as terminal.
  }
  return undefined;
}
