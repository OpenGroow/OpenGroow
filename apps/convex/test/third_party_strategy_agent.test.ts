import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { readClawPackageFixture, readHostedClawPackageFixture, withFile, type PackageFile } from "../../../packages/agent-templates/src/__fixtures__/claw-package";

// Issue #355 (ADR-098): a community Template declaring the strategy Job types is installed with what their Runs
// need, chosen as the Project's Job, and its results become a Strategic Review and a Content Plan.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../template_install_local.ts": () => import("../template_install_local.js"),
  "../instances.ts": () => import("../instances.js"),
  "../jobs.ts": () => import("../jobs.js"),
  "../runs.ts": () => import("../runs.js"),
  "../marketing_loop.ts": () => import("../marketing_loop.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../source_jobs.ts": () => import("../source_jobs.js"),
  "../score_jobs.ts": () => import("../score_jobs.js"),
  "../strategic_review_jobs.ts": () => import("../strategic_review_jobs.js"),
  "../strategic_reviews.ts": () => import("../strategic_reviews.js"),
  "../content_planning_jobs.ts": () => import("../content_planning_jobs.js"),
  "../content_planning_dispatch.ts": () => import("../content_planning_dispatch.js"),
};

const PROJECT = "project-third-party-strategy";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|owner-tps", subject: "owner-tps" };
const NOW = Date.UTC(2030, 2, 4, 10, 0, 0);
const SUCCESS = { status: "success" as const, summary: "Received" };
const GIT_ORIGIN = { repository: "https://github.com/acme/strategy", tag: "v0.0.1", archiveDigest: `sha256:${"a".repeat(64)}` };
const THIRD_PARTY = "@acme/strategy";
const INCUMBENT = "@example/strategy";
const PRODUCER = "@acme/seo";

const edit = (files: PackageFile[], path: string, change: (content: string) => string) =>
  withFile(files, path, change(files.find((f) => f.path === path)!.content));

const strategy = (id = THIRD_PARTY) =>
  edit(readClawPackageFixture("strategy"), "package.json", (text) => text.replace(THIRD_PARTY, id));
const strategyWith = (change: (profile: string) => string) => edit(strategy(), "profiles/opengroow.yml", change);

/** The SEO fixture, its article type publishing images so that it can be planned. */
const producer = () =>
  edit(readHostedClawPackageFixture("seo"), "profiles/opengroow.yml", (text) =>
    text.replace("    label: Create article\n", "    label: Create article\n    publish:\n      kind: image\n"));

