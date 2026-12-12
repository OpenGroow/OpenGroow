import { publicationInstant } from "@opengroow/protocol/marketing-loop";
import { vi } from "vitest";
import { convexTest } from "convex-test";
import schema from "../../schema";
import type { Doc, Id } from "../../_generated/dataModel";
import { insertInstance } from "../instance_fixture";
import { fixtureTemplate, installTemplateRegistry } from "./template_registry.helpers";
import { D1 } from "./decisions.helpers";

// A Project that can produce (#358, #359): an active producing Agent, a Publisher, a Recipe and an approved plan, in
// Paris time with contents published at 18:30.

const modules = {
  "../../_generated/api.ts": () => import("../../_generated/api.js"),
  "../../analytics.ts": () => import("../../analytics.js"),
  "../../analytics_adapters.ts": () => import("../../analytics_adapters.js"),
  "../../analytics_node.ts": () => import("../../analytics_node.js"),
  "../../analytics_thumbnails.ts": () => import("../../analytics_thumbnails.js"),
  "../../analytics_thumbnails_node.ts": () => import("../../analytics_thumbnails_node.js"),
  "../../automatic_start.ts": () => import("../../automatic_start.js"),
  "../../strategic_cycles.ts": () => import("../../strategic_cycles.js"),
  "../../loop_phases.ts": () => import("../../loop_phases.js"),
  "../../marketing_loop.ts": () => import("../../marketing_loop.js"),
  "../../project_timezone.ts": () => import("../../project_timezone.js"),
  "../../editorial_calendar.ts": () => import("../../editorial_calendar.js"),
  "../../production_start.ts": () => import("../../production_start.js"),
  "../../content_plan_decision.ts": () => import("../../content_plan_decision.js"),
  "../../content_plan_review.ts": () => import("../../content_plan_review.js"),
  "../../planned_content_cancel.ts": () => import("../../planned_content_cancel.js"),
  "../../publications.ts": () => import("../../publications.js"),
  "../../missions.ts": () => import("../../missions.js"),
  "../../mission_strategic_context.ts": () => import("../../mission_strategic_context.js"),
  "../../runs.ts": () => import("../../runs.js"),
  "../../commands.ts": () => import("../../commands.js"),
  "../../commands_node.ts": () => import("../../commands_node.js"),
  "../../connect_tickets.ts": () => import("../../connect_tickets.js"),
  "../../connect_tickets_node.ts": () => import("../../connect_tickets_node.js"),
  "../../events.ts": () => import("../../events.js"),
  "../../health.ts": () => import("../../health.js"),
  "../../instances.ts": () => import("../../instances.js"),
  "../../instances_node.ts": () => import("../../instances_node.js"),
  "../../project_agents.ts": () => import("../../project_agents.js"),
  "../../project_agents_node.ts": () => import("../../project_agents_node.js"),
  "../../runtime_commands_node.ts": () => import("../../runtime_commands_node.js"),
  "../../mission_dispatcher.ts": () => import("../../mission_dispatcher.js"),
  "../../mission_dispatcher_node.ts": () => import("../../mission_dispatcher_node.js"),
  "../../observations_carousel_delegation.ts": () => import("../../observations_carousel_delegation.js"),
};

export const INSTANCE = "instance-start";
export const TEMPLATE = "@example/producer";
export const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-start", subject: "owner-start" };
export const STRANGER = { name: "S", email: "s@example.com", tokenIdentifier: "test|stranger-start", subject: "stranger-start" };
// 2030-03-04 10:00 UTC.
export const NOW = Date.UTC(2030, 2, 4, 10, 0, 0);
const SOURCE_CONTEXT = "observation-production-source";

export const mission = (type: string, extra: Record<string, unknown> = {}) => ({ type, label: type, kind: "creative", publish: { kind: "video" }, payload: '{"length":15}', ...extra });
export const missionTypes = () => [mission("make_video"), mission("make_from_source", { contextProviders: [SOURCE_CONTEXT] })];

export let t: ReturnType<typeof convexTest>;
export let planId: Id<"contentPlans">;
export let strategicCycleId: Id<"strategicCycles">;
export let recipeId: Id<"productionRecipes">;
let restoreRegistry: () => void = () => {};

/** Serves the producing Template, as an install or an update of it would. */
export function serve(types: ReturnType<typeof missionTypes> = missionTypes(), manifest: Record<string, unknown> = {}) {
  restoreRegistry();
  restoreRegistry = installTemplateRegistry([INSTANCE], [fixtureTemplate(TEMPLATE, { missionTypes: types, ...manifest } as never)]);
}

export const publisherPackage = (adapter: string, name: string, scheduling: boolean) =>
  t.run((ctx) =>
    ctx.db.insert("hubPackages", {
      packageId: `@example/publisher-${adapter}`, kind: "publisher", version: "1.0.0", tag: `publisher-${adapter}@1.0.0`,
      digest: `sha256:${"0".repeat(64)}`, verification: "official", meta: { adapter, name, scheduling }, provides: adapter, installedAt: NOW,
    } as never),
  );

