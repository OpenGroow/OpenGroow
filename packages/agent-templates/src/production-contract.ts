/**
 * The single home of the `production` block validation (ADR-092), used by the
 * Template reader, the package validation command and the hub CLI: the version
 * gate, the per-Mission-type shape, and the rules that need the whole manifest
 * (the declared server exists, and a server named by `production` is
 * Convex-only for the whole Template).
 * Pure, so it runs in Convex and in the hub CI.
 */

import { jsonPointerProblem } from "./json-pointer";
import { artifactInputsProblem, asyncProblem, idempotencyProblem, validateToolProblem } from "./production-composition";
import { schemaOverridesDeclarationProblem } from "./schema-overrides";
import { GENERIC_PRODUCTION_SCHEMA_VERSION } from "./schema-version";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const productionVersionProblem = (at: string) => `${at}.production needs schemaVersion 3: set "schemaVersion: 3" in the profile`;

/** What an Artifact Output may be (ADR-094): the kinds of Production Artifact, a closed list. */
export const ARTIFACT_KINDS = ["image", "video", "audio", "article", "carousel"] as const;

/** The `production` keys that need schemaVersion 4. */
const V4_PRODUCTION_KEYS = ["schemaOverrides", "artifactOutputs", "artifactInputs", "async", "idempotency", "validateTool"];

const ARTIFACT_OUTPUT_KEYS = ["path", "kind"];

/**
 * Why the `production` block of a Mission type is malformed, or `undefined`.
 * From schemaVersion 4 it also declares exactly one Artifact Output; before it,
 * that key needs the newer version.
 */
export function productionDeclarationProblem(production: unknown, at: string, schemaVersion: number = 3): string | undefined {
  if (production === undefined) return undefined;
  const where = `${at}.production`;
  if (!isRecord(production)) return `${where} must be a mapping { server, produceTool }`;
  for (const key of ["server", "produceTool"]) {
    const value = production[key];
    if (typeof value !== "string" || value.trim().length === 0) return `${where}.${key} is required (a non-empty string)`;
  }
  if (schemaVersion < GENERIC_PRODUCTION_SCHEMA_VERSION) {
    const newer = V4_PRODUCTION_KEYS.find((key) => production[key] !== undefined);
    return newer === undefined
      ? undefined
      : `${where}.${newer} needs schemaVersion ${GENERIC_PRODUCTION_SCHEMA_VERSION}: set "schemaVersion: ${GENERIC_PRODUCTION_SCHEMA_VERSION}" in the profile`;
  }
  return (
    schemaOverridesDeclarationProblem(production.schemaOverrides, where) ??
    artifactOutputsProblem(production.artifactOutputs, where) ??
    artifactInputsProblem(production.artifactInputs, where, ARTIFACT_KINDS) ??
    asyncProblem(production.async, where) ??
    idempotencyProblem(production.idempotency, where) ??
    validateToolProblem(production.validateTool, where)
  );
}

function artifactOutputsProblem(outputs: unknown, where: string): string | undefined {
  const field = `${where}.artifactOutputs`;
  if (outputs === undefined) return `${field} is required from schemaVersion 4: declare exactly one Artifact Output ({ path, kind })`;
  if (!Array.isArray(outputs)) return `${field} must be a list of exactly one Artifact Output ({ path, kind })`;
  if (outputs.length !== 1) return `${field} must declare exactly one Artifact Output ({ path, kind }), found ${outputs.length}`;
  const output: unknown = outputs[0];
  const at = `${field}[0]`;
  if (!isRecord(output)) return `${at} must be a mapping { path, kind }`;
  if (output.name !== undefined) return `${at} has a "name": an Artifact Output has no name, a Mission type declares exactly one`;
  const unknown = Object.keys(output).find((key) => !ARTIFACT_OUTPUT_KEYS.includes(key));
  if (unknown !== undefined) return `${at} has an unknown key ${JSON.stringify(unknown)} — expected ${ARTIFACT_OUTPUT_KEYS.join(", ")}`;
  const pathProblem = jsonPointerProblem(output.path, { wildcard: false });
  if (pathProblem) return `${at}.path ${pathProblem}`;
  if (typeof output.kind !== "string" || !(ARTIFACT_KINDS as readonly string[]).includes(output.kind)) {
    return `${at}.kind ${JSON.stringify(output.kind)} is not valid: declare one of ${ARTIFACT_KINDS.join(", ")}`;
  }
  return undefined;
}

