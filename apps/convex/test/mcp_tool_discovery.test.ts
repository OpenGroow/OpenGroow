import { afterEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../_generated/api";
import schema from "../schema";
import { getTemplateRegistry } from "../template_registry";
import { readEffectiveToolSchema, schemaFingerprint } from "../mcp_tool_schemas";
import { canonicalJson } from "../mcp_tools_list";
import { insertInstance } from "./instance_fixture";
import { FAKE_TOOLS_URL, stubToolsListMcp } from "./helpers/fake_tools_list_mcp.helpers";
import { SHAPES, changeProduceTool, pageCount, serveShape, shapeFiles, toolOf, type McpShape } from "./helpers/mcp_shapes.helpers.helpers";
import { readClawPackageFixture, withFile, type PackageFile } from "../../../packages/agent-templates/src/__fixtures__/claw-package";

// Native tool discovery at install (ADR-094, #273): installing a version 4 Template calls `tools/list` on its production
// server from Convex, caches the native schemas with a fingerprint and an origin, and refuses an install the server
// cannot honour. The seam is the install action against a fake MCP that answers only `tools/list`, run over every MCP
// shape of helpers/mcp_shapes.helpers.helpers.ts: each recording of fixtures/mcp/recordings (replayed with its own cursors) and each
// synthetic shape (reconstructed, NOT a recording).
const PROJECT = "openclaw-discovery";
const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../template_install_local.ts": () => import("../template_install_local.js"),
  "../mcp_discovery_state.ts": () => import("../mcp_discovery_state.js"),
  "../project_agents_node.ts": () => import("../project_agents_node.js"),
  "../project_agents.ts": () => import("../project_agents.js"),
  "../recipe_validation_node.ts": () => import("../recipe_validation_node.js"),
  "../recipe_validation.ts": () => import("../recipe_validation.js"),
};
const DRAFT_07 = "http://json-schema.org/draft-07/schema#";
const DRAFT_2020 = "https://json-schema.org/draft/2020-12/schema";
const omit = (value: Record<string, unknown>, key: string) => Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));
/** The same content with the keys of every object (at any depth) in the opposite order. */
function reverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, reverseKeys(v)]));
  return value;
}
/** The same schema with one leaf of its deepest branch changed (a string gets a suffix, a number is incremented, a boolean flipped). */
function deepChange(value: unknown): unknown {
  let deepest: { path: Array<string | number>; depth: number } = { path: [], depth: -1 };
  const walk = (node: unknown, path: Array<string | number>) => {
    if (node && typeof node === "object") for (const [k, v] of Object.entries(node)) walk(v, [...path, Array.isArray(node) ? Number(k) : k]);
    else if (path.length > deepest.depth) deepest = { path, depth: path.length };
  };
  walk(value, []);
  const copy = structuredClone(value) as Record<string | number, unknown>;
  let parent: Record<string | number, unknown> = copy;
  for (const key of deepest.path.slice(0, -1)) parent = parent[key] as Record<string | number, unknown>;
  const last = deepest.path[deepest.path.length - 1]!;
  const leaf = parent[last];
  parent[last] = typeof leaf === "string" ? `${leaf}-changed` : typeof leaf === "number" ? leaf + 1 : typeof leaf === "boolean" ? !leaf : "changed";
  return copy;
}
const GIT_ORIGIN = { repository: "https://github.com/example/image-generator", tag: "v1.0.0", archiveDigest: `sha256:${"a".repeat(64)}` };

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
afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(SHAPES)("native tool discovery at install: $label", (shape: McpShape) => {
  const TEMPLATE = shape.templateId;
  const SERVER = shape.server;
  const GENERATE = toolOf(shape, shape.produceTool);
  const OTHER = toolOf(shape, shape.otherTool);
  const generic = (version = "1.0.0", editProfile?: (profile: string) => string) => shapeFiles(shape, { version, editProfile });
  // A stored or returned value cannot hold a `$ref` key, so the read crosses `t.run` as JSON text.
  const effective = async (t: Awaited<ReturnType<typeof seed>>, tool: string) => {
    const json = await t.run(async (ctx) => JSON.stringify(await readEffectiveToolSchema(ctx, { instanceId: PROJECT, templateId: TEMPLATE, server: SERVER, tool })));
    return JSON.parse(json) as Awaited<ReturnType<typeof readEffectiveToolSchema>>;
  };
  const installed = (t: Awaited<ReturnType<typeof seed>>) => t.run((ctx) => getTemplateRegistry(ctx).resolve(PROJECT, TEMPLATE));

  it("stores the native schemas of a server that answers only tools/list, with a fingerprint and the native origin", async () => {
    const fake = stubToolsListMcp(serveShape(shape));
    const t = await seed();
    await addFromGit(t, generic());

    // One `tools/list` call per page, nothing else, each with the cursor the previous page returned.
    expect(fake.calls.map((c) => c.method)).toEqual(Array(pageCount(shape)).fill("tools/list"));
    expect(fake.calls.map((c) => c.params?.cursor)).toEqual([undefined, ...(shape.pages ?? []).map((p) => p.nextCursor).filter(Boolean)].slice(0, pageCount(shape)));
    const produce = (await effective(t, shape.produceTool))!;
    expect(produce.input).toEqual(GENERATE.inputSchema);
    expect(produce.output).toEqual(GENERATE.outputSchema);
    expect(produce.inputOrigin).toBe("native");
    expect(produce.outputOrigin).toBe("native");
    expect(produce.fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(produce.description).toBe(GENERATE.description);
    expect(await effective(t, "unknown_tool")).toBeNull();
  });

  it("caches every tool of the server exactly as it answered it, in the dialect it answered it", async () => {
    stubToolsListMcp(serveShape(shape));
    const t = await seed();
    await addFromGit(t, generic());
    for (const tool of shape.tools) {
      const cached = (await effective(t, tool.name))!;
      expect(cached.input).toEqual(tool.inputSchema);
      expect(cached.output).toEqual(tool.outputSchema);
      expect(cached.description).toBe(tool.description);
      expect(cached.outputOrigin).toBe(tool.outputSchema === undefined ? undefined : "native");
      expect(cached.fingerprint).toBe(await schemaFingerprint(JSON.stringify(tool.inputSchema), tool.outputSchema === undefined ? undefined : JSON.stringify(tool.outputSchema)));
    }
  });

  it("reads every page of a paginated tools/list", async () => {
    stubToolsListMcp({ tools: [OTHER, GENERATE], pageSize: 1 });
    // (one tool per page, in the opposite order)
    const t = await seed();
    await addFromGit(t, generic());
    expect(await effective(t, shape.produceTool)).not.toBeNull();
  });

  it("refuses the install naming the declared tool the server does not expose", async () => {
    stubToolsListMcp({ tools: [OTHER] });
    const t = await seed();
    await expect(addFromGit(t, generic())).rejects.toThrow(new RegExp(shape.produceTool));
    expect(await installed(t)).toBeFalsy();
    expect(await effective(t, shape.otherTool)).toBeNull();
  });

  it.each([
    ["unreachable", { unreachable: true }],
    ["failing (HTTP 503)", { status: 503 }],
  ])("leaves no half-installed Template and a retryable error when the server is %s", async (_label, options) => {
    stubToolsListMcp({ tools: [GENERATE], ...options });
    const t = await seed();
    const error = await addFromGit(t, generic()).catch((e) => e);
    expect(error.data).toMatchObject({ code: "mcp_discovery_failed", retryable: true });
    expect(error.data.message).toContain(SERVER);
    expect(await installed(t)).toBeFalsy();
  });

  it("refuses an answer that is not a tool list, without retry", async () => {
    stubToolsListMcp({ tools: [GENERATE], garbage: true });
    const t = await seed();
    const error = await addFromGit(t, generic()).catch((e) => e);
    expect(error.data).toMatchObject({ retryable: false });
    expect(await installed(t)).toBeFalsy();
  });

  it("gives the same fingerprint to the same schema content, whatever the key order at any depth", async () => {
    stubToolsListMcp(serveShape(shape));
    const t = await seed();
    await addFromGit(t, generic());
    const first = (await effective(t, shape.produceTool))!.fingerprint;

    stubToolsListMcp(changeProduceTool(shape, { inputSchema: reverseKeys(GENERATE.inputSchema), outputSchema: reverseKeys(GENERATE.outputSchema) }));
    await addFromGit(t, generic("1.0.1"));
    expect((await effective(t, shape.produceTool))!.fingerprint).toBe(first);
    // The same content is stored as the same canonical text, whatever the order it came in.
    const stored = await t.run(async (ctx) => (await ctx.db.query("mcpToolSchemas").collect()).find((r) => r.tool === shape.produceTool)!);
    expect(stored.nativeInputSchemaJson).toBe(canonicalJson(GENERATE.inputSchema));
    expect(stored.nativeOutputSchemaJson).toBe(canonicalJson(GENERATE.outputSchema));
  });

  it("gives another fingerprint to any change of content, the $schema dialect included", async () => {
    const fingerprintAfter = async (change: Parameters<typeof changeProduceTool>[1], version: string) => {
      stubToolsListMcp(changeProduceTool(shape, change));
      await addFromGit(t, generic(version));
      return (await effective(t, shape.produceTool))!.fingerprint;
    };
    stubToolsListMcp(serveShape(shape));
    const t = await seed();
    await addFromGit(t, generic());
    const first = (await effective(t, shape.produceTool))!.fingerprint;

    const input = GENERATE.inputSchema as Record<string, unknown>;
    const output = GENERATE.outputSchema as Record<string, unknown>;
    const variants = [
      { outputSchema: { ...output, description: "changed" } },
      { inputSchema: { ...input, description: "changed" } },
      { inputSchema: { ...input, $schema: input.$schema === DRAFT_07 ? DRAFT_2020 : DRAFT_07 } },
      { outputSchema: { ...output, $schema: output.$schema === DRAFT_07 ? DRAFT_2020 : DRAFT_07 } },
      { inputSchema: { ...omit(input, "$schema") } },
      { inputSchema: deepChange(input) },
    ];
    const seen = new Set([first]);
    for (const [index, variant] of variants.entries()) {
      const fingerprint = await fingerprintAfter(variant, `2.0.${index}`);
      expect(seen.has(fingerprint), `variant ${index} must change the fingerprint`).toBe(false);
      seen.add(fingerprint);
    }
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
    expect(await effective(t, shape.produceTool)).not.toBeNull();
  });
});
});

