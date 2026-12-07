import { listOpenApiTools } from "./openapi_discovery.js";
import { ConvexError } from "convex/values";
import { markerLiteralAmbiguity } from "@opengroow/agent-templates/recipe-markers";
import type { AgentManifest, BundledRecipe } from "@opengroow/agent-templates/types";
import { internal } from "./_generated/api.js";
import type { ActionCtx } from "./_generated/server.js";
import { resolveMcpActivationUrl } from "./mcp_activation_url.js";
import { declarationDigests, requiredToolsByServer } from "./mcp_declaration.js";
import { SETTLED_STATES, type DiscoveryState, type ServerState } from "./mcp_discovery_state.js";
import { applyOverrides, collectOverrides, type DiscoveredServerTools } from "./mcp_schema_overrides.js";
import { listMcpTools, McpDiscoveryError, type NativeTool } from "./mcp_tools_list.js";
import { assertMcpUrlsAllowed, validatePackage, type PackageImageDigest, type PackageFile } from "./template_registry_store.js";

// Native tool discovery (ADR-094, #273, #268): one policy for every install path and for the refresh. A server is asked
// for its tools; the answer is a state (`ready`, `credentials_required`, ...) and, when ready, the tools. No mutation can
// call an MCP, so the install actions run this first and hand the result to the install mutation: a refusal throws
// before any write, so no Template is half-installed.

export type DiscoveredServer = { server: string; tools: NativeTool[] };

/** What a failed discovery tells the caller (the dashboard shows `message`; a script may retry when `retryable`). */
export type DiscoveryFailure = { code: "mcp_discovery_failed" | "mcp_tool_missing"; retryable: boolean; message: string };

const fail = (failure: DiscoveryFailure) => new ConvexError(failure);

/** The conclusion of asking one server: its state, the digest of the declaration it was asked for, and its tools when ready. */
export type ServerOutcome = ServerState & { tools?: DiscoveredServerTools["tools"] };

/**
 * Asks each production server of a version 4 manifest for its tools (`only` narrows to some servers). `apiKey`, when the
 * Agent has one, is sent as a Bearer token for these calls only; it is never stored. An answer 401/403 is a state, not an
 * error: `credentials_required` without a key, `credentials_rejected` with one. Never throws on a server's answer.
 */
export async function discoverServers(
  manifest: AgentManifest,
  files: readonly PackageFile[],
  options: { apiKey?: string; only?: ReadonlySet<string> } = {},
): Promise<ServerOutcome[]> {
  const required = requiredToolsByServer(manifest);
  const digests = await declarationDigests(manifest, files);
  const wanted = [...required].filter(([server]) => !options.only || options.only.has(server));
  if (wanted.length === 0) return [];
  // Before any call: on a hosted deployment a package may not point the backend at a private address.
  assertMcpUrlsAllowed(manifest);
  const overrides = collectOverrides(manifest, files);

  const outcomes: ServerOutcome[] = [];
  for (const [serverName, declared] of wanted) {
    const declarationDigest = digests.get(serverName)!;
    const httpServer = manifest.httpServers?.find((candidate) => candidate.name === serverName);
    const server = manifest.mcpServers.find((candidate) => candidate.name === serverName)!;
    const failed = (state: DiscoveryState, message: string, retryable: boolean) => outcomes.push({ server: serverName, state, message, retryable, declarationDigest });
    let tools: NativeTool[];
    try {
      tools = httpServer ? await listOpenApiTools(httpServer, files, declared.map((entry) => entry.tool), options.apiKey) : await listMcpTools(resolveMcpActivationUrl(server), { ...(server.headers ?? {}), ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}) });
    } catch (error) {
      if (!(error instanceof McpDiscoveryError)) throw error;
      if (error.authRequired) {
        failed(options.apiKey ? "credentials_rejected" : "credentials_required", `The production server "${serverName}" ${options.apiKey ? "refused the Agent's credentials" : "needs credentials"}: ${error.message}`, false);
      } else {
        failed(error.retryable ? "unreachable" : "invalid_answer", `Could not read the tools of the production server "${serverName}": ${error.message}${error.retryable ? " (retry later)" : ""}`, error.retryable);
      }
      continue;
    }
    const names = new Set(tools.map((tool) => tool.name));
    const missing = declared.find((entry) => !names.has(entry.tool));
    if (missing) {
      failed("tool_missing", `Mission type "${missing.missionType}" declares ${missing.field} "${missing.tool}", which the server "${serverName}" does not expose`, false);
      continue;
    }
    try {
      // The Template's Schema Overrides become the effective schemas; one naming a tool the server lacks is a missing tool (#274).
      const [withOverrides] = applyOverrides([{ server: serverName, tools }], overrides.filter((override) => override.server === serverName));
      outcomes.push({ server: serverName, state: "ready", declarationDigest, tools: withOverrides!.tools });
    } catch (error) {
      if (!(error instanceof ConvexError) || (error.data as DiscoveryFailure)?.code !== "mcp_tool_missing") throw error;
      failed("tool_missing", (error.data as DiscoveryFailure).message, false);
    }
  }
  return outcomes;
}

