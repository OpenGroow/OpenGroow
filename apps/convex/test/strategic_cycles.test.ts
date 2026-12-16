import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import {
  DAY,
  INSTANCE,
  approve,
  contentPlanningRuns,
  cycles,
  draftPlan,
  jobOf,
  owner,
  prepareCycle,
  runningRun,
  setUpLoop,
  t,
  tearDownLoop,
} from "./helpers/planning_cycle.helpers";

// The first Strategic Cycle end to end (ADR-108, issue #416): prepared from The Engine, planned in cycle days,
// activated by approval at the next local midnight, closed at its end.

const iso = (instant: number | undefined) => (instant === undefined ? undefined : new Date(instant).toISOString());
const plannedContents = () => t.run((ctx) => ctx.db.query("plannedContents").collect());
const setTimezone = (timezone: string) => owner().mutation(api.project_timezone.set, { instanceId: INSTANCE, timezone });

beforeEach(setUpLoop);
afterEach(tearDownLoop);

describe("preparing the first cycle", () => {
  it("creates Cycle #1 with the Configuration snapshot and runs Content Planning pinned to it", async () => {
    await setTimezone("Europe/Paris");
    await prepareCycle();

    const [cycle] = await cycles();
    expect(cycle).toMatchObject({
      number: 1,
      status: "preparing",
      configuration: { cycleDurationDays: 7, observationDays: 30, timezone: "Europe/Paris", productionTargets: [{ contentType: "video", quantity: 3, publishTargets: ["blog:example"] }] },
    });
    expect(cycle!.startedAt).toBeUndefined();
    const [run] = await contentPlanningRuns();
    expect(run!.contentPlanning).toEqual({ strategicCycleId: cycle!._id, targets: [{ contentType: "video", target: 3, publishTargets: ["blog:example"] }], ignored: [] });
  });

  it("is idempotent: a second preparation creates no cycle and no Run", async () => {
    await prepareCycle();
    await prepareCycle();
    expect(await cycles()).toHaveLength(1);
    expect(await contentPlanningRuns()).toHaveLength(1);
  });

  it("is refused while the Project has no production target", async () => {
    await owner().mutation(api.strategic_configuration.save, { instanceId: INSTANCE, cycleDurationDays: 7, observationDays: 30, productionTargets: [] });
    await expect(owner().mutation(api.strategic_cycles.prepare, { instanceId: INSTANCE })).rejects.toThrow(/production target/i);
    expect(await cycles()).toHaveLength(0);
  });

  it("refuses a Run Now of the Content Planning Job: nothing is opened without the Review, preparing is the way", async () => {
    await expect(owner().mutation(api.jobs.runNow, { jobId: (await jobOf("content_planning"))._id })).rejects.toThrow(/Prepare the next cycle/);
    await t.mutation(internal.content_planning_jobs.tick, {});
    expect(await cycles()).toHaveLength(0);
    expect(await contentPlanningRuns()).toHaveLength(0);
  });
});

describe("the draft of a cycle", () => {
  it("holds Planned Contents in cycle days and local times, with no date before approval", async () => {
    await prepareCycle();
    const plan = await draftPlan([{ cycleDay: 1, plannedTime: "08:30" }, { cycleDay: 7 }]);
    expect(plan).toMatchObject({ status: "draft", strategicCycleId: (await cycles())[0]!._id });
    expect((await plannedContents()).map((content) => [content.cycleDay, content.plannedTime, content.publishAt])).toEqual([[1, "08:30", undefined], [7, "09:00", undefined]]);
  });

  it("refuses a result with a day outside the cycle, naming it for the retry", async () => {
    await prepareCycle();
    const runId = await runningRun("content_planning");
    await draftPlan([{ cycleDay: 8 }]);
    expect((await t.run((ctx) => ctx.db.get(runId)))!.errorMessage).toContain("items[0]: cycleDay must be a day of the cycle, from 1 to 7");
    expect(await t.run((ctx) => ctx.db.query("contentPlans").collect())).toHaveLength(0);
  });

  it("is not persisted by a late Run of a preparation that is no longer preparing", async () => {
    await prepareCycle();
    const [cycle] = await cycles();
    await t.run((ctx) => ctx.db.patch(cycle!._id, { status: "cancelled" }));
    await draftPlan();
    expect(await t.run((ctx) => ctx.db.query("contentPlans").collect())).toHaveLength(0);
    // Nothing continues: no retry Run is started for it.
    expect(await contentPlanningRuns()).toHaveLength(1);
  });
});

