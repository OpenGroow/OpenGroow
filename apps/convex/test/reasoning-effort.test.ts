import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { internal } from "../_generated/api";
import schema from "../schema";
import { insertInstance } from "./instance_fixture";

const modules = import.meta.glob("../**/*.ts");
const openai = { kind: "subscription", provider: "openai" } as const;

describe("a Provider's reasoning effort", () => {
  it("survives a model change and a switch of Provider and back", async () => {
    const t = convexTest(schema, modules);
    const rowId = await t.run((ctx) =>
      insertInstance(ctx, {
        openclawId: "inst-1",
        jobId: "job-1",
        status: "running",
        createdAt: "2026-01-01",
        updatedAt: "2026-01-01",
        providers: [{ ...openai, model: "openai/model-a", inUse: true, updatedAt: "2026-01-01" }],
      }),
    );
    const upsert = (kind: "subscription" | "apikey", provider: string, model: string) =>
      t.mutation(internal.instances.upsertProviderByOpenclawId, {
        openclawId: "inst-1", kind, provider, model, updatedAt: "2026-01-02",
      });

    await t.mutation(internal.instances.setProviderReasoningEffortByOpenclawId, {
      openclawId: "inst-1", ...openai, reasoningEffort: "high",
    });
    await upsert("subscription", "openai", "openai/model-b");
    await upsert("apikey", "openrouter", "example/model-c");
    await t.mutation(internal.instances.setProviderActiveByOpenclawId, {
      openclawId: "inst-1", ...openai, updatedAt: "2026-01-03",
    });

    const row = await t.run((ctx) => ctx.db.get(rowId));
    expect(row?.providers?.[0]).toMatchObject({ model: "openai/model-b", inUse: true, reasoningEffort: "high" });
    expect(row?.providers?.[1]?.reasoningEffort).toBeUndefined();
  });
});
