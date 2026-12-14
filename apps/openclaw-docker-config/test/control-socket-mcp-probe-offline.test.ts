import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { probeMcpServers } = require("../docker/control-socket-mcp-probe.js") as {
  probeMcpServers: (input: { keys: string[] }) => Promise<{ results: Array<{ key: string; ok: boolean; error?: string }> }>;
};

// `openclaw mcp probe` is offline-only from OpenClaw 2026.12.11: it refuses the
// state directory a running Gateway owns. This stand-in CLI does the same, and
// records what each run was given.
const root = mkdtempSync(join(tmpdir(), "openclaw-probe-test-"));
const home = join(root, "home");
const runs = join(root, "runs.jsonl");

beforeAll(() => {
  mkdirSync(join(home, ".openclaw"), { recursive: true });
  writeFileSync(
    join(home, ".openclaw", "openclaw.json"),
    JSON.stringify({
      mcp: {
        servers: {
          "seo-mcp": { url: "http://127.0.0.1:8001/mcp", headers: { Authorization: "Bearer token-1" } },
          "other-mcp": { url: "http://127.0.0.1:8002/mcp" },
        },
      },
    }),
  );
  mkdirSync(join(root, "bin"));
  const cli = join(root, "bin", "openclaw");
  writeFileSync(
    cli,
    `#!/usr/bin/env node
const fs = require("node:fs");
const key = process.argv[4];
const state = process.env.OPENCLAW_STATE_DIR;
if (!state || state === ${JSON.stringify(join(home, ".openclaw"))}) {
  console.log(JSON.stringify({ ok: false, error: { message: "This command is offline-only" } }));
  process.exit(1);
}
const servers = JSON.parse(fs.readFileSync(process.env.OPENCLAW_CONFIG_PATH, "utf8")).mcp.servers;
fs.appendFileSync(${JSON.stringify(runs)}, JSON.stringify({ state, servers }) + "\\n");
if (!servers[key]) {
  console.log(JSON.stringify({ ok: false, error: { message: "No MCP server named " + key } }));
  process.exit(1);
}
console.log(JSON.stringify({ servers: { [key]: {} }, tools: [], diagnostics: [] }));
`,
  );
  chmodSync(cli, 0o755);
  vi.stubEnv("HOME", home);
  vi.stubEnv("OPENCLAW_LOCAL_PREFIX", root);
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("probeMcpServers while the Gateway runs", () => {
  it("probes the saved server from a throwaway state directory, removed afterwards", async () => {
    await expect(probeMcpServers({ keys: ["seo-mcp", "gone-mcp"] })).resolves.toEqual({
      results: [
        { key: "seo-mcp", ok: true },
        { key: "gone-mcp", ok: false, error: "No MCP server named gone-mcp" },
      ],
    });

    const recorded = readFileSync(runs, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const probed = recorded.find((run) => run.servers["seo-mcp"]);
    // Only the probed server, with its credential: nothing else leaves the Gateway's config.
    expect(probed.servers).toEqual({
      "seo-mcp": { url: "http://127.0.0.1:8001/mcp", headers: { Authorization: "Bearer token-1" } },
    });
    for (const run of recorded) expect(() => readFileSync(join(run.state, "openclaw.json"))).toThrow(/ENOENT/);
  });
});
