import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import { api, internal } from "../_generated/api";
import { startErrorOf } from "../production_start";
import type { Doc } from "../_generated/dataModel";
import {
  content, INSTANCE, missions, NOW, owner, reload, setUpProduction, STRANGER, t, tearDownProduction,
} from "./helpers/production.helpers";

// Issue #359 (ADR-100, PRD marketing-loop-v1 §5): automatic Production Start.

// The timers are faked so that the passes the mutations schedule do not run behind the tests (see the scheduling tests).
beforeEach(() => setUpProduction({ fakeTimers: true }));
afterEach(tearDownProduction);

const tick = () => t.action(internal.automatic_start.tick, {});
/** 18:30 in Paris on 2030-03-05 is 17:30 UTC. */
const due = (over: Partial<Doc<"plannedContents">> = {}) => content({ plannedAt: "2030-03-05", ...over });
const startedIds = async () => (await missions()).map((m) => m.plannedContentId);

describe("the pass", () => {
  it("starts an approved content at once, however far its publication is", async () => {
    const contentId = await due();
    const far = await content({ plannedAt: "2030-04-20" });

    await tick();

    expect(await startedIds()).toEqual([contentId, far]);
    expect((await reload(contentId)).production).toMatchObject({ trigger: "automatic" });
  });

  it("starts nothing but eligible contents", async () => {
    await due({ status: "cancelled" });
    await due({ status: "proposed" });
    await due({ status: "rejected" });
    await due({ publishAt: undefined }); // approved before production started at approval
    await due({ plannedAt: "2030-03-03" }); // its date has passed
    await due({ plannedAt: "2030-03-04", plannedTime: "09:00" }); // earlier today

    await tick();

    expect(await missions()).toEqual([]);
  });

  it("starts once, however many passes run", async () => {
    await due();
    await tick();
    await tick();
    expect(await missions()).toHaveLength(1);
  });

  it("does not guess that a Mission made by hand is the content's", async () => {
    const contentId = await due();
    await owner().mutation(api.missions.create, {
      instanceId: INSTANCE, templateId: "@example/producer", type: "make_video", payload: { length: 15 }, name: "Reaction to article 1", brief: "Film a reaction.",
      recipe: { recipeId: (await reload(contentId)).recipeId },
    });

    await tick();

    expect(await missions()).toHaveLength(2);
    expect((await reload(contentId)).production).toBeDefined();
  });

  it("creates nothing again once the Mission is deleted", async () => {
    const contentId = await due();
    await tick();
    await owner().mutation(api.missions.deleteMission, { missionId: (await missions())[0]!._id });

    vi.setSystemTime(NOW + 3_600_000);
    await tick();

    expect(await missions()).toEqual([]);
    expect((await reload(contentId)).production).toBeDefined();
  });
});

describe("a failing start", () => {
  const deactivate = (status: "active" | "inactive") =>
    t.run(async (ctx) => ctx.db.patch((await ctx.db.query("projectAgents").unique())!._id, { status }));
  const detail = async (contentId: string) => {
    const { planId } = (await t.run((ctx) => ctx.db.query("plannedContents").first()))!;
    return (await owner().query(api.content_plan_review.planDetail, { planId }))!.find((row) => row._id === contentId)!;
  };

  it("does not keep the others from starting, and is retried until it succeeds", async () => {
    const refused = await due({ publishTargets: ["social:gone"], title: "Refused" });
    const started = await due();

    await tick();

    expect(await startedIds()).toEqual([started]);
    expect((await reload(refused)).startError).toMatchObject({ fix: "publisher" });

    await t.run((ctx) => ctx.db.patch(refused, { publishTargets: ["social:example"] }));
    await tick();

    expect(await startedIds()).toEqual([started, refused]);
    expect(await reload(refused)).not.toHaveProperty("startError");
  });

  it("is retried no longer after the publication date, which the dashboard reads", async () => {
    await deactivate("inactive");
    const contentId = await due();
    await tick();
    vi.setSystemTime(Date.UTC(2030, 2, 5, 17, 30));
    await deactivate("active");

    await tick();

    expect(await missions()).toEqual([]);
    expect(await detail(contentId)).toMatchObject({ publicationAt: Date.UTC(2030, 2, 5, 17, 30), startError: { fix: "agent" } });
  });
});

