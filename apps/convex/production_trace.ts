import { technicalRecipeText } from "./technical_recipe.js";
import type { Id } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";

/**
 * What produced a Publication (ADR-092, ticket #243): Publication, its Run, the Run's Mission, the Mission's Recipe
 * Snapshot, then that recipe's Version. The snapshot is the source of truth: it holds a full copy of what the
 * version said, so the chain still resolves once the recipe and its versions are deleted (`versionFound: false`).
 * Read-only; an unattributed Publication (no snapshot) has `recipe: null`, a Run without a manifest `manifest: null`.
 */
export async function traceProduction(ctx: Pick<QueryCtx, "db">, publicationId: Id<"publications">) {
  const publication = await ctx.db.get(publicationId);
  if (!publication) return null;
  const run = publication.runId ? await ctx.db.get(publication.runId) : null;
  const mission = await ctx.db.get(run?.missionId ?? publication.missionId);
  const snapshot = mission?.recipeSnapshot;
  const version = snapshot
    ? await ctx.db
        .query("productionRecipeVersions")
        .withIndex("by_recipe_version", (q) => q.eq("recipeId", snapshot.recipeId).eq("version", snapshot.version))
        .unique()
    : null;
  return {
    publicationId,
    runId: run?._id ?? null,
    missionId: mission?._id ?? null,
    manifest: run?.production?.manifest ?? null,
    recipe: snapshot
      ? {
          recipeId: snapshot.recipeId,
          recipeName: snapshot.recipeName,
          version: snapshot.version,
          technicalRecipe: snapshot.technicalRecipe === undefined ? null : technicalRecipeText(snapshot.technicalRecipe),
          schemaVersion: snapshot.schemaVersion ?? null,
          versionFound: version !== null,
        }
      : null,
  };
}
