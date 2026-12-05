import type { SourceDeclaration, SourcePlatformDeclaration } from "@opengroow/agent-templates";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel.js";
import { internalMutation, internalQuery, mutation, type MutationCtx } from "./_generated/server.js";
import { assertNewRunAllowed } from "./template_runnable.js";
import { ownerIdFor } from "./instance_ownership.js";
import { getTemplateRegistry } from "./template_registry.js";
import { capturedPostOf, isHttpsOn } from "./source_platform.js";
import { originKeyOf } from "./source_origin.js";
import { insertSource } from "./sources.js";
import { buildManualSourceRunFile } from "./manual_source_run_file.js";
import { standaloneResultFilePath, standaloneRunFilePath } from "./source_jobs/job_files.js";
import { RUNTIME_WORKSPACE_FILE_DELETE_BATCH } from "@opengroow/protocol";
import { enqueueCommand } from "./commands.js";
import { declaredEnrichment } from "./source_enrichment.js";
import { runInFlight } from "./recipe_generation_shared.js";
import type { SourceRunResult } from "./source_jobs/source_run_result.js";
import { ingestAndDecideOutcome } from "./source_jobs/ingest_sources.js";

type Target = {
  agent: Doc<"projectAgents"> | null;
  declaration: SourceDeclaration;
  platform: SourcePlatformDeclaration;
  templateId: string;
};

/** Resolve a URL only when one of the Project's declared Sources recognizes it as a publication. */
async function targetFor(ctx: MutationCtx, instanceId: string, rawUrl: string): Promise<Target> {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new Error("Enter a complete publication URL.");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) {
    throw new Error("Use an HTTPS publication URL without credentials, a custom port, or a fragment.");
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const hostAndPath = `${host}${url.pathname}`;
  const registry = getTemplateRegistry(ctx);
  const agents = await ctx.db.query("projectAgents").withIndex("by_instance_template", (q) => q.eq("instanceId", instanceId)).take(100);
  let matchingInactive: Target | undefined;
  for (const agent of agents) {
    const template = await registry.resolve(instanceId, agent.templateId);
    for (const declaration of template?.manifest.sources ?? []) {
      const platform = declaration.platform;
      if (!platform || !isHttpsOn(url.href, platform.pageHosts) || !capturedPostOf(platform, hostAndPath)) continue;
      const target = { agent: agent.status === "active" && agent.workspaceKey ? agent : null, declaration, platform, templateId: agent.templateId };
      if (target.agent) return target;
      matchingInactive ??= target;
    }
  }
  if (matchingInactive) return matchingInactive;
  throw new Error("This URL is not a supported publication URL declared by an Agent in this Project.");
}

function normalizedUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl.trim()).href;
  } catch {
    throw new Error("Enter a complete publication URL.");
  }
}