/** The servers a Mission type's review contract calls: the content fetch and the action effects. */
function reviewServers(review: unknown): string[] {
  if (!isRecord(review)) return [];
  const servers: string[] = [];
  if (typeof review.server === "string") servers.push(review.server);
  if (Array.isArray(review.actions)) {
    for (const action of review.actions) {
      const effect = isRecord(action) ? action.effect : undefined;
      if (isRecord(effect) && typeof effect.server === "string") servers.push(effect.server);
    }
  }
  return servers;
}

/** The servers the External Jobs of a Mission type poll. */
function externalJobServers(jobs: unknown): string[] {
  if (!isRecord(jobs)) return [];
  return Object.values(jobs).flatMap((job) => (isRecord(job) && typeof job.server === "string" ? [job.server] : []));
}

/**
 * Why `production` breaks the Template-wide contract, or `undefined`:
 * - the server must be declared in `mcpServers`, and not be the Internal MCP;
 * - a Mission type without `production` may not declare an External Job or a
 *   review on a server a `production` names (that server is never exposed to
 *   the Agent, so the former pipeline could not call it).
 */
export function productionServerProblem(manifest: {
  mcpServers: ReadonlyArray<{ name: string; internal?: unknown }>;
  missionTypes?: ReadonlyArray<Record<string, unknown>>;
  externalJobsByMissionType?: Record<string, unknown>;
}): string | undefined {
  const missionTypes = manifest.missionTypes ?? [];
  const productionServers = new Set<string>();
  for (const missionType of missionTypes) {
    const production = missionType.production;
    if (!isRecord(production) || typeof production.server !== "string") continue;
    const at = `missionTypes[${JSON.stringify(missionType.type)}].production`;
    const server = manifest.mcpServers.find((candidate) => candidate.name === production.server);
    if (!server) return `${at}.server ${JSON.stringify(production.server)} is not declared in mcpServers`;
    if (server.internal) return `${at}.server ${JSON.stringify(production.server)} is the Internal MCP: production needs an external MCP server`;
    productionServers.add(production.server);
  }
  if (productionServers.size === 0) return undefined;
  for (const missionType of missionTypes) {
    if (missionType.production !== undefined) continue;
    const type = missionType.type as string;
    const used = [
      ...reviewServers(missionType.review).map((server) => ({ server, what: "a review" })),
      ...externalJobServers(manifest.externalJobsByMissionType?.[type]).map((server) => ({ server, what: "an External Job" })),
    ].find((use) => productionServers.has(use.server));
    if (used) {
      return `missionTypes[${JSON.stringify(type)}] declares ${used.what} on ${JSON.stringify(used.server)}, a server a Mission type's production names: that server is Convex-only for the whole Template, so ${JSON.stringify(type)} needs its own \`production\` or another server`;
    }
  }
  return undefined;
}

/**
 * Why `publish.resource` is refused on a Mission type, or `undefined`: a
 * version 4 Mission type that declares a `production` takes its media from the
 * Artifact Output only, never from a second source (ADR-094). Version 3 and
 * Mission types without `production` are unaffected.
 */
export function publishResourceOnProductionProblem(
  missionType: { production?: unknown; publish?: unknown },
  at: string,
  schemaVersion: number,
): string | undefined {
  if (schemaVersion < 4 || missionType.production === undefined) return undefined;
  if (!isRecord(missionType.publish) || missionType.publish.resource === undefined) return undefined;
  return `${at}.publish.resource is not allowed on a version 4 Mission type with a production: its media comes from the production's Artifact Output only. Remove publish.resource (keep publish.kind)`;
}
