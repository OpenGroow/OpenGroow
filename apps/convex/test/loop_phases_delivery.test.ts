/** @vitest-environment edge-runtime */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LoopPhase } from "@opengroow/protocol/marketing-loop";
import { api } from "../_generated/api";
import { installAnalyticsAdapter, POSTIZ_ANALYTICS } from "./analytics_fixture";
import { content, INSTANCE, missions, newRecipe, NOW, owner, setUpProduction, t, tearDownProduction } from "./helpers/production.helpers";

// Source requirement, Produce, Distribute and Measure of the Loop phases view (issue #361).

beforeEach(() => setUpProduction());
afterEach(tearDownProduction);

const view = async () => (await owner().query(api.loop_phases.get, { instanceId: INSTANCE }))!;
const phaseOf = async (phase: LoopPhase) => (await view()).phases.find((entry) => entry.phase === phase)!;
const publisher = (patch: Record<string, unknown>) =>
  t.run(async (ctx) => {
    const row = (await ctx.db.query("publishers").first())!;
    await ctx.db.patch(row._id, patch);
  });
const configured = () => publisher({ adapter: "postiz", apiKey: "key", targets: [{ target: "social:example", channelId: "c1", channelService: "social" }] });

describe("Discover and Understand", () => {
  it("are optional until a planned Mission type needs a Source", async () => {
    await content();
    expect(await phaseOf("discover")).toMatchObject({ required: false, readiness: "not_configured" });
    expect(await phaseOf("understand")).toMatchObject({ required: false, readiness: "not_configured" });

    await content({ missionType: "make_from_source" });
    expect(await phaseOf("discover")).toMatchObject({ required: true, readiness: "incomplete", missing: [{ message: "No Agent provides Source collection.", path: "agents" }] });
    expect(await phaseOf("understand")).toMatchObject({ required: true, readiness: "incomplete" });
  });
});

describe("Produce", () => {
  it("is ready with a producible Mission type and its Recipe", async () => {
    expect(await phaseOf("produce")).toMatchObject({ readiness: "ready", activity: null });
    await t.run(async (ctx) => {
      for (const recipe of await ctx.db.query("productionRecipes").collect()) await ctx.db.delete(recipe._id);
    });
    expect(await phaseOf("produce")).toMatchObject({ readiness: "incomplete", missing: [{ message: "No Production Recipe for video.", path: "recipes" }] });
    await newRecipe("make_from_source");
    expect(await phaseOf("produce")).toMatchObject({ readiness: "ready" });
  });

  it("is running, then waiting for the approval of a deliverable, then blocked by a failed Mission", async () => {
    const contentId = await content();
    await owner().mutation(api.production_start.start, { contentId });
    const [mission] = await missions();
    expect(await phaseOf("produce")).toMatchObject({ activity: "running" });

    await t.run((ctx) => ctx.db.patch(mission!._id, { status: "to_validate" }));
    expect(await phaseOf("produce")).toMatchObject({ activity: "waiting", waiting: [{ path: `missions/${mission!._id}` }] });

    await t.run((ctx) => ctx.db.patch(mission!._id, { status: "failed", updatedAt: NOW }));
    expect(await phaseOf("produce")).toMatchObject({ activity: "blocked", blockers: [{ message: '"Reaction to article 1" failed.', path: `missions/${mission!._id}` }] });

    await t.run((ctx) => ctx.db.patch(mission!._id, { updatedAt: NOW - 31 * 24 * 3_600_000 }));
    expect(await phaseOf("produce")).toMatchObject({ activity: null });
  });

  it("is blocked by a refused start, and lists the contents still to produce", async () => {
    const refused = await content({ startError: { message: "The Recipe was deleted.", fix: "recipe" } });
    const missed = await content({ title: "Missed one", plannedAt: "2030-03-01" });
    await content({ title: "Cancelled", status: "cancelled" });

    expect(await phaseOf("produce")).toMatchObject({ blockers: [{ message: '"Reaction to article 1" could not start: The Recipe was deleted.', path: "recipes" }] });
    expect((await view()).contents.map((entry) => entry._id)).toEqual([refused, missed]);
  });

  it("is no longer blocked by a refused start once the publication date has passed", async () => {
    const missed = await content({ plannedAt: "2030-03-01", startError: { message: "The Recipe was deleted.", fix: "recipe" } });

    expect(await phaseOf("produce")).toMatchObject({ activity: null, blockers: [] });
    expect((await view()).contents.map((entry) => entry._id)).toEqual([missed]);
  });
});

describe("Distribute and Measure", () => {
  it("name the channel setup and the Analytics Adapter they lack", async () => {
    expect(await phaseOf("distribute")).toMatchObject({
      readiness: "incomplete",
      missing: [{ message: "Example has no API key.", path: "publishers" }, { path: "publishers" }],
    });
    await configured();
    expect(await phaseOf("distribute")).toMatchObject({ readiness: "ready" });
    expect(await phaseOf("measure")).toMatchObject({ readiness: "incomplete", missing: [{ path: "publishers" }] });

    await installAnalyticsAdapter(t, POSTIZ_ANALYTICS);
    const measure = await phaseOf("measure");
    expect(measure).toMatchObject({ readiness: "ready", missing: [] });
    expect(measure.operations[0]).toMatchObject({ kind: "automatic", performers: ["Postiz analytics"], path: "analytics" });
  });

  it("show a failed publication as a blocker, linked to its Mission", async () => {
    await configured();
    const contentId = await content();
    await owner().mutation(api.production_start.start, { contentId });
    const [mission] = await missions();
    await t.run((ctx) =>
      ctx.db.insert("publications", { missionId: mission!._id, instanceId: INSTANCE, target: "social:example", status: "failed", error: "Rejected by the service.", createdAt: NOW, updatedAt: NOW }),
    );
    expect(await phaseOf("distribute")).toMatchObject({
      activity: "blocked",
      blockers: [{ path: `missions/${mission!._id}`, message: expect.not.stringContaining("Rejected by the service.") }],
    });
  });
});

describe("a loop with everything it needs", () => {
  it("is ready", async () => {
    await configured();
    await installAnalyticsAdapter(t, POSTIZ_ANALYTICS);
    await t.run(async (ctx) => {
      const planning = (await ctx.db.query("jobs").first())!;
      await ctx.db.patch(planning._id, { config: { planningDays: 7, productionTargets: [{ contentType: "video", quantity: 1, publishTargets: ["social:example"] }] } });
      const { _id, _creationTime, ...rest } = planning;
      await ctx.db.insert("jobs", { ...rest, type: "strategic_review", config: {} });
    });
    expect(await view()).toMatchObject({ readiness: "ready", readyCount: 5, requiredCount: 5 });
  });
});
