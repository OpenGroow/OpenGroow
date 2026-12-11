"use node";

import { action } from "./_generated/server.js";
import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import { enqueueInteractiveCommand, waitForRuntimeEvent } from "./runtime_commands_node.js";
import { RUNTIME_OPENCLAW_EXEC_CANCEL } from "@opengroow/protocol";
import { parseRuntimeOpenClawExecCancelPayload } from "./runtime_commands_node_parsers.js";

const RUN_CANCEL_TIMEOUT_MS = 30_000;

/**
 * Stops the live execution of an owned Job and settles its Run after the runtime acknowledges the request. The Stop is
 * reserved first (jobs.reserveCancellation), so a retry created during the round-trip is cancelled with it.
 */
export const cancelRun = action({
  args: { jobId: v.id("jobs") },
  handler: async (ctx, args): Promise<{ ok: true }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Authentication required");

    const ownerId = identity.subject ?? identity.tokenIdentifier;
    const target = await ctx.runMutation(internal.jobs.reserveCancellation, { jobId: args.jobId, ownerId });
    if (!target) throw new Error("This job is not currently running.");

    try {
      const dispatch = await enqueueInteractiveCommand(ctx, {
        instanceId: target.instanceId,
        type: RUNTIME_OPENCLAW_EXEC_CANCEL,
        payload: { sessionId: target.run.sessionKey },
      });
      if (!dispatch.accepted || !dispatch.commandId) {
        throw new Error("Failed to send the stop request to the Project runtime.");
      }
      const result = await waitForRuntimeEvent(ctx, target.instanceId, dispatch.commandId, RUN_CANCEL_TIMEOUT_MS);
      if (!result.found) throw new Error("The runtime did not confirm the stop request. You can try again.");
      const parsed = parseRuntimeOpenClawExecCancelPayload(result.type, result.payload);
      if (!parsed || !parsed.ok) throw new Error(parsed?.error ?? "The runtime could not stop this Run.");
    } catch (error) {
      await ctx.runMutation(internal.jobs.releaseCancellation, { jobId: args.jobId });
      throw error;
    }

    await ctx.runMutation(internal.jobs.finishCancellation, { jobId: args.jobId, runId: target.run._id });
    return { ok: true };
  },
});
