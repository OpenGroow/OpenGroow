"use node";

import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import type { Id } from "../_generated/dataModel.js";
import type { MissionTypeProduction } from "@opengroow/agent-templates";
import type { ReconcileDecision } from "./reconciliation.js";
import type { ReconcileRun } from "./reconcile_apply_node.js";
import type { RunParent } from "../run_parent.js";
import { productionEndpoint } from "./production_endpoint_node.js";
import type { McpToolResult } from "../mcp_client.js";
import { loadProjectAgentApiKey } from "./awaiting_job.js";
import { listIssues } from "../recipe_schema_check_node.js";
import type { RecipeIssue } from "../recipe_issues.js";
import type { StoredToolSchema } from "../mcp_tool_schemas.js";
import { confirmedCheck, rereadForRun, storedToolSchema } from "./schema_reread_node.js";
import { failIncompatible, judgeArguments, judgeFixed, keyRefused } from "./native_judgement_node.js";
import { errorMessage } from "./error_message.js";
import { productionAttemptKey, productionVersionRefusal } from "./production.js";
import { getTemplateRegistry, runTemplateVersion } from "../template_registry.js";
import { applyProductionDecision, handleProductionSubmitFailure } from "./production_submit_failure_node.js";
import {
  decideGeneratedValuesRetry,
  generateMarkers,
  isArgumentsRefusal,
  startedJobId,
  mayComeFromSchema,
  type SchemaVerdict,
  recipeReferenceProblem,
  renderNativeProductionSection,
  resolveGeneratedValues,
  withIdempotencyKey,
} from "./native_production.js";
import { artifactOutputProblem, PRODUCTION_CONTRACT_ERROR } from "./native_poll.js";
import { expectedSchemaAt } from "./expected_schema.js";

type ProductionDispatch = { type: "ready"; section: string } | { type: "failed" };

type Snapshot = { technicalRecipe?: Record<string, unknown> };

/** Why this declaration cannot be run, or undefined. Checked before the Agent runs and again before a submission. */
function nativeProductionRefusal(production: MissionTypeProduction, missionType: string): { code: string; message: string } | undefined {
  const problem = artifactOutputProblem(production, missionType);
  if (problem) return { code: "output_kind_unsupported", message: `${problem}. Nothing was submitted.` };
  if (production.async === undefined) {
    return { code: "production_unavailable", message: `Mission type "${missionType}" declares no asynchronous lifecycle (async.jobId): only job-based productions can be run for now. Nothing was submitted.` };
  }
  return undefined;
}

const writeAgain = (ctx: ActionCtx, runId: Id<"runs">, issues: RecipeIssue[], state: { parent: RunParent; retryableFailureCount: number }) =>
  applyProductionDecision(ctx, runId, decideGeneratedValuesRetry(
    "The arguments built from your generated values do not satisfy the schema of the production tool. Write the generated values again, fixing every issue (each path is a JSON Pointer into the arguments; a generated value sits at its own JSON Pointer).",
    issues.map((issue) => `${issue.path}: ${issue.problem}`), state,
  ), state);

/**
 * Dispatch of a version 4 production: the Agent is given each generated value (JSON Pointer, instruction, expected schema).
 * A declaration that cannot be run, a Recipe Reference, a server whose tools were not discovered, or fixed values the tool
 * refuses, end the Run before the Agent runs. No MCP call unless the stored schema refuses the fixed values.
 */
export async function dispatchProductionContext(
  ctx: ActionCtx,
  runId: Id<"runs">,
  mission: { instanceId: string; templateId: string; type: string; recipeSnapshot?: Snapshot | null | undefined },
  production: MissionTypeProduction,
): Promise<ProductionDispatch> {
  const fail = async (code: string, message: string): Promise<ProductionDispatch> => {
    await ctx.runMutation(internal.runs.markFailed, { runId, code, message });
    return { type: "failed" };
  };
  const recipe = mission.recipeSnapshot?.technicalRecipe;
  if (!recipe) {
    return await fail("technical_recipe_missing", "the Recipe Snapshot of this Mission has no Technical Recipe: complete the recipe, then retry");
  }
  const refusal = nativeProductionRefusal(production, mission.type);
  if (refusal) return await fail(refusal.code, refusal.message);
  const referenceProblem = recipeReferenceProblem(recipe);
  if (referenceProblem) return await fail("recipe_reference_unsupported", `The Recipe cannot be produced: ${referenceProblem}.`);
  const status = await ctx.runQuery(internal.mcp_discovery_state.productionStatusFor, { instanceId: mission.instanceId, templateId: mission.templateId });
  if (!status.usable) {
    const unready = status.servers.filter((server) => server.state !== "ready").map((server) => `${server.server}: ${server.state}`);
    return await fail("production_unavailable", `The production capability of this Agent is not usable (${unready.join(", ")}): refresh its tools, then retry`);
  }
  const target = { instanceId: mission.instanceId, templateId: mission.templateId, server: production.server, tool: production.produceTool };
  const stored = await storedToolSchema(ctx, target);
  if (stored === null) {
    return await fail("production_unavailable", `The schema of tool "${production.produceTool}" of server "${production.server}" is not known: refresh the tools of this Agent, then retry`);
  }
  const checked = await confirmedCheck(stored, (schema) => judgeFixed(schema, recipe, production.idempotency?.argument), () => rereadForRun(ctx, runId, target));
  if (checked.type !== "checked") return await fail("production_unavailable", checked.type === "unavailable" ? checked.message : "The tool schema is being read: retry.");
  const { verdict } = checked;
  if (!verdict.ok) {
    if (verdict.kind === "error") return await fail("production_unavailable", verdict.message);
    await failIncompatible(ctx, runId, production.produceTool, verdict.issues, "Nothing was submitted.");
    return { type: "failed" };
  }
  // For each generated value: where it is, what is asked, and the schema it is expected to satisfy.
  const requests = generateMarkers(recipe).map((marker) => ({
    pointer: marker.pointer,
    prompt: String(marker.value.prompt),
    expectedSchema: expectedSchemaAt(checked.schema.input, recipe, marker.pointer),
  }));
  return { type: "ready", section: renderNativeProductionSection(requests) };
}

