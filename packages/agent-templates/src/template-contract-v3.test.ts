import { describe, expect, it } from "vitest";
import { clawPackageToTemplate, isTemplateVersionRunnable, profileSchemaVersionOf } from "./index.js";
import { validatePackage } from "./validate-package.js";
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

describe("Template contract v3: production and technicalRecipe", () => {
  it("validates and reads a v3 package: production on a Mission type, a Technical Recipe per Bundled Recipe", () => {
    const result = clawPackageToTemplate(asRecord(production()));
    if (!result.ok) throw new Error(result.reason);
    const clip = result.template.manifest.missionTypes?.find((m) => m.type === "make_clip");
    expect(clip?.production).toEqual({ server: "video-mcp", produceTool: "produce_clip" });
    expect(result.template.recipes?.filter((r) => r.missionType === "make_clip")).toEqual([
      {
        missionType: "make_clip",
        id: "quick",
        name: "Quick clip",
        description: "One scene, a title and a voice-over.",
        technicalRecipe: {
          scenes: [{ layout: "title-over-footage", durationSeconds: 8 }],
          output: { width: 1080, height: 1920 },
        },
        schemaVersion: "1",
        instructions: "Write the title and the voice-over from the Mission Brief.",
        constraints: ["Title under 40 characters"],
      },
      expect.objectContaining({ id: "story" }),
    ]);
    expect(validatePackage(production())).toEqual({ ok: true, id: "@acme/production", version: "1.0.0" });
  });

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
    const files = editProfile(production(), (y) => y.replace("schemaVersion: 3", "schemaVersion: 2"));
    expect(reasonOf(files)).toContain("schemaVersion 3");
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
    const files = editFile(production(), "recipes/make_clip/quick.yml", (t) => t.replace(/technicalRecipe:\n(  .*\n)+/, "").replace('schemaVersion: "1"\n', ""));
    expect(reasonOf(files)).toContain("recipes/make_clip/quick.yml");
    expect(reasonOf(files)).toContain("technicalRecipe");
  });

  it("refuses a technicalRecipe without its schemaVersion, and a schemaVersion without technicalRecipe", () => {
    const noVersion = editFile(production(), "recipes/make_clip/quick.yml", (t) => t.replace('schemaVersion: "1"\n', ""));
    expect(reasonOf(noVersion)).toContain("schemaVersion");
    const noRecipe = editFile(production(), "recipes/write_post/freeform.yml", (t) => `${t}schemaVersion: "1"\n`);
    expect(reasonOf(noRecipe)).toContain("schemaVersion");
  });

  it("refuses a recipe schemaVersion written as a YAML number and tells to quote it", () => {
    const files = editFile(production(), "recipes/make_clip/quick.yml", (t) => t.replace('schemaVersion: "1"', "schemaVersion: 2"));
    expect(reasonOf(files)).toContain("recipes/make_clip/quick.yml");
    expect(reasonOf(files)).toContain("quote");
  });

  it("refuses an empty recipe schemaVersion", () => {
    const files = editFile(production(), "recipes/make_clip/quick.yml", (t) => t.replace('schemaVersion: "1"', 'schemaVersion: ""'));
    expect(reasonOf(files)).toContain("schemaVersion");
  });

  it.each(["2.1", "v2", "2025-01"])("accepts the opaque recipe schemaVersion %s as written", (version) => {
    const files = editFile(production(), "recipes/make_clip/quick.yml", (t) => t.replace('schemaVersion: "1"', `schemaVersion: "${version}"`));
    const result = clawPackageToTemplate(asRecord(files));
    expect(result.ok).toBe(true);
    if (result.ok) expect(JSON.stringify(result)).toContain(`"schemaVersion":"${version}"`);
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
    const files = editFile(production(), "recipes/write_post/freeform.yml", (t) => `${t}schemaVersion: "1"\ntechnicalRecipe:\n  scenes: []\n`);
    const reason = reasonOf(files);
    expect(reason).toContain("technicalRecipe");
    expect(reason).toContain("production");
  });

  it("refuses a prompt in a recipe file from version 3: the permanent prompt is Technical Recipe", () => {
    const files = editFile(production(), "recipes/make_clip/quick.yml", (t) => `${t}prompt: Open with a fact.\n`);
    expect(reasonOf(files)).toContain("prompt");
  });

  it("refuses an unknown key in a v3 recipe file", () => {
    const files = editFile(production(), "recipes/make_clip/quick.yml", (t) => `${t}mood: loud\n`);
    expect(reasonOf(files)).toContain("mood");
  });
});

