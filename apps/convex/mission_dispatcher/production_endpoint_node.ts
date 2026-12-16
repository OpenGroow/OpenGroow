"use node";

import type { AgentTemplate } from "@opengroow/agent-templates";
import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import { resolveTemplateMcpEndpoint } from "../mcp_endpoint.js";
import { callOpenApiOperation } from "../openapi_call_node.js";
import { McpToolError } from "../mcp_errors.js";
import { openMcpConnection } from "../mcp_client.js";
import type { Endpoint } from "./native_production.js";

const MCP_PRODUCTION_TIMEOUT_MS = 30_000;

/** Resolve only native production here: other MCP consumers keep their existing endpoint contract. */
export function productionEndpoint(ctx: ActionCtx, template: AgentTemplate, target: { instanceId: string; templateId: string }, serverName: string, apiKey?: string, options: { deadline?: number; peer?: string; tasks?: boolean; contract?: { tool: string; executionJson: string } } = {}): Endpoint {
  const server = template.manifest.httpServers?.find((candidate) => candidate.name === serverName);
  const schemaOf = async (tool: string) => {
    const schemaJson = await ctx.runQuery(internal.mcp_tool_schemas.effectiveToolSchemaJson, { ...target, server: serverName, tool });
    return schemaJson === null ? undefined : JSON.parse(schemaJson) as { input?: unknown; executionJson?: string };
  };
  if (!server) {
    const { mcpUrl, headers } = resolveTemplateMcpEndpoint(template, serverName, apiKey);
    const connection = openMcpConnection(mcpUrl, { headers, timeoutMs: MCP_PRODUCTION_TIMEOUT_MS, peer: options.peer, tasks: options.tasks });
    return {
      call: async (tool, args) => connection.callTool(tool, args, (await schemaOf(tool))?.input),
      task: (taskId) => connection.getTask(taskId),
      peer: () => connection.peer(),
      close: () => connection.close(),
    };
  }
  const deadline = Math.min(options.deadline ?? Infinity, Date.now() + 110_000);
  return {
    peer: () => undefined,
    close: async () => undefined,
    task: async () => {
      throw new Error("An OpenAPI service has no Tasks: its production declares a status tool (`async.poll`)");
    },
    call: async (tool, args) => {
      // The operation the arguments were checked against, when the caller holds it; else the stored one.
      const executionJson = options.contract?.tool === tool ? options.contract.executionJson : (await schemaOf(tool))?.executionJson;
      if (!executionJson) throw new Error(`OpenAPI operation "${tool}" has no cached execution contract; refresh the Agent's tools`);
      if (deadline - Date.now() <= 5_000) throw new McpToolError("The HTTP production call budget expired before sending", { envelope: { errorCategory: "external_api", isRetryable: true } });
      return callOpenApiOperation({ ...server, ...(apiKey === undefined ? {} : { apiKey }), remainingBudgetMs: deadline - Date.now() }, executionJson, args);
    },
  };
}

/** Relative web paths need an explicit public base; a usable Artifact always has an HTTP URL. */
export function productionArtifactUrl(template: AgentTemplate, serverName: string, value: string): string {
  const server = template.manifest.httpServers?.find((candidate) => candidate.name === serverName);
  if (!server) return value;
  const url = new URL(value, server.publicBaseUrl);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Artifact Output must be a usable HTTP URL");
  return url.href;
}
