"use node";

import { v } from "convex/values";
import { action, internalAction } from "./_generated/server.js";
import { internal } from "./_generated/api.js";
import { runResultV } from "./run_result.js";
import { technicalRecipeKeyProblem } from "@opengroow/agent-templates/technical-recipe-keys";
import { technicalRecipeV } from "./schema.js";
import { parseRecipeResult } from "./recipe_proposal.js";
import { applyTechnicalRecipeChanges } from "@opengroow/agent-templates/recipe-changes";
import { validateForTarget, type ValidationOutcome } from "./recipe_validation_node.js";
import { sameContent } from "./recipe_validation.js";
import { cleanContent } from "./production_recipes.js";

/**
 * Validates a Recipe Generation result against the effective tool schema, then settles the Run. The Agent's changes
 * are applied to the Starting Recipe's pinned version and the COMPLETE recipe is validated (ADR-104); the settling
 * mutation applies them again from the same pinned version, refuses the changes it cannot apply, and stores the result.
 */
export const persistProposal = internalAction({
  // `keyProblem`: the caller found a key Convex cannot store in the proposal's Technical Recipe changes and removed them
  // from the envelope (they could not cross a Convex function): the Agent gets the problem as the reason for its next try.
  args: { runId: v.id("runs"), result: runResultV, envelope: v.any(), keyProblem: v.optional(v.string()) },
  handler: async (ctx, args): Promise<void> => {
    const parsed = args.envelope === undefined ? undefined : parseRecipeResult(args.envelope);
    let recipeValidation: { issues?: string[]; unavailable?: string } | undefined = args.keyProblem ? { issues: [args.keyProblem] } : undefined;
    if (!args.keyProblem && parsed?.ok && parsed.kind === "proposal") {
      const starting = await ctx.runQuery(internal.recipe_generation.startingRecipeForValidation, { runId: args.runId });
      const applied = starting?.production ? applyTechnicalRecipeChanges(starting.technicalRecipe, parsed.proposal.technicalRecipeChanges) : undefined;
      // A deleted Starting Recipe, a target with no production server and changes that cannot be applied are refused by
      // the settling mutation, which knows the whole proposal.
      if (starting && applied?.ok) {
        const { instanceId, templateId, missionType } = starting;
        const verdict = await validateForTarget(ctx, { instanceId, templateId, missionType }, applied.technicalRecipe);
        if ("ok" in verdict) {
          recipeValidation =
            verdict.kind === "rejected"
              ? { issues: verdict.issues.length > 0 ? verdict.issues.map(({ path, problem }) => `technicalRecipe${path ? " " + path : ""}: ${problem}`) : [`technicalRecipe: ${verdict.message}`] }
              : { unavailable: verdict.message };
        }
      }
    }
    await ctx.runMutation(internal.runs.markCompleted, {
      runId: args.runId,
      result: args.result,
      recipeProposalEnvelope: args.envelope,
      ...(recipeValidation ? { recipeValidation } : {}),
    });
  },
});

/**
 * Saves a Recipe Proposal as a new Custom Recipe when its Mission type is produced through an MCP: local schema validation checks the Technical Recipe first, an accepted one creates the recipe, its version 1 and its accepted record together.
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
  handler: async (ctx, args): Promise<ValidationOutcome & { recipeId?: string }> => {
    await ctx.runQuery(internal.recipe_validation.authorize, { instanceId: args.instanceId });
    const keyProblem = technicalRecipeKeyProblem(args.technicalRecipe);
    if (keyProblem) return { ok: false, kind: "rejected", message: keyProblem, issues: [] };
    const verdict = await validateForTarget(ctx, args, args.technicalRecipe);
    if ("ok" in verdict) return verdict;
    const { proposalRunId, templateId, missionType, name, description, instructions, constraints, instanceId } = args;
    const created: { recipeId: string; version: number } = await ctx.runMutation(internal.recipe_validation.insertValidatedRecipe, {
      instanceId, proposalRunId, templateId, missionType, name, description, technicalRecipe: args.technicalRecipe, instructions, constraints,
      fingerprint: verdict.fingerprint,
    });
    return {
      ok: true, version: created.version, recipeId: created.recipeId,
      fingerprint: verdict.fingerprint,
    };
  },
});

/**
 * Saves a Modify proposal on the recipe it modifies (ADR-104, #399), as edited by the owner. A changed content of a
 * Mission type produced through an MCP is validated locally first; then one mutation checks the pin and writes the name,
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
  handler: async (ctx, args): Promise<Exclude<ValidationOutcome, { ok: true }> | { ok: true; version: number | null }> => {
    await ctx.runQuery(internal.recipe_validation.authorize, { instanceId: args.instanceId });
    if (args.technicalRecipe) {
      const keyProblem = technicalRecipeKeyProblem(args.technicalRecipe);
      if (keyProblem) return { ok: false, kind: "rejected", message: keyProblem, issues: [] };
    }
    const target = await ctx.runQuery(internal.recipe_validation.modificationTarget, { instanceId: args.instanceId, proposalRunId: args.proposalRunId });
    const content = cleanContent({
      ...(args.technicalRecipe === undefined ? {} : { technicalRecipe: args.technicalRecipe }),
      instructions: args.instructions,
      constraints: args.constraints,
    });
    let fingerprint: string | undefined;
    if (target.production && !sameContent(target.pinned, content)) {
      const verdict = await validateForTarget(ctx, target, args.technicalRecipe ?? {});
      if ("ok" in verdict) return verdict;
      fingerprint = verdict.fingerprint;
    }
    const version: number | null = await ctx.runMutation(internal.recipe_validation.insertModification, {
      ...args,
      ...(fingerprint === undefined ? {} : { fingerprint }),
    });
    return { ok: true, version };
  },
});
