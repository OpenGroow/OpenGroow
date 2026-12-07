import type { AgentTemplate } from "@opengroow/agent-templates";
import { ConvexError } from "convex/values";
import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { getTemplateRegistry } from "./template_registry.js";

// An Enrichment Agent is any Agent whose Template declares the `source_enrichment` Job (ADR-095): it is recognised by
// that declaration only, and a Project has at most one active.

export const SOURCE_ENRICHMENT_JOB_TYPE = "source_enrichment";

export const NO_ENRICHMENT_AGENT =
  "Activate an Enrichment Agent first: in this Project's Templates, install and activate an Agent that analyses publications.";

export function isEnrichmentTemplate(template: AgentTemplate | undefined): template is AgentTemplate {
  return template?.manifest.jobTypes?.some((job) => job.type === SOURCE_ENRICHMENT_JOB_TYPE) === true;
}

export type EnrichmentAgent = { agent: Doc<"projectAgents">; template: AgentTemplate };

/** The Project's Enrichment Agents in one of `statuses`, oldest first. */
async function enrichmentAgentsIn(ctx: QueryCtx, instanceId: string, statuses: Doc<"projectAgents">["status"][]) {
  const agents = await ctx.db.query("projectAgents").withIndex("by_instance_template", (q) => q.eq("instanceId", instanceId)).take(100);
  const found: EnrichmentAgent[] = [];
  for (const agent of agents.filter((row) => statuses.includes(row.status)).sort((a, b) => a.createdAt - b.createdAt)) {
    const template = await getTemplateRegistry(ctx).resolve(instanceId, agent.templateId);
    if (isEnrichmentTemplate(template)) found.push({ agent, template });
  }
  return found;
}

/** The Project's active Enrichment Agent, or null. */
export async function activeEnrichmentAgent(ctx: QueryCtx, instanceId: string): Promise<EnrichmentAgent | null> {
  return (await enrichmentAgentsIn(ctx, instanceId, ["active"]))[0] ?? null;
}

const RUNNING_STATUSES: Doc<"projectAgents">["status"][] = ["activating", "active"];

async function isRunning(ctx: QueryCtx, instanceId: string, templateId: string): Promise<boolean> {
  const agent = await ctx.db.query("projectAgents").withIndex("by_instance_template", (q) => q.eq("instanceId", instanceId).eq("templateId", templateId)).unique();
  return agent !== null && RUNNING_STATUSES.includes(agent.status);
}

/** Why the Agent of `templateId` cannot run beside the Project's other Agents, or null. */
async function secondEnrichmentAgentProblem(ctx: QueryCtx, instanceId: string, templateId: string): Promise<string | null> {
  if (!isEnrichmentTemplate(await getTemplateRegistry(ctx).resolve(instanceId, templateId))) return null;
  const other = (await enrichmentAgentsIn(ctx, instanceId, RUNNING_STATUSES)).find((row) => row.agent.templateId !== templateId);
  return other ? `This Project already has an active Enrichment Agent (${other.template.manifest.name}).` : null;
}

/** Why the Agent cannot be activated, or null. One already running is never refused: it stays configurable. */
export async function activationConflict(ctx: QueryCtx, instanceId: string, templateId: string): Promise<string | null> {
  if (await isRunning(ctx, instanceId, templateId)) return null;
  const problem = await secondEnrichmentAgentProblem(ctx, instanceId, templateId);
  return problem && `${problem} Deactivate it before activating another one.`;
}

/**
 * Called once a Template version became current: it may turn a running Agent into a second Enrichment Agent. Throwing
 * rolls the whole change back.
 */
export async function assertVersionKeepsOneEnrichmentAgent(ctx: QueryCtx, instanceId: string, templateId: string): Promise<void> {
  if (!(await isRunning(ctx, instanceId, templateId))) return;
  const problem = await secondEnrichmentAgentProblem(ctx, instanceId, templateId);
  if (problem) throw new ConvexError(`${problem} Deactivate it, or this Agent, before applying this version.`);
}
