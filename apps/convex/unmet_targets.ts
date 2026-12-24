import type { Doc } from "./_generated/dataModel";

// Unmet targets (ADR-108, PRD strategic-cycles §3, issue #421): a Planned Content of an approved plan never published
// within its cycle. Derived on read, never stored, never carried over. While the cycle runs, only what can no longer be
// published is Unmet (a stopped Mission, a content cancelled with its cycle); once the cycle has ended, every content
// whose Mission is not `done` is, with the step where it stopped. A Late publication (#423) is not decided here.

export type UnmetReason = "skipped" | "cancelled" | "stopped" | "not_produced" | "not_approved" | "not_published";
export type UnmetTarget = { reason: UnmetReason; message: string };

const MESSAGES: Record<UnmetReason, string> = {
  cancelled: "Cancelled with its cycle.",
  skipped: "Its Mission was skipped.",
  stopped: "Its Mission was stopped.",
  not_produced: "It was never produced.",
  not_approved: "Its deliverable was never approved.",
  not_published: "It was approved but not published within its cycle.",
};

/** Whether the execution period of a cycle is over at `now`, closed by the scheduler yet or not. */
export function cycleHasEnded(cycle: Pick<Doc<"strategicCycles">, "expectedEndAt">, now: number): boolean {
  return cycle.expectedEndAt !== undefined && now >= cycle.expectedEndAt;
}

const unmet = (reason: UnmetReason): UnmetTarget => ({ reason, message: MESSAGES[reason] });

/**
 * Why a Planned Content is an Unmet target, or undefined: the ONE rule behind the Content Plans page, the cycle funnel
 * and the cycle execution counts. `mission` is its current Mission, null when it has none (never started, or deleted).
 * With `now`, a cycle whose execution period is over counts as ended even before the scheduler closed it.
 */
export function unmetTargetOf(
  content: Pick<Doc<"plannedContents">, "status">,
  cycle: (Pick<Doc<"strategicCycles">, "status"> & { expectedEndAt?: number }) | null,
  mission: Pick<Doc<"missions">, "status"> | null,
  now?: number,
): UnmetTarget | undefined {
  if (content.status === "cancelled") return unmet("cancelled");
  if (content.status !== "approved") return undefined;
  if (mission?.status === "done") return undefined;
  if (mission?.status === "skipped") return unmet("skipped");
  if (mission?.status === "cancelled") return unmet(cycle?.status === "cancelled" ? "cancelled" : "stopped");
  const ended = cycle?.status === "closed" || cycle?.status === "cancelled" || (cycle !== null && now !== undefined && cycleHasEnded(cycle, now));
  if (!ended) return undefined;
  if (!mission) return unmet("not_produced");
  return unmet(mission.status === "approved" ? "not_published" : "not_approved");
}
