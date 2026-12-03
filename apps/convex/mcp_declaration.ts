import { GENERIC_PRODUCTION_SCHEMA_VERSION, profileSchemaVersionOf } from "@opengroow/agent-templates/schema-version";
import type { AgentManifest } from "@opengroow/agent-templates/types";
import { collectOverrides } from "./mcp_schema_overrides.js";
import { canonicalJson } from "./mcp_tools_list.js";

// What a version 4 Template declares about its production servers, as discovery needs it (ADR-094, #268): which servers,
// which tools must exist, and a digest of everything the discovery result depends on, so an unchanged declaration is
// never discovered again. Pure: no network, no database.

export type DeclaredTool = { missionType: string; field: string; tool: string };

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
export function requiredToolsByServer(manifest: AgentManifest): Map<string, DeclaredTool[]> {
  const byServer = new Map<string, DeclaredTool[]>();
  if (profileSchemaVersionOf(manifest) < GENERIC_PRODUCTION_SCHEMA_VERSION) return byServer;
  for (const missionType of manifest.missionTypes ?? []) {
    const production = missionType.production as Record<string, unknown> | undefined;
    if (!production || typeof production.server !== "string") continue;
    byServer.set(production.server, [...(byServer.get(production.server) ?? []), ...declaredTools(production, missionType.type)]);
  }
  return byServer;
}

/** The production servers of a version 4 Template. */
export const productionServersOf = (manifest: AgentManifest): string[] => [...requiredToolsByServer(manifest).keys()];

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return `sha256:${[...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * One digest per production server over what its discovery depends on: the server declaration (URL, headers, transport),
 * the production blocks that use it and the Schema Override files they name. A change anywhere else (labels, recipes,
 * workspace files) leaves it as it was. No credential is part of it.
 */
export async function declarationDigests(manifest: AgentManifest, files: ReadonlyArray<{ path: string; content: string }>): Promise<Map<string, string>> {
  const overrides = collectOverrides(manifest, files);
  const digests = new Map<string, string>();
  for (const server of productionServersOf(manifest)) {
    const productions = (manifest.missionTypes ?? [])
      .filter((missionType) => (missionType.production as { server?: string } | undefined)?.server === server)
      .map((missionType) => ({ type: missionType.type, production: missionType.production }));
    const declaration = manifest.mcpServers.find((candidate) => candidate.name === server) ?? manifest.httpServers?.find((candidate) => candidate.name === server) ?? null;
    digests.set(server, await sha256(canonicalJson({ declaration, specFile: declaration && "openapiFile" in declaration ? files.find((file) => file.path === declaration.openapiFile)?.content : undefined, productions, overrides: overrides.filter((override) => override.server === server) })));
  }
  return digests;
}
