import { describe, expect, it } from "vitest";
import { clawPackageToTemplate, isTemplateVersionRunnable } from "./index.js";
import { validateWithImages as validatePackage } from "./__fixtures__/with-images.js";
import { readClawPackageFixture, withFile, type PackageFile } from "./__fixtures__/claw-package.js";

// Manifest v4 (ADR-094, #270): the simple synchronous package of PRD Appendix A.1.
// Every invalid variant differs from the fixture by one change.

const PROFILE = "profiles/opengroow.yml";
const RECIPE = "recipes/generate_image/product-photo.yml";
const asRecord = (files: PackageFile[]) => Object.fromEntries(files.map((f) => [f.path, f.content]));
const read = (files: PackageFile[], path: string) => files.find((f) => f.path === path)!.content;
const edit = (files: PackageFile[], path: string, change: (text: string) => string) => withFile(files, path, change(read(files, path)));
const editProfile = (files: PackageFile[], change: (yaml: string) => string) => edit(files, PROFILE, change);

const fixture = () => readClawPackageFixture("generic-sync");
const OUTPUT = "      artifactOutputs:\n        - path: /structuredContent/imageUrl\n          kind: image\n";
const withOutputs = (block: string) => editProfile(fixture(), (y) => y.replace(OUTPUT, block));

const reasonOf = (files: PackageFile[]) => {
  const result = clawPackageToTemplate(asRecord(files));
  if (result.ok) throw new Error("expected the package to be refused");
  return result.reason;
};

/** The server, the validation command and the hub CLI share `validatePackage`: they must refuse the same way. */
const refusals = (files: PackageFile[]) => {
  const validated = validatePackage(files);
  expect(validated.ok).toBe(false);
  const reader = reasonOf(files);
  if (!validated.ok) expect(validated.errors).toEqual([reader]);
  return reader;
};

describe("Template contract v4: a Technical Recipe Convex can store", () => {
  it.each([
    ["a leading underscore", "_x"],
    ["a leading dollar", "$ref"],
    ["a non-ASCII key", "caf\u00e9"],
  ])("refuses %s in the recipe, naming the recipe file and a JSON Pointer, identically everywhere", (_label, key) => {
    const files = edit(fixture(), RECIPE, (t) => t.replace("  style: realistic\n", `  style: realistic\n  options:\n    nested:\n      - ${JSON.stringify(key)}: 1\n`));
    const reason = refusals(files);
    expect(reason).toContain(RECIPE);
    expect(reason).toContain('missionTypes["generate_image"].recipes["product-photo"]');
    expect(reason).toContain(`parameters /options/nested/0/${key}: key ${JSON.stringify(key)} cannot be stored by Convex (MVP limitation`);
  });

  it("refuses an empty key and escapes the JSON Pointer", () => {
    const files = edit(fixture(), RECIPE, (t) => t.replace("  style: realistic\n", '  style: realistic\n  "a/b~":\n    "": 1\n'));
    expect(refusals(files)).toContain('parameters /a~1b~0/: key "" cannot be stored by Convex');
  });

  it("still accepts the generate marker and keys with an inner underscore", () => {
    const files = edit(fixture(), RECIPE, (t) => t.replace("  style: realistic\n", "  style: realistic\n  film_grain: 0.2\n"));
    expect(validatePackage(files).ok).toBe(true);
  });
});

