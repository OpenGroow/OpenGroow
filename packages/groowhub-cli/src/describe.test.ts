import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { png } from "../../agent-templates/src/__fixtures__/images.js";
import { tarGz } from "../../agent-templates/src/__fixtures__/tar-gz.js";
import { readPackageFolder } from "../../agent-templates/src/package-folder.js";
import { run } from "./cli.js";

function runCli(argv: string[], cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = run(argv, { cwd, log: (l) => out.push(l), error: (l) => err.push(l) });
  return { code, out: out.join("\n"), err };
}

const temp = () => mkdtempSync(join(tmpdir(), "describe-"));
const AGENT = png(8, 8);
const sha = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** The `production` fixture with an Agent image, as a release archive (an npm-pack tarball). */
function templateWithImage() {
  const dir = join(temp(), "pkg");
  cpSync(join(__dirname, "../../agent-templates/src/__fixtures__/claw/production"), dir, { recursive: true });
  appendFileSync(join(dir, "profiles/opengroow.yml"), "image: agent.png\n");
  writeFileSync(join(dir, "profiles/agent.png"), AGENT);
  return dir;
}

function archiveOf(entries: Record<string, string | Uint8Array>): string {
  const file = join(temp(), "package.tgz");
  writeFileSync(file, tarGz(Object.entries(entries).map(([name, content]) => ({ name: `package/${name}`, content: Buffer.from(content) }))));
  return file;
}

const entriesOf = (dir: string) => {
  const { files, images } = readPackageFolder(dir);
  return Object.fromEntries([...files.map((f) => [f.path, f.content] as const), ...images.map((i) => [i.path, i.bytes] as const)]);
};

describe("groowhub describe", () => {
  it("describes an Agent Template with its images, Mission types and Recipes", () => {
    const dir = templateWithImage();
    const { code, out, err } = runCli(["describe", archiveOf(entriesOf(dir))], dir);
    expect(err).toEqual([]);
    expect(code).toBe(0);
    const description = JSON.parse(out);
    expect(description).toMatchObject({
      type: "agent",
      id: JSON.parse(readFileSync(join(dir, "package.json"), "utf-8")).name,
      category: "marketing",
      image: { path: "profiles/agent.png", sha256: sha(AGENT) },
      dependencies: { mcpServers: ["video-mcp"], httpServers: [], skills: [], plugins: [] },
    });
    expect(description.missionTypes[0]).toEqual({ type: "make_clip", label: "Make a clip", kind: "creative", contentType: null });
    expect(description.recipes[0]).toMatchObject({ id: "quick", missionType: "make_clip", image: null, path: "recipes/make_clip/quick.yml" });
    expect(out).not.toContain("https://video.example.com");
  });

  it("describes a Publisher and an Analytics Adapter", () => {
    const icon = "data:image/png;base64,AAAA";
    const publisher = archiveOf({
      "package.json": JSON.stringify({ name: "@example/publisher-demo", version: "1.0.0", description: "Demo" }),
      "manifest.json": JSON.stringify({ id: "demo", name: "Demo", contractVersion: 1, icon }),
      "data/capabilities.json": JSON.stringify({ schemaVersion: 1, adapter: "demo", platforms: {} }),
    });
    expect(JSON.parse(runCli(["describe", publisher], temp()).out)).toEqual({
      type: "publisher", id: "@example/publisher-demo", version: "1.0.0", description: "Demo", name: "Demo", icon, capabilities: {},
    });

    const metrics = [{ key: "views", label: "Views", type: "counter", format: "number" }];
    const analytics = archiveOf({
      "package.json": JSON.stringify({ name: "@example/analytics-demo", version: "2.0.0" }),
      "manifest.json": JSON.stringify({ id: "demo", name: "Demo stats", contractVersion: 2, needs: "externalId", publisher: "demo", earliestDelayMs: 0, metrics, primary: "views" }),
      "data/metrics.json": "{}",
    });
    const result = runCli(["describe", analytics], temp());
    expect(result.err).toEqual([]);
    expect(JSON.parse(result.out)).toMatchObject({ type: "analytics", publisher: "demo", icon: null, capabilities: { metrics } });
  });

  it("fails on an archive that is no hub package, naming the file", () => {
    const { code, err } = runCli(["describe", archiveOf({ "README.md": "x" })], temp());
    expect(code).toBe(1);
    expect(err[0]).toMatch(/^ERROR .*package\.tgz: Not a hub package/);
  });
});

describe("groowhub validate template and images", () => {
  it("fails until every image is there", () => {
    const dir = templateWithImage();
    const { code, err } = runCli(["validate", "template", dir], dir);
    expect(code).toBe(1);
    expect(err).toContainEqual(expect.stringContaining('recipes/make_clip/quick.yml: an "image" is required'));

    for (const recipe of ["make_clip/quick", "make_clip/story", "write_post/freeform"]) {
      appendFileSync(join(dir, `recipes/${recipe}.yml`), "image: ../../profiles/agent.png\n");
    }
    expect(runCli(["validate", "template", dir], dir).code).toBe(0);
  });
});
