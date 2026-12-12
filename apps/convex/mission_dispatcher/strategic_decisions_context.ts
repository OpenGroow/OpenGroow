import { singleLine } from "@opengroow/agent-templates";
import { decisionKindLabel, type StrategicDecisionKind } from "@opengroow/protocol/strategic-cycle";

// The earlier Strategic decisions in the strategic-cycle-plan context (issue #419, PRD §11): the reference plan's
// decisions with their contents and execution so far, and a later cancelled plan as context only. Pure and bounded:
// never whole old plans (no briefs).

/** How a content of an earlier plan went: started as a Mission, published, or neither; cancelled ones are Unmet targets. */
export type EarlierContentState = "published" | "created" | "not_created" | "cancelled";

export type EarlierDecisionInfo = {
  /** `C4-d2`. */
  ref: string;
  kind: StrategicDecisionKind;
  statement: string;
  rationale: string;
  follows: string[];
  /** `measured` and `provisional` only for a plan whose performance is read (never a cancelled one). */
  funnel: { planned: number; created: number; published: number; measured?: number; provisional?: number };
  contents: { title: string; contentType: string; cycleDay: number; state: EarlierContentState }[];
  /** Contents left out of `contents` by the size bound. */
  moreContents: number;
};

/** How the Publications of a cycle were observed by age (ADR-108, PRD §7), as of the start of the Run. */
export type EarlierObservations = {
  observationDays: number;
  /** The cycle ended and every observation reached a terminal state. */
  mature: boolean;
  coverage: { measured: number; published: number } | null;
  ages: { kind: "provisional" | "mature"; ageDays: number; observed: number; pending: number; missed: number; unavailable: number; unsupported: number }[];
};

export type EarlierPlanInfo = {
  /** What the analytics tools take as `cycleId`. */
  cycleId: string;
  cycleNumber: number;
  cycleStatus: string;
  decisions: EarlierDecisionInfo[]; observations?: EarlierObservations;
  /** The optional note the user left when cancelling the cycle (issue #422). */
  cancelNote?: string;
};

/** An evaluated cycle: its decisions and what the latest Review that evaluated it concluded (ADR-108, issue #429). */
export type EvaluatedPlanInfo = EarlierPlanInfo & {
  evaluation: { markdown: string; assessments: { decisionId: string; verdict: string; justification: string }[] };
};

/** The most contents listed per decision. */
export const CONTENTS_PER_DECISION = 8;

const STATE_LABELS: Record<EarlierContentState, string> = { published: "published", created: "created, not published", not_created: "not created", cancelled: "cancelled" };
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function funnelText(f: EarlierDecisionInfo["funnel"]): string {
  const measured = f.measured === undefined ? "" : `, Measured ${f.measured}${f.provisional ? ` (${f.provisional} provisional: day 7 only, not mature)` : ""}`;
  return `Planned ${f.planned}, Created ${f.created}, Published ${f.published}${measured}`;
}

function observationLines(plan: EarlierPlanInfo): string[] {
  const o = plan.observations;
  if (!o) return [];
  const coverage = o.coverage ? `Measurement coverage: ${o.coverage.measured} of ${o.coverage.published} published contents have a mature observation.` : "Measurement coverage: none (no content was published: no performance data).";
  return [
    `Observations of Cycle #${plan.cycleNumber} (${o.mature ? "mature" : "provisional: not every observation is final"}, observation period ${o.observationDays} days). ${coverage}`,
    "",
    ...o.ages.map(
      (a) => `- Day ${a.ageDays} (${a.kind}): ${a.observed} observed, ${a.pending} pending, ${a.missed} missed, ${a.unavailable} unavailable, ${a.unsupported} unsupported`,
    ),
    `- The figures: \`get_analytics_summary\` or \`list_publications\` with cycleId \`${plan.cycleId}\`, as of your Run's start. Day 7 is a weak signal; a mature observation is the evidence.`,
    "",
  ];
}

