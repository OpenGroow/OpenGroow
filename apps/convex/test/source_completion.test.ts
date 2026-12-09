import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import type { FunctionArgs } from "convex/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";

// The writer of a `processing` Source completes it by id (`sources.complete`, #533): like an Enrichment, it may fill
// a missing count but never changes one already collected (ADR-102), and it never overwrites a corrected marketing
// field (ADR-101).

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../sources.ts": () => import("../sources.js"),
};

const INSTANCE = "instance-complete";
const TEMPLATE = "sources-fixture";

async function processingSource(t: ReturnType<typeof convexTest>, fields: Partial<Doc<"sources">>): Promise<Id<"sources">> {
  return await t.run((ctx) =>
    ctx.db.insert("sources", {
      instanceId: INSTANCE,
      ownerId: "owner-complete",
      templateId: TEMPLATE,
      sourceId: "keyword",
      label: "Keyword",
      family: "search",
      status: "processing",
      origin: "https://example.com/post",
      capturedAt: 1000,
      createdAt: 1000,
      marketing: { summary: "A first reading" },
      analysis: {},
      ...fields,
    }),
  );
}

async function complete(t: ReturnType<typeof convexTest>, id: Id<"sources">, payload: Pick<FunctionArgs<typeof internal.sources.complete>, "marketing" | "analysis">) {
  return await t.mutation(internal.sources.complete, {
    id,
    instanceId: INSTANCE,
    templateId: TEMPLATE,
    sourceId: "keyword",
    origin: "https://example.com/post",
    capturedAt: 2000,
    ...payload,
  });
}

describe("sources.complete", () => {
  it("keeps a count stored on the processing Source, fills a missing one, and derives Source Performance", async () => {
    const t = convexTest(schema, modules);
    const id = await processingSource(t, { analysis: { viewCount: 1000, likeCount: 50 } });

    expect(await complete(t, id, { marketing: { summary: "x" }, analysis: { viewCount: 3, commentCount: 10, hook: "h" } })).toEqual({ ok: true, id });

    const source = await t.run((ctx) => ctx.db.get(id));
    expect(source?.capturedAt).toBe(1000);
    expect(source?.analysis).toEqual({ viewCount: 1000, likeCount: 50, commentCount: 10, hook: "h" });
    expect(source?.performance).toEqual({ views: 1000, likes: 50, comments: 10, likeRate: 0.05, commentRate: 0.01 });
  });

  it("keeps a corrected field, a removed one included, and still updates the others", async () => {
    const t = convexTest(schema, modules);
    const id = await processingSource(t, {
      marketing: { summary: "What the post really says" },
      correctedMarketingFields: ["summary", "emotions"],
    });

    await complete(t, id, { marketing: { summary: "The writer's reading", emotions: ["joy"], topics: ["letters"] }, analysis: {} });

    expect((await t.run((ctx) => ctx.db.get(id)))?.marketing).toEqual({ summary: "What the post really says", topics: ["letters"] });
  });
});
