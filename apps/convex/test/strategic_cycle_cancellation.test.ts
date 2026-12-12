import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Doc, Id } from "../_generated/dataModel";
import { installPostiz } from "./postiz_fixture";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, useTemplateRegistry } from "./helpers/template_registry.helpers";
import { D1 } from "./helpers/decisions.helpers";

vi.mock("../publisher/load_node.js", async () => (await import("./postiz_fixture")).postizLoaderModule);

// Strategic Cycle cancellation (ADR-108, PRD strategic-cycles §4, issue #422): propagation to the plan, the contents
// not started, the Missions and their pending Publications; idempotent; and refused at every entry point downstream.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../automatic_start.ts": () => import("../automatic_start.js"),
  "../commands.ts": () => import("../commands.js"),
  "../events.ts": () => import("../events.js"),
  "../instances.ts": () => import("../instances.js"),
  "../missions.ts": () => import("../missions.js"),
  "../missions_node.ts": () => import("../missions_node.js"),
  "../production_start.ts": () => import("../production_start.js"),
  "../publications.ts": () => import("../publications.js"),
  "../publication_polling.ts": () => import("../publication_polling.js"),
  "../publication_polling_node.ts": () => import("../publication_polling_node.js"),
  "../publisher_node.ts": () => import("../publisher_node.js"),
  "../publishers.ts": () => import("../publishers.js"),
  "../runs.ts": () => import("../runs.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../strategic_cycles.ts": () => import("../strategic_cycles.js"),
};

const INSTANCE_ID = "openclaw-cycle-cancellation";
const TEMPLATE_ID = "@test/image-maker";
const OWNER = { name: "Owner", email: "o@e.com", tokenIdentifier: "test|cancel", subject: "cancel-owner" };
const STRANGER = { name: "Stranger", email: "s@e.com", tokenIdentifier: "test|stranger", subject: "stranger" };
const TARGET = "instagram:example";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = Date.UTC(2030, 0, 1);
const END = START + 7 * DAY;
const NEXT_END = END + 7 * DAY;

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

type Seeded = Awaited<ReturnType<typeof seed>>;

/** A Project with an active 7-day cycle (#1) from START, its approved plan and `contents` Planned Contents (day 1, 2, ...). */
async function seed(contents = 2) {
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
    const planningMissionId = await ctx.db.insert("missions", { ownerId: OWNER.subject, instanceId: INSTANCE_ID, templateId: TEMPLATE_ID, type: "make_image", status: "done", payload: {}, createdAt: 1, updatedAt: 1 } as never);
    const runId = await ctx.db.insert("runs", { missionId: planningMissionId, ownerId: OWNER.subject, instanceId: INSTANCE_ID, templateId: TEMPLATE_ID, agentName: "a", sessionKey: "s", status: "completed", createdAt: 1, updatedAt: 1 });
    const recipeId = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE_ID, templateId: TEMPLATE_ID, missionType: "make_image", name: "R", description: "d" });
    return { runId, recipeId };
  });
  const first = await addCycle(t, ids, 1, "active", START, END, contents);
  return { t, owner, ...ids, ...first };
}

/** Another cycle of the Project, with its approved plan and Planned Contents. */
async function addCycle(
  t: ReturnType<typeof convexTest>,
  ids: { runId: Id<"runs">; recipeId: Id<"productionRecipes"> },
  number: number,
  status: Doc<"strategicCycles">["status"],
  startedAt: number,
  expectedEndAt: number,
  contents = 2,
) {
  return await t.run(async (ctx) => {
    const cycleId = await ctx.db.insert("strategicCycles", {
      ownerId: OWNER.subject, instanceId: INSTANCE_ID, number, status, createdAt: 1, approvedAt: 1, startedAt, expectedEndAt,
      renewalAt: expectedEndAt - 2 * DAY,
      configuration: { cycleDurationDays: 7, observationDays: 7, productionTargets: [], timezone: "UTC" },
    });
    const planId = await ctx.db.insert("contentPlans", { ownerId: OWNER.subject, instanceId: INSTANCE_ID, runId: ids.runId, strategicCycleId: cycleId, rationale: "r", decisions: [D1], status: "approved", createdAt: 1 });
    const contentIds: Id<"plannedContents">[] = [];
    for (let day = 1; day <= contents; day++) {
      contentIds.push(await ctx.db.insert("plannedContents", {
        ownerId: OWNER.subject, instanceId: INSTANCE_ID, planId, contentType: "image", missionType: "make_image", recipeId: ids.recipeId, publishTargets: [TARGET],
        title: `Content ${day}`, brief: "b", cycleDay: day, plannedTime: "09:00", publishAt: startedAt + (day - 1) * DAY + 9 * HOUR, decisionId: "d1", rationale: "w", status: "approved", createdAt: 1,
      }));
    }
    return { cycleId, planId, contentIds };
  });
}

