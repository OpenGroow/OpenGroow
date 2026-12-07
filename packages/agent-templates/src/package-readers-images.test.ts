import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { png } from "./__fixtures__/images";
import { tarGz } from "./__fixtures__/tar-gz";
import { filesFromFolder, type FolderEntry } from "./folder-files";
import { fetchGitPackage } from "./git-archive";
import { readPackageFolder } from "./package-folder";

const AGENT = png(4, 4);
const RECIPE = png(6, 6);
const PROFILE = "image: agent.png\nmissionTypes:\n  - type: make\n    recipes:\n      - id: quick\n        path: recipes/make/quick.yml\n";
const BASE: Record<string, string | Uint8Array> = {
  "CLAW.md": "# c",
  "profiles/opengroow.yml": PROFILE,
  "recipes/make/quick.yml": "image: ../../images/quick.png\n",
  "profiles/agent.png": AGENT,
  "images/quick.png": RECIPE,
};

const bytes = (content: string | Uint8Array) => (typeof content === "string" ? new TextEncoder().encode(content) : content);

/** Each of the three ways a package is read, given the same files. */
const READERS: Array<[string, (files: Record<string, string | Uint8Array>) => Promise<{ files: Array<{ path: string }>; images: Array<{ path: string; bytes: Uint8Array }> }>]> = [
  [
    "a folder picked in the browser",
    (files) =>
      filesFromFolder(
        Object.entries(files).map(([path, content]): FolderEntry => {
          const data = bytes(content);
          return { path: `my-agent/${path}`, size: data.byteLength, arrayBuffer: async () => data.slice().buffer as ArrayBuffer };
        }),
      ),
  ],
  [
    "a local folder",
    async (files) => {
      const root = mkdtempSync(join(tmpdir(), "claw-images-"));
      for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), content);
      }
      return readPackageFolder(root);
    },
  ],
  [
    "a release archive",
    async (files) => {
      const archive = tarGz(Object.entries(files).map(([name, content]) => ({ name: `pkg/${name}`, content: Buffer.from(bytes(content)) })));
      return fetchGitPackage({
        repository: "acme/seo",
        tag: "v1",
        digest: `sha256:${createHash("sha256").update(archive).digest("hex")}`,
        fetch: vi.fn(async () => new Response(new Uint8Array(archive))),
      });
    },
  ],
];

describe.each(READERS)("reading %s with images", (_name, read) => {
  it("returns the declared images byte for byte, apart from the text files", async () => {
    const result = await read(BASE);
    expect(result.files.map((f) => f.path).sort()).toEqual(["CLAW.md", "profiles/opengroow.yml", "recipes/make/quick.yml"]);
    const images = Object.fromEntries(result.images.map((i) => [i.path, [...i.bytes]]));
    expect(images).toEqual({ "profiles/agent.png": [...AGENT], "images/quick.png": [...RECIPE] });
  });

  it("refuses an undeclared binary file, naming it", async () => {
    await expect(read({ ...BASE, "images/extra.png": AGENT })).rejects.toThrow(/images\/extra\.png.*UTF-8 text/);
  });

  it("refuses a declared image of another format, naming it", async () => {
    await expect(read({ ...BASE, "profiles/agent.png": "<svg/>" })).rejects.toThrow(/profiles\/agent\.png is not a PNG, JPEG or WebP image/);
  });

  it("refuses a declared image over 512 KiB, naming it", async () => {
    await expect(read({ ...BASE, "profiles/agent.png": png(4, 4, 524_289) })).rejects.toThrow(/profiles\/agent\.png.*512 KiB/);
  });
});
