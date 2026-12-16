import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { installPostiz } from "./postiz_fixture";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, useTemplateRegistry } from "./helpers/template_registry.helpers";
import { D1 } from "./helpers/decisions.helpers";

vi.mock("../publisher/load_node.js", async () => (await import("./postiz_fixture")).postizLoaderModule);

// Normal closure and Late publication (issue #423, PRD §5): closure stops nothing, but nothing of a cycle is
// published automatically after its end. An explicit publication then is a Late publication: still counted in its
// cycle, flagged, its planned time kept beside the actual one. Contents never published stay Unmet targets.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../commands.ts": () => import("../commands.js"),
  "../events.ts": () => import("../events.js"),
  "../instances.ts": () => import("../instances.js"),
  "../missions.ts": () => import("../missions.js"),
  "../missions_node.ts": () => import("../missions_node.js"),
  "../publications.ts": () => import("../publications.js"),
  "../publication_polling.ts": () => import("../publication_polling.js"),
  "../publication_polling_node.ts": () => import("../publication_polling_node.js"),
  "../publisher_node.ts": () => import("../publisher_node.js"),
  "../publishers.ts": () => import("../publishers.js"),
  "../runs.ts": () => import("../runs.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../strategic_cycles.ts": () => import("../strategic_cycles.js"),
};

const INSTANCE_ID = "openclaw-late-publication";
const TEMPLATE_ID = "@test/image-maker";
const OWNER = { name: "Owner", email: "o@e.com", tokenIdentifier: "test|late", subject: "late-owner" };
const TARGET = "instagram:example";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

useTemplateRegistry([INSTANCE_ID], [
  fixtureTemplate(TEMPLATE_ID, {
    missionTypes: [
      {
        type: "make_image",
        publish: { kind: "image" },
        review: {
          kind: "image",
          service: "workspace",
          actions: [
            { key: "approve", label: "Approve", requiredStatus: "to_validate", transition: "approved" },
            { key: "publish", label: "Publish", requiredStatus: "approved", transition: "done" },
          ],
        },
      },
    ],
  } as never),
]);

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fake Postiz answering every call a publication makes. */
function stubPostiz() {
  const fn = vi.fn(async (url: unknown, init?: RequestInit) => {
    const path = String(url).replace("https://postiz.example.com/api/public/v1/", "");
    if (path === "integrations") return json([{ id: "ch-1", name: "Example", identifier: "instagram" }]);
    if (path === "upload-from-url") return json({ id: "media-1", path: "https://postiz.example.com/uploads/i.png" });
    if (path === "posts" && init?.method === "POST") return json([{ postId: "post-1", integration: "ch-1" }]);
    return json({ error: "unexpected " + path }, 404);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
const posted = (fn: ReturnType<typeof stubPostiz>) => fn.mock.calls.some(([url, init]) => String(url).endsWith("/posts") && (init as RequestInit | undefined)?.method === "POST");

const START = Date.UTC(2030, 0, 1);
const END = START + 7 * DAY;

/** A Project with an active 7-day cycle from START, its approved plan with `contents` Planned Contents (day 1, 2, ...). */
async function seed(contents = 1) {
  const t = convexTest(schema, modules);
  await installPostiz(t);
  const owner = t.withIdentity(OWNER);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: `job-${INSTANCE_ID}`, status: "running", createdAt: now, openclawId: INSTANCE_ID, updatedAt: now, userId: OWNER.subject });
  });
  await owner.mutation(api.publishers.save, { instanceId: INSTANCE_ID, adapter: "postiz", url: "https://postiz.example.com", apiKey: "secret" });
  await owner.mutation(api.publishers.addChannel, { adapter: "postiz", instanceId: INSTANCE_ID, channelId: "ch-1", channelName: "Example", channelService: "instagram", channelProfile: "example" });
  const ids = await t.run(async (ctx) => {
    // The planning Run the plan came from; any Run will do here.
    const planningMissionId = await ctx.db.insert("missions", { ownerId: OWNER.subject, instanceId: INSTANCE_ID, templateId: TEMPLATE_ID, type: "make_image", status: "done", payload: {}, createdAt: 1, updatedAt: 1 } as never);
    const runId = await ctx.db.insert("runs", { missionId: planningMissionId, ownerId: OWNER.subject, instanceId: INSTANCE_ID, templateId: TEMPLATE_ID, agentName: "a", sessionKey: "s", status: "completed", createdAt: 1, updatedAt: 1 });
    const cycleId = await ctx.db.insert("strategicCycles", {
      ownerId: OWNER.subject, instanceId: INSTANCE_ID, number: 1, status: "active", createdAt: 1, approvedAt: 1, startedAt: START, expectedEndAt: END,
      configuration: { cycleDurationDays: 7, observationDays: 7, productionTargets: [], timezone: "UTC" },
    });
    const planId = await ctx.db.insert("contentPlans", { ownerId: OWNER.subject, instanceId: INSTANCE_ID, runId, strategicCycleId: cycleId, rationale: "r", decisions: [D1], status: "approved", createdAt: 1 });
    const recipeId = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE_ID, templateId: TEMPLATE_ID, missionType: "make_image", name: "R", description: "d" });
    const contentIds: Id<"plannedContents">[] = [];
    for (let day = 1; day <= contents; day++) {
      contentIds.push(await ctx.db.insert("plannedContents", {
        ownerId: OWNER.subject, instanceId: INSTANCE_ID, planId, contentType: "image", missionType: "make_image", recipeId, publishTargets: [TARGET],
        title: `Content ${day}`, brief: "b", cycleDay: day, plannedTime: "09:00", publishAt: START + (day - 1) * DAY + 9 * HOUR, decisionId: "d1", rationale: "w", status: "approved", createdAt: 1,
      }));
    }
    return { cycleId, contentIds };
  });
  return { t, owner, ...ids };
}

