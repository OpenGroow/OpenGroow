import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import {
  RUNTIME_MCP_SERVERS_MERGE,
  RUNTIME_MCP_SERVERS_MERGE_RESULT,
  RUNTIME_MCP_SERVERS_REMOVE,
  RUNTIME_MCP_SERVERS_REMOVE_RESULT,
  RUNTIME_OPENCLAW_EXEC,
} from "@opengroow/protocol";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { setTemplateRegistryForTests } from "../template_registry";
import { fixtureTemplate, inMemoryRegistry } from "./helpers/template_registry.helpers";
import { insertInstance } from "./instance_fixture";

// ADR-092, isolation: a server a `production` names is left out of the
// runtime's MCP servers with its credential, removed from Agents already
// running, and a production Run is refused while the Agent still holds it.
//
// The runtime is faked on the real thing: MCP merge/remove commands are applied
// by the Docker control socket's own helpers to a real openclaw.json, which the
// tests read back. Everything else the runtime is asked is answered "ok".

type Command = { type: string; payload: unknown };
const runtime = vi.hoisted(() => ({
  homeDir: "",
  commands: [] as Command[],
  failRemove: false,
}));

vi.mock("../runtime_commands_node", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../runtime_commands_node")>()),
  enqueueInteractiveCommand: vi.fn(async (_ctx: unknown, args: Command) => {
    runtime.commands.push({ type: args.type, payload: args.payload });
    return { commandId: `cmd-${runtime.commands.length - 1}` };
  }),
  waitForRuntimeEvent: vi.fn(async (_ctx: unknown, _instanceId: string, commandId: string) => {
    const command = runtime.commands[Number(commandId.replace("cmd-", ""))]!;
    const require = createRequire(import.meta.url);
    const mcp = require("../../openclaw-docker-config/docker/control-socket-mcp.js") as {
      mergeMcpServers: (input: unknown, options: { homeDir: string }) => Promise<{ mergedKeys: string[] }>;
      removeMcpServers: (input: unknown, options: { homeDir: string }) => Promise<{ removedKeys: string[] }>;
    };
    const ok = (type: string, data: unknown) => ({
      status: 200,
      found: true,
      type,
      payload: { ok: true, commandId, instanceId: "x", data },
    });
    if (command.type === RUNTIME_MCP_SERVERS_MERGE) {
      return ok(RUNTIME_MCP_SERVERS_MERGE_RESULT, await mcp.mergeMcpServers(command.payload, { homeDir: runtime.homeDir }));
    }
    if (command.type === RUNTIME_MCP_SERVERS_REMOVE) {
      if (runtime.failRemove) {
        return {
          status: 200,
          found: true,
          type: RUNTIME_MCP_SERVERS_REMOVE_RESULT,
          payload: { ok: false, commandId, instanceId: "x", error: "gateway unreachable" },
        };
      }
      return ok(RUNTIME_MCP_SERVERS_REMOVE_RESULT, await mcp.removeMcpServers(command.payload, { homeDir: runtime.homeDir }));
    }
    return ok("runtime.ok", {});
  }),
}));

// Workspace files, skills and plugins are not what is tested here.
vi.mock("../project_agents/workspace_provisioning", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../project_agents/workspace_provisioning")>()),
  provisionWorkspaceContent: vi.fn(async () => ({ status: "ok", skills: [], pluginsChanged: false })),
}));

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../commands.ts": () => import("../commands.js"),
  "../commands_node.ts": () => import("../commands_node.js"),
  "../instances.ts": () => import("../instances.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../runs.ts": () => import("../runs.js"),
  "../missions.ts": () => import("../missions.js"),
  "../mission_dispatcher.ts": () => import("../mission_dispatcher.js"),
  "../mission_dispatcher_node.ts": () => import("../mission_dispatcher_node.js"),
  "../runtime_commands_node.ts": () => import("../runtime_commands_node.js"),
};

const PROJECT = "project-isolation";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|owner-iso" };
const TEMPLATE = "clip-maker";
const PRODUCTION_SERVER = "clip-mcp";
const OTHER_SERVER = "notes-mcp";

