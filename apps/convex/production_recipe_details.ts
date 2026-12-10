import { v } from "convex/values";
import { mutation } from "./_generated/server.js";
import { ownerIdFor } from "./instance_ownership.js";
import { recipeName } from "./production_recipe_rules.js";
import { requireCustom, requireOwnedRecipe } from "./production_recipes.js";

// A recipe's name and description are metadata, not versioned content (issue #395, ADR-104): changing them writes no
// Recipe Version and keeps the recipe's identity. Recipe Snapshots keep the name copied at Mission creation.

/** Renames a Custom Recipe and/or changes its description. A Bundled Recipe stays read-only. */
export const update = mutation({
  args: {
    instanceId: v.string(),
    recipeId: v.id("productionRecipes"),
    name: v.optional(v.string()),
    description: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await ownerIdFor(ctx, args.instanceId);
    const recipe = await requireOwnedRecipe(ctx, args.instanceId, args.recipeId);
    requireCustom(recipe, "renamed");
    await ctx.db.patch(recipe._id, {
      ...(args.name === undefined ? {} : { name: recipeName(args.name) }),
      ...(args.description === undefined ? {} : { description: args.description.trim() }),
    });
    return null;
  },
});