/** Production Start of a Planned Content: its Mission, with an image ready to publish. */
async function startMission(
  t: ReturnType<typeof convexTest>,
  cycleId: Id<"strategicCycles">,
  plannedContentId: Id<"plannedContents">,
  extra: Record<string, unknown> = {},
) {
  return await t.run(async (ctx) => {
    const content = (await ctx.db.get(plannedContentId))!;
    const missionId = await ctx.db.insert("missions", {
      ownerId: OWNER.subject, instanceId: INSTANCE_ID, templateId: TEMPLATE_ID, type: "make_image", status: "to_validate", name: content.title,
      payload: { publishTargets: [TARGET], publishAt: content.publishAt }, plannedContentId, strategicCycleId: cycleId,
      lastResult: { status: "needs_human_review", summary: "Ready", reviewQuestions: [], artifact: { external: { service: "media", id: "42" }, publishable: { kind: "image", imageUrl: "https://cdn.example.com/i.png", caption: "Hello" } } },
      createdAt: Date.now(), updatedAt: Date.now(), ...extra,
    } as never);
    await ctx.db.patch(plannedContentId, { production: { missionId, startedAt: Date.now(), trigger: "automatic" } });
    return missionId;
  });
}

/** A Run of a Mission in the given status. */
const runOf = (s: Seeded, missionId: Id<"missions">, status: Doc<"runs">["status"]) =>
  s.t.run((ctx) => ctx.db.insert("runs", { missionId, ownerId: OWNER.subject, instanceId: INSTANCE_ID, templateId: TEMPLATE_ID, agentName: "a", sessionKey: `session-${status}`, status, createdAt: Date.now(), updatedAt: Date.now() }));

const publicationOf = (s: Seeded, missionId: Id<"missions">, status: Doc<"publications">["status"], extra: Record<string, unknown> = {}) =>
  s.t.run((ctx) => ctx.db.insert("publications", { missionId, instanceId: INSTANCE_ID, target: TARGET, status, createdAt: Date.now(), updatedAt: Date.now(), ...extra }));

