import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Doc, Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { installTemplateRegistry, loadFixtureTemplate } from "./helpers/template_registry.helpers";

// ADR-103 (ticket #389): applyClassification, the user's review of the waiting Classification Proposal.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../instances.ts": () => import("../instances.js"),
  "../jobs.ts": () => import("../jobs.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../runs.ts": () => import("../runs.js"),
  "../recipe_generation.ts": () => import("../recipe_generation.js"),
  "../family_suggestion.ts": () => import("../family_suggestion.js"),
  "../family_suggestion_apply.ts": () => import("../family_suggestion_apply.js"),
  "../family_suggestion_status.ts": () => import("../family_suggestion_status.js"),
  "../content_planning_jobs.ts": () => import("../content_planning_jobs.js"),
  "../strategic_review_jobs.ts": () => import("../strategic_review_jobs.js"),
  "../source_jobs.ts": () => import("../source_jobs.js"),
  "../commands_node.ts": () => import("../commands_node.js"),
};

const INSTANCE = "instance-fsa";
const OTHER_INSTANCE = "instance-fsa-other";
const TEMPLATE = "strategy-capable";
const OTHER_TEMPLATE = "sources-only";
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

type T = ReturnType<typeof convexTest>;
let t: T;
let restoreRegistry: () => void;
let familyId: Id<"creativeFamilies">;

const owner = () => t.withIdentity(OWNER);