let t: ReturnType<typeof convexTest>;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
  await t.run((ctx) =>
    insertInstance(ctx, {
      jobId: "provisioning", status: "running", runtimeStatus: "linked", runtimeReady: true,
      createdAt: new Date(NOW).toISOString(), openclawId: PROJECT, updatedAt: new Date(NOW).toISOString(), userId: OWNER.subject,
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
});

const install = (files: PackageFile[]) => t.mutation(internal.template_install_local.installHub, { projectId: PROJECT, files, gitOrigin: GIT_ORIGIN });
const installed = async () => (await t.run((ctx) => ctx.db.query("installedTemplates").collect())).map((doc) => doc.templateId);

describe("installing a third-party Strategy Agent", () => {
  it("accepts it outside self-hosting", async () => {
    await install(strategy());
    expect(await installed()).toEqual([THIRD_PARTY]);
  });

  it("refuses it, naming what is missing, and stores nothing", async () => {
    const files = strategyWith((text) => text.replace("        - list_sources\n", "").replace("  - content-planning-targets\n", ""));
    await expect(install(files)).rejects.toThrow(
      /"content_planning" needs the Internal MCP tool list_sources and the context provider "content-planning-targets"/,
    );
    expect(await installed()).toEqual([]);
  });

  it("refuses an offered update that drops what a Job needs", async () => {
    await install(strategy());
    const next = edit(strategyWith((text) => text.replace("  - strategic-review-period\n", "")), "package.json", (text) => text.replace("0.0.1", "0.0.2"));
    await expect(
      t.mutation(internal.template_install_local.offerHubUpdate, { projectId: PROJECT, files: next, gitOrigin: GIT_ORIGIN }),
    ).rejects.toThrow(/"strategic_review" needs the context provider "strategic-review-period"/);
  });

  it("applies the same requirement on a self-hosted deployment", async () => {
    vi.stubEnv("IS_SELF_HOST", "1");
    try {
      await expect(install(strategyWith((text) => text.replace("        - list_publications\n", "")))).rejects.toThrow(/list_publications/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(["source_ingestion", "source_scoring"])("still refuses a %s Job outside the @opengroow scope", async (type) => {
    const files = strategyWith((text) =>
      type === "source_ingestion"
        ? `${text}  - type: ${type}\n    sourceTypes: [instagram-reel]\nsharedSources:\n  - type: instagram-reel\n    agentsMd: jobs/content-planning-sources.md\n`
        : `${text}  - type: ${type}\n    agentsMd: jobs/source-scoring.md\n`);
    const instructions = type === "source_ingestion" ? "workspace/jobs/content-planning-sources.md" : "workspace/jobs/source-scoring.md";
    const claw = edit(files, "CLAW.md", (text) =>
      text.replace("  files:\n", `  files:\n    - source: ${instructions}\n      path: ${instructions.replace("workspace/", "")}\n`));
    await expect(install(withFile(claw, instructions, "# Job\n"))).rejects.toThrow(new RegExp(`"${type}" is reserved to the @opengroow scope`));
  });

  it("still refuses category system outside the @opengroow scope", async () => {
    await expect(install(strategyWith((text) => text.replace("category: marketing", "category: system")))).rejects.toThrow(
      /only the @opengroow scope may declare category "system"/,
    );
  });
});

describe("a third-party Strategy Agent chosen for the Project", () => {
  const owner = () => t.withIdentity(OWNER);
  const jobOf = async (templateId: string, type: string) =>
    (await t.run((ctx) => ctx.db.query("jobs").collect())).find((job) => job.templateId === templateId && job.type === type)!;

  async function activate(templateId: string) {
    vi.setSystemTime(Date.now() + 1000);
    await t.mutation(internal.project_agents.upsert, { instanceId: PROJECT, templateId, status: "active", workspaceKey: `ws-${templateId}`, openclawAgentName: templateId });
  }

  /** The Run a due Job started, marked running as dispatch would. */
  async function runningRunOf(jobId: Id<"jobs">) {
    const runId = ((await t.run((ctx) => ctx.db.get(jobId)))!.runtime as { inFlightRunId: Id<"runs"> }).inFlightRunId;
    await t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
    return runId;
  }

  it("completes a Strategic Review and a Content Plan", async () => {
    for (const files of [strategy(INCUMBENT), strategy(), producer()]) await install(files);
    for (const templateId of [INCUMBENT, THIRD_PARTY, PRODUCER]) await activate(templateId);
    await t.run((ctx) => ctx.db.insert("publishers", {
      instanceId: PROJECT, adapter: "example", url: "https://publisher.example.com", updatedAt: NOW, targets: [{ target: "blog:example" }],
    } as never));

    const jobs = { review: await jobOf(THIRD_PARTY, "strategic_review"), planning: await jobOf(THIRD_PARTY, "content_planning") };
    expect([jobs.review.state, jobs.planning.state]).toEqual(["paused", "paused"]);
    for (const job of Object.values(jobs)) {
      await owner().mutation(api.marketing_loop.chooseJob, { jobId: job._id });
      await owner().mutation(api.jobs.resume, { jobId: job._id });
    }

    vi.setSystemTime((await t.run((ctx) => ctx.db.get(jobs.review._id)))!.nextRunAt!);
    await t.mutation(internal.strategic_review_jobs.tick, {});
    await t.mutation(internal.runs.markCompleted, {
      runId: await runningRunOf(jobs.review._id), result: SUCCESS,
      strategicReviewEnvelope: { report: "Report", consolidatedMemory: "Memory", references: {} },
    });
    expect(await t.run((ctx) => ctx.db.query("strategicReviews").collect())).toEqual([expect.objectContaining({ consolidatedMemory: "Memory" })]);

    await owner().mutation(api.content_planning_jobs.setConfig, {
      jobId: jobs.planning._id, planningDays: 7, productionTargets: [{ contentType: "image", quantity: 1, publishTargets: ["blog:example"] }],
    });
    await owner().mutation(api.jobs.runNow, { jobId: jobs.planning._id });
    await t.mutation(internal.content_planning_jobs.tick, {});
    const runId = await runningRunOf(jobs.planning._id);
    const plannedAt = (await t.run((ctx) => ctx.db.get(runId)))!.contentPlanning!.periodStart;
    const recipeId = (await t.run((ctx) => ctx.db.query("productionRecipes").collect()))[0]!._id;
    await t.mutation(internal.runs.markCompleted, {
      runId, result: SUCCESS,
      contentPlanEnvelope: { rationale: "The plan", items: [{ missionType: "create_article", recipeId, title: "A title", brief: "A brief", plannedAt, intent: "explore", rationale: "Why" }] },
    });
    expect(await t.run((ctx) => ctx.db.query("contentPlans").collect())).toEqual([expect.objectContaining({ runId, status: "draft" })]);
    expect(await t.run((ctx) => ctx.db.query("plannedContents").collect())).toEqual([
      expect.objectContaining({ title: "A title", contentType: "image", publishTargets: ["blog:example"] }),
    ]);
  });
});
