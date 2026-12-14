import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { RUNTIME_OPENCLAW_EXEC_RESULT, RUNTIME_WORKSPACE_FILE_READ_RESULT, buildRuntimeResultEventId } from "@opengroow/protocol";
import { fixtureTemplate, installTemplateRegistry } from "./helpers/template_registry.helpers";
import { discoverOpenApiTools } from "../openapi_contract";
import { installPostiz } from "./postiz_fixture";
import { insertInstance } from "./instance_fixture";
vi.mock("../publisher/load_node.js", async () => (await import("./postiz_fixture")).postizLoaderModule);

const modules = {
  "../missions_node.ts": () => import("../missions_node.js"),
  "../publications.ts": () => import("../publications.js"),
  "../publication_polling.ts": () => import("../publication_polling.js"),
  "../publisher_node.ts": () => import("../publisher_node.js"),
  "../publishers.ts": () => import("../publishers.js"),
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

const PROJECT = "http-production-project";
const TEMPLATE = "http-video";
const API_KEY = "example-private-api-key";
const recipe = { body: { subject: "A quiet garden" } };
const draft = { kind: "video", title: "Garden", caption: "A quiet garden", tags: [] };
const production = {
  server: "http-video", produceTool: "createVideo", artifactOutputs: [{ path: "/structuredContent/data/videos/0", kind: "video" }],
  async: { jobId: "/structuredContent/data/task_id", poll: { tool: "getVideo", arguments: { path: { task_id: "{jobId}" }, query: { detail: true } }, status: "/structuredContent/data/state", success: ["complete"], failure: ["failed"] } },
};
const json = (schema: unknown) => ({ "application/json": { schema } });
const spec = {
  openapi: "3.1.0", info: { title: "Example", version: "1" },
  paths: {
    "/videos": { post: { operationId: "createVideo", requestBody: { required: true, content: json({ type: "object", required: ["subject"], properties: { subject: { type: "string" } } }) }, responses: { "200": { description: "OK", content: json({ type: "object" }) } } } },
    "/videos/{task_id}": { get: { operationId: "getVideo", parameters: [{ name: "task_id", in: "path", required: true, schema: { type: "string" } }, { name: "detail", in: "query", schema: { type: "boolean" } }], responses: { "200": { description: "OK", content: json({ type: "object" }) } } } },
  },
};
type T = ReturnType<typeof convexTest>;
const runOf = (t: T, runId: Id<"runs">) => t.run((ctx) => ctx.db.get(runId));
let restore = () => {};
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { restore(); vi.unstubAllGlobals(); vi.clearAllTimers(); vi.useRealTimers(); });

async function setup(options: { droppedPost?: boolean; retryAfter?: string; jobError?: string; refusePost?: number; served?: typeof spec } = {}) {
  const t = convexTest(schema, modules);
  restore = installTemplateRegistry([PROJECT], [fixtureTemplate(TEMPLATE, {
    schemaVersion: 4, mcpServers: [], httpServers: [{ name: "http-video", url: "https://video.example.com", openapiUrl: "/openapi.json", publicBaseUrl: "https://media.example.com" }],
    missionTypes: [{ type: "render_video", kind: "creative", label: "Render", payload: "{}", agentsMd: "render.md", production, publish: { kind: "video" }, review: { kind: "video", service: "workspace", actions: [{ key: "approve", label: "Approve", requiredStatus: "to_validate", transition: "approved" }, { key: "publish", label: "Publish", requiredStatus: "approved", transition: "done" }] } }],
  } as never)]);
  const tools = discoverOpenApiTools(spec, ["createVideo", "getVideo"]);
  await t.mutation(internal.mcp_tool_schemas.recordDiscovery, { instanceId: PROJECT, templateId: TEMPLATE, discovered: [{ server: "http-video", tools }], states: [{ server: "http-video", state: "ready", declarationDigest: "example-digest" }] });
  const seeded = await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("projectAgents", { instanceId: PROJECT, templateId: TEMPLATE, workspaceKey: "http-workspace", openclawAgentName: "video", status: "active", mcpServerKeys: [], config: { apiKey: API_KEY }, createdAt: now, updatedAt: now });
    const recipeId = await ctx.db.insert("productionRecipes", { instanceId: PROJECT, templateId: TEMPLATE, missionType: "render_video", name: "Garden", description: "" });
    const missionId = await ctx.db.insert("missions", { ownerId: "example-owner", instanceId: PROJECT, templateId: TEMPLATE, type: "render_video", payload: {}, status: "todo", recipeSnapshot: { recipeId, recipeName: "Garden", version: 1, technicalRecipe: recipe, instructions: "Produce a short clip", constraints: [] }, createdAt: now, updatedAt: now });
    const runId = await ctx.db.insert("runs", { missionId, ownerId: "example-owner", instanceId: PROJECT, templateId: TEMPLATE, agentName: "video", sessionKey: `http-${missionId}`, status: "pending", createdAt: now, updatedAt: now });
    return { missionId, runId, recipeId };
  });
  const calls: Array<{ url: string; method: string; authorization: string | null; body?: string | null }> = [];
  let polls = 0;
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith("https://video.example.com/")) throw new Error("Unexpected destination");
    const method = init?.method ?? "GET";
    calls.push({ url, method, authorization: new Headers(init?.headers).get("authorization"), body: init?.body as string | undefined });
    if (url === "https://video.example.com/openapi.json") return Response.json(options.served ?? spec);
    if (method === "POST") {
      if (options.refusePost) return Response.json({ message: "Refused" }, { status: options.refusePost });
      if (options.droppedPost) throw new TypeError("Lost response after submission");
      return Response.json({ data: { task_id: "job-1" } });
    }
    polls += 1;
    if (options.jobError) return Response.json({ data: { task_id: "job-1", state: "failed", error: options.jobError } });
    if (options.retryAfter && polls === 1) return Response.json({ message: "Busy" }, { status: 429, headers: { "Retry-After": options.retryAfter } });
    return Response.json({ data: { task_id: "job-1", state: polls === 1 ? "running" : "complete", videos: ["/tasks/job-1/final.mp4"] } });
  });
  return { t, calls, tools, ...seeded };
}

