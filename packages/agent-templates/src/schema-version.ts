/**
 * Profile schema versions (ADR-091). Pure and browser-safe: the dashboard and
 * Convex ask the same question, "can a new Run start from this Template
 * version?", from the manifest stored with it.
 */

/**
 * The profile schema version this deployment writes: `kind` and Bundled Recipes
 * (version 2), `production` and a Technical Recipe per Bundled Recipe, with no
 * Default Recipe (version 3, ADR-092).
 */
export const CURRENT_PROFILE_SCHEMA_VERSION = 3;

/**
 * Schema versions this deployment reads. Version 1 stays readable so the
 * history of a stored version (Missions, Runs, Artifacts, Publications, Recipe
 * Snapshots) keeps resolving; it is outdated, not executable.
 */
export const SUPPORTED_PROFILE_SCHEMA_VERSIONS: readonly number[] = [1, 2, 3, 4];

/** Reads "1 and 2" or "1, 2 and 3": the versions a message says OpenGroow reads. */
export function describeSupportedVersions(versions: readonly number[] = SUPPORTED_PROFILE_SCHEMA_VERSIONS): string {
  return versions.length < 2 ? versions.join("") : `${versions.slice(0, -1).join(", ")} and ${versions[versions.length - 1]}`;
}

/**
 * First profile schema version with the generic production block (ADR-094):
 * Artifact Outputs, and a Recipe file with no `schemaVersion`. Version 3 stays
 * the version this deployment writes and the only one the production pipeline runs.
 */
export const GENERIC_PRODUCTION_SCHEMA_VERSION = 4;

/** The first profile schema version a new Run may start from. */
export const MIN_RUNNABLE_PROFILE_SCHEMA_VERSION = 3;

/**
 * The schema version a manifest was read under. A manifest stored before the
 * reader recorded it (`schemaVersion` absent) is version 1.
 */
export function profileSchemaVersionOf(manifest: { schemaVersion?: number }): number {
  return manifest.schemaVersion ?? 1;
}

/**
 * Whether a new Run may start from a stored Template version. Derived from the
 * stored manifest, never stored itself: a version below 3 is outdated, readable
 * for history but never executed again until the Project updates the Template.
 */
export function isTemplateVersionRunnable(manifest: { schemaVersion?: number }): boolean {
  return profileSchemaVersionOf(manifest) >= MIN_RUNNABLE_PROFILE_SCHEMA_VERSION;
}
