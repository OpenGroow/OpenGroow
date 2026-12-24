"use node";

import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import { internalAction, type ActionCtx } from "./_generated/server.js";
import type { CheckRequest } from "./feasibility_checks";
import { saidIn, startedRunOf, unchecked, verdictOf, type FeasibilityVerdict } from "./feasibility_rules";
import { callMcpTool } from "./mcp_client";
import { resolveTemplateMcpEndpoint } from "./mcp_endpoint";
import { classifyMcpFailure, McpToolError } from "./mcp_errors";
import { loadProjectAgentApiKey } from "./mission_dispatcher/awaiting_job";
import { errorMessage } from "./mission_dispatcher/error_message";
import { getTemplateRegistry } from "./template_registry";

// The calls of a Feasibility Check (ADR-111): one poll starts it if need be and reads its status, then records the
// verdict or comes back later. The deadline is a mutation of its own (feasibility_checks.expire).

const CALL_TIMEOUT_MS = 60_000;
const FIRST_POLL_MS = 5_000;
const MAX_POLL_MS = 30_000;
/** Polls made again after a transient failure in a row (timeout, network, 5xx), before the content is left unchecked. */
const MAX_RETRIES = 2;

type Check = Extract<CheckRequest, { instanceId: string }>;

/** The verdict of one poll, or null while the service is running. */
async function pollOnce(ctx: ActionCtx, check: Check, saveRunId: (runId: string) => Promise<unknown>): Promise<FeasibilityVerdict | null> {
  const template = await getTemplateRegistry(ctx).resolve(check.instanceId, check.templateId);
  if (!template) return unchecked("The Template of this content is no longer installed.");
  const apiKey = await loadProjectAgentApiKey(ctx, check.instanceId, check.templateId);
  const { mcpUrl, headers } = resolveTemplateMcpEndpoint(template, check.server, apiKey);
  const call = async (tool: string, args: Record<string, unknown>) =>
    await callMcpTool(mcpUrl, tool, args, { headers, timeoutMs: CALL_TIMEOUT_MS });

  let { runId } = check;
  if (runId === undefined) {
    const started = startedRunOf((await call(check.mcpTool, check.input)).structuredContent);
    if (!("runId" in started)) return started;
    runId = started.runId;
    await saveRunId(runId);
  }
  const { structuredContent, redacted } = await call(check.statusTool, { runId });
  // What the user reads of a failure is taken from the answer without its secrets; the payload is left as it is.
  const failed = saidIn(redacted, "error") !== undefined && (redacted as { status?: unknown }).status === "failed";
  return verdictOf(failed ? redacted : structuredContent, new Set(check.declaredKeys));
}

/** A refused call may say why in its `message`; otherwise the failure report. */
const reasonOf = (error: unknown): string => (error instanceof McpToolError ? saidIn(error.envelope, "message") : undefined) ?? errorMessage(error);

export const poll = internalAction({
  args: { planId: v.id("contentPlans"), contentId: v.id("plannedContents"), attempt: v.string(), delayMs: v.optional(v.number()), retries: v.optional(v.number()) },
  handler: async (ctx, { delayMs = FIRST_POLL_MS, retries = 0, ...ids }) => {
    const check: CheckRequest | null = await ctx.runQuery(internal.feasibility_checks.load, ids);
    if (!check) {
      await ctx.runMutation(internal.feasibility_checks.record, ids);
      return;
    }
    const pollAgain = async (failed: number) => {
      await ctx.scheduler.runAfter(delayMs, internal.feasibility_checks_node.poll, { ...ids, delayMs: Math.min(delayMs * 2, MAX_POLL_MS), retries: failed });
    };
    let verdict: FeasibilityVerdict | null;
    try {
      verdict = "problem" in check
        ? unchecked(check.problem)
        : await pollOnce(ctx, check, (runId) => ctx.runMutation(internal.feasibility_checks.setRunId, { ...ids, runId }));
      if (verdict) await ctx.runMutation(internal.feasibility_checks.record, { ...ids, verdict });
    } catch (error) {
      // Starting again is safe: the same key returns the same run.
      if (retries < MAX_RETRIES && classifyMcpFailure(error) === "transient") return await pollAgain(retries + 1);
      // Also a payload too large or too deep for Convex to store.
      await ctx.runMutation(internal.feasibility_checks.record, { ...ids, verdict: unchecked(reasonOf(error)) });
      return;
    }
    if (!verdict) await pollAgain(0);
  },
});
