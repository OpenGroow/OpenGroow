import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";
import { NATIVE_SHAPES, stubNativeProductionMcp, type NativeMcpOptions, type NativeShape } from "./helpers/native_production_mcp.helpers";
import { substituteJobId } from "../mission_dispatcher/native_poll";

// The asynchronous contract of a version 4 production, as the Template declares it (ADR-094, #284). The seam: a Run awaiting
// its job, polled by the scheduler action against a fake native MCP built from recorded answers. The same tests run over every
// shape (the native video MCP and the demo video MCP); the engine has no code path per MCP.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../commands.ts": () => import("../commands"),
  "../commands_node.ts": () => import("../commands_node"),
  "../connect_tickets.ts": () => import("../connect_tickets"),
  "../connect_tickets_node.ts": () => import("../connect_tickets_node"),
  "../events.ts": () => import("../events"),
  "../health.ts": () => import("../health"),
  "../http.ts": () => import("../http"),
  "../instances.ts": () => import("../instances"),
  "../instances_node.ts": () => import("../instances_node"),
  "../missions.ts": () => import("../missions"),
  "../runs.ts": () => import("../runs"),
  "../runs_native_production.ts": () => import("../runs_native_production"),
  "../project_agents.ts": () => import("../project_agents"),
  "../project_agents_node.ts": () => import("../project_agents_node"),
  "../runtime_commands_node.ts": () => import("../runtime_commands_node"),
  "../mission_dispatcher.ts": () => import("../mission_dispatcher"),
  "../mission_dispatcher_node.ts": () => import("../mission_dispatcher_node"),
  "../mcp_tool_schemas.ts": () => import("../mcp_tool_schemas"),
  "../mcp_discovery_state.ts": () => import("../mcp_discovery_state"),
  "../mcp_tool_refresh.ts": () => import("../mcp_tool_refresh"),
  "../project_templates.ts": () => import("../project_templates"),
  "../schedules.ts": () => import("../schedules"),
  "../recipe_save.ts": () => import("../recipe_save"),
};

type T = ReturnType<typeof convexTest>;
type Json = Record<string, unknown>;

const PROJECT = "inst-native-poll";
const OWNER = "owner-native-poll";
const TYPE = "render_video";
const DRAFT = { kind: "video", caption: "Watch this", title: "A clip", tags: ["spring"] };

describe("substituteJobId", () => {
  it("replaces {jobId} recursively and nothing else", () => {
    expect(substituteJobId({ id: "{jobId}", nested: [{ ref: "run-{jobId}" }], other: "{runId}", n: 3 }, "j1")).toEqual({
      id: "j1",
      nested: [{ ref: "run-j1" }],
      other: "{runId}",
      n: 3,
    });
  });
});

