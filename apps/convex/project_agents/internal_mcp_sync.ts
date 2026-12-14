import type { ActionCtx } from "../_generated/server.js";
import { openClawAgentSlug, type AgentTemplate } from "@opengroow/agent-templates";
import {
  RUNTIME_MCP_SERVERS_MERGE,
  RUNTIME_MCP_SERVERS_REMOVE,
  RUNTIME_OPENCLAW_EXEC,
  findTopLevelJsonEnd,
  type RuntimeMcpServersMergeResultPayload,
  type RuntimeMcpServersRemoveResultPayload,
  type RuntimeOpenClawExecResultPayload,
} from "@opengroow/protocol";
import { getTemplateRegistry, skipUnreadable } from "../template_registry.js";
import {
  internalMcpServerKey,
  internalMcpDenyGlob,
  planInternalMcpSync,
  type InternalMcpAgent,
} from "../internal_mcp/isolation.js";
import { resolveMcpServers } from "./mcp_servers.js";
import { sendAndAwait, shellQuote } from "./runtime_calls.js";
import { listActiveByInstanceQuery } from "./shared_refs.js";

export function usesInternalMcp(template: AgentTemplate): boolean {
  return template.manifest.mcpServers.some((server) => server.internal);
}

/**
 * The active Agents of the Instance that use the Internal MCP and hold their
 * token, each with its own server's runtime config (ADR-080). `exclude` leaves
 * out an Agent being deactivated.
 */
export async function internalMcpAgentsOf(
  ctx: ActionCtx,
  instanceId: string,
  options: { exclude?: string } = {},
): Promise<InternalMcpAgent[]> {
  const active = await ctx.runQuery(listActiveByInstanceQuery, { instanceId });
  const registry = getTemplateRegistry(ctx);
  const agents: InternalMcpAgent[] = [];
  for (const agent of active) {
    if (agent.templateId === options.exclude) continue;
    const template = await skipUnreadable(registry.resolve(instanceId, agent.templateId));
    if (!template || !usesInternalMcp(template)) continue;
    const internal = resolveMcpServers(template).internal;
    const token = typeof agent.config?.apiKey === "string" ? agent.config.apiKey : "";
    // Without its token (a Template that added the Internal MCP in an update) the Agent gets no server until reactivated.
    if (!internal || !token) continue;
    agents.push({
      agentId: agent.openclawAgentName ?? openClawAgentSlug(agent.templateId),
      server: { ...internal, headers: { Authorization: `Bearer ${token}` } },
    });
  }
  return agents;
}

/** The deny globs `agentId` gets for the other Agents' Internal MCP servers. */
export function isolationDenyFor(agents: readonly InternalMcpAgent[], agentId: string): string[] {
  return agents
    .filter((agent) => agent.agentId !== agentId)
    .map((agent) => internalMcpDenyGlob(internalMcpServerKey(agent.agentId)));
}

async function readRuntimeConfig(ctx: ActionCtx, instanceId: string, path: string): Promise<Record<string, unknown>> {
  const result = await sendAndAwait(ctx, instanceId, RUNTIME_OPENCLAW_EXEC, {
    commandText: `openclaw config get ${path} --json`,
  });
  const payload = result.payload as RuntimeOpenClawExecResultPayload | undefined;
  if (!result.found || !payload) throw new Error(`Could not read ${path} from the runtime configuration`);
  // `config get` fails on a path that was never written (no MCP server yet).
  if (!payload.ok && /valid but unset/i.test(payload.error ?? payload.data?.output ?? "")) return {};
  if (!payload.ok) throw new Error(`Could not read ${path} from the runtime configuration: ${payload.error ?? "unknown error"}`);
  const output = (payload.data.output ?? "").trim();
  const start = output.indexOf("{");
  const end = start === -1 ? -1 : findTopLevelJsonEnd(output, start);
  if (end === -1) throw new Error(`The runtime returned no ${path} object`);
  const parsed = JSON.parse(output.slice(start, end)) as unknown;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}

/**
 * Brings the runtime in line with the isolation rule of the Internal MCP
 * (ADR-080): one server per active Agent that uses it, under its own key and
 * with its own token, and every OpenClaw agent of the Instance denied the
 * servers it does not own. Entries no active Agent owns, the former shared
 * `opengroow` entry included, are removed.
 *
 * Order keeps the runtime at least as strict at every step: stale servers are
 * removed, then the deny lists are written, and only then are the servers
 * merged. A failed step throws before the next one.
 *
 * Nothing is sent when no active Agent uses the Internal MCP, unless `force`
 * (the Agent that changed uses it, or may have).
 */
export async function syncInternalMcp(
  ctx: ActionCtx,
  instanceId: string,
  options: { force?: boolean; exclude?: string } = {},
): Promise<void> {
  const internalAgents = await internalMcpAgentsOf(ctx, instanceId, { exclude: options.exclude });
  if (internalAgents.length === 0 && !options.force) return;

  const runtimeAgents = await readRuntimeConfig(ctx, instanceId, "agents.entries");
  const runtimeServers = await readRuntimeConfig(ctx, instanceId, "mcp.servers");
  const plan = planInternalMcpSync({
    internalAgents,
    runtimeAgents,
    runtimeServers: runtimeServers as Record<string, { url?: unknown }>,
  });

  if (plan.keysToRemove.length > 0) {
    const removed = await sendAndAwait(ctx, instanceId, RUNTIME_MCP_SERVERS_REMOVE, { keys: plan.keysToRemove });
    const payload = removed.payload as RuntimeMcpServersRemoveResultPayload | undefined;
    if (!removed.found || !payload?.ok) throw new Error(payload?.error ?? "Internal MCP server removal failed");
  }

  if (plan.denyAssignments.length > 0) {
    const written = await sendAndAwait(ctx, instanceId, RUNTIME_OPENCLAW_EXEC, {
      commandText: `openclaw config set --batch-json ${shellQuote(JSON.stringify(plan.denyAssignments))}`,
    });
    const payload = written.payload as RuntimeOpenClawExecResultPayload | undefined;
    if (!written.found || !payload?.ok) {
      throw new Error(`Could not isolate the Internal MCP servers: ${payload?.error ?? "config set failed"}`);
    }
  }

  if (Object.keys(plan.serversToMerge).length > 0) {
    const merged = await sendAndAwait(ctx, instanceId, RUNTIME_MCP_SERVERS_MERGE, { servers: plan.serversToMerge });
    const payload = merged.payload as RuntimeMcpServersMergeResultPayload | undefined;
    if (!merged.found || !payload?.ok) throw new Error(payload?.error ?? "Internal MCP server merge failed");
  }
}
