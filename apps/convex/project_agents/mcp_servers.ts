import type { AgentTemplate } from "@opengroow/agent-templates";
import { resolveMcpActivationUrl } from "../mcp_activation_url.js";
import { internalMcpRuntimeUrl } from "../internal_mcp/activation.js";

export function deepMergeRecords(
  base: Record<string, Record<string, unknown>>,
  patches: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
  const result: Record<string, Record<string, unknown>> = { ...base };
  for (const [key, patch] of Object.entries(patches)) {
    result[key] = { ...(base[key] ?? {}), ...patch };
  }
  return result;
}

export type ResolvedMcpServers = {
  servers: Record<string, Record<string, unknown>>;
  activationUrls: Record<string, string | undefined>;
  /**
   * The Internal MCP's runtime config, without its header: not in `servers`,
   * as each Agent gets its own entry under its own key (ADR-080,
   * `internal_mcp_sync.ts`).
   */
  internal?: Record<string, unknown>;
};

/**
 * The servers a Mission type's `production` names (ADR-092): Convex-only for
 * the whole Template, never exposed to the Agent, so absent from the runtime's
 * MCP servers and without a credential header.
 */
export function productionServerNames(template: AgentTemplate): Set<string> {
  const names = new Set<string>();
  for (const missionType of template.manifest.missionTypes ?? []) {
    if (missionType.production) names.add(missionType.production.server);
  }
  return names;
}

/**
 * `servers` is what the runtime gets (production servers and the Internal MCP left out);
 * `activationUrls` keeps every server, as Convex itself still calls them
 * (activation status check, reconfiguration).
 */
export function resolveMcpServers(template: AgentTemplate): ResolvedMcpServers {
  const servers: Record<string, Record<string, unknown>> = {};
  const activationUrls: Record<string, string | undefined> = {};
  let internalServer: Record<string, unknown> | undefined;
  const productionServers = productionServerNames(template);
  for (const serverConfig of template.manifest.mcpServers) {
    const { name, activationUrl: _activationUrl, publicBaseUrl: _publicBaseUrl, headers: _headers, internal, ...runtimeConfig } = serverConfig;
    // Strip Convex-only fields — they are not sent to openclaw.json
    if (productionServers.has(name)) {
      activationUrls[name] = resolveMcpActivationUrl(serverConfig);
      continue;
    }
    if (internal) {
      // The Template holds no URL for the Internal MCP: it is derived from the deployment (ADR-080).
      const url = internalMcpRuntimeUrl();
      internalServer = { ...runtimeConfig, url };
      activationUrls[name] = url;
      continue;
    }
    servers[name] = runtimeConfig;
    activationUrls[name] = resolveMcpActivationUrl(serverConfig);
  }
  return { servers, activationUrls, ...(internalServer ? { internal: internalServer } : {}) };
}