const cancel = (s: Seeded, cycleId: Id<"strategicCycles">, note?: string) => s.owner.mutation(api.strategic_cycles.cancel, { cycleId, ...(note !== undefined ? { note } : {}) });
const get = <T extends "strategicCycles" | "contentPlans" | "plannedContents" | "missions" | "runs" | "publications">(s: Seeded, table: T, id: Id<T>) => s.t.run((ctx) => ctx.db.get(id));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START + 2 * DAY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("propagation", () => {
  it("cancels the cycle and its plan, the contents not started, the Missions and their pending Publications, and keeps what was produced", async () => {
    const s = await seed(4);
    const [notStarted, waiting, running, published] = s.contentIds as [Id<"plannedContents">, Id<"plannedContents">, Id<"plannedContents">, Id<"plannedContents">];
    const waitingMission = await startMission(s.t, s.cycleId, waiting);
    const pending = await publicationOf(s, waitingMission, "pending");
    const runningMission = await startMission(s.t, s.cycleId, running, { status: "doing" });
    const liveRun = await runOf(s, runningMission, "running");
    const queuedRun = await runOf(s, runningMission, "pending");
    const doneMission = await startMission(s.t, s.cycleId, published, { status: "done" });
    const kept = await publicationOf(s, doneMission, "published", { publishedAt: START + DAY });

    await cancel(s, s.cycleId, "Wrong audience");

    expect(await get(s, "strategicCycles", s.cycleId)).toMatchObject({ status: "cancelled", cancelledAt: START + 2 * DAY, cancelNote: "Wrong audience" });
    expect(await get(s, "contentPlans", s.planId)).toMatchObject({ status: "cancelled", cancelledAt: START + 2 * DAY });
    expect(await get(s, "plannedContents", notStarted)).toMatchObject({ status: "cancelled", cancelledAt: START + 2 * DAY });
    // A content already started stays what it was: its Mission is the one that stops.
    expect(await get(s, "plannedContents", waiting)).toMatchObject({ status: "approved" });
    expect(await get(s, "missions", waitingMission)).toMatchObject({ status: "cancelled" });
    expect(await get(s, "missions", runningMission)).toMatchObject({ status: "cancelled" });
    expect(await get(s, "runs", liveRun)).toMatchObject({ status: "cancelled" });
    expect(await get(s, "runs", queuedRun)).toMatchObject({ status: "cancelled" });
    expect(await get(s, "publications", pending)).toMatchObject({ status: "cancelled" });
    // Everything produced, published and measured is kept.
    expect(await get(s, "missions", doneMission)).toMatchObject({ status: "done" });
    expect(await get(s, "publications", kept)).toMatchObject({ status: "published" });
  });

  it("leaves a Publication already scheduled at the Publisher alone", async () => {
    const s = await seed(1);
    const mission = await startMission(s.t, s.cycleId, s.contentIds[0]!);
    const scheduled = await publicationOf(s, mission, "scheduled", { scheduledAt: START + 3 * DAY, externalId: "post-1" });
    await cancel(s, s.cycleId);
    expect(await get(s, "publications", scheduled)).toMatchObject({ status: "scheduled", externalId: "post-1" });
  });

  it("is idempotent: cancelling a cancelled cycle changes nothing", async () => {
    const s = await seed(1);
    await cancel(s, s.cycleId, "First reason");
    vi.setSystemTime(START + 3 * DAY);
    expect(await cancel(s, s.cycleId, "Second reason")).toMatchObject({ alreadyCancelled: true });
    expect(await get(s, "strategicCycles", s.cycleId)).toMatchObject({ status: "cancelled", cancelledAt: START + 2 * DAY, cancelNote: "First reason" });
  });

  it("stops no later than any Run or Mission it leaves: no non-terminal Mission or Run remains", async () => {
    const s = await seed(3);
    for (const [index, status] of (["todo", "blocked", "failed"] as const).entries()) {
      const missionId = await startMission(s.t, s.cycleId, s.contentIds[index]!, { status });
      await runOf(s, missionId, status === "todo" ? "pending" : "failed");
    }
    await cancel(s, s.cycleId);
    const missions = await s.t.run((ctx) => ctx.db.query("missions").withIndex("by_cycle_status", (q) => q.eq("strategicCycleId", s.cycleId)).collect());
    expect(missions.map((mission) => mission.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
    const runs = await s.t.run((ctx) => ctx.db.query("runs").collect());
    expect(runs.filter((run) => run.status === "pending" || run.status === "running" || run.status === "dispatching")).toEqual([]);
  });

  it("refuses a cycle that is preparing or closed, a stranger, and a note that is too long", async () => {
    const s = await seed(1);
    const preparing = await s.t.run((ctx) => ctx.db.insert("strategicCycles", { ownerId: OWNER.subject, instanceId: INSTANCE_ID, number: 2, status: "preparing", createdAt: 1, configuration: { cycleDurationDays: 7, observationDays: 7, productionTargets: [], timezone: "UTC" } }));
    await expect(cancel(s, preparing)).rejects.toThrow(/Cycle #2/);
    await s.t.run((ctx) => ctx.db.patch(s.cycleId, { status: "closed" }));
    await expect(cancel(s, s.cycleId)).rejects.toThrow(/Cycle #1/);
    await s.t.run((ctx) => ctx.db.patch(s.cycleId, { status: "active" }));
    await expect(s.t.withIdentity(STRANGER).mutation(api.strategic_cycles.cancel, { cycleId: s.cycleId })).rejects.toThrow();
    await expect(cancel(s, s.cycleId, "x".repeat(2001))).rejects.toThrow(/at most 2000/);
    expect(await get(s, "strategicCycles", s.cycleId)).toMatchObject({ status: "active" });
  });
});

describe("the active and the scheduled cycle", () => {
  it("cancelling the active cycle leaves the scheduled one, which starts at its own start", async () => {
    const s = await seed(1);
    const next = await addCycle(s.t, s, 2, "scheduled", END, NEXT_END, 1);
    await cancel(s, s.cycleId);
    expect(await get(s, "strategicCycles", next.cycleId)).toMatchObject({ status: "scheduled" });
    expect(await get(s, "contentPlans", next.planId)).toMatchObject({ status: "approved" });
    expect(await get(s, "plannedContents", next.contentIds[0]!)).toMatchObject({ status: "approved" });

    vi.setSystemTime(END + HOUR);
    await s.t.mutation(internal.strategic_cycles.tick, {});
    expect(await get(s, "strategicCycles", next.cycleId)).toMatchObject({ status: "active" });
    expect(await get(s, "strategicCycles", s.cycleId)).toMatchObject({ status: "cancelled" });
  });

  it("starts the scheduled cycle at once when the cancelled active cycle had already ended", async () => {
    const s = await seed(1);
    const next = await addCycle(s.t, s, 2, "scheduled", END, NEXT_END, 1);
    vi.setSystemTime(END + HOUR);
    await cancel(s, s.cycleId);
    expect(await get(s, "strategicCycles", next.cycleId)).toMatchObject({ status: "active" });
  });

  it("cancelling the scheduled cycle leaves the active one running", async () => {
    const s = await seed(1);
    const next = await addCycle(s.t, s, 2, "scheduled", END, NEXT_END, 1);
    await cancel(s, next.cycleId);
    expect(await get(s, "strategicCycles", next.cycleId)).toMatchObject({ status: "cancelled" });
    expect(await get(s, "strategicCycles", s.cycleId)).toMatchObject({ status: "active" });
    expect(await get(s, "plannedContents", s.contentIds[0]!)).toMatchObject({ status: "approved" });
    // The cycle that ends does not activate a cancelled one.
    vi.setSystemTime(END + HOUR);
    await s.t.mutation(internal.strategic_cycles.tick, {});
    expect(await get(s, "strategicCycles", next.cycleId)).toMatchObject({ status: "cancelled" });
    expect(await get(s, "strategicCycles", s.cycleId)).toMatchObject({ status: "closed" });
  });

  it("a cancelled cycle is never renewed or closed", async () => {
    const s = await seed(1);
    await cancel(s, s.cycleId);
    expect((await get(s, "strategicCycles", s.cycleId))!.renewalAt).toBeUndefined();
    vi.setSystemTime(END + 5 * DAY);
    await s.t.mutation(internal.strategic_cycles.tick, {});
    expect(await get(s, "strategicCycles", s.cycleId)).toMatchObject({ status: "cancelled" });
    expect(await s.t.run((ctx) => ctx.db.query("strategicCycles").collect())).toHaveLength(1);
  });
});

describe("every downstream entry point refuses a cancelled cycle", () => {
  it("does not dispatch a Run: retry, revision and resume", async () => {
    const s = await seed(1);
    const missionId = await startMission(s.t, s.cycleId, s.contentIds[0]!, { status: "failed" });
    const runId = await runOf(s, missionId, "failed");
    await cancel(s, s.cycleId);
    await expect(s.owner.mutation(api.missions.retryMission, { missionId, sourceRunId: runId })).rejects.toThrow(/not failed or blocked|cancelled/);
    // Defense in depth: even a Mission put back to failed, in a cancelled cycle, is not retried.
    await s.t.run((ctx) => ctx.db.patch(missionId, { status: "failed" }));
    await expect(s.owner.mutation(api.missions.retryMission, { missionId, sourceRunId: runId })).rejects.toThrow(/Cycle #1 was cancelled/);
    await expect(s.t.mutation(internal.missions.rejectMission, { missionId, ownerId: OWNER.subject, feedback: "again", eventType: "ReviewRejected" })).rejects.toThrow(/Cycle #1 was cancelled/);
    expect(await s.t.mutation(internal.missions.resumeMission, { missionId, intermediateResult: {} })).toEqual({ runId: null });
    expect(await s.t.run((ctx) => ctx.db.query("runs").collect()).then((runs) => runs.filter((run) => run.status === "pending"))).toEqual([]);
  });

  it("does not start production, manually or automatically", async () => {
    const s = await seed(2);
    const [started, unstarted] = s.contentIds as [Id<"plannedContents">, Id<"plannedContents">];
    const missionId = await startMission(s.t, s.cycleId, started);
    await cancel(s, s.cycleId);
    // A started content whose Mission was deleted stays `approved`: it is not restarted in a cancelled cycle.
    await s.t.run((ctx) => ctx.db.delete(missionId));
    await expect(s.owner.mutation(api.production_start.start, { contentId: started })).rejects.toThrow(/Cycle #1 was cancelled/);
    await expect(s.owner.mutation(api.production_start.start, { contentId: unstarted })).rejects.toThrow(/approved Planned Content|Cycle #1 was cancelled/);
    // Whatever the state of a content, the automatic pass starts nothing in a cancelled cycle.
    await s.t.run((ctx) => ctx.db.patch(unstarted, { status: "approved" }));
    await s.t.mutation(internal.automatic_start.startContent, { contentId: unstarted });
    await expect(s.owner.mutation(api.production_start.start, { contentId: unstarted })).rejects.toThrow(/Cycle #1 was cancelled/);
    expect(await s.t.run((ctx) => ctx.db.query("missions").collect()).then((missions) => missions.filter((m) => m.plannedContentId))).toEqual([]);
  });

  it("ignores the completion of a Run that finishes after the cancellation", async () => {
    const s = await seed(1);
    const missionId = await startMission(s.t, s.cycleId, s.contentIds[0]!, { status: "doing" });
    const runId = await runOf(s, missionId, "running");
    await cancel(s, s.cycleId);
    const result = { status: "needs_human_review" as const, summary: "Ready", reviewQuestions: [] };
    expect(await s.t.mutation(internal.runs.markCompleted, { runId, result })).toEqual({ applied: false });
    expect(await s.t.mutation(internal.runs.markFailed, { runId, code: "dispatch_failed", message: "late" })).toEqual({ applied: false });
    expect(await get(s, "missions", missionId)).toMatchObject({ status: "cancelled" });
  });

  it("does not approve or complete a stopped Mission, even from a stale read of it", async () => {
    const s = await seed(1);
    const missionId = await startMission(s.t, s.cycleId, s.contentIds[0]!);
    const postiz = stubPostiz();
    await cancel(s, s.cycleId);
    await expect(s.owner.action(api.missions_node.performReviewAction, { missionId, actionKey: "approve" })).rejects.toThrow();
    await expect(s.t.mutation(internal.missions.markApproved, { missionId })).rejects.toThrow(/Cycle #1 was cancelled/);
    await s.t.mutation(internal.missions.markDone, { missionId });
    expect(await get(s, "missions", missionId)).toMatchObject({ status: "cancelled" });
    expect(posted(postiz)).toBe(false);
  });

  it("does not publish: dispatch, the automatic chain and the scheduled continuation", async () => {
    const s = await seed(1);
    const missionId = await startMission(s.t, s.cycleId, s.contentIds[0]!, { status: "approved", autoPublish: true });
    const postiz = stubPostiz();
    await cancel(s, s.cycleId);
    await expect(s.t.mutation(internal.publications.beginAll, { missionId })).rejects.toThrow(/Cycle #1 was cancelled/);
    await expect(s.owner.action(api.missions_node.performReviewAction, { missionId, actionKey: "publish" })).rejects.toThrow();
    await s.t.action(internal.missions_node.autoPublishChain, { missionId });
    expect(await s.t.query(internal.missions.publishesAutomatically, { missionId })).toBe(false);
    expect(posted(postiz)).toBe(false);
    expect(await s.owner.query(api.publications.listForMission, { missionId })).toEqual([]);
  });

  it("does not let a cancelled Publication be claimed for sending", async () => {
    const s = await seed(1);
    const missionId = await startMission(s.t, s.cycleId, s.contentIds[0]!, { status: "approved" });
    const publicationId = await publicationOf(s, missionId, "pending");
    await cancel(s, s.cycleId);
    const claimed = await s.t.mutation(internal.publications.markSubmitting, {
      publicationId, media: [], attemptDate: Date.now(), context: { adapter: "postiz", url: "https://postiz.example.com", channelId: "ch-1", publishable: {} },
    });
    expect(claimed).toBe(false);
  });
});

describe("concurrency", () => {
  it("a completion that lands first is kept for review, then cancelled with its Mission; one that lands after changes nothing", async () => {
    const s = await seed(2);
    const [first, second] = s.contentIds as [Id<"plannedContents">, Id<"plannedContents">];
    const doneFirst = await startMission(s.t, s.cycleId, first, { status: "doing" });
    const runFirst = await runOf(s, doneFirst, "running");
    const doneAfter = await startMission(s.t, s.cycleId, second, { status: "doing" });
    const runAfter = await runOf(s, doneAfter, "running");
    const result = { status: "success" as const, summary: "Done" };

    expect(await s.t.mutation(internal.runs.markCompleted, { runId: runFirst, result })).toEqual({ applied: true });
    await Promise.all([
      cancel(s, s.cycleId),
      s.t.mutation(internal.runs.markCompleted, { runId: runAfter, result }),
    ]);

    // Whichever order the two committed in, nothing is left running, and what was done is kept as done.
    expect(await get(s, "missions", doneFirst)).toMatchObject({ status: "done" });
    const late = await get(s, "missions", doneAfter);
    expect(["done", "cancelled"]).toContain(late!.status);
    expect(await get(s, "strategicCycles", s.cycleId)).toMatchObject({ status: "cancelled" });
    expect((await get(s, "runs", runAfter))!.status).not.toBe("running");
  });

  it("two cancellations at once cancel once", async () => {
    const s = await seed(1);
    const missionId = await startMission(s.t, s.cycleId, s.contentIds[0]!, { status: "doing" });
    await runOf(s, missionId, "running");
    const results = await Promise.all([cancel(s, s.cycleId, "Note"), cancel(s, s.cycleId, "Other")]);
    expect(results.filter((result) => result.alreadyCancelled)).toHaveLength(1);
    expect(await get(s, "strategicCycles", s.cycleId)).toMatchObject({ status: "cancelled" });
  });
});

describe("cancellationPreview", () => {
  it("lists the Missions that stop and the posts already scheduled at a Publisher that the user must delete", async () => {
    const s = await seed(4);
    const [notStarted, waiting, scheduledContent, done] = s.contentIds as [Id<"plannedContents">, Id<"plannedContents">, Id<"plannedContents">, Id<"plannedContents">];
    void notStarted;
    const waitingMission = await startMission(s.t, s.cycleId, waiting, { status: "doing" });
    await publicationOf(s, waitingMission, "pending");
    const scheduledMission = await startMission(s.t, s.cycleId, scheduledContent, { status: "approved" });
    await publicationOf(s, scheduledMission, "scheduled", { scheduledAt: START + 4 * DAY, externalId: "post-1", externalUrl: "https://postiz.example.com/p/1" });
    const doneMission = await startMission(s.t, s.cycleId, done, { status: "done" });
    await publicationOf(s, doneMission, "published", { publishedAt: START + DAY });

    const preview = await s.owner.query(api.strategic_cycles.cancellationPreview, { cycleId: s.cycleId });

    expect(preview).toMatchObject({
      number: 1,
      status: "active",
      contentsNotStarted: 1,
      pendingPublications: 1,
      missions: expect.arrayContaining([
        expect.objectContaining({ missionId: waitingMission, name: "Content 2", status: "doing" }),
        expect.objectContaining({ missionId: scheduledMission, name: "Content 3", status: "approved" }),
      ]),
      scheduledPosts: [{ missionName: "Content 3", target: TARGET, scheduledAt: START + 4 * DAY, externalUrl: "https://postiz.example.com/p/1" }],
    });
    expect(preview!.missions).toHaveLength(2);
  });

  it("is empty for a stranger and for a cycle that cannot be cancelled", async () => {
    const s = await seed(1);
    expect(await s.t.withIdentity(STRANGER).query(api.strategic_cycles.cancellationPreview, { cycleId: s.cycleId })).toBeNull();
    await cancel(s, s.cycleId);
    expect(await s.owner.query(api.strategic_cycles.cancellationPreview, { cycleId: s.cycleId })).toBeNull();
  });
});

describe("what a cancelled cycle leaves behind", () => {
  it("counts a content cancelled with its cycle, and a stopped Mission, as Unmet targets, never as pending", async () => {
    const s = await seed(2);
    await startMission(s.t, s.cycleId, s.contentIds[1]!, { status: "doing" });
    await cancel(s, s.cycleId);
    expect(await s.owner.query(api.strategic_cycles.execution, { cycleId: s.cycleId })).toEqual({ planned: 2, published: 0, late: 0, pending: 0, unmet: 2 });
  });
});
