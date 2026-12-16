import { afterEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import { installPostiz } from "./postiz_fixture";
import { insertInstance } from "./instance_fixture";
import { fixtureTemplate, useTemplateRegistry } from "./helpers/template_registry.helpers";
import { D1 } from "./helpers/decisions.helpers";

vi.mock("../publisher/load_node.js", async () => (await import("./postiz_fixture")).postizLoaderModule);

// Issue #19, ADR-069: an optional `publishAt` on a Mission schedules the post in
// Postiz (Publication `scheduled`); Convex polls the adapter and moves it to
// `published`. Public Convex functions only; Postiz HTTP is faked.

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../commands.ts": () => import("../commands.js"),
  "../events.ts": () => import("../events.js"),
  "../instances.ts": () => import("../instances.js"),
  "../missions.ts": () => import("../missions.js"),
  "../missions_node.ts": () => import("../missions_node.js"),
  "../publications.ts": () => import("../publications.js"),
  "../publication_polling.ts": () => import("../publication_polling.js"),
  "../publisher_node.ts": () => import("../publisher_node.js"),
  "../publishers.ts": () => import("../publishers.js"),
  "../publication_polling_node.ts": () => import("../publication_polling_node.js"),
  "../runs.ts": () => import("../runs.js"),
  "../schedules.ts": () => import("../schedules.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
};

const INSTANCE_ID = "openclaw-pub-schedule";
const TEMPLATE_ID = "@test/image-maker";
const OWNER = { name: "Owner", email: "o@e.com", tokenIdentifier: "test|pubs", subject: "pubs-owner" };
const OTHER = { name: "Other", email: "x@e.com", tokenIdentifier: "test|pubs-x", subject: "pubs-other" };

const imageTemplate = fixtureTemplate(TEMPLATE_ID, {
  missionTypes: [
    {
      type: "make_image",
      publish: { kind: "image" },
      review: {
        kind: "image",
        service: "workspace",
        actions: [
          { key: "approve", label: "Approve", requiredStatus: "to_validate", transition: "approved" },
          { key: "publish", label: "Publish", requiredStatus: "approved", transition: "done" },
        ],
      },
    },
  ],
} as never);
const plainTemplate = fixtureTemplate("@test/plain", {
  missionTypes: [
    {
      type: "make_plain",
      review: {
        kind: "image",
        service: "workspace",
        actions: [{ key: "publish", label: "Publish", requiredStatus: "approved", transition: "done" }],
      },
    },
  ],
} as never);
useTemplateRegistry([INSTANCE_ID], [imageTemplate, plainTemplate]);

const PUBLISHABLE = { kind: "image", imageUrl: "https://cdn.example.com/i.png", caption: "Hello world" };

async function seed(opts: { map?: boolean; payload?: Record<string, unknown>; templateId?: string; type?: string } = {}) {
  const t = convexTest(schema, modules);
  await installPostiz(t);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, {
      jobId: `job-${INSTANCE_ID}`,
      status: "running",
      createdAt: now,
      openclawId: INSTANCE_ID,
      updatedAt: now,
      userId: OWNER.subject,
    });
  });
  const owner = t.withIdentity(OWNER);
  await owner.mutation(api.publishers.save, {
    instanceId: INSTANCE_ID,
    adapter: "postiz",
    url: "https://postiz.example.com",
    apiKey: "secret",
  });
  if (opts.map !== false) {
    await owner.mutation(api.publishers.addChannel, {
      adapter: "postiz",
      instanceId: INSTANCE_ID,
      channelId: "ch-1",
      channelName: "My IG",
      channelService: "instagram",
      channelProfile: "love_youmake",
    });
  }
  const now = Date.now();
  const missionId = await t.run(async (ctx) =>
    ctx.db.insert("missions", {
      ownerId: OWNER.subject,
      instanceId: INSTANCE_ID,
      templateId: opts.templateId ?? TEMPLATE_ID,
      type: opts.type ?? "make_image",
      payload: opts.payload ?? { publishTargets: ["instagram:love_youmake"] },
      status: "approved",
      lastResult: {
        status: "needs_human_review",
        summary: "Ready",
        reviewQuestions: [],
        artifact: { external: { service: "media", id: "42" }, publishable: PUBLISHABLE },
      },
      createdAt: now,
      updatedAt: now,
    } as never),
  );
  return { t, owner, missionId };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fake Postiz. `postsResponse` answers `POST /posts`. */
