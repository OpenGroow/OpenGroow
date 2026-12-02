import { describe, expect, it } from "vitest";
import { missionTypeContractProblem } from "./bundled-recipes";
import { productionServerProblem } from "./production-contract";

const creative = (production: unknown) => ({
  type: "make_clip",
  kind: "creative",
  production,
  recipes: [{ id: "quick", path: "recipes/make_clip/quick.yml" }],
});

describe("production block validation (characterization)", () => {
  it.each([
    [{ server: "s", produceTool: "t", artifactOutputs: [{ path: "/video", kind: "video" }] }, 4, undefined],
    [{ server: "s", produceTool: "t" }, 2, 'missionTypes["make_clip"].production needs schemaVersion 4: set "schemaVersion: 4" in the profile'],
    ["nope", 4, 'missionTypes["make_clip"].production must be a mapping { server, produceTool }'],
    [{ server: "s" }, 4, 'missionTypes["make_clip"].production.produceTool is required (a non-empty string)'],
    [{ server: " ", produceTool: "t" }, 4, 'missionTypes["make_clip"].production.server is required (a non-empty string)'],
  ])("declaration %j at schemaVersion %i", (production, version, expected) => {
    expect(missionTypeContractProblem([creative(production)], version)).toBe(expected);
  });

  it("refuses a server that is not declared or is the Internal MCP", () => {
    const missionTypes = [creative({ server: "s", produceTool: "t" })];
    expect(productionServerProblem({ mcpServers: [], missionTypes })).toBe('missionTypes["make_clip"].production.server "s" is not declared in mcpServers');
    expect(productionServerProblem({ mcpServers: [{ name: "s", internal: true }], missionTypes })).toBe(
      'missionTypes["make_clip"].production.server "s" is the Internal MCP: production needs an external MCP server',
    );
    expect(productionServerProblem({ mcpServers: [{ name: "s" }], missionTypes })).toBeUndefined();
  });
});
