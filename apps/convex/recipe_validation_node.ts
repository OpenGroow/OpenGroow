"use node";

import { v } from "convex/values";
import { action, internalAction, type ActionCtx } from "./_generated/server.js";
import { internal } from "./_generated/api.js";
import type { Id } from "./_generated/dataModel.js";
import { callMcpTool } from "./mcp_node.js";
import { resolveTemplateMcpEndpoint } from "./mcp_endpoint.js";
import { McpToolError, classifyMcpFailure, v1ContractMessage } from "./mcp_errors.js";
import { getTemplateRegistry } from "./template_registry.js";
import { loadProjectAgentApiKey } from "./mission_dispatcher/awaiting_job.js";
import { productionOf } from "./recipe_validation_reads.js";
import { technicalRecipeKeyProblem } from "@opengroow/agent-templates/technical-recipe-keys";
import { technicalRecipeV } from "./schema.js";

// Calls to the production MCP for the Recipe Editor (ADR-092, #238): `validate_recipe` before a Version is saved,
// revalidation, the validation of Bundled Recipes, and the Recipe Schema cache. No mutation calls an MCP: the outcome
// goes to the mutations of recipe_validation.ts. OpenGroow never judges a recipe itself.

const MCP_TIMEOUT_MS = 20_000;

export type Issue = { path?: string; problem?: string; expected?: string; allowedValues?: unknown[] };

export type ValidationOutcome =
  | { ok: true; version: number; schemaVersion: string }
  /** The MCP refused the recipe: `issues` are its own. */
  | { ok: false; kind: "rejected"; message: string; issues: Issue[] }
  /** The MCP no longer supports the schema version of the recipe. */
  | { ok: false; kind: "stale"; message: string; supportedSchemaVersion?: string }
  /** The MCP gave no answer: nothing was recorded. */
  | { ok: false; kind: "unavailable"; message: string }
  /** Any other failure, or an answer that cannot be read. */
  | { ok: false; kind: "error"; message: string };

type Failure = Exclude<ValidationOutcome, { ok: true }>;

export async function endpointFor(ctx: ActionCtx, target: { instanceId: string; templateId: string; missionType: string }) {
  const template = await getTemplateRegistry(ctx).resolve(target.instanceId, target.templateId);
  const production = template ? productionOf(template.manifest, target.missionType) : undefined;
  if (!template || !production) {
    throw new Error(`Mission type "${target.missionType}" declares no production server: its recipes take no Technical Recipe`);
  }
  const apiKey = await loadProjectAgentApiKey(ctx, target.instanceId, target.templateId);
  return { server: production.server, ...resolveTemplateMcpEndpoint(template, production.server, apiKey) };
}

