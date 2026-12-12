import { singleLine } from "@opengroow/agent-templates";
import { decisionKindLabel, type StrategicDecisionKind } from "@opengroow/protocol/strategic-cycle";
import type { ReportCycle } from "../strategic_cycle_report_schema.js";

// The `strategic-cycle-report` context of a Strategic Review Run (ADR-108, PRD strategic-cycles §8, §11): the cycles
// the Review evaluates, the earlier evaluated ones it may compare to and the provisional ones, pinned when the Run
// started. Pure and bounded: decisions and counts, never plans, briefs or whole earlier findings.

export type StrategicCycleReportInfo = { asOf: number; cycles: readonly ReportCycle[]; dataState?: "no_cycle_data" | "no_mature_cycle"; timezone?: string };

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function observationLines(cycle: ReportCycle): string[] {
  const coverage = cycle.coverage
    ? `Measurement coverage: ${cycle.coverage.measured} of ${cycle.coverage.published} published contents have a mature observation.`
    : "Measurement coverage: none (no content was published: no performance data).";
  return [
    `${cycle.mature ? "Mature" : "Provisional: not every observation is final"}; ${cycle.cycleDurationDays}-day cycle, observation period ${cycle.observationDays} days. ${coverage}`,
    "",
    ...cycle.ages.map((a) => `- Day ${a.ageDays} (${a.kind}): ${a.observed} observed, ${a.pending} pending, ${a.missed} missed, ${a.unavailable} unavailable, ${a.unsupported} unsupported`),
    "",
  ];
}

function decisionLines(cycle: ReportCycle): string[] {
  const assessments = new Map((cycle.evaluation?.decisionAssessments ?? []).map((a) => [a.decisionId, a]));
  return cycle.decisions.flatMap((d) => {
    const f = d.funnel;
    const lines = [
      `#### ${d.ref} · ${decisionKindLabel(d.kind as StrategicDecisionKind)}${cycle.basis === "evaluated" && d.kind !== "drop" ? ` (decisionId \`${d.id}\`)` : ""}`,
      "",
      `- Statement: ${singleLine(clip(d.statement, 500))}`,
      `- Rationale: ${singleLine(clip(d.rationale, 1_000))}`,
    ];
    if (d.kind === "drop") lines.push("- A drop: nothing to assess.");
    else {
      lines.push(`- Execution: Planned ${f.planned}, Created ${f.created}, Published ${f.published}, Measured ${f.measured}${f.provisional ? ` (${f.provisional} more with a provisional day-7 observation only)` : ""}`);
      if (cycle.basis === "evaluated" && f.published === 0) lines.push("- Nothing of it was published: its verdict is `not_executed`.");
      if (cycle.basis === "evaluated" && f.published > 0 && f.measured === 0) lines.push("- No mature observation: it cannot be `supported` or `contradicted`.");
    }
    const earlier = assessments.get(d.id);
    if (earlier) lines.push(`- Earlier assessment: ${earlier.verdict}, ${singleLine(clip(earlier.justification, 400))}`);
    lines.push("");
    return lines;
  });
}

function cycleLines(cycle: ReportCycle): string[] {
  return [
    `### Cycle #${cycle.number} (cycleId \`${cycle.cycleId}\`, ${cycle.status})`,
    "",
    ...observationLines(cycle),
    ...(cycle.evaluation ? ["Its latest evaluation:", "", clip(cycle.evaluation.markdown, 1_500), ""] : []),
    ...decisionLines(cycle),
  ];
}

/** The Cycle Report section: what to evaluate, what to compare to and what is only provisional. */
export function renderStrategicCycleReport(info: StrategicCycleReportInfo): string {
  const of = (basis: ReportCycle["basis"]) => info.cycles.filter((c) => c.basis === basis);
  const evaluated = of("evaluated");
  const comparison = of("comparison");
  const provisional = of("provisional");
  const lines = [
    "# Cycle Report",
    "",
    `OpenGroow fixed this report when the Run started: ${new Date(info.asOf).toISOString()}. Every figure and every tool call of this Run is read as of that instant; a reading arriving during the Run is not part of it. For the figures behind a cycle, call \`get_analytics_summary\` or \`list_publications\` with its \`cycleId\`: they give its observations by age (day 7 is provisional, the Observation period is mature). There is no free period to choose.`,
    "",
    `Publication timing is part of strategy: \`publishedAt\` (epoch milliseconds) of each Publication, read in the Project's timezone, ${info.timezone ?? "UTC"}, says when it went out. When the measurements support it, keep in the memory which days and times work per channel, and what is worth testing; claim nothing they do not show.`,
    "",
    "## Cycles to evaluate",
    "",
  ];
  if (evaluated.length === 0) {
    if (info.dataState === "no_cycle_data") {
      lines.push("**No cycle data yet.** No Strategic Cycle has a Publication, so there is no performance data to learn from; a Publication outside a cycle is not part of this Review. Return `cycleFindings` as an empty list, and say in the report that there is nothing to conclude yet.", "");
    } else if (info.dataState === "no_mature_cycle") {
      lines.push("**No mature cycle yet.** Cycles have Publications but none is mature, so nothing can be concluded as established. Return `cycleFindings` as an empty list. The provisional day-7 observations below may be cited in the report, marked provisional, and must never be consolidated into the memory as durable knowledge before their cycle is mature.", "");
    } else lines.push("No cycle needs an evaluation: return `cycleFindings` as an empty list. The report and the memory are still yours to write.", "");
  }
  if (evaluated.length > 0)
    lines.push(
      "Each of these cycles is mature and its data changed since it was last evaluated (or it never was). Return one entry of `cycleFindings` for each, with an assessment of every decision that is not a drop.",
      "",
      ...evaluated.flatMap(cycleLines),
    );
  if (comparison.length > 0) {
    lines.push("## Earlier evaluated cycles", "", "Mature cycles of the same series (same cycle duration and Observation period), already evaluated: for comparison only, they are not evaluated again.", "", ...comparison.flatMap(cycleLines));
  }
  if (provisional.length > 0) {
    lines.push(
      "## Provisional cycles",
      "",
      "Recent cycles that are not mature: weak signals at most. You may cite them in `report`, marked provisional; never consolidate them into `consolidatedMemory` as durable knowledge before their cycle is mature, never give a `supported` or `contradicted` verdict on them, and never drop a content type because of them. They get no entry in `cycleFindings`.",
      "",
      ...provisional.flatMap(cycleLines),
    );
  }
  return lines.join("\n");
}
