import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import { insertInstance } from "./instance_fixture";
import { installTemplatePackage, applyStagedUpdate } from "../template_install";
import { computePackageDigest, offerTemplateUpdate } from "../template_registry_store";
import { ABANDONED_AFTER_MS, isAbandonedRawUpload } from "../template_images";
import { RAW_IMAGE_UPLOAD_TYPE as RAW_UPLOAD_TYPE } from "../../../packages/agent-templates/src/presentation-image";
import { png } from "../../../packages/agent-templates/src/__fixtures__/images";
import { tarGz } from "../../../packages/agent-templates/src/__fixtures__/tar-gz";
import { readHostedClawPackageFixture, withFile, type PackageFile } from "../../../packages/agent-templates/src/__fixtures__/claw-package";

// Presentation images (ADR-096): uploaded before the install, kept with the version, read back byte for byte.
const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../agent_deletion.ts": () => import("../agent_deletion.js"),
  "../instances.ts": () => import("../instances.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../project_templates.ts": () => import("../project_templates.js"),
  "../project_templates_node.ts": () => import("../project_templates_node.js"),
  "../production_recipes.ts": () => import("../production_recipes.js"),
  "../template_images.ts": () => import("../template_images.js"),
  "../template_install_local.ts": () => import("../template_install_local.js"),
};

const PROJECT = "openclaw-images";
const OWNER = { name: "Owner", email: "o@example.com", tokenIdentifier: "test|images", subject: "owner-images" };
const TEMPLATE = "@acme/studio";
const GIT = { repository: "https://github.com/acme/studio", tag: "v1.0.0", archiveDigest: `sha256:${"a".repeat(64)}` };
type T = ReturnType<typeof convexTest>;

const AGENT = png(8, 8);
const RECIPE = png(6, 6);
const AGENT_PATH = "profiles/agent.png";
const RECIPE_PATH = "recipes/write_post/punchy.png";

const append = (files: PackageFile[], path: string, line: string) =>
  withFile(files, path, `${files.find((f) => f.path === path)!.content.trimEnd()}\n${line}\n`);

/** The studio fixture with an Agent image and one Recipe image. */
function studio(version = "1.0.0"): PackageFile[] {
  let files = withFile(readHostedClawPackageFixture("studio"), "package.json", JSON.stringify({ name: TEMPLATE, version, openclaw: { claw: "CLAW.md" } }));
  files = append(files, "profiles/opengroow.yml", "image: agent.png");
  return append(files, "recipes/write_post/punchy.yml", "image: punchy.png");
}
const IMAGES = [{ path: AGENT_PATH, bytes: AGENT }, { path: RECIPE_PATH, bytes: RECIPE }];

async function setup() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await insertInstance(ctx, { jobId: "job-images", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: now, openclawId: PROJECT, updatedAt: now, userId: OWNER.subject });
  });
  return t;
}

/** What a browser or a script does: upload the raw bytes, then claim them. */
async function upload(t: T, images: ReadonlyArray<{ path: string; bytes: Uint8Array }> = IMAGES, projectId = PROJECT) {
  const refs = [];
  for (const { path, bytes } of images) {
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([new Uint8Array(bytes)], { type: RAW_UPLOAD_TYPE })));
    refs.push(await t.action(internal.template_images.scriptClaim, { projectId, path, storageId }));
  }
  return refs;
}

/** The stored images of a Project, by version and path, with their bytes. */
const stored = (t: T) =>
  t.run(async (ctx) => {
    const out: Record<string, number[]> = {};
    for (const image of await ctx.db.query("templateImages").collect()) {
      const version = (await ctx.db.get(image.installedTemplateId))!.version;
      out[`${version} ${image.path}`] = [...new Uint8Array(await (await ctx.storage.get(image.storageId))!.arrayBuffer())];
    }
    return out;
  });
