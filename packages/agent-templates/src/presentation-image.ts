/**
 * Presentation images (ADR-096): the one image an Agent Template or a Bundled
 * Recipe ships inside its package. Pure and browser-safe: Convex, the
 * dashboard, the package readers and the hub CLI all use these rules.
 */
import type { AgentTemplate } from "./types";

export const MAX_IMAGE_BYTES = 512 * 1024;

/** Content type a browser or a script uploads an image with: it marks a blob nothing refers to yet. */
export const RAW_IMAGE_UPLOAD_TYPE = "application/x-opengroow-package-image";

export type ImageFormat = "png" | "jpeg" | "webp";
export type ImageInfo = { format: ImageFormat; width: number; height: number };
/** An image file of a package, as read: its bytes are never decoded as text. */
export type PackageImage = { path: string; bytes: Uint8Array };
/** A declared image and who declares it: `agent`, or `recipe:<missionType>/<recipeId>`. */
export type PresentationImage = { path: string; owners: string[] };

export const AGENT_IMAGE_OWNER = "agent";
export const recipeImageOwner = (missionType: string, recipeId: string) => `recipe:${missionType}/${recipeId}`;

/** Where an image may not live: both folders are copied to the Agent. */
const COPIED_FOLDERS = ["workspace/", "plugins/"];
/** An image path never names one of the package's text documents. */
const TEXT_EXTENSIONS = /\.(ya?ml|json|md)$/i;

/** The package path of `image` as written in the YAML file at `declaringPath`, or why it is not usable. */
export function resolveImagePath(declaringPath: string, image: unknown): { ok: true; path: string } | { ok: false; reason: string } {
  const refuse = (why: string) => ({ ok: false as const, reason: `${declaringPath}: "image" ${why}` });
  if (typeof image !== "string" || image.trim() === "") return refuse("must be a relative path to an image file of the package");
  const shown = JSON.stringify(image);
  if (/^[a-z][a-z0-9+.-]*:/i.test(image)) return refuse(`${shown} must be a file of the package, not a URL`);
  if (image.startsWith("/") || image.includes("\\") || image.includes("\0")) return refuse(`${shown} must be a relative path with forward slashes`);

  const segments = declaringPath.split("/").slice(0, -1);
  for (const segment of image.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") segments.push(segment);
    else if (segments.pop() === undefined) return refuse(`${shown} leaves the package`);
  }
  const path = segments.join("/");
  if (path === "" || TEXT_EXTENSIONS.test(path)) return refuse(`${shown} does not name an image file`);
  const copied = COPIED_FOLDERS.find((folder) => path.startsWith(folder));
  if (copied !== undefined) return refuse(`${shown} may not be in ${copied}, which is copied to the Agent`);
  return { ok: true, path };
}

const ascii = (bytes: Uint8Array, start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));
const u16 = (bytes: Uint8Array, at: number) => (bytes[at]! << 8) | bytes[at + 1]!;
const le16 = (bytes: Uint8Array, at: number) => bytes[at]! | (bytes[at + 1]! << 8);
const le24 = (bytes: Uint8Array, at: number) => le16(bytes, at) | (bytes[at + 2]! << 16);

function readPng(bytes: Uint8Array): ImageInfo | undefined {
  if (bytes.length < 24 || bytes[0] !== 0x89 || ascii(bytes, 1, 3) !== "PNG" || ascii(bytes, 12, 4) !== "IHDR") return undefined;
  return { format: "png", width: u16(bytes, 16) * 65536 + u16(bytes, 18), height: u16(bytes, 20) * 65536 + u16(bytes, 22) };
}

/** Walks the JPEG segments to the frame header (SOF0 to SOF15, minus the table markers). */
function readJpeg(bytes: Uint8Array): ImageInfo | undefined {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  let at = 2;
  while (at + 9 <= bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { format: "jpeg", width: u16(bytes, at + 7), height: u16(bytes, at + 5) };
    }
    at += 2 + u16(bytes, at + 2);
  }
  return undefined;
}

function readWebp(bytes: Uint8Array): ImageInfo | undefined {
  if (bytes.length < 25 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP") return undefined;
  const chunk = ascii(bytes, 12, 4);
  const info = (width: number, height: number): ImageInfo => ({ format: "webp", width, height });
  if (chunk === "VP8L" && bytes[20] === 0x2f) {
    const width = 1 + (le16(bytes, 21) & 0x3fff);
    const height = 1 + (((bytes[22]! >> 6) | (bytes[23]! << 2) | (bytes[24]! << 10)) & 0x3fff);
    return info(width, height);
  }
  if (bytes.length < 30) return undefined;
  if (chunk === "VP8X") return info(1 + le24(bytes, 24), 1 + le24(bytes, 27));
  if (chunk === "VP8 " && ascii(bytes, 23, 3) === "\x9d\x01\x2a") return info(le16(bytes, 26) & 0x3fff, le16(bytes, 28) & 0x3fff);
  return undefined;
}

/** Checks one image file on its content, never its extension. The reason names the file. */
export function readImage(path: string, bytes: Uint8Array): { ok: true; image: ImageInfo } | { ok: false; reason: string } {
  if (bytes.length > MAX_IMAGE_BYTES) {
    return { ok: false, reason: `${path} is ${bytes.length} bytes, over the ${MAX_IMAGE_BYTES / 1024} KiB limit per image` };
  }
  const image = readPng(bytes) ?? readJpeg(bytes) ?? readWebp(bytes);
  if (!image || image.width === 0 || image.height === 0) return { ok: false, reason: `${path} is not a PNG, JPEG or WebP image` };
  return { ok: true, image };
}

/** Every image a converted Template declares, one entry per file, the Agent's first. */
export function templatePresentationImages(template: Pick<AgentTemplate, "image" | "recipes">): PresentationImage[] {
  const declared = new Map<string, string[]>();
  const add = (path: string | undefined, owner: string) => {
    if (path !== undefined) declared.set(path, [...(declared.get(path) ?? []), owner]);
  };
  add(template.image, AGENT_IMAGE_OWNER);
  for (const recipe of template.recipes ?? []) add(recipe.image, recipeImageOwner(recipe.missionType, recipe.id));
  return [...declared].map(([path, owners]) => ({ path, owners }));
}

/** Why the files given as images are not exactly the ones the Template declares, naming the file. */
export function presentationImagesProblem(template: Pick<AgentTemplate, "image" | "recipes">, paths: Iterable<string>): string | undefined {
  const given = new Set(paths);
  for (const { path } of templatePresentationImages(template)) {
    if (!given.delete(path)) return `${path} is declared by "image" but is not in the package`;
  }
  const [extra] = given;
  return extra === undefined ? undefined : `${extra} is a binary file no "image" declares`;
}

/** The image inline, for a preview of a package that is not installed; undefined when the bytes are not an accepted image. */
export function imageDataUrl({ path, bytes }: PackageImage): string | undefined {
  const read = readImage(path, bytes);
  if (!read.ok) return undefined;
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  return `data:image/${read.image.format};base64,${btoa(binary)}`;
}