function stubPostiz(postsResponse: () => Response = () => json([{ postId: "post-1", integration: "ch-1" }])) {
  const fn = vi.fn(async (url: unknown, init?: RequestInit) => {
    const path = String(url).replace("https://postiz.example.com/api/public/v1/", "");
    if (path === "integrations") return json([{ id: "ch-1", name: "My IG", identifier: "instagram" }]);
    if (path === "upload-from-url") return json({ id: "media-1", path: "https://postiz.example.com/uploads/i.png" });
    if (path === "posts" && init?.method === "POST") return postsResponse();
    return json({ error: "unexpected " + path }, 404);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
/** Adds Postiz's `GET /posts` listing (the poll) on top of the base fake. */
function stubPostizListing(state: string | (() => Response), extra: Record<string, unknown> = {}) {
  const base = stubPostiz();
  const listing = vi.fn(async (url: unknown) => {
    void url;
    return typeof state === "function"
      ? state()
      : json({ posts: [{ id: "post-1", state, publishDate: new Date().toISOString(), ...extra }] });
  });
  vi.stubGlobal("fetch", (url: unknown, init?: RequestInit) =>
    String(url).includes("/api/public/v1/posts?") && !init?.method ? listing(url) : base(url, init),
  );
  return listing;
}

const postedBody = (fn: ReturnType<typeof stubPostiz>) => {
  const call = fn.mock.calls.find(([url]) => String(url).endsWith("/posts"));
  return call ? JSON.parse(String((call[1] as RequestInit).body)) : undefined;
};

afterEach(() => {
  vi.unstubAllGlobals();
});


const HOUR = 3_600_000;

describe("publishAt", () => {
  it("without publishAt publishes immediately", async () => {
    const { owner, missionId } = await seed();
    const postiz = stubPostiz();
    await owner.action(api.missions_node.performReviewAction, { missionId, actionKey: "publish" });
    expect(postedBody(postiz).type).toBe("now");
    const [p] = await owner.query(api.publications.listForMission, { missionId });
    expect(p.status).toBe("published");
  });

  it("with a future publishAt yields a scheduled Publication and a schedule post in Postiz", async () => {
    const publishAt = Date.now() + 2 * HOUR;
    const { owner, missionId } = await seed({ payload: { publishTargets: ["instagram:love_youmake"], publishAt } });
    const postiz = stubPostiz();

    await owner.action(api.missions_node.performReviewAction, { missionId, actionKey: "publish" });

    const body = postedBody(postiz);
    expect(body.type).toBe("schedule");
    expect(body.date).toBe(new Date(publishAt).toISOString());
    const [p] = await owner.query(api.publications.listForMission, { missionId });
    expect(p).toMatchObject({ status: "scheduled", externalId: "post-1", scheduledAt: publishAt });
    expect((await owner.query(api.missions.get, { missionId }))?.status).toBe("approved");
  });
});

describe("editing publishAt at review", () => {
  it("lets the owner set it, schedules accordingly, and clear it back to immediate", async () => {
    const { owner, missionId } = await seed();
    const publishAt = Date.now() + 5 * HOUR;
    await owner.mutation(api.publications.setPublishAt, { missionId, publishAt });
    expect((await owner.query(api.missions.get, { missionId }))?.payload).toMatchObject({ publishTargets: ["instagram:love_youmake"], publishAt });
    const review = await owner.action(api.missions_node.getReview, { missionId });
    expect(review.publish?.publishAt).toBe(publishAt);

    await owner.mutation(api.publications.setPublishAt, { missionId, publishAt: null });
    expect(((await owner.query(api.missions.get, { missionId }))?.payload as Record<string, unknown>).publishAt).toBeUndefined();
    const postiz = stubPostiz();
    await owner.action(api.missions_node.performReviewAction, { missionId, actionKey: "publish" });
    expect(postedBody(postiz).type).toBe("now");
  });

  it("cannot be edited by someone else", async () => {
    const { t, missionId } = await seed();
    await expect(
      t.withIdentity(OTHER).mutation(api.publications.setPublishAt, { missionId, publishAt: Date.now() + HOUR }),
    ).rejects.toThrow();
  });

  it("refuses a past date at review", async () => {
    const { owner, missionId } = await seed();
    await expect(
      owner.mutation(api.publications.setPublishAt, { missionId, publishAt: Date.now() - HOUR }),
    ).rejects.toThrow(/publishAt must be in the future/);
  });

  it("a date that went past after being set publishes immediately", async () => {
    const { owner, missionId } = await seed({ payload: { publishTargets: ["instagram:love_youmake"], publishAt: Date.now() - HOUR } });
    const postiz = stubPostiz();
    await owner.action(api.missions_node.performReviewAction, { missionId, actionKey: "publish" });
    expect(postedBody(postiz).type).toBe("now");
  });
});

describe("publishAt on Mission and Schedule payloads", () => {
  it("is kept on a Schedule payload (create and edit) and refused when it is not a timestamp", async () => {
    const { owner } = await seed();
    const publishAt = Date.now() + HOUR;
    const frequency = { unit: "daily" as const, hour: 9, minute: 0 };
    const { scheduleId } = await owner.mutation(api.schedules.create, {
      instanceId: INSTANCE_ID,
      templateId: TEMPLATE_ID,
      type: "make_image",
      payload: { publishAt },
      frequency,
      timezone: "UTC",
    });
    expect((await owner.query(api.schedules.listByInstance, { instanceId: INSTANCE_ID })).find((s) => s._id === scheduleId)?.payload).toEqual({ publishAt });
    await owner.mutation(api.schedules.updatePayload, { scheduleId, payload: { publishAt: publishAt + HOUR } });
    await expect(
      owner.mutation(api.schedules.updatePayload, { scheduleId, payload: { publishAt: "tomorrow" } }),
    ).rejects.toThrow(/publishAt/);
    await expect(
      owner.mutation(api.schedules.create, {
        instanceId: INSTANCE_ID,
        templateId: TEMPLATE_ID,
        type: "make_image",
        payload: { publishAt: "tomorrow" },
        frequency,
        timezone: "UTC",
      }),
    ).rejects.toThrow(/publishAt/);
  });

  it("refuses a past publishAt on Schedule create and edit, but keeps an untouched stale one", async () => {
    const { owner, t } = await seed();
    const frequency = { unit: "daily" as const, hour: 9, minute: 0 };
    const base = { instanceId: INSTANCE_ID, templateId: TEMPLATE_ID, type: "make_image", frequency, timezone: "UTC" };
    await expect(
      owner.mutation(api.schedules.create, { ...base, payload: { publishAt: Date.now() - HOUR } }),
    ).rejects.toThrow(/publishAt must be in the future/);
    const { scheduleId } = await owner.mutation(api.schedules.create, { ...base, payload: { publishAt: Date.now() + HOUR } });
    await expect(
      owner.mutation(api.schedules.updatePayload, { scheduleId, payload: { publishAt: Date.now() - HOUR } }),
    ).rejects.toThrow(/publishAt must be in the future/);
    const stale = Date.now() - HOUR;
    await t.run(async (ctx) => ctx.db.patch(scheduleId, { payload: { publishAt: stale } }));
    await owner.mutation(api.schedules.updatePayload, { scheduleId, payload: { publishAt: stale, note: "x" } });
  });

  it("refuses a past publishAt on a Mission", async () => {
    const { owner } = await seed();
    await expect(
      owner.mutation(api.missions.create, {
        instanceId: INSTANCE_ID,
        templateId: TEMPLATE_ID,
        type: "make_image",
        payload: { publishAt: Date.now() - HOUR },
      }),
    ).rejects.toThrow(/publishAt must be in the future/);
  });

  it("is refused on a Mission when it is not a timestamp", async () => {
    const { owner } = await seed();
    await expect(
      owner.mutation(api.missions.create, {
        instanceId: INSTANCE_ID,
        templateId: TEMPLATE_ID,
        type: "make_image",
        payload: { publishAt: "tomorrow" },
      }),
    ).rejects.toThrow(/publishAt/);
  });
});

describe("polling a scheduled Publication", () => {
  async function scheduled() {
    const ctx = await seed({ payload: { publishTargets: ["instagram:love_youmake"], publishAt: Date.now() + 2 * HOUR } });
    stubPostiz();
    await ctx.owner.action(api.missions_node.performReviewAction, { missionId: ctx.missionId, actionKey: "publish" });
    return ctx;
  }
  const makeDue = (t: Awaited<ReturnType<typeof seed>>["t"]) =>
    t.run(async (ctx) => {
      for (const p of await ctx.db.query("publications").collect()) await ctx.db.patch(p._id, { scheduledAt: Date.now() - 1000 });
    });

  it("moves it to published and completes the Mission once Postiz has published the post", async () => {
    const { t, owner, missionId } = await scheduled();
    await makeDue(t);
    stubPostizListing("PUBLISHED", { releaseURL: "https://instagram.com/p/abc" });

    await t.action(internal.publication_polling_node.pollScheduled, {});

    const [p] = await owner.query(api.publications.listForMission, { missionId });
    expect(p).toMatchObject({ status: "published", externalUrl: "https://instagram.com/p/abc" });
    expect((await owner.query(api.missions.get, { missionId }))?.status).toBe("done");
  });

  it("tells getStatus the channel the post went to (a GitHub commit needs its repository, ADR-074)", async () => {
    const { postizPlugin } = await import("./postiz_reference/src/index");
    const getStatus = vi.spyOn(postizPlugin, "getStatus");
    const { t } = await scheduled();
    await makeDue(t);
    stubPostizListing("QUEUE");
    await t.action(internal.publication_polling_node.pollScheduled, {});
    expect(getStatus).toHaveBeenCalledWith(expect.anything(), "post-1", expect.any(Number), { channelId: "ch-1" });
    getStatus.mockRestore();
  });

  it("polls the destination settings used to schedule the original post", async () => {
    const { postizPlugin } = await import("./postiz_reference/src/index");
    const getStatus = vi.spyOn(postizPlugin, "getStatus");
    try {
      const ctx = await seed({ payload: { publishTargets: ["instagram:love_youmake"], publishAt: Date.now() + 2 * HOUR } });
      const original = { branch: "main", contentBase: "articles" };
      await ctx.owner.mutation(api.publishers.updateSettings, {
        instanceId: INSTANCE_ID, adapter: "postiz", target: "instagram:love_youmake", settings: original,
      });
      stubPostiz();
      await ctx.owner.action(api.missions_node.performReviewAction, { missionId: ctx.missionId, actionKey: "publish" });
      await ctx.owner.mutation(api.publishers.updateSettings, {
        instanceId: INSTANCE_ID, adapter: "postiz", target: "instagram:love_youmake", settings: { branch: "release" },
      });
      await makeDue(ctx.t);
      stubPostizListing("QUEUE");
      await ctx.t.action(internal.publication_polling_node.pollScheduled, {});
      expect(getStatus).toHaveBeenCalledWith(expect.anything(), "post-1", expect.any(Number), {
        channelId: "ch-1", settings: original,
      });
    } finally {
      getStatus.mockRestore();
    }
  });

  it("leaves it scheduled while Postiz still has the post queued", async () => {
    const { t, owner, missionId } = await scheduled();
    await makeDue(t);
    stubPostizListing("QUEUE");
    await t.action(internal.publication_polling_node.pollScheduled, {});
    const [p] = await owner.query(api.publications.listForMission, { missionId });
    expect(p.status).toBe("scheduled");
    expect((await owner.query(api.missions.get, { missionId }))?.status).toBe("approved");
  });

  it("does not call Postiz before the scheduled date", async () => {
    const { t } = await scheduled();
    const listing = stubPostizListing("PUBLISHED");
    await t.action(internal.publication_polling_node.pollScheduled, {});
    expect(listing).not.toHaveBeenCalled();
  });

  it("keeps it scheduled when Postiz cannot be reached", async () => {
    const { t, owner, missionId } = await scheduled();
    await makeDue(t);
    stubPostizListing(() => json({}, 503));
    await t.action(internal.publication_polling_node.pollScheduled, {});
    const [p] = await owner.query(api.publications.listForMission, { missionId });
    expect(p.status).toBe("scheduled");
  });

  it("marks it failed with Postiz's error state", async () => {
    const { t, owner, missionId } = await scheduled();
    await makeDue(t);
    stubPostizListing("ERROR");
    await t.action(internal.publication_polling_node.pollScheduled, {});
    const [p] = await owner.query(api.publications.listForMission, { missionId });
    expect(p.status).toBe("failed");
    expect(p.error).toBeTruthy();
  });
});

describe("the link of an immediate Publication", () => {
  async function published() {
    const ctx = await seed();
    stubPostiz();
    await ctx.owner.action(api.missions_node.performReviewAction, { missionId: ctx.missionId, actionKey: "publish" });
    return ctx;
  }

  it("is filled in by the poll once Postiz knows the release URL", async () => {
    const { t, owner, missionId } = await published();
    stubPostizListing("PUBLISHED", { releaseURL: "https://instagram.com/p/abc" });
    await t.action(internal.publication_polling_node.pollScheduled, {});
    const [p] = await owner.query(api.publications.listForMission, { missionId });
    expect(p).toMatchObject({ status: "published", externalUrl: "https://instagram.com/p/abc" });
  });

  it("stays without a link while Postiz has not published it, and is not asked again once it has one", async () => {
    const { t, owner, missionId } = await published();
    stubPostizListing("QUEUE");
    await t.action(internal.publication_polling_node.pollScheduled, {});
    expect((await owner.query(api.publications.listForMission, { missionId }))[0]!.externalUrl).toBeUndefined();

    stubPostizListing("PUBLISHED", { releaseURL: "https://instagram.com/p/abc" });
    await t.action(internal.publication_polling_node.pollScheduled, {});
    const listing = stubPostizListing("PUBLISHED", { releaseURL: "https://instagram.com/p/other" });
    await t.action(internal.publication_polling_node.pollScheduled, {});
    expect(listing).not.toHaveBeenCalled();
    expect((await owner.query(api.publications.listForMission, { missionId }))[0]!.externalUrl).toBe("https://instagram.com/p/abc");
  });
});

// ADR-100: approving the Mission of a Planned Content also schedules its publication.
describe("approve and schedule", () => {
  async function approve(publishAt: number, planned = true) {
    const { t, owner, missionId } = await seed();
    await t.run(async (ctx) => {
      const payload = (await ctx.db.get(missionId))!.payload as { publishTargets: string[] };
      await ctx.db.patch(missionId, { status: "to_validate", payload: { ...payload, publishAt } });
      if (!planned) return;
      const runId = await ctx.db.insert("runs", { missionId, ownerId: OWNER.subject, instanceId: INSTANCE_ID, templateId: TEMPLATE_ID, agentName: "a", sessionKey: "s", status: "completed", createdAt: 1, updatedAt: 1 });
      const strategicCycleId = await ctx.db.insert("strategicCycles", {
        ownerId: OWNER.subject, instanceId: INSTANCE_ID, number: 1, status: "active", createdAt: 1,
        configuration: { cycleDurationDays: 7, observationDays: 30, productionTargets: [], timezone: "UTC" },
      });
      const planId = await ctx.db.insert("contentPlans", { ownerId: OWNER.subject, instanceId: INSTANCE_ID, runId, strategicCycleId, rationale: "r", decisions: [D1], status: "approved", createdAt: 1 });
      const recipeId = await ctx.db.insert("productionRecipes", { instanceId: INSTANCE_ID, templateId: TEMPLATE_ID, missionType: "make_image", name: "R", description: "d" });
      const plannedContentId = await ctx.db.insert("plannedContents", {
        ownerId: OWNER.subject, instanceId: INSTANCE_ID, planId, contentType: "image", missionType: "make_image", recipeId,
        publishTargets: payload.publishTargets, title: "T", brief: "b", cycleDay: 2, plannedTime: "09:00", publishAt: Date.UTC(2030, 0, 2, 9), decisionId: "d1", rationale: "w", status: "approved", createdAt: 1,
      });
      await ctx.db.patch(missionId, { plannedContentId });
    });
    const postiz = stubPostiz();
    await owner.action(api.missions_node.performReviewAction, { missionId, actionKey: "approve" });
    const mission = (await t.run((ctx) => ctx.db.get(missionId)))!;
    return { postiz, status: mission.status, publications: await owner.query(api.publications.listForMission, { missionId }) };
  }

  it("sends a dated publication for a planned content", async () => {
    const publishAt = Date.now() + 2 * HOUR;
    const { postiz, publications } = await approve(publishAt);
    expect(postedBody(postiz)).toMatchObject({ type: "schedule", date: new Date(publishAt).toISOString() });
    expect(publications).toMatchObject([{ status: "scheduled" }]);
  });

  it("publishes nothing once the date has passed", async () => {
    const { postiz, status, publications } = await approve(Date.now() - HOUR);
    expect(postedBody(postiz)).toBeUndefined();
    expect(status).toBe("approved");
    expect(publications).toEqual([]);
  });

  it("leaves a Mission made by hand to its own Publish", async () => {
    const { postiz, status } = await approve(Date.now() + HOUR, false);
    expect(postedBody(postiz)).toBeUndefined();
    expect(status).toBe("approved");
  });
});
