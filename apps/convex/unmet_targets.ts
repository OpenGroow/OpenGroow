import type { Doc } from "./_generated/dataModel.js";

// Unmet targets (ADR-108, PRD strategic-cycles §3, issue #421): a Planned Content of an approved plan never published
// within its cycle. Derived on read, never stored, never carried over. While the cycle runs, only what can no longer be
// published is Unmet (a stopped Mission, a content cancelled with its cycle); once the cycle has ended, every content
// whose Mission is not `done` is, with the step where it stopped. A Late publication (#423) is not decided here.

export type UnmetReason = "cancelled" | "stopped" | "not_produced" | "not_approved" | "not_published";
export type UnmetTarget = { reason: UnmetReason; message: string };

const MESSAGES: Record<UnmetReason, string> = {
  cancelled: "Cancelled with its cycle.",
  stopped: "Its Mission was stopped.",
  not_produced: "It was never produced.",
  not_approved: "Its deliverable was never approved.",
  not_published: "It was approved but not published within its cycle.",
};

const unmet = (reason: UnmetReason): UnmetTarget => ({ reason, message: MESSAGES[reason] });

/**
 * Why a Planned Content is an Unmet target, or undefined. `mission` is its current Mission, null when it has none
 * (never started, or deleted).
 */
export function unmetTargetOf(
  content: Pick<Doc<"plannedContents">, "status">,
  cycle: Pick<Doc<"strategicCycles">, "status"> | null,
  mission: Pick<Doc<"missions">, "status"> | null,
): UnmetTarget | undefined {
  if (content.status === "cancelled") return unmet("cancelled");
  if (content.status !== "approved") return undefined;
  if (mission?.status === "done") return undefined;
  if (mission?.status === "cancelled") return unmet(cycle?.status === "cancelled" ? "cancelled" : "stopped");
  const ended = cycle?.status === "closed" || cycle?.status === "cancelled";
  if (!ended) return undefined;
  if (!mission) return unmet("not_produced");
  return unmet(mission.status === "approved" ? "not_published" : "not_approved");
}
