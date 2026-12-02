"use node";

import { v } from "convex/values";
import { action, internalAction, type ActionCtx } from "./_generated/server.js";
import { internal } from "./_generated/api.js";
import type { Id } from "./_generated/dataModel.js";
import { getTemplateRegistry } from "./template_registry.js";
import { isNativeProduction, productionOf } from "./recipe_validation_reads.js";
import { technicalRecipeKeyProblem } from "@opengroow/agent-templates/technical-recipe-keys";
import { markerLiteralAmbiguity } from "@opengroow/agent-templates/recipe-markers";
import { checkRecipeAgainstSchema, type RecipeIssue } from "./recipe_schema_check_node.js";
import { technicalRecipeV } from "./schema.js";
import { idempotencyPointer } from "./mission_dispatcher/native_production.js";

export type ValidationOutcome =
  | { ok: true; version: number; fingerprint: string }
  | { ok: false; kind: "rejected"; message: string; issues: RecipeIssue[]; fingerprint?: string }
  | { ok: false; kind: "unavailable" | "error"; message: string };

type Failure = Exclude<ValidationOutcome, { ok: true }>;

type Target = { instanceId: string; templateId: string; missionType: string };

/** Validate the fixed arguments and marker positions against the discovered input schema. */
export async function validateForTarget(
  ctx: ActionCtx,
  target: Target,
  technicalRecipe: Record<string, unknown>,
): Promise<{ fingerprint: string } | Failure> {
  const template = await getTemplateRegistry(ctx).resolve(target.instanceId, target.templateId);
  const production = template && isNativeProduction(template.manifest) && productionOf(template.manifest, target.missionType);
  if (!production) return { ok: false, kind: "error", message: `Mission type "${target.missionType}" has no native production declaration` };
  const kind = production.artifactOutputs?.[0]?.kind;
  if (kind !== "video") {
    return {
      ok: false,
      kind: "rejected",
      message: kind === undefined
        ? `Mission type "${target.missionType}" declares no Artifact Output: it cannot be produced`
        : `Mission type "${target.missionType}" produces an Artifact Output of kind "${kind}": only "video" can be produced for now, so no Recipe can be used for it`,
      issues: [],
    };
  }
  const json: string | null = await ctx.runQuery(internal.mcp_tool_schemas.effectiveToolSchemaJson, {
    instanceId: target.instanceId, templateId: target.templateId, server: production.server, tool: production.produceTool,
  });
  if (json === null) {
    return { ok: false, kind: "unavailable", message: `The schema of tool "${production.produceTool}" of server "${production.server}" has not been discovered yet: refresh the tools of this Agent, then validate again` };
  }
  const schema = JSON.parse(json) as { input: unknown; fingerprint: string };
  const { fingerprint } = schema;
  const ambiguity = markerLiteralAmbiguity(schema.input, technicalRecipe);
  if (ambiguity) {
    return { ok: false, kind: "rejected", message: ambiguity.message, issues: [{ path: ambiguity.pointer, problem: ambiguity.message }], fingerprint };
  }
  const argument = production.idempotency?.argument;
  const check = checkRecipeAgainstSchema(schema.input, technicalRecipe, { injected: argument === undefined ? [] : [idempotencyPointer(argument)] });
  if (check.ok) return { fingerprint };
  if (check.kind === "error") return { ok: false, kind: "error", message: check.message };
  return {
    ok: false,
    kind: "rejected",
    message: `The Technical Recipe does not satisfy the schema of tool "${production.produceTool}": ${check.issues.map((issue) => `${issue.path} ${issue.problem}`).join("; ")}`,
    issues: check.issues,
    fingerprint,
  };
}

export const saveVersion = action({
  args: {
    instanceId: v.string(),
    recipeId: v.id("productionRecipes"),
    technicalRecipe: technicalRecipeV,
    instructions: v.string(),
    constraints: v.array(v.string()),
  },
  handler: async (ctx, args): Promise<ValidationOutcome> => {
    await ctx.runQuery(internal.recipe_validation.authorize, { instanceId: args.instanceId, recipeId: args.recipeId });
    // A key Convex cannot store (MVP limitation) is refused here, before storing it.
    const keyProblem = technicalRecipeKeyProblem(args.technicalRecipe);
    if (keyProblem) return { ok: false, kind: "rejected", message: keyProblem, issues: [] };
    const target = await ctx.runQuery(internal.recipe_validation.target, { recipeId: args.recipeId });
    if (!target) throw new Error("Production Recipe not found");
    if (target.readOnly) throw new Error("A Bundled Recipe cannot be edited: it comes from its Template. Duplicate it to get a Custom Recipe you can change");
    const verdict = await validateForTarget(ctx, target, args.technicalRecipe);
    if ("ok" in verdict) return verdict;
    const version: number = await ctx.runMutation(internal.recipe_validation.insertValidatedVersion, {
      instanceId: args.instanceId, recipeId: args.recipeId, technicalRecipe: args.technicalRecipe,
      fingerprint: verdict.fingerprint, instructions: args.instructions, constraints: args.constraints,
    });
    return { ok: true, version, fingerprint: verdict.fingerprint };
  },
});

/** Validates a stored version and appends the record, whatever the verdict. Discovery errors leave the last verdict intact. */
async function revalidateVersion(ctx: ActionCtx, recipeId: Id<"productionRecipes">, version: number | undefined): Promise<ValidationOutcome> {
  const target = await ctx.runQuery(internal.recipe_validation.target, { recipeId, ...(version === undefined ? {} : { version }) });
  if (!target?.version) throw new Error("Production Recipe version not found");
  if (!target.version.technicalRecipe) {
    throw new Error("This version has no Technical Recipe: complete the technical part and save it as a new version");
  }
  const verdict = await validateForTarget(ctx, target, target.version.technicalRecipe);
  if (!("ok" in verdict)) {
    await ctx.runMutation(internal.recipe_validation.recordValidation, { recipeId, version: target.version.version, status: "accepted", fingerprint: verdict.fingerprint });
    return { ok: true, version: target.version.version, fingerprint: verdict.fingerprint };
  }
  if (verdict.kind === "rejected") {
    await ctx.runMutation(internal.recipe_validation.recordValidation, {
      recipeId, version: target.version.version, status: "rejected", ...(verdict.fingerprint === undefined ? {} : { fingerprint: verdict.fingerprint }), issues: verdict.issues,
    });
  }
  return verdict;
}

/** Validates again a version of a recipe of the caller's Project (the latest by default): appends a record, never a Version. */
export const revalidate = action({
  args: { instanceId: v.string(), recipeId: v.id("productionRecipes"), version: v.optional(v.number()) },
  handler: async (ctx, args): Promise<ValidationOutcome> => {
    await ctx.runQuery(internal.recipe_validation.authorize, { instanceId: args.instanceId, recipeId: args.recipeId });
    return await revalidateVersion(ctx, args.recipeId, args.version);
  },
});

/** Scheduled after the Template provisions a Bundled Recipe. */
export const validateVersion = internalAction({
  args: { recipeId: v.id("productionRecipes"), version: v.number() },
  handler: async (ctx, args): Promise<ValidationOutcome> => {
    return await revalidateVersion(ctx, args.recipeId, args.version);
  },
});
