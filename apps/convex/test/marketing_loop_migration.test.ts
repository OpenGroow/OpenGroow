import { insertInstance } from "./instance_fixture";
import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import migrationsComponent from "@convex-dev/migrations/test";
import { runToCompletion } from "@convex-dev/migrations";
import { api, components, internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import schema from "../schema";

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../marketing_loop.ts": () => import("../marketing_loop.js"),
  "../migrations.ts": () => import("../migrations.js"),
};

const INSTANCE = "instance-loop-migration";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|owner", subject: "owner" };

async function setup() {
  const t = convexTest(schema, modules);
  migrationsComponent.register(t);
  await t.run((ctx) =>
    insertInstance(ctx, {
      jobId: "provisioning-job", status: "running", createdAt: new Date(0).toISOString(),
      openclawId: INSTANCE, updatedAt: new Date(0).toISOString(), userId: OWNER.subject,
    }),
  );
  return t;
}

type Harness = Awaited<ReturnType<typeof setup>>;

const seed = (t: Harness, type: Doc<"jobs">["type"], templateId: string, state: "active" | "paused", createdAt: number) =>
  t.run((ctx) => ctx.db.insert("jobs", {
    ownerId: OWNER.subject, instanceId: INSTANCE, templateId, type, state, config: {}, runtime: {},
    unit: "weekly", dayOfWeek: 3, hour: 11, minute: 15, timezone: "Europe/Paris", nextRunAt: 5, lastRunAt: 4,
    lastOutcome: "succeeded", createdAt, updatedAt: createdAt,
  }));

const migrate = (t: Harness) => t.run((ctx) => runToCompletion(ctx, components.migrations, internal.migrations.chooseLoopJobs));
const jobs = (t: Harness) => t.run((ctx) => ctx.db.query("jobs").collect());
const loop = async (t: Harness) => (await t.withIdentity(OWNER).query(api.marketing_loop.get, { instanceId: INSTANCE }))!;

describe("Marketing Loop migration", () => {
  it("chooses the oldest active Job of a single type, pauses the other active ones and reports them", async () => {
    const t = await setup();
    const oldPaused = await seed(t, "strategic_review", "a", "paused", 1);
    const chosen = await seed(t, "strategic_review", "b", "active", 2);
    const duplicate = await seed(t, "strategic_review", "c", "active", 3);
    const before = await jobs(t);

    await migrate(t);

    const after = await jobs(t);
    expect(after.map((job) => [job._id, job.state])).toEqual([[oldPaused, "paused"], [chosen, "active"], [duplicate, "paused"]]);
    // Schedules and histories are kept.
    const kept = ({ state: _state, updatedAt: _updatedAt, ...job }: Doc<"jobs">) => job;
    expect(after.map(kept)).toEqual(before.map(kept));
    const page = await loop(t);
    expect(page.singleTypes.find((entry) => entry.type === "strategic_review")!.chosenJobId).toBe(chosen);
    expect(page.pausedByMigration).toEqual([{ jobId: duplicate, type: "strategic_review", agentName: "c" }]);
    expect(page.settings).toEqual({ automation: false, timezone: null, publicationTime: "09:00", leadTimeHours: 48 });
  });

  it("chooses a paused Job when none of the type is active, and leaves ingestion Jobs alone", async () => {
    const t = await setup();
    const planning = await seed(t, "content_planning", "a", "paused", 1);
    await seed(t, "source_ingestion", "a", "active", 1);
    await seed(t, "source_ingestion", "b", "active", 2);

    await migrate(t);

    expect((await jobs(t)).map((job) => job.state)).toEqual(["paused", "active", "active"]);
    const page = await loop(t);
    expect(page.singleTypes.find((entry) => entry.type === "content_planning")!.chosenJobId).toBe(planning);
    expect(page.pausedByMigration).toEqual([]);
  });

  it("stops reporting a paused duplicate once it runs again", async () => {
    const t = await setup();
    await seed(t, "source_scoring", "a", "active", 1);
    const duplicate = await seed(t, "source_scoring", "b", "active", 2);
    await migrate(t);

    await t.run((ctx) => ctx.db.patch(duplicate, { state: "active" }));

    expect((await loop(t)).pausedByMigration).toEqual([]);
  });
});
