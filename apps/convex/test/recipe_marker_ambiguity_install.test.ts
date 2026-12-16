import { afterEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../_generated/api";
import schema from "../schema";
import { getTemplateRegistry } from "../template_registry";
import { insertInstance } from "./instance_fixture";
import { stubToolsListMcp } from "./helpers/fake_tools_list_mcp.helpers";
import { readClawPackageFixture } from "../../../packages/agent-templates/src/__fixtures__/claw-package";

// Marker / literal confusion at install (ADR-094, #268): the Bundled Recipes of a version 4 package hold markers
// (`{type: generate, prompt}`); a marker is only unambiguous where the produce tool's Effective Tool Schema does not also
// accept a literal object of that shape. The install refuses an ambiguous one, with the Mission type, the recipe and a
// JSON Pointer, and writes nothing. Step 1 only checks marker locations; full Recipe validation is step 2.
const PROJECT = "openclaw-marker-ambiguity";
const TEMPLATE = "@example/image-generator";
const GIT_ORIGIN = { repository: "https://github.com/example/image-generator", tag: "v1.0.0", archiveDigest: `sha256:${"a".repeat(64)}` };
const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../template_install_local.ts": () => import("../template_install_local.js"),
  "../mcp_discovery_state.ts": () => import("../mcp_discovery_state.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../mcp_tool_refresh.ts": () => import("../mcp_tool_refresh.js"),
  "../project_templates.ts": () => import("../project_templates.js"),
  "../schedules.ts": () => import("../schedules.js"),
  "../recipe_save.ts": () => import("../recipe_save.js"),
};

const inputSchema = (prompt: unknown) => ({
  type: "object",
  properties: { width: { type: "integer" }, height: { type: "integer" }, style: { type: "string" }, prompt },
  required: ["prompt"],
  additionalProperties: false,
});
const OUTPUT = { type: "object", properties: { structuredContent: { type: "object", properties: { imageUrl: { type: "string" } } } } };

async function install(prompt: unknown) {
  stubToolsListMcp({ tools: [{ name: "generate_image", description: "Generate an image", inputSchema: inputSchema(prompt), outputSchema: OUTPUT }] });
  const t = convexTest(schema, modules);
  await t.run((ctx) => {
    const now = new Date().toISOString();
    return insertInstance(ctx, { jobId: "job-ma", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: now, openclawId: PROJECT, updatedAt: now });
  });
  const run = () => t.action(internal.template_install_local.addFromGit, { projectId: PROJECT, files: readClawPackageFixture("generic-sync"), gitOrigin: GIT_ORIGIN });
  const installed = async () => t.run(async (ctx) => Boolean(await getTemplateRegistry(ctx).resolve(PROJECT, TEMPLATE)));
  const cached = () => t.run((ctx) => ctx.db.query("mcpToolSchemas").collect().then((rows) => rows.length));
  return { run, installed, cached };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("installing a package whose markers the produce tool schema cannot tell from a literal", () => {
  it("installs when the schema forbids the literal shape at the marker (a string)", async () => {
    const { run, installed } = await install({ type: "string" });
    await run();
    expect(await installed()).toBe(true);
  });

  it("installs when the marker sits where only other object shapes are accepted", async () => {
    const { run, installed } = await install({
      oneOf: [{ type: "string" }, { type: "object", properties: { type: { const: "video" }, slot: { type: "string" } }, required: ["type", "slot"], additionalProperties: false }],
    });
    await run();
    expect(await installed()).toBe(true);
  });

  it.each([
    ["a oneOf branch with a type enum", { oneOf: [{ type: "string" }, { type: "object", properties: { type: { enum: ["generate", "x"] }, prompt: { type: "string" } }, required: ["type", "prompt"], additionalProperties: false }] }],
    ["a free-form object", { type: "object" }],
    ["any value", {}],
  ])("refuses the install when the schema accepts that literal: %s, naming the recipe and the pointer, and writes nothing", async (_label, prompt) => {
    const { run, installed, cached } = await install(prompt);
    await expect(run()).rejects.toThrow(/generate_image.*product-photo.*technicalRecipe \/prompt: the produce tool's input schema also accepts a literal object/);
    expect(await installed()).toBe(false);
    expect(await cached()).toBe(0);
  });
});
