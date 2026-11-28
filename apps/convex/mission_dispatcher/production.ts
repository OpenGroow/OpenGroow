import { z } from "zod";
import type { AgentTemplate, MissionTypeProduction } from "@opengroow/agent-templates";
import { publishableDraftSchema } from "../publishable.js";
import { fenceFor } from "./context_providers.js";

// The Production Manifest pipeline (ADR-092). Pure parts: nothing here calls an MCP or reads the database.

/** What a Technical Recipe, as a Recipe Snapshot stores it, and the MCP's schema version make of a manifest. */
export type ProductionManifest = {
  schemaVersion: string;
  recipe: Record<string, unknown>;
  content: Record<string, unknown>;
};

/** The `production` declaration of a Mission type, or undefined when it has none (the former pipeline). */
export function productionDeclarationFor(
  manifest: AgentTemplate["manifest"] | undefined,
  missionType: string,
): MissionTypeProduction | undefined {
  return manifest?.missionTypes?.find((entry) => entry.type === missionType)?.production;
}

/**
 * The Production Manifest: the snapshot's Technical Recipe exactly as stored, the Production Content the Agent wrote,
 * and the Recipe Schema version the recipe was written for. The wire carries the version as text.
 */
export function assembleProductionManifest(
  snapshot: { technicalRecipe: Record<string, unknown>; schemaVersion?: number },
  content: Record<string, unknown>,
): ProductionManifest {
  return { schemaVersion: String(snapshot.schemaVersion ?? 1), recipe: snapshot.technicalRecipe, content };
}

/** The Production Agent's successful result file: the Production Content and the text part of the Publishable. */
export const productionResultSchema = z.object({
  status: z.literal("success"),
  summary: z.string().optional(),
  content: z.record(z.string(), z.unknown()),
  publishable: publishableDraftSchema.optional(),
});
export type ProductionResult = z.output<typeof productionResultSchema>;

/**
 * The `Content Schema` section of `context.md`: what the Agent writes, and the shape of its result file. It tells the
 * Agent nothing about how the production is run: OpenGroow submits it.
 */
export function renderContentSchemaSection(contentSchema: unknown): string {
  const schemaText = JSON.stringify(contentSchema, null, 2);
  const fence = fenceFor(schemaText);
  return [
    "# Content Schema",
    "",
    "Write the Production Content for this Mission: a JSON object valid against this JSON Schema. Do not call any production tool and do not build a manifest: OpenGroow assembles and submits it from your content.",
    "",
    fence + "json",
    schemaText,
    fence,
    "",
    'Write your RunResult as `{ "status": "success", "summary": "...", "content": <the Production Content>, "publishable": <the text part of the Publishable, when the Publishable section asks for one> }`, or `{ "status": "failed", ... }` when you cannot.',
    "",
  ].join("\n");
}
