import type { MissionPayloadField, MissionType } from "./types.js";

// The rules of a Mission payload against the `fields` of its Mission type (issue #300), shared by the dashboard's
// creation forms and the server (issue #356). Pure: no node import, so the browser can load it.

/**
 * Whether a Mission payload field's current value counts as "not filled in" in a
 * creation form, per its declared type (issue #336 extended this beyond
 * text/select to number). Shared by `validateMissionPayload` below and the
 * payload form renderer (`MissionPayloadFields`).
 */
export function isMissionPayloadFieldEmpty(field: MissionPayloadField, value: unknown): boolean {
  if (field.type === "number") {
    return typeof value !== "number" || Number.isNaN(value);
  }
  return typeof value !== "string" || value.trim() === "";
}

/**
 * The creation forms' check of a Mission payload: looks up `type` among the
 * Template's declared `missionTypes` and checks its `fields` — never branches on
 * the type itself (GLOSSARY.md: no per-Mission-type code in the dashboard).
 *
 * Mission types without a `fields` schema (or an unknown type) are
 * unconstrained here — validated downstream by the Agent or the external
 * MCP service's own schema, same as before #300.
 */
export function validateMissionPayload(args: {
  missionTypes: readonly MissionType[];
  type: string;
  payload: unknown;
}): string | null {
  const missionType = args.missionTypes.find((t) => t.type === args.type);
  const fields = missionType?.fields;
  if (!fields || fields.length === 0) return null;

  const payload = (args.payload && typeof args.payload === "object" ? args.payload : {}) as Record<string, unknown>;

  for (const field of fields) {
    const value = payload[field.key];
    const isEmpty = isMissionPayloadFieldEmpty(field, value);

    if (field.required && isEmpty) {
      return `"${field.key}" is required.`;
    }
    if (field.type === "select" && !isEmpty) {
      const allowed = field.options.map((o) => o.value);
      if (!allowed.includes(value as string)) {
        return `"${field.key}" must be one of: ${allowed.join(", ")}.`;
      }
    }
    if (field.type === "number" && !isEmpty) {
      const numericValue = value as number;
      if (field.min !== undefined && numericValue < field.min) {
        return `"${field.key}" must be at least ${field.min}.`;
      }
      if (field.max !== undefined && numericValue > field.max) {
        return `"${field.key}" must be at most ${field.max}.`;
      }
    }
  }
  return null;
}

/**
 * The server's check of a payload built without a form (PRD marketing-loop-v1 §4): the keys of the required
 * fields that have no value. Only a missing value fails: `0` and `false` are values.
 */
export function missingRequiredFields(fields: readonly MissionPayloadField[] | undefined, payload: Record<string, unknown>): string[] {
  return (fields ?? [])
    .filter((field) => {
      const value = payload[field.key];
      return field.required && (value === undefined || value === null || (typeof value === "string" && value.trim() === ""));
    })
    .map((field) => field.key);
}
