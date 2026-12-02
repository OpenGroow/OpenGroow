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
import { isNativeProduction, productionOf } from "./recipe_validation_reads.js";
import { technicalRecipeKeyProblem } from "@opengroow/agent-templates/technical-recipe-keys";
import { markerLiteralAmbiguity } from "@opengroow/agent-templates/recipe-markers";
import { checkRecipeAgainstSchema } from "./recipe_schema_check_node.js";
import { technicalRecipeV } from "./schema.js";

// Calls to the production MCP for the Recipe Editor (ADR-092, #238): `validate_recipe` before a Version is saved,
// revalidation, the validation of Bundled Recipes, and the Recipe Schema cache. No mutation calls an MCP: the outcome
// goes to the mutations of recipe_validation.ts. OpenGroow never judges a recipe itself.

const MCP_TIMEOUT_MS = 20_000;

export type Issue = { path?: string; problem?: string; expected?: string; allowedValues?: unknown[] };

export type ValidationOutcome =
  | { ok: true; version: number; schemaVersion?: string; fingerprint?: string }
  /** The MCP refused the recipe: `issues` are its own. Version 4: the issues are Ajv's, `fingerprint` the schema they were checked against. */
  | { ok: false; kind: "rejected"; message: string; issues: Issue[]; fingerprint?: string }
  /** The MCP no longer supports the schema version of the recipe. */
  | { ok: false; kind: "stale"; message: string; supportedSchemaVersion?: string }
  /** The MCP gave no answer: nothing was recorded. */
  | { ok: false; kind: "unavailable"; message: string }
  /** Any other failure, or an answer that cannot be read. */
  | { ok: false; kind: "error"; message: string };

type Failure = Exclude<ValidationOutcome, { ok: true }>;

type Target = { instanceId: string; templateId: string; missionType: string };

/**
 * The `production` declaration of a Mission type on the native contract (ADR-094, #282), or null for a version 3 one. A
 * version 4 Recipe is validated locally against the Effective Tool Schema: this is the fork, and nothing on that side calls an MCP.
 */
export async function nativeProductionOf(ctx: ActionCtx, target: Target) {
  const template = await getTemplateRegistry(ctx).resolve(target.instanceId, target.templateId);
  const production = template ? productionOf(template.manifest, target.missionType) : undefined;
  return template && production && isNativeProduction(template.manifest) ? production : null;
}

type NativeProduction = NonNullable<Awaited<ReturnType<typeof nativeProductionOf>>>;

const pointerOf = (argument: string) => (argument.startsWith("/") ? argument : "/" + argument.replace(/~/g, "~0").replace(/\//g, "~1"));

/**
 * Validates a Technical Recipe of a version 4 Mission type against the Effective Tool Schema of its produce tool, read from
 * the discovery cache: Ajv in this Node action, no MCP call, no proprietary tool. The Recipe is never modified. Checks, in order:
 * the Artifact Output kind (only `video` runs), the marker/literal ambiguity, then the fixed structure and the markers
 * against the schema. The fingerprint of the schema is returned with the verdict (and with a refusal), to detect a later change.
 */
export async function validateNative(
  ctx: ActionCtx,
  target: Target,
  production: NativeProduction,
  technicalRecipe: Record<string, unknown>,
): Promise<{ fingerprint: string } | Failure> {
  const kind = production.artifactOutputs?.[0]?.kind;
  if (kind !== "video") {
    return {
      ok: false,
      kind: "rejected",
      message: kind === undefined
        ? `Mission type "${target.missionType}" declares no Artifact Output: it cannot be produced`
        : `Mission type "${target.missionType}" produces an Artifact Output of kind "${kind}": only "video" can be produced for now, so no Recipe can be used for it`,
      issues: [],
    };
  }
  const json: string | null = await ctx.runQuery(internal.mcp_tool_schemas.effectiveToolSchemaJson, {
    instanceId: target.instanceId, templateId: target.templateId, server: production.server, tool: production.produceTool,
  });
  if (json === null) {
    return { ok: false, kind: "unavailable", message: `The schema of tool "${production.produceTool}" of server "${production.server}" has not been discovered yet: refresh the tools of this Agent, then validate again` };
  }
  const schema = JSON.parse(json) as { input: unknown; fingerprint: string };
  const { fingerprint } = schema;
  const ambiguity = markerLiteralAmbiguity(schema.input, technicalRecipe);
  if (ambiguity) {
    return { ok: false, kind: "rejected", message: ambiguity.message, issues: [{ path: ambiguity.pointer, problem: ambiguity.message }], fingerprint };
  }
  const argument = production.idempotency?.argument;
  const check = checkRecipeAgainstSchema(schema.input, technicalRecipe, { injected: argument === undefined ? [] : [pointerOf(argument)] });
  if (check.ok) return { fingerprint };
  if (check.kind === "error") return { ok: false, kind: "error", message: check.message };
  return {
    ok: false,
    kind: "rejected",
    message: `The Technical Recipe does not satisfy the schema of tool "${production.produceTool}": ${check.issues.map((issue) => `${issue.path} ${issue.problem}`).join("; ")}`,
    issues: check.issues,
    fingerprint,
  };
}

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
export async function validateForTarget(
  ctx: ActionCtx,
  target: Target,
  technicalRecipe: Record<string, unknown>,
): Promise<{ recipe: Record<string, unknown>; schemaVersion?: string; fingerprint?: string } | Failure> {
  const native = await nativeProductionOf(ctx, target);
  if (native) {
    const verdict = await validateNative(ctx, target, native, technicalRecipe);
    return "ok" in verdict ? verdict : { recipe: technicalRecipe, fingerprint: verdict.fingerprint };
  }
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
    // Version 4: validated locally against the discovered Effective Tool Schema, stored as written (no default is applied).
    const native = await nativeProductionOf(ctx, target);
    if (native) {
      const verdict = await validateNative(ctx, target, native, args.technicalRecipe);
      if ("ok" in verdict) return verdict;
      const version: number = await ctx.runMutation(internal.recipe_validation.insertValidatedVersion, {
        instanceId: args.instanceId, recipeId: args.recipeId, technicalRecipe: args.technicalRecipe,
        fingerprint: verdict.fingerprint, instructions: args.instructions, constraints: args.constraints,
      });
      return { ok: true, version, fingerprint: verdict.fingerprint };
    }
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
  const native = await nativeProductionOf(ctx, target);
  if (native) {
    const verdict = await validateNative(ctx, target, native, target.version.technicalRecipe);
    if (!("ok" in verdict)) {
      await ctx.runMutation(internal.recipe_validation.recordValidation, { recipeId, version: target.version.version, status: "accepted", fingerprint: verdict.fingerprint });
      return { ok: true, version: target.version.version, fingerprint: verdict.fingerprint };
    }
    // Unavailable (schema not discovered) and unreadable schemas record nothing: the version keeps its last verdict.
    if (verdict.kind === "rejected") {
      await ctx.runMutation(internal.recipe_validation.recordValidation, {
        recipeId, version: target.version.version, status: "rejected", ...(verdict.fingerprint === undefined ? {} : { fingerprint: verdict.fingerprint }), issues: verdict.issues,
      });
    }
    return verdict;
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
    // A version 4 Template has no Recipe Schema to read: nothing proprietary is called (the tools are discovered at install and refresh).
    if (await nativeProductionOf(ctx, args)) return { ok: false as const, kind: "error" as const, message: "This Mission type is produced through the native tools of its MCP server: there is no Recipe Schema to read" };
    return await refreshCache(ctx, args);
  },
});