describe.each(NATIVE_SHAPES.map((shape) => [shape.label, shape] as const))("following the job of a version 4 production on %s", (_label, shape) => {
  let restore: () => void;
  const register = (change: (async: Json) => Json = (a) => a, artifactPath = "/structuredContent/videoUrl", schemaVersion = 4, kind = "video") => {
    restore?.();
    const production = { ...shape.production, async: change(structuredClone(shape.production.async)), artifactOutputs: [{ path: artifactPath, kind }] };
    restore = installTemplateRegistry(
      [PROJECT],
      [
        fixtureTemplate(shape.templateId, {
          schemaVersion,
          mcpServers: [{ name: shape.server, transport: "streamable-http", url: "https://video.example.com/mcp" }],
          missionTypes: [{ type: TYPE, kind: "creative", label: "Render a video", payload: "{}", agentsMd: "render_video.md", production: { server: shape.server, ...production }, publish: { kind } }],
        } as never),
      ],
    );
  };
  beforeEach(() => register());
  afterEach(() => {
    restore();
    vi.unstubAllGlobals();
  });

  /** A Run that submitted its production and awaits the job: the state `markAwaitingJob` leaves. */
  async function setup(options: NativeMcpOptions = {}, withDraft = true) {
    const t = convexTest(schema, modules);
    const mcp = stubNativeProductionMcp(shape, options);
    const { runId, missionId } = await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("projectAgents", {
        instanceId: PROJECT, templateId: shape.templateId, workspaceKey: "ws", openclawAgentName: "video", status: "active",
        mcpServerKeys: [], config: { apiKey: "key-native-poll" }, createdAt: now, updatedAt: now,
      });
      const missionId = await ctx.db.insert("missions", {
        ownerId: OWNER, instanceId: PROJECT, templateId: shape.templateId, type: TYPE, payload: {}, status: "doing", createdAt: now, updatedAt: now,
      });
      const runId = await ctx.db.insert("runs", {
        missionId, ownerId: OWNER, instanceId: PROJECT, templateId: shape.templateId, agentName: "video", sessionKey: `s-${missionId}`,
        status: "awaiting_job", dispatchedAt: now, createdAt: now, updatedAt: now,
      });
      await ctx.db.patch(runId, {
        mcpJob: { serverName: shape.server, jobId: "job-1", summary: "Submitted.", reviewQuestions: [], jobType: shape.production.produceTool, missionType: TYPE, ...(withDraft ? { publishableDraft: DRAFT } : {}) },
        production: { manifest: { ...shape.recipe, [shape.production.idempotency.argument]: runId }, submitAttempts: 0, idempotencyKey: runId, fingerprint: "sha256:x" },
      });
      return { runId, missionId };
    });
    // The stored schema a resubmission is checked against, as the install leaves it.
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
  const settle = (t: T, runId: Id<"runs">) => t.run(async (ctx) => ctx.db.patch(runId, { production: { ...(await ctx.db.get(runId))!.production!, retryNotBefore: Date.now() - 1 } }));

  const { poll: pollDeclaration, result: resultDeclaration } = shape.production.async as { poll: { tool: string }; result: { tool: string } };

  describe.each([
    ["older revisions", "legacy", ["server/discover", "initialize", "notifications/initialized", "tools/call"], ["initialize", "notifications/initialized", "tools/call"]],
    ["2026-07-28", "modern", ["server/discover", "tools/call"], ["tools/call"]],
  ] as const)("against a server of the %s", (_name, generation, first, later) => {
    it("follows the job to its video, negotiating the protocol once", async () => {
      const { t, mcp, runId } = await setup({ generation, outcome: (_jobId, n) => (n < 3 ? "running" : "completed") });
      const tick = async () => {
        mcp.seen.length = 0;
        await poll(t);
        return mcp.seen.map((request) => request.method);
      };

      expect(await tick()).toEqual(first);
      expect(await tick()).toEqual(later);
      // The completed job is read with one more call: the result tool.
      expect(await tick()).toEqual([...later, "tools/call"]);
      expect((await runOf(t, runId)).status).toBe("completed");
    });
  });

  it("waits, and negotiates again, when the server no longer accepts what the last tick negotiated", async () => {
    const { t, mcp, runId } = await setup({ outcome: () => "running" });
    await poll(t);
    expect((await runOf(t, runId)).mcpPeer).toBeDefined();
    const server = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Unsupported protocol version", { status: 400 })));

    await poll(t);

    const run = await runOf(t, runId);
    expect(run.status).toBe("awaiting_job");
    expect(run.mcpPeer).toBeUndefined();
    vi.stubGlobal("fetch", server);
    mcp.seen.length = 0;
    await poll(t);
    expect(mcp.seen.map((request) => request.method)).toContain("server/discover");
  });

  it("refuses an archived production contract before polling its persisted job", async () => {
    register(undefined, undefined, 3);
    const { t, mcp, runId } = await setup();

    await poll(t);

    expect(code(await runOf(t, runId))).toBe("production_version_unsupported");
    expect(mcp.calls).toEqual([]);
  });

  it("never polls a job from a retired Run under a newly installed native Template", async () => {
    const { t, mcp, runId } = await setup();
    await t.run((ctx) => ctx.db.patch(runId, { production: { manifest: {}, submitAttempts: 0 } }));

    await poll(t);

    expect(code(await runOf(t, runId))).toBe("production_version_unsupported");
    expect(mcp.calls).toEqual([]);
  });

  it("polls with only {jobId} substituted, reads the result, merges the Publishable and completes as needs_human_review", async () => {
    const { t, mcp, runId, missionId } = await setup();
    await poll(t);

    expect(mcp.called(pollDeclaration.tool).map((call) => call.args)).toEqual([{ jobId: "job-1" }]);
    expect(mcp.called(resultDeclaration.tool).map((call) => call.args)).toEqual([{ jobId: "job-1" }]);
    expect(mcp.called(shape.production.produceTool)).toEqual([]);
    const run = await runOf(t, runId);
    const videoUrl = (shape.answers.result as { videoUrl: string }).videoUrl.replaceAll("{jobId}", "job-1");
    expect(run.status).toBe("completed");
    expect(run.result).toMatchObject({
      status: "needs_human_review",
      artifact: { kind: "video", external: { service: shape.server, id: "job-1" }, publishable: { ...DRAFT, videoUrl } },
    });
    expect((await t.run(async (ctx) => ctx.db.get(missionId)))?.status).toBe("to_validate");
  });

  it.each([
    ["image", { imageUrl: "https://example.com/image.png" }],
    ["carousel", { slideUrls: ["https://example.com/1.png", "https://example.com/2.png"] }],
  ])("completes native %s from a structured artifact", async (kind, media) => {
    register(undefined, "/structuredContent", 4, kind);
    const variants = { instagram: { ...media, caption: "Platform caption" } };
    const outputs = { "portrait-4x5": { ...media, width: 1080, height: 1350 } };
    const { t, runId, missionId } = await setup({ resultAnswer: { runId: "job-1", outputs, variants } }, false);
    await poll(t);
    expect(await runOf(t, runId)).toMatchObject({ status: "completed", result: {
      artifact: { kind, publishable: { kind, variants, metadata: { outputs } } },
    } });
    expect(await t.run((ctx) => ctx.db.get(missionId))).toMatchObject({ status: "to_validate" });
  });

  it("uses a format-only image as default media", async () => {
    register(undefined, "/structuredContent", 4, "image");
    const imageUrl = "https://example.com/image.png";
    const outputs = { "square-1x1": { imageUrl, width: 1080, height: 1080 } };
    const { t, runId } = await setup({ resultAnswer: { outputs, variants: {} } }, false);
    await poll(t);
    expect(await runOf(t, runId)).toMatchObject({
      status: "completed", result: { artifact: { publishable: { kind: "image", imageUrl } } },
    });
  });

  it("rejects malformed visual media from a successful job", async () => {
    register(undefined, "/structuredContent", 4, "carousel");
    const { t, runId } = await setup({ resultAnswer: { variants: { instagram: { slideUrls: [] } } } }, false);
    await poll(t);
    const run = await runOf(t, runId);
    expect(code(run)).toBe("production_contract_error");
    expect(run.errorMessage).toContain("slideUrls");
  });

  it("waits while the job runs, and resumes with a persisted job id without submitting again", async () => {
    const { t, mcp, runId } = await setup({ outcome: (_job, n) => (n < 3 ? "running" : "completed") });
    await poll(t);
    await poll(t);
    expect((await runOf(t, runId)).status).toBe("awaiting_job");
    expect(mcp.called(resultDeclaration.tool)).toEqual([]);

    await poll(t);
    expect((await runOf(t, runId)).status).toBe("completed");
    expect(mcp.called(shape.production.produceTool)).toEqual([]);
  });

  it("leaves the Run waiting when the service cannot be reached, and times it out when its budget is spent", async () => {
    const { t, runId } = await setup({ pollUnreachable: 2 });
    await poll(t);
    expect((await runOf(t, runId)).status).toBe("awaiting_job");

    await t.run(async (ctx) => ctx.db.patch(runId, { dispatchedAt: 1 }));
    await poll(t);
    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(code(run)).toBe("timeout");
    expect(run.errorMessage).toContain("fetch failed");
  });

  it("keeps what the service last answered when a later tick makes no call, and forgets it once the service answers", async () => {
    const { t, runId } = await setup({ outcome: () => "running" });
    const server = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Render farm is down", { status: 503 })));
    await poll(t);
    expect((await runOf(t, runId)).lastPollError).toContain("Render farm is down");

    vi.stubGlobal("fetch", server);
    await poll(t);
    expect((await runOf(t, runId)).lastPollError).toBeUndefined();

    vi.stubGlobal("fetch", vi.fn(async () => new Response("Render farm is down", { status: 503 })));
    await poll(t);
    await t.run(async (ctx) => ctx.db.patch(runId, { dispatchedAt: 1, production: { ...(await ctx.db.get(runId))!.production!, callRetryNotBefore: Date.now() + 60_000 } }));
    await poll(t);
    const run = await runOf(t, runId);
    expect(code(run)).toBe("timeout");
    expect(run.errorMessage).toContain("Render farm is down");
  });

  it("takes the Artifact Output from the terminal poll answer when no result tool is declared", async () => {
    register(({ result: _result, ...rest }) => rest, "/structuredContent/videoUrl");
    const { t, mcp, runId } = await setup({ pollAnswer: { status: "completed", videoUrl: "https://video.example.com/final.mp4" } });
    await poll(t);

    expect(mcp.called(resultDeclaration.tool)).toEqual([]);
    expect((await runOf(t, runId)).result).toMatchObject({ artifact: { publishable: { ...DRAFT, videoUrl: "https://video.example.com/final.mp4" } } });
  });

  describe("a failed job", () => {
    const failed = (extra: Json) => ({ outcome: (job: string) => (job === "job-1" ? ("failed" as const) : ("completed" as const)), failure: { ...(shape.answers.poll.failed.failure as Json), ...extra } });
    const withoutRetryFlag = () => {
      const { isRetryable: _drop, ...rest } = shape.answers.poll.failed.failure as Json;
      return rest;
    };

    it("is final, with the failure read generically, when isRetryable is false or absent", async () => {
      for (const failure of [{ ...(shape.answers.poll.failed.failure as Json), isRetryable: false }, withoutRetryFlag()]) {
        const { t, mcp, runId } = await setup({ outcome: () => "failed", failure });
        await poll(t);
        const run = await runOf(t, runId);
        expect(run.status).toBe("failed");
        expect(code(run)).toBe("external_job_failed");
        expect(run.errorMessage).toContain((shape.answers.poll.failed.failure as { message: string }).message);
        expect(mcp.called(shape.production.produceTool)).toEqual([]);
        vi.unstubAllGlobals();
      }
    });

    it("is final when the job was cancelled because its project was suspended, without waiting for the timeout", async () => {
      const cancelled = { jobId: "job-1", status: "cancelled", failure: { errorCode: "project_suspended", message: "The project is suspended.", isRetryable: false } };
      const { t, mcp, runId } = await setup({ pollAnswer: cancelled });
      await poll(t);
      const run = await runOf(t, runId);
      expect(run.status).toBe("failed");
      expect(code(run)).toBe("external_job_failed");
      expect(run.errorMessage).toContain("project_suspended");
      expect(mcp.called(shape.production.produceTool)).toEqual([]);
    });

    it("is retried once under a new idempotency key, same arguments, when isRetryable is true, then completes", async () => {
      const { t, mcp, runId } = await setup(failed({ isRetryable: true }));
      mcp.jobs.set(runId, { jobId: "job-1", args: "x" });
      await poll(t);
      expect((await runOf(t, runId)).status).toBe("awaiting_job");
      await settle(t, runId);
      await poll(t);

      const sent = mcp.called(shape.production.produceTool);
      expect(sent).toHaveLength(1);
      const argument = shape.production.idempotency.argument;
      expect(sent[0]!.args[argument]).toBe(`${runId}:2`);
      expect({ ...sent[0]!.args, [argument]: undefined }).toEqual({ ...shape.recipe, [argument]: undefined });
      const run = await runOf(t, runId);
      expect(run.mcpJob?.jobId).toBe("job-2");
      expect(run.production?.jobAttempts).toBe(2);

      await poll(t);
      expect((await runOf(t, runId)).status).toBe("completed");
    });

    it("never sends the new attempt again after an HTTP 400, whatever was negotiated before", async () => {
      const { t, mcp, runId } = await setup(failed({ isRetryable: true }));
      await poll(t);
      expect((await runOf(t, runId)).mcpPeer).toBeDefined();
      await settle(t, runId);
      mcp.options.produceStatus = 400;
      await poll(t);
      await poll(t);

      expect(mcp.called(shape.production.produceTool)).toHaveLength(1);
      const run = await runOf(t, runId);
      expect(run.status).toBe("failed");
      expect(code(run)).toBe("external_job_failed");
      expect(run.errorMessage).toContain("HTTP 400");
    });

    it("is retried a bounded number of times", async () => {
      const { t, mcp, runId } = await setup({ outcome: () => "failed", failure: { ...(shape.answers.poll.failed.failure as Json), isRetryable: true } });
      for (let i = 0; i < 12; i += 1) {
        await poll(t);
        if ((await runOf(t, runId)).status === "failed") break;
        await settle(t, runId);
      }
      const run = await runOf(t, runId);
      expect(run.status).toBe("failed");
      expect(code(run)).toBe("external_job_failed");
      expect(mcp.called(shape.production.produceTool)).toHaveLength(2);
    });

    it("is read from an error envelope of the poll tool, and not retried without isRetryable", async () => {
      const { t, runId } = await setup({ pollRefusal: { isError: true, errorCategory: "not_found", errorCode: "job_not_found", message: "Job not found" } });
      await poll(t);
      const run = await runOf(t, runId);
      expect(code(run)).toBe("external_job_failed");
      expect(run.errorMessage).toContain("Job not found");
    });
  });

  describe("a contract error", () => {
    it("is raised when the status is missing from the poll answer", async () => {
      const { t, runId } = await setup({ pollAnswer: { jobId: "job-1" } });
      await poll(t);
      const run = await runOf(t, runId);
      expect(run.status).toBe("failed");
      expect(code(run)).toBe("production_contract_error");
      expect(run.errorMessage).toContain("/structuredContent/status");
    });

    it("is raised when the Artifact Output pointer finds nothing in the result", async () => {
      const { t, runId } = await setup({ resultAnswer: { jobId: "job-1" } });
      await poll(t);
      const run = await runOf(t, runId);
      expect(code(run)).toBe("production_contract_error");
      expect(run.errorMessage).toContain("/structuredContent/videoUrl");
    });

    it("is raised when the Artifact Output is not a string", async () => {
      const { t, runId } = await setup({ resultAnswer: { videoUrl: 42 } });
      await poll(t);
      expect(code(await runOf(t, runId))).toBe("production_contract_error");
    });
  });

  it("fails an invalid Publishable (the video merged with a draft the kind refuses) instead of reaching review", async () => {
    const { t, runId } = await setup();
    await t.run(async (ctx) => {
      const run = (await ctx.db.get(runId))!;
      await ctx.db.patch(runId, { mcpJob: { ...run.mcpJob!, publishableDraft: { kind: "video" } } });
    });
    await poll(t);
    const run = await runOf(t, runId);
    expect(run.status).toBe("failed");
    expect(code(run)).toBe("external_job_poll_failed");
  });
});
