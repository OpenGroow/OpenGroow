import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import { insertInstance } from "./instance_fixture";
import { installTemplateRegistry, loadFixtureTemplate } from "./helpers/template_registry.helpers";
import { COMPARABILITY_WARNING, PRODUCTION_FREQUENCY_WARNING } from "@opengroow/protocol/strategic-configuration";
import { prepareWithoutReview } from "./helpers/planning_request.helpers";

// Issue #414: the strategic configuration of a Project's Marketing Loop (ADR-108, PRD strategic-cycles §1).

const modules = {
  "../strategic_cycles.ts": () => import("../strategic_cycles.js"),
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../instances.ts": () => import("../instances.js"),
  "../jobs.ts": () => import("../jobs.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../runs.ts": () => import("../runs.js"),
  "../content_planning_jobs.ts": () => import("../content_planning_jobs.js"),
  "../strategic_configuration.ts": () => import("../strategic_configuration.js"),
  "../source_jobs.ts": () => import("../source_jobs.js"),
};

const INSTANCE = "instance-strategic-config";
const TEMPLATE = "strategy-capable";
const PRODUCER = "producer-capable";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|owner-sc", subject: "owner-sc" };
const OTHER = { name: "Other", email: "other@example.com", tokenIdentifier: "test|other-sc", subject: "other-sc" };
// A Monday, 2030-03-04 10:00 UTC.
const NOW = Date.UTC(2030, 2, 4, 10, 0, 0);

const mission = (type: string, publish?: { kind: string }) => ({ type, label: type, agentsMd: `${type}.md`, kind: "creative", ...(publish ? { publish } : {}) });
const producer = () => {
  const base = loadFixtureTemplate(TEMPLATE);
  return {
    ...base,
    manifest: { ...base.manifest, id: PRODUCER, jobTypes: [], missionTypes: [mission("make_video", { kind: "video" }), mission("make_post", { kind: "image" })] },
  } as unknown as ReturnType<typeof loadFixtureTemplate>;
};

type T = ReturnType<typeof convexTest>;
let t: T;
let restoreRegistry: () => void;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  restoreRegistry = installTemplateRegistry([INSTANCE], [loadFixtureTemplate(TEMPLATE), producer()]);
  t = convexTest(schema, modules);
  await t.run((ctx) =>
    insertInstance(ctx, {
      jobId: "provisioning", status: "running", runtimeStatus: "linked", runtimeReady: true,
      createdAt: new Date(NOW).toISOString(), openclawId: INSTANCE, updatedAt: new Date(NOW).toISOString(), userId: OWNER.subject,
    }),
  );
  await activate(TEMPLATE);
  await activate(PRODUCER);
  await t.run((ctx) => ctx.db.insert("publishers", { instanceId: INSTANCE, adapter: "example", url: "https://publisher.example.com", targets: [{ target: "social:example" }, { target: "blog:example" }], updatedAt: NOW }));
});
afterEach(() => {
  vi.useRealTimers();
  restoreRegistry();
});

const activate = (templateId: string) =>
  t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId, status: "active", workspaceKey: `ws-${templateId}`, openclawAgentName: templateId });
const owner = () => t.withIdentity(OWNER);
const video = (overrides: Record<string, unknown> = {}) => ({ contentType: "video", quantity: 3, publishTargets: ["social:example"], ...overrides });
const read = () => owner().query(api.strategic_configuration.get, { instanceId: INSTANCE });
const save = (overrides: Record<string, unknown> = {}, as = owner()) =>
  as.mutation(api.strategic_configuration.save, { instanceId: INSTANCE, cycleDurationDays: 7, observationDays: 30, productionTargets: [video()], ...overrides } as never);

describe("reading", () => {
  it("a Project without a saved configuration reads the defaults", async () => {
    expect(await read()).toEqual({ cycleDurationDays: 7, observationDays: 30, productionTargets: [] });
  });

  it("reads what was saved", async () => {
    await save({ cycleDurationDays: 14, observationDays: 7 });
    expect(await read()).toEqual({ cycleDurationDays: 14, observationDays: 7, productionTargets: [video()] });
  });
});

describe("saving", () => {
  it("returns no warning when only the Production targets change", async () => {
    expect(await save()).toEqual({ warnings: [] });
  });

  it("returns the comparability warning when the Observation period changes", async () => {
    expect(await save({ observationDays: 14 })).toEqual({ warnings: [COMPARABILITY_WARNING] });
  });

  it("returns the comparability and production-frequency warnings when the cycle duration changes", async () => {
    await save({ cycleDurationDays: 14 });
    expect(await save({ cycleDurationDays: 30 })).toEqual({ warnings: [COMPARABILITY_WARNING, PRODUCTION_FREQUENCY_WARNING] });
  });

  it.each([
    ["a cycle duration outside 7/14/30", { cycleDurationDays: 10 }, /cycle duration must be 7, 14 or 30 days/],
    ["an Observation period outside 7/14/30", { observationDays: 60 }, /Observation period must be 7, 14 or 30 days/],
    ["an unknown format", { productionTargets: [video({ contentType: "podcast" })] }, /Unknown format/],
    ["an unknown Publish target", { productionTargets: [video({ publishTargets: ["nowhere:x"] })] }, /Unknown Publish target/],
    ["a format listed twice", { productionTargets: [video(), video({ quantity: 1 })] }, /listed twice/],
    ["a total quantity above 100", { productionTargets: [video({ quantity: 80 }), video({ contentType: "image", quantity: 21 })] }, /100/],
  ])("refuses %s and keeps the previous configuration", async (_name, overrides, message) => {
    await expect(save(overrides)).rejects.toThrow(message);
    expect(await read()).toEqual({ cycleDurationDays: 7, observationDays: 30, productionTargets: [] });
  });

  it("refuses a user who does not own the Project", async () => {
    await expect(save({}, t.withIdentity(OTHER))).rejects.toThrow(/Forbidden/);
    expect(await read()).toEqual({ cycleDurationDays: 7, observationDays: 30, productionTargets: [] });
  });
});

describe("Content Planning", () => {
  it("prepares a cycle of the configured duration, with the Marketing Loop's targets", async () => {
    await save({ cycleDurationDays: 14 });
    const job = (await t.run((ctx) => ctx.db.query("jobs").collect())).find((entry) => entry.type === "content_planning")!;
    await prepareWithoutReview(t, owner(), INSTANCE);
    await t.mutation(internal.content_planning_jobs.tick, {});
    const run = (await t.run((ctx) => ctx.db.query("runs").collect())).find((entry) => entry.contentPlanning !== undefined)!;
    expect(run.contentPlanning).toMatchObject({ targets: [{ contentType: "video", target: 3, publishTargets: ["social:example"] }] });
    const cycle = await t.run((ctx) => ctx.db.get(run.contentPlanning!.strategicCycleId));
    expect(cycle!.configuration.cycleDurationDays).toBe(14);
  });
});
