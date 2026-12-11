import type { QueryCtx } from "./_generated/server.js";

// The name a view shows for a recipe a Recipe Snapshot cites (issue #395, ADR-104): the recipe's current name while it
// still exists in the Project, else the name the snapshot copied at Mission creation. Attribution itself stays on the
// snapshot's recipe id and version.

/** Resolves recipe names for one Project, reading each recipe at most once. */
export function recipeNames(ctx: Pick<QueryCtx, "db">, instanceId: string) {
  const known = new Map<string, Promise<string | null>>();
  const current = (recipeId: string) => {
    let name = known.get(recipeId);
    if (!name) {
      name = (async () => {
        const id = ctx.db.normalizeId("productionRecipes", recipeId);
        const recipe = id ? await ctx.db.get(id) : null;
        return recipe && recipe.instanceId === instanceId ? recipe.name : null;
      })();
      known.set(recipeId, name);
    }
    return name;
  };
  return async (snapshot: { recipeId: unknown; recipeName: string }) =>
    (typeof snapshot.recipeId === "string" ? await current(snapshot.recipeId) : null) ?? snapshot.recipeName;
}
