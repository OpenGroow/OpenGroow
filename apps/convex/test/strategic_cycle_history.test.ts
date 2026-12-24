import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { D1 } from "./helpers/decisions.helpers";

// The Strategic Cycles tab of The Engine (ADR-108, issue #426): the history of a Project's cycles, newest first, and
// the execution of a cycle by decision, as a funnel derived on read from the plan, its Missions and their Publications.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../strategic_cycle_history.ts": () => import("../strategic_cycle_history"),
  "../strategic_cycles.ts": () => import("../strategic_cycles"),
};

const INSTANCE = "openclaw-history";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|history", subject: "history-owner" };
const STRANGER = { name: "Other", email: "x@example.com", tokenIdentifier: "test|stranger", subject: "stranger" };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = Date.UTC(2030, 0, 1);
const END = START + 7 * DAY;
const D2 = { id: "d2", kind: "explore" as const, statement: "Try short videos", rationale: "Untested", follows: [] as string[] };
const config = { cycleDurationDays: 7, observationDays: 30, productionTargets: [], timezone: "UTC" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(END + 3 * DAY);
});
afterEach(() => {
  vi.useRealTimers();
});

async function seed() {
  const t = convexTest(schema, modules);
  await t.run((ctx) => {
    const now = new Date().toISOString();
    return insertInstance(ctx, { jobId: "job-history", status: "running", createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject });
  });
  return { t, owner: t.withIdentity(OWNER) };
}

/** A cycle with an approved plan of the given decisions, and its Planned Contents. */
async function planned(
  t: Awaited<ReturnType<typeof seed>>["t"],
  contents: Array<{ decisionId: string; status?: "approved" | "cancelled" }>,
  cycle: { number?: number; status?: "active" | "closed" | "cancelled" | "preparing"; expectedEndAt?: number } = {},
) {
  return await t.run(async (ctx) => {
    const cycleId = await ctx.db.insert("strategicCycles", {
      ownerId: OWNER.subject, instanceId: INSTANCE, number: cycle.number ?? 1, status: cycle.status ?? "closed", createdAt: 1,
      approvedAt: 2, startedAt: START, expectedEndAt: cycle.expectedEndAt ?? END, endedAt: END, configuration: config,
    });
    const mission = await ctx.db.insert("missions", { ownerId: OWNER.subject, instanceId: INSTANCE, templateId: "t", type: "x", status: "done", payload: {}, createdAt: 1, updatedAt: 1 } as never);
    const runId = await ctx.db.insert("runs", { missionId: mission, ownerId: OWNER.subject, instanceId: INSTANCE, templateId: "t", agentName: "a", sessionKey: "s", status: "completed", createdAt: 1, updatedAt: 1 });
    const planId = await ctx.db.insert("contentPlans", { ownerId: OWNER.subject, instanceId: INSTANCE, runId, strategicCycleId: cycleId, rationale: "r", decisions: [D1, D2], status: "approved", createdAt: 1 });
    const recipeId = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: "t", missionType: "x", name: "R", description: "d" });
    const contentIds: Id<"plannedContents">[] = [];
    for (const [i, content] of contents.entries()) {
      contentIds.push(await ctx.db.insert("plannedContents", {
        ownerId: OWNER.subject, instanceId: INSTANCE, planId, contentType: "image", missionType: "x", recipeId, publishTargets: ["blog:example"],
        title: `Content ${i + 1}`, brief: "b", cycleDay: i + 1, plannedTime: "09:00", publishAt: START + i * DAY, decisionId: content.decisionId, rationale: "w",
        status: content.status ?? "approved", createdAt: 1,
      }));
    }
    return { cycleId, planId, contentIds };
  });
}

/** Production Start of a content: its Mission in `status`, with optional Publications `[status, publishedAt]`. */
async function produce(
  t: Awaited<ReturnType<typeof seed>>["t"], cycleId: Id<"strategicCycles">, contentId: Id<"plannedContents">,
  status: "doing" | "to_validate" | "approved" | "done" | "cancelled" | "skipped", publications: Array<["published" | "failed", number]> = [],
) {
  return await t.run(async (ctx) => {
    const missionId = await ctx.db.insert("missions", { ownerId: OWNER.subject, instanceId: INSTANCE, templateId: "t", type: "x", status, payload: {}, plannedContentId: contentId, strategicCycleId: cycleId, createdAt: 1, updatedAt: 1 } as never);
    await ctx.db.patch(contentId, { production: { missionId, startedAt: 1, trigger: "automatic" } });
    for (const [pubStatus, publishedAt] of publications) {
      await ctx.db.insert("publications", { missionId, instanceId: INSTANCE, target: "blog:example", status: pubStatus, publishedAt, createdAt: publishedAt, updatedAt: publishedAt } as never);
    }
    return missionId;
  });
}

