import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Doc, Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { insertCustomRecipe, insertStartingRecipe } from "./helpers/starting_recipe.helpers";
import { fixtureTemplate, installTemplateRegistry, loadFixtureTemplate, recipeAgentTemplate, repoPackageTemplate } from "./helpers/template_registry.helpers";
import { RECIPE_AGENT_TEMPLATE_ID } from "../recipe_agent";
import { SOURCE_TEMPLATE_ID } from "../source_agent";
import { latestCompletedSuggestion } from "../family_suggestion";
import { queuePlanningClaim } from "./helpers/planning_request.helpers";

// ADR-103 (ticket #387): suggestFamilies, the batch it pins, the Agent it picks (the Source Agent) and the per-Agent
// exclusion on that Agent's Runs.

const modules = {
  "../strategic_cycles.ts": () => import("../strategic_cycles.js"),
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../instances.ts": () => import("../instances.js"),
  "../jobs.ts": () => import("../jobs.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../runs.ts": () => import("../runs.js"),
  "../recipe_generation.ts": () => import("../recipe_generation.js"),
  "../family_suggestion.ts": () => import("../family_suggestion.js"),
  "../content_planning_jobs.ts": () => import("../content_planning_jobs.js"),
  "../strategic_review_jobs.ts": () => import("../strategic_review_jobs.js"),
  "../source_jobs.ts": () => import("../source_jobs.js"),
  "../commands_node.ts": () => import("../commands_node.js"),
};

const INSTANCE = "instance-fs";
const OTHER_INSTANCE = "instance-fs-other";
const TEMPLATE = "strategy-capable";
const SOURCE = SOURCE_TEMPLATE_ID;
const NOW = Date.UTC(2030, 2, 4, 10, 0, 0);
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|owner-fs", subject: "owner-fs" };
const STRANGER = { name: "Other", email: "other@example.com", tokenIdentifier: "test|stranger-fs", subject: "stranger-fs" };

const NEEDED_TOOLS = ["get_brand_core", "list_generation_sources", "get_source", "list_production_recipes", "get_production_recipe", "list_mission_types"];

function agentTemplate(id: string, tools: string[]) {
  const base = loadFixtureTemplate(TEMPLATE);
  return {
    ...base,
    manifest: {
      ...base.manifest,
      id,
      mcpServers: [{ name: "opengroow", transport: "streamable-http", url: "", internal: { tools } }],
      missionTypes: [{ type: "make_post", label: "Post", agentsMd: "a.md", kind: "creative" }],
    },
  } as unknown as ReturnType<typeof loadFixtureTemplate>;
}

/** The Source Agent's Template as the source@1.6.0 release declares it: the two Source tools of a Family Suggestion. */
const sourceAgent = () => repoPackageTemplate("source");

type T = ReturnType<typeof convexTest>;
let t: T;
let restoreRegistry: () => void;
let familyId: Id<"creativeFamilies">;

const owner = () => t.withIdentity(OWNER);

/** Starts a Recipe Generation adapting a Custom Recipe (ADR-104). */
async function adaptARecipe() {
  const adaptFromRecipeId = await t.run((ctx) => insertCustomRecipe(ctx, INSTANCE, { templateId: TEMPLATE, missionType: "make_post" }));
  return await owner().mutation(api.recipe_generation.generateRecipe, { instanceId: INSTANCE, idea: "An idea", adaptFromRecipeId });
}

async function setup(templates = [sourceAgent(), agentTemplate(TEMPLATE, NEEDED_TOOLS), recipeAgentTemplate()]) {
  restoreRegistry = installTemplateRegistry([INSTANCE, OTHER_INSTANCE], templates);
  t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    for (const [id, user] of [[INSTANCE, OWNER.subject], [OTHER_INSTANCE, STRANGER.subject]] as const) {
      await insertInstance(ctx, {
        jobId: `provisioning-${id}`, status: "running", runtimeStatus: "linked", runtimeReady: true,
        createdAt: new Date(NOW).toISOString(), openclawId: id, updatedAt: new Date(NOW).toISOString(), userId: user,
      });
    }
  });
  for (const template of templates) {
    await t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId: template.manifest.id, status: "active", workspaceKey: `ws-${template.manifest.id}`, openclawAgentName: template.manifest.id });
  }
  familyId = await t.run((ctx) => ctx.db.insert("creativeFamilies", { instanceId: INSTANCE, slug: "example-family", name: "Example family", description: "A mechanic" }));
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await setup();
});
afterEach(() => {
  vi.useRealTimers();
  restoreRegistry();
});