const blobs = (t: T) => t.run(async (ctx) => (await ctx.db.system.query("_storage").collect()).length);
const pending = (t: T) => t.run(async (ctx) => (await ctx.db.query("packageImageUploads").collect()).length);
const expected = (version = "1.0.0") => ({ [`${version} ${AGENT_PATH}`]: [...AGENT], [`${version} ${RECIPE_PATH}`]: [...RECIPE] });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("every install path keeps the images byte for byte", () => {
  it.each([
    ["template:add (folder)", "addFromFolder", {}],
    ["template:link", "linkFromFolder", {}],
    ["template:add-git", "addFromGit", { gitOrigin: GIT }],
    ["hub", "addFromHub", { gitOrigin: GIT }],
  ] as const)("%s", async (_name, action, extra) => {
    vi.stubEnv("IS_SELF_HOST", "1");
    const t = await setup();

    await t.action(internal.template_install_local[action], { projectId: PROJECT, files: studio(), images: await upload(t), ...(extra as object) } as never);

    expect(await stored(t)).toEqual(expected());
    expect(await pending(t)).toBe(0);
    expect(await blobs(t)).toBe(2);
  });

  it("Add from folder in the dashboard: preview without uploading, then install", async () => {
    vi.stubEnv("IS_SELF_HOST", "1");
    const t = await setup();
    const owner = t.withIdentity(OWNER);

    const preview = await owner.action(api.project_templates_node.previewLocalFolder, { instanceId: PROJECT, files: studio(), imagePaths: [AGENT_PATH, RECIPE_PATH] });
    expect(preview.status).toBe("ok");
    expect(await blobs(t)).toBe(0);

    const result = await owner.action(api.project_templates_node.installLocalFolder, { instanceId: PROJECT, files: studio(), images: await upload(t) });
    expect(result.status).toBe("installed");
    expect(await stored(t)).toEqual(expected());
  });

  it("the hub download: preview shows the Agent image, install stores both", async () => {
    vi.stubEnv("OPENGROOW_HUB_REPOSITORY", "acme/hub");
    vi.stubEnv("IS_SELF_HOST", "1");
    const archive = tarGz([
      ...studio().map((f) => ({ name: `pkg/${f.path}`, content: f.content })),
      ...IMAGES.map((i) => ({ name: `pkg/${i.path}`, content: Buffer.from(i.bytes) })),
    ]);
    const entry = { id: TEMPLATE, name: "Studio", description: "d", repository: "acme/studio", tag: "v1.0.0", digest: `sha256:${createHash("sha256").update(archive).digest("hex")}`, category: "marketing", verification: "community" };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.endsWith("index.json") ? new Response(JSON.stringify({ schemaVersion: 1, packages: [entry] })) : new Response(new Uint8Array(archive)))));
    const t = await setup();
    const owner = t.withIdentity(OWNER);

    const preview = await owner.action(api.project_templates_node.previewHubTemplate, { instanceId: PROJECT, templateId: TEMPLATE });
    expect(preview).toMatchObject({ status: "ok", image: `data:image/png;base64,${Buffer.from(AGENT).toString("base64")}` });
    expect(await blobs(t)).toBe(0);

    const result = await owner.action(api.project_templates_node.installHubTemplate, { instanceId: PROJECT, templateId: TEMPLATE });
    expect(result.status).toBe("installed");
    expect(await stored(t)).toEqual(expected());
    expect(await blobs(t)).toBe(2);
  });
});

