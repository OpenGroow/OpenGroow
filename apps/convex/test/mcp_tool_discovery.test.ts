import { afterEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../_generated/api";
import schema from "../schema";
import { getTemplateRegistry } from "../template_registry";
import { readEffectiveToolSchema } from "../mcp_tool_schemas";
import { insertInstance } from "./instance_fixture";
import { FAKE_TOOLS_URL, stubToolsListMcp, type FakeTool } from "./helpers/fake_tools_list_mcp";
import { readClawPackageFixture, withFile, type PackageFile } from "../../../packages/agent-templates/src/__fixtures__/claw-package";

// Native tool discovery at install (ADR-094, #273): installing a version 4 Template calls `tools/list` on its production
// server from Convex, caches the native schemas with a fingerprint and an origin, and refuses an install the server
// cannot honour. The seam is the install action against a fake MCP that answers only `tools/list`.
const PROJECT = "openclaw-discovery";
const TEMPLATE = "@example/image-generator";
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

// The fixture's recipe holds a `$generate` marker, which Convex cannot store (a later ticket of the programme).
const RECIPE = "recipes/generate_image/product-photo.yml";
function generic(version = "1.0.0", edit: (profile: string) => string = (p) => p): PackageFile[] {
  let files = withFile(readClawPackageFixture("generic-sync"), "package.json", JSON.stringify({ name: TEMPLATE, version, openclaw: { claw: "CLAW.md" } }));
  const recipe = files.find((f) => f.path === RECIPE)!.content;
  files = withFile(files, RECIPE, recipe.replace(/ {2}prompt:\n {4}\$generate: .*\n/, "  prompt: A premium product photograph.\n"));
  return withFile(files, "profiles/opengroow.yml", edit(files.find((f) => f.path === "profiles/opengroow.yml")!.content));
}

const GENERATE: FakeTool = {
  name: "generate_image",
  description: "Generates an image.",
  inputSchema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: { prompt: { type: "string" }, size: { $ref: "#/$defs/size" } }, $defs: { size: { enum: ["s", "m"] } } },
  outputSchema: { type: "object", properties: { imageUrl: { type: "string" } } },
};
const LIST_STYLES: FakeTool = { name: "list_styles", inputSchema: { type: "object", properties: {} } };

async function seed() {
  const t = convexTest(schema, modules);
  const now = new Date().toISOString();
  await t.run((ctx) =>
    insertInstance(ctx, { jobId: "job-discovery", status: "running", runtimeStatus: "linked", runtimeReady: true, createdAt: now, openclawId: PROJECT, updatedAt: now }),
  );
  return t;
}
const addFromGit = (t: Awaited<ReturnType<typeof seed>>, files: PackageFile[]) =>
  t.action(internal.template_install_local.addFromGit, { projectId: PROJECT, files, gitOrigin: GIT_ORIGIN });