describe("history", () => {
  it("lists the cycles newest first, with number, dates, configuration, plan, status and execution", async () => {
    const { t, owner } = await seed();
    const first = await planned(t, [{ decisionId: "d1" }], { number: 1 });
    await produce(t, first.cycleId, first.contentIds[0]!, "done", [["published", START + HOUR]]);
    await planned(t, [{ decisionId: "d1" }, { decisionId: "d2" }], { number: 2, status: "cancelled" });
    await t.run((ctx) => ctx.db.insert("strategicCycles", { ownerId: OWNER.subject, instanceId: INSTANCE, number: 3, status: "preparing", createdAt: 5, configuration: config }));

    const history = await owner.query(api.strategic_cycle_history.list, { instanceId: INSTANCE });

    expect(history?.map((c) => [c.number, c.status])).toEqual([[3, "preparing"], [2, "cancelled"], [1, "closed"]]);
    expect(history?.[2]).toMatchObject({
      cycleDurationDays: 7, observationDays: 30, startedAt: START, expectedEndAt: END, endedAt: END,
      plan: { _id: first.planId, status: "approved", decisions: 2 },
      execution: { planned: 1, published: 1, late: 0, pending: 0, unmet: 0 },
    });
    expect(history?.[0]).toMatchObject({ plan: null, execution: { planned: 0 } });
  });

  it("is bounded to the most recent cycles", async () => {
    const { t, owner } = await seed();
    await t.run(async (ctx) => {
      for (let number = 1; number <= 30; number++) {
        await ctx.db.insert("strategicCycles", { ownerId: OWNER.subject, instanceId: INSTANCE, number, status: "closed", createdAt: number, configuration: config });
      }
    });
    const history = await owner.query(api.strategic_cycle_history.list, { instanceId: INSTANCE });
    expect(history).toHaveLength(24);
    expect(history?.[0]?.number).toBe(30);
  });

  it("shows nothing of a Project that is not the caller's", async () => {
    const { t } = await seed();
    await planned(t, [{ decisionId: "d1" }]);
    expect(await t.withIdentity(STRANGER).query(api.strategic_cycle_history.list, { instanceId: INSTANCE })).toBeNull();
  });
});

