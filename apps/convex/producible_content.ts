import { isTemplateVersionRunnable, publishDeclarationFor, type AgentManifest } from "@opengroow/agent-templates";
import { missingRequiredFields } from "@opengroow/agent-templates/mission-payload";
import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { buildProductionPayload } from "./production_payload.js";
import { isRecipeTarget } from "./production_recipe_rules.js";
import { getTemplateRegistry } from "./template_registry.js";

// Producible content (PRD marketing-loop-v1 §4, issue #356): whether a Mission type can be produced by what
// OpenGroow already has. The brief, the Recipe and the Source come with each Planned Content (content_plans checks
// them); a required payload key must be filled by the production payload, nothing being mapped by guesswork.

type Agent = Pick<Doc<"projectAgents">, "status" | "hiddenMissionTypes">;

function reasonOf(agent: Agent | null, manifest: AgentManifest | undefined, missionType: string): string | null {
  if (!agent || agent.status !== "active") return "no active Agent offers it";
  if (agent.hiddenMissionTypes?.includes(missionType)) return "it is hidden on its Agent";
  const declared = manifest?.missionTypes?.find((entry) => entry.type === missionType);
  if (!manifest || !declared) return "its Template does not declare it";
  if (!isTemplateVersionRunnable(manifest)) return "its Template must be updated";
  if (!isRecipeTarget(manifest, missionType)) return "it is not creative";
  if (!publishDeclarationFor(manifest, missionType)) return "it declares no publishing, so it has no Content Type";
  // Without a `publishAt`: Production Start may omit it, so no required field can count on it.
  const missing = missingRequiredFields(declared.fields, buildProductionPayload(declared, { publishTargets: [] }));
  if (missing.length > 0) return `nothing fills the required ${missing.length === 1 ? "field" : "fields"} ${missing.map((key) => `"${key}"`).join(", ")}`;
  return null;
}

/** Why the Mission type of this Agent cannot be produced, as a sentence for the user; null when it can. */
export function producibilityProblem(agent: Agent | null, manifest: AgentManifest | undefined, missionType: string): string | null {
  const reason = reasonOf(agent, manifest, missionType);
  return reason === null ? null : `Mission type "${missionType}" cannot be produced: ${reason}.`;
}

/** The same, reading the Project's Agent and its Template. */
export async function projectProducibilityProblem(ctx: Pick<QueryCtx, "db">, instanceId: string, templateId: string, missionType: string): Promise<string | null> {
  const agent = await ctx.db
    .query("projectAgents")
    .withIndex("by_instance_template", (q) => q.eq("instanceId", instanceId).eq("templateId", templateId))
    .unique();
  const template = await getTemplateRegistry(ctx as QueryCtx).resolve(instanceId, templateId);
  return producibilityProblem(agent, template?.manifest, missionType);
}
