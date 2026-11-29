import { v } from "convex/values";
import { internalMutation } from "./_generated/server.js";
import { appendVersion, cleanContent, type RecipeContent } from "./production_recipes.js";
import { latestVersion } from "./production_recipe_reads.js";
import { sameContent, sameJson } from "./bundled_recipes.js";
import { appendRecord } from "./recipe_validation.js";
import { latestValidation } from "./recipe_validation_reads.js";
import { technicalRecipeV, validationIssuesV } from "./schema.js";

// Provided Recipes (ADR-093, #254): the mutation half of the provisioning. The action of provided_recipes_node.ts reads
// the catalogue of the Template's production MCP and validates each entry; this applies the outcome. No mutation here
// calls an MCP, and the action only calls it when the whole answer is usable, so what arrives here is complete.

/** One catalogue entry with the verdict of `validate_recipe`: accepted (the resolved recipe) or rejected (the MCP's issues). */
export const providedEntryV = v.object({
  id: v.string(),
  name: v.string(),
  description: v.string(),
  technicalRecipe: technicalRecipeV,
  schemaVersion: v.string(),
  instructions: v.optional(v.string()),
  constraints: v.optional(v.array(v.string())),
  verdict: v.union(v.object({ status: v.literal("accepted") }), v.object({ status: v.literal("rejected"), issues: validationIssuesV })),
});

export type ProvidedResult = { created: number; versionsAdded: number };

/**
 * Makes the Provided Recipes of one (Project, Template, Mission type, server) match a complete, validated catalogue:
 * - an entry absent from the Project is added with Version 1;
 * - an entry whose content (Technical Recipe included) changed gets exactly one new Version; unchanged content adds none;
 * - the validation record is appended when the version is new or the verdict differs from the latest record, so a
 *   second identical sync writes nothing.
 * Entries missing from the catalogue are left alone here: the withdrawal belongs to the next issue.
 */
export const apply = internalMutation({
  args: { projectId: v.string(), templateId: v.string(), missionType: v.string(), server: v.string(), recipes: v.array(providedEntryV) },
  handler: async (ctx, args): Promise<ProvidedResult> => {
    const result: ProvidedResult = { created: 0, versionsAdded: 0 };
    const rows = await ctx.db
      .query("productionRecipes")
      .withIndex("by_instance_target", (q) => q.eq("instanceId", args.projectId).eq("templateId", args.templateId).eq("missionType", args.missionType))
      .collect();
    const provided = new Map(rows.filter((r) => r.provided?.server === args.server).map((r) => [r.provided!.id, r]));

    for (const entry of args.recipes) {
      // The description serves as context when the catalogue gives no instructions: stored as given, not invented here.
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
      } else {
        if (recipe.name !== entry.name || recipe.description !== entry.description) {
          await ctx.db.patch(recipe._id, { name: entry.name, description: entry.description });
        }
        const latest = await latestVersion(ctx, recipe._id);
        if (!latest || !sameContent(content, cleanContent(latest))) {
          version = await appendVersion(ctx, recipe, content);
          result.versionsAdded += 1;
        } else {
          version = latest.version;
          const record = await latestValidation(ctx, recipe._id, version);
          const unchanged =
            record?.status === entry.verdict.status &&
            record.schemaVersion === entry.schemaVersion &&
            (entry.verdict.status === "accepted" || sameJson(record.issues, entry.verdict.issues));
          if (unchanged) continue;
        }
      }
      await appendRecord(ctx, recipe, {
        version,
        status: entry.verdict.status,
        schemaVersion: entry.schemaVersion,
        ...(entry.verdict.status === "rejected" ? { issues: entry.verdict.issues } : {}),
      });
    }
    return result;
  },
});