type SourceOptions = { family?: Id<"creativeFamilies">; status?: string; excluded?: boolean; instanceId?: string; ownerId?: string; createdAt?: number; reviewedAt?: number };
const addSource = (o: SourceOptions = {}) =>
  t.run((ctx) =>
    ctx.db.insert("sources", {
      instanceId: o.instanceId ?? INSTANCE, ownerId: o.ownerId ?? OWNER.subject, templateId: "example/source", sourceId: "post", label: "Example source", family: "fam",
      status: (o.status ?? "ready") as never, marketing: { summary: "about" }, analysis: {}, origin: "https://example.com/p", capturedAt: o.createdAt ?? NOW, createdAt: o.createdAt ?? NOW,
      ...(o.family ? { creativeFamilyId: o.family } : {}), ...(o.excluded ? { excluded: true } : {}),
      ...(o.reviewedAt !== undefined ? { lastClassificationReviewedAt: o.reviewedAt } : {}),
    } as never),
  );
const addSources = async (count: number, o: SourceOptions = {}) => {
  const ids: Id<"sources">[] = [];
  for (let i = 0; i < count; i++) ids.push(await addSource({ ...o, createdAt: (o.createdAt ?? NOW - 100_000) + i }));
  return ids;
};

const suggest = (args: { sources?: Id<"sources">[]; as?: ReturnType<typeof owner> } = {}) =>
  (args.as ?? owner()).mutation(api.family_suggestion.suggestFamilies, { instanceId: INSTANCE, ...(args.sources ? { sourceIds: args.sources } : {}) });
const runs = () => t.run((ctx) => ctx.db.query("runs").collect());
const getRun = (id: Id<"runs">) => t.run((ctx) => ctx.db.get(id));
const pinOf = (run: Doc<"runs"> | null) => (run && "familySuggestion" in run ? run.familySuggestion : undefined);
const running = (runId: Id<"runs">) => t.run((ctx) => ctx.db.patch(runId, { status: "running" }));

describe("suggestFamilies: the default batch", () => {
  it("creates a pending Standalone Run on the Source Agent, pinned on the batch, its first try", async () => {
    const [a, b] = await addSources(2);
    const out = await suggest();
    expect(out).toEqual({ runId: expect.any(String), sourceCount: 2, leftOut: 0 });
    const run = await getRun(out.runId);
    expect(run).toMatchObject({ status: "pending", templateId: SOURCE, agentName: SOURCE, sessionKey: `mega-run-${out.runId}`, ownerId: OWNER.subject });
    expect(pinOf(run)).toEqual({ sourceIds: [b, a], tryCount: 1, generationId: out.runId });
    expect(run).not.toHaveProperty("recipeGeneration");
  });

  it("takes never-reviewed Sources newest first, then the ones reviewed longest ago", async () => {
    const oldNever = await addSource({ createdAt: NOW - 3000 });
    const newNever = await addSource({ createdAt: NOW - 1000 });
    const reviewedLately = await addSource({ createdAt: NOW - 5000, reviewedAt: NOW - 10 });
    const reviewedLongAgo = await addSource({ createdAt: NOW - 100, reviewedAt: NOW - 9000 });
    const { runId } = await suggest();
    expect(pinOf(await getRun(runId))!.sourceIds).toEqual([newNever, oldNever, reviewedLongAgo, reviewedLately]);
  });

  it("keeps only unclassified, ready, non-excluded Sources of the Project", async () => {
    const keep = await addSource();
    await addSource({ family: familyId });
    await addSource({ status: "processing" });
    await addSource({ excluded: true });
    await addSource({ ownerId: STRANGER.subject, instanceId: OTHER_INSTANCE });
    const { runId, sourceCount } = await suggest();
    expect(sourceCount).toBe(1);
    expect(pinOf(await getRun(runId))!.sourceIds).toEqual([keep]);
  });

  it("stops at 50 Sources, never-reviewed ones first", async () => {
    const reviewed = await addSources(5, { reviewedAt: NOW - 50_000 });
    const never = await addSources(52);
    const { runId, sourceCount } = await suggest();
    const pinned = pinOf(await getRun(runId))!.sourceIds;
    expect(sourceCount).toBe(50);
    expect(pinned).toEqual([...never].reverse().slice(0, 50));
    expect(pinned).not.toContain(reviewed[0]);
  });

  it("pages past many ineligible unclassified Sources to fill the batch", async () => {
    await t.run(async (ctx) => {
      for (let i = 0; i < 1100; i++) {
        await ctx.db.insert("sources", {
          instanceId: INSTANCE, ownerId: OWNER.subject, templateId: "example/source", sourceId: "post", label: "Excluded", family: "fam",
          status: "ready", marketing: { summary: "about" }, analysis: {}, origin: "https://example.com/p", capturedAt: NOW - i, createdAt: NOW - i, excluded: true,
        } as never);
      }
    });
    const older = await addSources(2, { createdAt: NOW - 500_000 });
    const { runId, sourceCount } = await suggest();
    expect(sourceCount).toBe(2);
    expect(pinOf(await getRun(runId))!.sourceIds).toEqual([...older].reverse());
  });

  it("refuses an empty batch and creates no Run", async () => {
    await addSource({ family: familyId });
    await addSource({ status: "processing" });
    await expect(suggest()).rejects.toThrow(/No unclassified Source is ready/);
    expect(await runs()).toEqual([]);
  });

  it("refuses a user who does not own the Project", async () => {
    await addSource();
    await expect(suggest({ as: t.withIdentity(STRANGER) })).rejects.toThrow(/Forbidden/);
    expect(await runs()).toEqual([]);
  });
});

