import { z } from "zod";
import type { AgentTemplate, MissionTypeProduction } from "@opengroow/agent-templates";
import { publishableDraftSchema } from "../publishable.js";
import { decideBoundedRetry, isRetryDecision } from "@opengroow/reliability";
import { classifyMcpFailure, McpToolError } from "../mcp_errors.js";
import { fenceFor } from "./context_providers.js";
import { MAX_RETRYABLE_JOB_FAILURES } from "./external_job_polling.js";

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
 * The Recipe Schema version a Recipe Snapshot was validated against, or undefined when it has none. The version is an
 * opaque string (the MCP's contract): it is never parsed or compared, only copied.
 */
export function snapshotSchemaVersion(snapshot: { schemaVersion?: string | undefined }): string | undefined {
  return typeof snapshot.schemaVersion === "string" && snapshot.schemaVersion !== "" ? snapshot.schemaVersion : undefined;
}

/**
 * The Production Manifest: the snapshot's Technical Recipe exactly as stored, the Production Content the Agent wrote,
 * and the Recipe Schema version the recipe was written for. The version is an opaque string, copied verbatim. The version is never
 * defaulted: a snapshot without one is refused before this is called.
 */
export function assembleProductionManifest(
  snapshot: { technicalRecipe: Record<string, unknown>; schemaVersion: string },
  content: Record<string, unknown>,
): ProductionManifest {
  return { schemaVersion: snapshot.schemaVersion, recipe: snapshot.technicalRecipe, content };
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

/** Submissions of one stored Production Manifest a transient failure may take, the first included (ADR-033). */
export const MAX_PRODUCTION_SUBMIT_ATTEMPTS = 3;

/** What to do with a Run whose Production Manifest could not be submitted, by class of failure (ADR-092 section 5). */
export type ProductionFailureDecision =
  // Invalid content: the Agent writes again, with the MCP's issues, within the Mission's retry budget.
  | { type: "retryContent"; error: string; details: { issues: unknown[] } }
  // Transient: the same stored manifest is submitted at the next tick. The Agent does not run.
  | { type: "retrySubmit" }
  // Everything else, and any budget spent: the Run fails with an explicit code, the Agent never runs again.
  | { type: "fail"; code: string; message: string };

function describeFailure(err: unknown): string {
  const envelope = err instanceof McpToolError ? err.envelope : undefined;
  if (envelope?.message) return envelope.message;
  return err instanceof Error ? err.message : String(err);
}

/**
 * Classifies a failed submission. `submitAttempts` counts this failure; `retryableFailureCount` is the Mission's
 * content-retry counter (shared with the invalid-output budget, `MAX_RETRYABLE_JOB_FAILURES`).
 */
export function decideProductionFailure(
  err: unknown,
  state: { submitAttempts: number; retryableFailureCount: number },
): ProductionFailureDecision {
  const reason = describeFailure(err);
  switch (classifyMcpFailure(err)) {
    case "content_invalid": {
      const issues = err instanceof McpToolError ? (err.envelope?.issues ?? []) : [];
      const budget = decideBoundedRetry({ attempts: state.retryableFailureCount }, { maxAttempts: MAX_RETRYABLE_JOB_FAILURES });
      if (isRetryDecision(budget)) {
        const listed = issues.map(
          (issue) => `${issue.path ?? "content"}: ${issue.problem ?? "invalid"}${issue.expected ? ` (expected ${issue.expected})` : ""}`,
        );
        return {
          type: "retryContent",
          error: ["The Production Content was refused by the production service.", reason, ...listed].join("\n"),
          details: { issues },
        };
      }
      return {
        type: "fail",
        code: "production_content_invalid",
        message: `The Agent kept writing content the production service refused, and its retries ran out. Last problem: ${reason}`,
      };
    }
    case "transient": {
      const budget = decideBoundedRetry({ attempts: state.submitAttempts - 1 }, { maxAttempts: MAX_PRODUCTION_SUBMIT_ATTEMPTS });
      if (isRetryDecision(budget)) return { type: "retrySubmit" };
      return {
        type: "fail",
        code: "production_submit_failed",
        message: `The production service stayed unavailable after ${MAX_PRODUCTION_SUBMIT_ATTEMPTS} attempts. Retry the Mission later. Last problem: ${reason}`,
      };
    }
    case "recipe_invalid":
      return { type: "fail", code: "recipe_invalid", message: `The production service refused the recipe: ${reason}. Fix the recipe, then retry.` };
    case "schema_version_mismatch":
      return {
        type: "fail",
        code: "schema_version_mismatch",
        message: `The recipe was written for another version of the production service's schema: ${reason}. Update the recipe, then retry.`,
      };
    case "idempotency_conflict":
      return {
        type: "fail",
        code: "idempotency_conflict",
        message: `The production service already holds a different manifest under this Run's key: ${reason}. Retry the Mission to start a new Run.`,
      };
    default:
      return { type: "fail", code: "production_failed", message: `The production failed: ${reason}` };
  }
}
