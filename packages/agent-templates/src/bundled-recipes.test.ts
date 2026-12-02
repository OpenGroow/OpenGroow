import { describe, expect, it } from "vitest";
import { clawPackageToTemplate } from "./index.js";
import { readClawPackageFixture, withFile, type PackageFile } from "./__fixtures__/claw-package.js";

const PROFILE = "profiles/opengroow.yml";
const asRecord = (files: PackageFile[]) => Object.fromEntries(files.map((f) => [f.path, f.content]));
const read = (files: PackageFile[], path: string) => files.find((f) => f.path === path)!.content;
const editProfile = (files: PackageFile[], edit: (yaml: string) => string) =>
  withFile(files, PROFILE, edit(read(files, PROFILE)));
const editFile = (files: PackageFile[], path: string, edit: (text: string) => string) =>
  withFile(files, path, edit(read(files, path)));

const production = () => readClawPackageFixture("production");
const reasonOf = (files: PackageFile[]) => {
  const result = clawPackageToTemplate(asRecord(files));
  if (result.ok) throw new Error("expected the package to be refused");
  return result.reason;
};

describe("Bundled Recipes on production and non-production Mission types", () => {
  it("keeps a Mission type without production on creative-instructions-only recipes", () => {
    const result = clawPackageToTemplate(asRecord(production()));
    if (!result.ok) throw new Error(result.reason);
    const post = result.template.recipes?.find((r) => r.missionType === "write_post");
    expect(post?.technicalRecipe).toBeUndefined();
  });

  it("refuses the default flag from version 3", () => {
    const files = editProfile(production(), (y) => y.replace("path: recipes/write_post/freeform.yml\n", "path: recipes/write_post/freeform.yml\n        default: true\n"));
    expect(reasonOf(files)).toContain("default");
    expect(reasonOf(files)).toContain("schemaVersion 3");
  });

  it("does not require a default recipe from version 3", () => {
    expect(clawPackageToTemplate(asRecord(production())).ok).toBe(true);
  });

  const SCHEDULE = "    defaultSchedule:\n      unit: daily\n      hour: 8\n      minute: 0\n";
  const withSchedule = (files: PackageFile[], type: string, extra: string) =>
    editProfile(files, (y) => y.replace(new RegExp(`(  - type: ${type}\\n(?:    .*\\n|      .*\\n|        .*\\n)*)`), (block) => `${block}${SCHEDULE}${extra}`));

  it("a default Schedule of a creative Mission type names its recipe by id", () => {
    const files = withSchedule(production(), "write_post", "      recipe: freeform\n");
    const result = clawPackageToTemplate(asRecord(files));
    if (!result.ok) throw new Error(result.reason);
    expect(result.template.manifest.missionTypes?.find((m) => m.type === "write_post")?.defaultSchedule).toEqual({ unit: "daily", hour: 8, minute: 0, recipe: "freeform" });
  });

  it("refuses a default Schedule of a creative Mission type that names no recipe", () => {
    const reason = reasonOf(withSchedule(production(), "write_post", ""));
    expect(reason).toContain("defaultSchedule.recipe");
  });

  it("refuses a default Schedule naming a recipe the Mission type does not declare", () => {
    const reason = reasonOf(withSchedule(production(), "write_post", "      recipe: nope\n"));
    expect(reason).toContain("nope");
  });

  it("refuses a recipe on the default Schedule of an operational Mission type", () => {
    const reason = reasonOf(withSchedule(production(), "moderate", "      recipe: freeform\n"));
    expect(reason).toContain("operational");
  });

  it("refuses production on an operational Mission type", () => {
    const files = editProfile(production(), (y) => `${y}    production:\n      server: video-mcp\n      produceTool: produce_clip\n`);
    const reason = reasonOf(files);
    expect(reason).toContain("production");
    expect(reason).toContain("creative");
  });

  it("refuses production from a version 2 package", () => {
    const files = editProfile(production(), (y) => y.replace("schemaVersion: 4", "schemaVersion: 2"));
    expect(reasonOf(files)).toContain("schemaVersion 4");
  });

  it.each([
    ["no server", "      server: video-mcp\n", ""],
    ["no produceTool", "      produceTool: produce_clip\n", ""],
    ["an unknown key", "      produceTool: produce_clip\n", "      produceTool: produce_clip\n      timeout: 5\n"],
    ["a server the Template does not declare", "server: video-mcp\n      produceTool", "server: other-mcp\n      produceTool"],
  ])("refuses a production declaration with %s", (_label, from, to) => {
    const files = editProfile(production(), (y) => y.replace(from, to));
    expect(reasonOf(files)).toContain("production");
  });

  it("refuses a Bundled Recipe of a production Mission type without a technicalRecipe", () => {
    const files = editFile(production(), "recipes/make_clip/quick.yml", (t) => t.replace(/technicalRecipe:\n(  .*\n)+/, ""));
    expect(reasonOf(files)).toContain("recipes/make_clip/quick.yml");
    expect(reasonOf(files)).toContain("technicalRecipe");
  });

  it.each([
    ["a list", "technicalRecipe: []\n"],
    ["a string", "technicalRecipe: scenes\n"],
  ])("refuses a technicalRecipe that is %s", (_label, replacement) => {
    const files = editFile(production(), "recipes/make_clip/quick.yml", (t) => t.replace(/technicalRecipe:\n(  .*\n)+/, replacement));
    expect(reasonOf(files)).toContain("technicalRecipe");
    expect(reasonOf(files)).toContain("object");
  });

  it("refuses a Technical Recipe key Convex cannot store, with a JSON Pointer, the recipe file and the Mission type (a new refusal)", () => {
    const files = editFile(production(), "recipes/make_clip/quick.yml", (t) => t.replace("instructions:", "  meta:\n    _x: 1\ninstructions:"));
    const reason = reasonOf(files);
    expect(reason).toContain('missionTypes["make_clip"].recipes["quick"]');
    expect(reason).toContain("recipes/make_clip/quick.yml");
    expect(reason).toContain('technicalRecipe /meta/_x: key "_x" cannot be stored by Convex (MVP limitation');
  });

  it("refuses a technicalRecipe on a Mission type without production", () => {
    const files = editFile(production(), "recipes/write_post/freeform.yml", (t) => `${t}technicalRecipe:\n  scenes: []\n`);
    const reason = reasonOf(files);
    expect(reason).toContain("technicalRecipe");
    expect(reason).toContain("production");
  });

  it("refuses a prompt in a recipe file from version 3: the permanent prompt is Technical Recipe", () => {
    const files = editFile(production(), "recipes/make_clip/quick.yml", (t) => `${t}prompt: Open with a fact.\n`);
    expect(reasonOf(files)).toContain("prompt");
  });

  it("refuses an unknown key in a Recipe file", () => {
    const files = editFile(production(), "recipes/make_clip/quick.yml", (t) => `${t}mood: loud\n`);
    expect(reasonOf(files)).toContain("mood");
  });
});

