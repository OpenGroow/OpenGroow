"use node";

import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import type { Id } from "../_generated/dataModel.js";
import type { MissionTypeProduction } from "@opengroow/agent-templates";
import { checkFixedValues, checkRecipeAgainstSchema, listIssues } from "../recipe_schema_check_node.js";
import type { RecipeIssue } from "../recipe_issues.js";
import type { StoredToolSchema } from "../mcp_tool_schemas.js";
import { confirmedCheck, rereadForRun, storedToolSchema } from "./schema_reread_node.js";
import { generateMarkers, idempotencyPointer, mayComeFromSchema, type ResubmissionStop, type SchemaVerdict } from "./native_production.js";

// What the schema of the production tool says of a Run's arguments, and what follows from it (ADR-110): the same rules for
// a first submission and for the resubmission of a failed job.

export function judgeFixed(schema: StoredToolSchema, recipe: Record<string, unknown>, keyArgument: string | undefined): SchemaVerdict {
  const check = checkFixedValues(schema.input, recipe, keyArgument);
  if (check.ok) return check;
  return check.kind === "error" ? check : { ok: false, kind: "fixed", issues: check.issues };
}

/** Complete arguments, fixed and generated values alike. The idempotency key is judged apart from the Recipe. */
export function judgeArguments(schema: StoredToolSchema, args: Record<string, unknown>, generated: readonly string[], keyArgument: string | undefined): SchemaVerdict {
  const injected = keyArgument === undefined ? [] : [idempotencyPointer(keyArgument)];
  const check = checkRecipeAgainstSchema(schema.input, args, { resolved: true, generated, injected });
  if (check.ok) {
    if (injected.length === 0) return check;
    const whole = checkRecipeAgainstSchema(schema.input, args, { resolved: true });
    return whole.ok || whole.kind === "error" ? whole : { ok: false, kind: "key", issues: whole.issues };
  }
  if (check.kind === "error") return check;
  if (generated.length === 0) return { ok: false, kind: "fixed", issues: check.issues };
  // An issue in a fixed part (the stand-in check of the fixed part is lenient around unions) is the Recipe's.
  if (check.attribution && check.attribution.fixed.length > 0) return { ok: false, kind: "fixed", issues: check.attribution.fixed };
  const issues = check.attribution && check.attribution.generated.length > 0 ? check.attribution.generated : check.issues;
  return { ok: false, kind: "generated", issues };
}

export const keyRefused = (production: MissionTypeProduction, issues: RecipeIssue[]) =>
  `The idempotency key OpenGroow sets does not satisfy the schema of "${production.produceTool}": ${listIssues(issues)}. The Recipe is not at fault: the idempotency declaration of the Template and the service disagree.`;

/** The fixed values are confirmed incompatible: the Schedules using the Recipe pause; returns how the Run fails. */
async function incompatible(ctx: ActionCtx, runId: Id<"runs">, tool: string, issues: RecipeIssue[], outcome: string) {
  const listed = listIssues(issues);
  await ctx.runMutation(internal.schedules.pauseForIncompatibleRun, { runId, detail: listed });
  return {
    code: "recipe_invalid",
    message: `The fixed values of the Recipe do not satisfy the schema of "${tool}": ${listed}. ${outcome} Change the Recipe, then retry.`,
  };
}

export async function failIncompatible(ctx: ActionCtx, runId: Id<"runs">, tool: string, issues: RecipeIssue[], outcome: string): Promise<void> {
  await ctx.runMutation(internal.runs.markFailed, { runId, ...(await incompatible(ctx, runId, tool, issues, outcome)) });
}

/**
 * Why the resubmission of a failed job's stored arguments does not go on: before it is sent (`refusal` absent), or after the
 * service refused it. Undefined when the schema gives no reason to stop: the new attempt is sent, or the refusal of the
 * service stands as it is.
 */
export async function resubmissionStop(
  ctx: ActionCtx,
  run: { _id: Id<"runs">; instanceId: string; templateId: string },
  production: MissionTypeProduction,
  args: Record<string, unknown>,
  refusal?: { error: unknown },
): Promise<ResubmissionStop | undefined> {
  if (refusal && !mayComeFromSchema(refusal.error)) return undefined;
  const target = { instanceId: run.instanceId, templateId: run.templateId, server: production.server, tool: production.produceTool };
  const stored = await storedToolSchema(ctx, target);
  if (stored === null) {
    return { type: "failed", code: "production_unavailable", message: `The schema of tool "${target.tool}" of server "${target.server}" is not known: refresh the tools of this Agent, then retry` };
  }
  const inputs = await ctx.runQuery(internal.mission_dispatcher.loadProductionInputs, { runId: run._id });
  const generated = generateMarkers(inputs?.recipeSnapshot?.technicalRecipe ?? {}).map((marker) => marker.pointer);
  const check = (schema: StoredToolSchema) => judgeArguments(schema, args, generated, production.idempotency?.argument);
  const reread = () => rereadForRun(ctx, run._id, target);
  let verdict: SchemaVerdict;
  if (refusal) {
    const read = await reread();
    if (read.type === "busy") return { type: "wait" };
    if (read.type === "unavailable") return { type: "failed", code: "production_unavailable", message: read.message };
    verdict = check(read.schema);
  } else {
    const checked = await confirmedCheck(stored, check, reread);
    if (checked.type === "busy") return { type: "wait" };
    if (checked.type === "unavailable") return { type: "failed", code: "production_unavailable", message: checked.message };
    verdict = checked.verdict;
  }
  if (verdict.ok) return undefined;
  if (verdict.kind === "error") return { type: "failed", code: "production_unavailable", message: verdict.message };
  if (verdict.kind === "fixed") {
    return { type: "failed", ...(await incompatible(ctx, run._id, target.tool, verdict.issues, refusal ? "The new attempt was refused." : "Nothing was sent again.")) };
  }
  // A generated value or the key: the job's own failure stands, and a plain service refusal says enough by itself.
  if (refusal) return undefined;
  return { type: "refused", reason: verdict.kind === "key" ? keyRefused(production, verdict.issues) : `The stored arguments no longer satisfy the schema of "${target.tool}": ${listIssues(verdict.issues)}` };
}