describe("the publication instant", () => {
  const publishAt = async () => ((await missions())[0]!.payload as { publishAt: number }).publishAt;

  it.each([
    // Paris skips an hour on 2030-03-31: 18:30 is 16:30 UTC.
    ["2030-03-31", Date.UTC(2030, 2, 31, 16, 30)],
    // Paris repeats an hour on 2030-10-27: 18:30 is 17:30 UTC.
    ["2030-10-27", Date.UTC(2030, 9, 27, 17, 30)],
  ])("of %s follows the clock change", async (plannedAt, instant) => {
    await content({ plannedAt });
    await tick();
    expect(await publishAt()).toBe(instant);
  });

  it("is at 09:00 when the Agent gave no time", async () => {
    await content({ plannedTime: undefined });
    await tick();
    expect(await publishAt()).toBe(Date.UTC(2030, 2, 6, 8, 0));
  });

  it("does not move when the Project's timezone changes after the approval, and is shown in the new one", async () => {
    const contentId = await content();
    await owner().mutation(api.project_timezone.set, { instanceId: INSTANCE, timezone: "Asia/Tokyo" });

    const { planId } = await reload(contentId);
    // 17:30 UTC on the 6th is 02:30 on the 7th in Tokyo.
    const shown = { plannedAt: "2030-03-07", plannedTime: "02:30" };
    expect(await owner().query(api.content_plan_review.planDetail, { planId })).toMatchObject([{ ...shown, timezone: "Asia/Tokyo" }]);
    const calendar = (from: string, to: string) => owner().query(api.editorial_calendar.range, { instanceId: INSTANCE, from, to });
    expect((await calendar("2030-03-07", "2030-03-07")).items).toMatchObject([{ plannedAt: "2030-03-07" }]);
    expect((await calendar("2030-03-06", "2030-03-06")).items).toEqual([]);

    await tick();
    expect(await publishAt()).toBe(Date.UTC(2030, 2, 6, 17, 30));
  });
});

describe("the Project's timezone", () => {
  const set = (timezone: string) => owner().mutation(api.project_timezone.set, { instanceId: INSTANCE, timezone });

  it("is saved by its owner only, as an IANA name", async () => {
    await set("Asia/Tokyo");
    expect(await owner().query(api.project_timezone.get, { instanceId: INSTANCE })).toEqual({ timezone: "Asia/Tokyo" });
    await expect(set("+01:00")).rejects.toThrow(/IANA/);

    const stranger = t.withIdentity(STRANGER);
    expect(await stranger.query(api.project_timezone.get, { instanceId: INSTANCE })).toBeNull();
    await expect(stranger.mutation(api.project_timezone.set, { instanceId: INSTANCE, timezone: "UTC" })).rejects.toThrow("Forbidden");
  });
});

describe("a content approved before production started at approval", () => {
  const start = (contentId: Doc<"plannedContents">["_id"]) => owner().mutation(api.production_start.start, { contentId });
  const payload = async () => (await missions())[0]!.payload as { publishAt?: number };

  it("never starts on its own, and starts by hand with its day in the Project's timezone", async () => {
    const contentId = await due({ publishAt: undefined });
    await tick();
    expect(await missions()).toEqual([]);

    expect(await start(contentId)).toMatchObject({ ok: true });
    expect(await payload()).toMatchObject({ publishAt: Date.UTC(2030, 2, 5, 17, 30) });
  });

  it("starts by hand once its date has passed, with nothing to publish on its own", async () => {
    const contentId = await due({ publishAt: undefined, plannedAt: "2030-03-03" });
    expect(await start(contentId)).toMatchObject({ ok: true });
    expect(await payload()).not.toHaveProperty("publishAt");
  });
});

describe("a refusal", () => {
  it("is kept as a message whatever was thrown", () => {
    expect(startErrorOf(new ConvexError("Plain text"))).toEqual({ message: "Plain text" });
    expect(startErrorOf(new ConvexError({ message: "No Agent", fix: "agent" }))).toEqual({ message: "No Agent", fix: "agent" });
    expect(startErrorOf(new ConvexError({ message: "Other", fix: "elsewhere" }))).toEqual({ message: "Other" });
    expect(startErrorOf(new Error("Boom"))).toEqual({ message: "Boom" });
    expect(startErrorOf(new ConvexError({ code: 1 })).message).toContain("code");
  });
});
