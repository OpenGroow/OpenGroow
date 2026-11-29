// Why a Schedule is paused by the system rather than by its owner. Shared by the schema, the server and the Dashboard.

/** The Provided Recipe of a Schedule left its catalogue (ADR-093): the Schedule keeps it and is resumed by hand, never moved to another. */
export const RECIPE_WITHDRAWN = "recipe_withdrawn" as const;

/** The recipe of a Schedule was deleted or is no longer compatible (ADR-091). */
export const RECIPE_UNAVAILABLE = "recipe unavailable" as const;
