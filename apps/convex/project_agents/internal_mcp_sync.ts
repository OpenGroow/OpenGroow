import { internal } from "../_generated/api";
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
import { getTemplateRegistry } from "../template_registry";
import {
  planInternalMcpSync,
  type InternalMcpAgent,
} from "../internal_mcp/isolation";
import { resolveMcpServers } from "./mcp_servers";
import { sendAndAwait, shellQuote } from "./runtime_calls";
import { listActiveByInstanceQuery } from "./shared_refs";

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

type PendingAgent = {
  templateId: string;
  template: AgentTemplate;
  config?: Record<string, unknown>;
};

/** Reconcile the live roster before publishing servers. The pending Agent
 * may not yet exist in OpenClaw, so registration needs its policy too. */
export async function syncMcp(
  ctx: ActionCtx,
  instanceId: string,
  options: { exclude?: string; pending?: PendingAgent; refreshing?: Set<string> } = {},
): Promise<{ policies: Map<string, string[]>; liveKeys: Set<string> }> {
  const { pending } = options;
  const active = await ctx.runQuery(listActiveByInstanceQuery, { instanceId });
  const registry = getTemplateRegistry(ctx);
  const internalAgents: InternalMcpAgent[] = [];
  const allowed = new Map<string, Set<string>>();
  const profiles = new Map<string, readonly string[]>();
  const owners = active.filter(a => a.templateId !== options.exclude && a.templateId !== pending?.templateId);
  if (pending) owners.push({ templateId: pending.templateId, config: pending.config, status: "activating", mcpServerKeys: [] });
  for (const agent of owners) {
    const template = pending?.templateId === agent.templateId ? pending.template : await registry.resolve(instanceId, agent.templateId);
    if (!template) continue;
    const registering = pending?.templateId === agent.templateId || options.refreshing?.has(agent.templateId);
    const agentId = registering ? openClawAgentSlug(agent.templateId) : agent.openclawAgentName ?? openClawAgentSlug(agent.templateId);
    if (registering) profiles.set(agentId, template.manifest.openclawProfile?.toolDeny ?? []);
    const { servers, internal } = resolveMcpServers(template);
    allowed.set(agentId, new Set(Object.keys(servers)));
    const token = agent.config?.apiKey;
    if (internal && typeof token === "string" && token) {
      internalAgents.push({ agentId, server: { ...internal, headers: { Authorization: `Bearer ${token}` } } });
    }
  }

  const runtimeAgents = await readRuntimeConfig(ctx, instanceId, "agents.entries");
  const runtimeServers = await readRuntimeConfig(ctx, instanceId, "mcp.servers");
  const previous = await ctx.runQuery(internal.project_agents.managedMcpRules, { instanceId });
  const plan = planInternalMcpSync({
    external: { allowed, previous, profiles },
    internalAgents, runtimeAgents,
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
      throw new Error(`Could not isolate MCP servers: ${payload?.error ?? "config set failed"}`);
    }
  }

  if (JSON.stringify(previous) !== JSON.stringify(plan.managed)) {
    await ctx.runMutation(internal.project_agents.saveManagedMcpRules, { instanceId, managed: plan.managed });
  }

  if (Object.keys(plan.serversToMerge).length > 0) {
    const merged = await sendAndAwait(ctx, instanceId, RUNTIME_MCP_SERVERS_MERGE, { servers: plan.serversToMerge });
    const payload = merged.payload as RuntimeMcpServersMergeResultPayload | undefined;
    if (!merged.found || !payload?.ok) throw new Error(payload?.error ?? "Internal MCP server merge failed");
  }
  return { policies: plan.policies, liveKeys: new Set(Object.keys(runtimeServers)) };
}
