"use node";

import type { AgentTemplate } from "@opengroow/agent-templates";
import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import { resolveTemplateMcpEndpoint } from "../mcp_endpoint.js";
import { callOpenApiOperation } from "../openapi_call_node.js";
import type { Endpoint } from "./production_node.js";

/** Resolve only native production here: other MCP consumers keep their existing endpoint contract. */
export function productionEndpoint(ctx: ActionCtx, template: AgentTemplate, target: { instanceId: string; templateId: string }, serverName: string, apiKey?: string): Endpoint {
  const server = template.manifest.httpServers?.find((candidate) => candidate.name === serverName);
  if (!server) return resolveTemplateMcpEndpoint(template, serverName, apiKey);
  const deadline = Date.now() + 8 * 60_000;
  return {
    call: async (tool, args) => {
      const schemaJson = await ctx.runQuery(internal.mcp_tool_schemas.effectiveToolSchemaJson, { ...target, server: serverName, tool });
      const executionJson = schemaJson === null ? undefined : (JSON.parse(schemaJson) as { executionJson?: string }).executionJson;
      if (!executionJson) throw new Error(`OpenAPI operation "${tool}" has no cached execution contract; refresh the Agent's tools`);
      return callOpenApiOperation({ ...server, ...(apiKey === undefined ? {} : { apiKey }), remainingBudgetMs: deadline - Date.now() }, executionJson, args);
    },
  };
}

/** Relative web paths need an explicit public base; a usable Artifact always has an HTTP URL. */
export function productionArtifactUrl(template: AgentTemplate, serverName: string, value: string): string {
  const server = template.manifest.httpServers?.find((candidate) => candidate.name === serverName);
  if (!server) return value;
  const url = new URL(value, server.publicBaseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Artifact Output must be a usable HTTP URL');
  return url.href;
}