describe("Template contract v3: the production server is Convex-only", () => {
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

describe("Template contract v3: versions below 3", () => {
  it("reads a version 2 package but starts no new Run from it", () => {
    const studio = clawPackageToTemplate(asRecord(readClawPackageFixture("studio-v2")));
    if (!studio.ok) throw new Error(studio.reason);
    expect(profileSchemaVersionOf(studio.template.manifest)).toBe(2);
    expect(isTemplateVersionRunnable(studio.template.manifest)).toBe(false);
    // Its recipes stay readable.
    expect(studio.template.recipes?.length).toBeGreaterThan(0);
  });

  it("runs a version 3 manifest", () => {
    const result = clawPackageToTemplate(asRecord(production()));
    if (!result.ok) throw new Error(result.reason);
    expect(isTemplateVersionRunnable(result.template.manifest)).toBe(true);
  });

  it("refuses to publish a version 2 package: the validator is for the current contract", () => {
    const result = validatePackage(readClawPackageFixture("studio-v2"));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toContain("schemaVersion 3");
  });

  it("refuses a schemaVersion it does not know", () => {
    const files = editProfile(production(), (y) => y.replace("schemaVersion: 3", "schemaVersion: 5"));
    expect(reasonOf(files)).toContain("unsupported schemaVersion 5");
    expect(reasonOf(files)).toContain("1, 2, 3 and 4");
  });
});

describe("Template contract v3: recipeProvider (ADR-093)", () => {
  const PROVIDER_PROFILE = `schemaVersion: 3
category: marketing
recipeProvider: true
mcpServers:
  - name: video-mcp
    transport: streamable-http
    url: https://video.example.com/mcp
missionTypes:
  - type: produce_video
    kind: creative
    agentsMd: make_clip.md
    label: Create Video
    payload: '{}'
    production:
      server: video-mcp
      produceTool: produce_video
`;
  const provider = (profile = PROVIDER_PROFILE) => withFile(production(), PROFILE, profile);

  it("accepts a version 3 Template with recipeProvider and no Bundled Recipe", () => {
    const result = clawPackageToTemplate(asRecord(provider()));
    if (!result.ok) throw new Error(result.reason);
    expect(result.template.manifest.recipeProvider).toBe(true);
    expect(result.template.recipes).toBeUndefined();
    expect(validatePackage(provider()).ok).toBe(true);
  });

  it("refuses recipeProvider below version 3", () => {
    const reason = reasonOf(provider(PROVIDER_PROFILE.replace("schemaVersion: 3", "schemaVersion: 2")));
    expect(reason).toContain("recipeProvider");
    expect(reason).toContain("schemaVersion 3");
  });

  it("refuses a Template with neither a Bundled Recipe nor recipeProvider", () => {
    const reason = reasonOf(provider(PROVIDER_PROFILE.replace("recipeProvider: true\n", "")));
    expect(reason).toContain("recipes");
    expect(reason).toContain("recipeProvider");
  });

  it.each(["false", '"yes"', "1"])("refuses recipeProvider: %s", (value) => {
    expect(reasonOf(provider(PROVIDER_PROFILE.replace("recipeProvider: true", `recipeProvider: ${value}`)))).toContain("recipeProvider");
  });

  it("refuses recipeProvider without a production Mission type", () => {
    const reason = reasonOf(provider(PROVIDER_PROFILE.replace(/    production:\n.*\n.*\n/, "")));
    expect(reason).toContain("recipeProvider");
    expect(reason).toContain("production");
  });

  it("refuses a Recipe Provider Template whose production Mission type is not produce_video", () => {
    const reason = reasonOf(provider(PROVIDER_PROFILE.replace("type: produce_video", "type: make_clip")));
    expect(reason).toContain("produce_video");
  });

  it("refuses a second production Mission type on a Recipe Provider Template", () => {
    const second = PROVIDER_PROFILE.split("missionTypes:\n")[1]!.replace("produce_video\n    kind", "other\n    kind").replace("agentsMd: make_clip.md", "agentsMd: write_post.md");
    const reason = reasonOf(provider(`${PROVIDER_PROFILE}${second.replace("type: produce_video", "type: other")}`));
    expect(reason).toContain("one production Mission type");
  });

  it("refuses a payload field on the production Mission type of a Recipe Provider Template", () => {
    const reason = reasonOf(provider(`${PROVIDER_PROFILE}    fields:\n      - key: topic\n        label: Topic\n        type: text\n`));
    expect(reason).toContain("fields");
  });

  it("still requires Bundled Recipes on a creative Mission type that is not the production one", () => {
    const other = `  - type: write_post
    kind: creative
    agentsMd: write_post.md
    label: Write a post
    payload: '{}'
`;
    expect(reasonOf(provider(`${PROVIDER_PROFILE}${other}`))).toContain("recipes");
  });

  it("keeps a Template at version 3 with one Bundled Recipe and no recipeProvider valid", () => {
    expect(clawPackageToTemplate(asRecord(production())).ok).toBe(true);
  });
});
