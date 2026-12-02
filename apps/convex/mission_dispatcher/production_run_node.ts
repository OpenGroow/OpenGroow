"use node";

import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import type { Id } from "../_generated/dataModel.js";
import type { AgentTemplate, MissionTypeProduction } from "@opengroow/agent-templates";
import type { ReconcileDecision } from "./reconciliation.js";
import type { ReconcileRun } from "./reconcile_apply_node.js";
import type { RunParent } from "../run_parent.js";
import { McpToolError, classifyMcpFailure } from "../mcp_errors.js";
import { isNativeProduction } from "../recipe_validation_reads.js";
import { MAX_RETRYABLE_JOB_FAILURES } from "./external_job_polling.js";
import { getTemplateRegistry, runTemplateVersion } from "../template_registry.js";
import { resolveTemplateMcpEndpoint } from "../mcp_endpoint.js";
import { loadProjectAgentApiKey } from "./awaiting_job.js";
import {
  MAX_PRODUCTION_SUBMIT_ATTEMPTS,
  assembleProductionManifest,
  decideProductionFailure,
  renderContentSchemaSection,
  snapshotSchemaVersion,
} from "./production.js";
import { fetchContentSchema, submitProductionManifest } from "./production_node.js";
import { handleProductionSubmitFailure } from "./production_submit_failure_node.js";
import { dispatchNativeProduction, submitNativeProduction } from "./native_production_node.js";

// The Production Manifest pipeline of the dispatcher (ADR-092): the Content Schema at dispatch, and the submission of
// the Agent's content at reconciliation. Every MCP call is here, in an action.

type Snapshot = {
  recipeId?: Id<"productionRecipes">;
  version?: number;
  schemaVersion?: string;
  technicalRecipe?: Record<string, unknown>;
};

const SCHEMA_VERSION_MISSING =
  "the Recipe Snapshot of this Mission has no readable Recipe Schema version: save the recipe again so the production service validates it, then retry";

/** What the dispatch of a production Mission got from the MCP: the `context.md` section, or the Run's fate. */
export type ProductionDispatch =
  | { type: "ready"; section: string }
  | { type: "failed" }
  // Transient failure within the budget: the Run is pending again, the Agent has not run, the next tick tries again.
  | { type: "retryLater" };

/**
 * Dispatch of a Mission type with `production`: the MCP derives the Content Schema from the Snapshot's Technical Recipe
 * and the Agent writes content against it. A failure here ends the Run before any Agent runs, except a transient one,
 * which is retried at the next tick within the bounded budget (ADR-033).
 */
export async function dispatchProductionContext(
  ctx: ActionCtx,
  runId: Id<"runs">,
  mission: { instanceId: string; templateId: string; type: string; recipeSnapshot?: Snapshot | null | undefined },
  template: AgentTemplate,
  production: MissionTypeProduction,
): Promise<ProductionDispatch> {
  // A version 4 Mission type runs on the native contract (ADR-094): no Content Schema is asked of the MCP.
  if (isNativeProduction(template.manifest)) {
    return await dispatchNativeProduction(ctx, runId, mission, production);
  }
  const snapshot = mission.recipeSnapshot;
  const fail = async (code: string, message: string): Promise<ProductionDispatch> => {
    await ctx.runMutation(internal.runs.markFailed, { runId, code, message });
    return { type: "failed" };
  };
  if (!snapshot?.technicalRecipe) {
    return await fail("technical_recipe_missing", "the Recipe Snapshot of this Mission has no Technical Recipe: complete the recipe, then retry");
  }
  if (snapshotSchemaVersion(snapshot) === undefined) return await fail("schema_version_missing", SCHEMA_VERSION_MISSING);
  const apiKey = await loadProjectAgentApiKey(ctx, mission.instanceId, mission.templateId);
  const endpoint = resolveTemplateMcpEndpoint(template, production.server, apiKey);
  try {
    return { type: "ready", section: renderContentSchemaSection(await fetchContentSchema(endpoint, snapshot.technicalRecipe)) };
  } catch (err) {
    await recordStaleOnVersionMismatch(ctx, snapshot, err);
    const transient = classifyMcpFailure(err) === "transient";
    const submitAttempts = transient
      ? await ctx.runMutation(internal.runs.recordDispatchFailure, { runId })
      : MAX_PRODUCTION_SUBMIT_ATTEMPTS;
    // No Agent has written content yet, so whatever is not transient fails the Run: a manual retry meets the same
    // refusal until the recipe is fixed.
    const decision = decideProductionFailure(err, { submitAttempts, retryableFailureCount: MAX_RETRYABLE_JOB_FAILURES });
    if (decision.type === "retrySubmit") {
      await ctx.runMutation(internal.runs.releaseToPending, { runId });
      return { type: "retryLater" };
    }
    return await fail(
      decision.type === "fail" ? decision.code : "production_failed",
      decision.type === "fail" ? decision.message : String(err),
    );
  }
}

