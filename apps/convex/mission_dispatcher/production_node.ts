"use node";

import { callMcpTool } from "../mcp_node.js";
import type { ProductionManifest } from "./production.js";

// MCP calls of the Production Manifest pipeline (ADR-092). Always from a Convex action, never from a mutation.

const MCP_PRODUCTION_TIMEOUT_MS = 30_000;

type Endpoint = { mcpUrl: string; headers: Record<string, string> };

async function callProductionTool(endpoint: Endpoint, tool: string, args: Record<string, unknown>): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MCP_PRODUCTION_TIMEOUT_MS);
  try {
    return await callMcpTool(endpoint.mcpUrl, tool, args, { headers: endpoint.headers, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

/** The Content Schema the MCP derives from a Technical Recipe. */
export async function fetchContentSchema(endpoint: Endpoint, recipe: Record<string, unknown>): Promise<unknown> {
  const answer = (await callProductionTool(endpoint, "get_content_schema", { recipe })) as { schema?: unknown };
  if (answer?.schema === undefined) throw new Error("get_content_schema answered without a schema");
  return answer.schema;
}

/** Validates the stored manifest, then starts the production keyed by the Run id. Returns the job id. */
export async function submitProductionManifest(
  endpoint: Endpoint,
  produceTool: string,
  manifest: ProductionManifest,
  runId: string,
): Promise<string> {
  await callProductionTool(endpoint, "validate_manifest", { manifest });
  const answer = (await callProductionTool(endpoint, produceTool, { manifest, idempotencyKey: runId })) as {
    jobId?: unknown;
  };
  if (typeof answer?.jobId !== "string" || answer.jobId.length === 0) {
    throw new Error(`${produceTool} answered without a jobId`);
  }
  return answer.jobId;
}
