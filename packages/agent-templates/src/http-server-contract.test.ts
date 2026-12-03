import { describe, expect, it } from "vitest";
import { validateManifest } from "./index";
import { clawPackageToTemplate } from "./claw-package";

const manifest = (httpServers: unknown) => ({ id: "example", name: "Example", description: "", category: "demo", schemaVersion: 4, mcpServers: [], httpServers });

describe("HTTP production server declarations", () => {
  it("accepts an independent HTTP server with a relative specification URL", () => {
    expect(validateManifest(manifest([{ name: "video", url: "https://example.com", openapiUrl: "/openapi.json" }])).ok).toBe(true);
  });
});

it.each([
  [{ name: "video", url: "https://example.com" }, "exactly one"],
  [{ name: "video", url: "https://example.com", openapiUrl: "/openapi.json", openapiFile: "api.json" }, "exactly one"],
  [{ name: "video", url: "https://example.com", openapiFile: "../api.json" }, "inside the package"],
  [{ name: "video", url: "https://example.com", openapiFile: "/api.json" }, "inside the package"],
  [{ name: "video", url: "https://example.com", openapiUrl: "https://other.example.com/api.json" }, "origin"],
  [{ name: "video", url: "file:///api", openapiUrl: "/openapi.json" }, "HTTP(S)"],
  [{ name: "video", url: "https://example.com", openapiUrl: "/openapi.json", callTimeout: 0 }, "positive"],
  [{ name: "video", url: "https://example.com", openapiUrl: "/openapi.json", headers: { Accept: "application/json\r\nInjected: true" } }, "headers"],
])("rejects an invalid HTTP server %j", (server, message) => {
  const result = validateManifest(manifest([server]));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.reason).toContain(message);
});

it("rejects server names shared by MCP and HTTP", () => {
  const result = validateManifest({ ...manifest([{ name: "video", url: "https://example.com", openapiUrl: "/openapi.json" }]), mcpServers: [{ name: "video", transport: "streamable-http", url: "https://example.com/mcp" }] });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.reason).toContain("unique");
});

it("permits native production to select an HTTP operation", () => {
  const result = validateManifest({ ...manifest([{ name: "video", url: "https://example.com", openapiUrl: "/openapi.json" }]), missionTypes: [{ type: "make_clip", kind: "creative", label: "Make clip", payload: "{}", agentsMd: "make.md", recipes: [{ id: "example", path: "recipes/make_clip/example.yml" }], production: { server: "video", produceTool: "create_clip", artifactOutputs: [{ path: "/structuredContent/url", kind: "video" }] } }] });
  expect(result).toEqual(expect.objectContaining({ ok: true }));
});

it("rejects duplicate HTTP names", () => {
  const server = { name: "video", url: "https://example.com", openapiUrl: "/openapi.json" };
  const result = validateManifest(manifest([server, server]));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.reason).toContain("unique");
});

const packageWithSpec = (source?: string) => ({
  "package.json": JSON.stringify({ name: "example", version: "1.0.0", openclaw: { claw: "CLAW.md" } }),
  "CLAW.md": "---\nschemaVersion: 1\nagent:\n  id: example\n  name: Example\n  description: Example\n---\n",
  "workspace/AGENTS.md": "# Example",
  "profiles/opengroow.yml": "schemaVersion: 4\ncategory: demo\nmcpServers: []\nhttpServers:\n  - name: video\n    url: https://example.com\n    openapiFile: schemas/openapi.json\n",
  ...(source === undefined ? {} : { "schemas/openapi.json": source }),
});

it("requires a packaged specification file to exist and contain JSON", () => {
  const absent = clawPackageToTemplate(packageWithSpec());
  expect(absent.ok).toBe(false);
  if (!absent.ok) expect(absent.reason).toContain("the package has no schemas/openapi.json");
  const invalid = clawPackageToTemplate(packageWithSpec("not JSON"));
  expect(invalid.ok).toBe(false);
  if (!invalid.ok) expect(invalid.reason).toContain("not valid JSON");
  const valid = clawPackageToTemplate(packageWithSpec('{"openapi":"3.1.0","info":{"title":"Example","version":"1"},"paths":{}}'));
  expect(valid).toEqual(expect.objectContaining({ ok: true }));
});

it("accepts a Template with only HTTP servers and normalizes its MCP list", () => {
  const { mcpServers: _unused, ...httpOnly } = manifest([{ name: "video", url: "https://example.com", openapiUrl: "/openapi.json" }]);
  const result = validateManifest(httpOnly);
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.manifest.mcpServers).toEqual([]);
});

it("reads HTTP-only package profiles without an explicit empty MCP declaration", () => {
  const files = packageWithSpec('{"openapi":"3.1.0","info":{"title":"Example","version":"1"},"paths":{}}');
  files["profiles/opengroow.yml"] = files["profiles/opengroow.yml"].replace("mcpServers: []\n", "");
  const result = clawPackageToTemplate(files);
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.template.manifest.mcpServers).toEqual([]);
});

it.each([null, {}, "invalid"])("still refuses an explicitly malformed MCP server list: %j", (mcpServers) => {
  const result = validateManifest({ ...manifest([{ name: "video", url: "https://example.com", openapiUrl: "/openapi.json" }]), mcpServers });
  expect(result.ok).toBe(false);
});
