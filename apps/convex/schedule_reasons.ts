// Why a Schedule is paused by the system rather than by its owner. Shared by the schema, the server and the Dashboard.

/** The Provided Recipe of a Schedule left its catalogue (ADR-093): the Schedule keeps it and is resumed by hand, never moved to another. */
export const RECIPE_WITHDRAWN = "recipe_withdrawn" as const;

/** The recipe of a Schedule was deleted or is no longer compatible (ADR-091). */
export const RECIPE_UNAVAILABLE = "recipe unavailable" as const;

/**
 * The Schedule belonged to a former video Template (or used a Freeform Recipe it provisioned) that the migration to the
 * Video Agent retired. Never cleared by a recipe change: the owner creates a new Schedule on the new Agent.
 */
export const MIGRATED_TO_GENERIC_VIDEO = "migrated to the Video Agent" as const;

/** Stored by deployments that ran the migration before the Video Agent was renamed. */
export const LEGACY_VIDEO_MIGRATION_REASON = "migrated to the Generic Video Agent" as const;
