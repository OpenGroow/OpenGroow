import type { SourceDeclaration, SourcePlatformDeclaration } from "@opengroow/agent-templates";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel.js";
import { mutation, type MutationCtx } from "./_generated/server.js";
import { assertNewRunAllowed } from "./template_runnable.js";
import { ownerIdFor } from "./instance_ownership.js";
import { getTemplateRegistry } from "./template_registry.js";
import { capturedPostOf, isHttpsOn } from "./source_platform.js";
import { originKeyOf } from "./source_origin.js";
import { SOURCE_TEMPLATE_ID } from "./source_agent.js";
import { sharedSourcesOf } from "./source_enrichment.js";
import { insertSource } from "./sources.js";
import { runInFlight } from "./recipe_generation_shared.js";

type Target = {
  agent: Doc<"projectAgents"> | null;
  declaration: SourceDeclaration;
  platform: SourcePlatformDeclaration;
  templateId: string;
  /** A type of the Source Agent: no producing Agent takes the Source (ADR-095). */
  shared?: boolean;
};

/** Resolve a URL only when a Source type declared in the Project recognizes it as a publication. */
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
  const recognizes = (platform: SourcePlatformDeclaration | undefined): platform is SourcePlatformDeclaration =>
    !!platform && isHttpsOn(url.href, platform.pageHosts) && !!capturedPostOf(platform, hostAndPath);
  const registry = getTemplateRegistry(ctx);
  const agents = await ctx.db.query("projectAgents").withIndex("by_instance_template", (q) => q.eq("instanceId", instanceId)).take(100);
  let matchingInactive: Target | undefined;
  for (const agent of agents) {
    // The Source Agent declares the shared types but analyses nothing.
    if (agent.templateId === SOURCE_TEMPLATE_ID) continue;
    const template = await registry.resolve(instanceId, agent.templateId);
    for (const declaration of template?.manifest.sources ?? []) {
      const platform = declaration.platform;
      if (!recognizes(platform)) continue;
      const target = { agent: agent.status === "active" && agent.workspaceKey ? agent : null, declaration, platform, templateId: agent.templateId };
      if (target.agent) return target;
      matchingInactive ??= target;
    }
  }
  const shared = await sharedSourcesOf(ctx, instanceId);
  for (const declaration of shared) {
    const platform = declaration.platform;
    if (recognizes(platform)) return { agent: null, declaration, platform, templateId: SOURCE_TEMPLATE_ID, shared: true };
  }
  if (matchingInactive) return matchingInactive;
  const outdated = shared.some((declaration) => declaration.platform)
    ? ""
    : " The Source Agent of this Project declares no publication type. Update the Source Agent in this Project's Templates.";
  throw new Error(`This URL is not a supported publication URL declared in this Project.${outdated}`);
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
    if (target.shared) {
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
      return { sourceId, duplicate: false };
    }
    if (!target.agent) {
      const sourceId = await ctx.db.insert("sources", {
        instanceId: args.instanceId,
        ownerId,
        templateId: target.templateId,
        sourceId: target.declaration.type,
        label: target.declaration.label,
        family: target.declaration.family,
        status: "failed",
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
