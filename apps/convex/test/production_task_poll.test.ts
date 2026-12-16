import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";
import { TASK_SHAPE as shape, stubTaskProductionMcp, type TaskMcpOptions } from "./helpers/native_production_mcp.helpers";

// A version 4 production followed by Task (ADR-111): `async` without `poll`. The seam: a Run awaiting its task, polled by the
// scheduler action against a fake MCP server of revision 2026-07-28 that serves `tasks/get`. The Run never sends the
// tool call again, and never reads a Task through the Agent.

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
  "../runs.ts": () => import("../runs.js"),
  "../runs_native_production.ts": () => import("../runs_native_production.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../runtime_commands_node.ts": () => import("../runtime_commands_node.js"),
  "../mission_dispatcher.ts": () => import("../mission_dispatcher.js"),
  "../mission_dispatcher_node.ts": () => import("../mission_dispatcher_node.js"),
  "../mcp_tool_schemas.ts": () => import("../mcp_tool_schemas.js"),
  "../mcp_discovery_state.ts": () => import("../mcp_discovery_state.js"),
  "../mcp_tool_refresh.ts": () => import("../mcp_tool_refresh.js"),
  "../project_templates.ts": () => import("../project_templates.js"),
  "../schedules.ts": () => import("../schedules.js"),
  "../recipe_save.ts": () => import("../recipe_save.js"),
};

type T = ReturnType<typeof convexTest>;

const PROJECT = "inst-task-poll";
const OWNER = "owner-task-poll";
const TYPE = "render_video";
const DRAFT = { kind: "video", caption: "Watch this", title: "A clip", tags: ["spring"] };