describe("suggestFamilies: a selection", () => {
  it("refuses more than 50 selected Sources with their count, before leaving any out", async () => {
    const eligible = await addSources(40);
    const classified = await addSources(11, { family: familyId });
    await expect(suggest({ sources: [...eligible, ...classified] })).rejects.toThrow(/51 Sources are selected.*at most 50/);
    expect(await runs()).toEqual([]);
  });

  it("counts a selection's length before removing its duplicates", async () => {
    const selected = await addSources(26);
    await expect(suggest({ sources: [...selected, ...selected] })).rejects.toMatchObject({ data: { code: "too_many_sources", selected: 52, max: 50 } });
    expect(await runs()).toEqual([]);
  });

  it("keeps only the eligible selected Sources, in the selection's order, and counts the ones left out", async () => {
    const [a, b] = await addSources(2);
    const classified = await addSource({ family: familyId });
    const processing = await addSource({ status: "processing" });
    const excluded = await addSource({ excluded: true });
    const out = await suggest({ sources: [b, classified, processing, a, excluded, b] });
    expect(out).toMatchObject({ sourceCount: 2, leftOut: 3 });
    expect(pinOf(await getRun(out.runId))!.sourceIds).toEqual([b, a]);
  });

  it("refuses a selection with nothing eligible", async () => {
    const classified = await addSource({ family: familyId });
    await expect(suggest({ sources: [classified] })).rejects.toThrow(/No unclassified Source is ready/);
  });

  it("refuses a Source of another Project", async () => {
    const foreign = await addSource({ instanceId: OTHER_INSTANCE, ownerId: STRANGER.subject });
    await expect(suggest({ sources: [foreign] })).rejects.toMatchObject({ data: { code: "not_project_source", message: expect.stringMatching(/not a Source of this Project/) } });
  });
});

describe("suggestFamilies: the Agent", () => {
  it("chooses the Source Agent, not the Strategy Agent", async () => {
    await addSource();
    const { runId } = await suggest();
    expect(await getRun(runId)).toMatchObject({ templateId: SOURCE });
  });

  it("does not choose the Strategy Agent when the Project has no Source Agent", async () => {
    restoreRegistry();
    await setup([agentTemplate(TEMPLATE, NEEDED_TOOLS)]);
    await addSource();
    await expect(suggest()).rejects.toMatchObject({ data: { code: "no_source_agent", message: expect.stringMatching(/No active Source Agent/) } });
    expect(await runs()).toEqual([]);
  });

  it("refuses clearly a Source Agent whose Template release lacks the Family Suggestion tools", async () => {
    restoreRegistry();
    await setup([fixtureTemplate(SOURCE), agentTemplate(TEMPLATE, NEEDED_TOOLS)]);
    await addSource();
    await expect(suggest()).rejects.toMatchObject({
      data: { code: "source_agent_outdated", message: expect.stringMatching(/list_generation_sources and get_source.*source@1\.6\.0/) },
    });
    expect(await runs()).toEqual([]);
  });

  it("refuses a Source Agent that is not active", async () => {
    await t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId: SOURCE, status: "inactive", workspaceKey: `ws-${SOURCE}`, openclawAgentName: SOURCE });
    await addSource();
    await expect(suggest()).rejects.toMatchObject({ data: { code: "no_source_agent" } });
  });
});

