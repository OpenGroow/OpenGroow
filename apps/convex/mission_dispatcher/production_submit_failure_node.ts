"use node";

import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import type { Id } from "../_generated/dataModel.js";
import type { RunParent } from "../run_parent.js";
import { classifyMcpFailure } from "../mcp_errors.js";
import { decideProductionFailure, type ProductionFailureDecision } from "./production.js";

/**
 * A failed submission, by class of failure (ADR-092 section 5). Only invalid content runs the Agent again; a transient
 * failure leaves the Run `running` so the next tick submits the same stored arguments; everything else fails the Run.
 * `decide` is the classification: the version 3 one by default, the version 4 one for a native production (#283).
 */
export async function handleProductionSubmitFailure(
  ctx: ActionCtx,
  runId: Id<"runs">,
  claimedAt: number,
  err: unknown,
  state: { parent: RunParent; retryableFailureCount: number },
  decide: (err: unknown, state: { submitAttempts: number; retryableFailureCount: number }) => ProductionFailureDecision = decideProductionFailure,
): Promise<void> {
  let submitAttempts = 0;
  if (classifyMcpFailure(err) === "transient") {
    // Counts the failure and releases the lease. Null: this submitter's lease is gone, another tick owns the Run.
    const counted = await ctx.runMutation(internal.runs.recordProductionSubmitFailure, { runId, claimedAt });
    if (counted === null) return;
    submitAttempts = counted;
  }
  await applyProductionDecision(ctx, runId, decide(err, { submitAttempts, retryableFailureCount: state.retryableFailureCount }), state);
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