async function submit(t: T, runId: Id<"runs">) {
  await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
  const dispatched = (await runOf(t, runId))!;
  await t.run(async (ctx) => { const now = Date.now(); await ctx.db.insert("events", { instanceId: PROJECT, eventId: buildRuntimeResultEventId(dispatched.dispatchCommandId!), type: RUNTIME_OPENCLAW_EXEC_RESULT, payload: { ok: true }, ts: now, createdAt: now }); });
  await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
  const reading = (await runOf(t, runId))!;
  await t.run(async (ctx) => { const now = Date.now(); await ctx.db.insert("events", { instanceId: PROJECT, eventId: buildRuntimeResultEventId(reading.resultReadCommandId!), type: RUNTIME_WORKSPACE_FILE_READ_RESULT, payload: { ok: true, data: { content: JSON.stringify({ status: "success", summary: "Created", content: {}, publishable: draft }) } }, ts: now, createdAt: now }); });
  await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
}
const poll = (t: T) => t.action(internal.mission_dispatcher_node.pollExternalJobs, {});

describe("native HTTP production lifecycle", () => {
  it("submits once and resumes polling into a Review Artifact with a public URL", async () => {
    const { t, calls, runId, missionId } = await setup();
    await submit(t, runId);
    const waiting = (await runOf(t, runId))!;
    expect(waiting.status).toBe("awaiting_job");
    expect(waiting.mcpJob?.jobId).toBe("job-1");
    expect(waiting.production?.manifest).toEqual(recipe);
    expect(JSON.stringify(waiting)).not.toContain(API_KEY);
    expect(calls[0]).toMatchObject({ method: "POST", authorization: `Bearer ${API_KEY}` });
    expect(JSON.parse(calls[0]!.body!)).toEqual(recipe.body);
    await poll(t);
    expect((await runOf(t, runId))!.status).toBe("awaiting_job");
    await poll(t);
    const completed = (await runOf(t, runId))!;
    expect(completed.status).toBe("completed");
    expect(completed.result).toMatchObject({ status: "needs_human_review", artifact: { publishable: { ...draft, videoUrl: "https://media.example.com/tasks/job-1/final.mp4" } } });
    expect((await t.run((ctx) => ctx.db.get(missionId)))!.status).toBe("to_validate");
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    expect(calls[1]!.url).toBe("https://video.example.com/videos/job-1?detail=true");
  });

  it("shows the service failure next to the declared nested status instead of a generic message", async () => {
    const { t, calls, runId } = await setup({ jobError: "Script generation is not configured" });
    await submit(t, runId);
    await poll(t);
    const failed = (await runOf(t, runId))!;
    expect(failed.status).toBe("failed");
    expect(failed.errorMessage).toContain("Script generation is not configured");
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("does not repeat an uncertain POST without declared idempotency", async () => {
    const { t, calls, runId } = await setup({ droppedPost: true });
    await submit(t, runId);
    await t.action(internal.mission_dispatcher_node.reconcileRuns, {});
    expect((await runOf(t, runId))!.errorMessage).toContain("submission_unknown");
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("honors Retry-After before polling the persisted Job again", async () => {
    const { t, calls, runId } = await setup({ retryAfter: "999999" });
    await submit(t, runId);
    await poll(t);
    await poll(t);
    expect(calls.filter((call) => call.method === "GET")).toHaveLength(1);
    expect((await runOf(t, runId))!.status).toBe("awaiting_job");
    const deferred = await t.query(internal.runs.productionCallRetry, { runId });
    expect(deferred).toBe(Date.now() + 5 * 60_000);
  });
});

it("follows the current route of the service: a changed contract fails nothing by itself", async () => {
  const { t, calls, runId } = await setup();
  const moved = discoverOpenApiTools({ ...spec, paths: { "/v2/videos": spec.paths["/videos"], "/videos/{task_id}": spec.paths["/videos/{task_id}"] } }, ["createVideo", "getVideo"]);
  await t.mutation(internal.mcp_tool_schemas.recordDiscovery, { instanceId: PROJECT, templateId: TEMPLATE, discovered: [{ server: "http-video", tools: moved }], states: [{ server: "http-video", state: "ready", declarationDigest: "changed-route" }] });
  await submit(t, runId);
  expect((await runOf(t, runId))!.status).toBe("awaiting_job");
  expect(calls.filter((call) => call.method === "POST").map((call) => call.url)).toEqual(["https://video.example.com/v2/videos"]);
});

/** The contract the service serves today also demands a `title`. */
const stricter = (() => {
  const served = structuredClone(spec);
  served.paths["/videos"].post.requestBody.content["application/json"]!.schema = { type: "object", required: ["subject", "title"], properties: { subject: { type: "string" } } };
  return served;
})();

it.each([400, 422])("reads the contract again on an HTTP %i, and judges the refusal on the fresh one", async (status) => {
  const { t, calls, runId } = await setup({ refusePost: status, served: stricter });
  await submit(t, runId);
  const failed = (await runOf(t, runId))!;
  expect(failed.errorMessage).toMatch(/^recipe_invalid: /);
  expect(failed.errorMessage).toContain("/body/title");
  expect(calls.filter((call) => call.url.endsWith("/openapi.json"))).toHaveLength(1);
  expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
});

it("reads no contract again on an HTTP 401", async () => {
  const { t, calls, runId } = await setup({ refusePost: 401, served: stricter });
  await submit(t, runId);
  expect((await runOf(t, runId))!.errorMessage).toMatch(/^production_failed: /);
  expect(calls.filter((call) => call.url.endsWith("/openapi.json"))).toEqual([]);
});

it("publishes the REST Artifact through the standard Publisher using the same public URL", async () => {
  vi.useFakeTimers();
  const { t, runId, missionId } = await setup();
  await submit(t, runId);
  await poll(t);
  await poll(t);
  const OWNER = { name: "Example", email: "owner@example.com", tokenIdentifier: "test|example-owner", subject: "example-owner" };
  await installPostiz(t);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "http-publisher-job", status: "running", createdAt: now, updatedAt: now, openclawId: PROJECT, userId: OWNER.subject });
  });
  const owner = t.withIdentity(OWNER);
  await owner.mutation(api.publishers.save, { instanceId: PROJECT, adapter: "postiz", url: "https://publisher.example.com", apiKey: "example-publisher-key" });
  await owner.mutation(api.publishers.addChannel, { instanceId: PROJECT, adapter: "postiz", channelId: "channel-1", channelName: "Example", channelService: "instagram", channelProfile: "example" });
  await owner.mutation(api.publications.setTargets, { missionId, targets: ["instagram:example"] });
  let uploadedUrl: unknown;
  vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/upload-from-url")) {
      uploadedUrl = JSON.parse(String(init?.body)).url;
      return Response.json({ id: "media-1", path: "https://publisher.example.com/uploads/media-1" });
    }
    if (url.endsWith("/posts") && init?.method === "POST") return Response.json([{ postId: "post-1", integration: "channel-1" }]);
    if (url.endsWith("/integrations")) return Response.json([{ id: "channel-1", name: "Example", identifier: "instagram" }]);
    throw new Error("Unexpected Publisher request");
  });
  await owner.action(api.missions_node.performReviewAction, { missionId, actionKey: "approve" });
  await owner.action(api.missions_node.performReviewAction, { missionId, actionKey: "publish" });
  expect(uploadedUrl).toBe("https://media.example.com/tasks/job-1/final.mp4");
  expect(await owner.query(api.publications.listForMission, { missionId })).toEqual([expect.objectContaining({ status: "published", externalId: "post-1" })]);
  expect((await owner.query(api.missions.get, { missionId }))!.status).toBe("done");
});
