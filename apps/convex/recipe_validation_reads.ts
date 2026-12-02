import type { AgentTemplate } from "@opengroow/agent-templates";
import { GENERIC_PRODUCTION_SCHEMA_VERSION, isTemplateVersionRunnable, profileSchemaVersionOf } from "@opengroow/agent-templates/schema-version";
import type { Id } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";

// Shared validation reads for Recipes, Missions and Schedules.

export type ValidationStatus = "accepted" | "rejected" | "stale";

/** The `production` declaration of a Mission type in a Template manifest, if any. */
export function productionOf(manifest: AgentTemplate["manifest"], missionType: string) {
  return manifest.missionTypes?.find((t) => t.type === missionType)?.production;
}

/** Whether the manifest declares its productions on the native MCP contract (ADR-094): validated locally, never by a proprietary tool. */
export const isNativeProduction = (manifest: AgentTemplate["manifest"]) =>
  profileSchemaVersionOf(manifest) === GENERIC_PRODUCTION_SCHEMA_VERSION && isTemplateVersionRunnable(manifest);

/** The latest validation record of a version, or null when it has none. */
export async function latestValidation(ctx: QueryCtx, recipeId: Id<"productionRecipes">, version: number) {
  const record = await ctx.db
    .query("recipeVersionValidations")
    .withIndex("by_recipe_version", (q) => q.eq("recipeId", recipeId).eq("version", version))
    .order("desc")
    .first();
  // Old deployments can have accepted proprietary verdicts. Only a native validation has a fingerprint.
  if (record?.status === "accepted" && record.fingerprint === undefined) return { ...record, status: "stale" as const };
  return record;
}

/** A version is usable when its latest validation record is `accepted`. */
export async function isVersionUsable(ctx: QueryCtx, recipeId: Id<"productionRecipes">, version: number): Promise<boolean> {
  return (await latestValidation(ctx, recipeId, version))?.status === "accepted";
}
