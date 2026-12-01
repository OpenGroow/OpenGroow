import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import { getTemplateRegistry } from "../template_registry";
import { insertInstance } from "./instance_fixture";
import { stubToolsListMcp } from "./helpers/fake_tools_list_mcp";
import { SHAPES, serveShape, shapeFiles } from "./helpers/mcp_shapes";
import type { PackageFile } from "../../../packages/agent-templates/src/__fixtures__/claw-package";

// Discovery lifecycle of an authenticated MCP (ADR-094, #268): a Template installs before its credentials exist, the
// cache says why it holds no schema, and discovery runs again authenticated once the Agent has its apiKey. The seam is
// every install entry point, the activation / refresh action and the readable status, against a fake MCP that answers
// 401 without the right Bearer key.
const PROJECT = "openclaw-lifecycle";
const OWNER = { name: "Owner", email: "o@e.com", tokenIdentifier: "test|lifecycle", subject: "owner-lifecycle" };
const KEY = "agent-key-lifecycle";
const GIT_ORIGIN = { repository: "https://github.com/example/image-generator", tag: "v1.0.0", archiveDigest: `sha256:${"a".repeat(64)}` };
const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../template_install_local.ts": () => import("../template_install_local.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../project_templates.ts": () => import("../project_templates.js"),
  "../template_mcp_overrides.ts": () => import("../template_mcp_overrides.js"),
  "../recipe_validation.ts": () => import("../recipe_validation.js"),
  "../mcp_tool_refresh.ts": () => import("../mcp_tool_refresh.js"),
  "../mcp_tool_schemas.ts": () => import("../mcp_tool_schemas.js"),
  "../mcp_discovery_state.ts": () => import("../mcp_discovery_state.js"),
};
const shape = SHAPES[0]!;
const TEMPLATE = shape.templateId;
const SERVER = shape.server;
const files = (editProfile?: (yaml: string) => string) => shapeFiles(shape, { editProfile });

async function setup(options: { requireBearer?: string } = { requireBearer: KEY }) {
  const fake = stubToolsListMcp({ ...serveShape(shape), ...options });
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-l", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: now, openclawId: PROJECT, updatedAt: now, userId: OWNER.subject });
  });
  return { t, fake, owner: t.withIdentity(OWNER) };
}
type Setup = Awaited<ReturnType<typeof setup>>;
const addAgent = (t: Setup["t"], apiKey: string) =>
  t.run(async (ctx) => {
    const ms = Date.now();
    await ctx.db.insert("projectAgents", { instanceId: PROJECT, templateId: TEMPLATE, status: "active", workspaceKey: "ws-l", openclawAgentName: "images", mcpServerKeys: [], config: { apiKey }, createdAt: ms, updatedAt: ms });
  });
const status = (owner: Setup["owner"]) => owner.query(api.mcp_discovery_state.productionStatus, { instanceId: PROJECT, templateId: TEMPLATE });
const refresh = (t: Setup["t"]) => t.action(internal.mcp_tool_refresh.refreshTemplateTools, { instanceId: PROJECT, templateId: TEMPLATE });
const cacheRows = (t: Setup["t"]) => t.run((ctx) => ctx.db.query("mcpToolSchemas").collect());
// The answer of a `t.run` crosses Convex's value check, which refuses the `$generate` key of the Bundled Recipes: only a boolean leaves.
const isInstalled = (t: Setup["t"]) => t.run(async (ctx) => Boolean(await getTemplateRegistry(ctx).resolve(PROJECT, TEMPLATE)));

const INSTALL_PATHS: Array<[string, (t: Setup["t"], f: PackageFile[]) => Promise<unknown>]> = [
  ["addFromGit", (t, f) => t.action(internal.template_install_local.addFromGit, { projectId: PROJECT, files: f, gitOrigin: GIT_ORIGIN })],
  ["addFromHub", (t, f) => t.action(internal.template_install_local.addFromHub, { projectId: PROJECT, files: f, gitOrigin: GIT_ORIGIN })],
  ["addFromFolder", (t, f) => t.action(internal.template_install_local.addFromFolder, { projectId: PROJECT, files: f })],
  ["linkFromFolder", (t, f) => t.action(internal.template_install_local.linkFromFolder, { projectId: PROJECT, files: f })],
];

// The folder install and `project_templates.install` are self-host features (process env of the test, not a deployment variable).
beforeEach(() => {
  process.env.IS_SELF_HOST = "1";
});
afterEach(() => {
  delete process.env.IS_SELF_HOST;
  vi.unstubAllGlobals();
});