const template = (id: string, withProduction: boolean) => ({
  ...templateManifest(id, withProduction),
  missionAgentsMd: { create_clip: "# Create a clip\n" },
});

const templateManifest = (id: string, withProduction: boolean) =>
  fixtureTemplate(id, {
    schemaVersion: 4,
    mcpServers: [
      { name: PRODUCTION_SERVER, transport: "streamable-http", url: "https://clips.example.com/mcp" },
      { name: OTHER_SERVER, transport: "streamable-http", url: "https://notes.example.com/mcp" },
    ],
    missionTypes: [
      {
        type: "create_clip",
        kind: "creative",
        label: "Create a clip",
        payload: "{}",
        agentsMd: "instructions/create_clip.md",
        recipes: [{ id: "clip-basic", path: "recipes/create_clip/clip-basic.yml" }],
        ...(withProduction ? { production: { server: PRODUCTION_SERVER, produceTool: "produce_clip", artifactOutputs: [{ kind: "video", path: "/structuredContent/clipUrl" }] } } : {}),
      },
    ],
  });

async function readServers(): Promise<Record<string, Record<string, unknown>>> {
  const config = JSON.parse(await readFile(path.join(runtime.homeDir, ".openclaw", "openclaw.json"), "utf8"));
  return config.mcp?.servers ?? {};
}

/** The runtime of an Agent activated before this change: both servers and a credential on each. */
async function seedLegacyRuntime() {
  const bearer = { headers: { Authorization: "Bearer key-legacy" } };
  await writeFile(
    path.join(runtime.homeDir, ".openclaw", "openclaw.json"),
    JSON.stringify({
      mcp: {
        servers: {
          [PRODUCTION_SERVER]: { url: "https://clips.example.com/mcp", ...bearer },
          [OTHER_SERVER]: { url: "https://notes.example.com/mcp", ...bearer },
        },
      },
    }),
  );
}

async function seed(options: { templateId?: string; keys?: string[]; extraAgents?: Array<{ templateId: string; keys: string[] }> } = {}) {
  const t = convexTest(schema, modules);
  const now = new Date().toISOString();
  await t.run(async (ctx) => {
    await insertInstance(ctx, {
      jobId: "job-iso",
      status: "running",
      runtimeStatus: "linked",
      runtimeReady: true,
      createdAt: now,
      updatedAt: now,
      openclawId: PROJECT,
      userId: OWNER.tokenIdentifier,
    });
    for (const agent of [{ templateId: options.templateId ?? TEMPLATE, keys: options.keys ?? [PRODUCTION_SERVER, OTHER_SERVER] }, ...(options.extraAgents ?? [])]) {
      await ctx.db.insert("projectAgents", {
        instanceId: PROJECT,
        templateId: agent.templateId,
        workspaceKey: `ws-${agent.templateId}`,
        openclawAgentName: agent.templateId,
        status: "active",
        mcpServerKeys: agent.keys,
        config: { apiKey: "key-legacy" },
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    }
  });
  return t;
}

const agentRecord = async (t: ReturnType<typeof convexTest>, templateId = TEMPLATE) =>
  (await t.withIdentity(OWNER).query(api.project_agents.listByInstance, { instanceId: PROJECT })).find(
    (agent) => agent.templateId === templateId,
  )!;

async function seedPendingProductionRun(t: ReturnType<typeof convexTest>): Promise<Id<"runs">> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const missionId = await ctx.db.insert("missions", {
      ownerId: OWNER.tokenIdentifier,
      instanceId: PROJECT,
      templateId: TEMPLATE,
      type: "create_clip",
      payload: {},
      status: "todo",
      createdAt: now,
      updatedAt: now,
    });
    return await ctx.db.insert("runs", {
      missionId,
      ownerId: OWNER.tokenIdentifier,
      instanceId: PROJECT,
      templateId: TEMPLATE,
      agentName: TEMPLATE,
      sessionKey: `mega-mission-${missionId}`,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    });
  });
}