describe("approving the draft", () => {
  it("activates the cycle at the next local midnight and resolves every content into its planned publication time", async () => {
    await setTimezone("Europe/Paris");
    vi.setSystemTime(Date.UTC(2030, 2, 4, 21, 30)); // Monday 22:30 in Paris
    await prepareCycle();
    const plan = await draftPlan([{ cycleDay: 1, plannedTime: "08:30" }, { cycleDay: 7, plannedTime: "18:00" }]);

    expect(await approve(plan._id)).toEqual({ ok: true });

    const [cycle] = await cycles();
    expect(cycle!.status).toBe("active");
    expect(cycle!.approvedAt).toBe(Date.UTC(2030, 2, 4, 21, 30));
    expect(iso(cycle!.startedAt)).toBe("2030-03-04T23:00:00.000Z"); // Tuesday 00:00 in Paris
    expect(iso(cycle!.expectedEndAt)).toBe("2030-03-11T23:00:00.000Z");
    expect((await plannedContents()).map((content) => iso(content.publishAt))).toEqual(["2030-03-05T07:30:00.000Z", "2030-03-11T17:00:00.000Z"]);
  });

  it("consumes nothing of the cycle while the draft waits: a late approval still gets every day in the future", async () => {
    await prepareCycle();
    const plan = await draftPlan([{ cycleDay: 1 }]);
    vi.setSystemTime(Date.UTC(2030, 2, 9, 15)); // five days later
    await approve(plan._id);
    const [cycle] = await cycles();
    expect(iso(cycle!.startedAt)).toBe("2030-03-10T00:00:00.000Z");
    expect(iso(cycle!.expectedEndAt)).toBe("2030-03-17T00:00:00.000Z");
    expect((await plannedContents())[0]!.publishAt).toBeGreaterThan(Date.now());
  });

  it("is refused the second time: one approved plan per cycle", async () => {
    await prepareCycle();
    const plan = await draftPlan();
    await approve(plan._id);
    expect(await approve(plan._id)).toMatchObject({ ok: false, reason: "not_draft" });
    expect((await cycles())[0]!.approvedAt).toBe(Date.UTC(2030, 2, 4, 10));
  });

  it("refuses more contents of a Content Type than its target for the cycle", async () => {
    await prepareCycle();
    const runId = await runningRun("content_planning");
    await draftPlan([{ cycleDay: 1 }, { cycleDay: 2 }, { cycleDay: 3 }, { cycleDay: 4 }]);
    expect((await t.run((ctx) => ctx.db.get(runId)))!.errorMessage).toContain('Content Type "video": 4 contents proposed but the cycle\'s target is 3.');
  });
});

