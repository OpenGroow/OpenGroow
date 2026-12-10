import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";

// The Internal MCP across an Agent's lifecycle (ADR-080): each Agent that uses
// it has its own server with its own token, and every OpenClaw agent of the
// Instance denies the servers it does not own. Checked against a fake runtime
// that keeps `openclaw.json`'s `agents.entries` and `mcp.servers`.

type Entry = { tools?: { deny?: string[]; exec?: unknown } };
const runtime = vi.hoisted(() => ({
  entries: {} as Record<string, Entry>,
  servers: {} as Record<string, Record<string, unknown>>,
  workspaces: new Set<string>(),
  pending: new Map<string, { type: string; payload: Record<string, unknown> }>(),
  sent: [] as Array<{ type: string; payload: Record<string, unknown> }>,
  next: 0,
}));

function answer(type: string, payload: Record<string, unknown>): { ok: boolean; error?: string; data: Record<string, unknown> } {
  if (type === "runtime.workspace.create") {
    const key = String(payload.workspaceKey);
    runtime.workspaces.add(key);
    return { ok: true, data: { workspaceKey: key, absolutePath: `/home/node/.openclaw/workspace-${key}` } };
  }
  if (type === "runtime.workspace.list") {
    const workspaces = [...runtime.workspaces].map((key) => ({ workspaceKey: key, absolutePath: `/home/node/.openclaw/workspace-${key}` }));
    return { ok: true, data: { workspaces } };
  }
  if (type === "runtime.mcp.servers.merge") {
    Object.assign(runtime.servers, payload.servers);
    return { ok: true, data: { mergedKeys: Object.keys(payload.servers as object) } };
  }
  if (type === "runtime.mcp.servers.remove") {
    for (const key of payload.keys as string[]) delete runtime.servers[key];
    return { ok: true, data: { removedKeys: payload.keys } };
  }
  if (type === "runtime.agent.register_and_configure") {
    const agentId = String(payload.agentId);
    const alreadyRegistered = agentId in runtime.entries;
    runtime.entries[agentId] ??= {};
    const configure = typeof payload.configureCommandText === "string" ? payload.configureCommandText : undefined;
    if (configure) {
      const tools = JSON.parse(/'(\{.*\})'/.exec(configure)![1]) as Entry["tools"];
      runtime.entries[agentId].tools = { ...runtime.entries[agentId].tools, ...tools };
    }
    return { ok: true, data: { agentId, alreadyRegistered, registered: true, configured: Boolean(configure) } };
  }
  if (type === "runtime.workspace.file.delete_batch") return { ok: true, data: { results: [] } };
  if (type === "runtime.openclaw.exec") {
    const text = String(payload.commandText);
    if (text === "openclaw config get agents.entries --json") return { ok: true, data: { output: JSON.stringify(runtime.entries) } };
    if (text === "openclaw config get mcp.servers --json") {
      if (Object.keys(runtime.servers).length === 0) {
        return { ok: false, error: "Config path is valid but unset: mcp.servers.", data: { output: "" } };
      }
      return { ok: true, data: { output: JSON.stringify(runtime.servers) } };
    }
    const batch = /^openclaw config set --batch-json '(.*)'$/.exec(text);
    if (batch) {
      for (const { path, value } of JSON.parse(batch[1]) as Array<{ path: string; value: string[] }>) {
        const agentId = /^agents\.entries\.(.+)\.tools\.deny$/.exec(path)![1];
        runtime.entries[agentId] = { ...runtime.entries[agentId], tools: { ...runtime.entries[agentId]?.tools, deny: value } };
      }
      return { ok: true, data: { output: "" } };
    }
    const deleted = /^openclaw agents delete (.+)$/.exec(text);
    if (deleted) delete runtime.entries[deleted[1]];
    return { ok: true, data: { output: "" } };
  }
  return { ok: true, data: {} };
}

