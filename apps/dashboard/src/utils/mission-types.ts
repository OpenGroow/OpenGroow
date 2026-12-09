import type { AgentManifest, MissionType } from "@convex/template_manifest_contract";

/**
 * Re-export so callers import the manifest types from one place.
 * `MissionType` is the canonical shape; `MissionTypeOption` is an alias kept
 * for import compatibility during migration.
 */
export type { MissionType };
export type MissionTypeOption = MissionType;

/**
 * Returns the mission types declared in the resolved Template manifest.
 * Templates without `missionTypes` return an empty array, causing the forms
 * to fall back to a free-text type input (behaviour unchanged for unknown templates).
 */
export function missionTypesForManifest(manifest: AgentManifest): MissionType[] {
  return manifest.missionTypes ?? [];
}

/**
 * Mission types an Agent offers in its creation forms: the Template's types
 * minus the ones the operator hid (ADR-053). A deny-list, so nothing hidden
 * (absent or empty) offers every type, and names the Template no longer
 * declares are ignored. Presentation only — never a permission.
 */
export function visibleMissionTypes(missionTypes: MissionType[], hidden: readonly string[] | undefined): MissionType[] {
  if (!hidden || hidden.length === 0) return missionTypes;
  const hiddenSet = new Set(hidden);
  return missionTypes.filter((t) => !hiddenSet.has(t.type));
}
