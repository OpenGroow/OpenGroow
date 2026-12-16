import { singleLine } from "@opengroow/agent-templates";
import { decisionKindLabel, type StrategicDecisionKind } from "@opengroow/protocol/strategic-cycle";
import { fenceFor } from "./context_providers.js";

// The Strategic context of a cycle Mission (ADR-108, issue #420, PRD strategic-cycles §11): core-rendered for the
// production Agent beside the Production Recipe and the Mission Brief. Only the decision the content carries out and
// the content's own rationale: never the whole plan, other decisions or cycle history.

export type StrategicContextInfo = {
  cycleNumber: number;
  decision: { ref: string; kind: StrategicDecisionKind; statement: string; rationale: string };
  contentRationale: string;
} | null;

const fenced = (text: string) => {
  const fence = fenceFor(text);
  return [fence, text, fence];
};

/** The `Strategic context` section, or `null` for a Mission started outside a Strategic Cycle. */
export function renderStrategicContextSection(info: StrategicContextInfo): string | null {
  if (!info) return null;
  const { cycleNumber, decision } = info;
  return [
    "# Strategic context",
    "",
    `This Mission produces a content planned for Strategic Cycle #${cycleNumber}. This section says why it exists; the Mission Brief says what to produce.`,
    "",
    `## Decision ${decision.ref} · ${decisionKindLabel(decision.kind)}`,
    "",
    `Statement: ${singleLine(decision.statement)}`,
    "",
    "Rationale:",
    "",
    ...fenced(decision.rationale),
    "",
    "## Why this content",
    "",
    ...fenced(info.contentRationale),
    "",
  ].join("\n");
}
