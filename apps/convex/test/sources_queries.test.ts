import { insertInstance } from "./instance_fixture";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";

import { installTemplateRegistry, loadFixtureTemplate } from "./helpers/template_registry.helpers";

let restoreRegistry: () => void;

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../sources.ts": () => import("../sources.js"),
};

const INSTANCE_ID = "instance-src";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|owner-src", subject: "owner-src" };
const STRANGER = { name: "S", email: "s@example.com", tokenIdentifier: "test|stranger-src", subject: "stranger-src" };
const TEMPLATE_ID = "sources-fixture";

beforeEach(() => {
  restoreRegistry = installTemplateRegistry([INSTANCE_ID], [loadFixtureTemplate(TEMPLATE_ID)]);
});
afterEach(() => {
  restoreRegistry();
});

async function seed(t: ReturnType<typeof convexTest>, rows: Array<Record<string, unknown>>) {
  return await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, {
      jobId: "job-src",
      status: "running",
      createdAt: now,
      openclawId: INSTANCE_ID,
      updatedAt: now,
      userId: OWNER.subject,
    });
    const ids = [];
    for (const [i, row] of rows.entries()) {
      ids.push(
        await ctx.db.insert("sources", {
          instanceId: INSTANCE_ID,
          ownerId: OWNER.subject,
          templateId: TEMPLATE_ID,
          sourceId: "keyword",
          label: "Keyword",
          family: "search",
          status: "ready",
          origin: "https://example.com",
          capturedAt: 1000 + i,
          createdAt: 1000 + i,
          marketing: {},
          analysis: { query: "x" },
          ...row,
        } as never),
      );
    }
    return ids;
  });
}

const FIRST_PAGE = { numItems: 50, cursor: null };

describe("sources.listByInstance", () => {
  it("lists the owner's Sources most-recently-added first, whatever their capture date", async () => {
    const t = convexTest(schema, modules);
    // "late" was captured first but ingested last (a drained backlog).
    await seed(t, [{ origin: "old" }, { origin: "new" }, { origin: "late", capturedAt: 1 }]);
    const result = await t
      .withIdentity(OWNER)
      .query(api.sources.listByInstance, { instanceId: INSTANCE_ID, paginationOpts: FIRST_PAGE });
    expect(result.page.map((r) => r.origin)).toEqual(["late", "new", "old"]);
    expect(result.isDone).toBe(true);
  });

  it("leaves another owner's Sources out of the page", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [{ origin: "mine" }, { origin: "theirs", ownerId: STRANGER.subject }]);
    const result = await t
      .withIdentity(OWNER)
      .query(api.sources.listByInstance, { instanceId: INSTANCE_ID, paginationOpts: FIRST_PAGE });
    expect(result.page.map((r) => r.origin)).toEqual(["mine"]);
  });

  it("returns an empty finished page for a stranger", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [{}]);
    const result = await t
      .withIdentity(STRANGER)
      .query(api.sources.listByInstance, { instanceId: INSTANCE_ID, paginationOpts: FIRST_PAGE });
    expect(result.page).toEqual([]);
    expect(result.isDone).toBe(true);
  });

  it("pages through more than one page with a cursor, without repeats", async () => {
    const t = convexTest(schema, modules);
    await seed(t, Array.from({ length: 5 }, (_, i) => ({ origin: `o${i}` })));
    const first = await t
      .withIdentity(OWNER)
      .query(api.sources.listByInstance, { instanceId: INSTANCE_ID, paginationOpts: { numItems: 2, cursor: null } });
    expect(first.page.map((r) => r.origin)).toEqual(["o4", "o3"]);
    expect(first.isDone).toBe(false);
    const second = await t.withIdentity(OWNER).query(api.sources.listByInstance, {
      instanceId: INSTANCE_ID,
      paginationOpts: { numItems: 2, cursor: first.continueCursor },
    });
    expect(second.page.map((r) => r.origin)).toEqual(["o2", "o1"]);
    const third = await t.withIdentity(OWNER).query(api.sources.listByInstance, {
      instanceId: INSTANCE_ID,
      paginationOpts: { numItems: 2, cursor: second.continueCursor },
    });
    expect(third.page.map((r) => r.origin)).toEqual(["o0"]);
    expect(third.isDone).toBe(true);
  });

});

