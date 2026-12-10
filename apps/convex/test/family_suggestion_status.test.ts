import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { insertInstance } from "./instance_fixture";
import { installTemplateRegistry, loadFixtureTemplate } from "./helpers/template_registry.helpers";

// ADR-103 (ticket #390): what the Unclassified Sources page reads of the Family Suggestion (a suggestion running, a
// proposal waiting) and the codes of the refusals it tells apart.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../instances.ts": () => import("../instances.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../runs.ts": () => import("../runs.js"),
  "../recipe_generation.ts": () => import("../recipe_generation.js"),
  "../family_suggestion.ts": () => import("../family_suggestion.js"),
  "../family_suggestion_status.ts": () => import("../family_suggestion_status.js"),
  "../commands_node.ts": () => import("../commands_node.js"),
};

const INSTANCE = "instance-fss";
const OTHER_INSTANCE = "instance-fss-other";
const TEMPLATE = "strategy-capable";
const NOW = Date.UTC(2030, 2, 4, 10, 0, 0);
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|owner-fss", subject: "owner-fss" };
const STRANGER = { name: "Other", email: "other@example.com", tokenIdentifier: "test|stranger-fss", subject: "stranger-fss" };
const NEEDED_TOOLS = ["get_brand_core", "list_generation_sources", "get_source", "list_production_recipes", "get_production_recipe", "list_mission_types"];

function agentTemplate(id: string) {
  const base = loadFixtureTemplate(TEMPLATE);
  return {
    ...base,
    manifest: {
      ...base.manifest,
      id,
      mcpServers: [{ name: "opengroow", transport: "streamable-http", url: "", internal: { tools: NEEDED_TOOLS } }],
      missionTypes: [{ type: "make_post", label: "Post", agentsMd: "a.md", kind: "creative" }],
    },
  } as unknown as ReturnType<typeof loadFixtureTemplate>;
}

let t: ReturnType<typeof convexTest>;
let restoreRegistry: () => void;
let familyId: Id<"creativeFamilies">;
const owner = () => t.withIdentity(OWNER);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  restoreRegistry = installTemplateRegistry([INSTANCE, OTHER_INSTANCE], [agentTemplate(TEMPLATE)]);
  t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    for (const [id, user] of [[INSTANCE, OWNER.subject], [OTHER_INSTANCE, STRANGER.subject]] as const) {
      await insertInstance(ctx, {
        jobId: `provisioning-${id}`, status: "running", runtimeStatus: "linked", runtimeReady: true,
        createdAt: new Date(NOW).toISOString(), openclawId: id, updatedAt: new Date(NOW).toISOString(), userId: user,
      });
    }
  });
  await t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId: TEMPLATE, status: "active", workspaceKey: `ws-${TEMPLATE}`, openclawAgentName: TEMPLATE });
  familyId = await t.run((ctx) => ctx.db.insert("creativeFamilies", { instanceId: INSTANCE, slug: "example-family", name: "Example family", description: "A mechanic" }));
});
afterEach(() => {
  vi.useRealTimers();
  restoreRegistry();
});

const addSource = (o: { family?: Id<"creativeFamilies"> } = {}) =>
  t.run((ctx) =>
    ctx.db.insert("sources", {
      instanceId: INSTANCE, ownerId: OWNER.subject, templateId: "example/source", sourceId: "post", label: "Example source", family: "fam",
      status: "ready", marketing: { summary: "about" }, analysis: {}, origin: "https://example.com/p", capturedAt: NOW, createdAt: NOW,
      ...(o.family ? { creativeFamilyId: o.family } : {}),
    } as never),
  );
const suggest = (sourceIds?: Id<"sources">[]) => owner().mutation(api.family_suggestion.suggestFamilies, { instanceId: INSTANCE, ...(sourceIds ? { sourceIds } : {}) });
const status = (as = owner()) => as.query(api.family_suggestion_status.get, { instanceId: INSTANCE });
const running = (runId: Id<"runs">) => t.run((ctx) => ctx.db.patch(runId, { status: "running" }));
const complete = (runId: Id<"runs">) =>
  t.mutation(internal.runs.markCompleted, { runId, result: { status: "success", summary: "done" }, classificationProposalEnvelope: { kind: "no_suggestion" } });

const completeProposal = (runId: Id<"runs">, sourceIds: Id<"sources">[]) =>
  t.mutation(internal.runs.markCompleted, {
    runId,
    result: { status: "success", summary: "done" },
    classificationProposalEnvelope: { kind: "proposal", assignments: sourceIds.map((sourceId) => ({ sourceId, familyId })), newFamilies: [], rationale: "Same mechanic" },
  });
