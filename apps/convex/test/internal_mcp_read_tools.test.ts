import { insertInstance } from "./instance_fixture";
import { beforeEach, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";
import { generateAgentToken } from "../internal_mcp/agent_token";
import { installPostiz } from "./postiz_fixture";
import { installAnalyticsAdapter, POSTIZ_ANALYTICS } from "./analytics_fixture";
import { fixtureTemplate, useTemplateRegistry } from "./helpers/template_registry.helpers";

// Issue #114: the Internal MCP's read tools (analytics summary, Publications, Missions, Brand Core), over HTTP.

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
  "../publishers.ts": () => import("../publishers.js"),
  "../instances.ts": () => import("../instances.js"),
};

const PROJECT_A = "project-a";
const PROJECT_B = "project-b";
const STRATEGIST = "example/strategist";
const LIMITED = "example/limited";
const WRITER = "example/writer";
const OWNER = { name: "Owner", email: "o@e.com", tokenIdentifier: "test|owner", subject: "owner" };
const DAY = 24 * 3_600_000;
const HOUR = 3_600_000;
const ALL_TOOLS = ["get_analytics_summary", "list_publications", "list_recent_missions", "get_brand_core"];

const internalServer = (tools: string[]) => ({ name: "opengroow", transport: "streamable-http", url: "", internal: { tools } });

useTemplateRegistry(
  [PROJECT_A, PROJECT_B],
  [
    fixtureTemplate(STRATEGIST, { mcpServers: [internalServer(ALL_TOOLS)] }),
    fixtureTemplate(LIMITED, { mcpServers: [internalServer(["get_brand_core"])] }),
    fixtureTemplate(WRITER),
  ],
);

async function seedProject(t: ReturnType<typeof convexTest>, projectId: string, templateId = STRATEGIST) {
  const token = generateAgentToken(projectId, templateId);
  await t.run(async (ctx) => {
    const now = Date.now();
    if (templateId === STRATEGIST) {
      await insertInstance(ctx, { jobId: `job-${projectId}`, status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: new Date().toISOString(), openclawId: projectId, updatedAt: new Date().toISOString(), userId: OWNER.tokenIdentifier });
    }
    await ctx.db.insert("projectAgents", { instanceId: projectId, templateId, status: "active", mcpServerKeys: ["opengroow"], config: { apiKey: token }, createdAt: now, updatedAt: now });
    const missionId = await ctx.db.insert("missions", { ownerId: "owner", instanceId: projectId, templateId, type: "report", payload: {}, status: "doing", createdAt: now, updatedAt: now });
    // The Run started after everything the test seeds: tools read as of its start.
    await ctx.db.insert("runs", { missionId, ownerId: "owner", instanceId: projectId, templateId, agentName: "a", sessionKey: `s-${projectId}-${templateId}`, status: "running", createdAt: now + HOUR, updatedAt: now });
  });
  return token;
}

