/**
 * Manifest validation for Template-declared Sources (issue #528, ADR-051).
 * Pure functions over raw manifest data — no filesystem access. The existence
 * of each instruction file on disk is checked where files are read (codegen,
 * `loadTemplate`) and at workspace provisioning.
 */

import { isValidIcon } from "@opengroow/publisher-sdk";

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return !!raw && typeof raw === "object" && !Array.isArray(raw);
}

/** Shape check of the polling core shared by Mission and Source external jobs. */
export function isValidExternalJobPollingCore(raw: unknown): boolean {
  if (!isPlainObject(raw)) return false;
  if (typeof raw.server !== "string" || typeof raw.mcpTool !== "string" || typeof raw.statusField !== "string") {
    return false;
  }
  if (raw.outputIsRoot !== undefined && typeof raw.outputIsRoot !== "boolean") return false;
  const ts = raw.terminalStates;
  if (!isPlainObject(ts)) return false;
  const isStringArray = (v: unknown) => Array.isArray(v) && v.every((s) => typeof s === "string");
  return isStringArray(ts.completed) && isStringArray(ts.failed);
}

/**
 * Strict allow-list of the JSON Schema keywords the validator (Convex) AND the
 * dashboard rendering both support. Anything else is rejected with its path.
 * `items` must be a single subschema (no tuple form) and `additionalProperties`
 * a boolean.
 */
const ALLOWED_KEYWORDS = new Set([
  "type",
  "properties",
  "required",
  "items",
  "enum",
  "format",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "pattern",
  "additionalProperties",
  "title",
  "description",
  "default",
  "const",
]);

/**
 * Walk a JSON Schema and return a message for the first keyword outside the
 * allow-list, or undefined when the schema stays within it. Only real
 * subschema positions (`properties` values, `items`) are visited, so a
 * property *named* `not` is fine.
 */
export function findUnsupportedSchemaKeyword(schema: unknown, path = "$"): string | undefined {
  if (!isPlainObject(schema)) return undefined;
  for (const keyword of Object.keys(schema)) {
    if (!ALLOWED_KEYWORDS.has(keyword)) return `uses unsupported keyword "${keyword}" at ${path}`;
  }
  const join = (segment: string) => (path === "$" ? segment : `${path}.${segment}`);
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== "boolean") {
    return `uses non-boolean "additionalProperties" at ${join("additionalProperties")} — only true/false is supported`;
  }
  if (schema.items !== undefined) {
    if (!isPlainObject(schema.items)) {
      return `uses unsupported "items" at ${join("items")} — it must be a single schema object (no tuple form)`;
    }
    const found = findUnsupportedSchemaKeyword(schema.items, join("items"));
    if (found) return found;
  }
  if (isPlainObject(schema.properties)) {
    for (const [name, sub] of Object.entries(schema.properties)) {
      const found = findUnsupportedSchemaKeyword(sub, join(`properties.${name}`));
      if (found) return found;
    }
  }
  return undefined;
}

const MAX_ORIGIN_PATTERN_LENGTH = 200;
const MEDIA_KINDS = new Set(["video", "image", "carousel"]);
// A public domain name: dotted lowercase labels, a letter in the last one. It
// leaves out IPs, `localhost`, single-label hosts, ports and schemes, so a
// Template cannot point the server's fetches at an internal address.
const DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const isDomain = (raw: unknown): boolean => typeof raw === "string" && DOMAIN.test(raw);

function validateDomains(raw: unknown, at: string): string | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every(isDomain)) {
    return `${at} must be a non-empty list of domains such as "example.com" (no scheme, port, IP address or single-label host)`;
  }
  return undefined;
}

/** Number of capture groups of a regex: an empty alternative always matches, and the match lists one slot per group. */
const captureGroupsOf = (pattern: string): number => new RegExp(`${pattern}|`).exec("")!.length - 1;