describe("an authenticated MCP, installed before its credentials", () => {
  it.each(INSTALL_PATHS)("%s installs the Template, records credentials_required and caches nothing", async (_name, install) => {
    const { t, owner } = await setup();
    await install(t, files());
    expect(await isInstalled(t)).toBe(true);
    expect(await cacheRows(t)).toEqual([]);
    expect(await status(owner)).toEqual({
      applicable: true,
      usable: false,
      servers: [expect.objectContaining({ server: SERVER, state: "credentials_required", retryable: false })],
    });
  });

  it("project_templates.install (a mutation) records discovery_pending and schedules the same discovery", async () => {
    const { t, owner } = await setup();
    await owner.mutation(api.project_templates.install, { projectId: PROJECT, files: files() });
    expect(await status(owner)).toMatchObject({ usable: false, servers: [{ server: SERVER, state: "discovery_pending" }] });
    const scheduled = await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((job) => job.name));
    expect(scheduled).toContain("mcp_tool_refresh:refreshTemplateTools");
    await refresh(t);
    expect(await status(owner)).toMatchObject({ usable: false, servers: [{ server: SERVER, state: "credentials_required" }] });
  });

  it("moves to ready, with the schemas cached and no credential stored, once the Agent has its key", async () => {
    const { t, fake, owner } = await setup();
    await INSTALL_PATHS[0]![1](t, files());
    await addAgent(t, KEY);
    expect(await refresh(t)).toMatchObject({ status: "ok" });
    expect(await status(owner)).toMatchObject({ applicable: true, usable: true, servers: [{ server: SERVER, state: "ready" }] });
    expect((await cacheRows(t)).map((row) => row.tool).sort()).toEqual(shape.tools.map((tool) => tool.name).sort());
    expect(fake.calls.at(-1)!.headers.Authorization).toBe(`Bearer ${KEY}`);
    const stored = JSON.stringify(await t.run(async (ctx) => [await ctx.db.query("mcpToolSchemas").collect(), await ctx.db.query("mcpToolSchemaHistory").collect(), await ctx.db.query("mcpDiscoveryStates").collect()]));
    expect(stored).not.toContain(KEY);
  });

  it("reports credentials_rejected for a wrong key and keeps the previous cache", async () => {
    const { t, owner } = await setup();
    await INSTALL_PATHS[0]![1](t, files());
    await addAgent(t, KEY);
    await refresh(t);
    const before = await cacheRows(t);
    await t.run(async (ctx) => {
      const agent = (await ctx.db.query("projectAgents").first())!;
      await ctx.db.patch(agent._id, { config: { apiKey: "wrong" } });
    });
    expect(await refresh(t)).toMatchObject({ status: "error", code: "credentials_rejected", retryable: false });
    expect(await status(owner)).toMatchObject({ usable: false, servers: [{ state: "credentials_rejected" }] });
    expect(await cacheRows(t)).toEqual(before);
  });

  it("refuses a first install, retryable and without a half install, when the server is unreachable", async () => {
    const { t, fake, owner } = await setup();
    fake.options.unreachable = true;
    await expect(INSTALL_PATHS[0]![1](t, files())).rejects.toThrow(/retry later/);
    expect(await isInstalled(t)).toBe(false);
    expect(await status(owner)).toMatchObject({ applicable: false, usable: false });
    expect(await t.run((ctx) => ctx.db.query("mcpDiscoveryStates").collect())).toEqual([]);
  });

  it("still refuses an install naming a declared tool the server does not expose, once discovery succeeded", async () => {
    const { t } = await setup({});
    await expect(INSTALL_PATHS[0]![1](t, files((yaml) => yaml.replace("produceTool: generate_image", "produceTool: absent_tool")))).rejects.toThrow(/absent_tool/);
    expect(await isInstalled(t)).toBe(false);
  });

  it("a server that needs no key is ready right after the install", async () => {
    const { t, owner } = await setup({});
    await INSTALL_PATHS[0]![1](t, files());
    expect(await status(owner)).toMatchObject({ usable: true, servers: [{ state: "ready" }] });
    expect(await cacheRows(t)).not.toEqual([]);
  });

  it("leaves a version 3 Template alone: nothing to discover, no state", async () => {
    const { t, fake, owner } = await setup();
    await t.action(internal.template_install_local.addFromGit, {
      projectId: PROJECT,
      files: (await import("../../../packages/agent-templates/src/__fixtures__/claw-package")).readClawPackageFixture("production"),
      gitOrigin: GIT_ORIGIN,
    });
    expect(fake.calls).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("mcpDiscoveryStates").collect())).toEqual([]);
    expect(await owner.query(api.mcp_discovery_state.productionStatus, { instanceId: PROJECT, templateId: "@acme/production" })).toMatchObject({ applicable: false, usable: true });
  });
});

describe("a linked folder saved again", () => {
  const link = INSTALL_PATHS[3]![1];

  it("does not call the server when the discovery-relevant declaration is unchanged, and does when it changed", async () => {
    const { t, fake } = await setup({});
    await link(t, files());
    const first = fake.calls.length;
    expect(first).toBeGreaterThan(0);
    await link(t, files((yaml) => yaml.replace("label: Generate an image", "label: Make an image")));
    expect(fake.calls).toHaveLength(first);
    await link(t, files((yaml) => yaml.replace("url: https://images.example.com/mcp", "url: https://images.example.com/mcp/v2")));
    expect(fake.calls.length).toBeGreaterThan(first);
  });

  it("does not call the server again for a server that wants credentials, until the declaration changes", async () => {
    const { t, fake } = await setup();
    await link(t, files());
    const first = fake.calls.length;
    await link(t, files());
    expect(fake.calls).toHaveLength(first);
  });

  it("is not blocked by a failing server when the declaration is unchanged", async () => {
    const { t, fake, owner } = await setup({});
    await link(t, files());
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("mcpDiscoveryStates").first())!;
      await ctx.db.patch(row._id, { state: "invalid_answer", message: "garbage" });
    });
    fake.options.unreachable = true;
    await expect(link(t, files((yaml) => yaml.replace("label: Generate an image", "label: Make an image")))).resolves.toBeDefined();
    expect(await status(owner)).toMatchObject({ usable: false, servers: [{ state: "invalid_answer" }] });
  });
});