export async function call(endpoint: { mcpUrl: string; headers: Record<string, string> }, tool: string, args: Record<string, unknown>) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MCP_TIMEOUT_MS);
  try {
    return await callMcpTool(endpoint.mcpUrl, tool, args, { headers: endpoint.headers, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

function failureOf(err: unknown): Failure {
  const message = err instanceof Error ? err.message : "Unknown error";
  const envelope = err instanceof McpToolError ? err.envelope : undefined;
  switch (classifyMcpFailure(err)) {
    case "recipe_invalid":
      return { ok: false, kind: "rejected", message: envelope?.message ?? message, issues: (envelope?.issues ?? []) as Issue[] };
    case "schema_version_mismatch": {
      const supported = envelope?.details?.supportedSchemaVersion;
      return { ok: false, kind: "stale", message: envelope?.message ?? message, ...(typeof supported === "string" && supported !== "" ? { supportedSchemaVersion: supported } : {}) };
    }
    case "transient":
      return { ok: false, kind: "unavailable", message };
    default:
      return { ok: false, kind: "error", message: envelope?.message ?? message };
  }
}

/**
 * Validates a Technical Recipe against the production server of a Mission type (Recipe Generation, proposals). Returns the
 * Recipe Schema version it validated against, or the failure. Writes nothing.
 */
export async function validateForTarget(ctx: ActionCtx, target: { instanceId: string; templateId: string; missionType: string }, technicalRecipe: Record<string, unknown>) {
  let endpoint;
  try {
    endpoint = await endpointFor(ctx, target);
  } catch (err) {
    return { ok: false as const, kind: "error" as const, message: err instanceof Error ? err.message : "Unknown error" };
  }
  return await validate(endpoint, technicalRecipe);
}

/** Reads the Recipe Schema of every production server of the Project into the cache. A failure leaves the cache as it was. */
export const warmProjectSchemas = internalAction({
  args: { instanceId: v.string() },
  handler: async (ctx, args) => {
    const targets = await ctx.runQuery(internal.recipe_validation.productionTargets, { instanceId: args.instanceId });
    for (const target of targets) await refreshCache(ctx, target).catch(() => undefined);
  },
});

/**
 * Asks the MCP to validate a Technical Recipe. Returns the Recipe Schema version it validated against and the RESOLVED
 * recipe (every default of the schema applied): that one is what is stored, so a later change of a default never alters
 * a Version (contract v2). A server that returns no resolved recipe speaks the former contract and is refused.
 */
export async function validate(endpoint: Parameters<typeof call>[0], technicalRecipe: Record<string, unknown>): Promise<{ schemaVersion: string; recipe: Record<string, unknown> } | Failure> {
  let answer: unknown;
  try {
    answer = await call(endpoint, "validate_recipe", { recipe: technicalRecipe });
  } catch (err) {
    return failureOf(err);
  }
  const body = (answer ?? {}) as { valid?: unknown; schemaVersion?: unknown; recipe?: unknown };
  if (body.valid !== true || typeof body.schemaVersion !== "string" || body.schemaVersion === "") {
    return { ok: false, kind: "error", message: "The production server gave an answer that cannot be read" };
  }
  if (typeof body.recipe !== "object" || body.recipe === null || Array.isArray(body.recipe)) {
    return { ok: false, kind: "error", message: v1ContractMessage("validate_recipe answered without the resolved recipe") };
  }
  // The Recipe Schema version is an opaque string: kept and copied verbatim, never parsed.
  return { schemaVersion: body.schemaVersion, recipe: body.recipe as Record<string, unknown> };
}

/** Reads the Recipe Schema and stores it in the cache; returns it, or the failure with the cache untouched. */
async function refreshCache(ctx: ActionCtx, target: { instanceId: string; templateId: string; missionType: string }) {
  const endpoint = await endpointFor(ctx, target);
  let answer: unknown;
  try {
    answer = await call(endpoint, "get_recipe_schema", {});
  } catch (err) {
    return failureOf(err);
  }
  const body = (answer ?? {}) as { schemaVersion?: unknown; revision?: unknown; schema?: unknown };
  if (typeof body.schemaVersion !== "string" || typeof body.schema !== "object" || body.schema === null) {
    return { ok: false as const, kind: "error" as const, message: "The production server gave a Recipe Schema that cannot be read" };
  }
  // The cache is keyed by `revision` (contract v2); a server without one speaks the former contract.
  if (typeof body.revision !== "string" || body.revision === "") {
    return { ok: false as const, kind: "error" as const, message: v1ContractMessage("get_recipe_schema answered without a revision") };
  }
  const fetchedAt: number = await ctx.runMutation(internal.recipe_validation.cacheSchema, {
    instanceId: target.instanceId, templateId: target.templateId, server: endpoint.server, schemaVersion: body.schemaVersion, revision: body.revision, schema: body.schema,
  });
  return { ok: true as const, schemaVersion: body.schemaVersion, revision: body.revision, schema: body.schema, fetchedAt };
}

/**
 * Saves a Custom Recipe's next Version: the MCP validates the Technical Recipe first; an accepted one inserts the Version
 * and its accepted record together, a refusal inserts nothing and returns the MCP's issues as reported.
 */
export const saveVersion = action({
  args: {
    instanceId: v.string(),
    recipeId: v.id("productionRecipes"),
    technicalRecipe: technicalRecipeV,
    instructions: v.string(),
    constraints: v.array(v.string()),
  },
  handler: async (ctx, args): Promise<ValidationOutcome> => {
    await ctx.runQuery(internal.recipe_validation.authorize, { instanceId: args.instanceId, recipeId: args.recipeId });
    // A key Convex cannot store (MVP limitation) is refused here, before the production server or any mutation sees it.
    const keyProblem = technicalRecipeKeyProblem(args.technicalRecipe);
    if (keyProblem) return { ok: false, kind: "rejected", message: keyProblem, issues: [] };
    const target = await ctx.runQuery(internal.recipe_validation.target, { recipeId: args.recipeId });
    if (!target) throw new Error("Production Recipe not found");
    if (target.readOnly) throw new Error("A Bundled Recipe cannot be edited: it comes from its Template. Duplicate it to get a Custom Recipe you can change");
    // The Recipe Schema is read first: a changed revision invalidates the recipes written for the former one, and the
    // Version saved below is validated against the new one. A failure here changes nothing about the save.
    await refreshCache(ctx, target).catch(() => undefined);
    const endpoint = await endpointFor(ctx, target);
    const verdict = await validate(endpoint, args.technicalRecipe);
    if ("ok" in verdict) return verdict;
    const version: number = await ctx.runMutation(internal.recipe_validation.insertValidatedVersion, {
      instanceId: args.instanceId, recipeId: args.recipeId, technicalRecipe: verdict.recipe,
      schemaVersion: verdict.schemaVersion, instructions: args.instructions, constraints: args.constraints,
    });
    return { ok: true, version, schemaVersion: verdict.schemaVersion };
  },
});

/** Validates a stored version and appends the record, whatever the verdict. No answer from the MCP records nothing. */
async function revalidateVersion(ctx: ActionCtx, recipeId: Id<"productionRecipes">, version: number | undefined): Promise<ValidationOutcome> {
  const target = await ctx.runQuery(internal.recipe_validation.target, { recipeId, ...(version === undefined ? {} : { version }) });
  if (!target?.version) throw new Error("Production Recipe version not found");
  if (!target.version.technicalRecipe) {
    throw new Error("This version has no Technical Recipe: complete the technical part and save it as a new version");
  }
  await refreshCache(ctx, target).catch(() => undefined);
  const endpoint = await endpointFor(ctx, target);
  const verdict = await validate(endpoint, target.version.technicalRecipe);
  const record = (status: "accepted" | "rejected" | "stale", schemaVersion: string, issues?: Issue[]) =>
    ctx.runMutation(internal.recipe_validation.recordValidation, { recipeId, version: target.version!.version, status, schemaVersion, ...(issues ? { issues } : {}) });
  if (!("ok" in verdict)) {
    await record("accepted", verdict.schemaVersion);
    return { ok: true, version: target.version.version, schemaVersion: verdict.schemaVersion };
  }
  if (verdict.kind === "rejected") await record("rejected", "unknown", verdict.issues);
  if (verdict.kind === "stale") await record("stale", verdict.supportedSchemaVersion ?? "unknown");
  return verdict;
}

/** Validates again a version of a recipe of the caller's Project (the latest by default): appends a record, never a Version. */
export const revalidate = action({
  args: { instanceId: v.string(), recipeId: v.id("productionRecipes"), version: v.optional(v.number()) },
  handler: async (ctx, args): Promise<ValidationOutcome> => {
    await ctx.runQuery(internal.recipe_validation.authorize, { instanceId: args.instanceId, recipeId: args.recipeId });
    return await revalidateVersion(ctx, args.recipeId, args.version);
  },
});

/**
 * Validates a version provisioned from a Template (a Bundled Recipe), scheduled after provisioning, which is a
 * mutation and calls no MCP. Also refreshes the Recipe Schema cache, as a Template update does.
 */
export const validateVersion = internalAction({
  args: { recipeId: v.id("productionRecipes"), version: v.number() },
  handler: async (ctx, args): Promise<ValidationOutcome> => {
    // The Recipe Schema is read inside the revalidation, before the MCP validates.
    return await revalidateVersion(ctx, args.recipeId, args.version);
  },
});

/** Reads the Recipe Schema from the MCP into the cache when the editor opens. A failure leaves the cache as it was. */
export const refreshSchema = action({
  args: { instanceId: v.string(), templateId: v.string(), missionType: v.string() },
  handler: async (ctx, args) => {
    await ctx.runQuery(internal.recipe_validation.authorize, { instanceId: args.instanceId });
    return await refreshCache(ctx, args);
  },
});
