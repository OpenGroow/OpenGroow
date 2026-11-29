// Why a Schedule is paused by the system rather than by its owner. Shared by the schema, the server and the Dashboard.

/** The recipe of a Schedule was deleted or is no longer compatible (ADR-091). */
export const RECIPE_UNAVAILABLE = "recipe unavailable" as const;

/**
 * The Schedule belonged to a former video Template (or used a Freeform Recipe it provisioned) that the migration to the
 * Generic Video Agent retired. Never cleared by a recipe change: the owner creates a new Schedule on the new Agent.
 */
export const MIGRATED_TO_GENERIC_VIDEO = "migrated to the Generic Video Agent" as const;