describe("the per-Agent lock", () => {
  it.each(["pending", "dispatching", "running", "awaiting_job"] as const)("refuses with Agent busy while a Run of the Source Agent is %s", async (status) => {
    await addSource();
    await t.run(async (ctx) => {
      const missionId = await ctx.db.insert("missions", { ownerId: OWNER.subject, instanceId: INSTANCE, templateId: SOURCE, type: "make_post", payload: {}, status: "doing", createdAt: NOW, updatedAt: NOW });
      await ctx.db.insert("runs", { ownerId: OWNER.subject, instanceId: INSTANCE, templateId: SOURCE, agentName: SOURCE, sessionKey: "s", status, createdAt: NOW, updatedAt: NOW, missionId });
    });
    await expect(suggest()).rejects.toThrow(/Agent busy/);
    expect(await runs()).toHaveLength(1);
  });

  it("starts a Family Suggestion while the Recipe Agent runs a Recipe Generation", async () => {
    await addSource();
    await adaptARecipe();
    const { runId } = await suggest();
    expect(await getRun(runId)).toMatchObject({ templateId: SOURCE, status: "pending" });
  });

  it("a Family Suggestion in flight does not block a Recipe Generation", async () => {
    await addSource();
    await suggest();
    const { runId } = await adaptARecipe();
    expect(await getRun(runId)).toMatchObject({ templateId: RECIPE_AGENT_TEMPLATE_ID, status: "pending" });
  });

  it("starts only one of two clashing starts", async () => {
    await addSource();
    const outcomes = await Promise.allSettled([suggest(), suggest()]);
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    expect(await runs()).toHaveLength(1);
  });

  describe("the Strategy Agent's Jobs while a Family Suggestion is in flight", () => {
    const job = async (type: string) => (await t.run((ctx) => ctx.db.query("jobs").collect())).find((j) => j.type === type && j.templateId === TEMPLATE)!;
    const reload = (id: Id<"jobs">) => t.run((ctx) => ctx.db.get(id));
    const tick = (type: string) => t.mutation(type === "strategic_review" ? internal.strategic_review_jobs.tick : internal.content_planning_jobs.tick, {});

    it.each(["strategic_review", "content_planning"])("%s: a Run Now starts, not postponed by the Source Agent's suggestion", async (type) => {
      const jobId = (await job(type))._id;
      await t.run((ctx) => ctx.db.patch(jobId, { nextRunAt: NOW - 1000 }));
      if (type === "content_planning") await queuePlanningClaim(t, INSTANCE);
      else await owner().mutation(api.jobs.runNow, { jobId });
      await addSource();
      const { runId } = await suggest();
      await running(runId);

      const before = await reload(jobId);
      await tick(type);
      expect(await reload(jobId)).not.toEqual(before);
      expect((await reload(jobId))!.runNowAt).toBeUndefined();
    });
  });
});

const SUCCESS = { status: "success" as const, summary: "Family Suggestion result received" };
const complete = (runId: Id<"runs">, envelope: unknown) => t.mutation(internal.runs.markCompleted, { runId, result: SUCCESS, classificationProposalEnvelope: envelope });
const NO_SUGGESTION = { kind: "no_suggestion" };

