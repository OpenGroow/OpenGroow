import { mcpAnswering } from "./helpers/fake_mcp_server.helpers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { mergePublishResource } from "../mission_dispatcher/publish_resource";
import { decideReconciliation } from "../mission_dispatcher/reconciliation";
import { buildMissionReviewProjection } from "../mission_review";
import { fixtureTemplate, useTemplateRegistry } from "./helpers/template_registry.helpers";
import type { AgentManifest, PublishDeclaration } from "@opengroow/agent-templates";

// Issue #26, ADR-069: a Template with an asynchronous MCP (produce, poll, then
// fetch) reaches the Publisher. The Agent writes the text part of the
// publishable in its `in_progress` RunResult; when the External Job completes,
// OpenGroow calls `publish.resource.tool` once and merges the media.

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
  "../project_agents.ts": () => import("../project_agents"),
  "../project_agents_node.ts": () => import("../project_agents_node"),
  "../runtime_commands_node.ts": () => import("../runtime_commands_node"),
  "../mission_dispatcher.ts": () => import("../mission_dispatcher"),
  "../mission_dispatcher_node.ts": () => import("../mission_dispatcher_node"),
};

const INSTANCE_ID = "inst-resource";
const TEMPLATE_ID = "@acme/short-video";
const OWNER_ID = "owner-resource";
const DRAFT = { kind: "video", caption: "Hello", title: "My video", tags: ["a"] } as const;

const declaration = (resource: PublishDeclaration["resource"], extra: Partial<PublishDeclaration> = {}) =>
  ({ kind: "video", resource, ...extra }) as PublishDeclaration & { resource: NonNullable<PublishDeclaration["resource"]> };

describe("mergePublishResource", () => {
  const merge = (
    decl: ReturnType<typeof declaration>,
    toolOutput: unknown,
    draft: unknown = DRAFT,
  ) => mergePublishResource({ missionType: "make", declaration: decl, draft, toolOutput });

  it("merges the recommended media names into the Agent's text part", () => {
    const result = merge(declaration({ tool: "get_video" }), {
      videoUrl: "https://cdn.example.com/v.mp4",
      coverUrl: "https://cdn.example.com/c.png",
    });
    expect(result).toEqual({
      ok: true,
      publishable: { ...DRAFT, videoUrl: "https://cdn.example.com/v.mp4", coverUrl: "https://cdn.example.com/c.png" },
    });
  });

  it("reads other names through resource.map, with [*] for the ordered slides", () => {
    const result = mergePublishResource({
      missionType: "make",
      declaration: { kind: "carousel", resource: { tool: "get", map: { slideUrls: "data.slides[*].url" } } },
      draft: { kind: "carousel", caption: "c" },
      toolOutput: { data: { slides: [{ url: "https://a.example.com/1.png" }, { url: "https://a.example.com/2.png" }] } },
    });
    expect(result).toEqual({
      ok: true,
      publishable: {
        kind: "carousel",
        caption: "c",
        slideUrls: ["https://a.example.com/1.png", "https://a.example.com/2.png"],
      },
    });
  });

  it("takes variants (images and text per service) when the tool returns them", () => {
    const output = { variants: { instagram: { slideUrls: ["https://a.example.com/1.png"], caption: "ig" } } };
    const result = mergePublishResource({
      missionType: "make",
      declaration: { kind: "carousel", resource: { tool: "get_carousel" } },
      draft: { kind: "carousel", caption: "default" },
      toolOutput: output,
    });
    expect(result).toEqual({ ok: true, publishable: { kind: "carousel", caption: "default", variants: output.variants } });
  });

  it("fails with one message when the tool returns neither slideUrls nor variants", () => {
    const result = mergePublishResource({
      missionType: "make",
      declaration: { kind: "carousel", resource: { tool: "get_carousel" } },
      draft: { kind: "carousel", caption: "c" },
      toolOutput: {},
    });
    expect(result).toEqual({
      ok: false,
      message: 'publishable.slideUrls is missing: tool "get_carousel" returned nothing at "slideUrls" nor at "variants"',
    });
  });

  it("never lets the tool overwrite the Agent's text fields", () => {
    const result = merge(declaration({ tool: "get_video" }), {
      videoUrl: "https://cdn.example.com/v.mp4",
      caption: "from the tool",
      title: "from the tool",
    });
    expect(result).toMatchObject({ ok: true, publishable: { caption: "Hello", title: "My video" } });
  });

  it("fails per field when a required media is missing, keeping nothing", () => {
    const result = merge(declaration({ tool: "get_video" }), { coverUrl: "https://cdn.example.com/c.png" });
    expect(result).toEqual({
      ok: false,
      message: 'publishable.videoUrl is missing: tool "get_video" returned nothing at "videoUrl"',
    });
  });

  it("fails per field when a media is not a valid URL", () => {
    const result = merge(declaration({ tool: "get_video" }), { videoUrl: "not a url" });
    expect(result).toMatchObject({ ok: false });
    expect((result as { message: string }).message).toContain("publishable.videoUrl");
  });

  it("enforces publish.require on the merged result", () => {
    const result = merge(declaration({ tool: "get_video" }, { require: ["coverUrl"] }), {
      videoUrl: "https://cdn.example.com/v.mp4",
    });
    expect(result).toMatchObject({ ok: false });
    expect((result as { message: string }).message).toContain("artifact.publishable.coverUrl is required");
  });

  it("rejects a draft carrying a media URL: the Agent never writes one", () => {
    const result = merge(
      declaration({ tool: "get_video" }),
      { videoUrl: "https://cdn.example.com/v.mp4" },
      { ...DRAFT, videoUrl: "https://agent.example.com/v.mp4" },
    );
    expect(result).toMatchObject({ ok: false });
  });
});

