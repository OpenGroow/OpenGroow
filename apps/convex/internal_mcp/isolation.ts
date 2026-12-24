import { INTERNAL_MCP_PATH } from "./activation";

/**
 * Isolation of the Internal MCP between the Agents of an Instance (ADR-080).
 *
 * OpenClaw's `mcp.servers` are global to the Instance, so each Agent that uses
 * the Internal MCP gets its own server entry carrying its own token, and every
 * Agent of the Instance denies the other Agents' servers through its tool
 * policy (`agents.entries.<id>.tools.deny`). Deny wins over allow in OpenClaw,
 * so "every internal server but mine" cannot be one rule: the others are listed.
 *
 * Pure: the runtime reads and writes are in `project_agents/internal_mcp_sync.ts`.
 */

/** OpenClaw cuts an MCP server's tool prefix at 30 characters. */
const MAX_KEY_LENGTH = 30;
/** The OpenClaw agent id of an official Template: `opengroow--<name>` (openClawAgentSlug). */
const OFFICIAL_AGENT = /^opengroow--([a-z0-9-]+)$/;
const READABLE_MARKER = "opengroow-";
const SHORTENED_MARKER = "opengroow_";
const HASH_LENGTH = 8;
const ISOLATION_ENTRY = /^opengroow[-_][a-z0-9-]+__\*$/;

/** FNV-1a (32-bit), hex: a stable disambiguator, not a security primitive. */
function shortHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(HASH_LENGTH, "0");
}

/**
 * The `mcp.servers` key of an Agent's Internal MCP server, from its OpenClaw
 * agent id. OpenClaw uses the key as the tool prefix as is: only
 * `[a-z0-9-_]`, starting with a letter, at most 30 characters, and never
 * `__` (the prefix separator), so the glob `<key>__*` matches that server's
 * tools and no other's. An official Template's Agent (`opengroow--source`)
 * gives `opengroow-source` when it fits; any other id gives
 * `opengroow_<start of id>-<hash of id>`. The two markers differ, so a
 * readable key can never equal a shortened one.
 */
export function internalMcpServerKey(agentId: string): string {
  const official = OFFICIAL_AGENT.exec(agentId);
  const readable = official ? `${READABLE_MARKER}${official[1]}` : undefined;
  if (readable !== undefined && readable.length <= MAX_KEY_LENGTH) return readable;
  const room = MAX_KEY_LENGTH - SHORTENED_MARKER.length - 1 - HASH_LENGTH;
  const start = agentId.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, room);
  return `${SHORTENED_MARKER}${start}-${shortHash(agentId)}`;
}

/** The key a Template's MCP server has in the runtime for the Agent `agentId`: its own for the Internal MCP. */
export function runtimeMcpServerKey(server: { name: string; internal?: unknown }, agentId: string): string {
  return server.internal ? internalMcpServerKey(agentId) : server.name;
}

// OpenClaw matches the tool prefix, not the raw key in mcp.servers.
function externalPrefix(key: string): string {
  const clean = key.replace(/[^A-Za-z0-9_-]/g, "-");
  return (/^[A-Za-z]/.test(clean) ? clean : `mcp-${clean}`).slice(0, MAX_KEY_LENGTH);
}

/** The tool-policy glob matching every tool of one Internal MCP server. */
export function internalMcpDenyGlob(key: string): string {
  return `${key}__*`;
}

/**
 * An Agent's deny list with its isolation entries brought up to date: the
 * entries of an earlier sync are dropped, every other entry is kept in order
 * (a Template's `toolDeny`, an operator's own), and the globs of `otherKeys`
 * are appended.
 */
export function isolatedToolDeny(current: readonly string[] | undefined, otherKeys: readonly string[]): string[] {
  const kept = (current ?? []).filter((entry) => !ISOLATION_ENTRY.test(entry));
  return [...kept, ...otherKeys.map(internalMcpDenyGlob)];
}

export type InternalMcpAgent = {
  /** The Agent's OpenClaw agent id. */
  agentId: string;
  /** Its server's runtime config, Authorization header included. */
  server: Record<string, unknown>;
};

export type ManagedRules = { agentId: string; globs: string[] };

export type InternalMcpSyncPlan = {
  managed: ManagedRules[];
  policies: Map<string, string[]>;
  /** Removed first: entries of the Internal MCP no active Agent owns. */
  keysToRemove: string[];
  /** Then one `openclaw config set --batch-json`: only the deny lists that change. */
  denyAssignments: Array<{ path: string; value: string[] }>;
  /** Last, once every Agent denies them: each Agent's own server. */
  serversToMerge: Record<string, Record<string, unknown>>;
};