describe("Template contract v4: the simple synchronous package", () => {
  it("validates and reads the A.1 package", () => {
    expect(validatePackage(fixture())).toEqual({ ok: true, id: "@example/image-generator", version: "1.0.0" });
    const result = clawPackageToTemplate(asRecord(fixture()));
    if (!result.ok) throw new Error(result.reason);
    expect(result.template.manifest.schemaVersion).toBe(4);
    expect(result.template.manifest.missionTypes?.[0]?.production).toEqual({
      server: "image-mcp",
      produceTool: "generate_image",
      artifactOutputs: [{ path: "/structuredContent/imageUrl", kind: "image" }],
    });
    expect(result.template.recipes).toEqual([
      expect.objectContaining({
        missionType: "generate_image",
        id: "product-photo",
        instructions: "Maintain a premium brand aesthetic.",
        constraints: ["One product per image"],
      }),
    ]);
    expect(result.template.recipes?.[0]?.technicalRecipe).toMatchObject({ width: 1080, style: "realistic" });
    expect(result.template.recipes?.[0]).not.toHaveProperty("schemaVersion");
  });

  it("lets several Mission types of one Template each declare production", () => {
    const files = editProfile(
      fixture(),
      (y) => `${y}  - type: generate_logo
    kind: creative
    agentsMd: generate_logo.md
    label: Generate a logo
    payload: '{}'
    production:
      server: image-mcp
      produceTool: generate_logo
      artifactOutputs:
        - path: /structuredContent/logoUrl
          kind: image
    recipes:
      - id: flat
        path: recipes/generate_image/flat.yml
`,
    );
    const withRecipe = withFile(withFile(files, "recipes/generate_image/flat.yml", read(fixture(), RECIPE)), "workspace/generate_logo.md", "Write the logo prompt.\n");
    expect(validatePackage(withRecipe)).toEqual({ ok: true, id: "@example/image-generator", version: "1.0.0" });
  });

  describe("refuses, naming the Mission type and the field", () => {
    const at = 'missionTypes["generate_image"].production';

    it("no Artifact Output", () => {
      expect(refusals(withOutputs(""))).toContain(`${at}.artifactOutputs`);
    });

    it("an empty list of Artifact Outputs", () => {
      expect(refusals(withOutputs("      artifactOutputs: []\n"))).toContain(`${at}.artifactOutputs`);
    });

    it("two Artifact Outputs", () => {
      const reason = refusals(withOutputs(`${OUTPUT}        - path: /structuredContent/other\n          kind: image\n`));
      expect(reason).toContain(`${at}.artifactOutputs`);
      expect(reason).toContain("exactly one");
    });

    it("an Artifact Output with a name", () => {
      const reason = refusals(withOutputs(`${OUTPUT}          name: main\n`));
      expect(reason).toContain(`${at}.artifactOutputs[0]`);
      expect(reason).toContain('"name"');
    });

    it("an unknown kind", () => {
      const reason = refusals(withOutputs(OUTPUT.replace("kind: image", "kind: hologram")));
      expect(reason).toContain(`${at}.artifactOutputs[0].kind`);
      expect(reason).toContain("hologram");
    });

    it.each([
      ["no leading slash", "structuredContent/imageUrl"],
      ["an invalid escape", "/a~2b"],
      ["an empty path", ""],
    ])("a malformed JSON Pointer: %s", (_label, path) => {
      const reason = refusals(withOutputs(OUTPUT.replace("/structuredContent/imageUrl", `"${path}"`)));
      expect(reason).toContain(`${at}.artifactOutputs[0].path`);
    });

    it("`*` in an output path", () => {
      const reason = refusals(withOutputs(OUTPUT.replace("/structuredContent/imageUrl", "/images/*/url")));
      expect(reason).toContain(`${at}.artifactOutputs[0].path`);
      expect(reason).toContain("*");
    });

    it("`publish.artifact`", () => {
      const reason = refusals(editProfile(fixture(), (y) => y.replace("      kind: image\n    recipes", "      kind: image\n      artifact: x\n    recipes")));
      expect(reason).toContain('"artifact"');
      expect(reason).toContain("generate_image");
    });

    it("a `schemaVersion` in a version 4 recipe file", () => {
      const reason = refusals(edit(fixture(), RECIPE, (y) => `schemaVersion: "1"\n${y}`));
      expect(reason).toContain("generate_image");
      expect(reason).toContain(RECIPE);
      expect(reason).toContain('"schemaVersion"');
    });

    it("a recipe file without parameters", () => {
      const reason = refusals(edit(fixture(), RECIPE, (y) => y.replace(/parameters:[\s\S]*instructions:/, "instructions:")));
      expect(reason).toContain("parameters");
    });

    it("a server not declared in mcpServers", () => {
      const reason = refusals(editProfile(fixture(), (y) => y.replace("server: image-mcp", "server: other-mcp")));
      expect(reason).toContain(`${at}.server "other-mcp" is not declared in mcpServers`);
    });

    it("a version 4 declaration under schemaVersion 3", () => {
      const reason = refusals(editProfile(fixture(), (y) => y.replace("schemaVersion: 4", "schemaVersion: 3")));
      expect(reason).toContain(`${at} needs schemaVersion 4`);
    });
  });

  it("keeps non-production version 3 Templates runnable", () => {
    expect(validatePackage(readClawPackageFixture("studio")).ok).toBe(true);
  });

  it("refuses the retired production block even when it declares no version 4 fields", () => {
    const files = editProfile(fixture(), (y) => y.replace("schemaVersion: 4", "schemaVersion: 3").replace(OUTPUT, ""));
    expect(refusals(files)).toContain("production needs schemaVersion 4");
    expect(isTemplateVersionRunnable({ schemaVersion: 3, missionTypes: [{ production: { server: "s", produceTool: "t" } }] })).toBe(false);
  });

  it("refuses a Recipe Provider declaration at installation and publication", () => {
    expect(refusals(editProfile(fixture(), (y) => `${y}recipeProvider: true\n`))).toContain("recipeProvider");
  });

  it("is refused by a reader that predates version 4", () => {
    // A reader's supported versions are a constant of its build: the nearest observable stand-in is a version it does not know.
    const files = editProfile(fixture(), (y) => y.replace("schemaVersion: 4", "schemaVersion: 5"));
    expect(reasonOf(files)).toContain("unsupported schemaVersion 5");
  });
});

describe("Template contract v4: a manifest-only package for a standard third-party MCP (#276)", () => {
  it("validates with the Template manifest alone: server, tool and Artifact Output, no file for the MCP", () => {
    const files = readClawPackageFixture("generic-manifest-only");
    expect(validatePackage(files)).toEqual({ ok: true, id: "@example/media-generator", version: "1.0.0" });
    const result = clawPackageToTemplate(asRecord(files));
    if (!result.ok) throw new Error(result.reason);
    expect(result.template.manifest.missionTypes?.[0]?.production).toEqual({
      server: "media-mcp",
      produceTool: "generate_image",
      artifactOutputs: [{ path: "/structuredContent/imageUrl", kind: "image" }],
    });
  });
});

describe("Template contract v4: publish.resource on a production Mission type", () => {
  const PUBLISH = "    publish:\n      kind: image\n";
  const withResource = (files: PackageFile[]) => editProfile(files, (y) => y.replace(PUBLISH, `${PUBLISH}      resource:\n        tool: get_image\n`));

  it("refuses it, naming the Mission type and the field, identically everywhere", () => {
    const reason = refusals(withResource(fixture()));
    expect(reason).toContain('missionTypes["generate_image"].publish.resource');
    expect(reason).toContain("Artifact Output");
  });

  it("refuses it on the asynchronous composing package too", () => {
    const files = editProfile(readClawPackageFixture("generic-async"), (y) => y.replace("    publish:\n      kind: video\n", "    publish:\n      kind: video\n      resource:\n        tool: get_video\n"));
    expect(refusals(files)).toContain('missionTypes["produce_video"].publish.resource');
  });

  it("accepts publish with a kind and no resource", () => {
    expect(validatePackage(fixture()).ok).toBe(true);
  });
});