describe("refusals", () => {
  beforeEach(() => {
    vi.stubEnv("IS_SELF_HOST", "1");
  });
  const add = (t: T, files: PackageFile[], images: Awaited<ReturnType<typeof upload>>) =>
    t.action(internal.template_install_local.addFromFolder, { projectId: PROJECT, files, images });

  it.each([
    ["a wrong format", new TextEncoder().encode("<svg/>"), /profiles\/agent\.png is not a PNG, JPEG or WebP image/],
    ["an image over 512 KiB", png(8, 8, 524_289), /profiles\/agent\.png is 524289 bytes, over the 512 KiB limit/],
  ])("%s is refused at upload, naming the file, and leaves nothing", async (_name, bytes, message) => {
    const t = await setup();
    await expect(upload(t, [{ path: AGENT_PATH, bytes }])).rejects.toThrow(message);
    expect(await blobs(t)).toBe(0);
  });

  it("deletes the uploads of a refused package at once", async () => {
    const t = await setup();
    const images = await upload(t, [...IMAGES, { path: "extra.png", bytes: AGENT }]);
    await expect(add(t, studio(), images)).rejects.toThrow(/extra\.png/);
    expect(await blobs(t)).toBe(0);
    expect(await pending(t)).toBe(0);
  });

  it("refuses a package that misses a declared image, naming it", async () => {
    const t = await setup();
    await expect(add(t, studio(), await upload(t, [IMAGES[0]!]))).rejects.toThrow(/recipes\/write_post\/punchy\.png is declared by "image"/);
    expect(await blobs(t)).toBe(0);
  });

  it("refuses an upload made for another Project", async () => {
    const t = await setup();
    const images = await upload(t, IMAGES, "openclaw-someone-else");
    await expect(add(t, studio(), images)).rejects.toThrow(/was not uploaded for this installation/);
  });

  it("claims only a blob uploaded as a package image, and leaves any other one alone", async () => {
    const t = await setup();
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([new Uint8Array(AGENT)], { type: "image/png" })));
    await expect(t.action(internal.template_images.scriptClaim, { projectId: PROJECT, path: AGENT_PATH, storageId })).rejects.toThrow(/was not uploaded/);
    expect(await blobs(t)).toBe(1);
  });
});