/**
 * Submit a Production Run's content, happy path: assemble the Production Manifest from the Recipe Snapshot's Technical
 * Recipe and the Agent's content, store it on the Run, then validate and submit it keyed by the Run id. The Run parks as
 * `awaiting_job` and the existing polling takes over.
 */
export async function submitProduction(
  ctx: ActionCtx,
  run: ReconcileRun,
  runId: Id<"runs">,
  decision: Extract<ReconcileDecision, { type: "submitProduction" }>,
  state: { parent: RunParent; retryableFailureCount: number },
): Promise<void> {
  const inputs = await ctx.runQuery(internal.mission_dispatcher.loadProductionInputs, { runId });
  const snapshot = inputs?.recipeSnapshot;
  if (!snapshot?.technicalRecipe) {
    await ctx.runMutation(internal.runs.markFailed, {
      runId,
      code: "technical_recipe_missing",
      message: "the Recipe Snapshot of this Mission has no Technical Recipe: complete the recipe, then retry",
    });
    return;
  }
  const template = await getTemplateRegistry(ctx).resolve(run.instanceId, run.templateId, runTemplateVersion(run));
  if (!template) throw new Error(`Template not found: ${run.templateId}`);
  // A version 4 Mission type runs on the native contract (ADR-094, #283).
  if (isNativeProduction(template.manifest)) {
    await submitNativeProduction(ctx, run, runId, decision, snapshot, template, state);
    return;
  }
  const schemaVersion = snapshotSchemaVersion(snapshot);
  if (schemaVersion === undefined) {
    await ctx.runMutation(internal.runs.markFailed, { runId, code: "schema_version_missing", message: SCHEMA_VERSION_MISSING });
    return;
  }

  const manifest = await ctx.runMutation(internal.runs.storeProductionManifest, {
    runId,
    manifest: assembleProductionManifest({ technicalRecipe: snapshot.technicalRecipe, schemaVersion }, decision.content),
  });
  // One submitter at a time: an overlapping tick leaves the submission to the holder of the lease.
  const claim = await ctx.runMutation(internal.runs.claimProductionSubmission, { runId });
  if (!claim.claimed) return;
  const apiKey = await loadProjectAgentApiKey(ctx, run.instanceId, run.templateId);
  const endpoint = resolveTemplateMcpEndpoint(template, decision.production.server, apiKey);
  let jobId: string;
  try {
    jobId = await submitProductionManifest(endpoint, decision.production.produceTool, manifest, runId);
  } catch (err) {
    await recordStaleOnVersionMismatch(ctx, snapshot, err);
    await handleProductionSubmitFailure(ctx, runId, claim.claimedAt, err, state);
    return;
  }

  await ctx.runMutation(internal.runs.markAwaitingJob, {
    runId,
    job: {
      serverName: decision.production.server,
      jobId,
      summary: decision.summary,
      reviewQuestions: [],
      jobType: decision.production.produceTool,
      missionType: run.missionType,
      ...(decision.publishableDraft !== undefined ? { publishableDraft: decision.publishableDraft } : {}),
    },
  });
}

/**
 * A schema version mismatch makes the snapshot's Recipe Version stale (ADR-092 section 7.1): a validation record is
 * appended, never a patch of the version, and the Schedules using the recipe pause. Other failures record nothing.
 */
async function recordStaleOnVersionMismatch(ctx: ActionCtx, snapshot: Snapshot | null | undefined, err: unknown): Promise<void> {
  if (classifyMcpFailure(err) !== "schema_version_mismatch" || snapshot?.recipeId === undefined || snapshot.version === undefined) return;
  const details = err instanceof McpToolError ? err.envelope?.details : undefined;
  const reported = details?.supportedSchemaVersion ?? details?.schemaVersion;
  const supported = typeof reported === "string" && reported !== "" ? reported : (snapshot.schemaVersion ?? "unknown");
  await ctx.runMutation(internal.recipe_validation.recordStaleFromRun, {
    recipeId: snapshot.recipeId,
    version: snapshot.version,
    schemaVersion: supported,
  });
}
