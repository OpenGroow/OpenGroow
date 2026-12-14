"use node";

import { v } from "convex/values";
import { action, type ActionCtx } from "./_generated/server.js";
import { internal } from "./_generated/api.js";
import { getTemplateRegistry } from "./template_registry.js";
import { isNativeProduction, productionOf } from "./production_declaration.js";
import { technicalRecipeKeyProblem } from "@opengroow/agent-templates/technical-recipe-keys";
import { checkFixedValues, listIssues, type RecipeIssue } from "./recipe_schema_check_node.js";
import { technicalRecipeV } from "./schema.js";
import { rereadToolSchema } from "./mcp_tool_refresh.js";
import { storedToolSchema } from "./mission_dispatcher/schema_reread_node.js";
import { artifactOutputProblem } from "./mission_dispatcher/native_poll.js";

export type SaveRefusal =
  | { ok: false; kind: "rejected"; message: string; issues: RecipeIssue[] }
  /** The schema is not known or cannot be read: nothing is concluded about the Recipe. */
  | { ok: false; kind: "unavailable" | "error"; message: string };

type Target = { instanceId: string; templateId: string; missionType: string };

/**
 * The check of a Custom Recipe before it is saved (ADR-110): its fixed values and marker positions against the stored
 * input schema, and a refusal confirmed on a freshly read one. Returns why it is refused, or null.
 */
export async function refusalForTarget(ctx: ActionCtx, target: Target, technicalRecipe: Record<string, unknown>): Promise<SaveRefusal | null> {
  const template = await getTemplateRegistry(ctx).resolve(target.instanceId, target.templateId);
  const production = template && isNativeProduction(template.manifest) && productionOf(template.manifest, target.missionType);
  if (!production) return { ok: false, kind: "error", message: `Mission type "${target.missionType}" has no native production declaration` };
  const outputProblem = artifactOutputProblem(production, target.missionType);
  if (outputProblem) return { ok: false, kind: "rejected", message: outputProblem, issues: [{ path: "/", problem: outputProblem }] };
  const tool = { instanceId: target.instanceId, templateId: target.templateId, server: production.server, tool: production.produceTool };
  let schema = await storedToolSchema(ctx, tool);
  if (schema === null) {
    return { ok: false, kind: "unavailable", message: `The schema of tool "${production.produceTool}" of server "${production.server}" has not been discovered yet: refresh the tools of this Agent, then save again` };
  }
  const argument = production.idempotency?.argument;
  let check = checkFixedValues(schema.input, technicalRecipe, argument);
  if (!check.ok) {
    const read = await rereadToolSchema(ctx, tool);
    if (!read.ok) return { ok: false, kind: "unavailable", message: read.message };
    schema = (await storedToolSchema(ctx, tool))!;
    check = checkFixedValues(schema.input, technicalRecipe, argument);
  }
  if (check.ok) return null;
  if (check.kind === "error") return { ok: false, kind: "error", message: check.message };
  return {
    ok: false,
    kind: "rejected",
    message: `The Technical Recipe does not satisfy the schema of tool "${production.produceTool}": ${listIssues(check.issues)}`,
    issues: check.issues,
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
  handler: async (ctx, args): Promise<SaveRefusal | { ok: true; version: number }> => {
    await ctx.runQuery(internal.recipe_save.authorize, { instanceId: args.instanceId, recipeId: args.recipeId });
    // A key Convex cannot store (MVP limitation) is refused here, before storing it.
    const keyProblem = technicalRecipeKeyProblem(args.technicalRecipe);
    if (keyProblem) return { ok: false, kind: "rejected", message: keyProblem, issues: [] };
    const target = await ctx.runQuery(internal.recipe_save.target, { recipeId: args.recipeId });
    if (!target) throw new Error("Production Recipe not found");
    if (target.readOnly) throw new Error("A Bundled Recipe cannot be edited: it comes from its Template. Duplicate it to get a Custom Recipe you can change");
    const refusal = await refusalForTarget(ctx, target, args.technicalRecipe);
    if (refusal) return refusal;
    const version: number = await ctx.runMutation(internal.recipe_save.insertCheckedVersion, args);
    return { ok: true, version };
  },
});