describe("the life of a version's images", () => {
  const install = async (t: T, files = studio()) => {
    const images = await upload(t);
    return await t.run((ctx) => installTemplatePackage(ctx, { projectId: PROJECT, files, images, origin: "hub" }));
  };

  it("adds only the images' hashes to the digest", async () => {
    const t = await setup();
    const installed = await install(t);
    const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    expect(installed.digest).toBe(await computePackageDigest(studio(), IMAGES.map((i) => ({ path: i.path, sha256: sha256(i.bytes) }))));
    expect(installed.digest).not.toBe(await computePackageDigest(studio()));
  });

  it("keeps the digest of a package without images", async () => {
    const files = readHostedClawPackageFixture("studio");
    const canonical = JSON.stringify([...files].sort((a, b) => (a.path < b.path ? -1 : 1)).map((f) => [f.path, f.content]));
    expect(await computePackageDigest(files)).toBe(`sha256:${createHash("sha256").update(canonical).digest("hex")}`);
  });

  it("a reinstall of the same version keeps its images and drops the new uploads", async () => {
    vi.stubEnv("IS_SELF_HOST", "1");
    const t = await setup();
    for (let i = 0; i < 2; i++) await t.action(internal.template_install_local.addFromFolder, { projectId: PROJECT, files: studio(), images: await upload(t) });
    expect(await stored(t)).toEqual(expected());
    expect(await blobs(t)).toBe(2);
  });

  const recipeImages = async (t: T) =>
    Object.fromEntries((await t.withIdentity(OWNER).query(api.production_recipes.list, { instanceId: PROJECT })).map((r) => [r.name, r.imageUrl]));

  it("serves the current version's images, not an offered update's", async () => {
    const t = await setup();
    const owner = t.withIdentity(OWNER);
    await install(t);
    const before = await owner.query(api.template_images.agentImages, { projectId: PROJECT });
    expect(before[TEMPLATE]).toBeDefined();

    const images = await upload(t, [{ path: AGENT_PATH, bytes: png(10, 10) }, IMAGES[1]!]);
    await t.run((ctx) => offerTemplateUpdate(ctx, { projectId: PROJECT, files: studio("2.0.0"), images, origin: "hub" }));
    expect(await owner.query(api.template_images.agentImages, { projectId: PROJECT })).toEqual(before);

    await t.run((ctx) => applyStagedUpdate(ctx, PROJECT, TEMPLATE, "2.0.0"));
    expect((await owner.query(api.template_images.agentImages, { projectId: PROJECT }))[TEMPLATE]).not.toBe(before[TEMPLATE]);
  });

  it("gives an image to the Bundled Recipe only: a duplicate has none", async () => {
    const t = await setup();
    const owner = t.withIdentity(OWNER);
    await install(t);
    const punchy = (await owner.query(api.production_recipes.list, { instanceId: PROJECT })).find((r) => r.imageUrl)!;
    expect(punchy.origin).toBe("bundled");
    expect((await owner.query(api.production_recipes.get, { instanceId: PROJECT, recipeId: punchy._id }))!.imageUrl).toBe(punchy.imageUrl);

    const copy = await owner.mutation(api.production_recipes.duplicate, { instanceId: PROJECT, recipeId: punchy._id });

    const duplicate = await owner.query(api.production_recipes.get, { instanceId: PROJECT, recipeId: copy.recipeId });
    expect(duplicate!.imageUrl).toBeUndefined();
    expect(Object.values(await recipeImages(t)).filter(Boolean)).toHaveLength(1);
  });

  it("returns no image to someone who cannot read the Project", async () => {
    const t = await setup();
    await install(t);
    const stranger = t.withIdentity({ ...OWNER, subject: "intruder", tokenIdentifier: "test|intruder" });
    expect(await stranger.query(api.template_images.agentImages, { projectId: PROJECT })).toEqual({});
  });

  it("changing only an image creates no Recipe Version", async () => {
    vi.stubEnv("IS_SELF_HOST", "1");
    const t = await setup();
    const link = async (recipe: Uint8Array) =>
      t.action(internal.template_install_local.linkFromFolder, { projectId: PROJECT, files: studio(), images: await upload(t, [IMAGES[0]!, { path: RECIPE_PATH, bytes: recipe }]) });
    await link(RECIPE);
    const versions = () => t.run(async (ctx) => (await ctx.db.query("productionRecipeVersions").collect()).length);
    const before = await versions();

    await link(png(9, 9));

    expect(await versions()).toBe(before);
    expect((await stored(t))[`1.0.0 ${RECIPE_PATH}`]).toEqual([...png(9, 9)]);
    expect(await blobs(t)).toBe(2);
  });

  it("deletes the blobs with the Agent's Template", async () => {
    const t = await setup();
    await install(t);
    let done = false;
    while (!done) ({ done } = await t.mutation(internal.agent_deletion.purgeBatch, { instanceId: PROJECT, templateId: TEMPLATE }));
    expect(await blobs(t)).toBe(0);
  });
});

describe("cleanup of an interrupted installation", () => {
  it("deletes the pending uploads older than 24 h, and keeps the recent ones", async () => {
    const t = await setup();
    await upload(t);
    await t.mutation(internal.template_images.sweep, {});
    expect(await blobs(t)).toBe(2);

    await t.mutation(internal.template_images.sweep, { now: Date.now() + ABANDONED_AFTER_MS + 1000 });
    expect(await blobs(t)).toBe(0);
    expect(await pending(t)).toBe(0);
  });

  it("recognises an upload never claimed once it is a day old, and nothing else", () => {
    const now = 10 * ABANDONED_AFTER_MS;
    const old = now - ABANDONED_AFTER_MS - 1;
    expect(isAbandonedRawUpload({ contentType: RAW_UPLOAD_TYPE, _creationTime: old }, now)).toBe(true);
    expect(isAbandonedRawUpload({ contentType: RAW_UPLOAD_TYPE, _creationTime: now }, now)).toBe(false);
    expect(isAbandonedRawUpload({ contentType: "image/png", _creationTime: old }, now)).toBe(false);
  });
});
