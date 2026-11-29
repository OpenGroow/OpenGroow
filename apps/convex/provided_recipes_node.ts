"use node";

import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import { internalAction } from "./_generated/server.js";
import { call, endpointFor, validate, type Issue } from "./recipe_validation_node.js";
import { classifyMcpFailure } from "./mcp_errors.js";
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

export type SyncOutcome = { ok: true; created: number; versionsAdded: number } | { ok: false; message: string };

/**
 * Synchronises the Provided Recipes of a Project's Template with the catalogue of its production MCP. Idempotent. A
 * Template that is not a Recipe Provider, or a Project whose Agent has no key yet, changes nothing.
 */
export const sync = internalAction({
  args: { projectId: v.string(), templateId: v.string() },
  handler: async (ctx, args): Promise<SyncOutcome> => {
    const template = await getTemplateRegistry(ctx).resolve(args.projectId, args.templateId);
    const missionType = template?.manifest.missionTypes?.find((t) => t.production)?.type;
    if (!template || template.manifest.recipeProvider !== true || !missionType) return { ok: false, message: "This Template is not a Recipe Provider" };
    try {
      const endpoint = await endpointFor(ctx, { instanceId: args.projectId, templateId: args.templateId, missionType });
      let answer: unknown;
      try {
        answer = await call(endpoint, "list_recipes", {});
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unknown error";
        return { ok: false, message: classifyMcpFailure(err) === "transient" ? `The catalogue is temporarily unavailable: ${message}` : message };
      }
      const catalogue = readCatalogue(answer);
      if (!catalogue) return { ok: false, message: "The production server gave a catalogue that cannot be read" };

      const recipes = [];
      for (const entry of catalogue.recipes) {
        const verdict = await validate(endpoint, entry.technicalRecipe);
        if (!("ok" in verdict)) {
          recipes.push({ ...entry, technicalRecipe: verdict.recipe, schemaVersion: verdict.schemaVersion, verdict: { status: "accepted" as const } });
        } else if (verdict.kind === "rejected") {
          // The type is not allowed by the Project configuration (or the recipe is refused): available, but incompatible.
          recipes.push({ ...entry, schemaVersion: catalogue.schemaVersion, verdict: { status: "rejected" as const, issues: verdict.issues as Issue[] } });
        } else {
          return { ok: false, message: verdict.message };
        }
      }
      const applied = await ctx.runMutation(internal.provided_recipes.apply, {
        projectId: args.projectId, templateId: args.templateId, missionType, server: endpoint.server, recipes,
      });
      return { ok: true, ...applied };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : "Unknown error" };
    }
  },
});
