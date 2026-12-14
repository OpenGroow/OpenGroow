import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const docker = "apps/openclaw-docker-config";

// OpenClaw 2026.12.11 retired heartbeat configuration: a config that still
// carries it is invalid, so the first-start bootstrap fails and the Gateway
// never comes up.
describe("shipped OpenClaw configuration", () => {
  it("seeds no retired heartbeat setting", () => {
    const config = JSON.parse(readFileSync(`${docker}/config/openclaw.json`, "utf8"));
    expect(config.agents?.defaults ?? {}).not.toHaveProperty("heartbeat");
  });

  it("sets no retired heartbeat setting at start", () => {
    expect(readFileSync(`${docker}/docker/entrypoint.sh`, "utf8")).not.toMatch(/config set[^\n]*heartbeat/);
  });
});

// OpenClaw 2026.12.11 defers MCP tool schemas behind `tool_search` when
// `tools.toolSearch` is unset. Template instructions name their tools, and a Run
// transcript shows the tool called, so tools stay directly callable.
describe("MCP tools of an Agent", () => {
  it("are offered to the model under their own names", () => {
    const config = JSON.parse(readFileSync(`${docker}/config/openclaw.json`, "utf8"));
    expect(config.tools.toolSearch).toBe(false);
    expect(readFileSync(`${docker}/docker/entrypoint.sh`, "utf8")).toContain("config set --json tools.toolSearch false");
  });
});