// A stored or returned value cannot hold a `$ref` key, so the read crosses `t.run` as JSON text.
const effective = async (t: Awaited<ReturnType<typeof seed>>, tool: string) => {
  const json = await t.run(async (ctx) => JSON.stringify(await readEffectiveToolSchema(ctx, { instanceId: PROJECT, templateId: TEMPLATE, server: SERVER, tool })));
  return JSON.parse(json) as Awaited<ReturnType<typeof readEffectiveToolSchema>>;
};
const installed = (t: Awaited<ReturnType<typeof seed>>) => t.run((ctx) => getTemplateRegistry(ctx).resolve(PROJECT, TEMPLATE));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("native tool discovery at install", () => {
  it("stores the native schemas of a server that answers only tools/list, with a fingerprint and the native origin", async () => {
    const fake = stubToolsListMcp({ tools: [GENERATE, LIST_STYLES] });
    const t = await seed();
    await addFromGit(t, generic());

    expect(fake.calls.map((c) => c.method)).toEqual(["tools/list"]);
    const produce = (await effective(t, "generate_image"))!;
    expect(produce.input).toEqual(GENERATE.inputSchema);
    expect(produce.output).toEqual(GENERATE.outputSchema);
    expect(produce.inputOrigin).toBe("native");
    expect(produce.outputOrigin).toBe("native");
    expect(produce.fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(produce.description).toBe("Generates an image.");
    // A tool without an output schema is handled.
    const styles = (await effective(t, "list_styles"))!;
    expect(styles.output).toBeUndefined();
    expect(styles.outputOrigin).toBeUndefined();
    expect(await effective(t, "unknown_tool")).toBeNull();
  });

  it("reads every page of a paginated tools/list", async () => {
    stubToolsListMcp({ tools: [LIST_STYLES, GENERATE], pageSize: 1 });
    const t = await seed();
    await addFromGit(t, generic());
    expect(await effective(t, "generate_image")).not.toBeNull();
  });

  it("refuses the install naming the declared tool the server does not expose", async () => {
    stubToolsListMcp({ tools: [LIST_STYLES] });
    const t = await seed();
    await expect(addFromGit(t, generic())).rejects.toThrow(/generate_image/);
    expect(await installed(t)).toBeFalsy();
    expect(await effective(t, "list_styles")).toBeNull();
  });

  it.each([
    ["unreachable", { unreachable: true }],
    ["failing (HTTP 503)", { status: 503 }],
  ])("leaves no half-installed Template and a retryable error when the server is %s", async (_label, options) => {
    stubToolsListMcp({ tools: [GENERATE], ...options });
    const t = await seed();
    const error = await addFromGit(t, generic()).catch((e) => e);
    expect(error.data).toMatchObject({ code: "mcp_discovery_failed", retryable: true });
    expect(error.data.message).toMatch(/image-mcp/);
    expect(await installed(t)).toBeFalsy();
  });

  it("refuses an answer that is not a tool list, without retry", async () => {
    stubToolsListMcp({ tools: [GENERATE], garbage: true });
    const t = await seed();
    const error = await addFromGit(t, generic()).catch((e) => e);
    expect(error.data).toMatchObject({ retryable: false });
    expect(await installed(t)).toBeFalsy();
  });

  it("gives the same fingerprint to the same schema content, whatever the key order", async () => {
    stubToolsListMcp({ tools: [GENERATE] });
    const t = await seed();
    await addFromGit(t, generic());
    const first = (await effective(t, "generate_image"))!.fingerprint;

    const reordered = { ...GENERATE, inputSchema: Object.fromEntries(Object.entries(GENERATE.inputSchema as object).reverse()) };
    stubToolsListMcp({ tools: [reordered] });
    await addFromGit(t, generic("1.0.1"));
    expect((await effective(t, "generate_image"))!.fingerprint).toBe(first);

    stubToolsListMcp({ tools: [{ ...GENERATE, outputSchema: { type: "object" } }] });
    await addFromGit(t, generic("1.0.2"));
    expect((await effective(t, "generate_image"))!.fingerprint).not.toBe(first);
  });

  it("sends the declared headers to the server but never stores them", async () => {
    const fake = stubToolsListMcp({ tools: [GENERATE] });
    const t = await seed();
    const withHeader = generic("1.0.0", (p) => p.replace("    url: https://images.example.com/mcp\n", `    url: ${FAKE_TOOLS_URL}\n    headers:\n      X-Api-Key: secret-value-123\n`));
    await addFromGit(t, withHeader);
    expect(fake.calls[0]!.headers["X-Api-Key"]).toBe("secret-value-123");
    const rows = await t.run(async (ctx) => ctx.db.query("mcpToolSchemas").collect());
    expect(rows).not.toHaveLength(0);
    expect(JSON.stringify(rows)).not.toContain("secret-value-123");
  });

  it("leaves a version 3 Template untouched: no tools/list call, nothing cached", async () => {
    const fake = stubToolsListMcp({ tools: [] });
    const t = await seed();
    await t.action(internal.template_install_local.addFromGit, {
      projectId: PROJECT,
      files: readV3(),
      gitOrigin: GIT_ORIGIN,
    });
    expect(fake.calls).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("mcpToolSchemas").collect())).toEqual([]);
  });
});

describe("a server that wants a session", () => {
  it("is initialised once, then asked for its tools with the session id", async () => {
    const seen: Array<{ method: string; session: string | null }> = [];
    const answer = (body: unknown, headers: Record<string, string> = {}) => ({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? "application/json" : (headers[k.toLowerCase()] ?? null)) },
      json: async () => body,
      text: async () => JSON.stringify(body),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string; headers: Record<string, string> }) => {
        const rpc = JSON.parse(init.body) as { id: number; method: string };
        const session = init.headers["Mcp-Session-Id"] ?? null;
        seen.push({ method: rpc.method, session });
        if (rpc.method === "initialize") return answer({ jsonrpc: "2.0", id: rpc.id, result: {} }, { "mcp-session-id": "session-1" });
        if (rpc.method === "tools/list" && session !== "session-1") return answer({ jsonrpc: "2.0", id: rpc.id, error: { code: -32000, message: "Server not initialized" } });
        return answer({ jsonrpc: "2.0", id: rpc.id, result: { tools: [GENERATE] } });
      }),
    );
    const t = await seed();
    await addFromGit(t, generic());
    expect(seen.map((c) => c.method)).toEqual(["tools/list", "initialize", "notifications/initialized", "tools/list"]);
    expect(seen[3]!.session).toBe("session-1");
    expect(await effective(t, "generate_image")).not.toBeNull();
  });
});

function readV3(): PackageFile[] {
  return withFile(readClawPackageFixture("production"), "package.json", JSON.stringify({ name: "@example/production", version: "1.0.0", openclaw: { claw: "CLAW.md" } }));
}
