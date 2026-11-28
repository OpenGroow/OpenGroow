import type { AgentTemplate } from "@opengroow/agent-templates";
import type { Id } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";

// The reads of Recipe Version validation (ADR-092, #238) that the recipe modules share. They import nothing else
// of the recipes, so production_recipes, mission_recipe and bundled_recipes do not form a ring with recipe_validation.

export type ValidationStatus = "accepted" | "rejected" | "stale";

/** The `production` declaration of a Mission type in a Template manifest, if any. */
export function productionOf(manifest: AgentTemplate["manifest"], missionType: string) {
  return manifest.missionTypes?.find((t) => t.type === missionType)?.production;
}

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

/** The Recipe Schema version as the number a Version stores, or undefined when the MCP's one is not a whole number. */
export function schemaVersionNumber(schemaVersion: string): number | undefined {
  const n = Number(schemaVersion);
  return schemaVersion.trim() !== "" && Number.isInteger(n) ? n : undefined;
}

/** The same, refusing a version that cannot be read: a Version is never stored without its Recipe Schema version. */
export function requireSchemaVersionNumber(schemaVersion: string): number {
  const n = schemaVersionNumber(schemaVersion);
  if (n === undefined) throw new Error(`The Recipe Schema version "${schemaVersion}" is not a whole number: the recipe cannot be stored`);
  return n;
}
