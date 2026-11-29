import type { ActionCtx } from "../_generated/server.js";
import type { AgentTemplate } from "@opengroow/agent-templates";
import {
  RUNTIME_MCP_SERVERS_REMOVE,
  type RuntimeMcpServersRemoveResultPayload,
} from "@opengroow/protocol";
import { productionServerNames } from "./mcp_servers.js";
import { sendAndAwait } from "./runtime_calls.js";
import {
  getByInstanceAndTemplateQuery,
  recordIsolationMutation,
} from "./shared_refs.js";

export type IsolationResult = { ok: true } | { ok: false; errorMessage: string };

/**
 * Resynchronises an active Agent with the isolation rule (ADR-092): a server a
 * `production` names is not exposed to the Agent, so a key it still records
 * for one is removed from the runtime (`removeMcpServers` deletes the whole
 * entry, header included). The runtime's MCP servers are one list for the
 * Project, so the entry is removed even when another active Agent records the
 * same key (the reference-count rule of deactivation protects ordinary keys,
 * not a server a `production` names). The Agent's recorded keys change only
 * once the removal is confirmed; a failure keeps the key (production Runs stay
 * refused) and is stored for the owner.
 */
export async function resyncMcpIsolation(
  ctx: ActionCtx,
  instanceId: string,
  templateId: string,
  template: AgentTemplate,
): Promise<IsolationResult> {
  const agent = await ctx.runQuery(getByInstanceAndTemplateQuery, { instanceId, templateId });
  if (agent?.status !== "active") return { ok: true };

  const production = productionServerNames(template);
  const stale = agent.mcpServerKeys.filter((key) => production.has(key));
  if (stale.length === 0) {
    if (agent.isolationError !== undefined) {
      await ctx.runMutation(recordIsolationMutation, { instanceId, templateId, mcpServerKeys: agent.mcpServerKeys });
    }
    return { ok: true };
  }

  // Unlike an ordinary key at deactivation, no reference count applies: a production-declared server is never left
  // exposed in the Project's runtime, whoever else records it. Another Agent of a Template that declares no production
  // for it may merge it again at its own next push; that is its own configuration, not this Agent's.
  const keysToRemove = stale;

  if (keysToRemove.length > 0) {
    let errorMessage: string | undefined;
    try {
      const removed = await sendAndAwait(ctx, instanceId, RUNTIME_MCP_SERVERS_REMOVE, { keys: keysToRemove });
      const payload = removed.payload as RuntimeMcpServersRemoveResultPayload | undefined;
      if (!removed.found || !payload?.ok) errorMessage = payload?.error ?? "MCP remove failed";
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : "MCP remove failed";
    }
    if (errorMessage !== undefined) {
      const isolationError =
        `Could not remove ${keysToRemove.join(", ")} from the Agent's runtime configuration: ${errorMessage}. ` +
        "Production Runs are refused until it is removed.";
      await ctx.runMutation(recordIsolationMutation, {
        instanceId,
        templateId,
        mcpServerKeys: agent.mcpServerKeys,
        isolationError,
      });
      return { ok: false, errorMessage: isolationError };
    }
  }

  await ctx.runMutation(recordIsolationMutation, {
    instanceId,
    templateId,
    mcpServerKeys: agent.mcpServerKeys.filter((key) => !production.has(key)),
  });
  return { ok: true };
}
