"use node";

import { v } from "convex/values";
import { action, internalAction } from "./_generated/server.js";
import { internal } from "./_generated/api.js";
import { runResultV } from "./run_result.js";
import { technicalRecipeKeyProblem } from "@opengroow/agent-templates/technical-recipe-keys";
import { technicalRecipeV } from "./schema.js";
import { parseRecipeResult } from "./recipe_proposal.js";
import { applyTechnicalRecipeChanges, isSameContent } from "@opengroow/agent-templates/recipe-changes";
import { refusalForTarget } from "./recipe_save_node.js";
import type { SaveRefusal } from "./recipe_issues.js";
import { versionContent } from "./production_recipes.js";

/**
 * Checks a Recipe Generation result against the effective tool schema, then settles the Run. The Agent's changes
 * are applied to the Starting Recipe's pinned version and the COMPLETE recipe is checked (ADR-104); the settling
 * mutation applies them again from the same pinned version, refuses the changes it cannot apply, and stores the result.
 */
export const persistProposal = internalAction({
  // `keyProblem`: the caller found a key Convex cannot store in the proposal's Technical Recipe changes and removed them
  // from the envelope (they could not cross a Convex function): the Agent gets the problem as the reason for its next try.
  args: { runId: v.id("runs"), result: runResultV, envelope: v.any(), keyProblem: v.optional(v.string()) },
  handler: async (ctx, args): Promise<void> => {
    const parsed = args.envelope === undefined ? undefined : parseRecipeResult(args.envelope);
    let recipeCheck: { issues?: string[]; unavailable?: string } | undefined = args.keyProblem ? { issues: [args.keyProblem] } : undefined;
    if (!args.keyProblem && parsed?.ok && parsed.kind === "proposal") {
      const starting = await ctx.runQuery(internal.recipe_generation.startingRecipeForCheck, { runId: args.runId });
      const applied = starting?.production ? applyTechnicalRecipeChanges(starting.technicalRecipe, parsed.proposal.technicalRecipeChanges) : undefined;
      // A deleted Starting Recipe, a target with no production server and changes that cannot be applied are refused by
      // the settling mutation, which knows the whole proposal.
      if (starting && applied?.ok) {
        const { instanceId, templateId, missionType } = starting;
        const refusal = await refusalForTarget(ctx, { instanceId, templateId, missionType }, applied.technicalRecipe);
        if (refusal) {
          recipeCheck =
            refusal.kind === "rejected"
              ? { issues: refusal.issues.length > 0 ? refusal.issues.map(({ path, problem }) => `technicalRecipe${path ? " " + path : ""}: ${problem}`) : [`technicalRecipe: ${refusal.message}`] }
              : { unavailable: refusal.message };
        }
      }
    }
    await ctx.runMutation(internal.runs.markCompleted, {
      runId: args.runId,
      result: args.result,
      recipeProposalEnvelope: args.envelope,
      ...(recipeCheck ? { recipeCheck } : {}),
    });
  },
});

/**
 * Saves a Recipe Proposal as a new Custom Recipe when its Mission type is produced through an MCP: the Technical Recipe
 * is checked first, an accepted one creates the recipe and its version 1 together.
 */
export const createFromProposal = action({
  args: {
    instanceId: v.string(),
    proposalRunId: v.id("runs"),
    templateId: v.string(),
    missionType: v.string(),
    name: v.string(),
    description: v.string(),
    technicalRecipe: technicalRecipeV,
    instructions: v.string(),
    constraints: v.array(v.string()),
  },
  handler: async (ctx, args): Promise<SaveRefusal | { ok: true; version: number; recipeId: string }> => {
    await ctx.runQuery(internal.recipe_save.authorize, { instanceId: args.instanceId });
    const keyProblem = technicalRecipeKeyProblem(args.technicalRecipe);
    if (keyProblem) return { ok: false, kind: "rejected", message: keyProblem, issues: [] };
    const refusal = await refusalForTarget(ctx, args, args.technicalRecipe);
    if (refusal) return refusal;
    const created: { recipeId: string; version: number } = await ctx.runMutation(internal.recipe_save.insertCheckedRecipe, args);
    return { ok: true, ...created };
  },
});

/**
 * Saves a Modify proposal on the recipe it modifies (ADR-104, #399), as edited by the owner. A changed content of a
 * Mission type produced through an MCP is checked first; then one mutation checks the pin and writes the name,
 * the description and the next Version together, or nothing. `version` is null when only the name or description changed.
 */
export const saveModification = action({
  args: {
    instanceId: v.string(),
    proposalRunId: v.id("runs"),
    name: v.string(),
    description: v.string(),
    technicalRecipe: v.optional(technicalRecipeV),
    instructions: v.string(),
    constraints: v.array(v.string()),
  },
  handler: async (ctx, args): Promise<SaveRefusal | { ok: true; version: number | null }> => {
    await ctx.runQuery(internal.recipe_save.authorize, { instanceId: args.instanceId });
    if (args.technicalRecipe) {
      const keyProblem = technicalRecipeKeyProblem(args.technicalRecipe);
      if (keyProblem) return { ok: false, kind: "rejected", message: keyProblem, issues: [] };
    }
    const target = await ctx.runQuery(internal.recipe_modification.modificationTarget, { instanceId: args.instanceId, proposalRunId: args.proposalRunId });
    if (target.production && !isSameContent(target.pinned, versionContent(args))) {
      const refusal = await refusalForTarget(ctx, target, args.technicalRecipe ?? {});
      if (refusal) return refusal;
    }
    const version: number | null = await ctx.runMutation(internal.recipe_modification.insertModification, args);
    return { ok: true, version };
  },
});