function decisionLines(d: EarlierDecisionInfo): string[] {
  const lines = [
    `### ${d.ref} · ${decisionKindLabel(d.kind)}`,
    "",
    `- Statement: ${singleLine(clip(d.statement, 500))}`,
    `- Rationale: ${singleLine(clip(d.rationale, 2_000))}`,
  ];
  if (d.follows.length > 0) lines.push(`- Follows: ${d.follows.map(singleLine).join(", ")}`);
  if (d.kind !== "drop") {
    lines.push(`- Execution so far: ${funnelText(d.funnel)}`);
    for (const c of d.contents) lines.push(`  - Day ${c.cycleDay} · ${singleLine(c.contentType)} · ${singleLine(clip(c.title, 200))} (${STATE_LABELS[c.state]})`);
    if (d.moreContents > 0) lines.push(`  - and ${d.moreContents} more`);
  }
  lines.push("");
  return lines;
}

/** What the Reviews concluded about the latest evaluated cycles: findings, and a verdict per decision that is not a drop. */
export function renderEvaluatedCycles(evaluated: readonly EvaluatedPlanInfo[]): string[] {
  if (evaluated.length === 0) return [];
  return [
    "## Evaluated cycles",
    "",
    "What the Strategic Reviews concluded about the latest evaluated cycles, newest first: their findings and one assessment per decision that is not a drop. `supported` and `contradicted` rest on mature observations and say the data agrees or not with the decision, not that it caused the result; `inconclusive` means too little or mixed evidence; `not_executed` means the contents were not published, which says nothing about the strategy. Use them to decide what to maintain, adapt, explore or drop.",
    "",
    ...evaluated.flatMap((plan) => [
      `### Cycle #${plan.cycleNumber}`,
      "",
      clip(plan.evaluation.markdown, 2_000),
      "",
      ...plan.decisions
        .filter((d) => d.kind !== "drop")
        .flatMap((d) => {
          const assessment = plan.evaluation.assessments.find((a) => d.ref.endsWith(`-${a.decisionId}`));
          return [
            `- ${d.ref} · ${decisionKindLabel(d.kind)}: ${singleLine(clip(d.statement, 300))}`,
            ...(assessment ? [`  - Assessment: ${assessment.verdict}: ${singleLine(clip(assessment.justification, 500))}`] : []),
          ];
        }),
      "",
    ]),
  ];
}

/** The earlier decisions section: what the new plan must take a position on, and what is context only. */
export function renderEarlierDecisions(reference: EarlierPlanInfo | null, cancelled: EarlierPlanInfo | null, recent: readonly EarlierPlanInfo[] = []): string[] {
  const lines = ["## Earlier decisions", ""];
  if (!reference) {
    lines.push("No earlier approved Content Plan: every decision of this plan is new.", "");
  } else {
    lines.push(
      `The reference plan is the approved plan of Cycle #${reference.cycleNumber} (${reference.cycleStatus}). Take a position on each of its decisions that is not a drop: at least one \`maintain\`, \`adapt\` or \`drop\` decision of your plan lists its reference in \`follows\`. One decision may follow several. A decision already dropped needs nothing more; new decisions are free.`,
      "",
      ...observationLines(reference),
      ...reference.decisions.flatMap(decisionLines),
    );
  }
  if (recent.length > 0) {
    lines.push(
      "## Recent cycles",
      "",
      "The cycles before the reference plan, for context: their decisions are not asked a position, but what they show may inform yours. A cycle that is not mature is provisional.",
      "",
      ...recent.flatMap((plan) => [`**Cycle #${plan.cycleNumber} (${plan.cycleStatus})**`, "", ...observationLines(plan), ...plan.decisions.flatMap(decisionLines)]),
    );
  }
  if (cancelled) {
    lines.push(
      `## Cycle #${cancelled.cycleNumber} was cancelled`,
      "",
      "Its plan is context only: not a performance reference, and its decisions need no position. A decision may still follow them.",
      "",
      ...(cancelled.cancelNote ? [`The user left this note when cancelling it: ${singleLine(clip(cancelled.cancelNote, 2_000))}`, ""] : []),
      ...cancelled.decisions.flatMap(decisionLines),
    );
  }
  return lines;
}
