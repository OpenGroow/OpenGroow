"use node";

import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import type { Id } from "../_generated/dataModel.js";
import type { MissionTypeProduction } from "@opengroow/agent-templates";
import type { ReconcileDecision } from "./reconciliation.js";
import type { ReconcileRun } from "./reconcile_apply_node.js";
import type { RunParent } from "../run_parent.js";
import { productionEndpoint } from "./production_endpoint_node.js";
import { loadProjectAgentApiKey } from "./awaiting_job.js";
import { checkRecipeAgainstSchema } from "../recipe_schema_check_node.js";
import { MISSING_PRODUCTION_FINGERPRINT, productionAttemptKey, productionVersionRefusal } from "./production.js";
import { getTemplateRegistry, runTemplateVersion } from "../template_registry.js";
import { callNativeProductionTool } from "./production_node.js";
import { applyProductionDecision, handleProductionSubmitFailure } from "./production_submit_failure_node.js";
import {
  decideGeneratedValuesRetry,
  decideValidationIssues,
  generateMarkers,
  jobIdOf,
  recipeReferenceProblem,
  renderNativeProductionSection,
  resolveGeneratedValues,
  withIdempotencyKey,
} from "./native_production.js";
import { expectedSchemaAt } from "./expected_schema.js";

type ProductionDispatch = { type: "ready"; section: string } | { type: "failed" };

type Snapshot = { technicalRecipe?: Record<string, unknown>; fingerprint?: string };

/** Why this declaration cannot be run, or undefined. Checked before the Agent runs and again before a submission. */
function nativeProductionRefusal(production: MissionTypeProduction, missionType: string): { code: string; message: string } | undefined {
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
 * Dispatch of a version 4 production: no MCP call and no Content Schema. The Agent is given each generated value (JSON
 * Pointer, instruction, expected schema). A declaration that cannot be run, a Recipe Reference, or a server whose tools were
 * not discovered, ends the Run before the Agent runs.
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
  if (!mission.recipeSnapshot?.technicalRecipe) {
    return await fail("technical_recipe_missing", "the Recipe Snapshot of this Mission has no Technical Recipe: complete the recipe, then retry");
  }
  if (!mission.recipeSnapshot.fingerprint) return await fail(MISSING_PRODUCTION_FINGERPRINT.code, MISSING_PRODUCTION_FINGERPRINT.message);
  const refusal = nativeProductionRefusal(production, mission.type);
  if (refusal) return await fail(refusal.code, refusal.message);
  const referenceProblem = recipeReferenceProblem(mission.recipeSnapshot.technicalRecipe);
  if (referenceProblem) return await fail("recipe_reference_unsupported", `The Recipe cannot be produced: ${referenceProblem}.`);
  const status = await ctx.runQuery(internal.mcp_discovery_state.productionStatusFor, { instanceId: mission.instanceId, templateId: mission.templateId });
  if (!status.usable) {
    const unready = status.servers.filter((server) => server.state !== "ready").map((server) => `${server.server}: ${server.state}`);
    return await fail("production_unavailable", `The production capability of this Agent is not usable (${unready.join(", ")}): refresh its tools, then retry`);
  }
  const schemaJson = await ctx.runQuery(internal.mcp_tool_schemas.effectiveToolSchemaJson, {
    instanceId: mission.instanceId, templateId: mission.templateId, server: production.server, tool: production.produceTool,
  });
  if (schemaJson === null) {
    return await fail("production_unavailable", `The schema of tool "${production.produceTool}" of server "${production.server}" is not known: refresh the tools of this Agent, then retry`);
  }
  const effective = JSON.parse(schemaJson) as { input: unknown };
  const recipe = mission.recipeSnapshot.technicalRecipe;
  // For each generated value: where it is, what is asked, and the schema it is expected to satisfy.
  const requests = generateMarkers(recipe).map((marker) => ({
    pointer: marker.pointer,
    prompt: String(marker.value.prompt),
    expectedSchema: expectedSchemaAt(effective.input, recipe, marker.pointer),
  }));
  return { type: "ready", section: renderNativeProductionSection(requests) };
}