vi.mock("../runtime_commands_node", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../runtime_commands_node")>();
  return {
    ...actual,
    enqueueInteractiveCommand: async (_ctx: unknown, args: { type: string; payload: Record<string, unknown> }) => {
      const commandId = `cmd-${runtime.next++}`;
      runtime.pending.set(commandId, { type: args.type, payload: args.payload });
      runtime.sent.push({ type: args.type, payload: args.payload });
      return { accepted: true, commandId };
    },
    waitForRuntimeEvent: async (_ctx: unknown, _instanceId: string, commandId: string) => {
      const command = runtime.pending.get(commandId)!;
      return { status: 200, found: true, type: `${command.type}.result`, payload: answer(command.type, command.payload) };
    },
  };
});

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../commands.ts": () => import("../commands.js"),
  "../events.ts": () => import("../events.js"),
  "../instances.ts": () => import("../instances.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../runs.ts": () => import("../runs.js"),
  "../schedules.ts": () => import("../schedules.js"),
  "../mcp_tool_refresh.ts": () => import("../mcp_tool_refresh.js"),
  "../runtime_commands_node.ts": () => import("../runtime_commands_node.js"),
};

const INSTANCE_ID = "openclaw-instance-internal";
const USER = { name: "Test User", email: "test@example.com", tokenIdentifier: "test|user-1" };
const internalServer = (tools: string[]) => ({ name: "opengroow", transport: "streamable-http", url: "", internal: { tools } });
const reader = fixtureTemplate("@example/reader", { visibility: "production", mcpServers: [internalServer(["list_mission_types"])] });
const writer = fixtureTemplate("@example/writer", { visibility: "production", mcpServers: [internalServer(["get_brand_core"])] });
const plain = fixtureTemplate("@example/plain", {
  visibility: "production",
  openclawProfile: { toolDeny: ["sessions_spawn"] },
} as Partial<typeof reader.manifest>);

let restoreRegistry: () => void;
beforeEach(() => {
  vi.stubEnv("CONVEX_SITE_URL", "http://127.0.0.1:3211");
  runtime.entries = { main: {} };
  runtime.servers = {
    "seo-mcp": { url: "http://127.0.0.1:4000/mcp" },
    // The former shared entry, written before each Agent had its own.
    opengroow: { url: "http://127.0.0.1:3211/internal-mcp", headers: { Authorization: "Bearer ogt_old" } },
  };
  runtime.pending.clear();
  runtime.workspaces.clear();
  runtime.sent = [];
  restoreRegistry = installTemplateRegistry([INSTANCE_ID], [reader, writer, plain]);
});
afterEach(() => {
  restoreRegistry();
  vi.unstubAllEnvs();
});

async function setup() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, {
      jobId: "job-1", status: "running", runtimeStatus: "linked", runtimeReady: true,
      createdAt: now, updatedAt: now, openclawId: INSTANCE_ID, userId: USER.tokenIdentifier,
    });
  });
  return t;
}

const activate = (t: Awaited<ReturnType<typeof setup>>, templateId: string) =>
  t.withIdentity(USER).action(api.project_agents_node.activateProjectAgent, { instanceId: INSTANCE_ID, templateId });

const bearer = (key: string) => (runtime.servers[key]?.headers as { Authorization?: string } | undefined)?.Authorization;
const deny = (agentId: string) => runtime.entries[agentId]?.tools?.deny;

