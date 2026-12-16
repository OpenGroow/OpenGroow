import type { convexTest } from "convex-test";
import type { Id } from "../../_generated/dataModel";
import { markCycleChanged } from "../../strategic_cycle_evaluation";

// Closed cycles with an approved plan, Missions, Publications and readings, for the tests of the Cycle Report
// (ADR-108, issue #429). What a Publication's mature observation becomes is chosen per content.

export const DAY = 86_400_000;
export const FIRST_START = Date.UTC(2030, 0, 1);
export const ADAPTER = "postiz-analytics";

export const D1 = { id: "d1", kind: "maintain" as const, statement: "Keep short videos", rationale: "They worked", follows: [] as string[] };
export const D2 = { id: "d2", kind: "explore" as const, statement: "Try carousels", rationale: "Untested", follows: [] as string[] };
export const D3 = { id: "d3", kind: "drop" as const, statement: "Stop long videos", rationale: "Recipe unavailable", follows: [] as string[] };

/** What happens to a content: not published, published and read at its mature age, published and missed, or published with nothing able to read it. */
export type Fate = "unpublished" | "observed" | "missed" | "unsupported";

export type SeedContent = { decisionId: string; fate: Fate };

type Seeder = ReturnType<typeof convexTest>;

export async function seedCycle(
  t: Seeder,
  o: { instanceId: string; ownerId: string; number: number; status?: "active" | "closed" | "cancelled"; cycleDurationDays?: number; observationDays?: number; start?: number; decisions?: (typeof D1)[]; contents: SeedContent[]; marked?: boolean },
): Promise<{ cycleId: Id<"strategicCycles">; planId: Id<"contentPlans">; missionIds: Id<"missions">[]; publicationIds: Id<"publications">[] }> {
  const duration = o.cycleDurationDays ?? 7;
  const observationDays = o.observationDays ?? 30;
  const start = o.start ?? FIRST_START + (o.number - 1) * duration * DAY;
  return await t.run(async (ctx) => {
    const cycleId = await ctx.db.insert("strategicCycles", {
      ownerId: o.ownerId, instanceId: o.instanceId, number: o.number, status: o.status ?? "closed", createdAt: 1, approvedAt: 2, startedAt: start,
      expectedEndAt: start + duration * DAY, endedAt: start + duration * DAY,
      configuration: { cycleDurationDays: duration, observationDays, productionTargets: [], timezone: "UTC" },
    });
    const seedMission = await ctx.db.insert("missions", { ownerId: o.ownerId, instanceId: o.instanceId, templateId: "t", type: "x", status: "done", payload: {}, createdAt: 1, updatedAt: 1 } as never);
    const runId = await ctx.db.insert("runs", { missionId: seedMission, ownerId: o.ownerId, instanceId: o.instanceId, templateId: "t", agentName: "a", sessionKey: "s", status: "completed", createdAt: 1, updatedAt: 1 });
    const planId = await ctx.db.insert("contentPlans", { ownerId: o.ownerId, instanceId: o.instanceId, runId, strategicCycleId: cycleId, rationale: "r", decisions: o.decisions ?? [D1, D2, D3], status: "approved", createdAt: 1 });
    const recipeId = await ctx.db.insert("productionRecipes", { instanceId: o.instanceId, templateId: "t", missionType: "x", name: "R", description: "d" });
    const missionIds: Id<"missions">[] = [];
    const publicationIds: Id<"publications">[] = [];
    for (const [i, content] of o.contents.entries()) {
      const contentId = await ctx.db.insert("plannedContents", {
        ownerId: o.ownerId, instanceId: o.instanceId, planId, contentType: "image", missionType: "x", recipeId, publishTargets: ["blog:example"],
        title: `Content ${i + 1}`, brief: "b", cycleDay: i + 1, plannedTime: "09:00", publishAt: start + i * DAY, decisionId: content.decisionId, rationale: "w",
        status: "approved", createdAt: 1,
      });
      const missionId = await ctx.db.insert("missions", {
        ownerId: o.ownerId, instanceId: o.instanceId, templateId: "t", type: "x", status: "done", payload: {}, plannedContentId: contentId, strategicCycleId: cycleId, createdAt: 1, updatedAt: 1,
      } as never);
      await ctx.db.patch(contentId, { production: { missionId, startedAt: 1, trigger: "automatic" } });
      missionIds.push(missionId);
      if (content.fate === "unpublished") continue;
      const publishedAt = start + (i + 1) * 3_600_000;
      const publicationId = await ctx.db.insert("publications", { missionId, instanceId: o.instanceId, target: "blog:example", status: "published", publishedAt, createdAt: publishedAt, updatedAt: publishedAt } as never);
      publicationIds.push(publicationId);
      if (content.fate === "unsupported") continue;
      await ctx.db.insert("publicationAnalytics", {
        publicationId, postSeries: 0, instanceId: o.instanceId, adapter: ADAPTER, publisherAdapter: "postiz", publishedAt, delays: [], taken: 0, state: "waiting", nextAt: publishedAt, done: true, updatedAt: publishedAt,
      });
      if (content.fate === "observed") {
        await ctx.db.insert("performanceSnapshots", {
          publicationId, postSeries: 0, instanceId: o.instanceId, delayMs: observationDays * DAY, takenAt: publishedAt + observationDays * DAY, metrics: { views: 100 }, adapter: ADAPTER, source: "adapter",
        });
      }
    }
    // What the writes of a real cycle would have done: its closure marked it (ADR-109).
    if (o.marked !== false && (o.status ?? "closed") !== "cancelled") await markCycleChanged(ctx, cycleId, start + duration * DAY);
    return { cycleId, planId, missionIds, publicationIds };
  });
}
