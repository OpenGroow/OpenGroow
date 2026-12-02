import { z } from "zod";
import type { AgentTemplate, MissionTypeProduction } from "@opengroow/agent-templates";
import { publishableDraftSchema } from "../publishable.js";
import { decideBoundedRetry, isRetryDecision } from "@opengroow/reliability";
import { classifyMcpFailure, McpToolError } from "../mcp_errors.js";
import { GENERIC_PRODUCTION_SCHEMA_VERSION, profileSchemaVersionOf } from "@opengroow/agent-templates/schema-version";

/** Previously installed Templates can still be resolved for historical Missions. */
export function productionVersionRefusal(manifest: AgentTemplate["manifest"]) {
  const version = profileSchemaVersionOf(manifest);
  if (version === GENERIC_PRODUCTION_SCHEMA_VERSION) return undefined;
  return {
    code: "production_version_unsupported",
    message: `Template schema version ${version} cannot execute production. Install a version ${GENERIC_PRODUCTION_SCHEMA_VERSION} Template and create a new Mission.`,
  };
}

/** Native production snapshots and persisted jobs always identify the schema they were validated against. */
export const MISSING_PRODUCTION_FINGERPRINT = {
  code: "production_version_unsupported",
  message: "This production has no native tool schema fingerprint. Validate the Recipe with the current Template and create a new Mission.",
};

/** The `production` declaration of a Mission type, or undefined when it has none. */
export function productionDeclarationFor(
  manifest: AgentTemplate["manifest"] | undefined,
  missionType: string,
): MissionTypeProduction | undefined {
  return manifest?.missionTypes?.find((entry) => entry.type === missionType)?.production;
}

/** Generated values by JSON Pointer, plus the optional text part of the Publishable. */
export const productionResultSchema = z.object({
  status: z.literal("success"),
  summary: z.string().optional(),
  content: z.record(z.string(), z.unknown()),
  publishable: publishableDraftSchema.optional(),
});

/** Submissions of one stored Production Manifest a transient failure may take, the first included (ADR-033). */
const MAX_PRODUCTION_SUBMIT_ATTEMPTS = 3;

/** What to do with a Run whose Production Manifest could not be submitted, by class of failure. */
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

/** Applies the bounded retry policy to transport and service failures. */
export function decideProductionFailure(
  err: unknown,
  state: { submitAttempts: number },
): ProductionFailureDecision {
  const reason = describeFailure(err);
  switch (classifyMcpFailure(err)) {
    case "transient": {
      const budget = decideBoundedRetry({ attempts: state.submitAttempts - 1 }, { maxAttempts: MAX_PRODUCTION_SUBMIT_ATTEMPTS });
      if (isRetryDecision(budget)) return { type: "retrySubmit" };
      return {
        type: "fail",
        code: "production_submit_failed",
        message: `The production service stayed unavailable after ${MAX_PRODUCTION_SUBMIT_ATTEMPTS} attempts. Retry the Mission later. Last problem: ${reason}`,
      };
    }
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

/** Jobs a Run may start, the first included. */
export const MAX_PRODUCTION_JOB_ATTEMPTS = 3;
/** The delay before a new attempt: the server's own hint, never more than this, never less than the floor. */
const MAX_PRODUCTION_RETRY_DELAY_MS = 5 * 60_000;
const MIN_PRODUCTION_RETRY_DELAY_MS = 5_000;

/** The idempotency key of attempt `n`: the Run id for the first, so a Run's first submission is unchanged. */
export function productionAttemptKey(runId: string, attempt: number): string {
  return attempt <= 1 ? runId : `${runId}:${attempt}`;
}

/** The delay before a new attempt for a server hint in seconds. */
export function boundedRetryDelayMs(seconds: number | undefined): number {
  const wanted = typeof seconds === "number" && Number.isFinite(seconds) ? seconds * 1000 : MIN_PRODUCTION_RETRY_DELAY_MS;
  return Math.min(MAX_PRODUCTION_RETRY_DELAY_MS, Math.max(MIN_PRODUCTION_RETRY_DELAY_MS, wanted));
}
