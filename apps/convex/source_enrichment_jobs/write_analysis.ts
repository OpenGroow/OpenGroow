import type { Doc } from "../_generated/dataModel.js";
import type { MutationCtx } from "../_generated/server.js";
import { resolveSource } from "../source_enrichment.js";
import { analysisEntrySchema, validateSourceWrite } from "../source_schema.js";
import { engagementCountsOf } from "../sources_social.js";
import { sourcePerformanceOf } from "../source_performance.js";

// How the Enrichment Agent's entry completes a Source: it only adds to what the writer stored (ADR-095).

/** A marketing representation with nothing in it cannot complete a Source. */
function hasUsableMarketing(marketing: Doc<"sources">["marketing"]): boolean {
  return Object.values(marketing).some((value) =>
    Array.isArray(value) ? value.length > 0 : typeof value === "string" && value.trim().length > 0,
  );
}

/** Merges nested objects; any other new value replaces the stored one. */
function merge(stored: unknown, added: unknown): unknown {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  if (!isObject(stored) || !isObject(added)) return added;
  const out: Record<string, unknown> = { ...stored };
  for (const [key, value] of Object.entries(added)) out[key] = key in out ? merge(out[key], value) : value;
  return out;
}

/** The counts already collected on the Source: an Enrichment may fill a missing one, never change these (ADR-102). */
function storedCountsOf(source: Doc<"sources">): Record<string, number> {
  return Object.fromEntries(Object.entries(engagementCountsOf(source)).filter(([, value]) => value !== undefined)) as Record<string, number>;
}

/** Completes the Source with the Agent's entry, or says why it cannot. */
export async function writeAnalysis(ctx: MutationCtx, source: Doc<"sources">, entries: unknown[]): Promise<string | null> {
  const parsed = analysisEntrySchema.safeParse(entries[0]);
  if (entries.length !== 1 || !parsed.success || parsed.data.id !== source._id) {
    const detail = parsed.success ? "" : `: ${parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`;
    return `The result must hold exactly one entry for Source ${source._id}${detail}`;
  }
  const resolved = await resolveSource(ctx, source.instanceId, source.templateId, source.sourceId);
  if (!resolved) return `Source type "${source.sourceId}" is no longer declared`;
  const raw = parsed.data.raw ?? source.raw;
  const validation = validateSourceWrite(resolved.declaration, {
    templateId: source.templateId,
    sourceId: source.sourceId,
    common: {
      origin: source.origin,
      capturedAt: source.capturedAt,
      marketing: { ...source.marketing, ...parsed.data.marketing },
      ...(raw !== undefined ? { raw } : {}),
    },
    analysis: { ...(merge(source.analysis ?? {}, parsed.data.analysis ?? {}) as Record<string, unknown>), ...storedCountsOf(source) },
  });
  if (!validation.ok) return validation.errors.join("; ");
  const { common, analysis } = validation.value;
  if (!hasUsableMarketing(common.marketing)) return "marketing: must not be empty";
  await ctx.db.patch(source._id, {
    status: "ready",
    analyzedAt: Date.now(),
    marketing: common.marketing,
    analysis,
    performance: sourcePerformanceOf(analysis),
    ...(common.raw !== undefined ? { raw: common.raw } : {}),
    enrichment: undefined,
    ingestionError: undefined,
    retryRequested: undefined,
  });
  return null;
}