describe("settling a Family Suggestion Run", () => {
  const started = async () => {
    await addSource();
    const { runId } = await suggest();
    await running(runId);
    return runId;
  };
  const deletes = async () =>
    (await t.run((ctx) => ctx.db.query("commands").collect()))
      .filter((c) => c.type === "runtime.workspace.file.delete_batch")
      .map((c) => c.payload as { workspaceKey: string; filePaths: string[] });
  const filesOf = (...ids: Id<"runs">[]) => ids.flatMap((id) => [`standalone/${id}/run.md`, `standalone/${id}/outputs/${id}.json`]);

  it("stores the result as the Run's Classification Proposal, completes it and deletes its files", async () => {
    const runId = await started();
    await complete(runId, NO_SUGGESTION);
    expect(await getRun(runId)).toMatchObject({ status: "completed", classificationProposal: NO_SUGGESTION });
    expect(await getRun(runId)).not.toHaveProperty("recipeProposal");
    expect((await deletes()).map((d) => d.filePaths)).toEqual([filesOf(runId)]);
  });

  it("retries a refused result with its reasons, keeping the batch, the link and the lock", async () => {
    const first = await started();
    await complete(first, undefined);
    expect(await getRun(first)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("no Family Suggestion result") });
    const retry = (await runs()).find((r) => r.status === "pending")!;
    expect(pinOf(retry)).toEqual({ ...pinOf(await getRun(first)), tryCount: 2, generationId: first, feedback: expect.stringContaining("no Family Suggestion result") });
    expect(retry).toMatchObject({ resumedFromRunId: first, sessionKey: `mega-run-${retry._id}` });
    expect(await deletes()).toEqual([]);
    await expect(suggest()).rejects.toThrow(/Agent busy/);
  });

  it("retries an unreadable result file, and ends failed after the last try", async () => {
    let current = await started();
    for (let attempt = 1; attempt <= 3; attempt++) {
      await t.mutation(internal.runs.markFailed, { runId: current, code: "file_invalid", message: "Unexpected token", retryWithFeedback: true });
      const next = (await runs()).find((r) => r.status === "pending");
      if (attempt === 3) {
        expect(next).toBeUndefined();
        break;
      }
      expect(pinOf(next!)).toMatchObject({ tryCount: attempt + 1, feedback: "Unexpected token" });
      current = next!._id;
      await running(current);
    }
    expect((await deletes())).toHaveLength(1);
    await expect(suggest()).resolves.toBeDefined();
  });

  it("does not retry a technical failure or a cancelled Run", async () => {
    const failed = await started();
    await t.mutation(internal.runs.markFailed, { runId: failed, code: "dispatch_failed", message: "model unavailable" });
    expect((await runs()).filter((r) => r.status === "pending")).toEqual([]);
    const { runId: cancelled } = await suggest();
    await running(cancelled);
    await t.mutation(internal.runs.markCancelled, { runId: cancelled });
    expect((await runs()).filter((r) => r.status === "pending")).toEqual([]);
    expect((await deletes()).map((d) => d.filePaths)).toEqual([filesOf(failed), filesOf(cancelled)]);
  });

  it("ignores a completion repeated for a Run already settled", async () => {
    const runId = await started();
    await complete(runId, NO_SUGGESTION);
    await expect(complete(runId, { kind: "other" })).resolves.toEqual({ applied: false });
    expect(await getRun(runId)).toMatchObject({ classificationProposal: NO_SUGGESTION });
  });
});

