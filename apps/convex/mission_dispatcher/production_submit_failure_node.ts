"use node";

import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import type { Id } from "../_generated/dataModel.js";
import type { RunParent } from "../run_parent.js";
import { boundedRetryDelayMs } from "./production.js";
import { McpToolError, classifyMcpFailure } from "../mcp_errors.js";
import type { ProductionFailureDecision } from "./production.js";
import { decideNativeSubmitFailure } from "./native_production.js";

/**
 * A failed submission, by class of failure. Only invalid content runs the Agent again; a transient
 * failure leaves the Run `running` so the next tick submits the same stored arguments; everything else fails the Run.
 */
export async function handleProductionSubmitFailure(
  ctx: ActionCtx,
  runId: Id<"runs">,
  claim: { claimedAt: number; submitAttempts: number },
  err: unknown,
  state: { parent: RunParent; retryableFailureCount: number },
  options: { idempotent: boolean; generated: readonly string[] },
): Promise<void> {
  const decision = decideNativeSubmitFailure(err, {
    submitAttempts: claim.submitAttempts + 1,
    retryableFailureCount: state.retryableFailureCount,
  }, options);
  if (classifyMcpFailure(err) === "transient" && decision.type !== "retryContent") {
    await ctx.runMutation(internal.runs.recordProductionSubmitFailure, {
      runId, claimedAt: claim.claimedAt,
      ...(err instanceof McpToolError && err.envelope?.retry?.afterSeconds !== undefined ? { retryNotBefore: Date.now() + boundedRetryDelayMs(err.envelope.retry.afterSeconds) } : {}),
      ...(decision.type === "fail" ? { terminalFailure: { code: decision.code, message: decision.message } } : {}),
    });
    return;
  }
  await applyProductionDecision(ctx, runId, decision, state);
}

/** Applies a decision: the Agent writes again (a fresh Run, the error in `context.md`), the same arguments are sent at the next tick, or the Run fails. */
export async function applyProductionDecision(
  ctx: ActionCtx,
  runId: Id<"runs">,
  decision: ProductionFailureDecision,
  state: { parent: RunParent },
): Promise<void> {
  switch (decision.type) {
    case "retrySubmit":
      return;
    case "retryContent":
      await ctx.runMutation(internal.runs.markResumed, { runId, intermediateResult: undefined });
      if (state.parent.kind === "mission") {
        await ctx.runMutation(internal.missions.resumeMissionAfterRetryableFailure, {
          missionId: state.parent.missionId,
          jobType: undefined,
          error: decision.error,
          details: decision.details,
        });
      }
      return;
    case "fail":
      await ctx.runMutation(internal.runs.markFailed, { runId, code: decision.code, message: decision.message });
      return;
  }
}
