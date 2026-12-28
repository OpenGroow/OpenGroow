import { convexTest } from "convex-test";
import { RUNTIME_WORKSPACE_LIST_RESULT } from "@opengroow/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { internal } from "../_generated/api.js";
import schema from "../schema.js";

const modules = import.meta.glob("../**/*.{ts,js}");
const DAY = 24 * 60 * 60 * 1000;

afterEach(() => {
  vi.useRealTimers();
});

describe("runtime_history", () => {
  it("purges Runtime traffic older than 7 days and keeps the rest", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const t = convexTest(schema, modules);

    const insert = (label: string) =>
      t.run(async (ctx) => {
        const now = Date.now();
        const base = { instanceId: "inst", payload: null };
        const commandId = await ctx.db.insert("commands", {
          ...base, type: `${label}-sent`, status: "sent", attempts: 1, createdAt: now,
        });
        await ctx.db.insert("commands", {
          ...base, type: `${label}-queued`, status: "queued", attempts: 0, createdAt: now,
        });
        await ctx.db.insert("commandResults", { ...base, commandId, type: label, ts: now, createdAt: now });
        // More than one page, so the purge has to continue on its own.
        for (let i = 0; i < 30; i++) {
          await ctx.db.insert("events", { ...base, eventId: `${label}-${i}`, type: "runtime.custom", ts: now, createdAt: now });
        }
        await ctx.db.insert("events", { ...base, eventId: `ReviewApproved:${label}`, type: "ReviewApproved", ts: now, createdAt: now });
      });

    await insert("old");
    vi.setSystemTime(Date.now() + 8 * DAY);
    await insert("new");

    await t.mutation(internal.runtime_history.purge, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    await t.run(async (ctx) => {
      const events = await ctx.db.query("events").collect();
      expect(events.filter((e) => e.type === "runtime.custom").every((e) => e.eventId.startsWith("new-"))).toBe(true);
      expect(events).toHaveLength(32);
      expect((await ctx.db.query("commandResults").collect()).map((r) => r.type)).toEqual(["new"]);
      expect((await ctx.db.query("commands").collect()).map((c) => c.type).sort()).toEqual(
        ["new-queued", "new-sent", "old-queued"],
      );
    });
  });

  it("drops a workspace listing result after an hour", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const commandId = await t.run((ctx) =>
      ctx.db.insert("commands", {
        instanceId: "inst", type: "runtime.workspace.list", payload: null, status: "sent", attempts: 1, createdAt: Date.now(),
      }),
    );

    await t.mutation(internal.events.storeCommandResult, {
      instanceId: "inst", commandId, type: RUNTIME_WORKSPACE_LIST_RESULT, payload: {}, ts: Date.now(),
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(await t.run((ctx) => ctx.db.query("commandResults").collect())).toHaveLength(0);
  });
});
