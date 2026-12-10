import type { Id } from "../_generated/dataModel.js";
import type { RunParent } from "../run_parent.js";

/** Snapshot consumed by the generic Mission/Job reconciliation loop. */
export type ReconcileRun = {
  _id: Id<"runs">;
  status: string;
  instanceId: string;
  templateId: string;
  parent: RunParent;
  sourceIngestion?: boolean;
  strategicReview?: boolean;
  contentPlanning?: boolean;
  recipeGeneration?: boolean;
  familySuggestion?: boolean;
  sourceEnrichment?: boolean;
  ownerId: string;
  missionType: string;
  missionPayload?: unknown;
  // The parent Mission's pinned Template version (#651); absent on Missions
  // created before pinning and on Job Runs.
  templateVersion?: string;
  dispatchedAt?: number;
};