describe("execution by decision", () => {
  it("counts each decision's contents through Planned, Created, Published, Late and Unmet with its reason", async () => {
    const { t, owner } = await seed();
    const { cycleId, planId, contentIds } = await planned(t, [
      { decisionId: "d1" }, // published in time
      { decisionId: "d1" }, // published late
      { decisionId: "d1" }, // never started
      { decisionId: "d2" }, // stopped
      { decisionId: "d2" }, // approved, never published
      { decisionId: "d2", status: "cancelled" }, // cancelled
      { decisionId: "d2" }, // deliverable never approved
    ]);
    const onTime = await produce(t, cycleId, contentIds[0]!, "done", [["published", START + HOUR]]);
    const late = await produce(t, cycleId, contentIds[1]!, "done", [["published", END + DAY]]);
    await produce(t, cycleId, contentIds[3]!, "cancelled");
    await produce(t, cycleId, contentIds[4]!, "approved");
    await produce(t, cycleId, contentIds[6]!, "to_validate");

    const detail = await owner.query(api.strategic_cycle_history.detail, { cycleId });

    expect(detail?.plan).toMatchObject({ _id: planId, status: "approved" });
    expect(detail?.decisions).toMatchObject([
      { id: "d1", kind: "maintain", funnel: { planned: 3, created: 2, published: 2, late: 1, pending: 0, unmet: { total: 1, reasons: { not_produced: 1 } } } },
      { id: "d2", kind: "explore", funnel: { planned: 4, created: 3, published: 0, late: 0, pending: 0, unmet: { total: 4, reasons: { stopped: 1, not_published: 1, cancelled: 1, not_approved: 1 } } } },
    ]);
    expect(detail?.totals).toMatchObject({ planned: 7, created: 5, published: 2, late: 1, unmet: { total: 5 } });
    const rows = detail?.decisions[0]?.contents;
    expect(rows?.map((c) => c.title)).toEqual(["Content 1", "Content 2", "Content 3"]);
    expect(rows?.[0]).toMatchObject({ state: "published", missionId: onTime, publications: [{ status: "published", late: false }] });
    expect(rows?.[1]).toMatchObject({ state: "late", missionId: late, publications: [{ status: "published", late: true }] });
    expect(rows?.[2]).toMatchObject({ state: "unmet", missionId: null, unmet: { reason: "not_produced", message: "It was never produced." } });
  });

  it("keeps a content to come pending while its cycle runs", async () => {
    const { t, owner } = await seed();
    vi.setSystemTime(START + 2 * DAY);
    const { cycleId, contentIds } = await planned(t, [{ decisionId: "d1" }, { decisionId: "d1" }], { status: "active" });
    await produce(t, cycleId, contentIds[0]!, "doing");
    const detail = await owner.query(api.strategic_cycle_history.detail, { cycleId });
    expect(detail?.decisions[0]?.funnel).toMatchObject({ planned: 2, created: 1, published: 0, pending: 2, unmet: { total: 0 } });
  });

  it.each([["cancelled", "stopped"], ["skipped", "skipped"]] as const)("makes a %s Mission an Unmet target at once while its cycle runs, the same way in the funnel, the history and the execution (#421)", async (status, reason) => {
    const { t, owner } = await seed();
    vi.setSystemTime(START + 2 * DAY);
    const { cycleId, contentIds } = await planned(t, [{ decisionId: "d1" }, { decisionId: "d1" }], { status: "active" });
    await produce(t, cycleId, contentIds[0]!, status);
    await produce(t, cycleId, contentIds[1]!, "doing");

    const detail = await owner.query(api.strategic_cycle_history.detail, { cycleId });
    expect(detail?.decisions[0]?.funnel).toMatchObject({ planned: 2, created: 2, pending: 1, unmet: { total: 1, reasons: { [reason]: 1 } } });
    expect(detail?.decisions[0]?.contents[0]).toMatchObject({ state: "unmet", unmet: { reason } });
    const history = await owner.query(api.strategic_cycle_history.list, { instanceId: INSTANCE });
    expect(history?.[0]?.execution).toMatchObject({ planned: 2, pending: 1, unmet: 1 });
    expect(await owner.query(api.strategic_cycles.execution, { cycleId })).toMatchObject({ planned: 2, pending: 1, unmet: 1 });
  });

  it("funnels a cancelled cycle's plan with a published, a stopped and an unstarted content together (#422)", async () => {
    const { t, owner } = await seed();
    vi.setSystemTime(START + 2 * DAY);
    const { cycleId, contentIds } = await planned(t, [{ decisionId: "d1" }, { decisionId: "d1" }, { decisionId: "d1", status: "cancelled" }], { status: "cancelled" });
    await produce(t, cycleId, contentIds[0]!, "done", [["published", START + HOUR]]);
    await produce(t, cycleId, contentIds[1]!, "cancelled");
    await t.run((ctx) => ctx.db.patch(cycleId, { status: "cancelled" }));

    const detail = await owner.query(api.strategic_cycle_history.detail, { cycleId });
    expect(detail?.decisions[0]?.funnel).toMatchObject({
      planned: 3, created: 2, published: 1, late: 0, pending: 0, unmet: { total: 2, reasons: { cancelled: 2 } },
    });
    expect(detail?.decisions[0]?.contents.map((c) => c.state)).toEqual(["published", "unmet", "unmet"]);
    expect(await owner.query(api.strategic_cycles.execution, { cycleId })).toMatchObject({ planned: 3, published: 1, pending: 0, unmet: 2 });
  });

  it("lists a decision no content carries out with an empty funnel, and a cycle without plan as such", async () => {
    const { t, owner } = await seed();
    const { cycleId } = await planned(t, [{ decisionId: "d1" }]);
    expect((await owner.query(api.strategic_cycle_history.detail, { cycleId }))?.decisions[1]).toMatchObject({ id: "d2", funnel: { planned: 0, created: 0, published: 0 } });
    const bare = await t.run((ctx) => ctx.db.insert("strategicCycles", { ownerId: OWNER.subject, instanceId: INSTANCE, number: 9, status: "preparing", createdAt: 1, configuration: config }));
    expect(await owner.query(api.strategic_cycle_history.detail, { cycleId: bare })).toMatchObject({ plan: null, decisions: [], totals: { planned: 0, published: 0 } });
  });

  it("is a zero-publication cycle: every approved content Unmet once it ended", async () => {
    const { t, owner } = await seed();
    const { cycleId } = await planned(t, [{ decisionId: "d1" }, { decisionId: "d1" }]);
    expect((await owner.query(api.strategic_cycle_history.detail, { cycleId }))?.totals).toMatchObject({ planned: 2, created: 0, published: 0, unmet: { total: 2, reasons: { not_produced: 2 } } });
  });

  it("is hidden from another owner", async () => {
    const { t } = await seed();
    const { cycleId } = await planned(t, [{ decisionId: "d1" }]);
    expect(await t.withIdentity(STRANGER).query(api.strategic_cycle_history.detail, { cycleId })).toBeNull();
  });
});

describe("a cancelled cycle in the history", () => {
  it("gives when it was cancelled and the note left then", async () => {
    const { t, owner } = await seed();
    const { cycleId } = await planned(t, [{ decisionId: "d1" }], { status: "cancelled" });
    await t.run((ctx) => ctx.db.patch(cycleId, { cancelledAt: START + DAY, cancelNote: "Wrong audience" }));

    const expected = { cancelledAt: START + DAY, cancelNote: "Wrong audience" };
    expect((await owner.query(api.strategic_cycle_history.list, { instanceId: INSTANCE }))?.[0]).toMatchObject(expected);
    expect((await owner.query(api.strategic_cycle_history.detail, { cycleId }))?.cycle).toMatchObject(expected);
  });
});
