import type { ProjectId, TemplateRegistry } from "@opengroow/agent-templates/registry";
import { clawPackageToTemplate, isTemplateVisible, type AgentTemplate } from "@opengroow/agent-templates";
import { internal } from "./_generated/api.js";
import type { ActionCtx } from "./_generated/server.js";
import { env } from "./env.js";
import { applyMcpUrlOverrides, type McpUrlOverrides } from "./mcp_url_override.js";
import type { RunParent } from "./run_parent.js";
import type { Doc } from "./_generated/dataModel.js";
import {
  cacheKeyOf,
  findCurrentVersion,
  findInstalledRow,
  listCurrentRows,
  listMcpUrlOverrides,
  snapshotOf,
  toClawFiles,
  type RegistryDbCtx,
  type TemplateSnapshot,
} from "./template_registry_store.js";

let override: TemplateRegistry | undefined;

/** What registry reads need: a database (queries, mutations) or the ability to run a query (actions). */
export type RegistryCtx = RegistryDbCtx | Pick<ActionCtx, "runQuery">;

/** An installed Template found by the reader: what names its content, and how to load its files. */
type FoundSnapshot = { cacheKey: string; load: () => Promise<TemplateSnapshot> };

/** Reads the Project's installed Templates from wherever the caller can reach them. */
type SnapshotReader = {
  find(projectId: ProjectId, templateId: string, version?: string): Promise<FoundSnapshot | null>;
  listCurrent(projectId: ProjectId): Promise<FoundSnapshot[]>;
  mcpUrlOverrides(projectId: ProjectId, templateId: string): Promise<McpUrlOverrides>;
};

const loaded = (snapshot: TemplateSnapshot): FoundSnapshot => ({ cacheKey: snapshot.cacheKey, load: async () => snapshot });

function snapshotReader(ctx: RegistryCtx): SnapshotReader {
  if ("db" in ctx) {
    // The row is read first: its files are loaded only when the Template is not in the cache.
    const found = (row: Doc<"installedTemplates">): FoundSnapshot => ({ cacheKey: cacheKeyOf(row), load: () => snapshotOf(ctx, row) });
    return {
      find: async (projectId, templateId, version) => {
        const row = await findInstalledRow(ctx, projectId, templateId, version);
        return row ? found(row) : null;
      },
      listCurrent: async (projectId) => (await listCurrentRows(ctx, projectId)).map(found),
      mcpUrlOverrides: (projectId, templateId) => listMcpUrlOverrides(ctx, projectId, templateId),
    };
  }
  return {
    find: async (projectId, templateId, version) => {
      const snapshot = await ctx.runQuery(internal.project_templates.resolveSnapshot, { projectId, templateId, version });
      return snapshot ? loaded(snapshot) : null;
    },
    listCurrent: async (projectId) => (await ctx.runQuery(internal.project_templates.listSnapshots, { projectId })).map(loaded),
    mcpUrlOverrides: (projectId, templateId) =>
      ctx.runQuery(internal.template_mcp_overrides.forTemplate, { projectId, templateId }),
  };
}

/**
 * Applies the operator's MCP URL overrides (#654) to whatever the registry
 * resolves, so the runtime, Convex's own calls and the dashboard all see them.
 * The setting only exists on self-hosted deployments: hosted ones never read it.
 */
function withMcpUrlOverrides(registry: TemplateRegistry, reader: SnapshotReader): TemplateRegistry {
  const overridden = async (projectId: ProjectId, template: AgentTemplate) =>
    template.manifest.mcpServers.length === 0
      ? template
      : applyMcpUrlOverrides(template, await reader.mcpUrlOverrides(projectId, template.manifest.id));
  return {
    async resolve(projectId, templateId, version) {
      const template = await registry.resolve(projectId, templateId, version);
      return template && env.IS_SELF_HOST ? overridden(projectId, template) : template;
    },
    async list(projectId, options) {
      const templates = await registry.list(projectId, options);
      return env.IS_SELF_HOST ? Promise.all(templates.map((template) => overridden(projectId, template))) : templates;
    },
  };
}

/** An installed package the current manifest reader refuses: it was installed before a format change. */
export class UnreadableTemplateError extends Error {}