describe("following the task of a version 4 production", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installTemplateRegistry(
      [PROJECT],
      [
        fixtureTemplate(shape.templateId, {
          schemaVersion: 4,
          mcpServers: [{ name: shape.server, transport: "streamable-http", url: "https://video.example.com/mcp" }],
          missionTypes: [{ type: TYPE, kind: "creative", label: "Render a video", payload: "{}", agentsMd: "render_video.md", production: { server: shape.server, ...shape.production }, publish: { kind: "video" } }],
        } as never),
      ],
    );
  });
  afterEach(() => {
    restore();
    vi.unstubAllGlobals();
  });

  /** A Run that submitted its production and awaits the task: the state `markAwaitingJob` leaves, the task id being the job id. */
  async function setup(options: TaskMcpOptions = {}) {
    const t = convexTest(schema, modules);
    const mcp = stubTaskProductionMcp(shape, options);
    const { runId, missionId } = await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("projectAgents", {
        instanceId: PROJECT, templateId: shape.templateId, workspaceKey: "ws", openclawAgentName: "video", status: "active",
        mcpServerKeys: [], config: { apiKey: "key-task-poll" }, createdAt: now, updatedAt: now,
      });
      const missionId = await ctx.db.insert("missions", {
        ownerId: OWNER, instanceId: PROJECT, templateId: shape.templateId, type: TYPE, payload: {}, status: "doing", createdAt: now, updatedAt: now,
      });
      const runId = await ctx.db.insert("runs", {
        missionId, ownerId: OWNER, instanceId: PROJECT, templateId: shape.templateId, agentName: "video", sessionKey: `s-${missionId}`,
        status: "awaiting_job", dispatchedAt: now, createdAt: now, updatedAt: now,
      });
      await ctx.db.patch(runId, {
        mcpJob: { serverName: shape.server, jobId: "task-1", summary: "Submitted.", reviewQuestions: [], jobType: shape.production.produceTool, missionType: TYPE, publishableDraft: DRAFT },
        production: { manifest: { ...shape.recipe, [shape.production.idempotency.argument]: runId }, submitAttempts: 0, idempotencyKey: runId, fingerprint: "sha256:x" },
      });
      return { runId, missionId };
    });
    await t.mutation(internal.mcp_tool_schemas.recordDiscovery, {
      instanceId: PROJECT, templateId: shape.templateId,
      discovered: [{ server: shape.server, tools: shape.tools.map((tool) => ({ name: tool.name, inputSchemaJson: JSON.stringify(tool.inputSchema) })) }],
      states: [{ server: shape.server, state: "ready", declarationDigest: "digest" }],
    });
    return { t, mcp, runId, missionId };
  }
  const poll = (t: T) => t.action(internal.mission_dispatcher_node.pollExternalJobs, {});
  const runOf = (t: T, runId: Id<"runs">) => t.run(async (ctx) => (await ctx.db.get(runId))!);
  const code = (run: { errorMessage?: string | undefined }) => run.errorMessage?.split(":")[0];

  it("completes from the result inline in the task: one read, no tool call, the extension declared", async () => {
    const { t, mcp, runId, missionId } = await setup();
    await poll(t);

    expect(mcp.methods().filter((method) => method === "tasks/get")).toHaveLength(1);
    expect(mcp.methods()).not.toContain("tools/call");
    const read = mcp.seen.find((request) => request.method === "tasks/get")!;
    expect(read.params).toMatchObject({ taskId: "task-1" });
    expect(read.headers["mcp-name"]).toBe("task-1");
    const run = await runOf(t, runId);
    expect(run.status).toBe("completed");
    expect(run.result).toMatchObject({
      status: "needs_human_review",
      artifact: { kind: "video", external: { service: shape.server, id: "task-1" }, publishable: { ...DRAFT, videoUrl: "https://video.example.com/runs/task-1/outputs/final.mp4" } },
    });
    expect((await t.run(async (ctx) => ctx.db.get(missionId)))?.status).toBe("to_validate");
  });

  it("waits while the task works, and reads it again no sooner than the service asks", async () => {
    const { t, mcp, runId } = await setup({ outcome: (_task, n) => (n < 2 ? { status: "working", pollIntervalMs: 30_000 } : { status: "completed" }) });
    await poll(t);
    expect((await runOf(t, runId)).status).toBe("awaiting_job");
    await poll(t);
    expect(mcp.reads.get("task-1")).toBe(1);
    expect((await runOf(t, runId)).status).toBe("awaiting_job");

    await t.run(async (ctx) => ctx.db.patch(runId, { production: { ...(await ctx.db.get(runId))!.production!, callRetryNotBefore: Date.now() - 1 } }));
    await poll(t);
    expect(mcp.reads.get("task-1")).toBe(2);
    expect((await runOf(t, runId)).status).toBe("completed");
  });

  it("negotiates once and reads the task on the same negotiation", async () => {
    const { t, mcp, runId } = await setup({ outcome: (_task, n) => (n < 2 ? { status: "working" } : { status: "completed" }) });
    await poll(t);
    await t.run(async (ctx) => ctx.db.patch(runId, { production: { ...(await ctx.db.get(runId))!.production!, callRetryNotBefore: Date.now() - 1 } }));
    mcp.seen.length = 0;
    await poll(t);
    expect(mcp.methods()).toEqual(["tasks/get"]);
  });

  it("fails the Run with the message of the service when the task failed", async () => {
    const { t, runId } = await setup({ outcome: () => ({ status: "failed", statusMessage: "The scene could not be rendered." }) });
    await poll(t);
    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(code(run)).toBe("external_job_failed");
    expect(run.errorMessage).toContain("The scene could not be rendered.");
  });

  it("fails the Run with the error of the task when it has no status message", async () => {
    const { t, runId } = await setup({ outcome: () => ({ status: "failed" }) });
    await poll(t);
    expect((await runOf(t, runId)).errorMessage).toContain("Render failed");
  });

  it("fails the Run for a cancelled task", async () => {
    const { t, runId } = await setup({ outcome: () => ({ status: "cancelled" }) });
    await poll(t);
    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(code(run)).toBe("external_job_failed");
    expect(run.errorMessage).toContain("cancelled");
  });

  it("fails the Run when the task needs input: a Run answers no request", async () => {
    const { t, runId } = await setup({ outcome: () => ({ status: "input_required" }) });
    await poll(t);
    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(code(run)).toBe("task_input_required");
  });

  it("fails the Run when the task outlives its time-to-live", async () => {
    const { t, runId } = await setup({ ttlMs: 60_000, createdAt: new Date(Date.now() - 120_000).toISOString(), outcome: () => ({ status: "working" }) });
    await poll(t);
    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(code(run)).toBe("task_expired");
  });

  it("fails the Run for a completed task whose result is a tool error: `completed` in the protocol, failed for the Run", async () => {
    const { t, runId } = await setup({ outcome: () => ({ status: "completed", toolError: { errorCode: "prompt_refused", message: "The prompt was refused.", isRetryable: false } }) });
    await poll(t);
    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(code(run)).toBe("external_job_failed");
    expect(run.errorMessage).toContain("The prompt was refused.");
  });

  it("is retried under a new idempotency key when the failure is retryable, and the new task is followed", async () => {
    const { t, mcp, runId } = await setup({ outcome: (taskId) => (taskId === "task-1" ? { status: "failed", error: { code: -32000, message: "Busy", data: { isRetryable: true } } } : { status: "completed" }) });
    mcp.tasks.set(runId, { taskId: "task-1", args: "x" });
    await poll(t);
    expect((await runOf(t, runId)).status).toBe("awaiting_job");
    await t.run(async (ctx) => ctx.db.patch(runId, { production: { ...(await ctx.db.get(runId))!.production!, retryNotBefore: Date.now() - 1 } }));
    await poll(t);

    const sent = mcp.called(shape.production.produceTool);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.args[shape.production.idempotency.argument]).toBe(`${runId}:2`);
    expect((await runOf(t, runId)).mcpJob?.jobId).toBe("task-2");
    await poll(t);
    expect((await runOf(t, runId)).status).toBe("completed");
  });
});
