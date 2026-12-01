import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel.js";
import { internalMutation } from "./_generated/server.js";
import { appendVersion, cleanContent, type RecipeContent } from "./production_recipes.js";
import { latestVersion } from "./production_recipe_reads.js";
import { sameContent, sameJson } from "./bundled_recipes.js";
import { appendRecord } from "./recipe_validation.js";
import { latestValidation } from "./recipe_validation_reads.js";
import { technicalRecipeTextV, validationIssuesV } from "./schema.js";
import { pauseForWithdrawnRecipe, schedulesUsingRecipe } from "./schedule_recipes.js";

// Provided Recipes (ADR-093, #254): the mutation half of the provisioning. The action of provided_recipes_node.ts reads
// the catalogue of the Template's production MCP and validates each entry; this applies the outcome. No mutation here
// calls an MCP, and the action only calls it when the whole answer is usable, so what arrives here is complete.

/** One catalogue entry with the verdict of `validate_recipe`: accepted (the resolved recipe) or rejected (the MCP's issues). */
export const providedEntryV = v.object({
  id: v.string(),
  name: v.string(),
  description: v.string(),
  technicalRecipe: technicalRecipeTextV,
  schemaVersion: v.string(),
  instructions: v.optional(v.string()),
  constraints: v.optional(v.array(v.string())),
  verdict: v.union(v.object({ status: v.literal("accepted") }), v.object({ status: v.literal("rejected"), issues: validationIssuesV })),
});

export type ProvidedResult = {
  created: number;
  versionsAdded: number;
  /** Recipes the catalogue no longer lists, newly withdrawn. */
  withdrawn: number;
  /** Withdrawn recipes the catalogue lists again. */
  restored: number;
  /** Catalogue recipes (and newly withdrawn ones) where something was written. */
  updated: number;
  /** Catalogue recipes where nothing was written. */
  unchanged: number;
};

/**
 * Makes the Provided Recipes of one (Project, Template, Mission type, server) match a complete, validated catalogue:
 * - an entry absent from the Project is added with Version 1;
 * - an entry whose content (Technical Recipe included) changed gets exactly one new Version; unchanged content adds none;
 * - the validation record is appended when the version is new or the verdict differs from the latest record, so a
 *   second identical sync writes nothing.
 * - a recipe the complete catalogue no longer lists is withdrawn (`withdrawnAt`), keeping its identity, origin and
 *   Versions, and its active Schedules are paused with their own reason; one that returns is available again, its
 *   Schedules staying paused until their owner resumes them. Never turned Custom.
 */
export const apply = internalMutation({
  args: { projectId: v.string(), templateId: v.string(), missionType: v.string(), server: v.string(), recipes: v.array(providedEntryV) },
  handler: async (ctx, args): Promise<ProvidedResult> => {
    const result: ProvidedResult = { created: 0, versionsAdded: 0, withdrawn: 0, restored: 0, updated: 0, unchanged: 0 };
    const touched = new Set<string>();
    // Streamed, never collected: the recipes of one Mission type (all origins) can grow, and every Provided one is needed.
    const provided = new Map<string, Doc<"productionRecipes">>();
    for await (const row of ctx.db
      .query("productionRecipes")
      .withIndex("by_instance_target", (q) => q.eq("instanceId", args.projectId).eq("templateId", args.templateId).eq("missionType", args.missionType))) {
      if (row.provided?.server === args.server) provided.set(row.provided.id, row);
    }

    const listed = new Set(args.recipes.map((entry) => entry.id));
    for (const [id, row] of provided) {
      if (listed.has(id) || row.withdrawnAt !== undefined) continue;
      await ctx.db.patch(row._id, { withdrawnAt: Date.now() });
      for (const schedule of await schedulesUsingRecipe(ctx, row._id)) await pauseForWithdrawnRecipe(ctx, schedule);
      result.withdrawn += 1;
      touched.add(id);
    }

    for (const entry of args.recipes) {
      // Stored as given (an absent `instructions` is ""): the description serves as context when a Recipe Snapshot is built.
      const content: RecipeContent = cleanContent({
        technicalRecipe: entry.technicalRecipe,
        schemaVersion: entry.schemaVersion,
        instructions: entry.instructions ?? "",
        constraints: entry.constraints ?? [],
      });
      let recipe = provided.get(entry.id);
      let version: number | undefined;
      if (!recipe) {
        const recipeId = await ctx.db.insert("productionRecipes", {
          instanceId: args.projectId,
          templateId: args.templateId,
          missionType: args.missionType,
          name: entry.name,
          description: entry.description,
          provided: { server: args.server, id: entry.id },
        });
        recipe = (await ctx.db.get(recipeId))!;
        version = await appendVersion(ctx, recipe, content);
        result.created += 1;
        touched.add(entry.id);
      } else {
        if (recipe.withdrawnAt !== undefined) {
          await ctx.db.patch(recipe._id, { withdrawnAt: undefined });
          result.restored += 1;
          touched.add(entry.id);
        }
        if (recipe.name !== entry.name || recipe.description !== entry.description) {
          await ctx.db.patch(recipe._id, { name: entry.name, description: entry.description });
          touched.add(entry.id);
        }
        const latest = await latestVersion(ctx, recipe._id);
        if (!latest || !sameContent(content, cleanContent(latest))) {
          version = await appendVersion(ctx, recipe, content);
          result.versionsAdded += 1;
          touched.add(entry.id);
        } else {
          version = latest.version;
          const record = await latestValidation(ctx, recipe._id, version);
          const unchanged =
            record?.status === entry.verdict.status &&
            record.schemaVersion === entry.schemaVersion &&
            (entry.verdict.status === "accepted" || sameJson(record.issues, entry.verdict.issues));
          if (unchanged) continue;
          touched.add(entry.id);
        }
      }
      await appendRecord(ctx, recipe, {
        version,
        status: entry.verdict.status,
        schemaVersion: entry.schemaVersion,
        ...(entry.verdict.status === "rejected" ? { issues: entry.verdict.issues } : {}),
      });
    }
    result.updated = touched.size;
    result.unchanged = args.recipes.filter((entry) => !touched.has(entry.id)).length;
    return result;
  },
});
