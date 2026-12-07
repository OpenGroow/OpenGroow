import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../_generated/api";
import schema from "../schema";
import { offerTemplateUpdate } from "../template_registry_store";
import { applyStagedUpdate, installTemplatePackage } from "../template_install";
import { insertInstance } from "./instance_fixture";
import { readClawPackageFixture, withFile, type PackageFile } from "../../../packages/agent-templates/src/__fixtures__/claw-package";

// A Project keeps one Enrichment Agent when a Template changes under its Agents (ADR-095).
const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../commands.ts": () => import("../commands.js"),
  "../commands_node.ts": () => import("../commands_node.js"),
  "../jobs.ts": () => import("../jobs.js"),
};

const PROJECT = "project-enrichment-update";
const PLAIN = "@acme/studio";
const ENRICHER = "@acme/enricher";
type T = ReturnType<typeof convexTest>;

/** The studio fixture under `name`, with or without the `source_enrichment` Job. */
function template(name: string, version: string, enriches: boolean): PackageFile[] {
  let files = withFile(readClawPackageFixture("studio"), "package.json", JSON.stringify({ name, version, openclaw: { claw: "CLAW.md" } }));
  const content = (path: string) => files.find((f) => f.path === path)!.content;
  files = withFile(files, "CLAW.md", content("CLAW.md").replace("acme--studio", name.slice(1).replace("/", "--")));
  if (!enriches) return files;
  files = withFile(files, "CLAW.md", content("CLAW.md").replace("workspace:\n", "workspace:\n  files:\n    - source: workspace/jobs/enrich.md\n      path: jobs/enrich.md\n"));
  files = withFile(files, "workspace/jobs/enrich.md", "# Analyse\n");
  return withFile(files, "profiles/opengroow.yml", `${content("profiles/opengroow.yml")}\njobTypes:\n  - type: source_enrichment\n    agentsMd: jobs/enrich.md\n`);
}

const install = (t: T, files: PackageFile[]) => t.run((ctx) => installTemplatePackage(ctx, { projectId: PROJECT, files, origin: "hub" }));
const update = (t: T, files: PackageFile[]) =>
  t.run(async (ctx) => {
    const offered = await offerTemplateUpdate(ctx, { projectId: PROJECT, files, origin: "hub" });
    await applyStagedUpdate(ctx, PROJECT, offered.templateId, offered.version);
  });
const setAgent = (t: T, templateId: string, status: "active" | "inactive" = "active") =>
  t.mutation(internal.project_agents.upsert, { instanceId: PROJECT, templateId, status, workspaceKey: `ws-${templateId}`, openclawAgentName: "agent" });
const currentVersion = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("installedTemplates").collect()).find((row) => row.templateId === PLAIN && row.current)!.version);

async function setup() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-update", status: "running", createdAt: now, openclawId: PROJECT, updatedAt: now, userId: "owner" });
  });
  await install(t, template(PLAIN, "1.0.0", false));
  await install(t, template(ENRICHER, "1.0.0", true));
  await setAgent(t, PLAIN);
  await setAgent(t, ENRICHER);
  return t;
}

describe("a Template version that adds the source_enrichment Job to an active Agent", () => {
  it.each([
    ["applied as an update", update],
    ["installed directly", install],
  ])("is refused beside the Enrichment Agent when %s", async (_, apply) => {
    const t = await setup();
    await expect(apply(t, template(PLAIN, "2.0.0", true))).rejects.toThrow(/already has an active Enrichment Agent/);
    expect(await currentVersion(t)).toBe("1.0.0");
  });

  it("is accepted when no other Enrichment Agent is active", async () => {
    const t = await setup();
    await setAgent(t, ENRICHER, "inactive");
    await update(t, template(PLAIN, "2.0.0", true));
    expect(await currentVersion(t)).toBe("2.0.0");
  });

  it("does not hold back an update of the Enrichment Agent itself", async () => {
    const t = await setup();
    await expect(update(t, template(ENRICHER, "2.0.0", true))).resolves.toBeNull();
  });
});

describe("an Agent that already is the Enrichment Agent", () => {
  it("is never refused being activated again", async () => {
    const t = await setup();
    // Two of them, as an update could leave before it was refused.
    await setAgent(t, ENRICHER, "inactive");
    await update(t, template(PLAIN, "2.0.0", true));
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("projectAgents").collect()).find((agent) => agent.templateId === ENRICHER)!;
      await ctx.db.patch(row._id, { status: "active" });
    });
    for (const templateId of [PLAIN, ENRICHER]) {
      expect(await t.query(internal.project_agents.enrichmentConflict, { instanceId: PROJECT, templateId })).toBeNull();
    }
  });
});
