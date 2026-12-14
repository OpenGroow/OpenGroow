"use node";

import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import type { Id } from "../_generated/dataModel.js";
import { rereadToolSchema } from "../mcp_tool_refresh.js";

// A Run works on the stored tool schema and reads it again only on a refusal that may come from it, once (ADR-110).

export type StoredToolSchema = { input: unknown; fingerprint: string; executionJson?: string };

export type ToolSchemaTarget = { instanceId: string; templateId: string; server: string; tool: string };

/** `fresh`: the schema read for this Run. `unavailable`: it cannot be read. `busy`: another tick is reading it. */
export type Reread = { type: "fresh"; schema: StoredToolSchema } | { type: "unavailable"; message: string } | { type: "busy" };

export async function storedToolSchema(ctx: ActionCtx, target: ToolSchemaTarget): Promise<StoredToolSchema | null> {
  const json: string | null = await ctx.runQuery(internal.mcp_tool_schemas.effectiveToolSchemaJson, target);
  return json === null ? null : (JSON.parse(json) as StoredToolSchema);
}

export async function rereadForRun(ctx: ActionCtx, runId: Id<"runs">, target: ToolSchemaTarget): Promise<Reread> {
  const claim: "read" | "done" | "busy" = await ctx.runMutation(internal.runs_native_production.claimSchemaReread, { runId });
  if (claim === "busy") return { type: "busy" };
  if (claim === "read") {
    const read = await rereadToolSchema(ctx, target);
    if (!read.ok) return { type: "unavailable", message: read.message };
    await ctx.runMutation(internal.runs_native_production.finishSchemaReread, { runId });
  }
  const schema = await storedToolSchema(ctx, target);
  return schema ? { type: "fresh", schema } : { type: "unavailable", message: `The production service is unavailable: the schema of tool "${target.tool}" is not known.` };
}

/** A check on the stored schema; what it refuses is checked again on a fresh one before anything is concluded. */
export async function confirmedCheck<Verdict extends { ok: boolean }>(
  ctx: ActionCtx,
  runId: Id<"runs">,
  target: ToolSchemaTarget,
  stored: StoredToolSchema,
  check: (schema: StoredToolSchema) => Verdict,
): Promise<{ type: "checked"; schema: StoredToolSchema; verdict: Verdict } | Exclude<Reread, { type: "fresh" }>> {
  const verdict = check(stored);
  if (verdict.ok) return { type: "checked", schema: stored, verdict };
  const reread = await rereadForRun(ctx, runId, target);
  return reread.type === "fresh" ? { type: "checked", schema: reread.schema, verdict: check(reread.schema) } : reread;
}
