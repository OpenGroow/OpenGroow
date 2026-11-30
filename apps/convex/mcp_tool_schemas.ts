import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import { canonicalJson } from "./mcp_tools_list.js";
import type { DiscoveredTool } from "./mcp_schema_overrides.js";

// The persistent cache of the tools a production server exposes (ADR-094, #273), separate from the version 3 Recipe
// Schema cache. Two operations: `storeNativeTools` after a discovery, `readEffectiveToolSchema` for every reader. The
// Schema Overrides (#274, `applyOverrides`) set the effective schema and its origin; the refresh (#275) will call the store again.

export const nativeToolV = v.object({
  name: v.string(),
  description: v.optional(v.string()),
  inputSchemaJson: v.string(),
  outputSchemaJson: v.optional(v.string()),
  // The Template's Schema Override for this tool (#274): each side replaces the native one in the effective schema.
  override: v.optional(v.object({ inputSchemaJson: v.optional(v.string()), outputSchemaJson: v.optional(v.string()) })),
});

export const discoveredServerV = v.object({ server: v.string(), tools: v.array(nativeToolV) });

export type ToolTarget = { instanceId: string; templateId: string; server: string };

/** The Effective Tool Schema of a tool, parsed, with where each part comes from. */
export type EffectiveToolSchema = {
  tool: string;
  description?: string;
  input: unknown;
  output?: unknown;
  inputOrigin: "native" | "override";
  outputOrigin?: "native" | "override";
  /** Content fingerprint of the effective input and output: the same content always gives the same one. */
  fingerprint: string;
  fetchedAt: number;
};

/** `sha256:<hex>` of the canonical effective schemas (input, then output when present). */
export async function schemaFingerprint(inputSchemaJson: string, outputSchemaJson?: string): Promise<string> {
  const text = canonicalJson({ input: JSON.parse(inputSchemaJson), ...(outputSchemaJson !== undefined ? { output: JSON.parse(outputSchemaJson) } : {}) });
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return `sha256:${[...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Records what a server just listed: every listed tool is written with its native schemas as the effective ones, and a
 * tool the server no longer lists is dropped.
 */
export async function storeNativeTools(ctx: MutationCtx, target: ToolTarget, tools: readonly DiscoveredTool[], fetchedAt = Date.now()): Promise<void> {
  const existing = await ctx.db
    .query("mcpToolSchemas")
    .withIndex("by_server", (q) => q.eq("instanceId", target.instanceId).eq("templateId", target.templateId).eq("server", target.server))
    .collect();
  const listed = new Set(tools.map((tool) => tool.name));
  for (const row of existing) if (!listed.has(row.tool)) await ctx.db.delete(row._id);
  for (const tool of tools) {
    const nativeFingerprint = await schemaFingerprint(tool.inputSchemaJson, tool.outputSchemaJson);
    // Replaced outright, never merged: an overridden side is the override, the other side stays native.
    const effectiveInput = tool.override?.inputSchemaJson ?? tool.inputSchemaJson;
    const effectiveOutput = tool.override?.outputSchemaJson ?? tool.outputSchemaJson;
    const fingerprint = tool.override ? await schemaFingerprint(effectiveInput, effectiveOutput) : nativeFingerprint;
    const row = {
      ...target,
      tool: tool.name,
      description: tool.description,
      nativeInputSchemaJson: tool.inputSchemaJson,
      nativeOutputSchemaJson: tool.outputSchemaJson,
      effectiveInputSchemaJson: effectiveInput,
      effectiveOutputSchemaJson: effectiveOutput,
      inputOrigin: tool.override?.inputSchemaJson !== undefined ? ("override" as const) : ("native" as const),
      outputOrigin: effectiveOutput === undefined ? undefined : tool.override?.outputSchemaJson !== undefined ? ("override" as const) : ("native" as const),
      fingerprint,
      nativeFingerprint,
      fetchedAt,
    };
    const previous = existing.find((candidate) => candidate.tool === tool.name);
    if (previous) await ctx.db.replace(previous._id, row);
    else await ctx.db.insert("mcpToolSchemas", row);
  }
}

/** The Effective Tool Schema of a tool, or `null` when the cache holds none for it. Opening an editor reads this, never the MCP. */
export async function readEffectiveToolSchema(ctx: QueryCtx, target: ToolTarget & { tool: string }): Promise<EffectiveToolSchema | null> {
  const row = await ctx.db
    .query("mcpToolSchemas")
    .withIndex("by_tool", (q) => q.eq("instanceId", target.instanceId).eq("templateId", target.templateId).eq("server", target.server).eq("tool", target.tool))
    .first();
  if (!row) return null;
  return {
    tool: row.tool,
    ...(row.description !== undefined ? { description: row.description } : {}),
    input: JSON.parse(row.effectiveInputSchemaJson),
    ...(row.effectiveOutputSchemaJson !== undefined ? { output: JSON.parse(row.effectiveOutputSchemaJson) } : {}),
    inputOrigin: row.inputOrigin,
    ...(row.outputOrigin !== undefined ? { outputOrigin: row.outputOrigin } : {}),
    fingerprint: row.fingerprint,
    fetchedAt: row.fetchedAt,
  };
}

/**
 * The same for another function: a query result cannot hold a `$ref` key either, so the schemas come back as the JSON
 * text of `readEffectiveToolSchema`'s answer (`null` when the tool is not cached).
 */
export const effectiveToolSchemaJson = internalQuery({
  args: { instanceId: v.string(), templateId: v.string(), server: v.string(), tool: v.string() },
  handler: async (ctx, args): Promise<string | null> => {
    const schema = await readEffectiveToolSchema(ctx, args);
    return schema === null ? null : JSON.stringify(schema);
  },
});

/** Records a discovery outside of an install (activation, refresh: #275). */
export const recordDiscovery = internalMutation({
  args: { instanceId: v.string(), templateId: v.string(), discovered: v.array(discoveredServerV) },
  handler: async (ctx, { instanceId, templateId, discovered }) => {
    for (const { server, tools } of discovered) await storeNativeTools(ctx, { instanceId, templateId, server }, tools);
  },
});