/** Every page of `listByInstance` from the first, two rows at a time. */
async function allPages(t: ReturnType<typeof convexTest>, args: Record<string, unknown>, paginationOpts: Record<string, unknown> = {}) {
  const pages: string[][] = [];
  let cursor: string | null = null;
  for (;;) {
    const result: { page: Array<{ origin: string }>; isDone: boolean; continueCursor: string } = await t.withIdentity(OWNER).query(api.sources.listByInstance, {
      instanceId: INSTANCE_ID,
      ...args,
      paginationOpts: { numItems: 2, cursor, ...paginationOpts },
    } as never);
    pages.push(result.page.map((r) => r.origin));
    if (result.isDone) return pages;
    cursor = result.continueCursor;
  }
}

describe("sources.listByInstance sorts (ADR-102)", () => {
  it.each([
    ["views", "views"],
    ["engagementRate", "engagementRate"],
    ["shareRate", "shareRate"],
    ["saveRate", "saveRate"],
  ] as const)("orders by %s, highest first, beyond the first page, missing values last", async (sort, key) => {
    const t = convexTest(schema, modules);
    await seed(t, [
      { origin: "mid", performance: { [key]: 5 } },
      { origin: "none", performance: {} },
      { origin: "top", performance: { [key]: 30 } },
      { origin: "unprojected" },
      { origin: "low", performance: { [key]: 0 } },
    ]);
    const pages = await allPages(t, { sort });
    expect(pages.flat().slice(0, 3)).toEqual(["top", "mid", "low"]);
    expect(new Set(pages.flat().slice(3))).toEqual(new Set(["none", "unprojected"]));
    expect(pages[0]).toHaveLength(2);
  });

  it.each(["collected", "views", "engagementRate", "shareRate", "saveRate"] as const)("applies the status, Source type and Agent filters across pages when sorted by %s", async (sort) => {
    const t = convexTest(schema, modules);
    const match = { status: "failed", sourceId: "instagram-reel", templateId: "@opengroow/social" };
    const value = (n: number) => ({ performance: { [sort === "collected" ? "views" : sort]: n } });
    await seed(t, [
      { ...match, origin: "m1", ...value(10) },
      { ...match, status: "ready", origin: "wrong-status", ...value(99) },
      { ...match, sourceId: "tiktok-post", origin: "wrong-type", ...value(98) },
      { ...match, templateId: "@opengroow/seo", origin: "wrong-agent", ...value(97) },
      { ...match, origin: "m2", ...value(30) },
      { ...match, ownerId: STRANGER.subject, origin: "theirs", ...value(96) },
      { ...match, origin: "m3", ...value(20) },
    ]);
    const origins = (await allPages(t, { sort, ...match })).flat();
    expect(origins).toEqual(sort === "collected" ? ["m3", "m2", "m1"] : ["m2", "m3", "m1"]);
  });

  it("returns short and empty pages before the end when a filter skips most rows, and isDone only at the end", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [
      { origin: "match-old", status: "failed" },
      ...Array.from({ length: 6 }, (_, i) => ({ origin: `ready-${i}` })),
      { origin: "match-new", status: "failed" },
    ]);
    const pages = await allPages(t, { status: "failed" }, { maximumRowsRead: 3 });
    expect(pages.flat()).toEqual(["match-new", "match-old"]);
    expect(pages.slice(0, -1).some((page) => page.length === 0)).toBe(true);
  });

  it("serves no raw capture in a page", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [{ raw: "x", rawData: "y" }]);
    const [row] = (await t.withIdentity(OWNER).query(api.sources.listByInstance, { instanceId: INSTANCE_ID, paginationOpts: FIRST_PAGE })).page;
    expect(row).not.toHaveProperty("raw");
    expect(row).not.toHaveProperty("rawData");
    expect(row).toHaveProperty("thumbnailUrl", null);
  });

  it("orders by collection date by default", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [{ origin: "old", performance: { views: 100 } }, { origin: "new", performance: { views: 1 } }]);
    expect((await allPages(t, {})).flat()).toEqual(["new", "old"]);
  });
});

