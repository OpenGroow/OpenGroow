import { insertInstance } from "./instance_fixture";
import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../brand_cores.ts": () => import("../brand_cores.js"),
  "../project_setup_checklist.ts": () => import("../project_setup_checklist.js"),
};

const PROJECT = "openclaw-setup-checklist";
const OTHER_PROJECT = "openclaw-setup-checklist-other";

const OWNER = { name: "Owner", email: "owner@example.com", tokenIdentifier: "test|setup-owner", subject: "setup-owner" };
const STRANGER = {
  name: "Stranger",
  email: "stranger@example.com",
  tokenIdentifier: "test|setup-stranger",
  subject: "setup-stranger",
};

async function seed() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    for (const openclawId of [PROJECT, OTHER_PROJECT]) {
      await insertInstance(ctx, {
        jobId: `job-${openclawId}`,
        status: "running",
        createdAt: now,
        openclawId,
        updatedAt: now,
        userId: OWNER.subject,
      });
    }
  });
  return { t, owner: t.withIdentity(OWNER) };
}

async function addAgent(t: ReturnType<typeof convexTest>, status: "activating" | "active" | "inactive") {
  const id = await t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert("projectAgents", {
      instanceId: PROJECT,
      templateId: "example/writer",
      status,
      mcpServerKeys: [],
      createdAt: now,
      updatedAt: now,
    });
  });
  return id;
}

describe("project_setup_checklist", () => {
  it("shows both items to do on a new Project", async () => {
    const { owner } = await seed();

    await expect(owner.query(api.project_setup_checklist.get, { instanceId: PROJECT })).resolves.toEqual({
      brandCoreDefined: false,
      agentActive: false,
      dismissed: false,
    });
  });

  it("checks the Brand Core once one field is filled, not for blank fields", async () => {
    const { owner } = await seed();

    await owner.mutation(api.brand_cores.upsert, { instanceId: PROJECT, audience: "  ", tone: "" });
    await expect(owner.query(api.project_setup_checklist.get, { instanceId: PROJECT })).resolves.toMatchObject({
      brandCoreDefined: false,
    });

    await owner.mutation(api.brand_cores.upsert, { instanceId: PROJECT, notes: "Seasonality matters" });
    await expect(owner.query(api.project_setup_checklist.get, { instanceId: PROJECT })).resolves.toMatchObject({
      brandCoreDefined: true,
    });
  });

  it("checks the Agent only once an Agent is active, not merely installed", async () => {
    const { t, owner } = await seed();

    const agent = await addAgent(t, "inactive");
    await expect(owner.query(api.project_setup_checklist.get, { instanceId: PROJECT })).resolves.toMatchObject({
      agentActive: false,
    });

    await t.run((ctx) => ctx.db.patch(agent, { status: "active" }));
    await expect(owner.query(api.project_setup_checklist.get, { instanceId: PROJECT })).resolves.toMatchObject({
      agentActive: true,
    });
  });

  it("dismisses the checklist for that Project only, storing nothing but the dismissal", async () => {
    const { t, owner } = await seed();

    await owner.mutation(api.project_setup_checklist.dismiss, { instanceId: PROJECT });

    await expect(owner.query(api.project_setup_checklist.get, { instanceId: PROJECT })).resolves.toMatchObject({
      dismissed: true,
    });
    await expect(owner.query(api.project_setup_checklist.get, { instanceId: OTHER_PROJECT })).resolves.toMatchObject({
      dismissed: false,
    });
    const settings = await t.run(async (ctx) => {
      const projects = await ctx.db.query("projects").collect();
      return projects.map((p) => p.settings ?? {});
    });
    expect(settings).toContainEqual({ setupChecklistDismissed: true });
    expect(settings).toContainEqual({});
  });

  it("keeps other Project settings when dismissing", async () => {
    const { t, owner } = await seed();
    await t.run(async (ctx) => {
      const project = (await ctx.db.query("projects").collect()).find((p) => p.projectId === PROJECT)!;
      await ctx.db.patch(project._id, { settings: { quota: 3 } });
    });

    await owner.mutation(api.project_setup_checklist.dismiss, { instanceId: PROJECT });

    const settings = await t.run(async (ctx) => {
      const project = (await ctx.db.query("projects").collect()).find((p) => p.projectId === PROJECT)!;
      return project.settings;
    });
    expect(settings).toEqual({ quota: 3, setupChecklistDismissed: true });
  });

  it("hides the checklist from, and refuses its dismissal to, someone else", async () => {
    const { t } = await seed();
    const stranger = t.withIdentity(STRANGER);

    await expect(stranger.query(api.project_setup_checklist.get, { instanceId: PROJECT })).resolves.toBeNull();
    await expect(stranger.mutation(api.project_setup_checklist.dismiss, { instanceId: PROJECT })).rejects.toThrow(
      "Forbidden",
    );
  });
});
