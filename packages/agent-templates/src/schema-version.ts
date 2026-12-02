/**
 * Profile schema versions (ADR-091). Pure and browser-safe: the dashboard and
 * Convex ask the same question, "can a new Run start from this Template
 * version?", from the manifest stored with it.
 */

/** Native MCP production is declared in profile version 4 (ADR-094). */
export const GENERIC_PRODUCTION_SCHEMA_VERSION = 4;
export const CURRENT_PROFILE_SCHEMA_VERSION = GENERIC_PRODUCTION_SCHEMA_VERSION;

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

/** The first profile schema version a new Run may start from. */
export const MIN_RUNNABLE_PROFILE_SCHEMA_VERSION = 3;

/**
 * The schema version a manifest was read under. A manifest stored before the
 * reader recorded it (`schemaVersion` absent) is version 1.
 */
export function profileSchemaVersionOf(manifest: { schemaVersion?: number }): number {
  return manifest.schemaVersion ?? 1;
}

type StoredProfile = {
  schemaVersion?: number;
  missionTypes?: readonly { production?: unknown }[];
  mcpServers?: readonly { internal?: { tools: readonly string[] } }[];
};

/** Historical installs can still carry declarations no current package is allowed to use. */
export function usesRetiredProductionContract(manifest: StoredProfile): boolean {
  return (
    (profileSchemaVersionOf(manifest) < GENERIC_PRODUCTION_SCHEMA_VERSION && !!manifest.missionTypes?.some((type) => type.production !== undefined))
    || "recipeProvider" in manifest
    || !!manifest.mcpServers?.some((server) => server.internal?.tools.includes("get_recipe_schema"))
  );
}

/** New work needs a supported profile and current production declarations. */
export function isTemplateVersionRunnable(manifest: StoredProfile): boolean {
  const version = profileSchemaVersionOf(manifest);
  return version >= MIN_RUNNABLE_PROFILE_SCHEMA_VERSION
    && SUPPORTED_PROFILE_SCHEMA_VERSIONS.includes(version)
    && !usesRetiredProductionContract(manifest);
}
