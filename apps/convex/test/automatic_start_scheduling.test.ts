import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../_generated/api";
import { content, INSTANCE, missions, owner, planId, setUpProduction, t, tearDownProduction } from "./helpers/production.helpers";

// Issue #359: what does not wait for the next pass.

beforeEach(() => setUpProduction({ fakeTimers: true }));
afterEach(tearDownProduction);

const scheduled = () => t.finishAllScheduledFunctions(vi.runAllTimers);
const due = (over: Parameters<typeof content>[0] = {}) => content({ plannedAt: "2030-03-05", ...over });

describe("starting at once", () => {
  it("starts what the user confirmed when automation is turned on", async () => {
    const contentId = await due();

    await owner().mutation(api.marketing_loop.turnAutomationOn, { instanceId: INSTANCE, seen: [contentId] });
    await scheduled();

    expect(await missions()).toMatchObject([{ plannedContentId: contentId }]);
  });

  it("starts what the user confirmed when the settings change", async () => {
    await t.run(async (ctx) => ctx.db.patch((await ctx.db.query("marketingLoops").unique())!._id, { automation: true }));
    const contentId = await content({ plannedAt: "2030-03-07" });

    await owner().mutation(api.marketing_loop.configure, { instanceId: INSTANCE, timezone: "Europe/Paris", publicationTime: "18:30", leadTimeHours: 96, seen: [contentId] });
    await scheduled();

    expect(await missions()).toMatchObject([{ plannedContentId: contentId }]);
  });

  it("starts a content approved inside its window", async () => {
    await t.run(async (ctx) => {
      await ctx.db.patch((await ctx.db.query("marketingLoops").unique())!._id, { automation: true });
      await ctx.db.patch(planId, { status: "draft" });
      const run = (await ctx.db.query("runs").first())!;
      const pins = {
        periodStart: "2030-03-05", periodEnd: "2030-03-11", ignored: [],
        targets: [{ contentType: "video", target: 3, existing: 0, remaining: 3, publishTargets: ["social:example"] }],
      };
      await ctx.db.patch(run._id, { contentPlanning: pins });
    });
    const contentId = await due({ status: "proposed" });

    expect(await owner().mutation(api.content_plan_decision.approve, { planId })).toEqual({ ok: true });
    await scheduled();

    expect(await missions()).toMatchObject([{ plannedContentId: contentId }]);
  });
});
