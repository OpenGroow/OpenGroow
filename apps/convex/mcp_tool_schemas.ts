import { v } from "convex/values";
import { internalMutation, internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import { canonicalJson } from "./mcp_tools_list.js";
import type { DiscoveredTool } from "./mcp_schema_overrides.js";
import { readOwnerId } from "./instance_ownership.js";
import { getTemplateRegistry } from "./template_registry.js";
import { isNativeProduction, productionOf } from "./production_declaration.js";
import { serverStateV, writeServerStates } from "./mcp_discovery_state.js";

// The persistent cache of the tools a production server exposes (ADR-094, #273).
// Two operations: `storeNativeTools` after a discovery, `readEffectiveToolSchema` for every reader. The
// Schema Overrides (#274, `applyOverrides`) set the effective schema and its origin; the refresh (#275) calls the store again.

/** The stored Effective Tool Schema of one tool, as a Run or a save reads it. */
export type StoredToolSchema = { input: unknown; fingerprint: string; executionJson?: string };

export type ToolSchemaTarget = { instanceId: string; templateId: string; server: string; tool: string };

/** `fresh`: the schema just read. `unavailable`: it cannot be read. `busy`: another tick is reading it. */
export type Reread = { type: "fresh"; schema: StoredToolSchema } | { type: "unavailable"; message: string } | { type: "busy" };

export const nativeToolV = v.object({
  name: v.string(),
  executionJson: v.optional(v.string()),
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
  executionJson?: string;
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
export async function schemaFingerprint(inputSchemaJson: string, outputSchemaJson?: string, executionJson?: string): Promise<string> {
  const text = canonicalJson({ ...(executionJson === undefined ? {} : { execution: JSON.parse(executionJson) }), input: JSON.parse(inputSchemaJson), ...(outputSchemaJson !== undefined ? { output: JSON.parse(outputSchemaJson) } : {}) });
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return `sha256:${[...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Records what a server just listed: every listed tool is written with its effective schemas (Schema Overrides applied
 * by the caller, #274), and a tool the server no longer lists is dropped. A tool whose row would not change writes
 * nothing; a changed fingerprint (or a new tool) adds a `mcpToolSchemaHistory` row holding it beside the previous one (#275).
 */
export async function storeNativeTools(ctx: MutationCtx, target: ToolTarget, tools: readonly DiscoveredTool[], fetchedAt = Date.now()): Promise<string[]> {
  const existing = await ctx.db
    .query("mcpToolSchemas")
    .withIndex("by_server", (q) => q.eq("instanceId", target.instanceId).eq("templateId", target.templateId).eq("server", target.server))
    .collect();
  const listed = new Set(tools.map((tool) => tool.name));
  const changed: string[] = [];
  for (const row of existing) if (!listed.has(row.tool)) { await ctx.db.delete(row._id); changed.push(row.tool); }
  for (const tool of tools) {
    const nativeFingerprint = await schemaFingerprint(tool.inputSchemaJson, tool.outputSchemaJson, tool.executionJson);
    // Replaced outright, never merged: an overridden side is the override, the other side stays native.
    const effectiveInput = tool.override?.inputSchemaJson ?? tool.inputSchemaJson;
    const effectiveOutput = tool.override?.outputSchemaJson ?? tool.outputSchemaJson;
    const fingerprint = tool.override ? await schemaFingerprint(effectiveInput, effectiveOutput, tool.executionJson) : nativeFingerprint;
    const row = {
      ...target,
      tool: tool.name,
      executionJson: tool.executionJson,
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
    ...(row.executionJson === undefined ? {} : { executionJson: row.executionJson }),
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

/** The input schema rendered by the Recipe Editor. JSON text preserves JSON Schema keywords such as $ref. */
export const effectiveInputSchema = query({
  args: { instanceId: v.string(), templateId: v.string(), missionType: v.string() },
  handler: async (ctx, args) => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return null;
    const template = await getTemplateRegistry(ctx).resolve(args.instanceId, args.templateId);
    const production = template && isNativeProduction(template.manifest) && productionOf(template.manifest, args.missionType);
    if (!production) return null;
    const schema = await readEffectiveToolSchema(ctx, { instanceId: args.instanceId, templateId: args.templateId, server: production.server, tool: production.produceTool });
    return schema && { schemaJson: JSON.stringify(schema.input), fingerprint: schema.fingerprint };
  },
});

/** Records a discovery outside of an install (activation, update, refresh: #275): the tools of the servers that answered, and the state of every server asked (#268). Returns the tools it wrote or dropped. */
export const recordDiscovery = internalMutation({
  args: { instanceId: v.string(), templateId: v.string(), discovered: v.array(discoveredServerV), states: v.optional(v.array(serverStateV)) },
  handler: async (ctx, { instanceId, templateId, discovered, states }) => {
    const changed: string[] = [];
    for (const { server, tools } of discovered) changed.push(...(await storeNativeTools(ctx, { instanceId, templateId, server }, tools)));
    await writeServerStates(ctx, { instanceId, templateId }, states ?? []);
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
