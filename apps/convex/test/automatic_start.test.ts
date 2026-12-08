import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import {
  content, INSTANCE, missions, NOW, owner, reload, setUpProduction, STRANGER, t, tearDownProduction,
} from "./helpers/production.helpers";

// Issue #359 (ADR-100, PRD marketing-loop-v1 §5 and §6): automatic Production Start.

// The timers are faked so that the passes the mutations schedule do not run behind the tests (see the scheduling tests).
beforeEach(() => setUpProduction({ fakeTimers: true }));
afterEach(tearDownProduction);

const tick = () => t.action(internal.automatic_start.tick, {});
const record = () => t.run(async (ctx) => (await ctx.db.query("marketingLoops").unique())!);
/** The state a Project is in once the user confirmed. */
const setAutomation = async (automation: boolean) => {
  const { _id } = await record();
  await t.run((ctx) => ctx.db.patch(_id, { automation }));
};
/** 18:30 in Paris on 2030-03-05 is 17:30 UTC: "now" is inside its 48 h window. */
const due = (over: Partial<Doc<"plannedContents">> = {}) => content({ plannedAt: "2030-03-05", ...over });
const startedIds = async () => (await missions()).map((m) => m.plannedContentId);

describe("the pass", () => {
  beforeEach(() => setAutomation(true));

  it("starts an approved content inside its lead window", async () => {
    const contentId = await due();

    await tick();

    expect(await startedIds()).toEqual([contentId]);
    expect((await reload(contentId)).production).toMatchObject({ trigger: "automatic" });
  });

  it("starts nothing but eligible contents", async () => {
    await due({ status: "cancelled" });
    await due({ status: "proposed" });
    await due({ status: "rejected" });
    await due({ autoStartExcluded: true });
    await due({ plannedAt: "2030-03-03" }); // its date has passed
    await due({ plannedAt: "2030-03-07" }); // its window is not open yet

    await tick();

    expect(await missions()).toEqual([]);
  });

  it("starts nothing when automation is off", async () => {
    await setAutomation(false);
    await due();
    await tick();
    expect(await missions()).toEqual([]);
  });

  it("starts once, however many passes run", async () => {
    await due();
    await tick();
    await tick();
    expect(await missions()).toHaveLength(1);
  });

  it("does not guess that a Mission made by hand is the content's", async () => {
    const contentId = await due();
    await owner().mutation(api.missions.create, {
      instanceId: INSTANCE, templateId: "@example/producer", type: "make_video", payload: { length: 15 }, name: "Reaction to article 1", brief: "Film a reaction.",
      recipe: { recipeId: (await reload(contentId)).recipeId },
    });

    await tick();

    expect(await missions()).toHaveLength(2);
    expect((await reload(contentId)).production).toBeDefined();
  });

  it("creates nothing again once the Mission is deleted, through passes, toggles and restarts", async () => {
    const contentId = await due();
    await tick();
    await owner().mutation(api.missions.deleteMission, { missionId: (await missions())[0]!._id });

    await tick();
    await owner().mutation(api.marketing_loop.turnAutomationOff, { instanceId: INSTANCE });
    await tick();
    expect(await owner().mutation(api.marketing_loop.turnAutomationOn, { instanceId: INSTANCE })).toEqual({ ok: true });
    vi.setSystemTime(NOW + 3_600_000);
    await tick();

    expect(await missions()).toEqual([]);
    expect((await reload(contentId)).production).toBeDefined();
  });
});

describe("a failing start", () => {
  const deactivate = (status: "active" | "inactive") =>
    t.run(async (ctx) => ctx.db.patch((await ctx.db.query("projectAgents").unique())!._id, { status }));
  const detail = async (contentId: string) => {
    const { planId } = (await t.run((ctx) => ctx.db.query("plannedContents").first()))!;
    return (await owner().query(api.content_plan_review.planDetail, { planId }))!.find((row) => row._id === contentId)!;
  };

  beforeEach(() => setAutomation(true));

  it("does not keep the others from starting, and is retried until it succeeds", async () => {
    const refused = await due({ publishTargets: ["social:gone"], title: "Refused" });
    const started = await due();

    await tick();

    expect(await startedIds()).toEqual([started]);
    expect((await reload(refused)).startError).toMatchObject({ fix: "publisher" });

    await t.run((ctx) => ctx.db.patch(refused, { publishTargets: ["social:example"] }));
    await tick();

    expect(await startedIds()).toEqual([started, refused]);
    expect(await reload(refused)).not.toHaveProperty("startError");
  });

  it("is retried no longer after the publication date, which the dashboard reads", async () => {
    await deactivate("inactive");
    const contentId = await due();
    await tick();
    vi.setSystemTime(Date.UTC(2030, 2, 5, 17, 30));
    await deactivate("active");

    await tick();

    expect(await missions()).toEqual([]);
    expect(await detail(contentId)).toMatchObject({ publicationAt: Date.UTC(2030, 2, 5, 17, 30), startError: { fix: "agent" } });
  });
});