describe("validating the Classification Proposal (#388)", () => {
  const startedOn = async (count: number) => {
    const sources = await addSources(count);
    const { runId } = await suggest();
    await running(runId);
    return { runId, sources };
  };
  const pending = async () => (await runs()).find((r) => r.status === "pending");
  const latestSuggestion = () => t.run((ctx) => latestCompletedSuggestion(ctx, INSTANCE));
  const refusedWith = async (runId: Id<"runs">, envelope: unknown, reason: RegExp) => {
    await complete(runId, envelope);
    expect(await getRun(runId)).toMatchObject({ status: "failed", errorMessage: expect.stringMatching(reason) });
    expect(await getRun(runId)).not.toHaveProperty("classificationProposal");
    const retry = await pending();
    expect(pinOf(retry!)?.feedback).toMatch(reason);
    return retry!;
  };

  it("stores a valid proposal in its shape, a Source left unproposed", async () => {
    const { runId, sources: [a, b, c] } = await startedOn(4);
    await complete(runId, {
      kind: "proposal",
      assignments: [{ sourceId: a, familyId }],
      newFamilies: [{ name: "  Split   screen reveal ", description: " Two halves, one twist. ", sourceIds: [b, c] }],
      rationale: "Two mechanics",
    });
    const run = await getRun(runId);
    expect(run).toMatchObject({ status: "completed" });
    expect((run as { classificationProposal?: unknown }).classificationProposal).toEqual({
      kind: "proposal",
      assignments: [{ sourceId: a, familyId }],
      newFamilies: [{ name: "Split screen reveal", description: "Two halves, one twist.", sourceIds: [b, c] }],
      rationale: "Two mechanics",
    });
  });

  it("refuses a Source outside the batch, in an assignment or a new family", async () => {
    const { runId, sources: [a, b] } = await startedOn(2);
    const outside = await addSource();
    const retry = await refusedWith(runId, {
      kind: "proposal",
      assignments: [{ sourceId: outside, familyId }],
      newFamilies: [{ name: "Split screen", description: "Two halves", sourceIds: [a, b, "not-an-id"] }],
    }, new RegExp(`Source ${outside} is not in the batch`));
    expect(pinOf(retry)?.feedback).toMatch(/Source not-an-id is not in the batch/);
  });

  it("refuses a Source cited twice, across assignments and new families", async () => {
    const { runId, sources: [a, b, c] } = await startedOn(3);
    const retry = await refusedWith(runId, {
      kind: "proposal",
      assignments: [{ sourceId: a, familyId }, { sourceId: c, familyId }, { sourceId: c, familyId }],
      newFamilies: [{ name: "Split screen", description: "Two halves", sourceIds: [a, b] }],
    }, new RegExp(`Source ${a} is cited more than once`));
    expect(pinOf(retry)?.feedback).toMatch(new RegExp(`Source ${c} is cited more than once`));
    expect(pinOf(retry)?.feedback).not.toMatch(new RegExp(`Source ${b} is cited`));
  });

  it("refuses a family that is not active: archived since the start, another Project's, or unknown", async () => {
    const { runId, sources: [a, b, c] } = await startedOn(3);
    const archived = await t.run((ctx) => ctx.db.insert("creativeFamilies", { instanceId: INSTANCE, slug: "retired", name: "Retired", description: "Old" }));
    const foreign = await t.run((ctx) => ctx.db.insert("creativeFamilies", { instanceId: OTHER_INSTANCE, slug: "foreign", name: "Foreign", description: "Theirs" }));
    await t.run((ctx) => ctx.db.patch(archived, { status: "archived" }));
    const retry = await refusedWith(runId, {
      kind: "proposal",
      assignments: [{ sourceId: a, familyId: archived }, { sourceId: b, familyId: foreign }, { sourceId: c, familyId: "unknown-family" }],
    }, new RegExp(`Family ${archived} is not an active family`));
    expect(pinOf(retry)?.feedback).toMatch(new RegExp(`Family ${foreign} is not an active family`));
    expect(pinOf(retry)?.feedback).toMatch(/Family unknown-family is not an active family/);
  });

  it("refuses a new family with fewer than two distinct Sources", async () => {
    const { runId, sources: [a, b] } = await startedOn(2);
    const retry = await refusedWith(runId, {
      kind: "proposal",
      newFamilies: [
        { name: "Lonely mechanic", description: "Seen once", sourceIds: [a] },
        { name: "Echo mechanic", description: "Seen once, cited twice", sourceIds: [b, b] },
      ],
    }, /New family "Lonely mechanic" has 1 Source/);
    expect(pinOf(retry)?.feedback).toMatch(/New family "Echo mechanic" has 1 Source/);
  });

  it("refuses a new family whose slug matches an active family or another new family of the proposal", async () => {
    const { runId, sources } = await startedOn(8);
    await t.run((ctx) => ctx.db.insert("creativeFamilies", { instanceId: INSTANCE, slug: "first-name", name: "Later name", description: "Renamed" }));
    const pair = (i: number) => [sources[2 * i], sources[2 * i + 1]];
    const retry = await refusedWith(runId, {
      kind: "proposal",
      newFamilies: [
        { name: "Example Family!", description: "Same slug as an active family", sourceIds: pair(0) },
        { name: "First name", description: "Same slug as a renamed active family", sourceIds: pair(1) },
        { name: "Split screen", description: "One", sourceIds: pair(2) },
        { name: "split-screen", description: "The same, spelled otherwise", sourceIds: pair(3) },
      ],
    }, /New family "Example Family!" has the slug "example-family" of the active family "Example family"/);
    const feedback = pinOf(retry)!.feedback!;
    expect(feedback).toMatch(/New family "First name" has the slug "first-name" of the active family "Later name"/);
    expect(feedback).toMatch(/New family "split-screen" has the slug "split-screen" of another new family/);
    expect(feedback).not.toMatch(/New family "Split screen" has/);
  });

  it("refuses a new family named like an archived family, naming it, and a name without letters or digits", async () => {
    const { runId, sources: [a, b, c, d] } = await startedOn(4);
    await t.run((ctx) => ctx.db.insert("creativeFamilies", { instanceId: INSTANCE, slug: "retired-mechanic", name: "Old retired", description: "Old", status: "archived" }));
    const retry = await refusedWith(runId, {
      kind: "proposal",
      newFamilies: [
        { name: "Retired mechanic", description: "Back again", sourceIds: [a, b] },
        { name: " !!! ", description: "No slug", sourceIds: [c, d] },
      ],
    }, /New family "!!!" needs a name with letters or digits/);
    expect(pinOf(retry)!.feedback).toMatch(/New family "Retired mechanic" has the slug "retired-mechanic" of the archived family "Old retired"/);
  });

  it("names the active family a new family's slug clashes with", async () => {
    const { runId, sources: [a, b] } = await startedOn(2);
    await refusedWith(runId, { kind: "proposal", newFamilies: [{ name: "Example Family", description: "Same", sourceIds: [a, b] }] },
      new RegExp(`of the active family "Example family" \\(${familyId}\\)`));
  });

  it("accepts an active family cited past the families listed at once, and checks a slug against every family", async () => {
    const { runId, sources: [a, b, c] } = await startedOn(3);
    const late = await t.run(async (ctx) => {
      for (let i = 0; i < 210; i++) await ctx.db.insert("creativeFamilies", { instanceId: INSTANCE, slug: `family-${i}`, name: `Family ${i}`, description: "Filler" });
      return await ctx.db.insert("creativeFamilies", { instanceId: INSTANCE, slug: "late-family", name: "Late family", description: "Created last" });
    });
    await complete(runId, { kind: "proposal", assignments: [{ sourceId: a, familyId: late }], newFamilies: [{ name: "Family 205", description: "Taken", sourceIds: [b, c] }] });
    const retry = await pending();
    expect(pinOf(retry!)!.feedback).not.toMatch(/not an active family/);
    expect(pinOf(retry!)!.feedback).toMatch(/New family "Family 205" has the slug "family-205" of the active family "Family 205"/);
  });

  it("accepts no suggestion, with its rationale", async () => {
    const { runId } = await startedOn(2);
    await complete(runId, { kind: "no_suggestion", rationale: " Nothing repeats. ", assignments: [{ sourceId: "ignored" }] });
    expect(await getRun(runId)).toMatchObject({ status: "completed", classificationProposal: { kind: "no_suggestion", rationale: "Nothing repeats." } });
    expect(await pending()).toBeUndefined();
  });

  it("refuses a result of an unknown kind or with malformed items", async () => {
    const { runId, sources: [a] } = await startedOn(2);
    const retry = await refusedWith(runId, { kind: "maybe" }, /"kind" must be "proposal" or "no_suggestion"/);
    await running(retry._id);
    const last = await refusedWith(retry._id, { kind: "proposal", assignments: [{ sourceId: a }], newFamilies: [{ name: "No sources", description: "x" }] }, /Assignment 1 must be/);
    expect(pinOf(last)!.feedback).toMatch(/New family 1 must be/);
  });

  it("retries a refused proposal with feedback naming each problem, and ends failed after the last try", async () => {
    const { runId, sources: [a] } = await startedOn(2);
    const outside = await addSource();
    const bad = { kind: "proposal", assignments: [{ sourceId: outside, familyId }], newFamilies: [{ name: "Lonely", description: "Once", sourceIds: [a] }] };
    let current = runId;
    for (let tryCount = 1; tryCount <= 3; tryCount++) {
      await complete(current, bad);
      expect(await getRun(current)).toMatchObject({ status: "failed", errorMessage: expect.stringMatching(/^invalid_result: .*not in the batch.*has 1 Source/) });
      const next = await pending();
      if (tryCount === 3) {
        expect(next).toBeUndefined();
        break;
      }
      const feedback = pinOf(next!)!.feedback!.split("\n");
      expect(pinOf(next!)).toMatchObject({ tryCount: tryCount + 1, generationId: runId });
      expect(feedback).toEqual([expect.stringContaining(`Source ${outside} is not in the batch`), expect.stringContaining('New family "Lonely" has 1 Source')]);
      current = next!._id;
      await running(current);
    }
    expect(await latestSuggestion()).toBeNull();
    await expect(suggest()).resolves.toBeDefined();
  });

  it("holds the Source Agent's lock between two tries of a refused proposal", async () => {
    const { runId, sources: [a] } = await startedOn(2);
    await refusedWith(runId, { kind: "proposal", newFamilies: [{ name: "Lonely", description: "Once", sourceIds: [a] }] }, /has 1 Source/);
    await expect(suggest()).rejects.toThrow(/Agent busy/);
    expect((await runs()).filter((r) => r.status === "pending")).toHaveLength(1);
  });
});