/**
 * Submit a native production, happy path: build the complete arguments (the idempotency key injected), validate them against
 * the current Effective Tool Schema without modifying them, store them on the Run, then run the optional `validateTool` and
 * send the production, once, under the lease. The job id is read at the declared pointer and persisted by `markAwaitingJob`.
 */
export async function submitProduction(
  ctx: ActionCtx,
  run: ReconcileRun,
  runId: Id<"runs">,
  decision: Extract<ReconcileDecision, { type: "submitProduction" }>,
  state: { parent: RunParent; retryableFailureCount: number },
): Promise<void> {
  const { production } = decision;
  const fail = async (code: string, message: string) => {
    await ctx.runMutation(internal.runs.markFailed, { runId, code, message });
  };
  const template = await getTemplateRegistry(ctx).resolve(run.instanceId, run.templateId, runTemplateVersion(run));
  if (!template) throw new Error(`Template not found: ${run.templateId}`);
  const versionRefusal = productionVersionRefusal(template.manifest);
  if (versionRefusal) return await fail(versionRefusal.code, versionRefusal.message);
  const inputs = await ctx.runQuery(internal.mission_dispatcher.loadProductionInputs, { runId });
  const snapshot = inputs?.recipeSnapshot;
  if (!snapshot?.technicalRecipe) {
    return await fail("technical_recipe_missing", "the Recipe Snapshot of this Mission has no Technical Recipe: complete the recipe, then retry");
  }
  if (!snapshot.fingerprint) return await fail(MISSING_PRODUCTION_FINGERPRINT.code, MISSING_PRODUCTION_FINGERPRINT.message);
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
  const effective = JSON.parse(schemaJson) as { input: unknown; fingerprint: string; executionJson?: string };
  if (effective.executionJson && effective.fingerprint !== snapshot.fingerprint) {
    return await fail("contract_changed", "The OpenAPI execution contract changed since this Mission was created. Revalidate the Recipe before submitting.");
  }

  const generated = generateMarkers(snapshot.technicalRecipe).map((marker) => marker.pointer);
  /** The schema refuses something in a fixed part: the contract changed under the Mission, or the Recipe is wrong. No Agent retry. */
  const failFixed = async (issues: Array<{ path: string; problem: string }>, storedFingerprint: string | undefined) => {
    const listed = issues.map((issue) => `${issue.path} ${issue.problem}`).join("; ");
    const pinned = storedFingerprint ?? snapshot.fingerprint;
    if (pinned !== undefined && pinned !== effective.fingerprint) {
      return await fail("contract_changed", `The tool schema of "${production.produceTool}" changed since this Mission was created and the arguments no longer satisfy it: ${listed}. Nothing was submitted. Update the Recipe, then retry.`);
    }
    return await fail("recipe_invalid", `The arguments of the Recipe do not satisfy the schema of "${production.produceTool}": ${listed}. Fix the Recipe, then retry.`);
  };

  // Arguments stored by an earlier attempt win: a retry sends exactly the same arguments and key.
  const stored = await ctx.runQuery(internal.runs_native_production.nativeProductionState, { runId });
  let args: Record<string, unknown>;
  let key: string | undefined;
  if (stored) {
    if (!stored.fingerprint) return await fail(MISSING_PRODUCTION_FINGERPRINT.code, MISSING_PRODUCTION_FINGERPRINT.message);
    args = stored.arguments;
    key = stored.idempotencyKey;
    // Validation never modifies the arguments, and nothing reaches the production tool without passing it.
    const check = checkRecipeAgainstSchema(effective.input, args, { resolved: true });
    if (!check.ok) {
      if (check.kind === "error") return await fail("production_unavailable", check.message);
      return await failFixed(check.issues, stored.fingerprint);
    }
  } else {
    const referenceProblem = recipeReferenceProblem(snapshot.technicalRecipe);
    if (referenceProblem) return await fail("recipe_reference_unsupported", `The Recipe cannot be produced: ${referenceProblem}.`);
    key = idempotent ? productionAttemptKey(runId, 1) : undefined;
    const keyed = (recipe: Record<string, unknown>) =>
      declaredIdempotency && key !== undefined ? withIdempotencyKey(recipe, declaredIdempotency.argument, key) : structuredClone(recipe);

    // The fixed part first, the generated values not being known yet: an error there is the Recipe's, the Agent cannot fix it.
    const fixedCheck = checkRecipeAgainstSchema(effective.input, keyed(snapshot.technicalRecipe));
    if (!fixedCheck.ok) {
      if (fixedCheck.kind === "error") return await fail("production_unavailable", fixedCheck.message);
      return await failFixed(fixedCheck.issues, undefined);
    }
    // Then the generated values, resolved in a single pass, then the complete arguments.
    const resolved = resolveGeneratedValues(snapshot.technicalRecipe, decision.content);
    if (!resolved.ok) {
      return await applyProductionDecision(ctx, runId, decideGeneratedValuesRetry(
        "The generated values you wrote cannot be used. Write the `content` of your RunResult again: a flat map with one entry per generated JSON Pointer, and no other key.",
        resolved.problems, state,
      ), state);
    }
    args = keyed(resolved.arguments);
    if (generated.length > 0) {
      const check = checkRecipeAgainstSchema(effective.input, args, { resolved: true, generated });
      if (!check.ok) {
        if (check.kind === "error") return await fail("production_unavailable", check.message);
        // An issue in a fixed part (the stand-in check of the fixed part is lenient around unions) is the Recipe's: no Agent retry.
        if (check.attribution && check.attribution.fixed.length > 0) return await failFixed(check.attribution.fixed, undefined);
        const issues = check.attribution && check.attribution.generated.length > 0 ? check.attribution.generated : check.issues;
        return await applyProductionDecision(ctx, runId, decideGeneratedValuesRetry(
          "The arguments built from your generated values do not satisfy the schema of the production tool. Write the generated values again, fixing every issue (each path is a JSON Pointer into the arguments; a generated value sits at its own JSON Pointer).",
          issues.map((issue) => `${issue.path}: ${issue.problem}`), state,
        ), state);
      }
    }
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
  const endpoint = productionEndpoint(ctx, template, { instanceId: run.instanceId, templateId: run.templateId }, production.server, apiKey, { deadline: claim.claimedAt + 110_000, ...(effective.executionJson ? { pin: { tool: production.produceTool, fingerprint: effective.fingerprint, executionJson: effective.executionJson } } : {}) });
  // `validateTool` has no side effect: a lost answer is simply asked again, whatever the idempotency of the production.
  if (production.validateTool !== undefined) {
    try {
      const answer = await callNativeProductionTool(endpoint, production.validateTool, args);
      const verdict = answer.structuredContent as { valid?: unknown; issues?: unknown } | null;
      if (verdict?.valid === false) {
        const issues = Array.isArray(verdict.issues)
          ? verdict.issues
              .filter((issue): issue is { path: string; problem?: string } => typeof (issue as { path?: unknown } | null)?.path === "string")
              .map((issue) => ({ path: issue.path, problem: issue.problem ?? "invalid" }))
          : [];
        return await applyProductionDecision(ctx, runId, decideValidationIssues(`${production.validateTool} judged the arguments invalid`, issues, state, generated), state);
      }
    } catch (err) {
      return await handleProductionSubmitFailure(ctx, runId, claim, err, state, { idempotent: true, generated });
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
    return await handleProductionSubmitFailure(ctx, runId, claim, err, state, { idempotent, generated });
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