describe("sources.listByInstance summary search (ADR-102)", () => {
  it("finds matching summaries across several pages, with the status, Source type and Agent filters, for the owner only", async () => {
    const t = convexTest(schema, modules);
    const match = { status: "failed", sourceId: "instagram-reel", templateId: "@opengroow/social" };
    const about = (summary: string) => ({ marketing: { summary } });
    await seed(t, [
      { ...match, origin: "m1", ...about("A pricing teardown for founders") },
      { ...match, origin: "other-topic", ...about("A morning routine") },
      { ...match, status: "ready", origin: "wrong-status", ...about("pricing") },
      { ...match, sourceId: "tiktok-post", origin: "wrong-type", ...about("pricing") },
      { ...match, templateId: "@opengroow/seo", origin: "wrong-agent", ...about("pricing") },
      { ...match, ownerId: STRANGER.subject, origin: "theirs", ...about("pricing") },
      { ...match, origin: "m2", ...about("Pricing pages that convert") },
      { ...match, origin: "m3", ...about("Why pricing anchors work") },
    ]);
    const pages = await allPages(t, { search: "pricing", sort: "views", ...match });
    expect(pages.length).toBeGreaterThan(1);
    expect(new Set(pages.flat())).toEqual(new Set(["m1", "m2", "m3"]));
  });

  it("caps a search page even when the client requests a larger page", async () => {
    const t = convexTest(schema, modules);
    await seed(t, Array.from({ length: 10 }, (_, index) => ({ origin: String(index), marketing: { summary: "Pricing" } })));
    const args = { instanceId: INSTANCE_ID, search: "pricing" };
    const q = t.withIdentity(OWNER);
    const first = await q.query(api.sources.listByInstance, { ...args, paginationOpts: FIRST_PAGE });
    expect(first.page).toHaveLength(4);
    expect(first.isDone).toBe(false);
    const second = await q.query(api.sources.listByInstance, { ...args, paginationOpts: { ...FIRST_PAGE, cursor: first.continueCursor } });
    expect(second.page).toHaveLength(4);
    expect(new Set([...first.page, ...second.page].map((row) => row._id)).size).toBe(8);
    const requestedRange = await q.query(api.sources.listByInstance, {
      ...args, paginationOpts: { ...FIRST_PAGE, endCursor: second.continueCursor },
    });
    expect(requestedRange.page).toHaveLength(4);
  });

  it("lists in the chosen sort when the search is blank", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [{ origin: "old" }, { origin: "new" }]);
    expect((await allPages(t, { search: "  " })).flat()).toEqual(["new", "old"]);
  });
});

describe("sources.filterOptions", () => {
  it("lists historical Agent and Source type identifiers once, scoped to the owner", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [
      {},
      { templateId: "retired-agent", sourceId: "retired-type" },
      { templateId: "retired-agent", sourceId: "retired-type" },
      { templateId: "other-owner", sourceId: "other-type", ownerId: STRANGER.subject },
      { templateId: "other-project", sourceId: "outside-type", instanceId: "other-instance" },
    ]);
    const q = t.withIdentity(OWNER);
    const options = { instanceId: INSTANCE_ID, field: "templateId" as const };
    const first = await q.query(api.sources.filterOptions, { ...options, paginationOpts: { cursor: null, numItems: 1 } });
    expect(first.page).toEqual(["retired-agent"]);
    expect(first.isDone).toBe(false);
    const second = await q.query(api.sources.filterOptions, { ...options, paginationOpts: { ...FIRST_PAGE, cursor: first.continueCursor } });
    expect(second.page).toEqual([TEMPLATE_ID]);
    expect(second.isDone).toBe(true);
    const sourceTypes = await q.query(api.sources.filterOptions, { ...options, field: "sourceId", paginationOpts: FIRST_PAGE });
    expect(sourceTypes.page).toEqual(["keyword", "retired-type"]);
    const stranger = await t.withIdentity(STRANGER).query(api.sources.filterOptions, { ...options, paginationOpts: FIRST_PAGE });
    expect(stranger.page).toEqual([]);
  });
});

describe("sources.listFamilies", () => {
  it("lists the distinct families of the owner's Sources, sorted", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [
      { family: "social-video" },
      { family: "search" },
      { family: "search" },
      { family: "zzz-theirs", ownerId: STRANGER.subject },
    ]);
    expect(await t.withIdentity(OWNER).query(api.sources.listFamilies, { instanceId: INSTANCE_ID })).toEqual([
      "search",
      "social-video",
    ]);
  });

  it("returns nothing for a stranger", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [{}]);
    expect(await t.withIdentity(STRANGER).query(api.sources.listFamilies, { instanceId: INSTANCE_ID })).toEqual([]);
  });
});

