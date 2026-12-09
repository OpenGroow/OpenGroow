import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";
import { insertInstance } from "./instance_fixture";
import { installTemplateRegistry, loadFixtureTemplate } from "./helpers/template_registry.helpers";

let restoreRegistry: () => void;

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../creative_family_delete.ts": () => import("../creative_family_delete.js"),
};

const INSTANCE_ID = "instance-delete";
const OTHER_INSTANCE_ID = "instance-delete-other";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-delete", subject: "owner-delete" };
const STRANGER = { name: "S", email: "s@example.com", tokenIdentifier: "test|stranger-delete", subject: "stranger-delete" };
const TEMPLATE_ID = "sources-fixture";

beforeEach(() => {
  restoreRegistry = installTemplateRegistry([INSTANCE_ID, OTHER_INSTANCE_ID], [loadFixtureTemplate(TEMPLATE_ID)]);
});
afterEach(() => {
  restoreRegistry();
});

type T = ReturnType<typeof convexTest>;

async function seed(t: T) {
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "j1", status: "running", createdAt: now, openclawId: INSTANCE_ID, updatedAt: now, userId: OWNER.subject });
    await insertInstance(ctx, { jobId: "j2", status: "running", createdAt: now, openclawId: OTHER_INSTANCE_ID, updatedAt: now, userId: STRANGER.subject });
  });
}

async function family(t: T, fields: Record<string, unknown> = {}, instanceId = INSTANCE_ID) {
  return await t.run(
    async (ctx) =>
      await ctx.db.insert("creativeFamilies", { instanceId, slug: `s-${Math.random()}`, name: "F", description: "d", ...fields } as never),
  );
}

async function sources(t: T, familyId: unknown, count: number, instanceId = INSTANCE_ID, ownerId = OWNER.subject) {
  await t.run(async (ctx) => {
    for (let i = 0; i < count; i++) {
      await ctx.db.insert("sources", {
        instanceId, ownerId, templateId: TEMPLATE_ID, sourceId: "keyword", label: "K", family: "search",
        status: "ready", origin: `o${i}`, capturedAt: i, createdAt: i, marketing: {}, analysis: {}, creativeFamilyId: familyId,
      } as never);
    }
  });
}

const countIn = (t: T, familyId: unknown) =>
  t.run(async (ctx) => (await ctx.db.query("sources").collect()).filter((s) => s.creativeFamilyId === familyId).length);

const unclassified = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("sources").collect()).filter((s) => s.creativeFamilyId === undefined).length);

describe("creative_family_delete.remove", () => {
  it("unassigns more than 100 Sources in batches and deletes the family only when none remain", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    const doomed = await family(t);
    const kept = await family(t);
    await sources(t, doomed, 230);
    await sources(t, kept, 2);
    const owner = t.withIdentity(OWNER);
    const args = { instanceId: INSTANCE_ID, familyId: doomed };

    const first = await owner.mutation(api.creative_family_delete.remove, args);
    expect(first.unassigned).toBe(100);
    expect(first.remaining).toBeGreaterThan(0);
    expect(await t.run((ctx) => ctx.db.get(doomed))).not.toBeNull();

    let last = first;
    let calls = 1;
    while (last.remaining > 0) {
      last = await owner.mutation(api.creative_family_delete.remove, args);
      calls++;
    }
    expect(calls).toBe(3);
    expect(await t.run((ctx) => ctx.db.get(doomed))).toBeNull();
    expect(await unclassified(t)).toBe(230);
    expect(await countIn(t, kept)).toBe(2);
    expect(await t.run(async (ctx) => (await ctx.db.query("sources").collect()).length)).toBe(232);
    // Already deleted: done, nothing else changes.
    expect(await owner.mutation(api.creative_family_delete.remove, args)).toEqual({ unassigned: 0, remaining: 0 });
  });

  it("unassigns the Sources of every owner of the Instance", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    const doomed = await family(t);
    await sources(t, doomed, 2);
    await sources(t, doomed, 3, INSTANCE_ID, OWNER.tokenIdentifier);
    const result = await t.withIdentity(OWNER).mutation(api.creative_family_delete.remove, { instanceId: INSTANCE_ID, familyId: doomed });
    expect(result).toEqual({ unassigned: 5, remaining: 0 });
    expect(await unclassified(t)).toBe(5);
  });

  it("clears the merge link of the families merged into the deleted one", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    const doomed = await family(t);
    const merged = await family(t, { status: "archived", mergedIntoId: doomed });
    await t.withIdentity(OWNER).mutation(api.creative_family_delete.remove, { instanceId: INSTANCE_ID, familyId: doomed });
    const after = (await t.run((ctx) => ctx.db.get(merged)))!;
    expect(after.mergedIntoId).toBeUndefined();
    expect(after.status).toBe("archived");
  });

  it("refuses another Instance's family and a stranger", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    const mine = await family(t);
    const foreign = await family(t, {}, OTHER_INSTANCE_ID);
    await sources(t, mine, 2);
    await expect(
      t.withIdentity(OWNER).mutation(api.creative_family_delete.remove, { instanceId: INSTANCE_ID, familyId: foreign }),
    ).rejects.toThrow();
    await expect(
      t.withIdentity(STRANGER).mutation(api.creative_family_delete.remove, { instanceId: INSTANCE_ID, familyId: mine }),
    ).rejects.toThrow();
    expect(await countIn(t, mine)).toBe(2);
    expect(await t.run((ctx) => ctx.db.get(foreign))).not.toBeNull();
  });
});
