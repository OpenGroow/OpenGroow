import { describe, expect, it, vi } from "vitest";
import { uploadPackageImages } from "../scripts/upload-images.js";
import { png } from "./__fixtures__/images.js";

const image = { path: "profiles/agent.png", bytes: png(4, 4) };
const ref = { path: image.path, storageId: "storage-1", sha256: "abc" };

describe("uploadPackageImages", () => {
  const deps = () => ({
    run: vi.fn(async (args: string[]) => ({ status: 0, stdout: JSON.stringify(args[2] === "template_images:scriptUploadUrl" ? "https://upload.example.com" : ref), output: "" })),
    fetch: vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ storageId: "raw-1" }))),
  });

  it("uploads each image's bytes, claims it and returns the references", async () => {
    const d = deps();
    expect(await uploadPackageImages([image], "openclaw-abc", ["--prod"], d)).toEqual([ref]);
    const [url, init] = d.fetch.mock.calls[0]!;
    expect(url).toBe("https://upload.example.com");
    expect(init.headers).toEqual({ "Content-Type": "application/x-opengroow-package-image" });
    expect([...(init.body as Uint8Array)]).toEqual([...image.bytes]);
    expect(d.run.mock.calls[1]![0]).toEqual(["convex", "run", "template_images:scriptClaim", JSON.stringify({ projectId: "openclaw-abc", path: image.path, storageId: "raw-1" }), "--prod"]);
  });

  it("runs nothing for a package without images", async () => {
    const d = deps();
    expect(await uploadPackageImages([], "p", [], d)).toEqual([]);
    expect(d.run).not.toHaveBeenCalled();
  });

  it("fails with what `convex run` printed", async () => {
    const d = { ...deps(), run: vi.fn(async () => ({ status: 1, stdout: "", output: "no deployment" })) };
    await expect(uploadPackageImages([image], "p", [], d)).rejects.toThrow(/profiles\/agent\.png.*no deployment/);
  });
});