describe("sources.get", () => {
  it("returns the Source with its declared analysis schema", async () => {
    const t = convexTest(schema, modules);
    const [id] = await seed(t, [{}]);
    const result = await t.withIdentity(OWNER).query(api.sources.get, { sourceId: id as never });
    expect(result?.source.origin).toBe("https://example.com");
    expect(result?.analysisSchema).toMatchObject({ type: "object" });
  });

  it("returns a null schema when the Template no longer declares the Source", async () => {
    const t = convexTest(schema, modules);
    const [id] = await seed(t, [{ sourceId: "gone" }]);
    const result = await t.withIdentity(OWNER).query(api.sources.get, { sourceId: id as never });
    expect(result?.analysisSchema).toBeNull();
  });

  it("returns the Agent's workspaceKey (for the Run link), null when the Agent is gone", async () => {
    const t = convexTest(schema, modules);
    const [id] = await seed(t, [{}]);
    expect((await t.withIdentity(OWNER).query(api.sources.get, { sourceId: id as never }))?.workspaceKey).toBeNull();
    await t.run((ctx) =>
      ctx.db.insert("projectAgents", {
        instanceId: INSTANCE_ID, templateId: TEMPLATE_ID, status: "active", workspaceKey: "ws-1",
        mcpServerKeys: [], createdAt: 1, updatedAt: 1,
      }),
    );
    expect((await t.withIdentity(OWNER).query(api.sources.get, { sourceId: id as never }))?.workspaceKey).toBe("ws-1");
  });

  it("returns null for a stranger", async () => {
    const t = convexTest(schema, modules);
    const [id] = await seed(t, [{}]);
    expect(await t.withIdentity(STRANGER).query(api.sources.get, { sourceId: id as never })).toBeNull();
  });
});

describe("sources.retry", () => {
  it("puts a failed Source back to processing", async () => {
    const t = convexTest(schema, modules);
    const [id] = await seed(t, [{ status: "failed" }]);
    await t.withIdentity(OWNER).mutation(api.sources.retry, { sourceId: id as never });
    const row = await t.run((ctx) => ctx.db.get(id as never));
    expect((row as { status: string }).status).toBe("processing");
  });

  it.each(["unavailable", "ready", "processing"])("refuses a %s Source", async (status) => {
    const t = convexTest(schema, modules);
    const [id] = await seed(t, [{ status }]);
    await expect(t.withIdentity(OWNER).mutation(api.sources.retry, { sourceId: id as never })).rejects.toThrow(
      "Only a failed Source can be retried",
    );
  });

  it("refuses a stranger", async () => {
    const t = convexTest(schema, modules);
    const [id] = await seed(t, [{ status: "failed" }]);
    await expect(t.withIdentity(STRANGER).mutation(api.sources.retry, { sourceId: id as never })).rejects.toThrow(
      "Forbidden",
    );
  });
});

describe("sources.removeMany", () => {
  it("deletes the owner's Sources and reports how many", async () => {
    const t = convexTest(schema, modules);
    const [a, b, c] = await seed(t, [{ origin: "a" }, { origin: "b" }, { origin: "c" }]);
    const result = await t.withIdentity(OWNER).mutation(api.sources.removeMany, { sourceIds: [a!, c!, a!] });
    expect(result).toEqual({ removed: 2 });
    const left = await t.run((ctx) => ctx.db.query("sources").collect());
    expect(left.map((s) => s._id)).toEqual([b]);
  });

  it("skips an id that no longer exists", async () => {
    const t = convexTest(schema, modules);
    const [a] = await seed(t, [{}]);
    await t.withIdentity(OWNER).mutation(api.sources.removeMany, { sourceIds: [a!] });
    const again = await t.withIdentity(OWNER).mutation(api.sources.removeMany, { sourceIds: [a!] });
    expect(again).toEqual({ removed: 0 });
  });

  it("deletes nothing when one id belongs to someone else", async () => {
    const t = convexTest(schema, modules);
    const [mine, theirs] = await seed(t, [{ origin: "mine" }, { origin: "theirs", ownerId: STRANGER.subject }]);
    await expect(
      t.withIdentity(OWNER).mutation(api.sources.removeMany, { sourceIds: [mine!, theirs!] }),
    ).rejects.toThrow("Forbidden");
    expect(await t.run((ctx) => ctx.db.query("sources").collect())).toHaveLength(2);
  });

  it("rejects a stranger", async () => {
    const t = convexTest(schema, modules);
    const [a] = await seed(t, [{}]);
    await expect(
      t.withIdentity(STRANGER).mutation(api.sources.removeMany, { sourceIds: [a!] }),
    ).rejects.toThrow();
    expect(await t.run((ctx) => ctx.db.query("sources").collect())).toHaveLength(1);
  });

  it("rejects more Sources than one call may delete", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t, Array.from({ length: 101 }, (_, i) => ({ origin: `o${i}` })));
    await expect(t.withIdentity(OWNER).mutation(api.sources.removeMany, { sourceIds: ids as never })).rejects.toThrow("At most 100");
  });
});
