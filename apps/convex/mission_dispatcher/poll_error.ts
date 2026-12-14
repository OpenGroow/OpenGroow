import type { ActionCtx } from "../_generated/server.js";
import { internal } from "../_generated/api.js";
import { boundReport, filterSecrets } from "../mcp_error_report.js";
import { errorMessage } from "./error_message.js";
import type { AwaitingJobRun } from "./awaiting_job.js";

// A poll that is to be tried again keeps what the service returned, so that a Run which ends on its time budget still says
// it (#435). `run` is updated too: the rest of the tick reads it there.

export async function keepPollError(ctx: ActionCtx, run: AwaitingJobRun, error: unknown): Promise<void> {
  run.lastPollError = boundReport(filterSecrets(errorMessage(error), []));
  await ctx.runMutation(internal.runs.setLastPollError, { runId: run._id, error: run.lastPollError });
}

/** The service answered: an earlier error no longer says why the Run is waiting. */
export async function forgetPollError(ctx: ActionCtx, run: AwaitingJobRun): Promise<void> {
  if (run.lastPollError === undefined) return;
  run.lastPollError = undefined;
  await ctx.runMutation(internal.runs.setLastPollError, { runId: run._id });
}

export const withPollError = (message: string, run: AwaitingJobRun): string =>
  run.lastPollError === undefined ? message : `${message}\nLast error of the service:\n${run.lastPollError}`;
