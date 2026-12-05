import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel.js";
import { internalQuery, type MutationCtx } from "./_generated/server.js";
import { getTemplateRegistry } from "./template_registry.js";
import { originKeyOf } from "./source_origin.js";
import { buildManualSourceRunFile } from "./manual_source_run_file.js";
import { standaloneResultFilePath, standaloneRunFilePath } from "./source_jobs/job_files.js";
import { RUNTIME_WORKSPACE_FILE_DELETE_BATCH } from "@opengroow/protocol";
import { enqueueCommand } from "./commands.js";
import { declaredEnrichment } from "./source_enrichment.js";
import type { SourceRunResult } from "./source_jobs/source_run_result.js";
import { ingestAndDecideOutcome } from "./source_jobs/ingest_sources.js";

/** Whether this Run is the dedicated manual URL workflow. */
export const isManualSourceIntakeRun = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    return Boolean(run && "manualSourceIntake" in run && run.manualSourceIntake);
  },
});

/** Read the standalone Run inputs; the declared Source instructions and schema are pinned from the installed Template. */
export const loadDispatchInputs = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || !("manualSourceIntake" in run) || !run.manualSourceIntake) return null;
    const agent = await ctx.db.query("projectAgents")
      .withIndex("by_instance_template", (q) => q.eq("instanceId", run.instanceId).eq("templateId", run.templateId)).unique();
    if (!agent?.workspaceKey || agent.status !== "active") return null;
    const template = await getTemplateRegistry(ctx).resolve(run.instanceId, run.templateId);
    const declaration = template?.manifest.sources?.find((row) => row.type === run.manualSourceIntake!.declarationId);
    if (!declaration) return null;
    let enrichment: { sourceRef: string; jobType?: string; output?: Record<string, unknown>; error?: string } | undefined;
    if (run.resumedFromRunId) {
      const previous = await ctx.db.get(run.resumedFromRunId);
      const value = previous?.intermediateResult as { sourceRef?: string; jobType?: string; output?: Record<string, unknown>; error?: string } | undefined;
      if (value?.sourceRef) enrichment = { sourceRef: value.sourceRef, jobType: value.jobType, output: value.output, error: value.error };
    }
    return {
      run: { _id: run._id, agentName: run.agentName, sessionKey: run.sessionKey },
      workspaceKey: agent.workspaceKey,
      instanceId: run.instanceId,
      templateId: run.templateId,
      runFile: buildManualSourceRunFile({ ...run.manualSourceIntake, templateId: run.templateId, declaration, ...(enrichment ? { enrichment } : {}) }),
    };
  },
});

/** Fail the one Source tied to a failed standalone intake Run. */
export async function failManualSource(ctx: MutationCtx, run: Doc<"runs">, reason: string): Promise<void> {
  if (!("manualSourceIntake" in run) || !run.manualSourceIntake) return;
  const source = await ctx.db.get(run.manualSourceIntake.sourceId);
  if (source?.status === "processing") await ctx.db.patch(source._id, { status: "failed", ingestionError: reason });
}

/** Validate a handoff against the Source's declaration before the enrichment poller accepts it. */
export async function validateManualHandoff(ctx: MutationCtx, runId: Id<"runs">, job: { serverName: string; jobType: string; sourceRef?: string; sourcePosition?: number }): Promise<string | null> {
  const run = await ctx.db.get(runId);
  if (!run || !("manualSourceIntake" in run) || !run.manualSourceIntake) return "Manual Source Run is missing its Source pin.";
  if (job.sourcePosition !== undefined || job.sourceRef !== run.manualSourceIntake.sourceId) return "An enrichment handoff must reference the Source being processed.";
  const template = await getTemplateRegistry(ctx).resolve(run.instanceId, run.templateId);
  const source = await ctx.db.get(run.manualSourceIntake.sourceId);
  if (!source || source.status !== "processing") return "The Source is no longer processing.";
  const contract = declaredEnrichment(template, source.sourceId)[job.jobType];
  if (!contract || contract.server !== job.serverName) return `The Source does not declare enrichment "${job.jobType}" on server "${job.serverName}".`;
  return null;
}

