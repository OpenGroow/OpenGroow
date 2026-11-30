import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import { canonicalJson, type NativeTool } from "./mcp_tools_list.js";

// The persistent cache of the tools a production server exposes (ADR-094, #273), separate from the version 3 Recipe
// Schema cache. Two operations: `storeNativeTools` after a discovery, `readEffectiveToolSchema` for every reader. The
// Schema Overrides (#274) will set the effective schema and its origin; the refresh (#275) will call the store again.

export const nativeToolV = v.object({
  name: v.string(),
  description: v.optional(v.string()),
  inputSchemaJson: v.string(),
  outputSchemaJson: v.optional(v.string()),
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
 * The one place the Effective Tool Schema is computed from a native tool (#275). Today it is the native schema; the
 * Schema Overrides (#274) replace it here, so the refresh and the install need no other change.
 */
function effectiveOf(tool: NativeTool) {
  return {
    inputSchemaJson: tool.inputSchemaJson,
    outputSchemaJson: tool.outputSchemaJson,
    inputOrigin: "native" as const,
    outputOrigin: tool.outputSchemaJson === undefined ? undefined : ("native" as const),
  };
}

/**
 * Records what a server just listed: every listed tool is written with its effective schemas, and a tool the server no
 * longer lists is dropped. A tool whose row would not change writes nothing; a changed fingerprint (or a new tool)
 * adds a `mcpToolSchemaHistory` row holding it beside the previous one.
 */
export async function storeNativeTools(ctx: MutationCtx, target: ToolTarget, tools: readonly NativeTool[], fetchedAt = Date.now()): Promise<string[]> {
  const existing = await ctx.db
    .query("mcpToolSchemas")
    .withIndex("by_server", (q) => q.eq("instanceId", target.instanceId).eq("templateId", target.templateId).eq("server", target.server))
    .collect();
  const listed = new Set(tools.map((tool) => tool.name));
  const changed: string[] = [];
  for (const row of existing) if (!listed.has(row.tool)) { await ctx.db.delete(row._id); changed.push(row.tool); }
  for (const tool of tools) {
    const effective = effectiveOf(tool);
    const fingerprint = await schemaFingerprint(effective.inputSchemaJson, effective.outputSchemaJson);
    const nativeFingerprint = await schemaFingerprint(tool.inputSchemaJson, tool.outputSchemaJson);
    const row = {
      ...target,
      tool: tool.name,
      description: tool.description,
      nativeInputSchemaJson: tool.inputSchemaJson,
      nativeOutputSchemaJson: tool.outputSchemaJson,
      effectiveInputSchemaJson: effective.inputSchemaJson,
      effectiveOutputSchemaJson: effective.outputSchemaJson,
      inputOrigin: effective.inputOrigin,
      outputOrigin: effective.outputOrigin,
      fingerprint,
      nativeFingerprint,
      fetchedAt,
    };
    const previous = existing.find((candidate) => candidate.tool === tool.name);
    if (previous) {
      const { _id, _creationTime, fetchedAt: _at, ...before } = previous;
      const { fetchedAt: _now, ...after } = row;
      if (canonicalJson(before) === canonicalJson(after)) continue;
      await ctx.db.replace(_id, row);
    } else await ctx.db.insert("mcpToolSchemas", row);
    changed.push(tool.name);
    if (previous?.fingerprint !== fingerprint) {
      await ctx.db.insert("mcpToolSchemaHistory", {
        ...target,
        tool: tool.name,
        fingerprint,
        ...(previous ? { previousFingerprint: previous.fingerprint } : {}),
        recordedAt: fetchedAt,
      });
    }
  }
  return changed;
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

/** Records a discovery outside of an install (activation, update, refresh: #275). Returns the tools it wrote or dropped. */
export const recordDiscovery = internalMutation({
  args: { instanceId: v.string(), templateId: v.string(), discovered: v.array(discoveredServerV) },
  handler: async (ctx, { instanceId, templateId, discovered }) => {
    const changed: string[] = [];
    for (const { server, tools } of discovered) changed.push(...(await storeNativeTools(ctx, { instanceId, templateId, server }, tools)));
    return changed;
  },
});

/** The fingerprints a cached tool went through, oldest first: each entry holds the fingerprint it replaced. */
export async function readFingerprintHistory(ctx: QueryCtx, target: ToolTarget & { tool: string }) {
  const rows = await ctx.db
    .query("mcpToolSchemaHistory")
    .withIndex("by_tool", (q) => q.eq("instanceId", target.instanceId).eq("templateId", target.templateId).eq("server", target.server).eq("tool", target.tool))
    .collect();
  return rows.map(({ fingerprint, previousFingerprint, recordedAt }) => ({ fingerprint, ...(previousFingerprint ? { previousFingerprint } : {}), recordedAt }));
}
