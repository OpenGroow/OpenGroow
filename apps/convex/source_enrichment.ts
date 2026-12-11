import type { AgentTemplate, SourceDeclaration, SourceExternalJobPollingContract } from "@opengroow/agent-templates";
import { SOURCE_TEMPLATE_ID } from "./source_agent.js";
import { getTemplateRegistry, type RegistryCtx } from "./template_registry.js";

export type ResolvedSource = {
  declaration: SourceDeclaration;
  /** An analysis still has to complete the Source: it is written `processing`. */
  hasEnrichment: boolean;
  /** The Source Agent declares this type: any Template may write it (ADR-095). */
  shared: boolean;
  /** What identifies a publication of the type, the same for every writer of a shared one. */
  originPlatform: SourceDeclaration["platform"];
};

/**
 * The Source types the Project's Source Agent Template declares, shared by every
 * Template of the Project (ADR-095). Read from the registry: no Agent has to be
 * activated. Empty when the installed version declares none.
 */
export async function sharedSourcesOf(ctx: RegistryCtx, projectId: string): Promise<SourceDeclaration[]> {
  return (await getTemplateRegistry(ctx).resolve(projectId, SOURCE_TEMPLATE_ID))?.manifest.sources ?? [];
}

export async function sharedTypesOf(ctx: RegistryCtx, projectId: string): Promise<Set<string>> {
  return new Set((await sharedSourcesOf(ctx, projectId)).map((s) => s.type));
}

/** Whether the type is a shared one: the Enrichment Agent analyses it, never the Template that wrote it (ADR-095). */
export async function isSharedSource(ctx: RegistryCtx, projectId: string, sourceId: string): Promise<boolean> {
  return (await sharedTypesOf(ctx, projectId)).has(sourceId);
}

/** Why a shared Source type cannot be used while the installed Source Agent does not declare it. */
export function undeclaredSharedSource(sourceId: string): string {
  return `The Source Agent of this Project does not declare Source "${sourceId}". Update the Source Agent in this Project's Templates.`;
}

function resolved(template: AgentTemplate | undefined, shared: SourceDeclaration[], sourceId: string): ResolvedSource | null {
  const own = template?.manifest.sources?.find((s) => s.type === sourceId);
  const borrowed = shared.find((s) => s.type === sourceId);
  const declaration = own ?? borrowed;
  if (!declaration) return null;
  const isShared = borrowed !== undefined;
  // An enrichment declared for this Source means the write is only the first
  // phase. A shared type is always analysed afterwards (ADR-095).
  return {
    declaration,
    shared: isShared,
    hasEnrichment: isShared || templateHasEnrichment(template, sourceId),
    originPlatform: (borrowed ?? declaration).platform,
  };
}

/**
 * The declaration behind a stored Source: its writer's own first, then the
 * Source Agent's. `null` when neither declares the type.
 */
export async function resolveSource(
  ctx: RegistryCtx,
  projectId: string,
  templateId: string,
  sourceId: string,
): Promise<ResolvedSource | null> {
  const template = await getTemplateRegistry(ctx).resolve(projectId, templateId);
  return resolved(template, await sharedSourcesOf(ctx, projectId), sourceId);
}

/**
 * The declaration an Agent writes a Source under, or why it may not. The
 * guarantee (#529): an Agent only writes the types its own Template names, in
 * `sources` or, for the Source Agent's types, in `sharedSources`. The writer's
 * Template and the Source Agent's are read once, on the first call, and shared by
 * every Source of a result: resolving a Template reads and parses its whole
 * package, so a result of dozens of Sources stays one cheap mutation.
 */
export function writableSourceResolver(
  ctx: RegistryCtx,
  projectId: string,
  templateId: string,
): (sourceId: string) => Promise<ResolvedSource | { error: string }> {
  let writer: Promise<AgentTemplate | undefined> | undefined;
  let shared: Promise<SourceDeclaration[]> | undefined;
  return async (sourceId) => {
    const template = await (writer ??= getTemplateRegistry(ctx).resolve(projectId, templateId));
    const own = template?.manifest.sources?.some((s) => s.type === sourceId);
    const borrows = template?.manifest.sharedSources?.some((s) => s.type === sourceId);
    if (!own && !borrows) return { error: `Template "${templateId}" does not declare Source "${sourceId}"` };
    return resolved(template, await (shared ??= sharedSourcesOf(ctx, projectId)), sourceId) ?? { error: undeclaredSharedSource(sourceId) };
  };
}

/**
 * Every Source declaration a Template's SourceJob writes: its own, then the
 * shared types it names, each with the writer's instruction file. Throws when the
 * installed Source Agent lacks one, so the job keeps its batch for later.
 */
export async function writableSourcesOf(
  ctx: RegistryCtx,
  projectId: string,
  template: AgentTemplate | undefined,
): Promise<SourceDeclaration[]> {
  const own = template?.manifest.sources ?? [];
  const named = template?.manifest.sharedSources ?? [];
  if (named.length === 0) return own;
  const shared = await sharedSourcesOf(ctx, projectId);
  const borrowed = named.map(({ type, agentsMd }) => {
    const declaration = shared.find((s) => s.type === type);
    if (!declaration) throw new Error(undeclaredSharedSource(type));
    return { ...declaration, agentsMd };
  });
  return [...own, ...borrowed];
}

// What a Template declares for the enrichment phase of a Source (ADR-051,
// issues #529, #533): one place answers "does this Source have an enrichment,
// and what is its polling contract", for the write route (status of a first
// write), the SourceJob (which Sources still await a handoff) and the poller.
// The SourceJob only has one for types that are not shared.

/** Whether an already-resolved Template declares an enrichment for the Source. */
export function templateHasEnrichment(template: AgentTemplate | undefined, sourceId: string): boolean {
  return isNonEmpty(declaredEnrichment(template, sourceId));
}

/** The job-type -> polling contract map an already-resolved Template declares for a Source, empty when none. */
export function declaredEnrichment(
  template: AgentTemplate | undefined,
  sourceId: string,
): Record<string, SourceExternalJobPollingContract> {
  return template?.manifest.externalJobsBySource?.[sourceId] ?? {};
}

function isNonEmpty(enrichment: Record<string, SourceExternalJobPollingContract>): boolean {
  return Object.keys(enrichment).length > 0;
}