function isInternalMcpUrl(url: unknown): boolean {
  if (typeof url !== "string") return false;
  try {
    return new URL(url).pathname.replace(/\/+$/, "") === INTERNAL_MCP_PATH;
  } catch {
    return false;
  }
}

function denyPath(agentId: string): string {
  const segment = /^[A-Za-z0-9_-]+$/.test(agentId) ? `.${agentId}` : `[${JSON.stringify(agentId)}]`;
  return `agents.entries${segment}.tools.deny`;
}

function readDeny(entry: unknown): string[] | undefined {
  const tools = (entry as { tools?: { deny?: unknown } } | undefined)?.tools;
  return Array.isArray(tools?.deny) ? tools.deny.filter((item): item is string => typeof item === "string") : undefined;
}

/**
 * What to change in the runtime so that each Agent of `internalAgents` has its
 * own server and every OpenClaw agent of the Instance (`runtimeAgents`, the
 * live `agents.entries`, whether OpenGroow manages it or not) denies the
 * servers it does not own. An Internal MCP entry is recognised by its URL
 * path, so the former shared entry is removed under whatever name it had.
 */
export function planInternalMcpSync(input: {
  internalAgents: readonly InternalMcpAgent[];
  external?: {
    allowed: Map<string, Set<string>>;
    previous: ManagedRules[];
    profiles: Map<string, readonly string[]>;
  };
  runtimeAgents: Record<string, unknown>;
  runtimeServers: Record<string, { url?: unknown } | undefined>;
}): InternalMcpSyncPlan {
  const ownKey = new Map(input.internalAgents.map((agent) => [agent.agentId, internalMcpServerKey(agent.agentId)]));
  const keys = [...ownKey.values()];
  const wanted = new Set(keys);

  const keysToRemove = Object.entries(input.runtimeServers)
    .filter(([key, server]) => !wanted.has(key) && isInternalMcpUrl(server?.url))
    .map(([key]) => key);

  const { external } = input;
  const previous = new Map(external?.previous.map(row => [row.agentId, new Set(row.globs)]));
  const externalKeys = new Set(external ? Object.keys(input.runtimeServers)
    .filter(key => !wanted.has(key) && !keysToRemove.includes(key)) : []);
  const ids = new Set(Object.keys(input.runtimeAgents));
  for (const id of external?.profiles.keys() ?? []) {
    ids.add(id);
    for (const key of external?.allowed.get(id) ?? []) externalKeys.add(key);
  }

  // OpenClaw suffixes duplicate prefixes according to registration order.
  // Never publish a server under an ambiguous policy.
  const prefixes = new Set(keys.map(key => key.toLowerCase()));
  for (const key of externalKeys) {
    const prefix = externalPrefix(key).toLowerCase();
    if (prefixes.has(prefix)) throw new Error(`Conflicting MCP tool prefix: ${prefix}. Rename one of the servers.`);
    prefixes.add(prefix);
  }

  const managed: ManagedRules[] = [];
  const policies = new Map<string, string[]>();
  const denyAssignments: InternalMcpSyncPlan["denyAssignments"] = [];
  for (const agentId of ids) {
    const current = readDeny(input.runtimeAgents[agentId]) ?? [];
    const retained = current.filter(rule => !previous.get(agentId)?.has(rule));
    const base = isolatedToolDeny(retained, keys.filter(key => key !== ownKey.get(agentId)));
    const profile = external?.profiles.get(agentId) ?? [];
    const globs = [...externalKeys]
      .filter(key => !external?.allowed.get(agentId)?.has(key))
      .map(key => internalMcpDenyGlob(externalPrefix(key)))
      .filter(rule => !base.includes(rule) && !profile.includes(rule));
    if (globs.length) managed.push({ agentId, globs });
    const value = [...new Set([...profile, ...base, ...globs])];
    policies.set(agentId, value);
    if (Object.prototype.hasOwnProperty.call(input.runtimeAgents, agentId) && JSON.stringify(current) !== JSON.stringify(value)) {
      denyAssignments.push({ path: denyPath(agentId), value });
    }
  }

  const serversToMerge: InternalMcpSyncPlan["serversToMerge"] = {};
  for (const agent of input.internalAgents) serversToMerge[ownKey.get(agent.agentId)!] = agent.server;

  return { keysToRemove, denyAssignments, serversToMerge, managed, policies };
}
