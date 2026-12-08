import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { createPluginRuntimeDeps } from "./plugin-runtime-deps.js";

type FakeConfig = { workspaces: Record<string, string> };

describe("createPluginRuntimeDeps workspace files", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "openclaw-hooks-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("follows an Agent whose workspace changed after the plugin was loaded", async () => {
    // An Agent deleted and added again gets a new workspace while the Gateway,
    // and so the plugin's registration-time config, stays up.
    const atLoad: FakeConfig = { workspaces: { "agent-1": join(root, "old") } };
    let current = atLoad;
    const deps = createPluginRuntimeDeps({
      config: atLoad,
      runtime: {
        config: { current: () => current },
        agent: { resolveAgentWorkspaceDir: (config: FakeConfig, agentId: string) => config.workspaces[agentId] },
      },
    } as unknown as OpenClawPluginApi);

    current = { workspaces: { "agent-1": join(root, "new") } };
    await deps.writeWorkspaceFile({ agentId: "agent-1", relativePath: "artifacts/report.json", content: "{}" });

    expect(await readFile(join(root, "new", "artifacts", "report.json"), "utf8")).toBe("{}");
    expect(await deps.readWorkspaceFile({ agentId: "agent-1", relativePath: "artifacts/report.json" })).toBe("{}");
  });
});
