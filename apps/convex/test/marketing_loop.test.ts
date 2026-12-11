import { insertInstance } from "./instance_fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";

import { installTemplateRegistry, loadFixtureTemplate } from "./helpers/template_registry.helpers";

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../instances.ts": () => import("../instances.js"),
  "../jobs.ts": () => import("../jobs.js"),
  "../marketing_loop.ts": () => import("../marketing_loop.js"),
  "../loop_phases.ts": () => import("../loop_phases.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../source_jobs.ts": () => import("../source_jobs.js"),
  "../strategic_review_jobs.ts": () => import("../strategic_review_jobs.js"),
};

const INSTANCE = "instance-loop";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|owner", subject: "owner" };
const NOW = 1_900_000_000_000;
const FIRST = "strategy-capable";
const SECOND = "strategy-second";

const strategy = loadFixtureTemplate(FIRST);
const second = { ...strategy, manifest: { ...strategy.manifest, id: SECOND, name: "Second strategy fixture" } };

let restoreRegistry: () => void;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  restoreRegistry = installTemplateRegistry([INSTANCE], [strategy, second, loadFixtureTemplate("job-capable")]);
});

afterEach(() => {
  vi.useRealTimers();
  restoreRegistry();
});

async function setup() {
  const t = convexTest(schema, modules);
  await t.run((ctx) =>
    insertInstance(ctx, {
      jobId: "provisioning-job", status: "running", runtimeStatus: "linked", runtimeReady: true,
      createdAt: new Date(NOW).toISOString(), openclawId: INSTANCE, updatedAt: new Date(NOW).toISOString(), userId: OWNER.subject,
    }),
  );
  return t;
}

type Harness = Awaited<ReturnType<typeof setup>>;

async function activate(t: Harness, templateId: string, status: "active" | "inactive" = "active") {
  vi.setSystemTime(Date.now() + 1000);
  await t.mutation(internal.project_agents.upsert, {
    instanceId: INSTANCE, templateId, status, workspaceKey: `workspace-${templateId}`, openclawAgentName: templateId,
  });
}

const jobOf = async (t: Harness, templateId: string, type: string) =>
  (await t.run((ctx) => ctx.db.query("jobs").collect())).find((job) => job.templateId === templateId && job.type === type)!;

const loop = async (t: Harness) => (await t.withIdentity(OWNER).query(api.marketing_loop.get, { instanceId: INSTANCE }))!;
const singleType = async (t: Harness, type: string) => (await loop(t)).singleTypes.find((entry) => entry.type === type)!;

describe("chosen Job of a single type", () => {
  it("chooses the first compatible Job and creates the one of a second Agent paused", async () => {
    const t = await setup();
    await activate(t, FIRST);
    await activate(t, SECOND);

    for (const type of ["strategic_review", "content_planning"]) {
      const first = await jobOf(t, FIRST, type);
      expect(first.state).toBe("active");
      expect((await jobOf(t, SECOND, type)).state).toBe("paused");
      expect((await singleType(t, type)).chosenJobId).toBe(first._id);
    }
  });
});

const asOwner = (t: Harness) => t.withIdentity(OWNER);

