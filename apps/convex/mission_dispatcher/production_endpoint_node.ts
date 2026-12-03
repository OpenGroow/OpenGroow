"use node";

import type { AgentTemplate } from "@opengroow/agent-templates";
import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import { resolveTemplateMcpEndpoint } from "../mcp_endpoint.js";
import { callOpenApiOperation } from "../openapi_call_node.js";
import { McpToolError } from "../mcp_errors.js";
import type { Endpoint } from "./production_node.js";

/** Resolve only native production here: other MCP consumers keep their existing endpoint contract. */
export function productionEndpoint(ctx: ActionCtx, template: AgentTemplate, target: { instanceId: string; templateId: string }, serverName: string, apiKey?: string, options: { deadline?: number; expected?: { tool: string; fingerprint?: string | null }; pin?: { tool: string; fingerprint: string; executionJson: string } } = {}): Endpoint {
  const server = template.manifest.httpServers?.find((candidate) => candidate.name === serverName);
  if (!server) return resolveTemplateMcpEndpoint(template, serverName, apiKey);
  const deadline = Math.min(options.deadline ?? Infinity, Date.now() + 110_000);
  return {
    call: async (tool, args) => {
      const schemaJson = await ctx.runQuery(internal.mcp_tool_schemas.effectiveToolSchemaJson, { ...target, server: serverName, tool });
      const cached = schemaJson === null ? undefined : JSON.parse(schemaJson) as { executionJson?: string; fingerprint: string };
      const expected = options.pin ?? options.expected;
      if (expected?.tool === tool && (!expected.fingerprint || cached?.fingerprint !== expected.fingerprint)) throw new McpToolError("The OpenAPI execution contract changed before submission", { envelope: { errorCategory: "contract", isRetryable: false } });
      const executionJson = options.pin?.tool === tool ? options.pin.executionJson : cached?.executionJson;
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