/** Reason why `platform` is not a valid Source platform declaration, or undefined. */
function validatePlatform(platform: unknown, at: string): string | undefined {
  if (!isPlainObject(platform)) return `${at} must be an object`;
  if (!isNonEmptyString(platform.name)) return `${at}.name must be a non-empty string`;
  const hosts = validateDomains(platform.pageHosts, `${at}.pageHosts`);
  if (hosts) return hosts;
  if (platform.icon !== undefined && !isValidIcon(platform.icon)) {
    return `${at}.icon must be a png, webp, jpeg or svg data URI`;
  }
  if (platform.originPattern !== undefined) {
    const pattern = platform.originPattern;
    if (!isNonEmptyString(pattern) || pattern.length > MAX_ORIGIN_PATTERN_LENGTH) {
      return `${at}.originPattern must be a regex of at most ${MAX_ORIGIN_PATTERN_LENGTH} characters`;
    }
    try {
      new RegExp(pattern);
    } catch {
      return `${at}.originPattern is not a valid regular expression`;
    }
    if (captureGroupsOf(pattern) !== 1) return `${at}.originPattern must have exactly one capture group (the post's identity)`;
  }
  if (platform.thumbnail !== undefined && platform.thumbnail !== "og-image") {
    return `${at}.thumbnail must be "og-image" (the only strategy there is)`;
  }
  if (platform.thumbnail !== undefined || platform.imageHosts !== undefined) {
    const images = validateDomains(platform.imageHosts, `${at}.imageHosts`);
    if (images) return `${images}${platform.thumbnail !== undefined ? " — required with a thumbnail strategy" : ""}`;
  }
  if (platform.mediaLabels !== undefined) {
    const labels = platform.mediaLabels;
    if (!isPlainObject(labels) || !Object.entries(labels).every(([kind, label]) => MEDIA_KINDS.has(kind) && isNonEmptyString(label))) {
      return `${at}.mediaLabels must map "video", "image" or "carousel" to a non-empty label`;
    }
  }
  return undefined;
}

function isNonEmptyString(raw: unknown): raw is string {
  return typeof raw === "string" && raw.length > 0;
}

/**
 * Validate `sources`, `sharedSources` and `externalJobsBySource`. Returns an
 * actionable reason, or undefined when all are absent or valid. `missionAgentsMd` maps each
 * Mission type's `agentsMd` path to its type: every `agentsMd` of the Template
 * (Mission types and Sources) must be unique.
 */
