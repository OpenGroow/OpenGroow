import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { readGatewayDefaultModel } = require("../docker/control-socket-openclaw.js") as {
  readGatewayDefaultModel: () => Promise<{ provider?: string; model?: string }>;
};

// OpenClaw 2026.12.11 ships its bundled `dist/` chunks as `.mjs`. The control
// socket loads the Gateway client from there to confirm an AI configuration and
// to approve a device pairing.
const packageDir = mkdtempSync(join(tmpdir(), "openclaw-package-"));
mkdirSync(join(packageDir, "dist"));
writeFileSync(join(packageDir, "dist", "call-mutation-fallback-a1.mjs"), "export const t = 1;\n");
writeFileSync(
  join(packageDir, "dist", "call-b2.mjs"),
  'export async function callGateway() { return { defaults: { modelProvider: "openai", model: "model-1" } }; }\n',
);
process.env.OPENCLAW_PACKAGE_DIR = packageDir;

afterAll(() => {
  delete process.env.OPENCLAW_PACKAGE_DIR;
  rmSync(packageDir, { recursive: true, force: true });
});

describe("control socket Gateway client", () => {
  it("loads the Gateway client of the installed OpenClaw package", async () => {
    await expect(readGatewayDefaultModel()).resolves.toEqual({ provider: "openai", model: "model-1" });
  });
});