describe("mergePublishResource — article, owned by the MCP (ADR-074)", () => {
  const ARTICLE_OUTPUT = {
    markdownUrl: "https://seo.example.com/a1.md",
    coverUrl: "https://seo.example.com/a1.webp",
    slug: "how-to-grow",
    title: "How to grow",
    description: "A short guide",
  };
  const merge = (toolOutput: unknown, resource: PublishDeclaration["resource"] = { tool: "get_article" }, draft?: unknown) =>
    mergePublishResource({
      missionType: "write_article",
      declaration: { kind: "article", resource } as PublishDeclaration & { resource: NonNullable<PublishDeclaration["resource"]> },
      draft,
      toolOutput,
    });

  it("takes the whole Publishable from the tool, with no text part from the Agent", () => {
    expect(merge({ ...ARTICLE_OUTPUT, category: "guides", extra: "ignored" })).toEqual({
      ok: true,
      publishable: { kind: "article", ...ARTICLE_OUTPUT, category: "guides" },
    });
  });

  it("reads other names through resource.map", () => {
    const result = merge(
      { article: { md: ARTICLE_OUTPUT.markdownUrl, ...ARTICLE_OUTPUT, markdownUrl: undefined } },
      { tool: "get_article", map: { markdownUrl: "article.md", coverUrl: "article.coverUrl", slug: "article.slug", title: "article.title", description: "article.description" } },
    );
    expect(result).toEqual({ ok: true, publishable: { kind: "article", ...ARTICLE_OUTPUT } });
  });

  it("fails per missing field, never on the optional category", () => {
    const { slug: _s, title: _t, ...partial } = ARTICLE_OUTPUT;
    const result = merge(partial);
    expect(result).toEqual({
      ok: false,
      message:
        'publishable.slug is missing: tool "get_article" returned nothing at "slug"; publishable.title is missing: tool "get_article" returned nothing at "title"',
    });
  });

  it("refuses a text part written by the Agent", () => {
    expect(merge(ARTICLE_OUTPUT, { tool: "get_article" }, { kind: "article", title: "x" })).toMatchObject({ ok: false });
  });
});