/** The effective input schema (override first) of a tool, parsed; `undefined` when it is not valid JSON. */
const effectiveInputSchema = (tool: DiscoveredServerTools["tools"][number]): unknown => {
  try {
    return JSON.parse(tool.override?.inputSchemaJson ?? tool.inputSchemaJson);
  } catch {
    return undefined;
  }
};

/**
 * A Bundled Recipe marker (`{type: generate, prompt}` / `{type: recipeRef, ref}`) is only unambiguous where the produce
 * tool's Effective Tool Schema does not also accept a literal object of that shape (ADR-094, #268). Checked at install,
 * where both are known; refuses the install with the Mission type, the recipe and a JSON Pointer, before any write.
 * Step 1 scope: marker locations only. Validating a whole Recipe against the schema and resolving markers is step 2.
 */
export function assertRecipeMarkersUnambiguous(manifest: AgentManifest, recipes: readonly BundledRecipe[], tools: readonly DiscoveredServerTools[]): void {
  for (const recipe of recipes) {
    if (recipe.technicalRecipe === undefined) continue;
    const production = manifest.missionTypes?.find((missionType) => missionType.type === recipe.missionType)?.production as { server?: string; produceTool?: string } | undefined;
    const tool = tools.find((server) => server.server === production?.server)?.tools.find((candidate) => candidate.name === production?.produceTool);
    if (!tool) continue;
    const ambiguity = markerLiteralAmbiguity(effectiveInputSchema(tool), recipe.technicalRecipe);
    if (ambiguity) {
      throw fail({
        code: "mcp_discovery_failed",
        retryable: false,
        message: `missionTypes["${recipe.missionType}"].recipes["${recipe.id}"]: technicalRecipe ${ambiguity.message}`,
      });
    }
  }
}

/** The part of an outcome that is recorded: the state, never the tools. */
export const toServerState = ({ tools: _tools, ...state }: ServerOutcome): ServerState => state;

/** The tools of the servers that answered, in the shape the cache stores. */
export const readyTools = (outcomes: readonly ServerOutcome[]): DiscoveredServerTools[] =>
  outcomes.flatMap((outcome) => (outcome.state === "ready" && outcome.tools ? [{ server: outcome.server, tools: outcome.tools }] : []));

/** What an install hands to its mutation: the tools to cache and the states to record, written together with the Template. */
export type PackageDiscovery = { discovered: DiscoveredServerTools[]; states: ServerState[] };

const refusal = (outcome: ServerOutcome) =>
  fail({ code: outcome.state === "tool_missing" ? "mcp_tool_missing" : "mcp_discovery_failed", retryable: outcome.retryable ?? false, message: outcome.message ?? "" });

/**
 * The discovery of an install, the same for every path (folder, Git, hub, linked folder). An unauthenticated attempt, or
 * authenticated when the Agent already has its key, is made for each production server of a version 4 package whose
 * declaration changed since a settled answer, when the caller saves the same package again (`skipUnchanged`, the linked
 * folder: no needless network). An answer that needs credentials installs the
 * Template and records the state. A server that is down or answers garbage, or a declared tool it lacks, refuses the
 * install before anything is written, unless `skipUnchanged` and the declaration is unchanged since the last record: saving never fails on that.
 */
export async function discoverPackageTools(ctx: ActionCtx, projectId: string, files: readonly PackageFile[], options: { skipUnchanged?: boolean; images?: readonly PackageImageDigest[] } = {}): Promise<PackageDiscovery> {
  const { manifest, templateId, recipes } = await validatePackage(files, options.images);
  const digests = await declarationDigests(manifest, files);
  if (digests.size === 0) return { discovered: [], states: [] };
  const known = await ctx.runQuery(internal.mcp_discovery_state.discoveryContext, { instanceId: projectId, templateId });
  // Only a linked folder is saved again and again: there, a server whose declaration did not change is not asked again.
  const recordedFor = (server: string) => (options.skipUnchanged ? known.recorded.find((row) => row.server === server && row.declarationDigest === digests.get(server)) : undefined);
  // A key the Agent now has makes `credentials_required` worth asking again; the same rejected key is not.
  const settled = (server: string) => {
    const state = recordedFor(server)?.state;
    return state !== undefined && SETTLED_STATES.includes(state) && !(state === "credentials_required" && known.apiKey);
  };
  const stale = new Set([...digests.keys()].filter((server) => !settled(server)));
  const outcomes = await discoverServers(manifest, files, { apiKey: known.apiKey, only: stale });
  const refused = outcomes.find((outcome) => (outcome.state === "unreachable" || outcome.state === "invalid_answer" || outcome.state === "tool_missing") && !recordedFor(outcome.server));
  if (refused) throw refusal(refused);
  // Both the Effective Tool Schema and the package recipes are known here: the marker check runs now, before any write.
  assertRecipeMarkersUnambiguous(manifest, recipes, readyTools(outcomes));
  const kept = outcomes.filter((outcome) => outcome.state !== "unreachable" && outcome.state !== "invalid_answer" && outcome.state !== "tool_missing");
  return { discovered: readyTools(kept), states: kept.map(toServerState) };
}
