import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { isTemplateVersionRunnable } from "@opengroow/agent-templates";
import schema from "../schema";
import { getTemplateRegistry } from "../template_registry";
import { installTemplatePackage } from "../template_install";
import { findSnapshot } from "../template_registry_store";
import {
  readClawPackageFixture,
  withFile,
  type PackageFile,
} from "../../../packages/agent-templates/src/__fixtures__/claw-package";

// Template contract v4 (ADR-094, #270): the simple synchronous package of PRD Appendix A.1 installs on the server,
// and the server refuses an invalid declaration while leaving the current version untouched.
const PROJECT = "openclaw-contract-v4";
const modules = { "../_generated/api.ts": () => import("../_generated/api.js") };

const generic = (version = "1.0.0"): PackageFile[] =>
  withFile(readClawPackageFixture("generic-sync"), "package.json", JSON.stringify({ name: "@example/image-generator", version, openclaw: { claw: "CLAW.md" } }));

const composing = (): PackageFile[] => readClawPackageFixture("generic-async");

const install = (t: ReturnType<typeof convexTest>, files: PackageFile[]) =>
  t.run((ctx) => installTemplatePackage(ctx, { projectId: PROJECT, files, origin: "hub" as never }));
const resolve = async (t: ReturnType<typeof convexTest>, version?: string, templateId = "@example/image-generator") => {
  const json = await t.run(async (ctx) => JSON.stringify((await getTemplateRegistry(ctx).resolve(PROJECT, templateId, version)) ?? null));
  return JSON.parse(json) as Awaited<ReturnType<ReturnType<typeof getTemplateRegistry>["resolve"]>>;
};

// Read installed data before any asynchronous recipe validation runs.
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe("installing a version 4 package", () => {
  it("installs the A.1 package with its Artifact Output and a Technical Recipe without schemaVersion", async () => {
    const t = convexTest(schema, modules);
    await install(t, generic());
    const template = (await resolve(t))!;
    expect(template.manifest.missionTypes?.[0]?.production?.artifactOutputs).toEqual([{ path: "/structuredContent/imageUrl", kind: "image" }]);
    expect(template.recipes?.[0]?.technicalRecipe).toMatchObject({ width: 1080 });
    expect(template.recipes?.[0]).not.toHaveProperty("schemaVersion");
    expect(isTemplateVersionRunnable(template.manifest)).toBe(true);
  });

  it("stores the Bundled Recipe as a native object, its generate marker included, and reads back exactly what the package wrote", async () => {
    const t = convexTest(schema, modules);
    await install(t, generic());
    const expected = (await resolve(t))!.recipes![0]!.technicalRecipe;
    expect(expected).toMatchObject({ prompt: { type: "generate", prompt: expect.any(String) } });
    const stored = await t.run(async (ctx) => (await ctx.db.query("productionRecipeVersions").collect()).map((row) => row.technicalRecipe));
    expect(stored).toEqual([expected]);
  });

  it("stores the Schema Override files with the installed version, readable by the server", async () => {
    const t = convexTest(schema, modules);
    await install(t, readClawPackageFixture("generic-overrides"));
    const overrides = (await resolve(t, undefined, "@example/image-generator-overrides"))!.manifest.missionTypes?.[0]?.production?.schemaOverrides;
    expect(overrides).toEqual({ input: "schemas/generate_image.input.json", output: "schemas/generate_image.output.json" });
    const snapshot = await t.run((ctx) => findSnapshot(ctx, PROJECT, "@example/image-generator-overrides"));
    const stored = (path: string) => JSON.parse(snapshot!.files.find((f) => f.path === path)!.content) as { required: string[] };
    expect(stored("schemas/generate_image.input.json").required).toEqual(["prompt"]);
    expect(stored("schemas/generate_image.output.json").required).toEqual(["structuredContent"]);
  });

  it("refuses an override file that is not a JSON Schema, leaving the current version untouched", async () => {
    const t = convexTest(schema, modules);
    await install(t, generic("1.0.0"));
    const bad = withFile(readClawPackageFixture("generic-overrides"), "schemas/generate_image.output.json", '{ "type": "banana" }');
    await expect(install(t, bad)).rejects.toThrow(/missionTypes\["generate_image"\]\.production\.schemaOverrides\.output/);
    expect(await resolve(t, undefined, "@example/image-generator-overrides")).toBeFalsy();
  });

  it("refuses an invalid declaration naming the Mission type and the field, leaving the current version untouched", async () => {
    const t = convexTest(schema, modules);
    await install(t, generic("1.0.0"));
    const next = generic("2.0.0");
    const profile = next.find((f) => f.path === "profiles/opengroow.yml")!.content;
    const invalid = withFile(next, "profiles/opengroow.yml", profile.replace("kind: image\n    publish", "kind: hologram\n    publish"));
    await expect(install(t, invalid)).rejects.toThrow(/missionTypes\["generate_image"\]\.production\.artifactOutputs\[0\]\.kind/);
    expect((await resolve(t))?.manifest.missionTypes?.[0]?.production?.artifactOutputs?.[0]?.kind).toBe("image");
    expect(await resolve(t, "2.0.0")).toBeFalsy();
  });
});

describe("installing the asynchronous composing package (PRD A.2)", () => {
  const resolveAsync = (t: ReturnType<typeof convexTest>) => resolve(t, undefined, "@example/video-composer");

  it("installs it with its Artifact Inputs, async lifecycle and idempotency argument", async () => {
    const t = convexTest(schema, modules);
    await install(t, composing());
    const production = (await resolveAsync(t))!.manifest.missionTypes?.[0]?.production;
    expect(production?.artifactInputs).toHaveLength(2);
    expect(production?.artifactInputs?.[1]).toMatchObject({ when: { type: "image" }, valueTemplate: { type: "existing", url: "{url}" } });
    expect(production?.async?.poll).toMatchObject({ tool: "get_job_status", success: ["completed"], failure: ["failed"] });
    expect(production?.idempotency).toEqual({ argument: "clientRequestId" });
  });

  it("refuses overlapping Artifact Inputs naming the Mission type and the field", async () => {
    const t = convexTest(schema, modules);
    const profile = composing().find((f) => f.path === "profiles/opengroow.yml")!.content;
    const invalid = withFile(composing(), "profiles/opengroow.yml", profile.replace("type: image", "type: video"));
    await expect(install(t, invalid)).rejects.toThrow(/missionTypes\["produce_video"\]\.production\.artifactInputs\[1\].*ambiguous/);
    expect(await resolveAsync(t)).toBeFalsy();
  });

  it("refuses a placeholder other than {jobId} in polling arguments", async () => {
    const t = convexTest(schema, modules);
    const profile = composing().find((f) => f.path === "profiles/opengroow.yml")!.content;
    const invalid = withFile(composing(), "profiles/opengroow.yml", profile.replace('jobId: "{jobId}"', 'jobId: "{id}"'));
    await expect(install(t, invalid)).rejects.toThrow(/missionTypes\["produce_video"\]\.production\.async\.poll\.arguments/);
  });
});
