"use client";

import Link from "next/link";
import { StatusBadge, type StatusTone } from "@/components/opengroow/status-badge";
import { WorkspaceMarkdown } from "@/src/components/workspace-markdown";
import { projectPagePath } from "@/src/lib/project-paths";

// What the Strategic Reviews concluded about a cycle (ADR-108, issue #429): the findings of the latest Review that
// evaluated it, with one assessment per decision, and the dates of the earlier evaluations, which are kept.

export type Verdict = "supported" | "contradicted" | "inconclusive" | "not_executed";
export type Assessment = { decisionId: string; verdict: Verdict; justification: string };
export type CycleEvaluation = {
  latest: { reviewId: string; createdAt: number; markdown: string; assessments: Assessment[] };
  earlier: Array<{ reviewId: string; createdAt: number }>;
};

const VERDICTS: Record<Verdict, { label: string; tone: StatusTone }> = {
  supported: { label: "Supported", tone: "active" },
  contradicted: { label: "Contradicted", tone: "error" },
  inconclusive: { label: "Inconclusive", tone: "neutral" },
  not_executed: { label: "Not executed", tone: "warning" },
};

const date = (at: number) => new Date(at).toLocaleDateString("en-US", { dateStyle: "medium" });

/** The verdict of one decision and the data it rests on. */
export function AssessmentLine({ assessment }: { assessment: Assessment }) {
  const { label, tone } = VERDICTS[assessment.verdict];
  return (
    <div data-assessment={assessment.verdict} className="grid gap-1 rounded-lg bg-muted/40 p-3">
      <StatusBadge tone={tone} label={label} className="w-fit" />
      <p className="m-0 text-sm break-words">{assessment.justification}</p>
    </div>
  );
}

export function EvaluationPanel({ instanceId, evaluation }: { instanceId: string; evaluation: CycleEvaluation | null }) {
  return (
    <section aria-label="Strategic evaluation" className="grid gap-2">
      <h3 className="m-0 text-sm font-semibold">Strategic evaluation</h3>
      {evaluation ? (
        <>
          <p className="m-0 text-xs text-muted-foreground">Findings of the Strategic Review of {date(evaluation.latest.createdAt)}, the latest to evaluate this cycle.</p>
          <WorkspaceMarkdown content={evaluation.latest.markdown} />
          {evaluation.earlier.length > 0 ? (
            <p data-earlier-evaluations className="m-0 text-xs text-muted-foreground">
              Earlier evaluations:{" "}
              {evaluation.earlier.map((entry, index) => (
                <span key={entry.reviewId}>
                  {index > 0 ? ", " : ""}
                  <Link href={projectPagePath(instanceId, "memory")} className="text-primary underline-offset-4 hover:underline">
                    {date(entry.createdAt)}
                  </Link>
                </span>
              ))}
            </p>
          ) : null}
        </>
      ) : (
        <p className="m-0 text-sm text-muted-foreground">This cycle has not been evaluated yet. A Strategic Review evaluates a cycle once its observations are mature.</p>
      )}
    </section>
  );
}
