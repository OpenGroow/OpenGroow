"use node";

import { v } from "convex/values";
import { action, internalAction } from "./_generated/server.js";
import { internal } from "./_generated/api.js";
import { runResultV } from "./run_result.js";
import { technicalRecipeKeyProblem } from "@opengroow/agent-templates/technical-recipe-keys";
import { technicalRecipeV } from "./schema.js";
import { parseRecipeResult } from "./recipe_proposal.js";
import { validateForTarget, type ValidationOutcome } from "./recipe_validation_node.js";

// Where a Recipe Proposal is persisted and where its Technical Recipe meets the production MCP (ADR-092, #244):
// `validate_recipe` is called here, in an action, and its verdict is handed to the mutation that settles the Run. A
// refusal reaches the Agent as reasons for its next try (the existing three-try loop); no mutation calls an MCP.

const describeIssue = (issue: { path?: string; problem?: string; expected?: string; allowedValues?: unknown[] }) =>
  [
    issue.path ? `technicalRecipe ${issue.path}` : "technicalRecipe",
    issue.problem ? `: ${issue.problem}` : "",
    issue.expected ? ` (expected ${issue.expected})` : "",
    issue.allowedValues ? ` (allowed: ${issue.allowedValues.map(String).join(", ")})` : "",
  ].join("");

export const persistProposal = internalAction({
  // `keyProblem`: the caller found a key Convex cannot store in the proposal's Technical Recipe and removed the recipe from
  // the envelope (it could not cross a Convex function): the Agent gets the problem as the reason for its next try.
  args: { runId: v.id("runs"), result: runResultV, envelope: v.any(), keyProblem: v.optional(v.string()) },
  handler: async (ctx, args): Promise<void> => {
    const parsed = args.envelope === undefined ? undefined : parseRecipeResult(args.envelope);
    let recipeValidation: { issues?: string[]; unavailable?: string } | undefined = args.keyProblem ? { issues: [args.keyProblem] } : undefined;
    if (!args.keyProblem && parsed?.ok && parsed.kind === "proposal" && parsed.proposal.technicalRecipe) {
      const { templateId, missionType, technicalRecipe } = parsed.proposal;
      const target = await ctx.runQuery(internal.recipe_validation.generationTarget, { runId: args.runId, templateId, missionType });
      // A target with no production server is refused by the settling mutation, which knows the whole proposal.
      if (target?.production) {
        const verdict = await validateForTarget(ctx, { instanceId: target.instanceId, templateId, missionType }, technicalRecipe);
        if ("ok" in verdict) {
          recipeValidation =
            verdict.kind === "rejected"
              ? { issues: verdict.issues.length > 0 ? verdict.issues.map(describeIssue) : [`technicalRecipe: ${verdict.message}`] }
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
 * Saves a Recipe Proposal as a new Custom Recipe when its Mission type is produced through an MCP: the production server
 * validates the Technical Recipe first, an accepted one creates the recipe, its version 1 and its accepted record together.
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
      instanceId, proposalRunId, templateId, missionType, name, description, technicalRecipe: verdict.recipe, instructions, constraints,
      ...(verdict.schemaVersion === undefined ? {} : { schemaVersion: verdict.schemaVersion }),
      ...(verdict.fingerprint === undefined ? {} : { fingerprint: verdict.fingerprint }),
    });
    return {
      ok: true, version: created.version, recipeId: created.recipeId,
      ...(verdict.schemaVersion === undefined ? {} : { schemaVersion: verdict.schemaVersion }),
      ...(verdict.fingerprint === undefined ? {} : { fingerprint: verdict.fingerprint }),
    };
  },
});