describe("Internal MCP isolation across the lifecycle", () => {
  it("activation gives each Agent its own server and token, and denies it to every other agent", async () => {
    const t = await setup();
    expect((await activate(t, "@example/plain")).status).toBe("active");
    expect((await activate(t, "@example/reader")).status).toBe("active");
    expect((await activate(t, "@example/writer")).status).toBe("active");

    expect(Object.keys(runtime.servers).sort()).toEqual(["og-example--reader", "og-example--writer", "seo-mcp"]);
    expect(bearer("og-example--reader")).toMatch(/^Bearer ogt_/);
    expect(bearer("og-example--writer")).toMatch(/^Bearer ogt_/);
    expect(bearer("og-example--reader")).not.toBe(bearer("og-example--writer"));
    expect(runtime.servers["og-example--reader"].url).toBe("http://host.docker.internal:3211/internal-mcp");

    expect(deny("example--reader")).toEqual(["og-example--writer__*"]);
    expect(deny("example--writer")).toEqual(["og-example--reader__*"]);
    expect(deny("main")).toEqual(["og-example--reader__*", "og-example--writer__*"]);
    // The Template's own deny list is kept, the isolation entries follow it.
    expect(deny("example--plain")).toEqual(["sessions_spawn", "og-example--reader__*", "og-example--writer__*"]);
  });

  it("writes the deny lists before the server they protect", async () => {
    const t = await setup();
    await activate(t, "@example/plain");
    runtime.sent = [];
    await activate(t, "@example/reader");
    const types = runtime.sent.map((command) => String(command.payload.commandText ?? command.type));
    const denyAt = types.findIndex((text) => text.startsWith("openclaw config set --batch-json"));
    const mergeAt = types.lastIndexOf("runtime.mcp.servers.merge");
    expect(denyAt).toBeGreaterThan(-1);
    expect(denyAt).toBeLessThan(mergeAt);
  });

  it("a refresh of an Agent with a profile keeps its isolation entries", async () => {
    const t = await setup();
    await activate(t, "@example/reader");
    await activate(t, "@example/plain");
    runtime.sent = [];
    const refreshed = await t.action(internal.project_agents_node.refreshProjectAgent, { instanceId: INSTANCE_ID, templateId: "@example/plain" });
    expect(refreshed.status).toBe("refreshed");
    expect(deny("example--plain")).toEqual(["sessions_spawn", "og-example--reader__*"]);
    // The profile's deny list replaces the agent's: it carries the isolation entries itself, so they never lapse.
    const register = runtime.sent.find((command) => command.type === "runtime.agent.register_and_configure");
    expect(register?.payload.configureCommandText).toContain('"deny":["sessions_spawn","og-example--reader__*"]');
  });

  it("deactivation removes the Agent's server and the other agents stop denying it", async () => {
    const t = await setup();
    await activate(t, "@example/reader");
    await activate(t, "@example/writer");
    const result = await t.withIdentity(USER).action(api.project_agents_node.deactivateProjectAgent, {
      instanceId: INSTANCE_ID,
      templateId: "@example/writer",
    });
    expect(result.status).toBe("inactive");
    expect(Object.keys(runtime.servers).sort()).toEqual(["og-example--reader", "seo-mcp"]);
    expect(deny("example--reader")).toEqual([]);
    expect(deny("main")).toEqual(["og-example--reader__*"]);
    expect(runtime.entries).not.toHaveProperty("example--writer");
  });

  it("deactivating the last Agent that uses it leaves no Internal MCP server", async () => {
    const t = await setup();
    await activate(t, "@example/reader");
    await t.withIdentity(USER).action(api.project_agents_node.deactivateProjectAgent, {
      instanceId: INSTANCE_ID,
      templateId: "@example/reader",
    });
    expect(Object.keys(runtime.servers)).toEqual(["seo-mcp"]);
    expect(deny("main")).toEqual([]);
  });

  it("reconciliation restores a server removed from the runtime", async () => {
    const t = await setup();
    await activate(t, "@example/reader");
    await activate(t, "@example/writer");
    delete runtime.servers["og-example--writer"];
    runtime.entries["example--reader"] = {};
    const outcomes = await t.action(internal.project_agents_node.reconcileInstanceAgents, { instanceId: INSTANCE_ID });
    expect(outcomes.every((outcome) => outcome.status === "refreshed")).toBe(true);
    expect(Object.keys(runtime.servers).sort()).toEqual(["og-example--reader", "og-example--writer", "seo-mcp"]);
    expect(deny("example--reader")).toEqual(["og-example--writer__*"]);
  });
});
