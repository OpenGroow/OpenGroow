import { readFileSync } from "node:fs";
import semver from "semver";
import { describe, expect, it } from "vitest";

const pinned = readFileSync("apps/openclaw-docker-config/OPENCLAW_VERSION", "utf8").trim();

const packageJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

describe("pinned OpenClaw release", () => {
  it.each(["apps/openclaw-connect/package.json", "plugins/openclaw-hooks/package.json"])(
    "%s depends on the release the images install",
    (path) => {
      const { dependencies, devDependencies } = packageJson(path);
      expect({ ...dependencies, ...devDependencies }.openclaw).toBe(pinned);
    },
  );

  // npm only warns about an unsupported Node: OpenClaw itself refuses to start.
  it.each(["apps/openclaw-docker-config/docker/base/Dockerfile", "apps/openclaw-connect/Dockerfile"])(
    "%s runs a Node line that release supports",
    (path) => {
      const { engines } = packageJson("apps/openclaw-connect/node_modules/openclaw/package.json");
      const lines = [...readFileSync(path, "utf8").matchAll(/^FROM node:(\d+)/gm)].map((match) => match[1]);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) expect(semver.intersects(`${line}.x`, engines.node), `node:${line} vs ${engines.node}`).toBe(true);
    },
  );
});
