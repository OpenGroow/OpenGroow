import { isTemplateVersionRunnable } from "@opengroow/agent-templates";
import { readEffectiveToolSchema } from "../mcp_tool_schemas.js";
import { contentPlanningRunning, contentTypeOf } from "../planning_reads.js";
import { producibilityProblem, projectProducibilityProblem } from "../producible_content.js";
import { isRecipeTarget } from "../production_recipe_rules.js";
import { getTemplateRegistry } from "../template_registry.js";
import type { QueryCtx } from "../_generated/server.js";
import type { InternalMcpScope } from "./catalog.js";

// The Mission types the Internal MCP lists (ADR-080), only the producible ones during a Content Planning Run (#356).

export async function listMissionTypes(ctx: QueryCtx, scope: InternalMcpScope, args: Record<string, unknown>) {
  const targeted = args.templateId !== undefined || args.missionType !== undefined;
  if (targeted && (typeof args.templateId !== "string" || typeof args.missionType !== "string")) {
    throw new Error("Specify both templateId and missionType to read the production input schema.");
  }
  const agents = await ctx.db
    .query("projectAgents")
    .withIndex("by_instance_status", (q) => q.eq("instanceId", scope.instanceId).eq("status", "active"))
    .take(100);
  const registry = getTemplateRegistry(ctx);
  const planning = await contentPlanningRunning(ctx, scope.instanceId, scope.templateId);
  const types: ({ templateId: string; templateName: string; type: string; label: string; description: string; creative: boolean } & ReturnType<typeof contentTypeOf>)[] = [];
  for (const agent of agents) {
    if (targeted && args.templateId !== agent.templateId) continue;
    const template = await registry.resolve(scope.instanceId, agent.templateId);
    if (!template || !isTemplateVersionRunnable(template.manifest)) continue;
    const hidden = new Set(agent.hiddenMissionTypes ?? []);
    for (const missionType of template.manifest.missionTypes ?? []) {
      if (hidden.has(missionType.type) || (targeted && missionType.type !== args.missionType)) continue;
      if (planning && producibilityProblem(agent, template.manifest, missionType.type) !== null) continue;
      const production = missionType.production;
      const schema = targeted && production
        ? await readEffectiveToolSchema(ctx, { instanceId: scope.instanceId, templateId: agent.templateId, server: production.server, tool: production.produceTool })
        : null;
      types.push({
        templateId: agent.templateId,
        templateName: template.manifest.name,
        type: missionType.type,
        label: missionType.label,
        description: missionType.description ?? template.manifest.description,
        creative: isRecipeTarget(template.manifest, missionType.type),
        ...contentTypeOf(missionType, template.manifest.contextProviders),
        ...(targeted && production ? {
          production: { inputSchema: schema?.input ?? null, ...(production.idempotency ? { idempotencyArgument: production.idempotency.argument } : {}) },
        } : {}),
      });
    }
  }
  return types.sort((a, b) => a.templateId.localeCompare(b.templateId) || a.type.localeCompare(b.type));
}

/** The entries whose Mission type can be produced (issue #356). */
export async function producibleOnly<E extends { templateId: string; missionType: string }>(ctx: QueryCtx, instanceId: string, entries: E[]): Promise<E[]> {
  const problems = await Promise.all(entries.map((entry) => projectProducibilityProblem(ctx, instanceId, entry.templateId, entry.missionType)));
  return entries.filter((_, index) => problems[index] === null);
}
