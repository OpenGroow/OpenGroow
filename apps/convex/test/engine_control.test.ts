import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  INSTANCE,
  approve,
  contentPlanningRuns,
  cycles,
  draftPlan,
  jobOf,
  owner,
  pauseReview,
  prepareCycle,
  setUpLoop,
  t,
  tearDownLoop,
} from "./helpers/planning_cycle.helpers";

// The Engine's control reads (ADR-108, PRD strategic-cycles §9, issue #430): the cycle start requirements, blocking or
// recommended, and the one next action of the Project.

const control = () => owner().query(api.engine_control.get, { instanceId: INSTANCE });
const patchJob = async (type: "strategic_review" | "content_planning", patch: Record<string, unknown>) => {
  const { _id } = await jobOf(type);
  await t.run((ctx) => ctx.db.patch(_id, patch as never));
};

beforeEach(setUpLoop);
afterEach(tearDownLoop);

describe("next action", () => {
  it("offers the first content plan when the Project is ready and has no cycle", async () => {
    expect((await control())!.nextAction).toMatchObject({ kind: "first_plan", label: "Generate your first content plan" });
  });

  it("asks to complete the setup while a cycle start requirement is missing", async () => {
    await owner().mutation(api.strategic_configuration.save, { instanceId: INSTANCE, cycleDurationDays: 7, observationDays: 30, productionTargets: [] });
    const { nextAction, requirements } = (await control())!;
    expect(nextAction).toMatchObject({ kind: "complete_setup", label: "Complete setup" });
    expect(requirements.blocking.map((item) => item.message)).toContain("No production target is set.");
  });

  it("treats a paused Content Planning Job as a blocking requirement, not a silent run", async () => {
    await patchJob("content_planning", { state: "paused" });
    const { nextAction, requirements } = (await control())!;
    expect(nextAction?.kind).toBe("complete_setup");
    expect(requirements.blocking.map((item) => item.message)).toContain("Content Planning is paused.");
  });

  it("offers Review content plan when a draft is ready", async () => {
    await prepareCycle();
    const plan = await draftPlan();
    expect((await control())!.nextAction).toMatchObject({ kind: "review_plan", label: "Review content plan", planId: plan._id });
  });

  it("offers Regenerate draft when the draft is stale", async () => {
    await prepareCycle();
    const plan = await draftPlan();
    await owner().mutation(api.strategic_configuration.save, { instanceId: INSTANCE, cycleDurationDays: 14, observationDays: 30, productionTargets: [{ contentType: "video", quantity: 3, publishTargets: ["blog:example"] }] });
    expect((await control())!.nextAction).toMatchObject({ kind: "regenerate_draft", label: "Regenerate draft", planId: plan._id });
  });

  it("offers Retry review when the Strategic Review of the preparation failed", async () => {
    await prepareCycle();
    const [cycle] = await cycles();
    await t.run((ctx) => ctx.db.patch(cycle!._id, { review: { status: "failed", error: "boom" } }));
    expect((await control())!.nextAction).toMatchObject({ kind: "retry_review", label: "Retry review", cycleId: cycle!._id });
  });

  it("offers Retry planning when planning failed and no draft exists", async () => {
    await pauseReview();
    await prepareCycle();
    await patchJob("content_planning", { lastOutcome: "failed", lastError: "no result", runtime: {} });
    expect((await control())!.nextAction).toMatchObject({ kind: "retry_planning", label: "Retry planning" });
  });

  it("says nothing while an active cycle has nothing to do", async () => {
    await prepareCycle();
    await approve((await draftPlan())._id);
    expect((await control())!.nextAction).toBeNull();
  });

  it("offers Prepare next cycle when the cycle was cancelled and no next iteration exists", async () => {
    await prepareCycle();
    await approve((await draftPlan())._id);
    const [cycle] = await cycles();
    await owner().mutation(api.strategic_cycles.cancel, { cycleId: cycle!._id as Id<"strategicCycles"> });
    expect((await control())!.nextAction).toMatchObject({ kind: "prepare_next", label: "Prepare next cycle" });
  });

  it("stays out of reach of a stranger", async () => {
    expect(await t.withIdentity({ name: "S", email: "s@example.com", tokenIdentifier: "test|stranger", subject: "stranger" }).query(api.engine_control.get, { instanceId: INSTANCE })).toBeNull();
  });
});

