"use node";

import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import type { Id } from "../_generated/dataModel.js";
import { rereadToolSchema } from "../mcp_tool_refresh.js";
import type { Reread, StoredToolSchema, ToolSchemaTarget } from "../mcp_tool_schemas.js";

// A Run works on the stored tool schema and reads it again only on a refusal that may come from it, once (ADR-110).

export async function storedToolSchema(ctx: ActionCtx, target: ToolSchemaTarget): Promise<StoredToolSchema | null> {
  const json: string | null = await ctx.runQuery(internal.mcp_tool_schemas.effectiveToolSchemaJson, target);
  return json === null ? null : (JSON.parse(json) as StoredToolSchema);
}

/** Reads the tool schema from the service again and gives what is then stored. */
export async function rereadSchema(ctx: ActionCtx, target: ToolSchemaTarget): Promise<Exclude<Reread, { type: "busy" }>> {
  const read = await rereadToolSchema(ctx, target);
  return read.ok ? await freshSchema(ctx, target) : { type: "unavailable", message: read.message };
}

async function freshSchema(ctx: ActionCtx, target: ToolSchemaTarget): Promise<Exclude<Reread, { type: "busy" }>> {
  const schema = await storedToolSchema(ctx, target);
  return schema ? { type: "fresh", schema } : { type: "unavailable", message: `The production service is unavailable: the schema of tool "${target.tool}" is not known.` };
}

/** The one re-read a Run may make (ADR-110): once it is done, the stored schema is this Run's fresh one. */
export async function rereadForRun(ctx: ActionCtx, runId: Id<"runs">, target: ToolSchemaTarget): Promise<Reread> {
  const claim: "read" | "done" | "busy" = await ctx.runMutation(internal.runs_native_production.claimSchemaReread, { runId });
  if (claim === "busy") return { type: "busy" };
  if (claim === "done") return await freshSchema(ctx, target);
  const reread = await rereadSchema(ctx, target);
  if (reread.type === "fresh") await ctx.runMutation(internal.runs_native_production.finishSchemaReread, { runId });
  return reread;
}

/** A check on the stored schema; what it refuses is checked again on a fresh one before anything is concluded. */
export async function confirmedCheck<Verdict extends { ok: boolean }, Read extends Reread>(
  stored: StoredToolSchema,
  check: (schema: StoredToolSchema) => Verdict,
  reread: () => Promise<Read>,
): Promise<{ type: "checked"; schema: StoredToolSchema; verdict: Verdict } | Exclude<Read, { type: "fresh" }>> {
  const verdict = check(stored);
  if (verdict.ok) return { type: "checked", schema: stored, verdict };
  const read: Reread = await reread();
  return read.type === "fresh" ? { type: "checked", schema: read.schema, verdict: check(read.schema) } : (read as Exclude<Read, { type: "fresh" }>);
}