export const newRecipe = (missionType: string) =>
  t.run(async (ctx) => {
    const id = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE, templateId: TEMPLATE, missionType, name: "Reel recipe", description: "d" });
    for (const version of [1, 2]) {
      await ctx.db.insert("productionRecipeVersions", { instanceId: INSTANCE, recipeId: id, version, instructions: `instructions ${version}`, constraints: [], createdAt: NOW });
    }
    return id;
  });

/** `fakeTimers` also fakes the scheduler's timers, for the tests that run scheduled functions. */
export async function setUpProduction({ fakeTimers = false } = {}) {
  if (fakeTimers) vi.useFakeTimers();
  else vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  serve();
  t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date(NOW).toISOString();
    await insertInstance(ctx, { jobId: "job-start", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject });
    await ctx.db.insert("projectAgents", { instanceId: INSTANCE, templateId: TEMPLATE, status: "active", openclawAgentName: "producer", workspaceKey: "ws-producer", mcpServerKeys: [], createdAt: NOW, updatedAt: NOW });
    await ctx.db.insert("publishers", { instanceId: INSTANCE, adapter: "example", url: "https://publisher.example.com", targets: [{ target: "social:example" }], updatedAt: NOW });
    await ctx.db.patch((await ctx.db.query("projects").first())!._id, { timezone: "Europe/Paris" });
    await ctx.db.insert("marketingLoops", { instanceId: INSTANCE, chosenJobs: {}, createdAt: NOW, updatedAt: NOW });
    const jobId = await ctx.db.insert("jobs", {
      ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, type: "content_planning", state: "active", config: {}, runtime: {},
      unit: "daily", hour: 6, minute: 0, timezone: "UTC", nextRunAt: NOW, createdAt: NOW, updatedAt: NOW,
    });
    const runId = await ctx.db.insert("runs", { jobId, ownerId: OWNER.subject, instanceId: INSTANCE, templateId: TEMPLATE, agentName: "producer", sessionKey: "s", status: "completed", createdAt: NOW, updatedAt: NOW });
    // Cycle #1 runs from 2030-03-05 to 2030-03-11 in Paris.
    strategicCycleId = await ctx.db.insert("strategicCycles", {
      ownerId: OWNER.subject, instanceId: INSTANCE, number: 1, status: "active", createdAt: NOW, approvedAt: NOW,
      startedAt: Date.UTC(2030, 2, 4, 23), expectedEndAt: Date.UTC(2030, 2, 11, 23),
      configuration: { cycleDurationDays: 7, observationDays: 30, productionTargets: [], timezone: "Europe/Paris" },
    });
    planId = await ctx.db.insert("contentPlans", { ownerId: OWNER.subject, instanceId: INSTANCE, runId, strategicCycleId, rationale: "r", decisions: [D1], status: "approved", createdAt: NOW });
  });
  await publisherPackage("example", "Example", true);
  recipeId = await newRecipe("make_video");
}

export function tearDownProduction() {
  vi.useRealTimers();
  restoreRegistry();
}

export const owner = () => t.withIdentity(OWNER);

/**
 * As the approval leaves it, `publishAt` included: `plannedAt` (a Paris date, 2030-03-05 being day 1 of the cycle)
 * and `plannedTime` give its planned publication time. `{ publishAt: undefined }` is one that has none.
 */
export const content = ({ plannedAt = "2030-03-06", ...over }: Partial<Doc<"plannedContents">> & { plannedAt?: string } = {}) =>
  t.run((ctx) => {
    const planned = { plannedTime: "18:30", status: "approved" as Doc<"plannedContents">["status"], ...over };
    const publishAt = planned.status === "approved" ? publicationInstant(plannedAt, planned.plannedTime, "Europe/Paris") : undefined;
    const cycleDay = 1 + Math.round((Date.parse(`${plannedAt}T00:00:00Z`) - Date.UTC(2030, 2, 5)) / 86_400_000);
    return ctx.db.insert("plannedContents", {
      ownerId: OWNER.subject, instanceId: INSTANCE, planId, contentType: "video", missionType: "make_video", recipeId,
      publishTargets: ["social:example"], title: "Reaction to article 1", brief: "Film a reaction.",
      decisionId: "d1", rationale: "W", createdAt: 1, cycleDay, publishAt, ...planned,
    });
  });

export const missions = () => t.run((ctx) => ctx.db.query("missions").collect());
/**
 * Removes a Mission straight from the database. A Mission of a Strategic Cycle cannot be deleted through
 * `missions.deleteMission` (ADR-108): this only puts a content in the state where its Mission is gone.
 */
export const removeMission = (missionId: Id<"missions">) => t.run((ctx) => ctx.db.delete(missionId));
export const reload = async (contentId: Id<"plannedContents">) => (await t.run((ctx) => ctx.db.get(contentId)))!;
