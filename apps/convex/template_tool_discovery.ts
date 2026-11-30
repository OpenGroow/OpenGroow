import { ConvexError } from "convex/values";
import { GENERIC_PRODUCTION_SCHEMA_VERSION, profileSchemaVersionOf } from "@opengroow/agent-templates/schema-version";
import type { AgentManifest } from "@opengroow/agent-templates/types";
import { resolveMcpActivationUrl } from "./mcp_activation_url.js";
import { applyOverrides, collectOverrides, type DiscoveredServerTools } from "./mcp_schema_overrides.js";
import { listMcpTools, McpDiscoveryError, type NativeTool } from "./mcp_tools_list.js";
import { assertMcpUrlsAllowed, validatePackage, type PackageFile } from "./template_registry_store.js";

// Native tool discovery before an install (ADR-094, #273). No mutation can call an MCP, so the install actions run this
// first: it reads the package, asks each production server of a version 4 Template for its tools, and checks that the
// declared ones exist. Nothing is written here: a failure throws before the install mutation, so no Template is half-installed.

export type DiscoveredServer = { server: string; tools: NativeTool[] };

/** What a failed discovery tells the caller (the dashboard shows `message`; a script may retry when `retryable`). */
export type DiscoveryFailure = { code: "mcp_discovery_failed" | "mcp_tool_missing"; retryable: boolean; message: string };

const fail = (failure: DiscoveryFailure) => new ConvexError(failure);

type DeclaredTool = { missionType: string; field: string; tool: string };

/** Every tool a production declaration names: the produce tool and, when declared, the validate, poll and result tools. */
function declaredTools(production: Record<string, unknown>, missionType: string): DeclaredTool[] {
  const async = (production.async ?? {}) as { poll?: { tool?: unknown }; result?: { tool?: unknown } };
  const candidates: Array<[string, unknown]> = [
    ["produceTool", production.produceTool],
    ["validateTool", production.validateTool],
    ["async.poll.tool", async.poll?.tool],
    ["async.result.tool", async.result?.tool],
  ];
  return candidates.flatMap(([field, tool]) => (typeof tool === "string" ? [{ missionType, field, tool }] : []));
}

/** The tools each production server of the Template must expose, by server name. Empty for a version 3 Template. */
function requiredToolsByServer(manifest: AgentManifest): Map<string, DeclaredTool[]> {
  const byServer = new Map<string, DeclaredTool[]>();
  if (profileSchemaVersionOf(manifest) < GENERIC_PRODUCTION_SCHEMA_VERSION) return byServer;
  for (const missionType of manifest.missionTypes ?? []) {
    const production = missionType.production as Record<string, unknown> | undefined;
    if (!production || typeof production.server !== "string") continue;
    byServer.set(production.server, [...(byServer.get(production.server) ?? []), ...declaredTools(production, missionType.type)]);
  }
  return byServer;
}

/**
 * Lists the tools of every production server of a version 4 package. Refuses the install, naming the tool, when a
 * declared one is missing; throws a retryable error when a server cannot be reached. A version 3 package has nothing to discover.
 */
export async function discoverPackageTools(files: readonly PackageFile[]): Promise<DiscoveredServerTools[]> {
  const { manifest } = await validatePackage(files);
  return await discoverManifestTools(manifest, files);
}

/**
 * The same for a Template's manifest and package files, the Schema Overrides applied (activation, update and manual refresh, #275). `apiKey`, when the Agent
 * has one, is sent as a Bearer token for this call only; it is never stored.
 */
export async function discoverManifestTools(manifest: AgentManifest, files: readonly PackageFile[], apiKey?: string): Promise<DiscoveredServerTools[]> {
  const required = requiredToolsByServer(manifest);
  if (required.size === 0) return [];
  // Before any call: on a hosted deployment a package may not point the backend at a private address.
  assertMcpUrlsAllowed(manifest);

  const discovered: DiscoveredServer[] = [];
  for (const [serverName, declared] of required) {
    const server = manifest.mcpServers.find((candidate) => candidate.name === serverName)!;
    let tools: NativeTool[];
    try {
      tools = await listMcpTools(resolveMcpActivationUrl(server), { ...(server.headers ?? {}), ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) });
    } catch (error) {
      if (!(error instanceof McpDiscoveryError)) throw error;
      throw fail({
        code: "mcp_discovery_failed",
        retryable: error.retryable,
        message: `Could not read the tools of the production server "${serverName}": ${error.message}${error.retryable ? " (retry later)" : ""}`,
      });
    }
    const names = new Set(tools.map((tool) => tool.name));
    const missing = declared.find((entry) => !names.has(entry.tool));
    if (missing) {
      throw fail({
        code: "mcp_tool_missing",
        retryable: false,
        message: `Mission type "${missing.missionType}" declares ${missing.field} "${missing.tool}", which the server "${serverName}" does not expose`,
      });
    }
    discovered.push({ server: serverName, tools });
  }
  // The Template's Schema Overrides become the effective schemas; one naming a tool the server lacks refuses the install (#274).
  return applyOverrides(discovered, collectOverrides(manifest, files));
}