/** Complete a manual Source after a successful Agent result; each write uses the same validator as SourceJobs. */
export async function settleManualSourceResult(ctx: MutationCtx, runId: Id<"runs">, result: SourceRunResult): Promise<{ status: "ready" | "failed"; error?: string }> {
  const run = await ctx.db.get(runId);
  if (!run || !("manualSourceIntake" in run) || !run.manualSourceIntake) return { status: "failed", error: "Manual Source Run is missing its Source pin." };
  const source = await ctx.db.get(run.manualSourceIntake.sourceId);
  if (!source) return { status: "failed", error: "The Source record no longer exists." };
  if (result.status === "failed") {
    const message = `${result.error.code}: ${result.error.message}`;
    await ctx.db.patch(source._id, { status: "failed", ingestionError: message });
    return { status: "failed", error: message };
  }
  if (result.status !== "success") return { status: "failed", error: "An enrichment handoff must complete before this Source can be finalized." };
  const template = await getTemplateRegistry(ctx).resolve(run.instanceId, run.templateId);
  const declaration = template?.manifest.sources?.find((entry) => entry.type === source.sourceId);
  if (!declaration) {
    const message = "The Source declaration is no longer available.";
    await ctx.db.patch(source._id, { status: "failed", ingestionError: message });
    return { status: "failed", error: message };
  }
  if (Object.keys(declaredEnrichment(template, source.sourceId)).length > 0) {
    const message = "This Source requires its declared asynchronous enrichment, but the Agent returned a completed result instead of handing off that job.";
    await ctx.db.patch(source._id, { status: "failed", ingestionError: message });
    return { status: "failed", error: message };
  }
  const post = result.sources[0] as Record<string, unknown> | undefined;
  if (result.sources.length !== 1 || post?.id !== source._id || post?.templateId !== run.templateId || post?.sourceId !== source.sourceId) {
    const message = "The Agent result must contain exactly the submitted Source and its pinned id.";
    await ctx.db.patch(source._id, { status: "failed", ingestionError: message });
    return { status: "failed", error: message };
  }
  const common = post.common as { origin?: unknown } | undefined;
  const platform = declaration.platform;
  const expectedKey = originKeyOf(run.manualSourceIntake.url, platform);
  const resultKey = typeof common?.origin === "string" ? originKeyOf(common.origin, platform) : undefined;
  if (!expectedKey || resultKey !== expectedKey) {
    const message = "The Source result must describe the publication URL that was submitted.";
    await ctx.db.patch(source._id, { status: "failed", ingestionError: message });
    return { status: "failed", error: message };
  }
  const { outcome } = await ingestAndDecideOutcome(ctx, run, { status: "success", summary: result.summary }, result.sources);
  if (outcome.ok) {
    await ctx.db.patch(source._id, { ingestionError: undefined });
    return { status: "ready" };
  }
  await ctx.db.patch(source._id, { status: "failed", ingestionError: outcome.error });
  return { status: "failed", error: outcome.error };
}

/** Clean up standalone execution files after a manual Source reaches a terminal state. */
export async function cleanupManualSourceFiles(ctx: MutationCtx, run: Doc<"runs">): Promise<void> {
  if (!("manualSourceIntake" in run) || !run.manualSourceIntake) return;
  const agent = await ctx.db.query("projectAgents").withIndex("by_instance_template", (q) => q.eq("instanceId", run.instanceId).eq("templateId", run.templateId)).unique();
  if (!agent?.workspaceKey) return;
  const filePaths = new Set<string>();
  let current: Doc<"runs"> | null = run;
  const visited = new Set<string>();
  while (current && !visited.has(current._id)) {
    visited.add(current._id);
    filePaths.add(standaloneRunFilePath(current._id));
    filePaths.add(standaloneResultFilePath(current._id));
    current = current.resumedFromRunId ? await ctx.db.get(current.resumedFromRunId) : null;
  }
  await enqueueCommand(ctx, {
    instanceId: run.instanceId,
    type: RUNTIME_WORKSPACE_FILE_DELETE_BATCH,
    payload: { workspaceKey: agent.workspaceKey, filePaths: [...filePaths] },
  });
}
