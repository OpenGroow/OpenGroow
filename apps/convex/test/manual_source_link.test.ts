import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import { insertInstance } from "./instance_fixture";
import { installTemplateRegistry, loadFixtureTemplate, repoPackageTemplate } from "./helpers/template_registry.helpers";

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../commands.ts": () => import("../commands.js"),
  "../commands_node.ts": () => import("../commands_node.js"),
  "../events.ts": () => import("../events.js"),
  "../instances.ts": () => import("../instances.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../sources.ts": () => import("../sources.js"),
  "../jobs.ts": () => import("../jobs.js"),
  "../manual_source_intake.ts": () => import("../manual_source_intake.js"),
  "../manual_source_link_node.ts": () => import("../manual_source_link_node.js"),
  "../source_enrichment_jobs.ts": () => import("../source_enrichment_jobs.js"),
  "../runs.ts": () => import("../runs.js"),
};

const INSTANCE = "project-manual-link";
const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|link-owner", subject: "link-owner" };
const STRANGER = { name: "Stranger", email: "stranger@example.com", tokenIdentifier: "test|link-stranger", subject: "link-stranger" };
const SHARE = "https://www.instagram.com/share/AbCdEf123";
const POST = "https://www.instagram.com/reel/ManualPost123/";
let restoreRegistry: () => void;
const fetchMock = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>();

const redirectTo = (location: string) => new Response(null, { status: 302, headers: { location } });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  restoreRegistry = installTemplateRegistry([INSTANCE], [loadFixtureTemplate("enrichment-fixture"), repoPackageTemplate("source")]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  restoreRegistry();
});

async function seed() {
  const t = convexTest(schema, modules);
  const now = new Date().toISOString();
  await t.run((ctx) => insertInstance(ctx, { jobId: "job-link", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: now, openclawId: INSTANCE, updatedAt: now, userId: OWNER.subject }));
  await t.mutation(internal.project_agents.upsert, { instanceId: INSTANCE, templateId: "enrichment-fixture", status: "active", workspaceKey: "workspace-example", openclawAgentName: "agent-example" });
  return t;
}

const allSources = (t: ReturnType<typeof convexTest>) => t.run((ctx) => ctx.db.query("sources").collect());
const submit = (t: ReturnType<typeof convexTest>, url: string, identity = OWNER) =>
  t.withIdentity(identity).action(api.manual_source_link_node.submitLink, { instanceId: INSTANCE, url });

describe("manual Source share link", () => {
  it("follows a share link to the publication and adds it without tracking parameters", async () => {
    const t = await seed();
    fetchMock.mockResolvedValueOnce(redirectTo(`${POST}?utm_source=share`));
    await expect(submit(t, SHARE)).resolves.toMatchObject({ duplicate: false });
    expect((await allSources(t)).map((s) => s.origin)).toEqual([POST]);
    await expect(submit(t, POST)).resolves.toMatchObject({ duplicate: true });
  });

  it("does not open a link that already identifies a publication", async () => {
    const t = await seed();
    await submit(t, POST);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never opens a host the platforms do not declare, directly or through a redirect", async () => {
    const t = await seed();
    await expect(submit(t, "https://example.com/share/1")).rejects.toThrow(/supported publication URL/i);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(redirectTo("https://example.com/reel/ManualPost123/"));
    await expect(submit(t, SHARE)).rejects.toThrow(/supported publication URL/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await allSources(t)).toHaveLength(0);
  });

  it("does not open anything for someone who does not own the Project", async () => {
    const t = await seed();
    await expect(submit(t, SHARE, STRANGER)).rejects.toThrow(/Forbidden/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says so when the link cannot be opened", async () => {
    const t = await seed();
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await expect(submit(t, SHARE)).rejects.toThrow(/could not open this link/i);
  });
});
