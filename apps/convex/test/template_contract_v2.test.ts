import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { clawPackageToTemplate, isTemplateVersionRunnable } from "@opengroow/agent-templates";
import schema from "../schema";
import { getTemplateRegistry } from "../template_registry";
import { offerTemplateUpdate, promoteStagedVersion } from "../template_registry_store";
import { installTemplatePackage } from "../template_install";
import { storeOutdatedVersion } from "./helpers/outdated_version";
import { collectTemplateWorkspaceFiles } from "../project_agents/template_workspace_files";
import {
  readClawPackageFixture,
  withFile,
  type PackageFile,
} from "../../../packages/agent-templates/src/__fixtures__/claw-package";

// Template contract v2 and v3 (ADR-091, ADR-092): Bundled Recipes travel with every install, and a stored version 1 or 2 keeps resolving.
const PROJECT = "openclaw-contract-v2";
const modules = { "../_generated/api.ts": () => import("../_generated/api.js") };

const studio = (version = "1.0.0"): PackageFile[] =>
  withFile(readClawPackageFixture("studio"), "package.json", JSON.stringify({ name: "@acme/studio", version, openclaw: { claw: "CLAW.md" } }));
const production = (): PackageFile[] => readClawPackageFixture("production");
const studioV2 = (): PackageFile[] =>
  withFile(readClawPackageFixture("studio-v2"), "package.json", JSON.stringify({ name: "@acme/studio", version: "1.0.0", openclaw: { claw: "CLAW.md" } }));
const legacy = (): PackageFile[] => readClawPackageFixture("legacy");

const install = (t: ReturnType<typeof convexTest>, files: PackageFile[], origin: "folder" | "hub" | "linked_folder" | "git" | "local_folder") =>
  t.run((ctx) => installTemplatePackage(ctx, { projectId: PROJECT, files, origin: origin as never }));
const resolve = (t: ReturnType<typeof convexTest>, templateId: string, version?: string) =>
  t.run((ctx) => getTemplateRegistry(ctx).resolve(PROJECT, templateId, version));

// These install tests inspect the stored data before any scheduled validation runs.
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe("installing Bundled Recipes", () => {
  it.each(["local_folder", "linked_folder", "hub", "git"] as const)("carries the Bundled Recipes with a %s install", async (origin) => {
    const t = convexTest(schema, modules);
    await install(t, studio(), origin);
    const template = await resolve(t, "@acme/studio");
    expect(template?.recipes?.map((r) => [r.missionType, r.id])).toEqual([
      ["write_post", "freeform"],
      ["write_post", "punchy"],
    ]);
    expect(isTemplateVersionRunnable(template!.manifest)).toBe(true);
  });

  it("does not copy the recipe files to the Agent workspace", async () => {
    const t = convexTest(schema, modules);
    await install(t, studio(), "local_folder");
    const template = (await resolve(t, "@acme/studio"))!;
    const workspace = collectTemplateWorkspaceFiles(template);
    expect([...workspace.keys()].sort()).toEqual(["AGENTS.md", "moderate.md", "write_post.md"]);
    expect([...workspace.values()].join("\n")).not.toContain("Punchy");
  });

  it("carries the production declaration and the Technical Recipe of each Bundled Recipe", async () => {
    const t = convexTest(schema, modules);
    await install(t, production(), "hub");
    const template = (await resolve(t, "@acme/production"))!;
    expect(template.manifest.missionTypes?.find((m) => m.type === "make_clip")?.production).toEqual({
      server: "video-mcp",
      produceTool: "produce_clip",
      artifactOutputs: [{ path: "/structuredContent/videoUrl", kind: "video" }],
    });
    const quick = template.recipes?.find((r) => r.id === "quick");
    expect(quick?.technicalRecipe).toEqual({
      scenes: [{ layout: "title-over-footage", durationSeconds: 8 }],
      output: { width: 1080, height: 1920 },
    });
    expect(quick).not.toHaveProperty("schemaVersion");
  });

  it("refuses a package with a missing recipe file, storing nothing", async () => {
    const t = convexTest(schema, modules);
    const broken = studio().filter((f) => f.path !== "recipes/write_post/punchy.yml");
    await expect(install(t, broken, "local_folder")).rejects.toThrow(/recipes\/write_post\/punchy\.yml/);
    expect(await resolve(t, "@acme/studio")).toBeFalsy();
  });
});

