import { v } from "convex/values";
import { isBundledRecipeDeleted } from "./deleted_bundled_recipes.js";
import { clawPackageToTemplate, isTemplateVersionRunnable, type AgentTemplate } from "@opengroow/agent-templates";
import { internalMutation, type MutationCtx } from "./_generated/server.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { appendVersion, cleanContent, type RecipeContent } from "./production_recipes.js";
import { latestVersion } from "./production_recipe_reads.js";
import { pauseForUnavailableRecipe, pauseUntilRecipeValidated } from "./schedule_recipes.js";
import { isRecipeTarget } from "./production_recipe_rules.js";
import { findSnapshot, toClawFiles } from "./template_registry_store.js";
import { internal } from "./_generated/api.js";
import { technicalRecipeKeyProblem } from "@opengroow/agent-templates/technical-recipe-keys";
import { isVersionUsable, latestValidation, productionOf } from "./recipe_validation_reads.js";

// Provisioning of Bundled Recipes (ADR-091): the one idempotent function that makes a Project's recipes match what
// its current Template version ships. Called by every install path, on applying a staged update, on Agent
// activation and by the backfill. Creating a Mission never calls it.

export type ProvisionResult = { created: number; versionsAdded: number; becameCustom: number };

/** Structural equality of two JSON values, key order aside: a Technical Recipe is compared as a value. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => key in b && sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

const sameContent = (a: RecipeContent, b: RecipeContent) =>
  (a.prompt ?? "") === (b.prompt ?? "") &&
  sameJson(a.technicalRecipe, b.technicalRecipe) &&
  a.instructions === b.instructions &&
  a.constraints.length === b.constraints.length &&
  a.constraints.every((constraint, i) => constraint === b.constraints[i]);

/**
 * Makes the Bundled Recipes of one Template match its manifest:
 * - a declared recipe absent from the Project is added with Version 1;
 * - a declared recipe whose file content changed gets exactly one new Version; unchanged content adds none;
 * - a Bundled Recipe the Template no longer ships becomes a Custom Recipe (its identity, versions, snapshots and
 *   references stay; only the Bundled mark goes);
 * - a Custom Recipe is never read or changed, so a returning Bundled Recipe gets a new row beside it.
 * A Template version below schemaVersion 2 (outdated) ships no recipes and is left alone.
 */
export async function provisionBundledRecipes(
  ctx: MutationCtx,
  args: { projectId: string; templateId: string; template: Pick<AgentTemplate, "manifest" | "recipes"> },
): Promise<ProvisionResult> {
  const result: ProvisionResult = { created: 0, versionsAdded: 0, becameCustom: 0 };
  if (!isTemplateVersionRunnable(args.template.manifest)) return result;
  const declared = args.template.recipes ?? [];
  // The package validation already refuses these; this keeps a recipe Convex cannot store from half-provisioning.
  for (const recipe of declared) {
    const keyProblem = technicalRecipeKeyProblem(recipe.technicalRecipe);
    if (keyProblem) throw new Error(`missionTypes["${recipe.missionType}"].recipes["${recipe.id}"]: ${keyProblem}`);
  }

  // The Project's recipes of this Template: bounded by what the Project and the Template carry.
  const rows = await ctx.db
    .query("productionRecipes")
    .withIndex("by_instance_target", (q) => q.eq("instanceId", args.projectId).eq("templateId", args.templateId))
    .collect();
  const bundled = new Map<string, Doc<"productionRecipes">>();
  for (const row of rows) if (row.bundledId !== undefined) bundled.set(`${row.missionType}::${row.bundledId}`, row);

  for (const recipe of declared) {
    const key = `${recipe.missionType}::${recipe.id}`;
    const content = cleanContent(recipe);
    const existing = bundled.get(key);
    bundled.delete(key);
    if (!existing) {
      // One the user deleted stays deleted (ADR-105).
      if (await isBundledRecipeDeleted(ctx, { instanceId: args.projectId, templateId: args.templateId, missionType: recipe.missionType, bundledId: recipe.id })) continue;
      const recipeId = await ctx.db.insert("productionRecipes", {
        instanceId: args.projectId,
        templateId: args.templateId,
        missionType: recipe.missionType,
        name: recipe.name,
        description: recipe.description,
        bundledId: recipe.id,
      });
      const version = await appendVersion(ctx, (await ctx.db.get(recipeId))!, content);
      await scheduleValidation(ctx, args.template.manifest, recipe.missionType, recipeId, version, content);
      result.created += 1;
      continue;
    }
    if (existing.name !== recipe.name || existing.description !== recipe.description) {
      await ctx.db.patch(existing._id, { name: recipe.name, description: recipe.description });
    }
    const latest = await latestVersion(ctx, existing._id);
    if (!latest || !sameContent(content, cleanContent(latest))) {
      const version = await appendVersion(ctx, existing, content);
      await scheduleValidation(ctx, args.template.manifest, recipe.missionType, existing._id, version, content);
      result.versionsAdded += 1;
    } else {
      const validation = await latestValidation(ctx, existing._id, latest.version);
      if (validation?.status === "stale" && validation.fingerprint === undefined) {
        await scheduleValidation(ctx, args.template.manifest, recipe.missionType, existing._id, latest.version, content);
      }
    }
  }

  for (const retired of bundled.values()) {
    await ctx.db.patch(retired._id, { bundledId: undefined });
    result.becameCustom += 1;
  }
  await settleSchedules(ctx, args.projectId, args.templateId, args.template.manifest);
  return result;
}