describe("the Instance's latest completed Family Suggestion", () => {
  const latest = () => t.run((ctx) => latestCompletedSuggestion(ctx, INSTANCE));

  it("is the last one to complete, whatever its try; a newer one running or failed leaves it in place", async () => {
    expect(await latest()).toBeNull();
    await addSources(2);
    const { runId: first } = await suggest();
    await running(first);
    await complete(first, NO_SUGGESTION);
    vi.setSystemTime(NOW + 1000);

    const { runId: second } = await suggest();
    await running(second);
    await complete(second, undefined);
    expect((await latest())?._id).toBe(first);
    const retry = (await runs()).find((r) => r.status === "pending")!._id;
    await running(retry);
    expect((await latest())?._id).toBe(first);
    await t.mutation(internal.runs.markFailed, { runId: retry, code: "dispatch_failed", message: "down" });
    expect((await latest())?._id).toBe(first);

    vi.setSystemTime(NOW + 2000);
    const { runId: third } = await suggest();
    await running(third);
    await complete(third, undefined);
    const thirdRetry = (await runs()).find((r) => r.status === "pending")!._id;
    await running(thirdRetry);
    await complete(thirdRetry, NO_SUGGESTION);
    expect((await latest())?._id).toBe(thirdRetry);
  });

  it("ignores another Instance's suggestions and Recipe Generations", async () => {
    await t.run((ctx) => ctx.db.insert("runs", { ownerId: STRANGER.subject, instanceId: OTHER_INSTANCE, templateId: TEMPLATE, agentName: "a", sessionKey: "s", status: "completed", completedAt: NOW, createdAt: NOW, updatedAt: NOW, familySuggestion: { sourceIds: [], tryCount: 1 } }));
    await t.run(async (ctx) => ctx.db.insert("runs", { ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, agentName: "a", sessionKey: "s", status: "completed", completedAt: NOW, createdAt: NOW, updatedAt: NOW, recipeGeneration: { sourceIds: [], tryCount: 1, startingRecipe: await insertStartingRecipe(ctx, INSTANCE, { templateId: TEMPLATE }) } }));
    expect(await latest()).toBeNull();
  });
});

