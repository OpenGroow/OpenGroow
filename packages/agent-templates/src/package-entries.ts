/**
 * What the three package readers (browser folder, local folder, release
 * archive) share: every file is UTF-8 text, except the Presentation images the
 * package declares (ADR-096). Browser-safe, like `folder-files.ts`.
 */
import { parse } from "yaml";
import { readImage, resolveImagePath, type PackageImage } from "./presentation-image";

export type PackageFile = { path: string; content: string };
export type PackageEntry = { path: string; bytes: Uint8Array };
export type PackageContents = { files: PackageFile[]; images: PackageImage[] };

const PROFILE_PATH = "profiles/opengroow.yml";
const UTF8 = new TextDecoder("utf-8", { fatal: true });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);

/**
 * The paths the profile and its Bundled Recipes declare as images. Lenient on
 * purpose: a broken YAML declares nothing here and is reported by the package
 * reader (`clawPackageToTemplate`), which also refuses an unusable `image`.
 */
function declaredImagePaths(textOf: (path: string) => string | undefined): Set<string> {
  const mappingAt = (path: string): Record<string, unknown> => {
    try {
      const data: unknown = parse(textOf(path) ?? "");
      return isRecord(data) ? data : {};
    } catch {
      return {};
    }
  };
  const paths = new Set<string>();
  const declare = (declaringPath: string, image: unknown) => {
    const resolved = resolveImagePath(declaringPath, image);
    if (resolved.ok) paths.add(resolved.path);
  };
  const profile = mappingAt(PROFILE_PATH);
  declare(PROFILE_PATH, profile.image);
  for (const missionType of listOf(profile.missionTypes)) {
    for (const { path } of listOf(missionType.recipes)) {
      if (typeof path === "string") declare(path, mappingAt(path).image);
    }
  }
  return paths;
}

const textOrUndefined = (bytes: Uint8Array): string | undefined => {
  try {
    return UTF8.decode(bytes);
  } catch {
    return undefined;
  }
};

/** Splits raw entries into text files and declared images, in the order given. Throws a message naming the refused file. */
export function readPackageEntries(entries: readonly PackageEntry[]): PackageContents {
  const byPath = new Map(entries.map((entry) => [entry.path, entry.bytes]));
  const declared = declaredImagePaths((path) => {
    const bytes = byPath.get(path);
    return bytes && textOrUndefined(bytes);
  });

  const contents: PackageContents = { files: [], images: [] };
  for (const { path, bytes } of entries) {
    if (declared.has(path)) {
      const read = readImage(path, bytes);
      if (!read.ok) throw new Error(read.reason);
      contents.images.push({ path, bytes });
      continue;
    }
    const content = textOrUndefined(bytes);
    if (content === undefined) {
      throw new Error(`Refusing ${path}: only UTF-8 text files are supported, plus the images declared by "image"`);
    }
    contents.files.push({ path, content });
  }
  return contents;
}
