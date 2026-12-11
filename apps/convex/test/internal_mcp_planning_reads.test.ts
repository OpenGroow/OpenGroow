import { insertInstance } from "./instance_fixture";
import { beforeEach, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import schema from "../schema";
import { generateAgentToken } from "../internal_mcp/agent_token";
import { fixtureTemplate, useTemplateRegistry } from "./helpers/template_registry.helpers";
import type { Id } from "../_generated/dataModel";
import { api } from "../_generated/api";
import { D1 } from "./helpers/decisions.helpers";

// Issue #178: the Internal MCP's read tools for Content Planning, over HTTP.

process.env.DASHBOARD_URL = "http://localhost:3001";
process.env.BETTER_AUTH_SECRET = "test-better-auth-secret";
process.env.BROKER_URL = "http://localhost:4000";
process.env.BROKER_KEY_ID = "test-broker-key";
process.env.BROKER_SECRET = "test-broker-secret";
process.env.OPENCLAW_CONTROL_URL = "http://localhost:4001";
process.env.OPENCLAW_CONTROL_KEY_ID = "test-control-key";
process.env.OPENCLAW_CONTROL_SECRET = "test-control-secret";

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../http.ts": () => import("../http.js"),
  "../internal_mcp/server.ts": () => import("../internal_mcp/server.js"),
  "../internal_mcp/http.ts": () => import("../internal_mcp/http.js"),
  "../instances.ts": () => import("../instances.js"),
  "../sources.ts": () => import("../sources.js"),
};

const PROJECT_A = "project-a";
const PROJECT_B = "project-b";
const PLANNER = "example/planner";
const LIMITED = "example/limited";
const INHERITING = "example/inheriting";
const OWNER = { tokenIdentifier: "test|owner" };
const TOOLS = ["list_mission_types", "list_production_recipes", "list_sources", "list_planned_contents"];
const internalServer = (tools: string[]) => ({ name: "opengroow", transport: "streamable-http", url: "", internal: { tools } });

useTemplateRegistry(
  [PROJECT_A, PROJECT_B],
  [
    fixtureTemplate(PLANNER, {
      mcpServers: [internalServer(TOOLS)],
      missionTypes: [
        { type: "make_image", label: "Make image", agentsMd: "a.md", kind: "creative", publish: { kind: "image", platforms: ["instagram"] }, contextProviders: ["observation-production-source"] },
        { type: "write_article", label: "Write article", agentsMd: "b.md", kind: "creative", publish: { kind: "article" } },
        { type: "internal_note", label: "Note", agentsMd: "c.md", kind: "creative" },
      ],
    } as never),
    fixtureTemplate(LIMITED, { mcpServers: [internalServer(["get_brand_core"])] }),
    fixtureTemplate(INHERITING, {
      mcpServers: [internalServer(TOOLS)],
      contextProviders: ["observation-production-source"],
      missionTypes: [{ type: "make_video", label: "Make video", agentsMd: "a.md", kind: "creative", publish: { kind: "video" } }],
    } as never),
  ],
);

let t: ReturnType<typeof convexTest>;
beforeEach(() => {
  t = convexTest(schema, modules);
});

async function seedProject(projectId: string, templateId = PLANNER, runStatus = "running") {
  const token = generateAgentToken(projectId, templateId);
  await t.run(async (ctx) => {
    const now = Date.now();
    if (templateId !== LIMITED) await insertInstance(ctx, { jobId: `job-${projectId}`, status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: new Date().toISOString(), openclawId: projectId, updatedAt: new Date().toISOString(), userId: OWNER.tokenIdentifier });
    await ctx.db.insert("projectAgents", { instanceId: projectId, templateId, status: "active", mcpServerKeys: ["opengroow"], config: { apiKey: token }, createdAt: now, updatedAt: now });
    const missionId = await ctx.db.insert("missions", { ownerId: "owner", instanceId: projectId, templateId, type: "report", payload: {}, status: "doing", createdAt: now, updatedAt: now });
    await ctx.db.insert("runs", { missionId, ownerId: "owner", instanceId: projectId, templateId, agentName: "a", sessionKey: `s-${projectId}-${templateId}`, status: runStatus as never, createdAt: now, updatedAt: now });
  });
  return token;
}

