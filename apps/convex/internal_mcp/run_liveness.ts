import type { QueryCtx } from "../_generated/server.js";

/**
 * The Agent's Run in progress, if any (ADR-080, ADR-087: at most one is live): the only time its token can call a
 * tool (listing the tools needs no Run). Checked on every call, never cached, because the token is long-lived.
 * Its `createdAt` is the instant the tools read as of (ADR-108, issue #428).
 */
export async function runInProgress(ctx: Pick<QueryCtx, "db">, instanceId: string, templateId: string) {
  return await ctx.db
    .query("runs")
    .withIndex("by_instance_template_status", (q) => q.eq("instanceId", instanceId).eq("templateId", templateId).eq("status", "running"))
    .first();
}

export async function hasRunInProgress(ctx: Pick<QueryCtx, "db">, instanceId: string, templateId: string): Promise<boolean> {
  return (await runInProgress(ctx, instanceId, templateId)) !== null;
}
