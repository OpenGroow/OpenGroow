import { isTemplateVersionRunnable, publishDeclarationFor, type AgentManifest, type AgentTemplate, type MissionType } from "@opengroow/agent-templates";
import { missingRequiredFields, validateMissionPayload } from "@opengroow/agent-templates/mission-payload";
import type { StartFix } from "@opengroow/protocol/marketing-loop";
import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { buildProductionPayload } from "./production_payload.js";
import { isRecipeTarget } from "./production_recipe_rules.js";
import { getTemplateRegistry } from "./template_registry.js";

// Producible content (PRD marketing-loop-v1 §4, issue #356): whether a Mission type can be produced by what
// OpenGroow already has. The brief, the Recipe and the Source come with each Planned Content (content_plans checks
// them); a required payload key must be filled by the production payload, nothing being mapped by guesswork.

type Agent = Pick<Doc<"projectAgents">, "status" | "hiddenMissionTypes">;

/** What the production payload holds beyond the Mission type's defaults. */
type ProductionContent = Parameters<typeof buildProductionPayload>[1];

/** Why a Mission type cannot be produced, and where the user fixes it. */
export type ProducibilityProblem = { message: string; fix: Extract<StartFix, "agent" | "template_update"> };

/** The rule of the creation form: a required value is missing, or one the field does not accept. */
function payloadReason(missionType: MissionType, content: ProductionContent): string | null {
  const payload = buildProductionPayload(missionType, content);
  const missing = missingRequiredFields(missionType.fields, payload);
  if (missing.length > 0) return `nothing fills the required ${missing.length === 1 ? "field" : "fields"} ${missing.map((key) => `"${key}"`).join(", ")}`;
  const invalid = validateMissionPayload({ missionTypes: [missionType], type: missionType.type, payload });
  return invalid === null ? null : `the field ${invalid.replace(/\.$/, "")}`;
}

function reasonOf(agent: Agent | null, manifest: AgentManifest | undefined, missionType: string, content: ProductionContent): [ProducibilityProblem["fix"], string] | null {
  if (!agent || agent.status !== "active") return ["agent", "no active Agent offers it"];
  if (agent.hiddenMissionTypes?.includes(missionType)) return ["agent", "it is hidden on its Agent"];
  const declared = manifest?.missionTypes?.find((entry) => entry.type === missionType);
  if (!manifest || !declared) return ["template_update", "its Template does not declare it"];
  if (!isTemplateVersionRunnable(manifest)) return ["template_update", "its Template must be updated"];
  if (!isRecipeTarget(manifest, missionType)) return ["template_update", "it is not creative"];
  if (!publishDeclarationFor(manifest, missionType)) return ["template_update", "it declares no publishing, so it has no Content Type"];
  const reason = payloadReason(declared, content);
  return reason === null ? null : ["template_update", reason];
}

/**
 * Why the Mission type of this Agent cannot be produced, as a sentence for the user; null when it can. Planning gives
 * no `content`: Production Start may omit `publishAt`, so no required field can count on it. Production Start gives
 * the final one.
 */
export function producibilityProblem(
  agent: Agent | null,
  manifest: AgentManifest | undefined,
  missionType: string,
  content: ProductionContent = { publishTargets: [] },
): ProducibilityProblem | null {
  const reason = reasonOf(agent, manifest, missionType, content);
  return reason === null ? null : { fix: reason[0], message: `Mission type "${missionType}" cannot be produced: ${reason[1]}.` };
}

/** The same, reading the Project's Agent and its Template. */
export async function projectProducibilityProblem(
  ctx: Pick<QueryCtx, "db">,
  instanceId: string,
  templateId: string,
  missionType: string,
  /** The Template already resolved by the caller (a loop over many items resolves it once). */
  preloaded?: { template: AgentTemplate | undefined },
): Promise<ProducibilityProblem | null> {
  const agent = await ctx.db
    .query("projectAgents")
    .withIndex("by_instance_template", (q) => q.eq("instanceId", instanceId).eq("templateId", templateId))
    .unique();
  const template = preloaded ? preloaded.template : await getTemplateRegistry(ctx as QueryCtx).resolve(instanceId, templateId);
  return producibilityProblem(agent, template?.manifest, missionType);
}
