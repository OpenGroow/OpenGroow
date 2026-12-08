import type { SourceDeclaration, SourcePlatformDeclaration } from "@opengroow/agent-templates";
import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel.js";
import { internalQuery, mutation, type MutationCtx } from "./_generated/server.js";
import { ownerIdFor } from "./instance_ownership.js";
import { capturedPostOf, isHttpsOn } from "./source_platform.js";
import { originKeyOf } from "./source_origin.js";
import { SOURCE_TEMPLATE_ID } from "./source_agent.js";
import { sharedSourcesOf } from "./source_enrichment.js";
import { requireEnrichmentAgent, startEnrichment } from "./source_enrichment_jobs.js";
import { insertSource } from "./sources.js";

type Target = { declaration: SourceDeclaration; platform: SourcePlatformDeclaration };

function publicationUrl(rawUrl: string): URL {
  try {
    return new URL(rawUrl.trim());
  } catch {
    throw new ConvexError("Enter a complete publication URL.");
  }
}

/** Resolve a URL only when a publication type of the Source Agent recognizes it (ADR-095). */
async function targetFor(ctx: MutationCtx, instanceId: string, url: URL): Promise<Target> {
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) {
    throw new ConvexError("Use an HTTPS publication URL without credentials, a custom port, or a fragment.");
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
  throw new ConvexError(`This URL is not a supported publication URL declared in this Project.${outdated}`);
}

/** The platforms a pasted link may belong to, for an owner of the Project. */
export const platformsFor = internalQuery({
  args: { instanceId: v.string() },
  handler: async (ctx, args): Promise<SourcePlatformDeclaration[]> => {
    await ownerIdFor(ctx, args.instanceId);
    return (await sharedSourcesOf(ctx, args.instanceId)).flatMap((s) => (s.platform ? [s.platform] : []));
  },
});

/** Add one publication as a `processing` Source and start its enrichment: no Mission, no producing Agent. */
export const submitManualUrl = mutation({
  args: { instanceId: v.string(), url: v.string() },
  handler: async (ctx, args): Promise<{ sourceId: Id<"sources">; duplicate: boolean }> => {
    const ownerId = await ownerIdFor(ctx, args.instanceId);
    const parsed = publicationUrl(args.url);
    const { declaration, platform } = await targetFor(ctx, args.instanceId, parsed);
    const url = parsed.href;
    const originKey = originKeyOf(url, platform);
    if (!originKey) throw new ConvexError("The URL does not identify a publication on its declared platform.");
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