describe("run.md", () => {
  const runFile = async (runId: Id<"runs">) => (await t.query(internal.family_suggestion.loadDispatchInputs, { runId }))!.runFile;

  it("holds the classification rules and the active families only, with their id, name and description", async () => {
    const archived = await t.run((ctx) => ctx.db.insert("creativeFamilies", { instanceId: INSTANCE, slug: "retired-mechanic", name: "Retired mechanic", description: "No longer used", status: "archived" }));
    await t.run((ctx) => ctx.db.insert("creativeFamilies", { instanceId: OTHER_INSTANCE, slug: "foreign", name: "Foreign family", description: "Another Project" }));
    await addSources(3);
    const { runId } = await suggest();
    const text = await runFile(runId);
    expect(text).toContain("3 unclassified Sources");
    expect(text).toMatch(/repeatable content structure, narrative device, visual composition or presentation technique/);
    expect(text).toMatch(/Never classify by the subject, the emotion or the platform/);
    expect(text).toMatch(/every content type/);
    expect(text).toMatch(/Prefer existing families/);
    expect(text).toMatch(/At least two Sources per new family/);
    expect(text).toMatch(/unproposed Source is fine/);
    expect(text).toMatch(/"No suggestion" is a valid outcome/);
    expect(text).toContain('"assignments"');
    expect(text).toContain('"newFamilies"');
    expect(text).toContain(`id: ${familyId}`);
    expect(text).toContain("name: Example family");
    expect(text).toContain("description: A mechanic");
    expect(text).not.toContain(archived);
    expect(text).not.toContain("Retired mechanic");
    expect(text).not.toContain("Foreign family");
  });

  it("hands the feedback of a refused result to the next try", async () => {
    await addSource();
    const { runId } = await suggest();
    await running(runId);
    await complete(runId, undefined);
    const retry = (await runs()).find((r) => r.status === "pending")!._id;
    expect(await runFile(retry)).toMatch(/Previous attempt feedback[\s\S]*- The Run returned no Family Suggestion result/);
  });

  it("is only built for a Family Suggestion Run", async () => {
    const { runId } = await adaptARecipe();
    expect(await t.query(internal.family_suggestion.loadDispatchInputs, { runId })).toBeNull();
    expect(await t.query(internal.family_suggestion.isFamilySuggestionRun, { runId })).toBe(false);
  });
});
