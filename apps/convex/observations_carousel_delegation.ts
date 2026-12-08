import { v } from "convex/values";
import { internalQuery } from "./_generated/server.js";
import type { CarouselPlanningSourceInfo } from "./mission_dispatcher/context_providers.js";
import { declaredPlatformOf, originKeyPrefixOf } from "./source_platform.js";
import { creativeFeaturesOf, deepAnalysisOf, postUrlOf, stringOf } from "./sources_social.js";

/**
 * The Source context of a production Mission: the Planned Content's Source, as inspiration (ADR-100). Whatever the
 * Source holds is rendered; a social post's platform, media type and structure come on top.
 */
export const getCarouselPlanningContext = internalQuery({
  args: { observationId: v.id("sources"), instanceId: v.string() },
  handler: async (ctx, args): Promise<CarouselPlanningSourceInfo> => {
    const source = await ctx.db.get(args.observationId);
    if (!source || source.instanceId !== args.instanceId) return null;
    // The platform is what the Source's Template declares (ADR-077).
    const declared = await declaredPlatformOf(ctx, source);
    const features = creativeFeaturesOf(source);
    const mediaType = features?.mediaType;

    return {
      label: source.label,
      url: postUrlOf(source),
      platform: declared ? originKeyPrefixOf(declared) : undefined,
      mediaType: mediaType === "carousel" || mediaType === "video" || mediaType === "image" ? mediaType : undefined,
      format: typeof features?.format === "string" ? features.format : undefined,
      mediaStructure: typeof features?.mediaStructure === "string" ? features.mediaStructure : undefined,
      creativeMechanic: stringOf(source, "creativeMechanic"),
      reproducibleElements: source.marketing.reproducibleElements,
      topicSpecificElements: source.marketing.topicSpecificElements,
      analysis: deepAnalysisOf(source),
      ...(mediaType === "carousel" ? { producesCarousel: true as const } : {}),
    };
  },
});
