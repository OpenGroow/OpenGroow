"use node";

import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import type { Id } from "../_generated/dataModel.js";
import type { AgentTemplate, MissionTypeProduction } from "@opengroow/agent-templates";
import type { ReconcileDecision } from "./reconciliation.js";
import type { ReconcileRun } from "./reconcile_apply_node.js";
import type { RunParent } from "../run_parent.js";
import { resolveTemplateMcpEndpoint } from "../mcp_endpoint.js";
import { loadProjectAgentApiKey } from "./awaiting_job.js";
import { checkRecipeAgainstSchema } from "../recipe_schema_check_node.js";
import { productionAttemptKey } from "./production_poll_node.js";
import { callNativeProductionTool } from "./production_node.js";
import { handleProductionSubmitFailure } from "./production_submit_failure_node.js";
import { buildNativeArguments, decideNativeSubmitFailure, jobIdOf, renderNativeProductionSection } from "./native_production.js";
import type { ProductionDispatch } from "./production_run_node.js";

// The native production pipeline of the dispatcher (ADR-094, #283): a Mission of a version 4 Mission type. The Agent writes
// the text part of the Publishable only; OpenGroow builds the complete native arguments from the Technical Recipe, validates
// them, stores them, then submits them once through the claim/lease of the production Run.

type Snapshot = { technicalRecipe?: Record<string, unknown>; fingerprint?: string };

/** Why this declaration cannot be run, or undefined. Checked before the Agent runs and again before a submission. */
export function nativeProductionRefusal(production: MissionTypeProduction, missionType: string): { code: string; message: string } | undefined {
  const kind = production.artifactOutputs?.[0]?.kind;
  if (kind !== "video") {
    return {
      code: "output_kind_unsupported",
      message: kind === undefined
        ? `Mission type "${missionType}" declares no Artifact Output: it cannot be produced`
        : `Mission type "${missionType}" produces an Artifact Output of kind "${kind}": only "video" can be produced for now. Nothing was submitted.`,
    };
  }
  if (production.async === undefined) {
    return { code: "production_unavailable", message: `Mission type "${missionType}" declares no asynchronous lifecycle (async.jobId): only job-based productions can be run for now. Nothing was submitted.` };
  }
  return undefined;
}

/**
 * Dispatch of a version 4 production: no MCP call and no Content Schema, the Agent has no generated value to write. A
 * declaration that cannot be run, or a server whose tools were not discovered, ends the Run before the Agent runs.
 */
export async function dispatchNativeProduction(
  ctx: ActionCtx,
  runId: Id<"runs">,
  mission: { instanceId: string; templateId: string; type: string; recipeSnapshot?: Snapshot | null | undefined },
  production: MissionTypeProduction,
): Promise<ProductionDispatch> {
  const fail = async (code: string, message: string): Promise<ProductionDispatch> => {
    await ctx.runMutation(internal.runs.markFailed, { runId, code, message });
    return { type: "failed" };
  };
  if (!mission.recipeSnapshot?.technicalRecipe) {
    return await fail("technical_recipe_missing", "the Recipe Snapshot of this Mission has no Technical Recipe: complete the recipe, then retry");
  }
  const refusal = nativeProductionRefusal(production, mission.type);
  if (refusal) return await fail(refusal.code, refusal.message);
  const status = await ctx.runQuery(internal.mcp_discovery_state.productionStatusFor, { instanceId: mission.instanceId, templateId: mission.templateId });
  if (!status.usable) {
    const unready = status.servers.filter((server) => server.state !== "ready").map((server) => `${server.server}: ${server.state}`);
    return await fail("production_unavailable", `The production capability of this Agent is not usable (${unready.join(", ")}): refresh its tools, then retry`);
  }
  return { type: "ready", section: renderNativeProductionSection() };
}

/**
 * Submit a native production, happy path: build the complete arguments (the idempotency key injected), validate them against
 * the current Effective Tool Schema without modifying them, store them on the Run, then run the optional `validateTool` and
 * send the production, once, under the lease. The job id is read at the declared pointer and persisted by `markAwaitingJob`.
 */