describe("installing a version 1 package", () => {
  it.each(["local_folder", "linked_folder", "hub", "git"] as const)("refuses a %s install with the way out, storing nothing", async (origin) => {
    const t = convexTest(schema, modules);
    await expect(install(t, legacy(), origin)).rejects.toThrow(/schemaVersion 1.*update it to schemaVersion 4/);
    expect(await resolve(t, "@acme/legacy")).toBeFalsy();
  });

  it("refuses it as an update offer, storing nothing", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) => storeOutdatedVersion(ctx, { projectId: PROJECT, files: legacy() }));
    const update = withFile(legacy(), "package.json", JSON.stringify({ name: "@acme/legacy", version: "2.0.0", openclaw: { claw: "CLAW.md" } }));
    await expect(t.run((ctx) => offerTemplateUpdate(ctx, { projectId: PROJECT, files: update, origin: "hub" }))).rejects.toThrow(
      /update it to schemaVersion 4/,
    );
    expect(await resolve(t, "@acme/legacy", "2.0.0")).toBeFalsy();
  });
});

describe("a version 2 package", () => {
  it("is refused at install: nothing new is published under version 2", async () => {
    const t = convexTest(schema, modules);
    await expect(install(t, studioV2(), "hub")).rejects.toThrow(/schemaVersion 2.*update it to schemaVersion 4/);
    expect(await resolve(t, "@acme/studio")).toBeFalsy();
  });

  it("stays readable once stored and is outdated", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) => storeOutdatedVersion(ctx, { projectId: PROJECT, files: studioV2() }));
    const template = await resolve(t, "@acme/studio", "1.0.0");
    expect(template?.recipes?.map((r) => r.id)).toEqual(["freeform", "punchy"]);
    expect(isTemplateVersionRunnable(template!.manifest)).toBe(false);
  });
});

describe("stored versions", () => {
  it("still resolves a stored version 1, outdated, with its history readable", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) => storeOutdatedVersion(ctx, { projectId: PROJECT, files: legacy() }));
    const template = await resolve(t, "@acme/legacy", "1.0.0");
    expect(template?.manifest.missionTypes?.map((m) => m.type)).toEqual(["write_post", "moderate"]);
    expect(template?.missionAgentsMd?.write_post).toContain("Write the post");
    expect(isTemplateVersionRunnable(template!.manifest)).toBe(false);
  });

  it("reads a retired production manifest for history and refuses it as a new install or staged update", async () => {
    const t = convexTest(schema, modules);
    const files = production();
    const profile = files.find((file) => file.path === "profiles/opengroow.yml")!;
    const retired = withFile(files, profile.path, profile.content.replace("schemaVersion: 4", "schemaVersion: 3").replace(/ {6}artifactOutputs:\n.*\n.*\n/, ""));
    await expect(install(t, retired, "hub")).rejects.toThrow(/production needs schemaVersion 4/);

    // Prior releases persisted the validated manifest and the original package files.
    const parsed = clawPackageToTemplate(Object.fromEntries(files.map((file) => [file.path, file.content])));
    if (!parsed.ok) throw new Error(parsed.reason);
    const manifest = {
      ...parsed.template.manifest,
      schemaVersion: 3,
      missionTypes: parsed.template.manifest.missionTypes!.map((type) =>
        type.production ? { ...type, production: { server: type.production.server, produceTool: type.production.produceTool } } : type,
      ),
    };
    const installedTemplateId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("installedTemplates", { projectId: PROJECT, templateId: manifest.id, version: "1.0.0", origin: "hub", digest: "archived", current: true, installedAt: 1, manifest });
      for (const file of retired) await ctx.db.insert("templateFiles", { installedTemplateId: id, ...file });
      return id;
    });
    const archived = await resolve(t, manifest.id, "1.0.0");
    expect(archived?.manifest).toEqual(manifest);
    expect(isTemplateVersionRunnable(archived!.manifest)).toBe(false);
    await t.run((ctx) => ctx.db.patch(installedTemplateId, { current: false, staged: true }));
    await expect(t.run((ctx) => promoteStagedVersion(ctx, PROJECT, manifest.id, "1.0.0"))).rejects.toThrow(/outdated Template/);
  });

  it("refuses a version this deployment does not know, leaving the current version untouched", async () => {
    const t = convexTest(schema, modules);
    await install(t, studio("1.0.0"), "local_folder");
    const profile = studio("2.0.0").find((f) => f.path === "profiles/opengroow.yml")!.content;
    const future = withFile(studio("2.0.0"), "profiles/opengroow.yml", profile.replace("schemaVersion: 3", "schemaVersion: 5"));
    await expect(install(t, future, "hub")).rejects.toThrow(/unsupported schemaVersion 5/);
    const current = await resolve(t, "@acme/studio");
    expect(current?.recipes).toHaveLength(2);
    expect(await resolve(t, "@acme/studio", "2.0.0")).toBeFalsy();
  });
});