async function setup(templates = [agentTemplate(TEMPLATE, NEEDED_TOOLS)]) {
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

const SUCCESS = { status: "success" as const, summary: "Family Suggestion result received" };
const complete = (runId: Id<"runs">, envelope: unknown) => t.mutation(internal.runs.markCompleted, { runId, result: SUCCESS, classificationProposalEnvelope: envelope });
const getSource = (id: Id<"sources">) => t.run((ctx) => ctx.db.get(id));
const families = () => t.run((ctx) => ctx.db.query("creativeFamilies").collect());
const addFamily = (o: { slug: string; name: string; status?: "active" | "archived"; instanceId?: string }) =>
  t.run((ctx) => ctx.db.insert("creativeFamilies", { instanceId: o.instanceId ?? INSTANCE, slug: o.slug, name: o.name, description: "A mechanic", ...(o.status ? { status: o.status } : {}) }));

type Review = { assignments: { sourceId: Id<"sources">; familyId: Id<"creativeFamilies"> }[]; newFamilies: { name: string; description: string; sourceIds: Id<"sources">[] }[] };
const EMPTY: Review = { assignments: [], newFamilies: [] };
const apply = (runId: Id<"runs">, review: Review, as = owner()) => as.mutation(api.family_suggestion_apply.applyClassification, { runId, review });

/** A completed Family Suggestion over `count` fresh Sources: [s0, s1] go to the existing family, the rest form "Split screen". */
async function proposed(count = 4) {
  const sources = await addSources(count);
  const { runId } = await suggest({ sources });
  await running(runId);
  const [s0, s1, ...rest] = sources;
  await complete(runId, {
    kind: "proposal",
    assignments: [{ sourceId: s0, familyId }, { sourceId: s1, familyId }],
    newFamilies: rest.length >= 2 ? [{ name: "Split screen", description: "Two takes side by side", sourceIds: rest }] : [],
  });
  return { runId, sources };
}

/** A completed Family Suggestion over `count` fresh Sources whose result is "no suggestion". */
async function noSuggestion(count = 2) {
  const sources = await addSources(count);
  const { runId } = await suggest({ sources });
  await running(runId);
  await complete(runId, { kind: "no_suggestion", rationale: "Nothing in common" });
  return { runId, sources };
}

describe("applyClassification", () => {
  it("assigns the kept Sources, creates the kept new families and returns the counts", async () => {
    const { runId, sources: [s0, s1, s2, s3] } = await proposed();
    const out = await apply(runId, {
      assignments: [{ sourceId: s0, familyId }, { sourceId: s1, familyId }],
      newFamilies: [{ name: "  Split   screen ", description: " Two takes side by side ", sourceIds: [s2, s3] }],
    });
    expect(out).toEqual({ created: 1, classified: 4, skipped: { sources: 0, families: 0 } });
    const created = (await families()).find((f) => f._id !== familyId)!;
    expect(created).toMatchObject({ instanceId: INSTANCE, slug: "split-screen", name: "Split screen", description: "Two takes side by side", status: "active" });
    expect((await getSource(s0))!.creativeFamilyId).toBe(familyId);
    expect((await getSource(s1))!.creativeFamilyId).toBe(familyId);
    expect((await getSource(s2))!.creativeFamilyId).toBe(created._id);
    expect((await getSource(s3))!.creativeFamilyId).toBe(created._id);
  });
});

const nothingWritten = async (runId: Id<"runs">, sources: Id<"sources">[], familyCount = 1) => {
  expect(await getRun(runId)).not.toHaveProperty("reviewedAt");
  for (const id of sources) {
    expect(await getSource(id)).not.toHaveProperty("creativeFamilyId");
    expect(await getSource(id)).not.toHaveProperty("lastClassificationReviewedAt");
  }
  expect(await families()).toHaveLength(familyCount);
};

describe("applyClassification: only the waiting proposal, once", () => {
  it("refuses a second apply", async () => {
    const { runId, sources: [s0] } = await proposed();
    await apply(runId, { assignments: [{ sourceId: s0, familyId }], newFamilies: [] });
    await expect(apply(runId, EMPTY)).rejects.toThrow(/already been applied/);
  });

  it("refuses a proposal replaced by a newer completed proposal, and applies the newer one", async () => {
    const { runId: old, sources } = await proposed();
    vi.setSystemTime(NOW + 1000);
    const { runId: newer, sources: [n0] } = await proposed(2);
    await expect(apply(old, { assignments: [{ sourceId: sources[0], familyId }], newFamilies: [] })).rejects.toThrow(/no longer the waiting one/);
    await nothingWritten(old, sources, 1);
    expect((await apply(newer, { assignments: [{ sourceId: n0, familyId }], newFamilies: [] })).classified).toBe(1);
  });

  it("refuses a no_suggestion replaced by a newer completed proposal", async () => {
    const { runId: none } = await noSuggestion();
    vi.setSystemTime(NOW + 1000);
    await proposed();
    await expect(apply(none, EMPTY)).rejects.toThrow(/no longer the waiting one/);
  });

  it("leaves the previous proposal applicable while a newer suggestion runs, and after it fails", async () => {
    const { runId, sources: [s0, s1] } = await proposed();
    const { runId: newer } = await suggest({ sources: await addSources(1) });
    await running(newer);
    await expect(apply(newer, EMPTY)).rejects.toThrow(/no longer the waiting one/);
    await t.mutation(internal.runs.markFailed, { runId: newer, code: "dispatch_failed", message: "model unavailable" });
    const out = await apply(runId, { assignments: [{ sourceId: s0, familyId }, { sourceId: s1, familyId }], newFamilies: [] });
    expect(out.classified).toBe(2);
  });

  it("refuses a user who does not own the Project", async () => {
    const { runId, sources } = await proposed();
    await expect(apply(runId, EMPTY, t.withIdentity(STRANGER))).rejects.toThrow(/Forbidden/);
    await nothingWritten(runId, sources);
  });
});

describe("applyClassification: a malformed review is refused as a whole", () => {
  it("refuses a Source cited twice, across an assignment and a new family or inside one family", async () => {
    const { runId, sources } = await proposed();
    const [s0, s1, s2] = sources;
    await expect(apply(runId, { assignments: [{ sourceId: s0, familyId }], newFamilies: [{ name: "Split screen", description: "d", sourceIds: [s0, s2] }] }))
      .rejects.toThrow(new RegExp(`Source ${s0} is cited more than once`));
    await expect(apply(runId, { assignments: [], newFamilies: [{ name: "Split screen", description: "d", sourceIds: [s1, s1] }] })).rejects.toThrow(/cited more than once/);
    await nothingWritten(runId, sources);
  });

  it("refuses a Source outside the proposal's batch, of this Project or another", async () => {
    const { runId, sources } = await proposed();
    const outside = await addSource();
    const foreign = await addSource({ instanceId: OTHER_INSTANCE, ownerId: STRANGER.subject });
    for (const sourceId of [outside, foreign]) {
      await expect(apply(runId, { assignments: [{ sourceId, familyId }], newFamilies: [] })).rejects.toThrow(/not in this Classification Proposal/);
    }
    await nothingWritten(runId, [...sources, outside]);
  });

  it("refuses a Source of the batch that the proposal left unproposed", async () => {
    const sources = await addSources(5);
    const { runId } = await suggest({ sources });
    await running(runId);
    const [s0, s1, s2, s3, unproposed] = sources;
    await complete(runId, { kind: "proposal", assignments: [{ sourceId: s0, familyId }, { sourceId: s1, familyId }], newFamilies: [{ name: "Split screen", description: "d", sourceIds: [s2, s3] }] });
    await expect(apply(runId, { assignments: [{ sourceId: unproposed, familyId }], newFamilies: [] })).rejects.toThrow(new RegExp(`Source ${unproposed} is not in this Classification Proposal`));
    await expect(apply(runId, { assignments: [], newFamilies: [{ name: "Split screen", description: "d", sourceIds: [s2, unproposed] }] })).rejects.toThrow(/not in this Classification Proposal/);
    await nothingWritten(runId, sources);
  });

  it("refuses a family of another Project, or one neither of the Project nor of the proposal", async () => {
    const { runId, sources } = await proposed();
    const foreign = await addFamily({ slug: "foreign", name: "Foreign", instanceId: OTHER_INSTANCE });
    const gone = await addFamily({ slug: "gone", name: "Gone" });
    await t.run((ctx) => ctx.db.delete(gone));
    for (const id of [foreign, gone]) {
      await expect(apply(runId, { assignments: [{ sourceId: sources[0], familyId: id }], newFamilies: [] })).rejects.toThrow(/not a family of this Project/);
    }
    await nothingWritten(runId, sources, 2);
  });
});

describe("applyClassification: what changed since the Run is skipped and counted", () => {
  it("skips Sources classified, excluded, no longer ready or deleted since, and classifies the rest", async () => {
    const { runId, sources } = await proposed(6);
    const [s0, s1, s2, s3, s4, s5] = sources;
    const other = await addFamily({ slug: "other", name: "Other" });
    await t.run(async (ctx) => {
      await ctx.db.patch(s0, { creativeFamilyId: other });
      await ctx.db.patch(s1, { excluded: true });
      await ctx.db.patch(s2, { status: "processing" as never });
      await ctx.db.delete(s3);
    });
    const out = await apply(runId, {
      assignments: [{ sourceId: s0, familyId }, { sourceId: s1, familyId }, { sourceId: s4, familyId }],
      newFamilies: [{ name: "Split screen", description: "d", sourceIds: [s2, s3, s5] }],
    });
    expect(out).toEqual({ created: 1, classified: 2, skipped: { sources: 4, families: 0 } });
    expect((await getSource(s0))!.creativeFamilyId).toBe(other);
    expect(await getSource(s1)).not.toHaveProperty("creativeFamilyId");
    expect(await getSource(s2)).not.toHaveProperty("creativeFamilyId");
    expect((await getSource(s4))!.creativeFamilyId).toBe(familyId);
    expect((await getSource(s5))!.creativeFamilyId).toBeDefined();
  });

  it("skips the Sources sent to a family archived since the Run", async () => {
    const { runId, sources: [s0, s1] } = await proposed();
    await t.run((ctx) => ctx.db.patch(familyId, { status: "archived" }));
    expect(await apply(runId, { assignments: [{ sourceId: s0, familyId }, { sourceId: s1, familyId }], newFamilies: [] }))
      .toEqual({ created: 0, classified: 0, skipped: { sources: 2, families: 1 } });
    expect(await getSource(s0)).not.toHaveProperty("creativeFamilyId");
  });

  it("skips the Sources sent to a proposed family deleted since the Run", async () => {
    const { runId, sources: [s0] } = await proposed();
    await t.run((ctx) => ctx.db.delete(familyId));
    expect(await apply(runId, { assignments: [{ sourceId: s0, familyId }], newFamilies: [] }))
      .toEqual({ created: 0, classified: 0, skipped: { sources: 1, families: 1 } });
  });

  it("does not create a new family when every Source it keeps was skipped", async () => {
    const { runId, sources: [, , s2, s3] } = await proposed();
    await t.run(async (ctx) => {
      await ctx.db.patch(s2, { excluded: true });
      await ctx.db.patch(s3, { excluded: true });
    });
    expect(await apply(runId, { assignments: [], newFamilies: [{ name: "Split screen", description: "d", sourceIds: [s2, s3] }] }))
      .toEqual({ created: 0, classified: 0, skipped: { sources: 2, families: 0 } });
    expect(await families()).toHaveLength(1);
  });
});

describe("applyClassification: a kept new family's name is refused on its field", () => {
  it("refuses a name whose slug matches an active family", async () => {
    const { runId, sources } = await proposed();
    await expect(apply(runId, { assignments: [], newFamilies: [{ name: "Exämple  FAMILY", description: "d", sourceIds: [sources[2]] }] }))
      .rejects.toMatchObject({ data: { code: "invalid_new_family", index: 0, field: "name", message: expect.stringContaining('"Example family" already exists') } });
    await nothingWritten(runId, sources);
  });

  it("refuses a name matching another kept new family, naming the later one", async () => {
    const { runId, sources: [s0, s1, s2, s3] } = await proposed();
    await expect(apply(runId, { assignments: [], newFamilies: [{ name: "Split screen", description: "d", sourceIds: [s0, s1] }, { name: "split-screen", description: "d", sourceIds: [s2, s3] }] }))
      .rejects.toMatchObject({ data: { index: 1, field: "name", message: expect.stringContaining("Another new family you keep") } });
  });

  it("refuses the slug or the name of an archived or renamed family, as the Library does, and never writes a second slug row", async () => {
    // Created after the Run, which would have refused a proposal taking these slugs.
    const { runId, sources: [s0, s1, s2] } = await proposed();
    await addFamily({ slug: "split-screen", name: "Old split", status: "archived" });
    await addFamily({ slug: "first-name", name: "Renamed hook" });
    await expect(apply(runId, { assignments: [], newFamilies: [{ name: "Split screen", description: "d", sourceIds: [s0] }] }))
      .rejects.toMatchObject({ data: { index: 0, field: "name", message: expect.stringContaining("archived") } });
    await expect(apply(runId, { assignments: [], newFamilies: [{ name: "Ignored", description: "d", sourceIds: [] }, { name: "renamed HOOK", description: "d", sourceIds: [s1, s2] }] }))
      .rejects.toMatchObject({ data: { index: 1, field: "name" } });
    expect((await families()).filter((f) => f.slug === "split-screen")).toHaveLength(1);
  });

  it("skips a new family whose Sources all changed since the Run before checking its name", async () => {
    const { runId, sources: [s0, s1, s2, s3] } = await proposed();
    await t.run(async (ctx) => {
      await ctx.db.patch(s2, { excluded: true });
      await ctx.db.patch(s3, { excluded: true });
    });
    const out = await apply(runId, {
      assignments: [{ sourceId: s0, familyId }],
      newFamilies: [{ name: "Example family", description: "", sourceIds: [s2, s3] }, { name: "Split screen", description: "d", sourceIds: [s1] }],
    });
    expect(out).toEqual({ created: 1, classified: 2, skipped: { sources: 2, families: 0 } });
    expect(await families()).toHaveLength(2);
  });

  it("refuses a name without letters or digits, and an empty description, on their fields", async () => {
    const { runId, sources: [s0] } = await proposed();
    await expect(apply(runId, { assignments: [], newFamilies: [{ name: " -- ", description: "d", sourceIds: [s0] }] })).rejects.toMatchObject({ data: { index: 0, field: "name" } });
    await expect(apply(runId, { assignments: [], newFamilies: [{ name: "Fine", description: "  ", sourceIds: [s0] }] })).rejects.toMatchObject({ data: { index: 0, field: "description" } });
  });
});

describe("applyClassification: what it writes", () => {
  it("creates a kept new family with a single Source, ignores one left empty, and leaves unchecked Sources alone", async () => {
    const { runId, sources: [s0, s1, s2, s3] } = await proposed();
    const out = await apply(runId, {
      assignments: [{ sourceId: s3, familyId }],
      newFamilies: [{ name: "Split screen", description: "d", sourceIds: [s2] }, { name: "Example family", description: "d", sourceIds: [] }],
    });
    expect(out).toEqual({ created: 1, classified: 2, skipped: { sources: 0, families: 0 } });
    expect(await families()).toHaveLength(2);
    expect(await getSource(s0)).not.toHaveProperty("creativeFamilyId");
    expect(await getSource(s1)).not.toHaveProperty("creativeFamilyId");
  });

  it("stamps every Source of the batch, unchecked ones included, and the Run, and nothing outside the batch", async () => {
    const outside = await addSource();
    const { runId, sources } = await proposed();
    vi.setSystemTime(NOW + 5000);
    await apply(runId, { assignments: [{ sourceId: sources[0], familyId }], newFamilies: [] });
    for (const id of sources) expect(await getSource(id)).toMatchObject({ lastClassificationReviewedAt: NOW + 5000 });
    expect(await getSource(outside)).not.toHaveProperty("lastClassificationReviewedAt");
    expect(await getRun(runId)).toMatchObject({ reviewedAt: NOW + 5000 });
  });

  it("marks a proposal reviewed with an empty review, a no_suggestion one included", async () => {
    const sources = await addSources(2);
    const { runId } = await suggest({ sources });
    await running(runId);
    await complete(runId, { kind: "no_suggestion" });
    expect(await apply(runId, EMPTY)).toEqual({ created: 0, classified: 0, skipped: { sources: 0, families: 0 } });
    for (const id of sources) expect(await getSource(id)).toMatchObject({ lastClassificationReviewedAt: NOW });
    expect(await families()).toHaveLength(1);
  });
});

// The user's decision on #386: a newer "no suggestion" result does not replace the waiting proposal; it is reviewed on its own.
describe("applyClassification: a newer no_suggestion leaves the waiting proposal alone", () => {
  it("keeps the proposal waiting and applicable after a newer no_suggestion", async () => {
    const { runId: old, sources: [s0, s1] } = await proposed();
    vi.setSystemTime(NOW + 1000);
    await noSuggestion();
    const out = await apply(old, { assignments: [{ sourceId: s0, familyId }, { sourceId: s1, familyId }], newFamilies: [] });
    expect(out.classified).toBe(2);
    expect(await getRun(old)).toMatchObject({ reviewedAt: NOW + 1000 });
  });

  it("marks the no_suggestion reviewed on its own batch only, and leaves the proposal waiting, unstamped and applicable", async () => {
    const { runId: old, sources } = await proposed();
    vi.setSystemTime(NOW + 1000);
    const { runId: none, sources: empty } = await noSuggestion();
    vi.setSystemTime(NOW + 2000);
    expect(await apply(none, EMPTY)).toEqual({ created: 0, classified: 0, skipped: { sources: 0, families: 0 } });
    for (const id of empty) expect(await getSource(id)).toMatchObject({ lastClassificationReviewedAt: NOW + 2000 });
    expect(await getRun(none)).toMatchObject({ reviewedAt: NOW + 2000 });
    await nothingWritten(old, sources);
    await expect(apply(none, EMPTY)).rejects.toThrow(/already been applied/);
    const out = await apply(old, { assignments: [{ sourceId: sources[0], familyId }], newFamilies: [] });
    expect(out.classified).toBe(1);
  });

  it("refuses a non-empty review on a no_suggestion Run", async () => {
    const { runId: old, sources } = await proposed();
    vi.setSystemTime(NOW + 1000);
    const { runId: none, sources: empty } = await noSuggestion();
    await expect(apply(none, { assignments: [{ sourceId: empty[0], familyId }], newFamilies: [] })).rejects.toThrow(/no suggestion.*only be marked as reviewed/);
    await expect(apply(none, { assignments: [], newFamilies: [{ name: "Split screen", description: "d", sourceIds: empty }] })).rejects.toThrow(/only be marked as reviewed/);
    await nothingWritten(none, empty);
    await nothingWritten(old, sources);
  });

  it("refuses an older no_suggestion once a newer one completed", async () => {
    await proposed();
    vi.setSystemTime(NOW + 1000);
    const { runId: first } = await noSuggestion();
    vi.setSystemTime(NOW + 2000);
    await noSuggestion();
    await expect(apply(first, EMPTY)).rejects.toThrow(/no longer the waiting one/);
  });
});

// The user's decision on #386: the waiting proposal is found directly, with no limit on the newer Runs read past it.
describe("applyClassification: the waiting proposal is found whatever came after it", () => {
  const status = () => owner().query(api.family_suggestion_status.get, { instanceId: INSTANCE });
  const waitingId = async () => (await status())?.waiting?.runId ?? null;
  const pendingNoSuggestionId = async () => (await status())?.pendingNoSuggestion?.runId ?? null;

  it("keeps a proposal waiting and applicable after 30 newer no_suggestion results", async () => {
    const { runId: old, sources: [s0] } = await proposed();
    let last: Id<"runs"> | null = null;
    for (let i = 1; i <= 30; i++) {
      vi.setSystemTime(NOW + i * 1000);
      last = (await noSuggestion(1)).runId;
    }
    expect(await waitingId()).toBe(old);
    expect(await pendingNoSuggestionId()).toBe(last);
    expect((await apply(old, { assignments: [{ sourceId: s0, familyId }], newFamilies: [] })).classified).toBe(1);
  });

  it("does not bring back an older unreviewed proposal once the newer one is applied", async () => {
    const { runId: old, sources } = await proposed();
    vi.setSystemTime(NOW + 1000);
    const { runId: newer, sources: [n0] } = await proposed(2);
    await apply(newer, { assignments: [{ sourceId: n0, familyId }], newFamilies: [] });
    expect(await waitingId()).toBeNull();
    await expect(apply(old, { assignments: [{ sourceId: sources[0], familyId }], newFamilies: [] })).rejects.toThrow(/no longer the waiting one/);
    await nothingWritten(old, sources, 1);
  });

  it("does not bring back an older unreviewed proposal once the newer one is marked as reviewed, even past a newer no_suggestion", async () => {
    const { runId: old, sources } = await proposed();
    vi.setSystemTime(NOW + 1000);
    const { runId: newer } = await proposed(2);
    vi.setSystemTime(NOW + 2000);
    await apply(newer, EMPTY);
    expect(await waitingId()).toBeNull();
    const { runId: none } = await noSuggestion(1);
    expect(await waitingId()).toBe(none);
    expect(await pendingNoSuggestionId()).toBeNull();
    await expect(apply(old, EMPTY)).rejects.toThrow(/no longer the waiting one/);
    await nothingWritten(old, sources, 1);
  });

  it("keeps a replaced proposal out while the newer proposal waits, and after newer no_suggestion results", async () => {
    const { runId: old } = await proposed();
    vi.setSystemTime(NOW + 1000);
    const { runId: newer } = await proposed(2);
    expect(await waitingId()).toBe(newer);
    vi.setSystemTime(NOW + 2000);
    const { runId: none } = await noSuggestion(1);
    expect(await waitingId()).toBe(newer);
    expect(await pendingNoSuggestionId()).toBe(none);
    await expect(apply(old, EMPTY)).rejects.toThrow(/no longer the waiting one/);
  });

  it("is not moved by retries, failed or running Runs, and finds a proposal completed on a retry", async () => {
    const { runId: old } = await proposed();
    // A newer suggestion refused once, its retry still running.
    vi.setSystemTime(NOW + 1000);
    const { runId: refused } = await suggest({ sources: await addSources(2) });
    await running(refused);
    await complete(refused, { kind: "bogus" });
    const retry = (await runs()).find((r) => r.status === "pending")!;
    await running(retry._id);
    expect(await waitingId()).toBe(old);
    // The retry fails without a result: the suggestion ends, the proposal still waits.
    await t.mutation(internal.runs.markFailed, { runId: retry._id, code: "dispatch_failed", message: "model unavailable" });
    expect(await waitingId()).toBe(old);
    expect(await pendingNoSuggestionId()).toBeNull();
    // A later suggestion whose retry completes with a real proposal replaces it.
    vi.setSystemTime(NOW + 2000);
    const later = await addSources(2);
    const { runId: first } = await suggest({ sources: later });
    await running(first);
    await complete(first, { kind: "bogus" });
    const second = (await runs()).find((r) => r.status === "pending")!;
    await running(second._id);
    vi.setSystemTime(NOW + 3000);
    await complete(second._id, { kind: "proposal", assignments: [{ sourceId: later[0], familyId }], newFamilies: [] });
    expect(pinOf(await getRun(second._id))).toMatchObject({ tryCount: 2 });
    expect(await waitingId()).toBe(second._id);
    await expect(apply(old, EMPTY)).rejects.toThrow(/no longer the waiting one/);
  });
});
