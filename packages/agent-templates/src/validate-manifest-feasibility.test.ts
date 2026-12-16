import { describe, it, expect } from "vitest";
import { validateManifest } from "./index";

const feasibility = { server: "test-mcp", mcpTool: "check_feasibility", statusTool: "get_feasibility_status" };

const manifest = (missionType: Record<string, unknown>) => ({
  schemaVersion: 3,
  id: "test",
  name: "Test",
  description: "Test template",
  category: "demo",
  mcpServers: [{ name: "test-mcp", transport: "streamable-http", url: "http://localhost/mcp" }],
  missionTypes: [{ type: "create_article", kind: "creative", label: "Article", payload: '{"articlePlan":null}', agentsMd: "a.md", recipes: [{ id: "freeform", path: "recipes/a.yml" }], ...missionType }],
});

describe("validateManifest: feasibility declaration (ADR-111)", () => {
  it("accepts a creative Mission type declaring a Feasibility Check and keeps it", () => {
    const result = validateManifest(manifest({ feasibility }));
    expect(result).toMatchObject({ ok: true, manifest: { missionTypes: [{ feasibility }] } });
  });

  it.each([
    ["not an object", "yes"],
    ["without a server", { ...feasibility, server: undefined }],
    ["without a start tool", { ...feasibility, mcpTool: "" }],
    ["without a status tool", { ...feasibility, statusTool: undefined }],
    ["naming an undeclared server", { ...feasibility, server: "other" }],
    ["with an unknown key", { ...feasibility, timeout: 5 }],
  ])("refuses a declaration %s", (_what, declared) => {
    const result = validateManifest(manifest({ feasibility: declared }));
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("feasibility") });
  });

  it("refuses it on an operational Mission type", () => {
    const result = validateManifest(manifest({ kind: "operational", recipes: undefined, feasibility }));
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("feasibility") });
  });
});