async function raw(token: string, name: string, args: unknown = {}) {
  return t.fetch("/internal-mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
}
async function call(token: string, name: string, args: unknown = {}) {
  const body = await (await raw(token, name, args)).json();
  if (body.error) throw new Error(body.error.message);
  const result = body.result;
  if (result.isError) throw new Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
}

async function family(projectId: string, name: string) {
  return t.run((ctx) => ctx.db.insert("creativeFamilies", { instanceId: projectId, slug: name.toLowerCase(), name, description: "d" }));
}
async function recipe(projectId: string, creativeFamilyId: Id<"creativeFamilies">, name: string, missionType: string, templateId = PLANNER) {
  return t.run((ctx) => ctx.db.insert("productionRecipes", { instanceId: projectId, templateId, missionType, name, description: "d" }));
}
async function source(projectId: string, label: string, o: { status?: string; capturedAt?: number; scoring?: Record<string, number>; producedAt?: number; selectedAt?: number; creativeFamilyId?: Id<"creativeFamilies">; summary?: string } = {}) {
  return t.run((ctx) =>
    ctx.db.insert("sources", {
      instanceId: projectId, ownerId: "owner", templateId: "example/source", sourceId: "post", label, family: "fam", status: (o.status ?? "ready") as never,
      origin: "https://example.com/p", capturedAt: o.capturedAt ?? 1000, createdAt: o.capturedAt ?? 1000, marketing: o.summary ? { summary: o.summary } : {}, analysis: { big: "payload" },
      ...(o.scoring ? { scoring: o.scoring } : {}),
      ...(o.creativeFamilyId ? { creativeFamilyId: o.creativeFamilyId } : {}),
    } as never),
  );
}
const cycle = (projectId: string) =>
  t.run((ctx) =>
    ctx.db.insert("strategicCycles", {
      ownerId: "owner", instanceId: projectId, number: 1, status: "active", createdAt: 1,
      configuration: { cycleDurationDays: 30, observationDays: 30, productionTargets: [], timezone: "UTC" },
    }),
  );
/** A Planned Content; once approved (or cancelled after approval) its planned publication time is 09:00 UTC on `plannedAt`. */
async function planned(projectId: string, recipeId: Id<"productionRecipes">, plannedAt: string, o: { status?: string; title?: string } = {}) {
  const strategicCycleId = await cycle(projectId);
  return t.run(async (ctx) => {
    const planId = await ctx.db.insert("contentPlans", { ownerId: "owner", instanceId: projectId, runId: (await ctx.db.query("runs").first())!._id, strategicCycleId, rationale: "r", decisions: [D1], status: "approved", createdAt: 1 } as never);
    const status = o.status ?? "approved";
    const dated = status === "approved" || status === "cancelled" ? { publishAt: Date.parse(`${plannedAt}T09:00:00Z`) } : {};
    return ctx.db.insert("plannedContents", { ownerId: "owner", instanceId: projectId, planId, contentType: "image", missionType: "make_image", recipeId, publishTargets: ["t1"], title: o.title ?? "T", brief: "b", cycleDay: 5, plannedTime: "09:00", ...dated, decisionId: "d1", rationale: "r", status: status as never, createdAt: 1 } as never);
  });
}

describe("during a Content Planning Run, the planning reads hold only what can be produced (issue #356)", () => {
  async function planning(token: Promise<string> | string) {
    const projectId = (await t.run((ctx) => ctx.db.query("runs").first()))!.instanceId;
    const strategicCycleId = await cycle(projectId);
    await t.run(async (ctx) => {
      const run = (await ctx.db.query("runs").first())!;
      await ctx.db.patch(run._id, { contentPlanning: { strategicCycleId, targets: [], ignored: [] } } as never);
    });
    return token;
  }

  it("leaves out of list_mission_types a Mission type that cannot be produced", async () => {
    const token = await planning(await seedProject(PROJECT_A));
    const types = await call(token, "list_mission_types");
    expect(types.map((type: { type: string }) => type.type)).toEqual(["make_image", "write_article"]);
  });

  it("leaves out of list_production_recipes the recipes of such a Mission type", async () => {
    const token = await planning(await seedProject(PROJECT_A));
    const f = await family(PROJECT_A, "F");
    await recipe(PROJECT_A, f, "Image recipe", "make_image");
    await recipe(PROJECT_A, f, "Note recipe", "internal_note");
    const out = await call(token, "list_production_recipes");
    expect(out.recipes.map((r: { name: string }) => r.name)).toEqual(["Image recipe"]);
  });

  it("outside such a Run every Mission type stays listed (Recipe Generation targets non-publishing ones)", async () => {
    const token = await seedProject(PROJECT_A);
    expect(await call(token, "list_mission_types")).toHaveLength(3);
  });
});

describe("a Source requirement declared by the Template", () => {
  it("applies to its Mission types in both planning reads", async () => {
    const token = await seedProject(PROJECT_A, INHERITING);
    const f = await family(PROJECT_A, "F");
    await recipe(PROJECT_A, f, "Video recipe", "make_video", INHERITING);
    expect(await call(token, "list_mission_types")).toMatchObject([{ type: "make_video", sourceRequired: true }]);
    expect((await call(token, "list_production_recipes")).recipes).toMatchObject([{ sourceRequired: true }]);
  });
});

describe("list_mission_types and list_production_recipes: format and Source requirement", () => {
  it("returns contentType, platforms and sourceRequired per Mission type", async () => {
    const token = await seedProject(PROJECT_A);
    const types = await call(token, "list_mission_types");
    expect(types).toEqual([
      expect.objectContaining({ type: "internal_note", contentType: null, creative: true, platforms: [], sourceRequired: false }),
      expect.objectContaining({ type: "make_image", label: "Make image", contentType: "image", platforms: ["instagram"], sourceRequired: true }),
      expect.objectContaining({ type: "write_article", contentType: "article", platforms: [], sourceRequired: false }),
    ]);
  });

  it("never returns the old kind as a Content Type, on a Mission type or a recipe", async () => {
    const token = await seedProject(PROJECT_A);
    const f = await family(PROJECT_A, "F");
    await recipe(PROJECT_A, f, "Image recipe", "make_image");
    const types = await call(token, "list_mission_types");
    const out = await call(token, "list_production_recipes");
    for (const entry of [...types, ...out.recipes]) expect(entry).not.toHaveProperty("kind");
  });

  it("returns the origin of each recipe, and no Default: a Bundled Recipe is bundled, a Custom Recipe is custom", async () => {
    const token = await seedProject(PROJECT_A);
    const f = await family(PROJECT_A, "F");
    await t.run(async (ctx) => {
      await ctx.db.insert("productionRecipes", { instanceId: PROJECT_A, templateId: PLANNER, missionType: "make_image", name: "Bundled one", description: "d", bundledId: "freeform" } as never);
      await ctx.db.insert("productionRecipes", { instanceId: PROJECT_A, templateId: PLANNER, missionType: "make_image", name: "Other bundled", description: "d", bundledId: "other" } as never);
    });
    await recipe(PROJECT_A, f, "Mine", "make_image");
    const out = await call(token, "list_production_recipes");
    const by = (name: string) => out.recipes.find((r: { name: string }) => r.name === name);
    expect(by("Bundled one")).toMatchObject({ origin: "bundled" });
    expect(by("Other bundled")).toMatchObject({ origin: "bundled" });
    expect(by("Mine")).toMatchObject({ origin: "custom" });
    for (const recipe of out.recipes) expect(recipe).not.toHaveProperty("isDefault");
  });

  it("returns contentType and sourceRequired per recipe, keeping the existing fields", async () => {
    const token = await seedProject(PROJECT_A);
    const f = await family(PROJECT_A, "F");
    await recipe(PROJECT_A, f, "Image recipe", "make_image");
    await recipe(PROJECT_A, f, "Article recipe", "write_article");
    await recipe(PROJECT_A, f, "Orphan", "gone_type", "example/uninstalled");
    const out = await call(token, "list_production_recipes");
    const by = (name: string) => out.recipes.find((r: { name: string }) => r.name === name);
    expect(by("Image recipe")).toMatchObject({ contentType: "image", sourceRequired: true, missionType: "make_image" });
    expect(by("Article recipe")).toMatchObject({ contentType: "article", sourceRequired: false });
    expect(by("Orphan")).toMatchObject({ contentType: null, sourceRequired: false });
    expect(out).toHaveProperty("total", 3);
  });
});

describe("list_sources", () => {
  it("returns the documented fields without the full analysis", async () => {
    const token = await seedProject(PROJECT_A);
    const f = await family(PROJECT_A, "Hooks");
    const id = await source(PROJECT_A, "Post one", { scoring: { replicationScore: 0.8, productFit: 0.9 }, creativeFamilyId: f, summary: "A short summary" });
    const out = await call(token, "list_sources");
    expect(out.sources).toEqual([
      {
        sourceId: id, label: "Post one", origin: "https://example.com/p", status: "ready", capturedAt: 1000,
        summary: "A short summary", creativeFamily: { id: f, name: "Hooks" },
      },
    ]);
    expect(out.truncated).toBe(false);
    expect(JSON.stringify(out)).not.toContain("payload");
  });

  it("serves the newest captured first, whatever an old score says (ADR-101)", async () => {
    const token = await seedProject(PROJECT_A);
    await source(PROJECT_A, "middle", { capturedAt: 20 });
    await source(PROJECT_A, "old scored", { scoring: { replicationScore: 0.9 }, capturedAt: 10 });
    await source(PROJECT_A, "newest", { capturedAt: 30 });
    const out = await call(token, "list_sources");
    expect(out.sources.map((s: { label: string }) => s.label)).toEqual(["newest", "middle", "old scored"]);
    expect(out.sources[0]).not.toHaveProperty("produced");
    expect(out.sources[0]).not.toHaveProperty("selected");
  });

  it("serves the summary the owner corrected (ADR-101)", async () => {
    const token = await seedProject(PROJECT_A);
    const id = await source(PROJECT_A, "corrected", { summary: "The AI reading" });
    await t.run((ctx) => ctx.db.patch(id, { ownerId: OWNER.tokenIdentifier }));
    await t.withIdentity(OWNER).mutation(api.sources.correctMarketing, { sourceId: id, field: "summary", value: "What the post really says" });
    expect((await call(token, "list_sources")).sources[0].summary).toBe("What the post really says");
  });

  it("carries each Source's Performance as data, and nothing for a Source without one", async () => {
    const token = await seedProject(PROJECT_A);
    const measured = await source(PROJECT_A, "measured", { capturedAt: 20 });
    await t.run((ctx) => ctx.db.patch(measured, { performance: { views: 100, likes: 5, likeRate: 0.05 } }));
    await source(PROJECT_A, "unmeasured", { capturedAt: 10 });
    const out = await call(token, "list_sources");
    expect(out.sources.find((s: { label: string }) => s.label === "measured").performance).toEqual({ views: 100, likes: 5, likeRate: 0.05 });
    expect(out.sources.find((s: { label: string }) => s.label === "unmeasured")).not.toHaveProperty("performance");
  });

  it("filters by status (ready by default)", async () => {
    const token = await seedProject(PROJECT_A);
    await source(PROJECT_A, "ready one");
    await source(PROJECT_A, "failed one", { status: "failed" });
    expect((await call(token, "list_sources")).sources.map((s: { label: string }) => s.label)).toEqual(["ready one"]);
    expect((await call(token, "list_sources", { status: "failed" })).sources.map((s: { label: string }) => s.label)).toEqual(["failed one"]);
    await expect(call(token, "list_sources", { status: "bogus" })).rejects.toThrow(/status/);
  });

  it("bounds the page size", async () => {
    const token = await seedProject(PROJECT_A);
    for (let i = 0; i < 3; i++) await source(PROJECT_A, `s${i}`, { capturedAt: 100 + i });
    const small = await call(token, "list_sources", { limit: 2 });
    expect(small.sources).toHaveLength(2);
    expect(small.truncated).toBe(true);
    const huge = await call(token, "list_sources", { limit: 100000 });
    expect(huge.sources).toHaveLength(3);
  });

  it("never reads another Project's Sources", async () => {
    const token = await seedProject(PROJECT_A);
    await source(PROJECT_B, "other");
    expect((await call(token, "list_sources")).sources).toEqual([]);
  });
});

describe("list_planned_contents", () => {
  it("returns Planned Contents of the range, by date, with their documented fields", async () => {
    const token = await seedProject(PROJECT_A);
    const r = await recipe(PROJECT_A, await family(PROJECT_A, "F"), "R", "make_image");
    const late = await planned(PROJECT_A, r, "2026-12-20", { title: "late" });
    const early = await planned(PROJECT_A, r, "2026-12-05", { title: "early" });
    await planned(PROJECT_A, r, "2027-03-01", { title: "outside" });
    const out = await call(token, "list_planned_contents", { from: "2026-12-01", to: "2026-12-31" });
    expect(out.plannedContents.map((p: { title: string }) => p.title)).toEqual(["early", "late"]);
    expect(out.plannedContents[0]).toEqual({
      plannedContentId: early, planId: expect.any(String), contentType: "image", missionType: "make_image", recipeId: r, publishTargets: ["t1"],
      title: "early", brief: "b", plannedAt: "2026-12-05", publishAt: Date.UTC(2026, 11, 5, 9), cycleDay: 5, plannedTime: "09:00",
      decision: { ref: expect.stringMatching(/^C\d+-d1$/), kind: "maintain", statement: "Keep what works" }, rationale: "r", status: "approved", createdAt: 1,
    });
    expect(late).toBeTruthy();
    expect(out.truncated).toBe(false);
  });

  it("filters by status, and leaves out a draft content: it has no date before its cycle is approved", async () => {
    const token = await seedProject(PROJECT_A);
    const r = await recipe(PROJECT_A, await family(PROJECT_A, "F"), "R", "make_image");
    await planned(PROJECT_A, r, "2026-12-05", { status: "proposed", title: "p" });
    await planned(PROJECT_A, r, "2026-12-06", { status: "approved", title: "a" });
    const range = { from: "2026-12-01", to: "2026-12-31" };
    expect((await call(token, "list_planned_contents", range)).plannedContents.map((p: { title: string }) => p.title)).toEqual(["a"]);
    expect((await call(token, "list_planned_contents", { ...range, status: "proposed" })).plannedContents).toEqual([]);
    await expect(call(token, "list_planned_contents", { ...range, status: "x" })).rejects.toThrow(/status/);

    // A cancelled content (ADR-100) is listed as such, and can be asked for.
    await planned(PROJECT_A, r, "2026-12-07", { status: "cancelled", title: "c" });
    expect((await call(token, "list_planned_contents", range)).plannedContents.map((p: { status: string }) => p.status)).toEqual(["approved", "cancelled"]);
    expect((await call(token, "list_planned_contents", { ...range, status: "cancelled" })).plannedContents.map((p: { title: string }) => p.title)).toEqual(["c"]);
  });

  it("enforces the date range bounds and format", async () => {
    const token = await seedProject(PROJECT_A);
    await expect(call(token, "list_planned_contents", { from: "2026-12-01", to: "2027-12-01" })).rejects.toThrow(/at most/);
    await expect(call(token, "list_planned_contents", { from: "2026-12-10", to: "2026-12-01" })).rejects.toThrow(/before/);
    await expect(call(token, "list_planned_contents", { from: "12/01/2026", to: "2026-12-05" })).rejects.toThrow(/YYYY-MM-DD/);
    await expect(call(token, "list_planned_contents", { from: "2026-02-30", to: "2026-03-05" })).rejects.toThrow(/YYYY-MM-DD/);
    await expect(call(token, "list_planned_contents", { from: "2026-12-01" })).rejects.toThrow(/from and to/);
  });

  it("bounds the page size", async () => {
    const token = await seedProject(PROJECT_A);
    const r = await recipe(PROJECT_A, await family(PROJECT_A, "F"), "R", "make_image");
    for (const d of ["2026-12-01", "2026-12-02", "2026-12-03"]) await planned(PROJECT_A, r, d);
    const out = await call(token, "list_planned_contents", { from: "2026-12-01", to: "2026-12-31", limit: 2 });
    expect(out.plannedContents).toHaveLength(2);
    expect(out.truncated).toBe(true);
  });

  it("never reads another Project's Planned Contents", async () => {
    const token = await seedProject(PROJECT_A);
    await seedProject(PROJECT_B);
    const rb = await recipe(PROJECT_B, await family(PROJECT_B, "F"), "R", "make_image");
    await planned(PROJECT_B, rb, "2026-12-05");
    expect((await call(token, "list_planned_contents", { from: "2026-12-01", to: "2026-12-31" })).plannedContents).toEqual([]);
  });
});

describe("permissions", () => {
  it("lists the new tools read-only for a Template that declares them", async () => {
    const token = await seedProject(PROJECT_A);
    const response = await t.fetch("/internal-mcp", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    const tools = (await response.json()).result.tools as { name: string; annotations: { readOnlyHint: boolean } }[];
    expect(tools.map((x) => x.name).sort()).toEqual([...TOOLS].sort());
    expect(tools.every((x) => x.annotations.readOnlyHint)).toBe(true);
  });

  it("refuses an undeclared tool", async () => {
    const token = await seedProject(PROJECT_A, LIMITED);
    for (const name of ["list_sources", "list_planned_contents"]) expect((await (await raw(token, name)).json()).error.code).toBe(-32602);
  });

  it("refuses a call without a running Run", async () => {
    const token = await seedProject(PROJECT_A, PLANNER, "completed");
    expect((await raw(token, "list_sources")).status).toBe(403);
    expect((await raw(token, "list_planned_contents", { from: "2026-12-01", to: "2026-12-02" })).status).toBe(403);
  });
});
