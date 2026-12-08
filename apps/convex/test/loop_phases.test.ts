/** @vitest-environment edge-runtime */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoopPhase } from "@opengroow/protocol/marketing-loop";
import { api } from "../_generated/api";
import { completeReview, draftPlan, INSTANCE, jobOf, MONDAY, NEXT_MONDAY, owner, scheduledReview, setUpLoop, startPlanning, t, tearDownLoop, turnOff } from "./helpers/planning_cycle.helpers";

// The Loop phases view (ADR-097, PRD marketing-loop-v1 §1, §7, §8, issue #361).

beforeEach(setUpLoop);
afterEach(tearDownLoop);

const view = async () => (await owner().query(api.loop_phases.get, { instanceId: INSTANCE }))!;
const phaseOf = async (phase: LoopPhase) => (await view()).phases.find((entry) => entry.phase === phase)!;
const patchJob = async (type: "strategic_review" | "content_planning", patch: Record<string, unknown>) => {
  const { _id } = await jobOf(type);
  await t.run((ctx) => ctx.db.patch(_id, patch));
};

describe("the Loop phases", () => {
  it("lists the seven phases, with the Job of a phase, its Agent, its recurrence and its next execution", async () => {
    const { phases } = await view();
    expect(phases.map((entry) => entry.phase)).toEqual(["discover", "understand", "learn", "plan", "produce", "distribute", "measure"]);
    const learn = await phaseOf("learn");
    expect(learn).toMatchObject({ required: true, readiness: "ready", activity: null, missing: [] });
    expect(learn.operations).toEqual([
      expect.objectContaining({
        name: "Strategic Review",
        kind: "job",
        performers: ["Job-capable fixture"],
        trigger: { recurrence: { unit: "weekly", dayOfWeek: 1, hour: 6, minute: 0, timezone: "UTC" } },
        nextAt: MONDAY,
        job: expect.objectContaining({ state: "active", running: false }),
      }),
    ]);
  });

  it("separates readiness from activity: running, waiting for an approval, then blocked by a failure", async () => {
    await completeReview(await scheduledReview());
    await startPlanning();
    expect(await phaseOf("plan")).toMatchObject({ readiness: "ready", activity: "running" });
    await draftPlan();
    const waiting = await phaseOf("plan");
    expect(waiting).toMatchObject({ readiness: "ready", activity: "waiting", waiting: [{ path: "content-plans" }] });
    expect(waiting.operations[0]).toMatchObject({ trigger: { when: "After the Strategic Review" } });
    expect(waiting.operations[0]!.nextAt).toBeUndefined();
    expect(waiting.operations[0]!.job!.latestRunId).toBeDefined();

    await patchJob("strategic_review", { lastOutcome: "failed", lastError: "The Agent did not answer." });
    expect(await phaseOf("learn")).toMatchObject({ readiness: "ready", activity: "blocked", blockers: [{ message: "Strategic Review failed: The Agent did not answer.", path: "jobs" }] });
  });

  it("names what a required phase lacks and where to fix it", async () => {
    await patchJob("content_planning", { config: { planningDays: 7, productionTargets: [] } });
    expect(await phaseOf("plan")).toMatchObject({ readiness: "incomplete", missing: [{ message: "No production target is set.", path: "jobs" }] });
    await patchJob("strategic_review", { state: "paused" });
    expect(await phaseOf("learn")).toMatchObject({ readiness: "incomplete", missing: [{ message: "Strategic Review is paused.", path: "jobs" }] });
  });

  it("counts the required phases that are ready", async () => {
    const loop = await view();
    // Discover and Understand are optional here; nothing can be produced without a Recipe, or measured without an adapter.
    expect(loop).toMatchObject({ readiness: "incomplete", requiredCount: 5 });
    expect(loop.readyCount).toBe(loop.phases.filter((entry) => entry.required && entry.readiness === "ready").length);
  });

  it("is not shown for another owner's Project", async () => {
    expect(await t.withIdentity({ subject: "stranger", tokenIdentifier: "test|stranger" }).query(api.loop_phases.get, { instanceId: INSTANCE })).toBeNull();
  });
});

describe("the next Strategic Review (ADR-099)", () => {
  it("is dated, and says when nothing will be planned", async () => {
    expect(await view()).toMatchObject({ nextReviewAt: MONDAY, planningStopped: null });

    await patchJob("strategic_review", { state: "paused" });
    expect(await view()).toMatchObject({
      nextReviewAt: null,
      planningStopped: { message: "Nothing will be planned automatically: the Strategic Review is paused.", path: "jobs" },
    });

    await patchJob("strategic_review", { state: "active", lastOutcome: "failed", lastError: "x" });
    expect((await view()).planningStopped?.message).toContain("the last Strategic Review failed");

    const { _id } = await jobOf("strategic_review");
    await t.run((ctx) => ctx.db.delete(_id));
    expect((await view()).planningStopped).toMatchObject({ message: "Nothing will be planned automatically: no Strategic Review is set up.", path: "agents" });
  });

  it("names the inactive Agent rather than the pause it caused", async () => {
    await t.run(async (ctx) => {
      for (const agent of await ctx.db.query("projectAgents").collect()) await ctx.db.patch(agent._id, { status: "inactive" });
    });
    await patchJob("strategic_review", { state: "paused" });
    expect((await view()).planningStopped).toEqual({ message: "Nothing will be planned automatically: Job-capable fixture is not active.", path: "agents" });
  });

  it("says nothing about it while planning follows its own recurrence", async () => {
    await patchJob("strategic_review", { state: "paused" });
    await turnOff();
    expect((await view()).planningStopped).toBeNull();
  });

  it("does not count an expired trigger as planning still to come", async () => {
    await completeReview(await scheduledReview());
    await patchJob("strategic_review", { state: "paused" });
    expect((await view()).planningStopped).toBeNull();
    expect(await phaseOf("plan")).toMatchObject({ activity: "waiting" });

    vi.setSystemTime(NEXT_MONDAY);
    expect((await view()).planningStopped).not.toBeNull();
    expect(await phaseOf("plan")).toMatchObject({ activity: null });
  });
});