describe("decideReconciliation — in_progress with publish.resource", () => {
  const ctx = (publish?: { kind: string; resource?: unknown }) => ({
    parent: { kind: "mission" as const, missionId: "m" as Id<"missions"> },
    runId: "r" as Id<"runs">,
    missionType: "make",
    retryableFailureCount: 0,
    ...(publish ? { publish } : {}),
  });
  const snapshot = (body: unknown) =>
    ({
      execResult: { ok: true },
      readResult: { ok: true, data: { content: JSON.stringify(body), found: true } },
      resultReadCommandId: "c",
      timedOut: false,
      salvageTimedOut: false,
      finalReadCommandId: null,
      finalReadResult: null,
      maxMs: 1,
    }) as unknown as Parameters<typeof decideReconciliation>[0];
  const inProgress = {
    status: "in_progress",
    summary: "started",
    reviewQuestions: [],
    job: { mcpServer: "mcp", jobId: "j1", jobType: "produce" },
  };

  it("keeps the text part of the publishable on the awaiting job", () => {
    const decision = decideReconciliation(
      snapshot({ ...inProgress, publishable: DRAFT }),
      ctx({ kind: "video", resource: { tool: "get_video" } }),
    );
    expect(decision).toMatchObject({ type: "markAwaitingJob", job: { jobId: "j1", publishableDraft: DRAFT } });
  });

  it("asks the Agent for the text part when it is missing", () => {
    const decision = decideReconciliation(snapshot(inProgress), ctx({ kind: "video", resource: { tool: "get_video" } }));
    expect(JSON.stringify(decision)).toContain("publishable is required");
  });

  it("rejects a media URL written by the Agent", () => {
    const decision = decideReconciliation(
      snapshot({ ...inProgress, publishable: { ...DRAFT, videoUrl: "https://a.example.com/v.mp4" } }),
      ctx({ kind: "video", resource: { tool: "get_video" } }),
    );
    expect(decision.type).not.toBe("markAwaitingJob");
  });

  const article = { kind: "article", resource: { tool: "get_article" } };
  const ARTICLE = {
    kind: "article",
    markdownUrl: "https://seo.example.com/a1.md",
    coverUrl: "https://seo.example.com/a1.webp",
    slug: "a1",
    title: "A1",
    description: "d",
  };

  it("parks an article job with no publishable: the MCP owns all of it", () => {
    const decision = decideReconciliation(snapshot(inProgress), ctx(article));
    expect(decision).toMatchObject({ type: "markAwaitingJob", job: { jobId: "j1" } });
    expect((decision as { job: Record<string, unknown> }).job.publishableDraft).toBeUndefined();
  });

  it.each([
    ["an in_progress", { ...inProgress, publishable: { kind: "article", title: "From the Agent" } }],
    ["a success", { status: "success", summary: "done", artifact: { external: { service: "seo", id: "a1" }, publishable: ARTICLE } }],
  ])("rejects a publishable the Agent wrote in %s RunResult of an article Mission type, for a retry", (_label, body) => {
    const decision = decideReconciliation(snapshot(body), ctx(article));
    expect(decision).toMatchObject({ type: "markFailedRetryable" });
    expect((decision as { error: string }).error).toContain("must not write publishable");
  });

  it.each([
    ["success", { status: "success", summary: "nothing to write" }],
    ["needs_human_review", { status: "needs_human_review", summary: "cannot plan", reviewQuestions: ["Why?"] }],
  ])("refuses a %s result of an article Mission type with no job, and says failed is accepted", (_label, body) => {
    const decision = decideReconciliation(snapshot(body), ctx(article));
    expect(decision).toMatchObject({ type: "markFailedRetryable" });
    expect((decision as { error: string }).error).toContain("in_progress");
    expect((decision as { error: string }).error).toContain("a failed result");
    expect((decision as { error: string }).error).toContain("is accepted");
  });

  it("accepts a failed result of an article Mission type with no job, keeping the reason", () => {
    const failed = { status: "failed", summary: "No article is possible", error: { code: "NO_ARTICLE", message: "The search results do not suit an article" } };
    const decision = decideReconciliation(snapshot(failed), ctx(article));
    expect(decision).toMatchObject({ type: "markCompleted", result: failed });
  });

  it("is unchanged for a Mission type without resource", () => {
    expect(decideReconciliation(snapshot(inProgress), ctx({ kind: "video" }))).toMatchObject({ type: "markAwaitingJob" });
  });
});