/** A proposal completed at NOW, then a no_suggestion completed at NOW + 1000. */
async function proposalThenNoSuggestion() {
  const s0 = await addSource();
  const { runId: proposalRun } = await suggest([s0]);
  await running(proposalRun);
  await completeProposal(proposalRun, [s0]);
  vi.setSystemTime(NOW + 1000);
  const s1 = await addSource();
  const s2 = await addSource();
  const { runId: noneRun } = await suggest([s1, s2]);
  await running(noneRun);
  await t.mutation(internal.runs.markCompleted, { runId: noneRun, result: { status: "success", summary: "done" }, classificationProposalEnvelope: { kind: "no_suggestion", rationale: "Nothing in common" } });
  return { proposalRun, noneRun, s0 };
}

describe("family_suggestion_status.get", () => {
  it("is empty when no suggestion was ever started", async () => {
    expect(await status()).toEqual({ running: null, waiting: null, pendingNoSuggestion: null });
  });

  it("shows a suggestion running from its start, its retries included, until it ends", async () => {
    await addSource();
    await addSource();
    const { runId } = await suggest();
    expect(await status()).toEqual({ running: { runId, sourceCount: 2 }, waiting: null, pendingNoSuggestion: null });
    await running(runId);
    await t.mutation(internal.runs.markFailed, { runId, code: "file_invalid", message: "Unexpected token", retryWithFeedback: true });
    const retry = (await t.run((ctx) => ctx.db.query("runs").collect())).find((r) => r.status === "pending")!;
    expect(await status()).toEqual({ running: { runId: retry._id, sourceCount: 2 }, waiting: null, pendingNoSuggestion: null });
    await t.mutation(internal.runs.markFailed, { runId: retry._id, code: "dispatch_failed", message: "model unavailable" });
    expect(await status()).toEqual({ running: null, waiting: null, pendingNoSuggestion: null });
  });

  it("shows the waiting proposal, kept while a newer suggestion runs, gone once reviewed", async () => {
    await addSource();
    const { runId } = await suggest();
    await running(runId);
    await complete(runId);
    expect(await status()).toEqual({ running: null, waiting: { runId, sourceCount: 1, completedAt: NOW }, pendingNoSuggestion: null });

    const { runId: newer } = await suggest();
    expect(await status()).toEqual({ running: { runId: newer, sourceCount: 1 }, waiting: { runId, sourceCount: 1, completedAt: NOW }, pendingNoSuggestion: null });

    await t.run((ctx) => ctx.db.patch(runId, { reviewedAt: NOW }));
    expect((await status())!.waiting).toBeNull();
  });

  it("keeps the waiting proposal after a newer no_suggestion, and shows that one pending on its own", async () => {
    const { proposalRun, noneRun } = await proposalThenNoSuggestion();
    expect(await status()).toEqual({
      running: null,
      waiting: { runId: proposalRun, sourceCount: 1, completedAt: NOW },
      pendingNoSuggestion: { runId: noneRun, sourceCount: 2, completedAt: NOW + 1000 },
    });
    await t.run((ctx) => ctx.db.patch(noneRun, { reviewedAt: NOW + 2000 }));
    expect(await status()).toEqual({ running: null, waiting: { runId: proposalRun, sourceCount: 1, completedAt: NOW }, pendingNoSuggestion: null });
  });

  it("replaces the waiting proposal with a newer completed proposal", async () => {
    const s0 = await addSource();
    const { runId: old } = await suggest([s0]);
    await running(old);
    await completeProposal(old, [s0]);
    vi.setSystemTime(NOW + 1000);
    const s1 = await addSource();
    const { runId: newer } = await suggest([s1]);
    await running(newer);
    await completeProposal(newer, [s1]);
    expect(await status()).toEqual({ running: null, waiting: { runId: newer, sourceCount: 1, completedAt: NOW + 1000 }, pendingNoSuggestion: null });
  });

  it("tells nothing to a user who does not own the Project", async () => {
    await addSource();
    await suggest();
    expect(await status(t.withIdentity(STRANGER))).toBeNull();
  });
});

