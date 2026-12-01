/**
 * Schema Overrides of a version 4 `production` block (ADR-094, #272): two
 * optional, independent paths to JSON Schema files shipped in the package.
 * Two pure halves, shared by the Template reader, the validation command and
 * the hub CLI so they refuse the same cases:
 * - `schemaOverridesDeclarationProblem` checks the manifest declaration;
 * - `schemaOverrideFilesProblem` checks the files it names. The files stay in
 *   the package, so they are stored with the installed Template version and
 *   the server reads them from there.
 */
import { jsonSchemaProblem } from "./json-schema-structure";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const OVERRIDE_KEYS = ["input", "output"] as const;

/** A `.json` file path relative to the package root, with no way out of it. */
function pathProblem(path: unknown): string | undefined {
  if (typeof path !== "string" || path.trim() === "") return "must be a path to a JSON Schema file inside the package (for example schemas/produce.input.json)";
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return `${JSON.stringify(path)} is an absolute path: use a path relative to the package root`;
  if (path.includes("\\") || path.includes("\0")) return `${JSON.stringify(path)} must use "/" separators and no control characters`;
  const segments = path.split("/");
  if (segments.includes("..")) return `${JSON.stringify(path)} escapes the package: ".." is not allowed`;
  if (segments.some((segment) => segment === "" || segment === ".")) return `${JSON.stringify(path)} must be a plain relative path`;
  if (!path.endsWith(".json")) return `${JSON.stringify(path)} must be a .json file`;
  return undefined;
}

/** Why the `schemaOverrides` declaration of a Mission type is malformed, or `undefined`. `where` is `…production`. */
export function schemaOverridesDeclarationProblem(overrides: unknown, where: string): string | undefined {
  if (overrides === undefined) return undefined;
  const field = `${where}.schemaOverrides`;
  if (!isRecord(overrides)) return `${field} must be a mapping { input?, output? } of paths to JSON Schema files`;
  const unknown = Object.keys(overrides).find((key) => !(OVERRIDE_KEYS as readonly string[]).includes(key));
  if (unknown !== undefined) return `${field} has an unknown key ${JSON.stringify(unknown)} — expected ${OVERRIDE_KEYS.join(", ")}`;
  for (const key of OVERRIDE_KEYS) {
    if (overrides[key] === undefined) continue;
    const problem = pathProblem(overrides[key]);
    if (problem) return `${field}.${key} ${problem}`;
  }
  return undefined;
}

/**
 * Why a file a Mission type's `schemaOverrides` names is not usable (absent,
 * not JSON, or not a JSON Schema), or `undefined`. The manifest is already
 * validated: this only adds what needs the package files.
 */
export function schemaOverrideFilesProblem(
  missionTypes: ReadonlyArray<{ type: string; production?: unknown }>,
  files: Readonly<Record<string, string>>,
): string | undefined {
  for (const missionType of missionTypes) {
    const production = missionType.production;
    const overrides = isRecord(production) && isRecord(production.schemaOverrides) ? production.schemaOverrides : undefined;
    if (!overrides) continue;
    for (const key of OVERRIDE_KEYS) {
      const path = overrides[key];
      if (typeof path !== "string") continue;
      const at = `missionTypes[${JSON.stringify(missionType.type)}].production.schemaOverrides.${key}`;
      const source = files[path];
      if (source === undefined) return `${at}: the package has no ${path}`;
      let parsed: unknown;
      try {
        parsed = JSON.parse(source);
      } catch (error) {
        return `${at}: ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`;
      }
      const problem = jsonSchemaProblem(parsed);
      if (problem) return `${at}: ${path} is not a valid JSON Schema: ${problem}`;
    }
  }
  return undefined;
}
