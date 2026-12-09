import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import migrationsComponent from "@convex-dev/migrations/test";
import { runToCompletion } from "@convex-dev/migrations";
import { components, internal } from "../_generated/api";
import schema from "../schema";

// ADR-102: existing Sources get their Source Performance from the counts already in their analysis.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../migrations.ts": () => import("../migrations.js"),
};

const NOW = Date.UTC(2030, 2, 4, 10, 0, 0);

async function migrate(t: ReturnType<typeof convexTest>) {
  await t.run(async (ctx) => {
    await runToCompletion(ctx, components.migrations, internal.migrations.backfillSourcePerformance);
  });
}

describe("migrations.backfillSourcePerformance", () => {
  it("derives Source Performance on every Source, and running it again changes nothing", async () => {
    const t = convexTest(schema, modules);
    migrationsComponent.register(t);
    const ids = await t.run(async (ctx) => {
      const base = {
        instanceId: "instance-perf", ownerId: "owner-perf", templateId: "example/source", sourceId: "post", label: "Example", family: "fam",
        status: "ready" as const, marketing: { summary: "about" }, origin: "https://example.com/p", capturedAt: NOW, createdAt: NOW,
      };
      return [
        await ctx.db.insert("sources", { ...base, analysis: { viewCount: 200, likeCount: 10, commentCount: 0, shareCount: 4, saveCount: 6 } }),
        await ctx.db.insert("sources", { ...base, analysis: { viewCount: 100, likeCount: 1 }, performance: { views: 9 } }),
        await ctx.db.insert("sources", { ...base, analysis: { hook: "x" } }),
      ];
    });
    const read = () => t.run(async (ctx) => Promise.all(ids.map(async (id) => (await ctx.db.get(id))!)));

    await migrate(t);
    const first = await read();
    expect(first[0]!.performance).toEqual({
      views: 200, likes: 10, comments: 0, shares: 4, saves: 6,
      engagementRate: 0.1, likeRate: 0.05, commentRate: 0, shareRate: 0.02, saveRate: 0.03,
    });
    expect(first[1]!.performance).toEqual({ views: 100, likes: 1, likeRate: 0.01 });
    expect(first[2]!.performance).toEqual({});

    await migrate(t);
    expect(await read()).toEqual(first);
  });
});