export async function submitNativeProduction(
  ctx: ActionCtx,
  run: ReconcileRun,
  runId: Id<"runs">,
  decision: Extract<ReconcileDecision, { type: "submitProduction" }>,
  snapshot: Snapshot,
  template: AgentTemplate,
  state: { parent: RunParent; retryableFailureCount: number },
): Promise<void> {
  const { production } = decision;
  const fail = async (code: string, message: string) => {
    await ctx.runMutation(internal.runs.markFailed, { runId, code, message });
  };
  const refusal = nativeProductionRefusal(production, run.missionType);
  if (refusal) return await fail(refusal.code, refusal.message);
  const declaredIdempotency = production.idempotency;
  const idempotent = declaredIdempotency !== undefined;

  const schemaJson = await ctx.runQuery(internal.mcp_tool_schemas.effectiveToolSchemaJson, {
    instanceId: run.instanceId, templateId: run.templateId, server: production.server, tool: production.produceTool,
  });
  if (schemaJson === null) {
    return await fail("production_unavailable", `The schema of tool "${production.produceTool}" of server "${production.server}" is not known: refresh the tools of this Agent, then retry`);
  }
  const effective = JSON.parse(schemaJson) as { input: unknown; fingerprint: string };

  // Arguments stored by an earlier attempt win: a retry sends exactly the same arguments and key.
  const stored = await ctx.runQuery(internal.runs_native_production.nativeProductionState, { runId });
  let args: Record<string, unknown>;
  let key: string | undefined;
  if (stored) {
    args = stored.arguments;
    key = stored.idempotencyKey;
  } else {
    key = idempotent ? productionAttemptKey(runId, 1) : undefined;
    const built = buildNativeArguments(snapshot.technicalRecipe!, declaredIdempotency && key !== undefined ? { argument: declaredIdempotency.argument, key } : undefined);
    if (!built.ok) return await fail("recipe_invalid", `The Recipe cannot be submitted: ${built.problem}. Fix the Recipe, then retry.`);
    args = built.arguments;
  }

  // Validation never modifies the arguments, and nothing reaches the production tool without passing it.
  const check = checkRecipeAgainstSchema(effective.input, args);
  if (!check.ok) {
    if (check.kind === "error") return await fail("production_unavailable", check.message);
    const listed = check.issues.map((issue) => `${issue.path} ${issue.problem}`).join("; ");
    const pinned = stored?.fingerprint ?? snapshot.fingerprint;
    if (pinned !== undefined && pinned !== effective.fingerprint) {
      return await fail("contract_changed", `The tool schema of "${production.produceTool}" changed since this Mission was created and the arguments no longer satisfy it: ${listed}. Nothing was submitted. Update the Recipe, then retry.`);
    }
    return await fail("recipe_invalid", `The arguments of the Recipe do not satisfy the schema of "${production.produceTool}": ${listed}. Fix the Recipe, then retry.`);
  }

  // The exact arguments, the key and the fingerprint are persisted before any call. A changed fingerprint whose
  // revalidation passed is recorded on the Run.
  const persisted = await ctx.runMutation(internal.runs_native_production.storeNativeProduction, {
    runId, arguments: args, ...(key === undefined ? {} : { idempotencyKey: key }), fingerprint: effective.fingerprint,
  });
  args = persisted.arguments;
  // One submitter at a time: an overlapping tick leaves the submission to the holder of the lease.
  const claim = await ctx.runMutation(internal.runs.claimProductionSubmission, { runId });
  if (!claim.claimed) return;

  const apiKey = await loadProjectAgentApiKey(ctx, run.instanceId, run.templateId);
  const endpoint = resolveTemplateMcpEndpoint(template, production.server, apiKey);
  // `validateTool` has no side effect: a lost answer is simply asked again, whatever the idempotency of the production.
  const decideValidation = (err: unknown, attempt: { submitAttempts: number; retryableFailureCount: number }) => decideNativeSubmitFailure(err, attempt, { idempotent: true });
  if (production.validateTool !== undefined) {
    try {
      const answer = await callNativeProductionTool(endpoint, production.validateTool, args);
      if ((answer.structuredContent as { valid?: unknown } | null)?.valid === false) {
        return await fail("recipe_invalid", `The production service judged the arguments of the Recipe invalid (${production.validateTool}). Fix the Recipe, then retry.`);
      }
    } catch (err) {
      return await handleProductionSubmitFailure(ctx, runId, claim.claimedAt, err, state, decideValidation);
    }
  }

  const sending = await ctx.runMutation(internal.runs_native_production.markNativeSubmissionSending, { runId, claimedAt: claim.claimedAt, idempotent });
  if (sending === "lost") return;
  if (sending === "unknown") {
    return await fail("submission_unknown", "An earlier submission of this production was sent and its outcome is not known, and this production declares no idempotency: it is not submitted again automatically. Check the production service, then retry the Mission to start a new Run.");
  }
  let jobId: string | undefined;
  try {
    jobId = jobIdOf(await callNativeProductionTool(endpoint, production.produceTool, args), production.async!.jobId);
  } catch (err) {
    return await handleProductionSubmitFailure(ctx, runId, claim.claimedAt, err, state, (e, attempt) => decideNativeSubmitFailure(e, attempt, { idempotent }));
  }
  if (jobId === undefined) {
    return await fail("production_failed", `The production service accepted "${production.produceTool}" but its answer holds no job id at ${production.async!.jobId}`);
  }

  await ctx.runMutation(internal.runs.markAwaitingJob, {
    runId,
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