describe("changing the chosen Job", () => {
  async function twoAgents() {
    const t = await setup();
    await activate(t, FIRST);
    await activate(t, SECOND);
    const first = await jobOf(t, FIRST, "strategic_review");
    const other = await jobOf(t, SECOND, "strategic_review");
    return { t, first, other };
  }

  it("refuses to resume a Job that is not chosen, pointing to The Engine page", async () => {
    const { t, other } = await twoAgents();

    await expect(asOwner(t).mutation(api.jobs.resume, { jobId: other._id })).rejects.toThrow(/The Engine page/);
    expect((await jobOf(t, SECOND, "strategic_review")).state).toBe("paused");
  });

  it("lets the chosen Job be paused and resumed", async () => {
    const { t, first } = await twoAgents();

    await asOwner(t).mutation(api.jobs.pause, { jobId: first._id });
    await asOwner(t).mutation(api.jobs.resume, { jobId: first._id });

    expect((await jobOf(t, FIRST, "strategic_review")).state).toBe("active");
  });

  it("keeps Run Now available on a Job that is not chosen, which stays paused", async () => {
    const { t, other } = await twoAgents();

    await expect(asOwner(t).mutation(api.jobs.runNow, { jobId: other._id })).resolves.toEqual({ status: "queued" });
    expect(await jobOf(t, SECOND, "strategic_review")).toMatchObject({ state: "paused", runtime: { runNowRestorePaused: true } });
  });

  it("pauses the previous Job on a new choice, without resuming the new one", async () => {
    const { t, other } = await twoAgents();

    await asOwner(t).mutation(api.marketing_loop.chooseJob, { jobId: other._id });

    expect((await singleType(t, "strategic_review")).chosenJobId).toBe(other._id);
    expect((await jobOf(t, FIRST, "strategic_review")).state).toBe("paused");
    expect((await jobOf(t, SECOND, "strategic_review")).state).toBe("paused");
    await asOwner(t).mutation(api.jobs.resume, { jobId: other._id });
    expect((await jobOf(t, SECOND, "strategic_review")).state).toBe("active");
  });

  it("refuses a choice by someone else", async () => {
    const { t, other } = await twoAgents();
    const stranger = t.withIdentity({ ...OWNER, tokenIdentifier: "test|stranger", subject: "stranger" });

    await expect(stranger.mutation(api.marketing_loop.chooseJob, { jobId: other._id })).rejects.toThrow("Forbidden");
  });

  it("falls back to a remaining Job when the chosen one is gone, and stores it on the next activation", async () => {
    const { t, first, other } = await twoAgents();
    await t.run((ctx) => ctx.db.delete(first._id));

    expect((await singleType(t, "strategic_review")).chosenJobId).toBe(other._id);
    await activate(t, SECOND);
    const record = await t.run((ctx) => ctx.db.query("marketingLoops").unique());
    expect(record?.chosenJobs.strategic_review).toBe(other._id);
  });

  it("leaves source ingestion Jobs cumulative", async () => {
    const t = await setup();
    await activate(t, "job-capable");
    const ingestion = await jobOf(t, "job-capable", "source_ingestion");

    await expect(asOwner(t).mutation(api.marketing_loop.chooseJob, { jobId: ingestion._id })).rejects.toThrow(/run together/);
    await asOwner(t).mutation(api.jobs.pause, { jobId: ingestion._id });
    await asOwner(t).mutation(api.jobs.resume, { jobId: ingestion._id });
    expect((await jobOf(t, "job-capable", "source_ingestion")).state).toBe("active");
  });

});

describe("Discover", () => {
  it("gathers Source collection and Source Enrichment, and nothing about scoring, even with a scoring Job left from before ADR-101", async () => {
    const t = await setup();
    await activate(t, "job-capable");
    const { _id, _creationTime, ...enrichment } = await jobOf(t, "job-capable", "source_enrichment");
    await t.run((ctx) => ctx.db.insert("jobs", { ...enrichment, type: "source_scoring", lastOutcome: "failed", lastError: "scoring failed" }));

    const discover = (await asOwner(t).query(api.loop_phases.get, { instanceId: INSTANCE }))!.phases.find((entry) => entry.phase === "discover")!;

    expect(discover.operations.map((operation) => operation.name)).toEqual(["Source collection", "Source enrichment", "Manual Source submission"]);
    expect(JSON.stringify([discover.missing, discover.blockers, discover.waiting])).not.toMatch(/scor/i);
    expect((await loop(t)).singleTypes.map((entry) => entry.type)).not.toContain("source_scoring");
  });

  it("is blocked by a failed Source enrichment", async () => {
    const t = await setup();
    await activate(t, "job-capable");
    const enrichment = await jobOf(t, "job-capable", "source_enrichment");
    await t.run((ctx) => ctx.db.patch(enrichment._id, { lastOutcome: "failed", lastError: "The Agent did not answer." }));

    const discover = (await asOwner(t).query(api.loop_phases.get, { instanceId: INSTANCE }))!.phases.find((entry) => entry.phase === "discover")!;

    expect(discover).toMatchObject({ activity: "blocked", blockers: [{ message: "Source enrichment failed.", path: "jobs" }] });
  });
});

describe("the Marketing Loop page", () => {
  it("is private to the Project's owner", async () => {
    const t = await setup();
    const stranger = t.withIdentity({ ...OWNER, tokenIdentifier: "test|stranger", subject: "stranger" });

    expect(await stranger.query(api.marketing_loop.get, { instanceId: INSTANCE })).toBeNull();
  });

  it("loses its record with the Project", async () => {
    const t = await setup();
    await activate(t, FIRST);

    await t.mutation(internal.instances.deleteByJobId, { jobId: "provisioning-job" });

    expect(await t.run((ctx) => ctx.db.query("marketingLoops").collect())).toEqual([]);
  });

  it("lists the compatible Jobs of each single type with their Agent", async () => {
    const t = await setup();
    await activate(t, FIRST);
    await activate(t, SECOND);

    expect((await singleType(t, "strategic_review"))).toMatchObject({
      phase: "learn",
      jobs: [
        { templateId: FIRST, agentName: "Job-capable fixture", state: "active" },
        { templateId: SECOND, agentName: "Second strategy fixture", state: "paused" },
      ],
    });
    expect((await singleType(t, "source_enrichment"))).toMatchObject({ phase: "discover", chosenJobId: null, jobs: [] });
  });
});
