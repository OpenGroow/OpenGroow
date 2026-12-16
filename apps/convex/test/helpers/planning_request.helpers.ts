import type { convexTest } from "convex-test";
import { api } from "../../_generated/api";
import { queuePlanning } from "../../strategic_cycle_preparation";

type Test = ReturnType<typeof convexTest>;

/** The real way to plan: the owner prepares the next cycle (its Review when one is active, then Content Planning). */
export const prepareNextCycle = (owner: Pick<Test, "mutation">, instanceId: string) => owner.mutation(api.strategic_cycles.prepare, { instanceId });

/**
 * Queues a Content Planning pass as a preparation does (`jobs.runNow` refuses the Job), without the preparation's own
 * guards: for the tests of the pass's defensive skips (no target, draft, Review failed...).
 */
export const queuePlanningClaim = (t: Test, instanceId: string) => t.run((ctx) => queuePlanning(ctx, instanceId, Date.now()));

/**
 * Prepares the next cycle of a Project whose Strategic Review Job is paused, so the preparation goes straight to
 * Content Planning (a paused Review is skipped): for the tests that are about the planning Run, not the Review.
 */
export async function prepareWithoutReview(t: Test, owner: Pick<Test, "mutation">, instanceId: string) {
  await t.run(async (ctx) => {
    for (const job of await ctx.db.query("jobs").collect()) {
      if (job.instanceId === instanceId && job.type === "strategic_review") await ctx.db.patch(job._id, { state: "paused" });
    }
  });
  return await prepareNextCycle(owner, instanceId);
}