describe("closing the cycle", () => {
  async function activeCycle() {
    await prepareCycle();
    await approve((await draftPlan())._id);
    return (await cycles())[0]!;
  }

  it("closes the cycle at its end, and only then", async () => {
    const cycle = await activeCycle();
    vi.setSystemTime(cycle.expectedEndAt! - 1);
    await t.mutation(internal.strategic_cycles.close, { cycleId: cycle._id });
    expect((await cycles())[0]!.status).toBe("active");

    vi.setSystemTime(cycle.expectedEndAt!);
    await t.mutation(internal.strategic_cycles.close, { cycleId: cycle._id });
    await t.mutation(internal.strategic_cycles.close, { cycleId: cycle._id });
    expect((await cycles())[0]).toMatchObject({ status: "closed", endedAt: cycle.expectedEndAt });
  });

  it("is scheduled at approval for the cycle's end", async () => {
    const cycle = await activeCycle();
    const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.filter((job) => job.name.includes("strategic_cycles:close")).map((job) => [job.scheduledTime, job.args])).toEqual([[cycle.expectedEndAt, [{ cycleId: cycle._id }]]]);
  });

  it("has a safety net: the cycle tick closes a cycle whose end has passed", async () => {
    const cycle = await activeCycle();
    vi.setSystemTime(cycle.expectedEndAt! + 5 * 60_000);
    await t.mutation(internal.strategic_cycles.tick, {});
    await t.mutation(internal.strategic_cycles.tick, {});
    expect((await cycles())[0]).toMatchObject({ status: "closed", endedAt: cycle.expectedEndAt });
  });

  it("stops nothing: the approved contents keep their status and planned publication time", async () => {
    const cycle = await activeCycle();
    const before = await plannedContents();
    vi.setSystemTime(cycle.expectedEndAt!);
    await t.mutation(internal.strategic_cycles.close, { cycleId: cycle._id });
    expect(await plannedContents()).toEqual(before);
  });

  it("lets the next preparation start once the cycle closed, as Cycle #2 from the next local midnight", async () => {
    const first = await activeCycle();
    vi.setSystemTime(first.expectedEndAt! + 3 * DAY + 10 * 3_600_000);
    await t.mutation(internal.strategic_cycles.tick, {});
    await prepareCycle();
    await approve((await draftPlan())._id);
    const second = (await cycles())[1]!;
    expect(second).toMatchObject({ number: 2, status: "active" });
    expect(second.startedAt).toBe(first.expectedEndAt! + 4 * DAY);
  });
});

describe("one active cycle and one next iteration", () => {
  it("schedules a cycle approved while another is active to start at that one's end, and activates it at closure", async () => {
    await prepareCycle();
    await approve((await draftPlan())._id);
    const first = (await cycles())[0]!;

    vi.setSystemTime(Date.now() + 2 * DAY);
    await prepareCycle();
    await expect(owner().mutation(api.strategic_cycles.prepare, { instanceId: INSTANCE })).resolves.toMatchObject({ number: 2 });
    await approve((await draftPlan())._id);
    const second = (await cycles())[1]!;
    expect(second).toMatchObject({ number: 2, status: "scheduled", startedAt: first.expectedEndAt });
    expect(second.expectedEndAt).toBe(first.expectedEndAt! + 7 * DAY);

    // The next iteration is taken: a third preparation is refused.
    await expect(owner().mutation(api.strategic_cycles.prepare, { instanceId: INSTANCE })).rejects.toThrow(/Cycle #2 is already approved/);

    vi.setSystemTime(first.expectedEndAt!);
    await t.mutation(internal.strategic_cycles.close, { cycleId: first._id });
    expect((await cycles()).map((cycle) => cycle.status)).toEqual(["closed", "active"]);
  });
});

describe("a timezone changed between two cycles", () => {
  it("starts the scheduled cycle at a midnight of its own timezone, never before the active one ends", async () => {
    await prepareCycle();
    await approve((await draftPlan())._id);
    const first = (await cycles())[0]!;
    await setTimezone("America/Los_Angeles");

    vi.setSystemTime(Date.now() + 2 * DAY);
    await prepareCycle();
    await approve((await draftPlan([{ cycleDay: 1 }]))._id);

    const second = (await cycles())[1]!;
    expect(second.status).toBe("scheduled");
    expect(second.startedAt).toBeGreaterThanOrEqual(first.expectedEndAt!);
    const published = (await plannedContents()).filter((content) => content.publishAt !== undefined).at(-1)!;
    expect(published.publishAt).toBeGreaterThanOrEqual(second.startedAt!);
    expect(second.expectedEndAt! - second.startedAt!).toBe(7 * DAY);
  });
});
