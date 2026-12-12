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
  funnel: { planned: number; created: number; published: number };
  contents: { title: string; contentType: string; cycleDay: number; state: EarlierContentState }[];
  /** Contents left out of `contents` by the size bound. */
  moreContents: number;
};

export type EarlierPlanInfo = {
  cycleNumber: number;
  cycleStatus: string;
  decisions: EarlierDecisionInfo[];
  /** The optional note the user left when cancelling the cycle (issue #422). */
  cancelNote?: string;
};

/** The most contents listed per decision. */
export const CONTENTS_PER_DECISION = 8;

const STATE_LABELS: Record<EarlierContentState, string> = { published: "published", created: "created, not published", not_created: "not created", cancelled: "cancelled" };
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function decisionLines(d: EarlierDecisionInfo): string[] {
  const lines = [
    `### ${d.ref} · ${decisionKindLabel(d.kind)}`,
    "",
    `- Statement: ${singleLine(clip(d.statement, 500))}`,
    `- Rationale: ${singleLine(clip(d.rationale, 2_000))}`,
  ];
  if (d.follows.length > 0) lines.push(`- Follows: ${d.follows.map(singleLine).join(", ")}`);
  if (d.kind !== "drop") {
    lines.push(`- Execution so far: Planned ${d.funnel.planned}, Created ${d.funnel.created}, Published ${d.funnel.published}`);
    for (const c of d.contents) lines.push(`  - Day ${c.cycleDay} · ${singleLine(c.contentType)} · ${singleLine(clip(c.title, 200))} (${STATE_LABELS[c.state]})`);
    if (d.moreContents > 0) lines.push(`  - and ${d.moreContents} more`);
  }
  lines.push("");
  return lines;
}

/** The earlier decisions section: what the new plan must take a position on, and what is context only. */
export function renderEarlierDecisions(reference: EarlierPlanInfo | null, cancelled: EarlierPlanInfo | null): string[] {
  const lines = ["## Earlier decisions", ""];
  if (!reference) {
    lines.push("No earlier approved Content Plan: every decision of this plan is new.", "");
  } else {
    lines.push(
      `The reference plan is the approved plan of Cycle #${reference.cycleNumber} (${reference.cycleStatus}). Take a position on each of its decisions that is not a drop: at least one \`maintain\`, \`adapt\` or \`drop\` decision of your plan lists its reference in \`follows\`. One decision may follow several. A decision already dropped needs nothing more; new decisions are free.`,
      "",
      ...reference.decisions.flatMap(decisionLines),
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
