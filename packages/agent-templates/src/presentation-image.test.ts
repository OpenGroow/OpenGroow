import { describe, expect, it } from "vitest";
import { jpeg, png, webpExtended, webpLossless, webpLossy } from "./__fixtures__/images";
import { readClawPackageFixture, withFile, type PackageFile } from "./__fixtures__/claw-package";
import { clawPackageToTemplate } from "./claw-package";
import { MAX_IMAGE_BYTES, readImage, templatePresentationImages } from "./presentation-image";
import { validatePackage } from "./validate-package";

const asRecord = (files: PackageFile[]) => Object.fromEntries(files.map((f) => [f.path, f.content]));

const base = () => readClawPackageFixture("production");
const content = (files: PackageFile[], path: string) => files.find((f) => f.path === path)!.content;
const withLine = (files: PackageFile[], path: string, line: string) => withFile(files, path, `${content(files, path).trimEnd()}\n${line}\n`);
const convert = (files: PackageFile[]) => clawPackageToTemplate(asRecord(files));

describe("readImage", () => {
  it.each([
    ["PNG", png(30, 20), { format: "png", width: 30, height: 20 }],
    ["JPEG", jpeg(640, 480), { format: "jpeg", width: 640, height: 480 }],
    ["lossy WebP", webpLossy(300, 200), { format: "webp", width: 300, height: 200 }],
    ["lossless WebP", webpLossless(1024, 512), { format: "webp", width: 1024, height: 512 }],
    ["extended WebP", webpExtended(800, 800), { format: "webp", width: 800, height: 800 }],
  ])("reads a %s from its content", (_name, bytes, expected) => {
    expect(readImage("profiles/agent.webp", bytes)).toEqual({ ok: true, image: expected });
  });

  it("refuses another format, naming the file", () => {
    const result = readImage("profiles/agent.png", new TextEncoder().encode("GIF89a not an accepted format"));
    expect(result).toEqual({ ok: false, reason: "profiles/agent.png is not a PNG, JPEG or WebP image" });
  });

  it("accepts an image of exactly 512 KiB and refuses a larger one, naming the file", () => {
    expect(MAX_IMAGE_BYTES).toBe(524_288);
    expect(readImage("profiles/agent.png", png(2, 2, 524_288)).ok).toBe(true);
    expect(readImage("profiles/agent.png", png(2, 2, 524_289))).toEqual({
      ok: false,
      reason: "profiles/agent.png is 524289 bytes, over the 512 KiB limit per image",
    });
  });
});

describe("image declarations", () => {
  it("resolves the profile's and a recipe's image relative to the declaring file", () => {
    let files = withLine(base(), "profiles/opengroow.yml", "image: agent.webp");
    files = withLine(files, "recipes/make_clip/quick.yml", "image: quick.webp");
    files = withLine(files, "recipes/make_clip/story.yml", "image: ../../images/story.png");

    const result = convert(files);

    expect(result.ok, result.ok ? "" : result.reason).toBe(true);
    if (!result.ok) return;
    expect(templatePresentationImages(result.template)).toEqual([
      { path: "profiles/agent.webp", owners: ["agent"] },
      { path: "recipes/make_clip/quick.webp", owners: ["recipe:make_clip/quick"] },
      { path: "images/story.png", owners: ["recipe:make_clip/story"] },
    ]);
  });

  it("lets two entities share one file", () => {
    let files = withLine(base(), "profiles/opengroow.yml", "image: ../images/shared.png");
    files = withLine(files, "recipes/make_clip/quick.yml", "image: ../../images/shared.png");

    const result = convert(files);

    expect(result.ok && templatePresentationImages(result.template)).toEqual([
      { path: "images/shared.png", owners: ["agent", "recipe:make_clip/quick"] },
    ]);
  });

  it("declares nothing for a package without images", () => {
    const result = convert(base());
    expect(result.ok && templatePresentationImages(result.template)).toEqual([]);
  });

  it.each([
    "https://example.com/agent.png",
    "/etc/agent.png",
    "../../agent.png",
    "..\\agent.png",
    "../workspace/agent.png",
    "../plugins/x/agent.png",
    "opengroow.yml",
    "",
  ])("refuses the profile image %j", (image) => {
    const result = convert(withLine(base(), "profiles/opengroow.yml", `image: ${JSON.stringify(image)}`));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("profiles/opengroow.yml");
  });

  it("refuses a recipe image leaving the package, naming the recipe file", () => {
    const result = convert(withLine(base(), "recipes/make_clip/quick.yml", "image: ../../../out.png"));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("recipes/make_clip/quick.yml");
  });
});

describe("validatePackage and Presentation images", () => {
  const files = () => {
    const withAgent = withLine(base(), "profiles/opengroow.yml", "image: agent.png");
    return withLine(withAgent, "recipes/make_clip/quick.yml", "image: quick.png");
  };
  const agent = (width = 8, height = 8) => ({ path: "profiles/agent.png", bytes: png(width, height) });
  const quick = (width = 8, height = 8) => ({ path: "recipes/make_clip/quick.png", bytes: png(width, height) });
  const everyRecipe = () => {
    let all = files();
    for (const path of ["recipes/make_clip/story.yml", "recipes/write_post/freeform.yml"]) all = withLine(all, path, "image: ../make_clip/quick.png");
    return all;
  };

  it("accepts a package without images, and one with its declared images", () => {
    expect(validatePackage(base())).toEqual({ ok: true, id: expect.any(String), version: expect.any(String) });
    expect(validatePackage(files(), { images: [agent(), quick()] })).toMatchObject({ ok: true });
  });

  it("refuses a declared image the package does not carry, naming it", () => {
    expect(validatePackage(files(), { images: [agent()] })).toEqual({
      ok: false,
      errors: ['recipes/make_clip/quick.png is declared by "image" but is not in the package'],
    });
  });

  it("requires an image for the Agent Template and every Bundled Recipe when asked", () => {
    const result = validatePackage(files(), { images: [agent(), quick()], requireImages: true });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toEqual([
        'recipes/make_clip/story.yml: an "image" is required',
        'recipes/write_post/freeform.yml: an "image" is required',
      ]);
    }
    expect(validatePackage(base(), { requireImages: true })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining(['profiles/opengroow.yml: an "image" is required']),
    });
  });

  it("requires a square Agent image, and only warns about a Recipe's", () => {
    expect(validatePackage(everyRecipe(), { images: [agent(12, 8), quick()], requireImages: true })).toEqual({
      ok: false,
      errors: ["profiles/agent.png is 12x8: an Agent Template image must be square"],
    });
    const result = validatePackage(everyRecipe(), { images: [agent(), quick(8, 10)], requireImages: true });
    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(result.warnings).toEqual(["recipes/make_clip/quick.png is 8x10: a square image is recommended for a Recipe"]);
  });
});
