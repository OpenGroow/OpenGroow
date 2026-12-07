import type { SourceDeclaration, SourcePlatformDeclaration } from "@opengroow/agent-templates";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel.js";
import { mutation, type MutationCtx } from "./_generated/server.js";
import { ownerIdFor } from "./instance_ownership.js";
import { capturedPostOf, isHttpsOn } from "./source_platform.js";
import { originKeyOf } from "./source_origin.js";
import { SOURCE_TEMPLATE_ID } from "./source_agent.js";
import { sharedSourcesOf } from "./source_enrichment.js";
import { requireEnrichmentAgent, startEnrichment } from "./source_enrichment_jobs.js";
import { insertSource } from "./sources.js";

type Target = { declaration: SourceDeclaration; platform: SourcePlatformDeclaration };

/** Resolve a URL only when a publication type of the Source Agent recognizes it (ADR-095). */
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
  const shared = await sharedSourcesOf(ctx, instanceId);
  for (const declaration of shared) {
    const platform = declaration.platform;
    if (platform && isHttpsOn(url.href, platform.pageHosts) && capturedPostOf(platform, hostAndPath)) return { declaration, platform };
  }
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

/** Add one publication as a `processing` Source and start its enrichment: no Mission, no producing Agent. */
export const submitManualUrl = mutation({
  args: { instanceId: v.string(), url: v.string() },
  handler: async (ctx, args): Promise<{ sourceId: Id<"sources">; duplicate: boolean }> => {
    const ownerId = await ownerIdFor(ctx, args.instanceId);
    const url = normalizedUrl(args.url);
    const { declaration, platform } = await targetFor(ctx, args.instanceId, url);
    const originKey = originKeyOf(url, platform);
    if (!originKey) throw new Error("The URL does not identify a publication on its declared platform.");
    const existing = await ctx.db.query("sources")
      .withIndex("by_instance_originKey", (q) => q.eq("instanceId", args.instanceId).eq("originKey", originKey))
      .first();
    if (existing) return { sourceId: existing._id, duplicate: true };

    const enricher = await requireEnrichmentAgent(ctx, args.instanceId, { sourceId: declaration.type, label: declaration.label });
    const sourceId = await insertSource(ctx, {
      instanceId: args.instanceId,
      ownerId,
      templateId: SOURCE_TEMPLATE_ID,
      sourceId: declaration.type,
      label: declaration.label,
      family: declaration.family,
      status: "processing",
      origin: url,
      capturedAt: Date.now(),
      marketing: {},
      analysis: {},
    }, platform);
    await ctx.db.patch(sourceId, { manualIntake: true });
    await startEnrichment(ctx, enricher);
    return { sourceId, duplicate: false };
  },
});
