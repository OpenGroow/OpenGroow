import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../_generated/api";
import { content, missions, owner, planId, setUpProduction, t, tearDownProduction, reload } from "./helpers/production.helpers";

// Issue #359: what does not wait for the next pass.

beforeEach(() => setUpProduction({ fakeTimers: true }));
afterEach(tearDownProduction);

const scheduled = () => t.finishAllScheduledFunctions(vi.runAllTimers);

describe("starting at once", () => {
  it("starts the contents of a Content Plan as it is approved", async () => {
    await t.run(async (ctx) => {
      await ctx.db.delete((await ctx.db.query("marketingLoops").unique())!._id);
      await ctx.db.patch(planId, { status: "draft" });
      const run = (await ctx.db.query("runs").first())!;
      const pins = {
        periodStart: "2030-03-05", periodEnd: "2030-03-11", ignored: [],
        targets: [{ contentType: "video", target: 3, existing: 0, remaining: 3, publishTargets: ["social:example"] }],
      };
      await ctx.db.patch(run._id, { contentPlanning: pins });
    });
    const contentId = await content({ status: "proposed", plannedAt: "2030-03-11" });

    expect(await owner().mutation(api.content_plan_decision.approve, { planId })).toEqual({ ok: true });
    await scheduled();

    expect(await missions()).toMatchObject([{ plannedContentId: contentId }]);
    // 18:30 in Paris, fixed at approval.
    expect((await reload(contentId)).publishAt).toBe(Date.UTC(2030, 2, 11, 17, 30));
  });
});