/**
 * Submission of a version 4 production: the generated values are resolved into the Recipe (single pass), the complete
 * arguments are checked against the stored Effective Tool Schema, then persisted and submitted. A refusal that may come
 * from the schema, ours or the service's, is judged on a schema read again, at most once per Run (ADR-110).
 */
export async function submitProduction(
  ctx: ActionCtx,
  run: ReconcileRun,
  runId: Id<"runs">,
  decision: Extract<ReconcileDecision, { type: "submitProduction" }>,
  state: { parent: RunParent; retryableFailureCount: number },
): Promise<void> {
  const fail = async (code: string, message: string) => {
    await ctx.runMutation(internal.runs.markFailed, { runId, code, message });
  };
  const { production } = decision;
  const template = await getTemplateRegistry(ctx).resolve(run.instanceId, run.templateId, runTemplateVersion(run));
  if (!template) throw new Error(`Template not found: ${run.templateId}`);
  const versionRefusal = productionVersionRefusal(template.manifest);
  if (versionRefusal) return await fail(versionRefusal.code, versionRefusal.message);
  const inputs = await ctx.runQuery(internal.mission_dispatcher.loadProductionInputs, { runId });
  const recipe = inputs?.recipeSnapshot?.technicalRecipe;
  if (!recipe) return await fail("technical_recipe_missing", "the Recipe Snapshot of this Mission has no Technical Recipe: complete the recipe, then retry");
  const refusal = nativeProductionRefusal(production, run.missionType);
  if (refusal) return await fail(refusal.code, refusal.message);
  const referenceProblem = recipeReferenceProblem(recipe);
  if (referenceProblem) return await fail("recipe_reference_unsupported", `The Recipe cannot be produced: ${referenceProblem}.`);

  const target = { instanceId: run.instanceId, templateId: run.templateId, server: production.server, tool: production.produceTool };
  let effective = await storedToolSchema(ctx, target);
  if (effective === null) {
    return await fail("production_unavailable", `The schema of tool "${production.produceTool}" of server "${production.server}" is not known: refresh the tools of this Agent, then retry`);
  }
  const generated = generateMarkers(recipe).map((marker) => marker.pointer);

  /** Whether the arguments may go on; when not, the Run has been settled (or is left to the tick that reads the schema). */
  const passes = async (check: (schema: StoredToolSchema) => SchemaVerdict): Promise<boolean> => {
    const checked = await confirmedCheck(effective!, check, () => rereadForRun(ctx, runId, target));
    if (checked.type === "busy") return false;
    if (checked.type === "unavailable") {
      await fail("production_unavailable", checked.message);
      return false;
    }
    effective = checked.schema;
    const { verdict } = checked;
    if (verdict.ok) return true;
    if (verdict.kind === "error") await fail("production_unavailable", verdict.message);
    else if (verdict.kind === "fixed") await failIncompatible(ctx, runId, production.produceTool, verdict.issues, "Nothing was submitted.");
    else if (verdict.kind === "key") await fail(PRODUCTION_CONTRACT_ERROR, `${keyRefused(production, verdict.issues)} Nothing was submitted.`);
    else if (stored) await fail("production_content_invalid", `The arguments stored for this Run no longer satisfy the schema of "${production.produceTool}": ${listIssues(verdict.issues)}. Retry the Mission to start a new Run.`);
    else await writeAgain(ctx, runId, verdict.issues, state);
    return false;
  };

  const declaredIdempotency = production.idempotency;
  const idempotent = declaredIdempotency !== undefined;
  const stored = await ctx.runQuery(internal.runs_native_production.nativeProductionState, { runId });
  let key: string | undefined;
  let args: Record<string, unknown>;
  const wholeCheck = (schema: StoredToolSchema) => judgeArguments(schema, args, generated, declaredIdempotency?.argument);
  if (stored) {
    key = stored.idempotencyKey;
    args = stored.arguments;
    if (!(await passes(wholeCheck))) return;
  } else {
    key = declaredIdempotency ? productionAttemptKey(run._id, 1) : undefined;
    const keyed = (values: Record<string, unknown>) =>
      declaredIdempotency && key !== undefined ? withIdempotencyKey(values, declaredIdempotency.argument, key) : structuredClone(values);

    // The fixed part first, the generated values not being known yet: an error there is the Recipe's, the Agent cannot fix it.
    if (!(await passes((schema) => judgeFixed(schema, keyed(recipe), declaredIdempotency?.argument)))) return;
    // Then the generated values, resolved in a single pass, then the complete arguments.
    const resolved = resolveGeneratedValues(recipe, decision.content);
    if (!resolved.ok) {
      return await applyProductionDecision(ctx, runId, decideGeneratedValuesRetry(
        "The generated values you wrote cannot be used. Write the `content` of your RunResult again: a flat map with one entry per generated JSON Pointer, and no other key.",
        resolved.problems, state,
      ), state);
    }
    args = keyed(resolved.arguments);
    if (!(await passes(wholeCheck))) return;
  }

  // The exact arguments, the key and the fingerprint are persisted before any call.
  const persisted = await ctx.runMutation(internal.runs_native_production.storeNativeProduction, {
    runId, arguments: args, ...(key === undefined ? {} : { idempotencyKey: key }), fingerprint: effective.fingerprint,
  });
  args = persisted.arguments;
  // One submitter at a time: an overlapping tick leaves the submission to the holder of the lease.
  const claim = await ctx.runMutation(internal.runs.claimProductionSubmission, { runId });
  if (!claim.claimed) return;

  const apiKey = await loadProjectAgentApiKey(ctx, run.instanceId, run.templateId);
  const endpoint = productionEndpoint(ctx, template, { instanceId: run.instanceId, templateId: run.templateId }, production.server, apiKey, { deadline: claim.claimedAt + 110_000, tasks: production.async!.poll === undefined, ...(effective.executionJson ? { contract: { tool: production.produceTool, executionJson: effective.executionJson } } : {}) });
  const sending = await ctx.runMutation(internal.runs_native_production.markNativeSubmissionSending, { runId, claimedAt: claim.claimedAt, idempotent });
  if (sending === "lost") return;
  if (sending === "unknown") {
    return await fail("submission_unknown", "An earlier submission of this production was sent and its outcome is not known, and this production declares no idempotency: it is not submitted again automatically. Check the production service, then retry the Mission to start a new Run.");
  }
  let answer: McpToolResult;
  try {
    answer = await endpoint.call(production.produceTool, args);
  } catch (err) {
    if (mayComeFromSchema(err)) {
      // The stored schema may be stale: what the service refused is judged on a fresh one.
      const answered = errorMessage(err);
      const reread = await rereadForRun(ctx, runId, target);
      if (reread.type === "unavailable") return await fail("production_unavailable", `${reread.message}\nThe refusal of the service: ${answered}`);
      const verdict = reread.type === "fresh" ? wholeCheck(reread.schema) : undefined;
      if (verdict && !verdict.ok && verdict.kind === "fixed") {
        return await failIncompatible(ctx, runId, production.produceTool, verdict.issues, `The production service refused the arguments: ${answered}\n`);
      }
      if (verdict && !verdict.ok && verdict.kind === "key") return await fail(PRODUCTION_CONTRACT_ERROR, `${keyRefused(production, verdict.issues)}\nThe refusal of the service: ${answered}`);
      // Only a certain refusal lets the Agent write again: after a plain error, paid work may have started.
      if (verdict && !verdict.ok && verdict.kind === "generated" && isArgumentsRefusal(err)) return await writeAgain(ctx, runId, verdict.issues, state);
    }
    return await handleProductionSubmitFailure(ctx, runId, claim, err, state, { idempotent, generated });
  } finally {
    await endpoint.close();
  }
  const jobId = startedJobId(answer, production.async!);
  if (jobId === undefined) {
    const answered = answer.report === undefined ? "" : `\n${answer.report}`;
    const missing = production.async!.poll === undefined ? "no task" : `no job id at ${production.async!.jobId}`;
    return await fail("production_failed", `The production service accepted "${production.produceTool}" but its answer holds ${missing}${answered}`);
  }
  const peer = endpoint.peer();

  await ctx.runMutation(internal.runs.markAwaitingJob, {
    runId,
    ...(peer === undefined ? {} : { mcpPeer: peer }),
    job: {
      serverName: production.server,
      jobId,
      summary: decision.summary,
      reviewQuestions: [],
      jobType: production.produceTool,
      missionType: run.missionType,
      ...(decision.publishableDraft !== undefined ? { publishableDraft: decision.publishableDraft } : {}),
    },
  });
}