describe("review projection of a Mission type with publish", () => {
  const manifest = {
    id: TEMPLATE_ID,
    name: "T",
    description: "d",
    category: "c",
    mcpServers: [],
    missionTypes: [
      {
        type: "make",
        label: "Make",
        payload: "{}",
        agentsMd: "make.md",
        review: { kind: "video", server: "mcp", path: "/videos/{id}/final", actions: [] },
      },
    ],
  } as unknown as AgentManifest;
  const lastResult = { status: "needs_human_review", summary: "", reviewQuestions: [], artifact: { external: { service: "mcp", id: "j1" } } };
  const publish = { target: null, targets: [], unmappedTargets: [], publisherReady: true } as never;

  it("does not expose the review.path content: the media comes from the publishable", () => {
    const projection = buildMissionReviewProjection(manifest, { status: "to_validate", missionType: "make", lastResult }, publish);
    expect(projection.content).toBeNull();
    expect(projection.artifact.available).toBe(true);
    expect(projection.errors).toEqual([]);
  });

  it("still exposes it for a Mission type without publish", () => {
    const projection = buildMissionReviewProjection(manifest, { status: "to_validate", missionType: "make", lastResult });
    expect(projection.content).toMatchObject({ kind: "video", source: "external", available: true });
  });
});

describe("pollExternalJobs — publish.resource", () => {
  const manifest = {
    mcpServers: [{ name: "mcp", transport: "streamable-http" as const, url: "http://localhost:4300/mcp" }],
    missionTypes: [
      {
        type: "make",
        label: "Make",
        payload: "{}",
        agentsMd: "make.md",
        publish: { kind: "video" as const, resource: { tool: "get_video" } },
      },
    ],
    externalJobsByMissionType: {
      make: {
        produce: {
          server: "mcp",
          mcpTool: "get_run_status",
          statusField: "status",
          terminalStates: { completed: ["completed"], failed: ["failed"] },
          resultStatus: "needs_human_review" as const,
          artifactKind: "video" as const,
          onComplete: "terminal" as const,
        },
      },
    },
  };
  useTemplateRegistry([INSTANCE_ID], [fixtureTemplate(TEMPLATE_ID, manifest)]);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function seed(t: ReturnType<typeof convexTest>, draft: unknown = DRAFT) {
    return await t.run(async (ctx) => {
      const now = Date.now();
      const missionId = await ctx.db.insert("missions", {
        ownerId: OWNER_ID,
        instanceId: INSTANCE_ID,
        templateId: TEMPLATE_ID,
        type: "make",
        payload: {},
        status: "doing",
        createdAt: now,
        updatedAt: now,
      });
      const runId = await ctx.db.insert("runs", {
        missionId,
        ownerId: OWNER_ID,
        instanceId: INSTANCE_ID,
        templateId: TEMPLATE_ID,
        agentName: "short-video",
        sessionKey: `mega-mission-${missionId}`,
        status: "awaiting_job",
        mcpJob: {
          serverName: "mcp",
          jobId: "job-1",
          summary: "Video rendered.",
          reviewQuestions: ["OK?"],
          jobType: "produce",
          missionType: "make",
          publishableDraft: draft,
        },
        dispatchedAt: now,
        createdAt: now,
        updatedAt: now,
      });
      return { runId, missionId };
    });
  }

  /** A fake MCP: tools/call answers by tool name. */
  function fakeMcp(tools: Record<string, () => unknown>) {
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    const mockFetch = vi.fn(async (_url: string, init: RequestInit) => {
      const { params } = JSON.parse(init.body as string) as { params: { name: string; arguments: Record<string, unknown> } };
      calls.push({ tool: params.name, args: params.arguments });
      const handler = tools[params.name];
      if (!handler) throw new Error(`unexpected tool ${params.name}`);
      // A handler that throws is a tool that fails.
      let result;
      try {
        result = { content: [{ type: "text", text: JSON.stringify(handler()) }], isError: false };
      } catch (err) {
        result = { content: [{ type: "text", text: (err as Error).message }], isError: true };
      }
      return { ok: true, json: async () => ({ result }) };
    });
    vi.stubGlobal("fetch", mcpAnswering(mockFetch));
    return calls;
  }

  const media = { videoUrl: "https://cdn.example.com/v.mp4", coverUrl: "https://cdn.example.com/c.png" };

  it("calls the resource tool once, merges the media and reaches needs_human_review with a valid publishable", async () => {
    const t = convexTest(schema, modules);
    const { runId, missionId } = await seed(t);
    const calls = fakeMcp({ get_run_status: () => ({ status: "completed" }), get_video: () => media });

    await t.action(internal.mission_dispatcher_node.pollExternalJobs, {});
    // A replayed tick must not call the tool again: the Run is no longer awaiting.
    await t.action(internal.mission_dispatcher_node.pollExternalJobs, {});

    expect(calls.filter((c) => c.tool === "get_video")).toEqual([{ tool: "get_video", args: { runId: "job-1" } }]);
    await t.run(async (ctx) => {
      const run = await ctx.db.get(runId);
      expect(run?.status).toBe("completed");
      expect((await ctx.db.get(missionId))?.status).toBe("to_validate");
      const result = run?.result;
      expect(result?.status).toBe("needs_human_review");
      const artifact = result && "artifact" in result ? result.artifact : undefined;
      expect(artifact?.publishable).toEqual({ ...DRAFT, ...media });
    });
  });

  it("fails the Mission with a per-field message when a media is missing, keeping no partial publishable", async () => {
    const t = convexTest(schema, modules);
    const { runId } = await seed(t);
    fakeMcp({ get_run_status: () => ({ status: "completed" }), get_video: () => ({ coverUrl: media.coverUrl }) });

    await t.action(internal.mission_dispatcher_node.pollExternalJobs, {});

    await t.run(async (ctx) => {
      const run = await ctx.db.get(runId);
      expect(run?.status).toBe("failed");
      expect(run?.errorMessage).toContain("publishable.videoUrl is missing");
      expect(run?.result).toBeUndefined();
    });
  });

  it("fails the Mission when the resource tool fails", async () => {
    const t = convexTest(schema, modules);
    const { runId } = await seed(t);
    fakeMcp({
      get_run_status: () => ({ status: "completed" }),
      get_video: () => {
        throw new Error("boom");
      },
    });

    await t.action(internal.mission_dispatcher_node.pollExternalJobs, {});

    await t.run(async (ctx) => {
      const run = await ctx.db.get(runId);
      expect(run?.status).toBe("failed");
      expect(run?.errorMessage).toContain("get_video");
    });
  });

  it.each([
    ["the status tool", { get_video: () => media }],
    ["the resource tool", { get_run_status: () => ({ status: "completed" }) }],
  ])("says what the service last answered when %s keeps failing until the Run times out", async (_label, answering) => {
    const t = convexTest(schema, modules);
    const { runId } = await seed(t);
    const answers: Record<string, () => unknown> = answering;
    vi.stubGlobal("fetch", mcpAnswering(async (_url, init) => {
      const { params } = JSON.parse(init.body as string) as { params: { name: string } };
      const answer = answers[params.name];
      if (!answer) throw new TypeError("Render farm is down");
      return { ok: true, json: async () => ({ result: { content: [{ type: "text", text: JSON.stringify(answer()) }] } }) };
    }));

    await t.action(internal.mission_dispatcher_node.pollExternalJobs, {});
    await t.run((ctx) => ctx.db.patch(runId, { dispatchedAt: 1 }));
    await t.action(internal.mission_dispatcher_node.pollExternalJobs, {});

    const run = (await t.run((ctx) => ctx.db.get(runId)))!;
    expect(run.errorMessage).toContain("timeout: Run exceeded");
    expect(run.errorMessage).toContain("Render farm is down");
  });

  it("does not call the resource tool while the job is still running", async () => {
    const t = convexTest(schema, modules);
    const { runId } = await seed(t);
    const calls = fakeMcp({ get_run_status: () => ({ status: "running" }), get_video: () => media });

    await t.action(internal.mission_dispatcher_node.pollExternalJobs, {});

    expect(calls.map((c) => c.tool)).toEqual(["get_run_status"]);
    await t.run(async (ctx) => {
      expect((await ctx.db.get(runId))?.status).toBe("awaiting_job");
    });
  });
});

