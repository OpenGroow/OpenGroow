"use node";

import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import { action, internalAction } from "./_generated/server.js";
import { call, endpointFor, validate, type Issue } from "./recipe_validation_node.js";
import { classifyMcpFailure, McpToolError, type McpFailureClass } from "./mcp_errors.js";
import type { ProvidedResult } from "./provided_recipes.js";
import { getTemplateRegistry } from "./template_registry.js";

// Provisioning of Provided Recipes (ADR-093, #254): the action half. It reads `list_recipes` of the Template's
// production server, validates every entry with `validate_recipe`, then hands the complete outcome to one mutation. Any
// failure, partial or unreadable answer (`provider_unavailable` included) returns before the mutation: nothing changes.

const CATALOGUE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

type Entry = { id: string; name: string; description: string; technicalRecipe: Record<string, unknown>; instructions?: string; constraints?: string[] };
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

/** Reads the catalogue as the contract gives it, or null when it cannot be read as a whole (never a partial list). */
function readCatalogue(answer: unknown): { schemaVersion: string; recipes: Entry[] } | null {
  if (!isRecord(answer) || typeof answer.schemaVersion !== "string" || answer.schemaVersion === "" || !Array.isArray(answer.recipes)) return null;
  const recipes: Entry[] = [];
  const ids = new Set<string>();
  for (const raw of answer.recipes) {
    if (!isRecord(raw) || typeof raw.id !== "string" || !CATALOGUE_ID.test(raw.id) || ids.has(raw.id)) return null;
    if (typeof raw.name !== "string" || raw.name.trim() === "" || typeof raw.description !== "string" || !isRecord(raw.technicalRecipe)) return null;
    if (raw.instructions !== undefined && typeof raw.instructions !== "string") return null;
    if (raw.constraints !== undefined && (!Array.isArray(raw.constraints) || raw.constraints.some((c) => typeof c !== "string"))) return null;
    ids.add(raw.id);
    recipes.push({
      id: raw.id,
      name: raw.name.trim(),
      description: raw.description,
      technicalRecipe: raw.technicalRecipe,
      ...(raw.instructions === undefined ? {} : { instructions: raw.instructions }),
      ...(raw.constraints === undefined ? {} : { constraints: raw.constraints as string[] }),
    });
  }
  return { schemaVersion: answer.schemaVersion, recipes };
}

/** Why a synchronisation changed nothing: the class of the MCP failure, or the Convex-side reason. */
export type SyncErrorClass = McpFailureClass | "unreadable" | "not_provider" | "key_rejected";

/** The server refused the API key (HTTP 401 or 403). */
export const isKeyRefusal = (err: unknown): boolean => err instanceof McpToolError && (err.status === 401 || err.status === 403);

export type SyncOutcome = ({ ok: true } & ProvidedResult) | { ok: false; message: string; errorClass: SyncErrorClass };

/**
 * Synchronises the Provided Recipes of a Project's Template with the catalogue of its production MCP. Idempotent. A
 * Template that is not a Recipe Provider, or a Project whose Agent has no key yet, changes nothing.
 */
export const sync = internalAction({
  args: { projectId: v.string(), templateId: v.string() },
  handler: async (ctx, args): Promise<SyncOutcome> => {
    const template = await getTemplateRegistry(ctx).resolve(args.projectId, args.templateId);
    const missionType = template?.manifest.missionTypes?.find((t) => t.production)?.type;
    if (!template || template.manifest.recipeProvider !== true || !missionType) return { ok: false, message: "This Template is not a Recipe Provider", errorClass: "not_provider" };
    try {
      const endpoint = await endpointFor(ctx, { instanceId: args.projectId, templateId: args.templateId, missionType });
      let answer: unknown;
      try {
        answer = await call(endpoint, "list_recipes", {});
      } catch (err) {
        if (isKeyRefusal(err)) return { ok: false, message: "The production server refused the API key of this Agent: check it in the Agent settings", errorClass: "key_rejected" };
        const message = err instanceof Error ? err.message : "Unknown error";
        const errorClass = classifyMcpFailure(err);
        return { ok: false, message: errorClass === "transient" ? `The catalogue is temporarily unavailable: ${message}` : message, errorClass };
      }
      const catalogue = readCatalogue(answer);
      if (!catalogue) return { ok: false, message: "The production server gave a catalogue that cannot be read", errorClass: "unreadable" };

      const recipes = [];
      for (const entry of catalogue.recipes) {
        const verdict = await validate(endpoint, entry.technicalRecipe);
        if (!("ok" in verdict)) {
          recipes.push({ ...entry, technicalRecipe: verdict.recipe, schemaVersion: verdict.schemaVersion, verdict: { status: "accepted" as const } });
        } else if (verdict.kind === "rejected") {
          // The type is not allowed by the Project configuration (or the recipe is refused): available, but incompatible.
          recipes.push({ ...entry, schemaVersion: catalogue.schemaVersion, verdict: { status: "rejected" as const, issues: verdict.issues as Issue[] } });
        } else {
          const errorClass: SyncErrorClass = verdict.kind === "unavailable" ? "transient" : verdict.kind === "stale" ? "schema_version_mismatch" : "other";
          return { ok: false, message: verdict.message, errorClass };
        }
      }
      const applied = await ctx.runMutation(internal.provided_recipes.apply, {
        projectId: args.projectId, templateId: args.templateId, missionType, server: endpoint.server, recipes,
      });
      return { ok: true, ...applied };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : "Unknown error", errorClass: "other" };
    }
  },
});

/** What the dashboard's Refresh shows: counts of recipes on success; on failure the reason and the class of the MCP error. */
export type RefreshResult =
  | ({ ok: true } & ProvidedResult)
  | { ok: false; failed: true; reason: string; errorClass: SyncErrorClass };

/**
 * Refresh (ADR-093): the owner asks for the provisioning of one Agent (Project + Template) now. The same synchronisation as
 * install, update, activation and backfill, so a failed or partial answer changes nothing. Owner-only.
 */
export const refresh = action({
  args: { instanceId: v.string(), templateId: v.string() },
  handler: async (ctx, args): Promise<RefreshResult> => {
    await ctx.runQuery(internal.recipe_validation.authorize, { instanceId: args.instanceId });
    const outcome: SyncOutcome = await ctx.runAction(internal.provided_recipes_node.sync, { projectId: args.instanceId, templateId: args.templateId });
    return outcome.ok ? outcome : { ok: false, failed: true, reason: outcome.message, errorClass: outcome.errorClass };
  },
});