/** `undefined` for an unreadable Template, so that one of them never takes the Project's others down with it. */
export async function skipUnreadable<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (!(error instanceof UnreadableTemplateError)) throw error;
    console.warn(error.message);
    return undefined;
  }
}

/** Rebuilds the Template from its stored package files (the adapter already accepted them at install). */
function templateOf(snapshot: TemplateSnapshot): AgentTemplate {
  const converted = clawPackageToTemplate(toClawFiles(snapshot.files));
  if (converted.ok) return converted.template;
  // Keep the installed manifest readable for historical Missions; execution checks reject retired production contracts.
  if (snapshot.retiredManifest) {
    return { manifest: snapshot.retiredManifest, agentsMd: snapshot.files.find((file) => file.path === "workspace/AGENTS.md")?.content ?? "" };
  }
  throw new UnreadableTemplateError(`Installed Template is unreadable: ${converted.reason}`);
}

/**
 * Rebuilt Templates by content (`cacheKey`). Rebuilding reads every package file and parses the package: a loop that
 * resolves a Template per item exceeded a mutation's time limit. A key names immutable content, so an entry never goes
 * stale; the oldest ones are dropped past the bound. The Templates returned are shared: callers never mutate them.
 */
const rebuilt = new Map<string, AgentTemplate>();
const MAX_REBUILT = 32;

async function templateOfFound(found: FoundSnapshot): Promise<AgentTemplate> {
  const cached = rebuilt.get(found.cacheKey);
  if (cached) return cached;
  const template = templateOf(await found.load());
  rebuilt.set(found.cacheKey, template);
  if (rebuilt.size > MAX_REBUILT) rebuilt.delete(rebuilt.keys().next().value!);
  return template;
}

/**
 * The Project's own registry: Templates exist only as installed packages
 * (#674). A Template the Project has not installed does not resolve.
 */
function projectRegistry(reader: SnapshotReader): TemplateRegistry {
  return {
    async resolve(projectId, templateId, version) {
      const found = await reader.find(projectId, templateId, version);
      return found ? await templateOfFound(found) : undefined;
    },
    async list(projectId, options) {
      const installed = await Promise.all((await reader.listCurrent(projectId)).map((found) => skipUnreadable(templateOfFound(found))));
      return installed.filter((template) => template !== undefined).filter((template) => isTemplateVisible(template.manifest, options));
    },
  };
}

/**
 * The TemplateRegistry Convex functions resolve Templates through: the
 * Project's installed Templates, then the built-in ones. Tests swap in the
 * in-memory implementation with `setTemplateRegistryForTests`.
 *
 * Project id = Instance id: there is no Project table and Missions/Runs only
 * carry `instanceId`, so callers pass it as the registry's `projectId`.
 */
export function getTemplateRegistry(ctx: RegistryCtx): TemplateRegistry {
  const reader = snapshotReader(ctx);
  return withMcpUrlOverrides(override ?? projectRegistry(reader), reader);
}

/** Test seam: pass `undefined` to restore the Project-backed registry. */
export function setTemplateRegistryForTests(registry: TemplateRegistry | undefined): void {
  override = registry;
}

/**
 * The version a Mission created now is pinned to: the Project's current
 * installed version of the Template, or `undefined` (follow the current
 * version) when the Template is not installed.
 */
export async function currentTemplateVersion(
  ctx: RegistryDbCtx,
  projectId: ProjectId,
  templateId: string,
): Promise<string | undefined> {
  return findCurrentVersion(ctx, projectId, templateId);
}

/**
 * The version a Mission runs on: the one it was created with. Missions created
 * before pinning have no installed version to point at and follow the Project's
 * current one.
 */
export function missionTemplateVersion(mission: { templateVersion?: string }): string | undefined {
  return mission.templateVersion;
}

/**
 * The version a Run's Template resolves at: its Mission's pinned version; a
 * Job's Run has no Mission and follows the current version (`undefined`).
 */
export function runTemplateVersion(run: { parent: RunParent; templateVersion?: string }): string | undefined {
  return run.parent.kind === "mission" ? missionTemplateVersion(run) : undefined;
}

/** The Template a Mission runs on, at the version it was created with. */
export function resolveMissionTemplate(
  registry: TemplateRegistry,
  mission: { instanceId: string; templateId: string; templateVersion?: string },
) {
  return registry.resolve(mission.instanceId, mission.templateId, missionTemplateVersion(mission));
}