// What the cache stores is the schema the server sent, whatever its keys: JSON Schema keywords, underscore keys, an empty
// key, non-ASCII keys, a key that looks like our own escape. Read back it equals what was sent, and the fingerprint is
// the sha256 of that exact (canonical) schema, computed here independently of the code under test.
describe("the schema cache keeps arbitrary keys exactly", () => {
  const EXOTIC = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://example.com/schemas/tool",
    $comment: "kept",
    $anchor: "root",
    $vocabulary: { "https://example.com/vocab": true },
    type: "object",
    properties: { prompt: { type: "string" }, size: { $ref: "#/$defs/size" }, _internal: { type: "string" }, "": { type: "null" }, prénom: { type: "string" }, "~$ref": { type: "string" }, "%u0024": { type: "string" } },
    $defs: { size: { enum: ["s", "m"] }, _private: { const: 1 } },
  };
  const sha256 = async (text: string) => `sha256:${Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("hex")}`;
  const sorted = (value: unknown): unknown =>
    Array.isArray(value) ? value.map(sorted) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)])) : value;

  it("returns the exact input schema and fingerprints it from the exact schema", async () => {
    const shape = SHAPES[0]!;
    stubToolsListMcp({ tools: shape.tools.map((tool) => (tool.name === "generate_image" ? { ...tool, inputSchema: EXOTIC, outputSchema: undefined } : tool)) });
    const t = await seed();
    await addFromGit(t, shapeFiles(shape));
    const json = await t.run(async (ctx) => JSON.stringify(await readEffectiveToolSchema(ctx, { instanceId: PROJECT, templateId: shape.templateId, server: shape.server, tool: "generate_image" })));
    const read = JSON.parse(json) as NonNullable<Awaited<ReturnType<typeof readEffectiveToolSchema>>>;
    expect(read.input).toEqual(EXOTIC);
    expect(read.fingerprint).toBe(await sha256(JSON.stringify({ input: sorted(EXOTIC) })));
  });
});

function readV3(): PackageFile[] {
  return withFile(readClawPackageFixture("production"), "package.json", JSON.stringify({ name: "@example/production", version: "1.0.0", openclaw: { claw: "CLAW.md" } }));
}
