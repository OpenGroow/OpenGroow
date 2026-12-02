import type { AgentTemplate } from "@opengroow/agent-templates";
import { GENERIC_PRODUCTION_SCHEMA_VERSION, profileSchemaVersionOf } from "@opengroow/agent-templates/schema-version";
import type { Id } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";

// The reads of Recipe Version validation (ADR-092, #238) that the recipe modules share. They import nothing else
// of the recipes, so production_recipes, mission_recipe and bundled_recipes do not form a ring with recipe_validation.

export type ValidationStatus = "accepted" | "rejected" | "stale";

/** The `production` declaration of a Mission type in a Template manifest, if any. */
export function productionOf(manifest: AgentTemplate["manifest"], missionType: string) {
  return manifest.missionTypes?.find((t) => t.type === missionType)?.production;
}

/** Whether the manifest declares its productions on the native MCP contract (ADR-094): validated locally, never by a proprietary tool. */
export const isNativeProduction = (manifest: AgentTemplate["manifest"]) => profileSchemaVersionOf(manifest) >= GENERIC_PRODUCTION_SCHEMA_VERSION;

/** The latest validation record of a version, or null when it has none. */
export async function latestValidation(ctx: QueryCtx, recipeId: Id<"productionRecipes">, version: number) {
  return await ctx.db
    .query("recipeVersionValidations")
    .withIndex("by_recipe_version", (q) => q.eq("recipeId", recipeId).eq("version", version))
    .order("desc")
    .first();
}

/** A version is usable when its latest validation record is `accepted`. */
export async function isVersionUsable(ctx: QueryCtx, recipeId: Id<"productionRecipes">, version: number): Promise<boolean> {
  return (await latestValidation(ctx, recipeId, version))?.status === "accepted";
}