describe("The production server is Convex-only", () => {
  const withExternalJob = (server: string) => (yaml: string) =>
    `${yaml}externalJobsByMissionType:\n  write_post:\n    produce_text:\n      server: ${server}\n      mcpTool: get_text_status\n      statusField: status\n      terminalStates:\n        completed: [done]\n        failed: [error]\n      resultStatus: success\n      artifactKind: markdown\n      onComplete: terminal\n`;

  it("refuses an External Job on the production server from a Mission type without production", () => {
    const reason = reasonOf(editProfile(production(), withExternalJob("video-mcp")));
    expect(reason).toContain("video-mcp");
    expect(reason).toContain("write_post");
    expect(reason).toContain("production");
  });

  it("refuses a review on the production server from a Mission type without production", () => {
    const files = editProfile(production(), (y) =>
      y.replace(
        "    payload: '{\"topic\":\"\"}'\n",
        "    payload: '{\"topic\":\"\"}'\n    review:\n      kind: markdown\n      server: video-mcp\n      path: /posts/{id}\n      actions: []\n",
      ),
    );
    const reason = reasonOf(files);
    expect(reason).toContain("video-mcp");
    expect(reason).toContain("write_post");
  });

  it("accepts an External Job on another server from a Mission type without production", () => {
    const files = editProfile(production(), (y) =>
      withExternalJob("text-mcp")(y.replace("missionTypes:", "  - name: text-mcp\n    transport: streamable-http\n    url: https://text.example.com/mcp\nmissionTypes:")),
    );
    const result = clawPackageToTemplate(asRecord(files));
    if (!result.ok) throw new Error(result.reason);
  });
});
