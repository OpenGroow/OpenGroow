import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";
import { NATIVE_SHAPES, stubNativeProductionMcp, type NativeMcpOptions } from "./helpers/native_production_mcp.helpers";

// A produced video stays viewable in Review after its signed URL expired (ADR-094, #285): Review asks the DECLARED result
// tool for a fresh URL, with the persisted job id, without restarting the production. Same tests over every recorded shape.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../commands.ts": () => import("../commands.js"),
  "../commands_node.ts": () => import("../commands_node.js"),
  "../connect_tickets.ts": () => import("../connect_tickets.js"),
  "../connect_tickets_node.ts": () => import("../connect_tickets_node.js"),
  "../events.ts": () => import("../events.js"),
  "../health.ts": () => import("../health.js"),
  "../http.ts": () => import("../http.js"),
  "../instances.ts": () => import("../instances.js"),
  "../instances_node.ts": () => import("../instances_node.js"),
  "../missions.ts": () => import("../missions.js"),
  "../missions_node.ts": () => import("../missions_node.js"),
  "../mcp_tool_schemas.ts": () => import("../mcp_tool_schemas.js"),
  "../runs.ts": () => import("../runs.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../runtime_commands_node.ts": () => import("../runtime_commands_node.js"),
};

const PROJECT = "inst-refresh";
const OWNER = { name: "Owner", email: "o@e.com", tokenIdentifier: "test|refresh", subject: "owner-refresh" };
const OTHER = { name: "Other", email: "x@e.com", tokenIdentifier: "test|other-refresh", subject: "other-refresh" };
const TYPE = "render_video";