describe("suggestFamilies refusals carry a code", () => {
  const refusal = async (start: Promise<unknown>) => {
    const error = await start.then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(ConvexError);
    return (error as ConvexError<Record<string, string | number>>).data;
  };

  it("too_many_sources, with the selected count and the cap", async () => {
    const ids: Id<"sources">[] = [];
    for (let i = 0; i < 51; i++) ids.push(await addSource());
    expect(await refusal(suggest(ids))).toEqual({ code: "too_many_sources", selected: 51, max: 50, message: expect.stringMatching(/51 Sources are selected.*at most 50/) });
  });

  it("nothing_eligible", async () => {
    await addSource({ family: familyId });
    expect(await refusal(suggest())).toEqual({ code: "nothing_eligible", message: expect.stringMatching(/No unclassified Source is ready/) });
  });

  it("agent_busy", async () => {
    await addSource();
    await suggest();
    expect(await refusal(suggest())).toEqual({ code: "agent_busy", message: expect.stringMatching(/Agent busy/) });
  });
});

// Ticket #391: what the review page reads of the waiting proposal.
describe("family_suggestion_status.proposal", () => {
  const proposal = (as = owner()) => as.query(api.family_suggestion_status.proposal, { instanceId: INSTANCE });

  it("is null when no proposal is waiting, and for a stranger", async () => {
    expect(await proposal()).toBeNull();
    await addSource();
    const { runId } = await suggest();
    await running(runId);
    await complete(runId);
    expect(await proposal(t.withIdentity(STRANGER))).toBeNull();
    await t.run((ctx) => ctx.db.patch(runId, { reviewedAt: NOW }));
    expect(await proposal()).toBeNull();
  });

  it("returns the waiting proposal with its cited Sources, their thumbnails and the active families", async () => {
    const [s0, s1, s2, s3] = [await addSource(), await addSource(), await addSource(), await addSource()];
    const archived = await t.run((ctx) => ctx.db.insert("creativeFamilies", { instanceId: INSTANCE, slug: "old", name: "Old", description: "Gone", status: "archived" }));
    const thumbnail = await t.run((ctx) => ctx.storage.store(new Blob(["img"], { type: "image/jpeg" })));
    await t.run((ctx) => ctx.db.patch(s1, { thumbnailStorageId: thumbnail }));
    const { runId } = await suggest();
    await running(runId);
    await t.mutation(internal.runs.markCompleted, {
      runId,
      result: { status: "success", summary: "done" },
      classificationProposalEnvelope: {
        kind: "proposal",
        assignments: [{ sourceId: s0, familyId }],
        newFamilies: [{ name: "Split screen", description: "Two takes side by side", sourceIds: [s1, s2] }],
        rationale: "Two mechanics",
      },
    });

    const result = await proposal();
    expect(result).toMatchObject({
      runId,
      completedAt: NOW,
      rationale: "Two mechanics",
      assignments: [{ sourceId: s0, familyId }],
      newFamilies: [{ name: "Split screen", description: "Two takes side by side", sourceIds: [s1, s2] }],
      unproposedCount: 1,
      families: [{ _id: familyId, name: "Example family", description: "A mechanic" }],
    });
    expect(result!.families.map((f) => f._id)).not.toContain(archived);
    expect(result!.sources.map((s) => s._id).sort()).toEqual([s0, s1, s2].sort());
    expect(result!.sources.map((s) => s._id)).not.toContain(s3);
    const withThumbnail = result!.sources.find((s) => s._id === s1)!;
    expect(withThumbnail.thumbnailUrl).toEqual(expect.any(String));
    expect(withThumbnail.marketing.summary).toBe("about");
    expect(result!.sources.find((s) => s._id === s0)!.thumbnailUrl).toBeNull();
  });

  it("returns the waiting proposal with the newer pending no_suggestion beside it", async () => {
    const { proposalRun, noneRun, s0 } = await proposalThenNoSuggestion();
    expect(await proposal()).toMatchObject({
      runId: proposalRun,
      rationale: "Same mechanic",
      assignments: [{ sourceId: s0, familyId }],
      pendingNoSuggestion: { runId: noneRun, completedAt: NOW + 1000, rationale: "Nothing in common", sourceCount: 2 },
    });
    await t.run((ctx) => ctx.db.patch(noneRun, { reviewedAt: NOW + 2000 }));
    expect(await proposal()).toMatchObject({ runId: proposalRun, pendingNoSuggestion: null });
  });

  it("returns an empty proposal for a no-suggestion result, and leaves out a Source deleted since", async () => {
    const s0 = await addSource();
    await addSource();
    const { runId } = await suggest();
    await running(runId);
    await complete(runId);
    await t.run((ctx) => ctx.db.delete(s0));
    expect(await proposal()).toMatchObject({ runId, rationale: null, assignments: [], newFamilies: [], sources: [], unproposedCount: 2, pendingNoSuggestion: null });
  });
});