function call(t: ReturnType<typeof convexTest>, token: string, name: string, args: unknown = {}) {
  return t.fetch("/internal-mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
}
async function result(t: ReturnType<typeof convexTest>, token: string, name: string, args: unknown = {}) {
  const body = await (await call(t, token, name, args)).json();
  return JSON.parse(body.result.content[0].text);
}

let t: ReturnType<typeof convexTest>;
beforeEach(() => {
  t = convexTest(schema, modules);
});

describe("Internal MCP read tools: declaration", () => {
  it("lists the four tools for a Template that declares them, read-only", async () => {
    const token = await seedProject(t, PROJECT_A);
    const response = await t.fetch("/internal-mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const tools = (await response.json()).result.tools as { name: string; annotations: { readOnlyHint: boolean } }[];
    expect(tools.map((tool) => tool.name).sort()).toEqual([...ALL_TOOLS].sort());
    expect(tools.every((tool) => tool.annotations.readOnlyHint)).toBe(true);
  });

  it("refuses each tool to a Template that did not declare it", async () => {
    await seedProject(t, PROJECT_A);
    const token = await seedProject(t, PROJECT_A, LIMITED);
    for (const name of ["get_analytics_summary", "list_publications", "list_recent_missions"]) {
      expect((await (await call(t, token, name)).json()).error.code).toBe(-32602);
    }
    expect((await (await call(t, token, "get_brand_core")).json()).result).toBeDefined();
  });
});

describe("the analytics tools read cycles, never a free period", () => {
  it("takes a required cycleId and no days, from, to, groupBy or recipeId", async () => {
    const token = await seedProject(t, PROJECT_A);
    const response = await t.fetch("/internal-mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const tools = (await response.json()).result.tools as { name: string; inputSchema: { properties: Record<string, unknown>; required?: string[] } }[];
    for (const name of ["get_analytics_summary", "list_publications"]) {
      const { properties, required } = tools.find((tool) => tool.name === name)!.inputSchema;
      expect(required).toEqual(["cycleId"]);
      for (const gone of ["days", "from", "to", "groupBy", "recipeId"]) expect(properties).not.toHaveProperty(gone);
    }
  });

  it("refuses a call without a cycle, readably", async () => {
    const token = await seedProject(t, PROJECT_A);
    for (const name of ["get_analytics_summary", "list_publications"]) {
      const body = await (await call(t, token, name, { days: 30 })).json();
      expect(body.result.isError).toBe(true);
      expect(body.result.content[0].text).toMatch(/cycleId is required/);
    }
  });
});

describe("list_recent_missions", () => {
  async function mission(projectId: string, fields: Record<string, unknown>) {
    await t.run(async (ctx) => {
      await ctx.db.insert("missions", { ownerId: "owner", instanceId: projectId, templateId: WRITER, type: "create_article", payload: {}, status: "done", createdAt: 1, updatedAt: 1, ...fields } as never);
    });
  }

  it("returns recent Missions with status and outcome, newest first, and never another Project's", async () => {
    const token = await seedProject(t, PROJECT_A);
    await seedProject(t, PROJECT_B);
    // The Agent's own running Mission is of this Project too: it is the newest, so leave it out of the page.
    await mission(PROJECT_A, { name: "Older", updatedAt: 10, lastResult: { status: "success", summary: "Wrote it" } });
    await mission(PROJECT_A, { name: "Broken", status: "failed", updatedAt: 2_000_000_000_000, errorMessage: "boom", lastResult: { status: "failed", summary: "It failed", error: { code: "x", message: "boom" } } });
    await mission(PROJECT_B, { name: "Not mine", updatedAt: 3_000_000_000_000 });
    const all = await result(t, token, "list_recent_missions", { limit: 50 });
    expect(JSON.stringify(all)).not.toContain("Not mine");
    expect(all.map((m: { name?: string }) => m.name).filter(Boolean)).toEqual(["Broken", "Older"]);
    const broken = all.find((m: { name?: string }) => m.name === "Broken");
    expect(broken).toMatchObject({ type: "create_article", status: "failed", outcome: { summary: "It failed", error: "boom" } });
    expect(all.find((m: { name?: string }) => m.name === "Older")).toMatchObject({ status: "done", outcome: { summary: "Wrote it" } });
    expect(await result(t, token, "list_recent_missions", { limit: 1 })).toHaveLength(1);
  });
});

describe("get_brand_core", () => {
  it("returns the Project's Brand Core, and null when it has none", async () => {
    const token = await seedProject(t, PROJECT_A);
    expect(await result(t, token, "get_brand_core")).toBeNull();
    await t.run(async (ctx) => {
      await ctx.db.insert("brandCores", { instanceId: PROJECT_A, audience: "Founders", tone: "Direct", updatedAt: 5 });
      await ctx.db.insert("brandCores", { instanceId: PROJECT_B, audience: "Other", updatedAt: 5 });
    });
    expect(await result(t, token, "get_brand_core")).toEqual({ audience: "Founders", tone: "Direct", updatedAt: 5 });
  });
});