/** Production Start of a Planned Content: its Mission, waiting for review, with an image ready to publish. */
async function startMission(t: ReturnType<typeof convexTest>, cycleId: Id<"strategicCycles">, plannedContentId: Id<"plannedContents">, extra: Record<string, unknown> = {}) {
  return await t.run(async (ctx) => {
    const content = (await ctx.db.get(plannedContentId))!;
    const missionId = await ctx.db.insert("missions", {
      ownerId: OWNER.subject, instanceId: INSTANCE_ID, templateId: TEMPLATE_ID, type: "make_image", status: "to_validate",
      payload: { publishTargets: [TARGET], publishAt: content.publishAt }, plannedContentId, strategicCycleId: cycleId,
      lastResult: { status: "needs_human_review", summary: "Ready", reviewQuestions: [], artifact: { external: { service: "media", id: "42" }, publishable: { kind: "image", imageUrl: "https://cdn.example.com/i.png", caption: "Hello" } } },
      createdAt: Date.now(), updatedAt: Date.now(), ...extra,
    } as never);
    await ctx.db.patch(plannedContentId, { production: { missionId, startedAt: Date.now(), trigger: "automatic" } });
    return missionId;
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("after the end of its cycle", () => {
  it("the automatic approve and publish chain approves a cycle Mission but publishes nothing", async () => {
    vi.setSystemTime(END + HOUR);
    const { t, owner, cycleId, contentIds } = await seed();
    const missionId = await startMission(t, cycleId, contentIds[0]!, { autoPublish: true });
    const postiz = stubPostiz();

    await t.action(internal.missions_node.autoPublishChain, { missionId });

    expect(posted(postiz)).toBe(false);
    expect((await owner.query(api.missions.get, { missionId }))?.status).toBe("approved");
    expect(await owner.query(api.publications.listForMission, { missionId })).toEqual([]);
  });

  it("the chain still publishes a cycle Mission while its cycle runs", async () => {
    vi.setSystemTime(START + 3 * DAY);
    const { t, owner, cycleId, contentIds } = await seed();
    const missionId = await startMission(t, cycleId, contentIds[0]!, { autoPublish: true });
    const postiz = stubPostiz();

    await t.action(internal.missions_node.autoPublishChain, { missionId });

    expect(posted(postiz)).toBe(true);
    expect(await owner.query(api.publications.listForMission, { missionId })).toMatchObject([{ status: "published" }]);
  });
});

describe("Late publication", () => {
  it("is an explicit publication after the cycle's end, flagged, with its planned and actual times", async () => {
    vi.setSystemTime(END + HOUR);
    const { t, owner, cycleId, contentIds } = await seed();
    const missionId = await startMission(t, cycleId, contentIds[0]!);
    const postiz = stubPostiz();
    await owner.action(api.missions_node.performReviewAction, { missionId, actionKey: "approve" });
    expect(posted(postiz)).toBe(false);

    vi.setSystemTime(END + DAY);
    await owner.action(api.missions_node.performReviewAction, { missionId, actionKey: "publish" });

    expect(posted(postiz)).toBe(true);
    expect(await owner.query(api.publications.listForMission, { missionId })).toMatchObject([
      { status: "published", late: true, plannedAt: START + 9 * HOUR, publishedAt: END + DAY },
    ]);
  });

  it("is not a post scheduled within the cycle that the poll finds out after its end", async () => {
    vi.setSystemTime(START);
    const { t, owner, cycleId, contentIds } = await seed();
    const missionId = await startMission(t, cycleId, contentIds[0]!);
    const postiz = stubPostiz();
    await owner.action(api.missions_node.performReviewAction, { missionId, actionKey: "approve" });
    expect(await owner.query(api.publications.listForMission, { missionId })).toMatchObject([{ status: "scheduled", scheduledAt: START + 9 * HOUR }]);

    vi.setSystemTime(END + HOUR);
    vi.stubGlobal("fetch", (url: unknown, init?: RequestInit) =>
      String(url).includes("/api/public/v1/posts?") && !init?.method
        ? Promise.resolve(json({ posts: [{ id: "post-1", state: "PUBLISHED", publishDate: new Date(START + 9 * HOUR).toISOString() }] }))
        : postiz(url, init),
    );
    await t.action(internal.publication_polling_node.pollScheduled, {});

    expect(await owner.query(api.publications.listForMission, { missionId })).toMatchObject([
      { status: "published", late: false, publishedAt: START + 9 * HOUR },
    ]);
  });

  it("is not a publication within the cycle", async () => {
    vi.setSystemTime(START + 2 * DAY);
    const { t, owner, cycleId, contentIds } = await seed();
    const missionId = await startMission(t, cycleId, contentIds[0]!, { status: "approved" });
    stubPostiz();
    await owner.action(api.missions_node.performReviewAction, { missionId, actionKey: "publish" });

    expect(await owner.query(api.publications.listForMission, { missionId })).toMatchObject([
      { status: "published", late: false, plannedAt: START + 9 * HOUR, publishedAt: START + 2 * DAY },
    ]);
  });
});

describe("a cycle's execution", () => {
  it("counts Late publications in their own cycle and leaves contents never published as Unmet targets", async () => {
    // Day 3: the first two planned times have passed, so approving the second schedules nothing.
    vi.setSystemTime(START + 2 * DAY);
    const { t, owner, cycleId, contentIds } = await seed(3);
    const [onTime, late] = [await startMission(t, cycleId, contentIds[0]!, { status: "approved" }), await startMission(t, cycleId, contentIds[1]!)];
    stubPostiz();
    await owner.action(api.missions_node.performReviewAction, { missionId: onTime, actionKey: "publish" });
    await owner.action(api.missions_node.performReviewAction, { missionId: late, actionKey: "approve" });
    expect(await owner.query(api.strategic_cycles.execution, { cycleId })).toEqual({ planned: 3, published: 1, late: 0, pending: 2, unmet: 0 });

    vi.setSystemTime(END);
    await t.mutation(internal.strategic_cycles.close, { cycleId });
    expect((await owner.query(api.missions.get, { missionId: late }))?.status).toBe("approved");
    expect(await owner.query(api.strategic_cycles.execution, { cycleId })).toEqual({ planned: 3, published: 1, late: 0, pending: 0, unmet: 2 });

    vi.setSystemTime(END + 2 * DAY);
    await owner.action(api.missions_node.performReviewAction, { missionId: late, actionKey: "publish" });
    expect(await owner.query(api.strategic_cycles.execution, { cycleId })).toEqual({ planned: 3, published: 2, late: 1, pending: 0, unmet: 1 });
  });
});