describe("preparation in progress", () => {
  it("says the Strategic Review runs while the cycle waits for it", async () => {
    await owner().mutation(api.strategic_cycles.prepare, { instanceId: INSTANCE });
    const [cycle] = await cycles();
    expect((await control())!.preparation).toEqual({ cycleId: cycle!._id, number: cycle!.number, step: "review" });
  });

  it("says Content Planning runs once its Run is queued", async () => {
    await pauseReview();
    await prepareCycle();
    expect((await control())!.preparation).toMatchObject({ number: 1, step: "planning" });
  });

  it("says nothing before a preparation, once the draft waits, or after a failure", async () => {
    expect((await control())!.preparation).toBeNull();
    await pauseReview();
    await prepareCycle();
    await draftPlan();
    expect((await control())!.preparation).toBeNull();
  });
});

describe("first cycle", () => {
  it("is flagged until the Project has a cycle, which the Overview uses for its first-cycle entry", async () => {
    expect((await control())!.firstCycle).toBe(true);
    await prepareCycle();
    expect((await control())!.firstCycle).toBe(false);
  });
});

describe("cycle start requirements", () => {
  it("recommends, without blocking, a chosen Strategic Review and analytics", async () => {
    await patchJob("strategic_review", { state: "paused" });
    const { requirements, nextAction } = (await control())!;
    expect(requirements.blocking).toEqual([]);
    expect(requirements.recommended.map((item) => item.message)).toEqual(expect.arrayContaining(["Strategic Review is paused.", "No Analytics Adapter is connected to a channel you publish to."]));
    expect(nextAction?.kind).toBe("first_plan");
  });
});

describe("preparing with Content Planning paused", () => {
  it("refuses Prepare next cycle", async () => {
    await patchJob("content_planning", { state: "paused" });
    await expect(owner().mutation(api.strategic_cycles.prepare, { instanceId: INSTANCE })).rejects.toThrow(/Content Planning is paused/);
    expect(await cycles()).toHaveLength(0);
  });

  it("refuses Regenerate draft", async () => {
    await prepareCycle();
    const plan = await draftPlan();
    await patchJob("content_planning", { state: "paused" });
    await expect(owner().mutation(api.strategic_cycles.regenerate, { planId: plan._id })).rejects.toThrow(/Content Planning is paused/);
  });

  it("refuses Plan without review", async () => {
    await prepareCycle();
    const [cycle] = await cycles();
    await t.run((ctx) => ctx.db.patch(cycle!._id, { review: { status: "failed" } }));
    await patchJob("content_planning", { state: "paused" });
    await expect(owner().mutation(api.strategic_cycles.planWithoutReview, { cycleId: cycle!._id })).rejects.toThrow(/Content Planning is paused/);
  });
});

describe("renewal with Content Planning paused", () => {
  it("opens the preparation but plans nothing: Complete setup is the next action", async () => {
    await prepareCycle();
    await approve((await draftPlan())._id);
    const [cycle] = await cycles();
    const runs = (await contentPlanningRuns()).length;
    await pauseReview();
    await patchJob("content_planning", { state: "paused" });
    vi.setSystemTime(cycle!.renewalAt!);
    await t.mutation(internal.strategic_cycles.renew, { cycleId: cycle!._id });
    await t.mutation(internal.strategic_review_jobs.tick, {});
    await t.mutation(internal.content_planning_jobs.tick, {});
    expect((await cycles()).map((c) => c.status)).toEqual(["active", "preparing"]);
    expect(await contentPlanningRuns()).toHaveLength(runs);
    expect((await control())!.nextAction?.kind).toBe("complete_setup");
  });
});
