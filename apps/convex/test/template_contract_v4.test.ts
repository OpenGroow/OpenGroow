import { describe, expect, it } from "vitest";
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

// The fixture's recipe holds a `$generate` marker: Convex refuses a stored field name starting with "$" (the storage of
// markers is a later ticket of the programme, ADR-094), so the server test installs it with a fixed prompt instead.
const RECIPE = "recipes/generate_image/product-photo.yml";
const generic = (version = "1.0.0"): PackageFile[] => {
  const files = withFile(readClawPackageFixture("generic-sync"), "package.json", JSON.stringify({ name: "@example/image-generator", version, openclaw: { claw: "CLAW.md" } }));
  const recipe = files.find((f) => f.path === RECIPE)!.content;
  return withFile(files, RECIPE, recipe.replace(/ {2}prompt:\n {4}\$generate: .*\n/, "  prompt: A premium product photograph.\n"));
};

const install = (t: ReturnType<typeof convexTest>, files: PackageFile[]) =>
  t.run((ctx) => installTemplatePackage(ctx, { projectId: PROJECT, files, origin: "hub" as never }));
const resolve = (t: ReturnType<typeof convexTest>, version?: string, templateId = "@example/image-generator") =>
  t.run((ctx) => getTemplateRegistry(ctx).resolve(PROJECT, templateId, version));

describe("installing a version 4 package", () => {
  it("installs the A.1 package with its Artifact Output and a Technical Recipe without schemaVersion", async () => {
    const t = convexTest(schema, modules);
    await install(t, generic());
    const template = (await resolve(t))!;
    expect(template.manifest.missionTypes?.[0]?.production?.artifactOutputs).toEqual([{ path: "/structuredContent/imageUrl", kind: "image" }]);
    expect(template.recipes?.[0]?.technicalRecipe).toMatchObject({ width: 1080 });
    expect(template.recipes?.[0]?.schemaVersion).toBeUndefined();
    expect(isTemplateVersionRunnable(template.manifest)).toBe(true);
  });

  it("stores the Schema Override files with the installed version, readable by the server", async () => {
    const t = convexTest(schema, modules);
    const files = readClawPackageFixture("generic-overrides").map((f) => (f.path === RECIPE ? { ...f, content: f.content.replace(/ {2}prompt:\n {4}\$generate: .*\n/, "  prompt: A premium product photograph.\n") } : f));
    await install(t, files);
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
