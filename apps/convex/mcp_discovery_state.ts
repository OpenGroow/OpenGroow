import { v, type Infer } from "convex/values";
import type { AgentManifest } from "@opengroow/agent-templates/types";
import { internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server.js";
import { canReadInstance } from "./project_agents.js";
import { getTemplateRegistry } from "./template_registry.js";
import { declarationDigests, productionServersOf } from "./mcp_declaration.js";

// The discovery state of a Template's production servers, per Agent (instance + Template) and server (ADR-094, #268).
// One shared policy: the install actions, the activation hook, the manual refresh and the mutation install all write
// through `writeServerStates`, and every reader asks `readProductionStatus`. The production capability is usable only
// when every production server is `ready`.

export const discoveryStateV = v.union(
  v.literal("discovery_pending"),
  v.literal("credentials_required"),
  v.literal("credentials_rejected"),
  v.literal("unreachable"),
  v.literal("invalid_answer"),
  v.literal("tool_missing"),
  v.literal("ready"),
);
export type DiscoveryState = Infer<typeof discoveryStateV>;

/** What one discovery attempt concluded about one server, and the digest of the declaration it was made for. */
export const serverStateV = v.object({
  server: v.string(),
  state: discoveryStateV,
  message: v.optional(v.string()),
  retryable: v.optional(v.boolean()),
  declarationDigest: v.string(),
});
export type ServerState = Infer<typeof serverStateV>;

/** Answers that only a change of declaration or of credentials can alter: asking the same server again would learn nothing. */
export const SETTLED_STATES: readonly DiscoveryState[] = ["ready", "credentials_required", "credentials_rejected"];

type Target = { instanceId: string; templateId: string };

async function stateRow(ctx: QueryCtx, target: Target, server: string) {
  return await ctx.db
    .query("mcpDiscoveryStates")
    .withIndex("by_server", (q) => q.eq("instanceId", target.instanceId).eq("templateId", target.templateId).eq("server", server))
    .first();
}

/** Records the states of a discovery. A transient failure (`unreachable`) of an unchanged declaration leaves a `ready` server and its cache as they were. */
export async function writeServerStates(ctx: MutationCtx, target: Target, states: readonly ServerState[], now = Date.now()): Promise<void> {
  for (const { server, state, message, retryable, declarationDigest } of states) {
    const existing = await stateRow(ctx, target, server);
    if (existing?.state === "ready" && state === "unreachable" && existing.declarationDigest === declarationDigest) {
      await ctx.db.patch(existing._id, { lastError: message, checkedAt: now });
      continue;
    }
    const row = { ...target, server, state, message, retryable, declarationDigest, checkedAt: now };
    if (existing) await ctx.db.replace(existing._id, row);
    else await ctx.db.insert("mcpDiscoveryStates", row);
  }
}

/**
 * For an install that cannot call an MCP (`project_templates.install`): every production server not already settled for
 * this declaration becomes `discovery_pending`; the caller schedules the shared refresh that concludes it.
 * Returns whether anything is pending.
 */
export async function markDiscoveryPending(ctx: MutationCtx, target: Target, manifest: AgentManifest, files: ReadonlyArray<{ path: string; content: string }>): Promise<boolean> {
  const pending: ServerState[] = [];
  for (const [server, declarationDigest] of await declarationDigests(manifest, files)) {
    const existing = await stateRow(ctx, target, server);
    if (existing && existing.declarationDigest === declarationDigest && SETTLED_STATES.includes(existing.state)) continue;
    pending.push({ server, state: "discovery_pending", declarationDigest });
  }
  await writeServerStates(ctx, target, pending);
  return pending.length > 0;
}

export type ProductionStatus = {
  /** False for a Template with no version 4 production server: nothing here governs it. */
  applicable: boolean;
  /** True only when every production server is `ready`. */
  usable: boolean;
  servers: Array<{ server: string; state: DiscoveryState; message?: string; retryable?: boolean; lastError?: string; checkedAt?: number }>;
};

/** The readable status of a Template's production capability for the dashboard and later steps (cache only, no network). */
export async function readProductionStatus(ctx: QueryCtx, target: Target): Promise<ProductionStatus> {
  const template = await getTemplateRegistry(ctx).resolve(target.instanceId, target.templateId);
  if (!template) return { applicable: false, usable: false, servers: [] };
  const declared = productionServersOf(template.manifest);
  if (declared.length === 0) return { applicable: false, usable: true, servers: [] };
  const servers: ProductionStatus["servers"] = [];
  for (const server of declared) {
    const row = await stateRow(ctx, target, server);
    servers.push(
      row
        ? {
            server,
            state: row.state,
            ...(row.message !== undefined ? { message: row.message } : {}),
            ...(row.retryable !== undefined ? { retryable: row.retryable } : {}),
            ...(row.lastError !== undefined ? { lastError: row.lastError } : {}),
            checkedAt: row.checkedAt,
          }
        : { server, state: "discovery_pending" },
    );
  }
  return { applicable: true, usable: servers.every((entry) => entry.state === "ready"), servers };
}

/** The same for the dispatcher of a version 4 production (#283): no authentication, an internal caller. */
export const productionStatusFor = internalQuery({
  args: { instanceId: v.string(), templateId: v.string() },
  handler: async (ctx, args): Promise<ProductionStatus> => await readProductionStatus(ctx, args),
});

export const productionStatus = query({
  args: { instanceId: v.string(), templateId: v.string() },
  handler: async (ctx, args): Promise<ProductionStatus> => {
    await canReadInstance(ctx, args.instanceId);
    return await readProductionStatus(ctx, args);
  },
});

/** What an install action needs before it discovers: the Agent's key (when it has one) and the recorded state of each server, with its declaration digest. */
export const discoveryContext = internalQuery({
  args: { instanceId: v.string(), templateId: v.string() },
  handler: async (ctx, args): Promise<{ apiKey?: string; recorded: Array<{ server: string; state: DiscoveryState; declarationDigest: string }> }> => {
    const agent = await ctx.db
      .query("projectAgents")
      .withIndex("by_instance_template", (q) => q.eq("instanceId", args.instanceId).eq("templateId", args.templateId))
      .unique();
    const rows = await ctx.db
      .query("mcpDiscoveryStates")
      .withIndex("by_server", (q) => q.eq("instanceId", args.instanceId).eq("templateId", args.templateId))
      .collect();
    const apiKey = typeof agent?.config?.apiKey === "string" && agent.config.apiKey !== "" ? agent.config.apiKey : undefined;
    return {
      ...(apiKey ? { apiKey } : {}),
      recorded: rows.map(({ server, state, declarationDigest }) => ({ server, state, declarationDigest })),
    };
  },
});
