import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { content, INSTANCE, missions, owner, planId, recipeId, setUpProduction, STRANGER, strategicCycleId, t, TEMPLATE, tearDownProduction } from "./helpers/production.helpers";

// Issue #420 (ADR-108, PRD strategic-cycles §11 "Strategic context of a Mission"): a Mission started from a Planned
// Content of a cycle carries the cycle's id, and its production Agent reads why the content exists.

beforeEach(() => setUpProduction());
afterEach(tearDownProduction);

const start = (contentId: Id<"plannedContents">) => owner().mutation(api.production_start.start, { contentId });

describe("the cycle of a Mission", () => {
  it("is set by Production Start", async () => {
    await start(await content());
    expect((await missions())[0]).toMatchObject({ strategicCycleId });
  });

  it("is absent on a Mission created by hand", async () => {
    await owner().mutation(api.missions.create, { instanceId: INSTANCE, templateId: TEMPLATE, type: "make_video", payload: { length: 15 }, recipe: { recipeId } });
    expect((await missions())[0]).not.toHaveProperty("strategicCycleId");
  });
});

/** The `context.md` the Agent receives for the one pending Run. */
async function dispatchedContext() {
  await t.action(internal.mission_dispatcher_node.dispatchPendingRuns, {});
  return await t.run(async (ctx) => {
    const run = (await ctx.db.query("runs").collect()).find((row) => row.missionId)!;
    const command = await ctx.db.get(run.dispatchCommandId!);
    const files = (command!.payload as { filesToWrite: Array<{ filePath: string; content: string }> }).filesToWrite;
    return files.find((file) => file.filePath.endsWith("context.md"))!.content;
  });
}

describe("the Strategic context section", () => {
  const CARRIED = { id: "d2", kind: "explore" as const, statement: "Try reaction videos", rationale: "Comments ask for **reactions**.", follows: [] };
  const OTHER = { id: "d3", kind: "adapt" as const, statement: "Shorten the carousels", rationale: "Swipes drop after slide 4.", follows: [] };

  beforeEach(() =>
    t.run((ctx) => ctx.db.patch(planId, { rationale: "The whole plan rationale.", decisions: [{ ...CARRIED }, { ...OTHER }] })),
  );

  it("tells the production Agent the cycle, the decision it carries out and why this content exists", async () => {
    await start(await content({ decisionId: "d2", rationale: "Article 1 drew many questions." }));

    const context = await dispatchedContext();

    expect(context).toContain("# Strategic context");
    expect(context).toContain("Strategic Cycle #1");
    expect(context).toContain("## Decision C1-d2 · Explore");
    expect(context).toContain("Statement: Try reaction videos");
    expect(context).toContain("Comments ask for **reactions**.");
    expect(context).toContain("Article 1 drew many questions.");
  });

  it("never carries the rest of the plan", async () => {
    await start(await content({ decisionId: "d2" }));

    const context = await dispatchedContext();

    expect(context).not.toContain("Shorten the carousels");
    expect(context).not.toContain("Swipes drop after slide 4.");
    expect(context).not.toContain("The whole plan rationale.");
  });

  it("is absent for a Mission started outside a cycle", async () => {
    await owner().mutation(api.missions.create, { instanceId: INSTANCE, templateId: TEMPLATE, type: "make_video", payload: { length: 15 }, recipe: { recipeId } });

    const context = await dispatchedContext();

    expect(context).toContain("# Production Recipe");
    expect(context).not.toContain("# Strategic context");
  });
});

describe("the strategic context of the Mission page", () => {
  const forMission = (missionId: Id<"missions">, identity = owner()) => identity.query(api.mission_strategic_context.forMission, { missionId });

  it("names the cycle, the plan, the Planned Content and the decision", async () => {
    const contentId = await content();
    const outcome = await start(contentId);
    const missionId = (outcome as { missionId: Id<"missions"> }).missionId;

    expect(await forMission(missionId)).toEqual({
      cycle: { _id: strategicCycleId, number: 1 },
      planId,
      content: { _id: contentId, title: "Reaction to article 1", rationale: "W" },
      decision: { id: "d1", ref: "C1-d1", kind: "maintain", statement: "Keep what works", rationale: "It worked" },
    });
    expect(await forMission(missionId, t.withIdentity(STRANGER))).toBeNull();
  });

  it("is null for a Mission started outside a cycle", async () => {
    const { missionId } = await owner().mutation(api.missions.create, { instanceId: INSTANCE, templateId: TEMPLATE, type: "make_video", payload: { length: 15 }, recipe: { recipeId } });
    expect(await forMission(missionId)).toBeNull();
  });
});
