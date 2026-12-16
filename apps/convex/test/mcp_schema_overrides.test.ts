import { afterEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../_generated/api";
import schema from "../schema";
import { getTemplateRegistry } from "../template_registry";
import { readEffectiveToolSchema, schemaFingerprint } from "../mcp_tool_schemas";
import { applyOverrides } from "../mcp_schema_overrides";
import { rereadToolSchema } from "../mcp_tool_refresh";
import { insertInstance } from "./instance_fixture";
import { stubToolsListMcp } from "./helpers/fake_tools_list_mcp.helpers";
import { SHAPES, serveShape, shapeFiles, toolOf, type McpShape } from "./helpers/mcp_shapes.helpers";
import type { PackageFile } from "../../../packages/agent-templates/src/__fixtures__/claw-package";

// Schema Overrides applied to the Effective Tool Schema at install (ADR-094, #274). The seam is the install action
// against a fake MCP that answers only `tools/list`, over every MCP shape of helpers/mcp_shapes.helpers.ts.
const PROJECT = "openclaw-overrides";
const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../template_install_local.ts": () => import("../template_install_local.js"),
  "../mcp_discovery_state.ts": () => import("../mcp_discovery_state.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../mcp_tool_refresh.ts": () => import("../mcp_tool_refresh.js"),
  "../mcp_tool_schemas.ts": () => import("../mcp_tool_schemas.js"),
  "../project_templates.ts": () => import("../project_templates.js"),
  "../schedules.ts": () => import("../schedules.js"),
  "../recipe_save_node.ts": () => import("../recipe_save_node.js"),
  "../recipe_save.ts": () => import("../recipe_save.js"),
};
const GIT_ORIGIN = { repository: "https://github.com/example/image-generator", tag: "v1.0.0", archiveDigest: `sha256:${"a".repeat(64)}` };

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
const effective = async (t: T, shape: McpShape) => {
  const json = await t.run(async (ctx) => JSON.stringify(await readEffectiveToolSchema(ctx, { instanceId: PROJECT, templateId: shape.templateId, server: shape.server, tool: shape.produceTool })));
  return JSON.parse(json) as NonNullable<Awaited<ReturnType<typeof readEffectiveToolSchema>>>;
};
const row = (t: T, shape: McpShape) => t.run(async (ctx) => (await ctx.db.query("mcpToolSchemas").collect()).find((r) => r.tool === shape.produceTool)!);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(SHAPES)("Schema Overrides at install: $label", (shape: McpShape) => {
  const GENERATE = toolOf(shape, shape.produceTool);
  const NATIVE_INPUT = GENERATE.inputSchema;
  const NATIVE_OUTPUT = GENERATE.outputSchema;
  const overrides = (edit?: (profile: string) => string) => shapeFiles(shape, { withOverrides: true, editProfile: edit });

  it("makes the override the Effective Tool Schema, keeps the native one and fingerprints the override", async () => {
    stubToolsListMcp(serveShape(shape));
    const t = await seed();
    const files = overrides();
    await addFromGit(t, files);

    const input = fileContent(files, `schemas/${shape.produceTool}.input.json`);
    const output = fileContent(files, `schemas/${shape.produceTool}.output.json`);
    const schema = await effective(t, shape);
    expect(schema.input).toEqual(input);
    expect(schema.output).toEqual(output);
    expect(schema.inputOrigin).toBe("override");
    expect(schema.outputOrigin).toBe("override");
    expect(schema.fingerprint).toBe(await schemaFingerprint(JSON.stringify(input), JSON.stringify(output)));

    const stored = await row(t, shape);
    expect(JSON.parse(stored.nativeInputSchemaJson)).toEqual(NATIVE_INPUT);
    expect(JSON.parse(stored.nativeOutputSchemaJson!)).toEqual(NATIVE_OUTPUT);
    expect(stored.nativeFingerprint).toBe(await schemaFingerprint(JSON.stringify(NATIVE_INPUT), JSON.stringify(NATIVE_OUTPUT)));
    expect(stored.nativeFingerprint).not.toBe(stored.fingerprint);
  });

  it("replaces outright: a native property absent from the override is absent from the effective schema", async () => {
    stubToolsListMcp(serveShape(shape));
    const t = await seed();
    await addFromGit(t, overrides());
    const schema = await effective(t, shape);
    const overridden = Object.keys(fileContent(overrides(), `schemas/${shape.produceTool}.input.json`).properties);
    expect(Object.keys((schema.input as { properties: object }).properties).sort()).toEqual([...overridden].sort());
    expect(schema.input).not.toEqual(NATIVE_INPUT);
  });

  it("replaces only the input when only the input is overridden", async () => {
    stubToolsListMcp(serveShape(shape));
    const t = await seed();
    await addFromGit(t, overrides((p) => p.replace(/\n {8}output: schemas\/generate_image.output.json/, "")));
    const schema = await effective(t, shape);
    expect(schema.inputOrigin).toBe("override");
    expect(schema.outputOrigin).toBe("native");
    expect(schema.output).toEqual(NATIVE_OUTPUT);
  });

  it("replaces only the output when only the output is overridden", async () => {
    stubToolsListMcp(serveShape(shape));
    const t = await seed();
    await addFromGit(t, overrides((p) => p.replace(/\n {8}input: schemas\/generate_image.input.json/, "")));
    const schema = await effective(t, shape);
    expect(schema.inputOrigin).toBe("native");
    expect(schema.input).toEqual(NATIVE_INPUT);
    expect(schema.outputOrigin).toBe("override");
  });

  it("keeps the native schema as the effective one without any override", async () => {
    stubToolsListMcp(serveShape(shape));
    const t = await seed();
    await addFromGit(t, overrides((p) => p.replace(/ {6}schemaOverrides:\n {8}input: .*\n {8}output: .*\n/, "")));
    const schema = await effective(t, shape);
    expect(schema.input).toEqual(NATIVE_INPUT);
    expect(schema.inputOrigin).toBe("native");
    expect(schema.fingerprint).toBe((await row(t, shape)).nativeFingerprint);
  });

  it("refuses the install naming the tool when the server does not expose the overridden tool", async () => {
    stubToolsListMcp({ tools: [{ name: "other_tool", inputSchema: { type: "object" } }] });
    const t = await seed();
    const error = await addFromGit(t, overrides()).catch((e) => e);
    expect(error.data.code).toBe("mcp_tool_missing");
    expect(error.data.message).toContain(shape.produceTool);
    expect(await t.run((ctx) => getTemplateRegistry(ctx).resolve(PROJECT, shape.templateId))).toBeFalsy();
  });
});

describe.each(SHAPES)("Schema Overrides after a schema re-read: $label", (shape: McpShape) => {
  const TOOL = toolOf(shape, shape.produceTool);

  it.each(["input", "output"] as const)("stay applied when the %s side alone is overridden, the other side following the server", async (side) => {
    const served = shape.tools;
    const fake = stubToolsListMcp({ tools: served });
    const t = await seed();
    const other = side === "input" ? "output" : "input";
    const files = shapeFiles(shape, { withOverrides: true, editProfile: (p) => p.replace(new RegExp(`\\n {8}${other}: schemas/.*\\.json`), "") });
    await addFromGit(t, files);
    const overridden = (await effective(t, shape))[side];
    // The service changed both of its schemas since the install.
    const changed = { ...TOOL, inputSchema: { ...(TOOL.inputSchema as Record<string, unknown>), title: "Second edition" }, outputSchema: { type: "object", title: "Second edition" } };
    Object.assign(fake.options, { tools: served.map((tool) => (tool.name === shape.produceTool ? changed : tool)) });

    expect(await t.action((ctx) => rereadToolSchema(ctx, { instanceId: PROJECT, templateId: shape.templateId, server: shape.server, tool: shape.produceTool }))).toEqual({ ok: true });

    const after = await effective(t, shape);
    expect(after[side]).toEqual(overridden);
    expect(after[`${side}Origin`]).toBe("override");
    expect(after[other]).toEqual(side === "input" ? changed.outputSchema : changed.inputSchema);
    expect(after.fingerprint).toBe(await schemaFingerprint(JSON.stringify(after.input), JSON.stringify(after.output)));
  });
});

describe("applyOverrides", () => {
  const NATIVE_INPUT = { type: "object", properties: { prompt: { type: "string" } } };
  const SERVER = "image-mcp";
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