describe("clock changes", () => {
  beforeEach(() => setAutomation(true));

  it.each([
    // Paris skips an hour on 2030-03-31: 18:30 is 16:30 UTC, and 48 h before it is still winter time.
    ["2030-03-31", Date.UTC(2030, 2, 29, 16, 30)],
    // Paris repeats an hour on 2030-10-27: 18:30 is 17:30 UTC.
    ["2030-10-27", Date.UTC(2030, 9, 25, 17, 30)],
  ])("opens the window of %s exactly 48 h before the instant of publication", async (plannedAt, opensAt) => {
    await content({ plannedAt });

    vi.setSystemTime(opensAt - 60_000);
    await tick();
    expect(await missions()).toEqual([]);

    vi.setSystemTime(opensAt);
    await tick();
    expect(await missions()).toHaveLength(1);
  });
});

const turnOn = (args: { seen?: string[]; exclude?: string[] } = {}) =>
  owner().mutation(api.marketing_loop.turnAutomationOn, { instanceId: INSTANCE, ...(args as object) });

describe("turning automation on", () => {
  it("is off until the user turns it on, with an incomplete loop if need be", async () => {
    await t.run(async (ctx) => {
      for (const table of ["projectAgents", "publishers", "jobs"] as const) {
        for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(row._id);
      }
    });
    expect((await record()).automation).toBe(false);

    expect(await turnOn()).toEqual({ ok: true });

    expect((await record()).automation).toBe(true);
  });

  it("first lists the contents that would start at once, and enables nothing", async () => {
    const contentId = await due();
    await due({ autoStartExcluded: true });
    await due({ status: "cancelled" });

    expect(await turnOn()).toEqual({
      ok: false,
      wouldStart: [{ _id: contentId, title: "Reaction to article 1", plannedAt: "2030-03-05", publicationAt: Date.UTC(2030, 2, 5, 17, 30) }],
    });
    expect((await record()).automation).toBe(false);
  });

  it("enables on confirmation and excludes for good what the user left out", async () => {
    const kept = await due();
    const left = await due();

    expect(await turnOn({ seen: [kept, left], exclude: [left] })).toEqual({ ok: true });
    await tick();

    expect(await startedIds()).toEqual([kept]);
    expect(await reload(left)).toMatchObject({ autoStartExcluded: true });
    await owner().mutation(api.marketing_loop.turnAutomationOff, { instanceId: INSTANCE });
    expect(await turnOn()).toEqual({ ok: true });
  });

  it("enables and excludes nothing when a content the user did not see became eligible", async () => {
    const seen = await due();
    const unseen = await due();

    const result = await turnOn({ seen: [seen], exclude: [seen] });

    expect(result).toMatchObject({ ok: false, wouldStart: [{ _id: seen }, { _id: unseen }] });
    expect((await record()).automation).toBe(false);
    expect(await reload(seen)).not.toHaveProperty("autoStartExcluded");
  });

  it("needs the saved timezone the publication dates are computed in", async () => {
    const { _id } = await record();
    await t.run((ctx) => ctx.db.patch(_id, { timezone: undefined }));
    await expect(turnOn()).rejects.toThrow(/Save the settings first/);
  });

  it("is only for the Project's owner, who excludes only the Project's contents", async () => {
    const stranger = t.withIdentity(STRANGER);
    await expect(stranger.mutation(api.marketing_loop.turnAutomationOn, { instanceId: INSTANCE })).rejects.toThrow("Forbidden");
    await expect(stranger.mutation(api.marketing_loop.turnAutomationOff, { instanceId: INSTANCE })).rejects.toThrow("Forbidden");
    const foreign = await due({ instanceId: "another-instance" });

    await turnOn({ exclude: [foreign] });

    expect(await reload(foreign)).not.toHaveProperty("autoStartExcluded");
  });
});

describe("turning automation off", () => {
  it("stops automatic starts and changes nothing else than the next planning date (ADR-099)", async () => {
    await setAutomation(true);
    await due();
    await tick();
    await due();
    const state = () => t.run(async (ctx) => ({ jobs: await ctx.db.query("jobs").collect(), missions: await ctx.db.query("missions").collect() }));
    const before = await state();

    await owner().mutation(api.marketing_loop.turnAutomationOff, { instanceId: INSTANCE });
    await tick();

    expect((await record()).automation).toBe(false);
    const jobs = before.jobs.map((job) => ({ ...job, nextRunAt: expect.any(Number) }));
    expect(await state()).toEqual({ ...before, jobs });
  });
});

describe("changing the settings", () => {
  const settings = { timezone: "Europe/Paris", publicationTime: "18:30", leadTimeHours: 96 };
  const configure = (args: { seen?: string[]; exclude?: string[] } = {}) =>
    owner().mutation(api.marketing_loop.configure, { instanceId: INSTANCE, ...settings, ...(args as object) });

  it("shows what the change would start while automation is on, and saves nothing", async () => {
    await setAutomation(true);
    await due(); // already due before the change
    const later = await content({ plannedAt: "2030-03-07" });

    expect(await configure()).toMatchObject({ ok: false, wouldStart: [{ _id: later }] });
    expect((await record()).leadTimeHours).toBe(48);

    expect(await configure({ seen: [later], exclude: [later] })).toEqual({ ok: true });
    expect((await record()).leadTimeHours).toBe(96);
    expect(await reload(later)).toMatchObject({ autoStartExcluded: true });
  });

  it("saves without asking while automation is off", async () => {
    await content({ plannedAt: "2030-03-07" });
    expect(await configure()).toEqual({ ok: true });
    expect((await record()).leadTimeHours).toBe(96);
  });
});
