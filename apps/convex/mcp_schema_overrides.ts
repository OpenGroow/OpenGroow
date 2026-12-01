import { ConvexError } from "convex/values";
import type { AgentManifest } from "@opengroow/agent-templates/types";
import { canonicalJson, type NativeTool } from "./mcp_tools_list.js";

// Schema Overrides applied to what a server lists (ADR-094, #274). An override replaces the native schema outright (no
// merge) in the Effective Tool Schema; the native one stays recorded beside it. The override files travel in the package
// files, so an install and a refresh (#275) read them from the same place and call the same `applyOverrides`.

/** The override of one tool of one server, as JSON text. Each side is optional and independent. */
export type ToolOverride = { server: string; tool: string; inputJson?: string; outputJson?: string };

/** A listed tool with the override that replaces its schemas, when the Template ships one. */
export type DiscoveredTool = NativeTool & { override?: { inputSchemaJson?: string; outputSchemaJson?: string } };
export type DiscoveredServerTools = { server: string; tools: DiscoveredTool[] };

/** The overrides a package declares: the produce tool of each Mission type that names `schemaOverrides`, read from the package files. */
export function collectOverrides(manifest: Pick<AgentManifest, "missionTypes">, files: ReadonlyArray<{ path: string; content: string }>): ToolOverride[] {
  const byPath = new Map(files.map((file) => [file.path, file.content]));
  const overrides: ToolOverride[] = [];
  for (const missionType of manifest.missionTypes ?? []) {
    const production = missionType.production as { server?: string; produceTool?: string; schemaOverrides?: { input?: string; output?: string } } | undefined;
    const declared = production?.schemaOverrides;
    if (!production?.server || !production.produceTool || !declared) continue;
    const read = (path?: string) => (path === undefined ? undefined : byPath.get(path));
    overrides.push({ server: production.server, tool: production.produceTool, inputJson: read(declared.input), outputJson: read(declared.output) });
  }
  return overrides;
}

const canonical = (json: string | undefined) => (json === undefined ? undefined : canonicalJson(JSON.parse(json)));

/**
 * Sets the override on the listed tools. An override naming a tool the server does not expose throws `mcp_tool_missing`,
 * naming it, so the install (or the refresh) is refused rather than left with a schema nothing can honour.
 */
export function applyOverrides(discovered: readonly DiscoveredServerTools[], overrides: readonly ToolOverride[]): DiscoveredServerTools[] {
  for (const override of overrides) {
    const server = discovered.find((candidate) => candidate.server === override.server);
    if (!server?.tools.some((tool) => tool.name === override.tool)) {
      throw new ConvexError({
        code: "mcp_tool_missing",
        retryable: false,
        message: `A Schema Override targets the tool "${override.tool}", which the server "${override.server}" does not expose`,
      });
    }
  }
  return discovered.map(({ server, tools }) => ({
    server,
    tools: tools.map((tool) => {
      const override = overrides.find((candidate) => candidate.server === server && candidate.tool === tool.name);
      const inputSchemaJson = canonical(override?.inputJson);
      const outputSchemaJson = canonical(override?.outputJson);
      if (inputSchemaJson === undefined && outputSchemaJson === undefined) return tool;
      return { ...tool, override: { ...(inputSchemaJson !== undefined ? { inputSchemaJson } : {}), ...(outputSchemaJson !== undefined ? { outputSchemaJson } : {}) } };
    }),
  }));
}
