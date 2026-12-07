import { writeFileSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { validatePackage, type ValidationOptions } from "../validate-package.js";
import type { PackageFile } from "../package-folder.js";
import { png } from "./images.js";

/**
 * Gives a fixture package the images a publisher needs (ADR-096), so a test of
 * another rule is not about them: one square image, shared by the Agent and its
 * Recipes.
 */
const IMAGE = "fixture.png";

const declaring = (path: string) => path === "profiles/opengroow.yml" || (path.startsWith("recipes/") && path.endsWith(".yml"));

const declare = (path: string, content: string) =>
  !declaring(path) || /^image:/m.test(content) ? content : `${content.trimEnd()}\nimage: ${"../".repeat(path.split("/").length - 1)}${IMAGE}\n`;

export function validateWithImages(files: PackageFile[], options: ValidationOptions = {}) {
  return validatePackage(
    files.map((file) => ({ path: file.path, content: declare(file.path, file.content) })),
    { ...options, images: [{ path: IMAGE, bytes: png(8, 8) }] },
  );
}

/** The same on a package folder, which is modified: pass a copy. */
export function addImagesToFolder(root: string): string {
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const path = relative(root, file).split(sep).join("/");
    if (declaring(path)) writeFileSync(file, declare(path, readFileSync(file, "utf8")));
  }
  writeFileSync(join(root, IMAGE), png(8, 8));
  return root;
}