describe("pollExternalJobs — publish.resource reads what the job produced (resultIdField)", () => {
  const ARTICLE_TEMPLATE_ID = `${TEMPLATE_ID}-article`;
  const manifest = {
    mcpServers: [{ name: "mcp", transport: "streamable-http" as const, url: "http://localhost:4300/mcp" }],
    missionTypes: [
      {
        type: "create_article",
        label: "Create article",
        payload: "{}",
        agentsMd: "create_article.md",
        publish: { kind: "article" as const, resource: { tool: "get_article", idArg: "articleId" } },
      },
    ],
    externalJobsByMissionType: {
      create_article: {
        generate_article: {
          server: "mcp",
          mcpTool: "get_article_status",
          statusField: "status",
          resultIdField: "articleId",
          terminalStates: { completed: ["completed"], failed: ["failed"] },
          resultStatus: "needs_human_review" as const,
          artifactKind: "markdown" as const,
          onComplete: "terminal" as const,
        },
      },
    },
  };
  useTemplateRegistry([INSTANCE_ID], [fixtureTemplate(ARTICLE_TEMPLATE_ID, manifest)]);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calls the tool with the article id the job returned, not the run id", async () => {
    const t = convexTest(schema, modules);
    const runId = await t.run(async (ctx) => {
      const now = Date.now();
      const missionId = await ctx.db.insert("missions", {
        ownerId: OWNER_ID,
        instanceId: INSTANCE_ID,
        templateId: ARTICLE_TEMPLATE_ID,
        type: "create_article",
        payload: {},
        status: "doing",
        createdAt: now,
        updatedAt: now,
      });
      return await ctx.db.insert("runs", {
        missionId,
        ownerId: OWNER_ID,
        instanceId: INSTANCE_ID,
        templateId: ARTICLE_TEMPLATE_ID,
        agentName: "seo",
        sessionKey: `mega-mission-${missionId}`,
        status: "awaiting_job",
        mcpJob: { serverName: "mcp", jobId: "run-7", summary: "Article ready.", reviewQuestions: [], jobType: "generate_article", missionType: "create_article" },
        dispatchedAt: now,
        createdAt: now,
        updatedAt: now,
      });
    });
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    const answers: Record<string, unknown> = {
      get_article_status: { status: "completed", output: { articleId: "art-42" } },
      get_article: {
        markdownUrl: "https://seo.example.com/articles/art-42/markdown",
        coverUrl: "https://seo.example.com/images/art-42/cover",
        slug: "a42",
        title: "A42",
        description: "d",
      },
    };
    vi.stubGlobal("fetch", mcpAnswering(vi.fn(async (_url: string, init: RequestInit) => {
        const { params } = JSON.parse(init.body as string) as { params: { name: string; arguments: Record<string, unknown> } };
        calls.push({ tool: params.name, args: params.arguments });
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          headers: { get: () => "application/json" },
          json: async () => ({ result: { content: [{ type: "text", text: JSON.stringify(answers[params.name]) }], isError: false } }),
        };
      })));

    await t.action(internal.mission_dispatcher_node.pollExternalJobs, {});

    expect(calls.filter((c) => c.tool === "get_article")).toEqual([{ tool: "get_article", args: { articleId: "art-42" } }]);
    await t.run(async (ctx) => {
      const run = await ctx.db.get(runId);
      const artifact = run?.result && "artifact" in run.result ? run.result.artifact : undefined;
      expect(artifact?.external).toEqual({ service: "mcp", id: "art-42" });
      expect(artifact?.publishable).toMatchObject({ kind: "article", slug: "a42" });
    });
  });
});
