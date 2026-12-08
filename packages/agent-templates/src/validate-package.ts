/**
 * Validates a Claw package the way installation does (#672): the same reader
 * (`clawPackageToTemplate`) plus the release rules a publisher needs (a semver
 * version, a release tag `<name>@<version>` matching the package). Node-only
 * (`validatePackageFolder` reads the disk): it backs the `template:validate`
 * CLI that Template repositories run in CI, never the package entrypoint.
 */
import { clawPackageToTemplate } from "./claw-package.js";
import { CURRENT_PROFILE_SCHEMA_VERSION, isTemplateVersionRunnable, profileSchemaVersionOf } from "./schema-version.js";
import { readPackageFolder, type PackageFile } from "./package-folder.js";
import { presentationImagesProblem, readImage, type PackageImage } from "./presentation-image.js";
import { strategyJobContractProblem } from "./strategy-job-contract.js";
import type { AgentTemplate } from "./types.js";

export type PackageValidation =
  | { ok: true; id: string; version: string; warnings?: string[] }
  | { ok: false; errors: string[] };

export type ValidationOptions = {
  tag?: string;
  /** The package's binary files, as the readers return them (ADR-096). */
  images?: readonly PackageImage[];
};

/** The image rules of a package: `errors` refuse it, `warnings` do not. */
function checkImages(template: AgentTemplate, options: ValidationOptions): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const images = options.images ?? [];
  const missing = presentationImagesProblem(template, images.map((image) => image.path));
  if (missing) return { errors: [missing], warnings };
  const sizes = new Map<string, { width: number; height: number }>();
  for (const { path, bytes } of images) {
    const read = readImage(path, bytes);
    if (read.ok) sizes.set(path, read.image);
    else errors.push(read.reason);
  }
  const notSquare = (path: string | undefined) => {
    const size = path === undefined ? undefined : sizes.get(path);
    return size && size.width !== size.height ? `${path} is ${size.width}x${size.height}` : undefined;
  };
  if (template.image === undefined) errors.push('profiles/opengroow.yml: an "image" is required');
  const agent = notSquare(template.image);
  if (agent) errors.push(`${agent}: an Agent Template image must be square`);
  const declarations = (template.manifest.missionTypes ?? []).flatMap((m) => (m.recipes ?? []).map((r) => ({ missionType: m.type, ...r })));
  for (const recipe of template.recipes ?? []) {
    if (recipe.image === undefined) {
      const file = declarations.find((d) => d.missionType === recipe.missionType && d.id === recipe.id)!.path;
      errors.push(`${file}: an "image" is required`);
    }
    const skewed = notSquare(recipe.image);
    const warning = skewed && `${skewed}: a square image is recommended for a Recipe`;
    if (warning && !warnings.includes(warning)) warnings.push(warning);
  }
  return { errors, warnings };
}

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function readVersion(source: string | undefined): string | undefined {
  try {
    const version = (JSON.parse(source ?? "") as { version?: unknown }).version;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

export function validatePackage(files: readonly PackageFile[], options: ValidationOptions = {}): PackageValidation {
  const paths = new Set(files.map((f) => f.path));
  if (paths.size !== files.length) return { ok: false, errors: ["The package contains duplicate file paths"] };

  const converted = clawPackageToTemplate(Object.fromEntries(files.map((f) => [f.path, f.content])));
  if (!converted.ok) return { ok: false, errors: [converted.reason] };
  const id = converted.template.manifest.id;

  const { errors, warnings } = checkImages(converted.template, options);
  // The reader still reads version 1 (stored versions keep their history), but nothing new is published under it.
  if (!isTemplateVersionRunnable(converted.template.manifest)) {
    errors.push(
      `profiles/opengroow.yml: schemaVersion ${profileSchemaVersionOf(converted.template.manifest)} is outdated: publish under schemaVersion ${CURRENT_PROFILE_SCHEMA_VERSION} (kind on every Mission type, Bundled Recipes for the creative ones)`,
    );
  }
  const contract = strategyJobContractProblem(converted.template.manifest);
  if (contract) errors.push(contract);
  const version = readVersion(files.find((f) => f.path === "package.json")?.content);
  if (version === undefined || !SEMVER.test(version)) {
    errors.push('package.json "version" must be a semver version like 1.2.3');
  }
  if (options.tag !== undefined) {
    const expected = `${id.slice(id.indexOf("/") + 1)}@${version}`;
    if (options.tag !== expected) errors.push(`Release tag "${options.tag}" does not match the package: expected "${expected}"`);
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, id, version: version!, ...(warnings.length > 0 ? { warnings } : {}) };
}

export function validatePackageFolder(root: string, options: Omit<ValidationOptions, "images"> = {}): PackageValidation {
  try {
    const { files, images } = readPackageFolder(root);
    return validatePackage(files, { ...options, images });
  } catch (error) {
    return { ok: false, errors: [error instanceof Error ? error.message : String(error)] };
  }
}
