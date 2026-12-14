import { v } from "convex/values";
import { action, internalAction, type ActionCtx } from "./_generated/server.js";
import { internal } from "./_generated/api.js";
import { getTemplateRegistry } from "./template_registry.js";
import type { ToolSchemaTarget } from "./mcp_tool_schemas.js";
import { errorMessage } from "./mission_dispatcher/error_message.js";
import { discoverServers, readyTools, toServerState, type DiscoveryFailure, type ServerOutcome } from "./template_tool_discovery.js";

// Refreshing the native tool schema cache of an Agent (ADR-094, #275). Discovery runs again on activation, on a Template
// update and on demand. Scope: one Agent (instance + Template), the unit that owns the Template, whose cache rows are
// keyed that way and whose apiKey the server may need. These are actions: no mutation calls an MCP. A failed refresh
// writes nothing, so the previous cache stays; an unchanged one writes nothing either (see `storeNativeTools`).

export type RefreshOutcome =
  | { status: "ok"; /** Tools written or dropped; empty when nothing changed. */ changed: string[] }
  | { status: "error"; code: DiscoveryFailure["code"] | "credentials_required" | "credentials_rejected" | "refresh_failed"; retryable: boolean; message: string };

const target = { instanceId: v.string(), templateId: v.string() };

/** Asks the Agent's production servers (`only` narrows to some) with the installed Template's overrides applied. */
async function discoverForAgent(ctx: ActionCtx, args: { instanceId: string; templateId: string }, only?: ReadonlySet<string>): Promise<ServerOutcome[]> {
  const template = await getTemplateRegistry(ctx).resolve(args.instanceId, args.templateId);
  if (!template) throw new Error(`Template not found: ${args.templateId}`);
  const snapshot = await ctx.runQuery(internal.project_templates.resolveSnapshot, { projectId: args.instanceId, templateId: args.templateId });
  const agent = await ctx.runQuery(internal.project_agents.getByInstanceAndTemplate, args);
  const apiKey = typeof agent?.config?.apiKey === "string" && agent.config.apiKey !== "" ? agent.config.apiKey : undefined;
  return await discoverServers(template.manifest, snapshot?.files ?? [], { apiKey, ...(only ? { only } : {}) });
}

/** Discovers the tools of the Agent's production servers again and records what changed. Never throws on a discovery failure. */
export async function refreshAgentTools(ctx: ActionCtx, args: { instanceId: string; templateId: string }): Promise<RefreshOutcome> {
  try {
    const outcomes = await discoverForAgent(ctx, args);
    // Every server asked gets its state; the tools of those that answered replace the cache, the others keep what they had.
    const changed = outcomes.length === 0 ? [] : await ctx.runMutation(internal.mcp_tool_schemas.recordDiscovery, { ...args, discovered: readyTools(outcomes), states: outcomes.map(toServerState) });
    const failed = outcomes.find((outcome) => outcome.state !== "ready");
    if (failed) {
      const code = failed.state === "credentials_required" || failed.state === "credentials_rejected" ? failed.state : failed.state === "tool_missing" ? "mcp_tool_missing" : "mcp_discovery_failed";
      return { status: "error", code, retryable: failed.retryable ?? false, message: failed.message ?? "" };
    }
    return { status: "ok", changed };
  } catch (error) {
    return { status: "error", code: "refresh_failed", retryable: false, message: error instanceof Error ? error.message : "Unknown error" };
  }
}

/**
 * Reads the schema of one production tool again (ADR-110), for a refusal that may come from the stored one. The answer
 * replaces the cache, Schema Overrides applied. When it cannot be read nothing is written: the stored schema and the
 * server's state stay as they were.
 */
export async function rereadToolSchema(
  ctx: ActionCtx,
  target: ToolSchemaTarget,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const { server, tool, ...agent } = target;
  const unreadable = (reason: string) => ({ ok: false as const, message: `The production service is unavailable: the schema of tool "${tool}" of server "${server}" could not be read. ${reason}`.trim() });
  try {
    const outcomes = await discoverForAgent(ctx, agent, new Set([server]));
    const outcome = outcomes[0];
    if (outcome?.state !== "ready") return unreadable(outcome?.message ?? "The installed Template declares no such server.");
    if (!outcome.tools?.some((candidate) => candidate.name === tool)) return unreadable("The server no longer exposes this tool.");
    await ctx.runMutation(internal.mcp_tool_schemas.recordDiscovery, { ...agent, discovered: readyTools(outcomes), states: outcomes.map(toServerState) });
    return { ok: true };
  } catch (error) {
    return unreadable(errorMessage(error));
  }
}

/** For the activation and update hooks: the outcome is only logged, a stale cache must not fail an activation or an update. */
export const refreshTemplateTools = internalAction({
  args: target,
  handler: async (ctx, args): Promise<RefreshOutcome> => {
    const outcome = await refreshAgentTools(ctx, args);
    if (outcome.status === "error") console.warn(`Tool schema refresh failed for ${args.templateId}: ${outcome.message}`);
    return outcome;
  },
});

/** The manual refresh, per Agent: the owner of the Project asks for it, and the dashboard shows the outcome. */
export const refreshProductionTools = action({
  args: target,
  handler: async (ctx, args): Promise<RefreshOutcome> => {
    await ctx.runQuery(internal.recipe_save.authorize, { instanceId: args.instanceId });
    return await refreshAgentTools(ctx, args);
  },
});
