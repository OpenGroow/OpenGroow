import { afterEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import { offerTemplateUpdate } from "../template_registry_store";
import { readEffectiveToolSchema, readFingerprintHistory } from "../mcp_tool_schemas";
import { insertInstance } from "./instance_fixture";
import { stubToolsListMcp, type FakeTool, type FakeToolsMcp } from "./helpers/fake_tools_list_mcp.helpers";
import { SHAPES, changeProduceTool, pageCount, serveShape, shapeFiles, toolOf, type McpShape } from "./helpers/mcp_shapes.helpers";

// Schema refresh (ADR-094, #275): discovery runs again after the install, per Agent (instance + Template), and the cache
// keeps the fingerprint history. The seam is the public refresh action and the cache readers, against a fake MCP.
const PROJECT = "openclaw-refresh";
const OTHER_PROJECT = "openclaw-refresh-other";
const OWNER = { name: "Owner", email: "o@e.com", tokenIdentifier: "test|refresh", subject: "owner-refresh" };
const STRANGER = { name: "X", email: "x@e.com", tokenIdentifier: "test|x-refresh", subject: "stranger-refresh" };
const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../template_install_local.ts": () => import("../template_install_local.js"),
  "../mcp_discovery_state.ts": () => import("../mcp_discovery_state.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../project_templates.ts": () => import("../project_templates.js"),
  "../template_mcp_overrides.ts": () => import("../template_mcp_overrides.js"),
  "../schedules.ts": () => import("../schedules.js"),
  "../recipe_save.ts": () => import("../recipe_save.js"),
  "../mcp_tool_refresh.ts": () => import("../mcp_tool_refresh.js"),
  "../mcp_tool_schemas.ts": () => import("../mcp_tool_schemas.js"),
};
const GIT_ORIGIN = { repository: "https://github.com/example/image-generator", tag: "v1.0.0", archiveDigest: `sha256:${"a".repeat(64)}` };

describe.each(SHAPES)("refresh: $label", (shape: McpShape) => {
  const GENERATE = toolOf(shape, shape.produceTool);
  const OTHER = toolOf(shape, shape.otherTool);
  const PRODUCE = shape.produceTool;
  // The server now answers these tools only, not the recording.
  const serveOnly = (fake: FakeToolsMcp, tools: FakeTool[]) => Object.assign(fake.options, { pages: undefined, pageSize: undefined, tools });
  const TEMPLATE = shape.templateId;
  const SERVER = shape.server;
  const generic = () => shapeFiles(shape);
  async function setup() {
    const fake = stubToolsListMcp(serveShape(shape));
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const now = new Date().toISOString();
      await insertInstance(ctx, { jobId: "job-r", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: now, openclawId: PROJECT, updatedAt: now, userId: OWNER.subject });
      await insertInstance(ctx, { jobId: "job-r2", status: "running", createdAt: now, openclawId: OTHER_PROJECT, updatedAt: now, userId: STRANGER.subject });
      const ms = Date.now();
      await ctx.db.insert("projectAgents", {
        instanceId: PROJECT, templateId: TEMPLATE, status: "active", workspaceKey: "ws-r", openclawAgentName: "images",
        mcpServerKeys: [], config: { apiKey: "agent-key-123" }, createdAt: ms, updatedAt: ms,
      });
    });
    await t.action(internal.template_install_local.addFromGit, { projectId: PROJECT, files: generic(), gitOrigin: GIT_ORIGIN });
    fake.calls.length = 0;
    return { t, fake, owner: t.withIdentity(OWNER), stranger: t.withIdentity(STRANGER) };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  const key = (tool: string) => ({ instanceId: PROJECT, templateId: TEMPLATE, server: SERVER, tool });
  // Stored schemas hold `$` keys in text only; the readers' answers cross `t.run` as JSON.
  const effective = async (t: Setup["t"], tool: string) =>
    JSON.parse(await t.run(async (ctx) => JSON.stringify(await readEffectiveToolSchema(ctx, key(tool))))) as Awaited<ReturnType<typeof readEffectiveToolSchema>>;
  const history = (t: Setup["t"], tool: string) => t.run((ctx) => readFingerprintHistory(ctx, key(tool)));
  const rows = (t: Setup["t"]) => t.run(async (ctx) => (await ctx.db.query("mcpToolSchemas").collect()).map(({ _id, ...row }) => row));
  const refresh = (owner: Setup["owner"]) => owner.action(api.mcp_tool_refresh.refreshProductionTools, { instanceId: PROJECT, templateId: TEMPLATE });


  async function setupOverrides() {
    const fake = stubToolsListMcp(serveShape(shape));
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const now = new Date().toISOString();
      await insertInstance(ctx, { jobId: "job-ro", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: now, openclawId: PROJECT, updatedAt: now, userId: OWNER.subject });
    });
    const files = shapeFiles(shape, { withOverrides: true });
    await t.action(internal.template_install_local.addFromGit, { projectId: PROJECT, files, gitOrigin: GIT_ORIGIN });
    return { t, fake, owner: t.withIdentity(OWNER) };
  }
  const refreshOverrides = (owner: Setup["owner"]) => owner.action(api.mcp_tool_refresh.refreshProductionTools, { instanceId: PROJECT, templateId: TEMPLATE });
  const stored = (t: Setup["t"]) => t.run(async (ctx) => (await ctx.db.query("mcpToolSchemas").collect()).find((row) => row.tool === PRODUCE)!);

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("manual refresh of the tool schema cache", () => {
    it("is scoped to one Agent: it asks that Agent's production server and refuses a user who does not own the Project", async () => {
      const { fake, owner, stranger } = await setup();
      expect(await refresh(owner)).toEqual({ status: "ok", changed: [] });
      const pages = pageCount(shape);
      expect(fake.calls.map((c) => c.method)).toEqual(Array(pages).fill("tools/list"));
      await expect(refresh(stranger)).rejects.toThrow();
      expect(fake.calls).toHaveLength(pages);
    });

    it("writes nothing when the schemas are unchanged", async () => {
      const { t, owner } = await setup();
      const before = await rows(t);
      const historyBefore = await history(t, PRODUCE);
      expect(await refresh(owner)).toEqual({ status: "ok", changed: [] });
      expect(await rows(t)).toEqual(before);
      expect(await history(t, PRODUCE)).toEqual(historyBefore);
    });

    it("records the new fingerprint beside the previous one when a schema changed, and leaves other tools alone", async () => {
      const { t, fake, owner } = await setup();
      const first = (await effective(t, PRODUCE))!.fingerprint;
      Object.assign(fake.options, changeProduceTool(shape, { outputSchema: { type: "object", properties: { imageUrl: { type: "string" }, seed: { type: "number" } } } }));

      expect(await refresh(owner)).toEqual({ status: "ok", changed: [PRODUCE] });
      const second = (await effective(t, PRODUCE))!.fingerprint;
      expect(second).not.toBe(first);
      expect(await history(t, PRODUCE)).toEqual([
        expect.objectContaining({ fingerprint: first }),
        expect.objectContaining({ fingerprint: second, previousFingerprint: first }),
      ]);
      expect(await history(t, shape.otherTool)).toHaveLength(1);
    });

    it("keeps the cache and reports the error when the server cannot be read", async () => {
      const { t, fake, owner } = await setup();
      const before = await rows(t);
      fake.options.unreachable = true;
      expect(await refresh(owner)).toMatchObject({ status: "error", code: "mcp_discovery_failed", retryable: true });
      fake.options.unreachable = false;
      fake.options.garbage = true;
      expect(await refresh(owner)).toMatchObject({ status: "error", code: "mcp_discovery_failed", retryable: false });
      fake.options.garbage = false;
      serveOnly(fake, [OTHER]);
      expect(await refresh(owner)).toMatchObject({ status: "error", code: "mcp_tool_missing" });
      expect(await rows(t)).toEqual(before);
    });

    it("sends the Agent's apiKey to the server and never stores it", async () => {
      const { t, fake, owner } = await setup();
      await refresh(owner);
      expect(fake.calls[0]!.headers.authorization).toBe("Bearer agent-key-123");
      expect(JSON.stringify([await rows(t), await t.run((ctx) => ctx.db.query("mcpToolSchemaHistory").collect())])).not.toContain("agent-key-123");
    });

    it("keeps the override as the effective schema and records the new native schema beside it", async () => {
      const { t, fake, owner } = await setupOverrides();
      const before = await stored(t);
      expect(before.inputOrigin).toBe("override");
      Object.assign(fake.options, changeProduceTool(shape, { inputSchema: { type: "object", properties: { prompt: { type: "string" }, other: { type: "number" } } } }));
      expect(await refreshOverrides(owner)).toEqual({ status: "ok", changed: [PRODUCE] });
      const after = await stored(t);
      expect(after.inputOrigin).toBe("override");
      expect(after.effectiveInputSchemaJson).toBe(before.effectiveInputSchemaJson);
      expect(after.nativeFingerprint).not.toBe(before.nativeFingerprint);
      expect(after.fingerprint).toBe(before.fingerprint);
    });

    it("fails and keeps the previous cache when an override names a tool the server no longer lists", async () => {
      const { t, fake, owner } = await setupOverrides();
      const before = await stored(t);
      serveOnly(fake, [{ name: "other_tool", inputSchema: { type: "object" } }]);
      expect(await refreshOverrides(owner)).toMatchObject({ status: "error", code: "mcp_tool_missing" });
      expect(await stored(t)).toEqual(before);
    });

    it("fails and keeps the cache when the declared override files cannot be read, instead of wiping the overrides", async () => {
      const { t, owner } = await setupOverrides();
      const before = await stored(t);
      await t.run(async (ctx) => {
        for (const file of await ctx.db.query("templateFiles").collect()) if (file.path.startsWith("schemas/")) await ctx.db.delete(file._id);
        // A package's files change only with its digest: the corrupted install is not served from the Template cache.
        for (const row of await ctx.db.query("installedTemplates").collect()) await ctx.db.patch(row._id, { digest: `${row.digest}-corrupted` });
      });
      expect(await refreshOverrides(owner)).toMatchObject({ status: "error", retryable: false });
      expect(await stored(t)).toEqual(before);
    });

    it("is scheduled by a confirmed Template update (applyUpdate hook), best effort", async () => {
      const { t, owner } = await setup();
      await t.run((ctx) => offerTemplateUpdate(ctx, { projectId: PROJECT, files: shapeFiles(shape, { version: "2.0.0" }), origin: "git", gitOrigin: { ...GIT_ORIGIN, tag: "v2.0.0" } }));
      await owner.mutation(api.project_templates.applyUpdate, { projectId: PROJECT, templateId: TEMPLATE, version: "2.0.0" });
      const scheduled = await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((job) => ({ name: job.name, args: job.args })));
      expect(scheduled).toContainEqual({ name: "mcp_tool_refresh:refreshTemplateTools", args: [{ instanceId: PROJECT, templateId: TEMPLATE }] });
    });

    it("is what activation and update schedule: the internal refresh does the same as the manual one", async () => {
      const { t, fake } = await setup();
      Object.assign(fake.options, changeProduceTool(shape, { inputSchema: { type: "object", properties: { prompt: { type: "string" }, n: { type: "number" } } } }));
      expect(await t.action(internal.mcp_tool_refresh.refreshTemplateTools, { instanceId: PROJECT, templateId: TEMPLATE })).toEqual({ status: "ok", changed: [PRODUCE] });
      expect(await history(t, PRODUCE)).toHaveLength(2);
    });
  });
});
