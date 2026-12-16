/** @vitest-environment edge-runtime */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LoopPhase } from "@opengroow/protocol/marketing-loop";
import { api, internal } from "../_generated/api";
import { setProductionTargets } from "./helpers/strategic_configuration.helpers";
import { approve, cycles, DAY, draftPlan, INSTANCE, jobOf, owner, prepareCycle, runningRun, setUpLoop, t, tearDownLoop } from "./helpers/planning_cycle.helpers";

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
  it("lists the six phases in loop order, with the Job of a phase, its Agent and what starts it", async () => {
    const { phases } = await view();
    expect(phases.map((entry) => entry.phase)).toEqual(["discover", "plan", "create", "publish", "measure", "learn"]);
    const learn = await phaseOf("learn");
    expect(learn).toMatchObject({ required: true, readiness: "ready", activity: null, missing: [] });
    expect(learn.operations).toEqual([
      expect.objectContaining({
        name: "Strategic Review",
        kind: "job",
        performers: ["Job-capable fixture"],
        trigger: { when: "When a Strategic Cycle is prepared" },
        job: expect.objectContaining({ state: "active", running: false }),
      }),
    ]);
    expect(learn.operations[0]!.nextAt).toBeUndefined();
  });

  it("separates readiness from activity: running, waiting for an approval, then blocked by a failure", async () => {
    await prepareCycle();
    expect(await phaseOf("plan")).toMatchObject({ readiness: "ready", activity: "running" });
    await draftPlan();
    const waiting = await phaseOf("plan");
    expect(waiting).toMatchObject({ readiness: "ready", activity: "waiting", waiting: [{ path: "content-plans" }] });
    expect(waiting.operations[0]).toMatchObject({ trigger: { when: "When a Strategic Cycle is prepared" } });
    expect(waiting.operations[0]!.nextAt).toBeUndefined();
    expect(waiting.operations[0]!.job!.latestRunId).toBeDefined();

    await patchJob("strategic_review", { lastOutcome: "failed", lastError: "The Agent did not answer." });
    expect(await phaseOf("learn")).toMatchObject({ readiness: "ready", activity: "blocked", blockers: [{ message: "Strategic Review failed.", path: "jobs" }] });
  });

  it("names what a required phase lacks and where to fix it", async () => {
    await setProductionTargets(t, INSTANCE, []);
    expect(await phaseOf("plan")).toMatchObject({ readiness: "incomplete", missing: [{ message: "No production target is set.", path: "jobs" }] });
    await patchJob("strategic_review", { state: "paused" });
    expect(await phaseOf("learn")).toMatchObject({ readiness: "incomplete", missing: [{ message: "Strategic Review is paused.", path: "jobs" }] });
  });

  it("counts the required phases that are ready", async () => {
    const loop = await view();
    // Discover is optional here; nothing can be produced without a Recipe, or measured without an adapter.
    expect(loop).toMatchObject({ readiness: "incomplete", requiredCount: 5 });
    expect(loop.readyCount).toBe(loop.phases.filter((entry) => entry.required && entry.readiness === "ready").length);
  });

  it("is not shown for another owner's Project", async () => {
    expect(await t.withIdentity({ subject: "stranger", tokenIdentifier: "test|stranger" }).query(api.loop_phases.get, { instanceId: INSTANCE })).toBeNull();
  });
});

describe("the next Strategic Review (ADR-108)", () => {
  it("is dated at the renewal of the active cycle, J−2 of its end", async () => {
    expect(await view()).toMatchObject({ nextReviewAt: null, planningStopped: null });
    await prepareCycle();
    await approve((await draftPlan())._id);
    const [cycle] = await cycles();
    expect((await view()).nextReviewAt).toBe(cycle!.expectedEndAt! - 2 * DAY);

    await patchJob("strategic_review", { state: "paused" });
    expect((await view()).nextReviewAt).toBeNull();
  });

  it("says that nothing will be planned while the Review of the preparation failed, until a choice is made", async () => {
    await owner().mutation(api.strategic_cycles.prepare, { instanceId: INSTANCE });
    await t.mutation(internal.strategic_review_jobs.tick, {});
    await t.mutation(internal.runs.markFailed, { runId: await runningRun("strategic_review"), code: "agent_error", message: "boom" });
    expect((await view()).planningStopped?.message).toBe("Nothing will be planned automatically: the Strategic Review of Cycle #1 failed. Retry the review or plan without it.");

    await owner().mutation(api.strategic_cycles.planWithoutReview, { cycleId: (await cycles())[0]!._id });
    expect((await view()).planningStopped).toBeNull();
  });
});
