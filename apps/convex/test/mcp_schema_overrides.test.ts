import { afterEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../_generated/api";
import schema from "../schema";
import { getTemplateRegistry } from "../template_registry";
import { readEffectiveToolSchema, schemaFingerprint } from "../mcp_tool_schemas";
import { applyOverrides } from "../mcp_schema_overrides";
import { insertInstance } from "./instance_fixture";
import { stubToolsListMcp, type FakeTool } from "./helpers/fake_tools_list_mcp";
import { readClawPackageFixture, withFile, type PackageFile } from "../../../packages/agent-templates/src/__fixtures__/claw-package";

// Schema Overrides applied to the Effective Tool Schema at install (ADR-094, #274). The seam is the install action
// against a fake MCP that answers only `tools/list`, with the generic-overrides fixture (A.3).
const PROJECT = "openclaw-overrides";
const TEMPLATE = "@example/image-generator-overrides";
const SERVER = "image-mcp";
const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../template_install_local.ts": () => import("../template_install_local.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../recipe_validation_node.ts": () => import("../recipe_validation_node.js"),
  "../recipe_validation.ts": () => import("../recipe_validation.js"),
};
const GIT_ORIGIN = { repository: "https://github.com/example/image-generator", tag: "v1.0.0", archiveDigest: `sha256:${"a".repeat(64)}` };

const NATIVE_INPUT = { type: "object", properties: { prompt: { type: "string" }, legacyFlag: { type: "boolean" } } };
const NATIVE_OUTPUT = { type: "object", properties: { imageUrl: { type: "string" } } };
const GENERATE: FakeTool = { name: "generate_image", inputSchema: NATIVE_INPUT, outputSchema: NATIVE_OUTPUT };

// The fixture's recipe holds a `$generate` marker, which Convex cannot store (a later ticket of the programme).
const RECIPE = "recipes/generate_image/product-photo.yml";
function overrides(edit: (profile: string) => string = (p) => p): PackageFile[] {
  let files = readClawPackageFixture("generic-overrides");
  const recipe = files.find((f) => f.path === RECIPE)!.content;
  files = withFile(files, RECIPE, recipe.replace(/ {2}prompt:\n {4}\$generate: .*\n/, "  prompt: A premium product photograph.\n"));
  return withFile(files, "profiles/opengroow.yml", edit(files.find((f) => f.path === "profiles/opengroow.yml")!.content));
}
const fileContent = (files: PackageFile[], path: string) => JSON.parse(files.find((f) => f.path === path)!.content);