export function validateSourceDeclarations(
  manifest: Record<string, unknown>,
  declaredServers: Set<string>,
  isSafeInstructionPath: (raw: unknown) => boolean,
  missionAgentsMd: Map<string, string> = new Map(),
): string | undefined {
  const sourceIds = new Set<string>();
  const agentsMdOwners = new Map<string, string>();
  /** Claims an instruction file for a Source, or says why it cannot be used. */
  const claimInstructions = (path: unknown, type: string, at: string): string | undefined => {
    if (!isSafeInstructionPath(path)) {
      return `${at}.agentsMd must be a safe relative .md path (no leading "/", ".." or reserved workspace files)`;
    }
    const file = path as string;
    const missionOwner = missionAgentsMd.get(file);
    if (missionOwner !== undefined) {
      return `${at}.agentsMd ${JSON.stringify(file)} is already used by mission type ${JSON.stringify(missionOwner)} — every agentsMd of the Template must be unique`;
    }
    const sourceOwner = agentsMdOwners.get(file);
    if (sourceOwner !== undefined) {
      return `${at}.agentsMd ${JSON.stringify(file)} is already used by Source ${JSON.stringify(sourceOwner)} — every agentsMd of the Template must be unique`;
    }
    agentsMdOwners.set(file, type);
    return undefined;
  };
  if (manifest.sources !== undefined) {
    if (!Array.isArray(manifest.sources)) return "'sources' must be an array";
    for (const [index, entry] of (manifest.sources as unknown[]).entries()) {
      if (!isPlainObject(entry)) return `sources[${index}] must be an object`;
      if (!isNonEmptyString(entry.type)) return `sources[${index}] is missing a non-empty 'type'`;
      const type = entry.type;
      const at = `sources[${JSON.stringify(type)}]`;
      if (!isNonEmptyString(entry.label)) return `${at} is missing a non-empty 'label'`;
      if (!isNonEmptyString(entry.family)) return `${at} is missing a non-empty 'family' (free text)`;
      if (sourceIds.has(type)) return `sources contains duplicate Source type ${JSON.stringify(type)} — every Source type must be unique`;
      sourceIds.add(type);
      const instructions = claimInstructions(entry.agentsMd, type, at);
      if (instructions) return instructions;
      const schema = entry.analysisSchema;
      if (!isPlainObject(schema) || schema.type !== "object") {
        return `${at}.analysisSchema must be a JSON Schema object with type "object"`;
      }
      const unsupported = findUnsupportedSchemaKeyword(schema);
      if (unsupported) return `${at}.analysisSchema ${unsupported}`;
      if (entry.platform !== undefined) {
        const reason = validatePlatform(entry.platform, `${at}.platform`);
        if (reason) return reason;
      }
    }
  }

  if (manifest.sharedSources !== undefined) {
    if (!Array.isArray(manifest.sharedSources)) return "'sharedSources' must be an array";
    const sharedIds = new Set<string>();
    for (const [index, entry] of (manifest.sharedSources as unknown[]).entries()) {
      if (!isPlainObject(entry)) return `sharedSources[${index}] must be an object`;
      if (!isNonEmptyString(entry.type)) return `sharedSources[${index}] is missing a non-empty 'type'`;
      const type = entry.type;
      const at = `sharedSources[${JSON.stringify(type)}]`;
      if (sharedIds.has(type)) return `sharedSources contains duplicate Source type ${JSON.stringify(type)}`;
      sharedIds.add(type);
      if (sourceIds.has(type)) return `${at} is already declared in sources — list a Source type in one of the two`;
      const instructions = claimInstructions(entry.agentsMd, type, at);
      if (instructions) return instructions;
    }
  }

  if (manifest.externalJobsBySource !== undefined) {
    if (!isPlainObject(manifest.externalJobsBySource)) {
      return "externalJobsBySource must be an object mapping Source types to a map of job type to polling contract";
    }
    // An Enrichment Agent analyses types it does not declare: the Source Agent does (ADR-095).
    const enriches = Array.isArray(manifest.jobTypes)
      && manifest.jobTypes.some((job) => isPlainObject(job) && job.type === "source_enrichment");
    for (const [sourceId, jobs] of Object.entries(manifest.externalJobsBySource)) {
      if (!enriches && !sourceIds.has(sourceId)) {
        return `externalJobsBySource references unknown Source "${sourceId}" — declare it in sources`;
      }
      if (!isPlainObject(jobs)) {
        return `externalJobsBySource["${sourceId}"] must be an object mapping job type strings to polling contracts`;
      }
      for (const [jobType, contract] of Object.entries(jobs)) {
        const codes = isPlainObject(contract) ? contract.unavailableErrorCodes : undefined;
        if (codes !== undefined && !(Array.isArray(codes) && codes.every((c) => typeof c === "string"))) {
          return `externalJobsBySource["${sourceId}"]["${jobType}"].unavailableErrorCodes must be an array of strings`;
        }
        if (!isValidExternalJobPollingCore(contract)) {
          return `externalJobsBySource["${sourceId}"]["${jobType}"] is malformed — required fields: server (string), mcpTool (string), statusField (string), terminalStates.completed (string[]), terminalStates.failed (string[])`;
        }
        const server = (contract as Record<string, unknown>).server as string;
        if (!declaredServers.has(server)) {
          return `externalJobsBySource["${sourceId}"]["${jobType}"].server "${server}" is not declared in this Agent Template's mcpServers`;
        }
      }
    }
  }
  return undefined;
}
