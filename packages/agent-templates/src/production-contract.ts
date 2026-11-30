/**
 * The single home of the `production` block validation (ADR-092), used by the
 * Template reader, the package validation command and the hub CLI: the version
 * gate, the per-Mission-type shape, and the rules that need the whole manifest
 * (the declared server exists, and a server named by `production` is
 * Convex-only for the whole Template).
 * Pure, so it runs in Convex and in the hub CI.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const productionVersionProblem = (at: string) => `${at}.production needs schemaVersion 3: set "schemaVersion: 3" in the profile`;

export function productionDeclarationProblem(production: unknown, at: string): string | undefined {
  if (production === undefined) return undefined;
  const where = `${at}.production`;
  if (!isRecord(production)) return `${where} must be a mapping { server, produceTool }`;
  for (const key of ["server", "produceTool"]) {
    const value = production[key];
    if (typeof value !== "string" || value.trim().length === 0) return `${where}.${key} is required (a non-empty string)`;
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