async function seed() {
  const t = convexTest(schema, modules);
  const now = new Date().toISOString();
  await t.run((ctx) =>
    insertInstance(ctx, { jobId: "job-overrides", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: now, openclawId: PROJECT, updatedAt: now }),
  );
  return t;
}
type T = Awaited<ReturnType<typeof seed>>;
const addFromGit = (t: T, files: PackageFile[]) => t.action(internal.template_install_local.addFromGit, { projectId: PROJECT, files, gitOrigin: GIT_ORIGIN });
const effective = async (t: T) => {
  const json = await t.run(async (ctx) => JSON.stringify(await readEffectiveToolSchema(ctx, { instanceId: PROJECT, templateId: TEMPLATE, server: SERVER, tool: "generate_image" })));
  return JSON.parse(json) as NonNullable<Awaited<ReturnType<typeof readEffectiveToolSchema>>>;
};
const row = (t: T) => t.run(async (ctx) => (await ctx.db.query("mcpToolSchemas").collect())[0]!);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Schema Overrides at install", () => {
  it("makes the override the Effective Tool Schema, keeps the native one and fingerprints the override", async () => {
    stubToolsListMcp({ tools: [GENERATE] });
    const t = await seed();
    const files = overrides();
    await addFromGit(t, files);

    const input = fileContent(files, "schemas/generate_image.input.json");
    const output = fileContent(files, "schemas/generate_image.output.json");
    const schema = await effective(t);
    expect(schema.input).toEqual(input);
    expect(schema.output).toEqual(output);
    expect(schema.inputOrigin).toBe("override");
    expect(schema.outputOrigin).toBe("override");
    expect(schema.fingerprint).toBe(await schemaFingerprint(JSON.stringify(input), JSON.stringify(output)));

    const stored = await row(t);
    expect(JSON.parse(stored.nativeInputSchemaJson)).toEqual(NATIVE_INPUT);
    expect(JSON.parse(stored.nativeOutputSchemaJson!)).toEqual(NATIVE_OUTPUT);
    expect(stored.nativeFingerprint).toBe(await schemaFingerprint(JSON.stringify(NATIVE_INPUT), JSON.stringify(NATIVE_OUTPUT)));
    expect(stored.nativeFingerprint).not.toBe(stored.fingerprint);
  });

  it("replaces outright: a native property absent from the override is absent from the effective schema", async () => {
    stubToolsListMcp({ tools: [GENERATE] });
    const t = await seed();
    await addFromGit(t, overrides());
    const schema = await effective(t);
    expect(Object.keys((schema.input as { properties: object }).properties)).not.toContain("legacyFlag");
  });

  it("replaces only the input when only the input is overridden", async () => {
    stubToolsListMcp({ tools: [GENERATE] });
    const t = await seed();
    await addFromGit(t, overrides((p) => p.replace(/\n {8}output: schemas\/generate_image.output.json/, "")));
    const schema = await effective(t);
    expect(schema.inputOrigin).toBe("override");
    expect(schema.outputOrigin).toBe("native");
    expect(schema.output).toEqual(NATIVE_OUTPUT);
  });

  it("replaces only the output when only the output is overridden", async () => {
    stubToolsListMcp({ tools: [GENERATE] });
    const t = await seed();
    await addFromGit(t, overrides((p) => p.replace(/\n {8}input: schemas\/generate_image.input.json/, "")));
    const schema = await effective(t);
    expect(schema.inputOrigin).toBe("native");
    expect(schema.input).toEqual(NATIVE_INPUT);
    expect(schema.outputOrigin).toBe("override");
  });

  it("keeps the native schema as the effective one without any override", async () => {
    stubToolsListMcp({ tools: [GENERATE] });
    const t = await seed();
    await addFromGit(t, overrides((p) => p.replace(/ {6}schemaOverrides:\n {8}input: .*\n {8}output: .*\n/, "")));
    const schema = await effective(t);
    expect(schema.input).toEqual(NATIVE_INPUT);
    expect(schema.inputOrigin).toBe("native");
    expect(schema.fingerprint).toBe((await row(t)).nativeFingerprint);
  });

  it("refuses the install naming the tool when the server does not expose the overridden tool", async () => {
    stubToolsListMcp({ tools: [{ name: "other_tool", inputSchema: { type: "object" } }] });
    const t = await seed();
    const error = await addFromGit(t, overrides()).catch((e) => e);
    expect(error.data.code).toBe("mcp_tool_missing");
    expect(error.data.message).toMatch(/generate_image/);
    expect(await t.run((ctx) => getTemplateRegistry(ctx).resolve(PROJECT, TEMPLATE))).toBeFalsy();
  });
});

describe("applyOverrides", () => {
  const discovered = [{ server: SERVER, tools: [{ name: "generate_image", inputSchemaJson: JSON.stringify(NATIVE_INPUT) }] }];

  it("refuses, naming the tool and the server, an override for a tool the server does not list", () => {
    const refuse = () => applyOverrides(discovered, [{ server: SERVER, tool: "ghost_tool", inputJson: "{}" }]);
    expect(refuse).toThrow();
    try {
      refuse();
    } catch (error) {
      expect((error as { data: { code: string; message: string } }).data.code).toBe("mcp_tool_missing");
      expect((error as { data: { message: string } }).data.message).toMatch(/ghost_tool.*image-mcp/);
    }
  });

  it("leaves tools without an override untouched", () => {
    expect(applyOverrides(discovered, [])).toEqual(discovered);
  });
});