/** Start an independent, Mission-free Standalone Run for one declared publication. */
export const submitManualUrl = mutation({
  args: { instanceId: v.string(), url: v.string() },
  handler: async (ctx, args): Promise<{ sourceId: Id<"sources">; duplicate: boolean }> => {
    const ownerId = await ownerIdFor(ctx, args.instanceId);
    const url = normalizedUrl(args.url);
    const target = await targetFor(ctx, args.instanceId, url);
    const originKey = originKeyOf(url, target.platform);
    if (!originKey) throw new Error("The URL does not identify a publication on its declared platform.");
    const existing = await ctx.db.query("sources")
      .withIndex("by_instance_originKey", (q) => q.eq("instanceId", args.instanceId).eq("originKey", originKey))
      .first();
    if (existing) return { sourceId: existing._id, duplicate: true };

    const capturedAt = Date.now();
    if (!target.agent) {
      const sourceId = await ctx.db.insert("sources", {
        instanceId: args.instanceId,
        ownerId,
        templateId: target.templateId,
        sourceId: target.declaration.type,
        label: target.declaration.label,
        family: target.declaration.family,
        status: "processing",
        ingestionError: "This Source needs an active Agent with a connected workspace before it can be processed.",
        manualIntake: true,
        origin: url,
        originKey,
        capturedAt,
        createdAt: capturedAt,
        marketing: {},
        analysis: {},
      });
      return { sourceId, duplicate: false };
    }
    try {
      await assertNewRunAllowed(ctx, args.instanceId, target.templateId);
    } catch (error) {
      const sourceId = await insertSource(ctx, {
        instanceId: args.instanceId,
        ownerId,
        templateId: target.templateId,
        sourceId: target.declaration.type,
        label: target.declaration.label,
        family: target.declaration.family,
        status: "processing",
        origin: url,
        capturedAt,
        marketing: {},
        analysis: {},
      }, target.platform);
      await ctx.db.patch(sourceId, {
        manualIntake: true,
        status: "failed",
        ingestionError: error instanceof Error ? error.message : "The declared Agent template is not currently runnable.",
      });
      return { sourceId, duplicate: false };
    }
    if (await runInFlight(ctx, args.instanceId, target.templateId)) throw new Error("The matching Agent is busy. Try adding this Source again when its current Run finishes.");

    const sourceId = await insertSource(ctx, {
      instanceId: args.instanceId,
      ownerId,
      templateId: target.templateId,
      sourceId: target.declaration.type,
      label: target.declaration.label,
      family: target.declaration.family,
      status: "processing",
      origin: url,
      capturedAt,
      marketing: {},
      analysis: {},
    }, target.platform);
    await ctx.db.patch(sourceId, { manualIntake: true });
    const now = Date.now();
    const runId = await ctx.db.insert("runs", {
      ownerId,
      instanceId: args.instanceId,
      templateId: target.templateId,
      agentName: target.agent.openclawAgentName ?? target.templateId,
      sessionKey: "",
      status: "pending",
      createdAt: now,
      updatedAt: now,
      manualSourceIntake: { sourceId, declarationId: target.declaration.type, url, capturedAt },
    });
    await ctx.db.patch(runId, { sessionKey: `mega-run-${runId}` });
    await ctx.db.patch(sourceId, { runId });
    return { sourceId, duplicate: false };
  },
});

/** Restart a failed manual Source on its existing row with a new Standalone Run. */
export const retry = mutation({
  args: { sourceId: v.id("sources") },
  handler: async (ctx, args): Promise<void> => {
    const source = await ctx.db.get(args.sourceId);
    if (!source) throw new Error("Source not found");
    const ownerId = await ownerIdFor(ctx, source.instanceId);
    if (ownerId !== source.ownerId) throw new Error("Source not found");
    if (!source.manualIntake) throw new Error("Only a manually submitted Source can use immediate retry");
    if (source.status !== "failed") throw new Error("Only a failed manual Source can be retried");

    const agent = await ctx.db.query("projectAgents")
      .withIndex("by_instance_template", (q) => q.eq("instanceId", source.instanceId).eq("templateId", source.templateId))
      .unique();
    if (!agent || agent.status !== "active" || !agent.workspaceKey) {
      throw new Error("This Source needs an active Agent with a connected workspace before it can be retried.");
    }
    await assertNewRunAllowed(ctx, source.instanceId, source.templateId);
    if (await runInFlight(ctx, source.instanceId, source.templateId)) {
      throw new Error("The matching Agent is busy. Try again when its current Run finishes.");
    }

    const template = await getTemplateRegistry(ctx).resolve(source.instanceId, source.templateId);
    const declaration = template?.manifest.sources?.find((row) => row.type === source.sourceId);
    if (!declaration?.platform || !isHttpsOn(source.origin, declaration.platform.pageHosts)) {
      throw new Error("The declared Source platform is no longer available for this publication.");
    }
    const expectedKey = originKeyOf(source.origin, declaration.platform);
    if (!expectedKey || source.originKey !== expectedKey) {
      throw new Error("The Source no longer matches its declared publication URL.");
    }

    const now = Date.now();
    const runId = await ctx.db.insert("runs", {
      ownerId,
      instanceId: source.instanceId,
      templateId: source.templateId,
      agentName: agent.openclawAgentName ?? source.templateId,
      sessionKey: "",
      status: "pending",
      createdAt: now,
      updatedAt: now,
      manualSourceIntake: {
        sourceId: source._id,
        declarationId: declaration.type,
        url: source.origin,
        capturedAt: source.capturedAt,
      },
    });
    await ctx.db.patch(runId, { sessionKey: `mega-run-${runId}` });
    await ctx.db.patch(source._id, {
      status: "processing",
      runId,
      ingestionError: undefined,
      retryRequested: undefined,
    });
  },
});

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