describe.each(NATIVE_SHAPES.map((shape) => [shape.label, shape] as const))("refreshing the video of a Mission on %s", (_label, shape) => {
  let restore: () => void;
  const register = (change: (async: Record<string, unknown>) => Record<string, unknown> = (a) => a) => {
    restore?.();
    restore = installTemplateRegistry(
      [PROJECT],
      [
        fixtureTemplate(shape.templateId, {
          schemaVersion: 4,
          mcpServers: [{ name: shape.server, transport: "streamable-http", url: "https://video.example.com/mcp" }],
          missionTypes: [
            {
              type: TYPE, kind: "creative", label: "Render a video", payload: "{}", agentsMd: "render_video.md",
              production: { server: shape.server, ...shape.production, async: change(structuredClone(shape.production.async)) },
              publish: { kind: "video" },
            },
          ],
        } as never),
      ],
    );
  };
  beforeEach(() => register());
  afterEach(() => {
    restore();
    vi.unstubAllGlobals();
  });

  async function setup(options: NativeMcpOptions = {}) {
    const t = convexTest(schema, modules);
    const mcp = stubNativeProductionMcp(shape, options);
    const missionId = await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("projectAgents", {
        instanceId: PROJECT, templateId: shape.templateId, workspaceKey: "ws", openclawAgentName: "video", status: "active",
        mcpServerKeys: [], config: { apiKey: "key-refresh" }, createdAt: now, updatedAt: now,
      });
      const missionId = await ctx.db.insert("missions", {
        ownerId: OWNER.subject, instanceId: PROJECT, templateId: shape.templateId, type: TYPE, payload: {}, status: "to_validate", createdAt: now, updatedAt: now,
      });
      const runId = await ctx.db.insert("runs", {
        missionId, ownerId: OWNER.subject, instanceId: PROJECT, templateId: shape.templateId, agentName: "video", sessionKey: `s-${missionId}`,
        status: "completed", dispatchedAt: now, createdAt: now, updatedAt: now,
        production: { manifest: shape.recipe, submitAttempts: 0, fingerprint: "native-tool-fingerprint" },
        mcpJob: { serverName: shape.server, jobId: "job-7", summary: "Done.", reviewQuestions: [], jobType: shape.production.produceTool, missionType: TYPE },
      });
      await ctx.db.patch(missionId, { lastResultRunId: runId });
      return missionId;
    });
    return { t, mcp, missionId, as: t.withIdentity(OWNER) };
  }

  it("asks the declared result tool for a fresh URL with the persisted job id, and does not restart the production", async () => {
    const { mcp, missionId, as } = await setup();
    const answer = await as.action(api.missions_node.refreshProducedVideo, { missionId });

    const fresh = (shape.answers.result as { videoUrl: string }).videoUrl.replaceAll("{jobId}", "job-7");
    expect(answer).toMatchObject({ status: "refreshed", url: fresh });
    const resultTool = (shape.production.async as { result: { tool: string } }).result.tool;
    expect(mcp.calls.map((call) => [call.tool, call.args])).toEqual([[resultTool, { jobId: "job-7" }]]);
    expect(mcp.called(shape.production.produceTool)).toEqual([]);
  });

  it("hands over the expiry only when the same answer exposes it, read generically", async () => {
    const { missionId, as } = await setup();
    const answer = await as.action(api.missions_node.refreshProducedVideo, { missionId });
    const expiresAt = (shape.answers.result as { expiresAt?: string }).expiresAt;
    if (expiresAt === undefined) expect(answer).not.toHaveProperty("expiresAt");
    else expect(answer).toMatchObject({ expiresAt });
  });

  it("does not reuse the poll tool when no result tool is declared: the link is reported as expired", async () => {
    register(({ result: _result, ...rest }) => rest);
    const { mcp, missionId, as } = await setup();
    const answer = await as.action(api.missions_node.refreshProducedVideo, { missionId });

    expect(answer).toMatchObject({ status: "unavailable" });
    expect((answer as { message: string }).message).toMatch(/expired/i);
    expect(mcp.calls).toEqual([]);
  });

  it("refuses a result from another Mission even when the owner can read both Missions", async () => {
    const { t, missionId, as, mcp } = await setup();
    await t.run(async (ctx) => {
      const mission = (await ctx.db.get(missionId))!;
      const other = await ctx.db.insert("missions", {
        ownerId: OWNER.subject, instanceId: PROJECT, templateId: shape.templateId, type: TYPE, payload: {},
        status: "to_validate", createdAt: Date.now(), updatedAt: Date.now(),
      });
      await ctx.db.patch(mission.lastResultRunId!, { missionId: other });
    });
    expect(await as.action(api.missions_node.refreshProducedVideo, { missionId })).toMatchObject({ status: "unavailable" });
    expect(mcp.calls).toEqual([]);
  });

  it("explains an unreachable service or a refused call without throwing", async () => {
    for (const options of [{ unreachable: true }, { resultRefusal: { isError: true, errorCode: "not_found", message: "Video no longer available", isRetryable: false } }] as NativeMcpOptions[]) {
      const { missionId, as } = await setup(options);
      const answer = await as.action(api.missions_node.refreshProducedVideo, { missionId });
      expect(answer).toMatchObject({ status: "unavailable" });
      expect((answer as { message: string }).message).not.toBe("");
      vi.unstubAllGlobals();
    }
  });

  it("explains an answer that holds no URL at the declared pointer", async () => {
    const { missionId, as } = await setup({ resultAnswer: { jobId: "job-7" } });
    const answer = await as.action(api.missions_node.refreshProducedVideo, { missionId });
    expect(answer).toMatchObject({ status: "unavailable" });
  });

  it("refuses another user, and reports a Mission with no production Run", async () => {
    const { t, missionId } = await setup();
    await expect(t.withIdentity(OTHER).action(api.missions_node.refreshProducedVideo, { missionId })).rejects.toThrow(/Forbidden/);
    await t.run(async (ctx) => ctx.db.patch(missionId, { lastResultRunId: undefined }));
    const answer = await t.withIdentity(OWNER).action(api.missions_node.refreshProducedVideo, { missionId });
    expect(answer).toMatchObject({ status: "unavailable" });
  });
});