beforeEach(async () => {
  runtime.homeDir = await mkdtemp(path.join(tmpdir(), "opengroow-isolation-"));
  await mkdir(path.join(runtime.homeDir, ".openclaw"), { recursive: true });
  runtime.commands = [];
  runtime.failRemove = false;
  setTemplateRegistryForTests(inMemoryRegistry([PROJECT], [template(TEMPLATE, true), template("plain", false)]));
});

afterEach(async () => {
  setTemplateRegistryForTests(undefined);
  await rm(runtime.homeDir, { recursive: true, force: true });
});

describe("production server isolation (ADR-092)", () => {
  it("leaves a retired production Agent alone on activation and reconciliation", async () => {
    const old = template(TEMPLATE, true);
    setTemplateRegistryForTests(inMemoryRegistry([PROJECT], [{ ...old, manifest: { ...old.manifest, schemaVersion: 3 } }]));
    const t = await seed();
    await seedLegacyRuntime();
    const before = await readServers();

    expect(await t.withIdentity(OWNER).action(api.project_agents_node.activateProjectAgent, { instanceId: PROJECT, templateId: TEMPLATE }))
      .toMatchObject({ status: "error", errorMessage: expect.stringContaining("retired production") });
    expect(await t.action(internal.project_agents_node.reconcileInstanceAgents, { instanceId: PROJECT }))
      .toEqual([{ templateId: TEMPLATE, status: "error", errorMessage: expect.stringContaining("retired production") }]);
    await t.action(internal.project_agents_node.pushMcpServers, { instanceId: PROJECT, templateId: TEMPLATE });
    expect(runtime.commands).toEqual([]);
    expect(await readServers()).toEqual(before);
    expect(await agentRecord(t)).toMatchObject({ status: "active" });
  });

  it("never writes the production server nor its credential to the runtime configuration", async () => {
    const t = await seed();
    await t.action(internal.project_agents_node.pushMcpServers, { instanceId: PROJECT, templateId: TEMPLATE });

    const servers = await readServers();
    expect(Object.keys(servers)).toEqual([OTHER_SERVER]);
    expect(servers[OTHER_SERVER]).toMatchObject({ headers: { Authorization: "Bearer key-legacy" } });
    expect(JSON.stringify(servers)).not.toContain("clips.example.com");
  });

  it("still exposes every server of a Template that declares no production", async () => {
    const t = await seed({ templateId: "plain", keys: [] });
    await t.action(internal.project_agents_node.pushMcpServers, { instanceId: PROJECT, templateId: "plain" });
    expect(Object.keys(await readServers()).sort()).toEqual([PRODUCTION_SERVER, OTHER_SERVER]);
  });

  it("removes the entry and its credential from an Agent activated before, and drops the recorded key", async () => {
    await seedLegacyRuntime();
    const t = await seed();

    const outcomes = await t.action(internal.project_agents_node.reconcileInstanceAgents, { instanceId: PROJECT });

    expect(outcomes).toEqual([{ templateId: TEMPLATE, status: "refreshed" }]);
    const servers = await readServers();
    expect(Object.keys(servers)).toEqual([OTHER_SERVER]);
    expect(JSON.stringify(servers)).not.toContain("clips.example.com");
    const agent = await agentRecord(t);
    expect(agent.mcpServerKeys).toEqual([OTHER_SERVER]);
    expect(agent.isolationError).toBeUndefined();
  });

  it("removes the production server from the Project's runtime even when another active Agent records it", async () => {
    await seedLegacyRuntime();
    const t = await seed({ extraAgents: [{ templateId: "plain", keys: [PRODUCTION_SERVER] }] });

    const outcomes = await t.action(internal.project_agents_node.reconcileInstanceAgents, { instanceId: PROJECT, templateId: TEMPLATE });

    // The runtime list is Project-wide: a production-declared server is never left exposed, whoever else records it.
    expect(outcomes).toEqual([{ templateId: TEMPLATE, status: "refreshed" }]);
    expect(Object.keys(await readServers())).toEqual([OTHER_SERVER]);
    expect((await agentRecord(t)).mcpServerKeys).toEqual([OTHER_SERVER]);
  });

  it("with the removal failing and another Agent holding the key, keeps this Agent's record and the refusal", async () => {
    await seedLegacyRuntime();
    runtime.failRemove = true;
    const t = await seed({ extraAgents: [{ templateId: "plain", keys: [PRODUCTION_SERVER] }] });

    await t.action(internal.project_agents_node.reconcileInstanceAgents, { instanceId: PROJECT, templateId: TEMPLATE });

    expect(Object.keys(await readServers())).toContain(PRODUCTION_SERVER);
    const agent = await agentRecord(t);
    expect(agent.mcpServerKeys).toContain(PRODUCTION_SERVER);
    expect(agent.isolationError).toMatch(/clip-mcp.*gateway unreachable/);
  });

  it("refuses a production Run while the Agent still records the server", async () => {
    const t = await seed();
    const runId = await seedPendingProductionRun(t);

    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    const run = await t.run((ctx) => ctx.db.get(runId));
    expect(run?.status).toBe("failed");
    expect(run?.errorMessage).toMatch(/^isolation_pending: .*clip-mcp/);
    expect(runtime.commands.filter((command) => command.type === RUNTIME_OPENCLAW_EXEC)).toHaveLength(0);
  });

  it("refuses a production Mission with no Technical Recipe before running the Agent", async () => {
    const t = await seed({ keys: [] });
    const runId = await seedPendingProductionRun(t);

    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    const run = await t.run((ctx) => ctx.db.get(runId));
    expect(run?.status).toBe("failed");
    expect(run?.errorMessage).toMatch(/^technical_recipe_missing: /);
    expect(runtime.commands.filter((command) => command.type === RUNTIME_OPENCLAW_EXEC)).toHaveLength(0);
  });

  it("no longer refuses the production Run once the resynchronisation removed the server", async () => {
    await seedLegacyRuntime();
    const t = await seed();
    await t.action(internal.project_agents_node.reconcileInstanceAgents, { instanceId: PROJECT });
    const runId = await seedPendingProductionRun(t);

    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});

    // Whatever the production pipeline does next (it needs the MCP, absent here), it is not the isolation refusal.
    const run = await t.run((ctx) => ctx.db.get(runId));
    expect(run?.errorMessage ?? "").not.toMatch(/isolation_pending/);
  });

  it("keeps the refusal and shows the owner the error when the removal fails", async () => {
    await seedLegacyRuntime();
    runtime.failRemove = true;
    const t = await seed();

    const outcomes = await t.action(internal.project_agents_node.reconcileInstanceAgents, { instanceId: PROJECT });

    expect(outcomes[0]).toMatchObject({ templateId: TEMPLATE, status: "error", errorMessage: expect.stringContaining("gateway unreachable") });
    const agent = await agentRecord(t);
    expect(agent.mcpServerKeys).toContain(PRODUCTION_SERVER);
    expect(agent.isolationError).toMatch(/clip-mcp.*gateway unreachable/);
    expect(Object.keys(await readServers())).toContain(PRODUCTION_SERVER);

    const runId = await seedPendingProductionRun(t);
    await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
    const run = await t.run((ctx) => ctx.db.get(runId));
    expect(run?.errorMessage).toMatch(/^isolation_pending: .*gateway unreachable/);

    // The next resynchronisation succeeds: the error clears and the refusal ends.
    runtime.failRemove = false;
    await t.action(internal.project_agents_node.reconcileInstanceAgents, { instanceId: PROJECT });
    const recovered = await agentRecord(t);
    expect(recovered.mcpServerKeys).toEqual([OTHER_SERVER]);
    expect(recovered.isolationError).toBeUndefined();
  });
});

describe("runtime commands of an isolated Agent", () => {
  it("sends no MERGE carrying the production server", async () => {
    const t = await seed();
    await t.action(internal.project_agents_node.pushMcpServers, { instanceId: PROJECT, templateId: TEMPLATE });
    const merges = runtime.commands.filter((command) => command.type === RUNTIME_MCP_SERVERS_MERGE);
    expect(JSON.stringify(merges)).not.toContain(PRODUCTION_SERVER);
  });
});
