import * as React from "react";
import { TraceList } from "@/src/components/trace/trace-list";
import { normalizeTrace } from "@/src/lib/trace/normalize-trace";
import { LogsStatePanel } from "@/src/components/workspace-logs-state-panel";
import type { SessionTranscriptTurn, TranscriptState } from "@/src/components/workspace-logs.types";
import { Card, CardContent } from "@/components/ui/card";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { runStatus as runStatusOf } from "@/components/opengroow/mission-status";

/** The selected Run's session transcript — what the Agent said and did. */
export function TranscriptPanel({
  transcript,
  title,
  runStatus,
}: {
  transcript: TranscriptState;
  title?: string;
  runStatus?: string;
}) {
  const { label, tone } = runStatus ? runStatusOf(runStatus) : { label: "Unknown", tone: "neutral" as const };
  return (
    <Card className="min-w-0 self-start overflow-hidden py-0">
      <CardContent className="grid min-w-0 gap-0 p-0">
        <div className="grid min-w-0 gap-3 p-4 sm:p-5">
          <div className="min-w-0 text-sm text-muted-foreground">{title ?? "Execution details"}</div>
          <div className="grid min-w-0 gap-2">
            <h2 className="m-0 text-lg font-semibold">Execution details</h2>
            {runStatus ? <StatusBadge tone={tone} label={label} size="default" className="w-fit" /> : null}
          </div>
        </div>
        <div className="grid min-w-0 gap-3 border-t border-border p-4 sm:p-5">
          <h3 className="m-0 text-sm font-medium">Transcript</h3>
          {transcript.status === "loading" ? (
            <LogsStatePanel title="Loading logs" description="Reading the selected Run's transcript." />
          ) : transcript.status === "error" ? (
            <LogsStatePanel title="Could not load logs" description={transcript.error} tone="error" />
          ) : !transcript.found ? (
            <LogsStatePanel
              title="No runs yet"
              description="This Agent hasn't run yet — logs will appear here after its first run."
            />
          ) : (
            <TranscriptView turns={transcript.turns} runId={transcript.runId} />
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/** The Run's activity as a list of Trace Events. */
function TranscriptView({ turns, runId }: { turns: SessionTranscriptTurn[]; runId: string | null }) {
  // The Run is read after the fact here, so an unanswered call is "unknown", never "running".
  const events = React.useMemo(
    () => normalizeTrace(turns, { id: runId ?? "run", status: "completed" }),
    [turns, runId],
  );
  if (events.length === 0) {
    return <LogsStatePanel title="No activity recorded" description="This run did not produce any recorded turns." />;
  }
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 self-start">
      <TraceList events={events} />
    </div>
  );
}
