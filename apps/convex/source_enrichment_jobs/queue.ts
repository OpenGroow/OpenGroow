import type { AgentTemplate } from "@opengroow/agent-templates";
import type { Doc } from "../_generated/dataModel.js";
import type { MutationCtx } from "../_generated/server.js";
import { sharedTypesOf, templateHasEnrichment } from "../source_enrichment.js";

// The publications waiting for the Enrichment Agent, and the attempts spent on each (ADR-095).

/** The first attempt and three retries, then the Source is `failed`. */
export const MAX_ENRICHMENT_ATTEMPTS = 4;

/**
 * The next publication to analyse: fewest attempts first, so one that keeps failing does not hold back the others,
 * then oldest. One row is read per type the Template can analyse, so rows of other types never hide one.
 */
export async function nextWaiting(ctx: MutationCtx, instanceId: string, template: AgentTemplate): Promise<Doc<"sources"> | null> {
  const types = [...(await sharedTypesOf(ctx, instanceId))].filter((type) => templateHasEnrichment(template, type));
  const heads = await Promise.all(
    types.map((type) =>
      ctx.db
        .query("sources")
        .withIndex("by_instance_status_type_attempts", (q) => q.eq("instanceId", instanceId).eq("status", "processing").eq("sourceId", type))
        .first(),
    ),
  );
  const attempts = (source: Doc<"sources">) => source.enrichment?.attempts ?? 0;
  return heads.filter((source) => source !== null).sort((a, b) => attempts(a) - attempts(b) || a.capturedAt - b.capturedAt)[0] ?? null;
}

/** Counts one failed attempt on a Source; past the retries it is `failed` with this reason. */
export async function failAttempt(ctx: MutationCtx, source: Doc<"sources">, reason: string): Promise<void> {
  const attempts = (source.enrichment?.attempts ?? 0) + 1;
  await ctx.db.patch(source._id, attempts < MAX_ENRICHMENT_ATTEMPTS
    ? { enrichment: { attempts, lastError: reason } }
    : { status: "failed", analysisFailedAt: Date.now(), ingestionError: reason, enrichment: undefined });
}