/**
 * A provisioned version of a `production` Mission type has no validation record: local schema validation runs in a Node action, so an
 * action is scheduled to validate it and append the record (ADR-092). Until then the version is unusable.
 */
async function scheduleValidation(
  ctx: MutationCtx,
  manifest: AgentTemplate["manifest"],
  missionType: string,
  recipeId: Id<"productionRecipes">,
  version: number,
  content: RecipeContent,
) {
  if (!productionOf(manifest, missionType) || content.technicalRecipe === undefined) return;
  await ctx.scheduler.runAfter(0, internal.recipe_validation_node.validateVersion, { recipeId, version });
}

/**
 * The Schedules of the Template follow its recipes (ADR-091):
 * - a creative Schedule with no recipe is left alone: no recipe is chosen for the user (ADR-092);
 * - a Schedule whose recipe no longer fits (another target, or a Mission type that is no longer creative) is paused
 *   with the reason "recipe unavailable";
 * - a Schedule whose recipe's latest version is unusable (a `production` Mission type without an accepted validation
 *   record, ADR-092) is paused the same way.
 */
async function settleSchedules(ctx: MutationCtx, projectId: string, templateId: string, manifest: AgentTemplate["manifest"]) {
  const schedules = await ctx.db
    .query("schedules")
    .withIndex("by_instance_template", (q) => q.eq("instanceId", projectId).eq("templateId", templateId))
    .collect();
  for (const schedule of schedules) {
    if (!isRecipeTarget(manifest, schedule.type)) {
      if (schedule.recipeId) await pauseForUnavailableRecipe(ctx, schedule);
      continue;
    }
    if (schedule.recipeId) {
      const recipe = await ctx.db.get(schedule.recipeId);
      if (!recipe || recipe.instanceId !== projectId || recipe.templateId !== templateId || recipe.missionType !== schedule.type) {
        await pauseForUnavailableRecipe(ctx, schedule);
      } else if (productionOf(manifest, schedule.type)) {
        const latest = await latestVersion(ctx, recipe._id);
        if (!latest || !(await isVersionUsable(ctx, recipe._id, latest.version))) await pauseUntilRecipeValidated(ctx, schedule);
      }
      continue;
    }
  }
}

/** Provisions from the Template version currently installed in the Project, if any. */
export async function provisionCurrentTemplate(
  ctx: MutationCtx,
  projectId: string,
  templateId: string,
): Promise<ProvisionResult | null> {
  const snapshot = await findSnapshot(ctx, projectId, templateId);
  if (!snapshot) return null;
  const converted = clawPackageToTemplate(toClawFiles(snapshot.files));
  if (!converted.ok) return null;
  return await provisionBundledRecipes(ctx, { projectId, templateId, template: converted.template });
}

/** Agent activation: the recipes a Project lost track of (or never got) are provisioned again. */
export const provisionCurrent = internalMutation({
  args: { projectId: v.string(), templateId: v.string() },
  handler: async (ctx, args) => await provisionCurrentTemplate(ctx, args.projectId, args.templateId),
});
