import type { SourcePlatformDeclaration } from "@opengroow/agent-templates";
import { v } from "convex/values";
import { query } from "./_generated/server.js";
import { readOwnerId } from "./instance_ownership.js";
import { SOURCE_TEMPLATE_ID } from "./source_agent.js";
import { sharedSourcesOf } from "./source_enrichment.js";
import { getTemplateRegistry } from "./template_registry.js";

/**
 * The platform each Source type of the Instance declares (ADR-077): what the
 * dashboard shows next to a Source (its logo, and the words for its media). One
 * row per declared platform, not per Source, so a page of Sources does not carry
 * a logo each. A `shared` row is a type of the Source Agent, which applies to
 * any writer without a row of its own (ADR-095). Empty for someone who does not
 * own the Instance.
 */
export const forInstance = query({
  args: { instanceId: v.string() },
  handler: async (ctx, args) => {
    if ((await readOwnerId(ctx, args.instanceId)) === null) return [];
    const agents = await ctx.db
      .query("projectAgents")
      .withIndex("by_instance_template", (q) => q.eq("instanceId", args.instanceId))
      .collect();
    const registry = getTemplateRegistry(ctx);
    const rows: (ReturnType<typeof platformRow> & { shared?: true })[] = [];
    for (const templateId of new Set(agents.map((agent) => agent.templateId))) {
      if (templateId === SOURCE_TEMPLATE_ID) continue;
      const template = await registry.resolve(args.instanceId, templateId);
      for (const source of template?.manifest.sources ?? []) {
        if (source.platform) rows.push(platformRow(templateId, source.type, source.platform));
      }
    }
    for (const source of await sharedSourcesOf(ctx, args.instanceId)) {
      if (source.platform) rows.push({ ...platformRow(SOURCE_TEMPLATE_ID, source.type, source.platform), shared: true });
    }
    return rows;
  },
});

function platformRow(templateId: string, sourceId: string, platform: SourcePlatformDeclaration) {
  return {
    templateId,
    sourceId,
    name: platform.name,
    ...(platform.icon ? { icon: platform.icon } : {}),
    ...(platform.mediaLabels ? { mediaLabels: platform.mediaLabels } : {}),
  };
}
