"use client";

import { useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import { use } from "react";
import { useAction, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { InstanceRecord } from "@/src/components/instance-workspace.types";
import { useAuthenticatedInstances } from "@/src/hooks/use-authenticated-instances";
import { Button } from "@/components/ui/button";
import { JobList, MissionList, STANDALONE_KIND_LABELS, StandaloneList } from "@/src/components/workspace-logs-lists";
import { LogsStatePanel } from "@/src/components/workspace-logs-state-panel";
import { TranscriptPanel } from "@/src/components/workspace-logs-transcript";
import type { StandaloneGroup, TranscriptState } from "@/src/components/workspace-logs.types";
import { useStopRun } from "@/src/hooks/use-stop-run";

type WorkspaceLogsPageProps = {
  params: Promise<{ projectId: string; workspaceKey: string }>;
  /** Set when rendered as an Agent page's Logs tab, whose tabs replace the back button. */
  agentTemplateId?: string;
};

export function WorkspaceLogsPage({ params, agentTemplateId }: WorkspaceLogsPageProps) {
  const { projectId, workspaceKey } = use(params);
  const decodedProjectId = decodeURIComponent(projectId);
  const decodedWorkspaceKey = decodeURIComponent(workspaceKey);
  const router = useRouter();
  const instances = useAuthenticatedInstances<InstanceRecord>();
  const instance = instances?.find(
    (entry) => entry.openclawId === decodedProjectId || entry.jobId === decodedProjectId,
  );
  const runtimeInstanceId = instance?.openclawId?.trim() ?? "";

  const missions = useQuery(
    api.workspace_logs.listMissionsForWorkspace,
    runtimeInstanceId ? { instanceId: runtimeInstanceId, workspaceKey: decodedWorkspaceKey } : "skip",
  );

  const jobs = useQuery(
    api.workspace_logs.listJobsForWorkspace,
    runtimeInstanceId ? { instanceId: runtimeInstanceId, workspaceKey: decodedWorkspaceKey } : "skip",
  );

  const standalone = useQuery(
    api.workspace_logs.listStandaloneRunsForWorkspace,
    runtimeInstanceId ? { instanceId: runtimeInstanceId, workspaceKey: decodedWorkspaceKey } : "skip",
  );
  const requestedRunId = useSearchParams().get("runId") as Id<"runs"> | null;

  const getWorkspaceRunTranscript = useAction(api.workspace_logs_node.getWorkspaceRunTranscript);
  const cancelJobRun = useAction(api.jobs_node.cancelRun);
  const cancelMissionRun = useAction(api.missions_node.cancelMission);

  const [transcript, setTranscript] = React.useState<TranscriptState>({ status: "loading" });
  const { stopping: stoppingJobId, stop: stopJobRun } = useStopRun((jobId: Id<"jobs">) => cancelJobRun({ jobId }));
  const { stopping: stoppingMissionId, stop: stopMissionRun } = useStopRun((missionId: Id<"missions">) => cancelMissionRun({ missionId }));
  const [expandedMissionId, setExpandedMissionId] = React.useState<Id<"missions"> | null>(null);
  const [expandedJobId, setExpandedJobId] = React.useState<Id<"jobs"> | null>(null);
  const [runListTab, setRunListTab] = React.useState<RunListTab>("missions");
  const initialRunListTabChosen = React.useRef(false);
  const initialJobExpanded = React.useRef(false);
  const [selectedRunId, setSelectedRunId] = React.useState<Id<"runs"> | null>(null);
  const selectedRun = useQuery(api.runs.getStatus, selectedRunId ? { runId: selectedRunId } : "skip");
  const selectedJobId = selectedRun?.jobId;
  const selectedJob = selectedJobId ? jobs?.find((job) => job._id === selectedJobId) : undefined;
  const selectedStandalone = selectedRunId ? standalone?.find((group) => group.attempts.some((attempt) => attempt._id === selectedRunId)) : undefined;
  // Guards against out-of-order responses: only the most recently started
  // fetch is allowed to apply its result, so clicking through Runs quickly
  // can't have an older fetch overwrite a newer one on completion.
  const latestRequestId = React.useRef(0);

  const loadTranscript = React.useCallback(
    async (runId: Id<"runs">) => {
      if (!runtimeInstanceId) return;
      setSelectedRunId(runId);
      const requestId = ++latestRequestId.current;
      setTranscript({ status: "loading" });
      try {
        const result = await getWorkspaceRunTranscript({
          instanceId: runtimeInstanceId,
          workspaceKey: decodedWorkspaceKey,
          runId,
        });
        if (requestId !== latestRequestId.current) return;
        setTranscript({
          status: "data",
          found: result.found,
          turns: result.turns,
          runId: result.runId ?? null,
        });
        if (result.parent?.kind === "mission") {
          setExpandedMissionId(result.parent.missionId);
          setRunListTab("missions");
        } else if (result.parent?.kind === "job") {
          setExpandedJobId(result.parent.jobId);
          setRunListTab("jobs");
        } else if (result.parent?.kind === "standalone") {
          setRunListTab("standalone");
        }
      } catch (err) {
        if (requestId !== latestRequestId.current) return;
        setTranscript({
          status: "error",
          error: err instanceof Error ? err.message : "Failed to load logs",
        });
      }
    },
    // getWorkspaceRunTranscript is intentionally omitted: useAction returns a
    // stable ref across renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runtimeInstanceId, decodedWorkspaceKey],
  );

  // A link to one Run (`?runId=`, e.g. a generation's Activity) opens it, on its tab.
  const openedRequestedRun = React.useRef(false);
  React.useEffect(() => {
    if (openedRequestedRun.current || !requestedRunId || !runtimeInstanceId) return;
    openedRequestedRun.current = true;
    initialRunListTabChosen.current = true;
    void loadTranscript(requestedRunId);
  }, [requestedRunId, runtimeInstanceId, loadTranscript]);

  React.useEffect(() => {
    if (initialRunListTabChosen.current || missions === undefined || jobs === undefined || standalone === undefined) return;
    if (missions.length === 0) {
      if (jobs.length > 0) setRunListTab("jobs");
      else if (standalone.length > 0) setRunListTab("standalone");
    }
    initialRunListTabChosen.current = true;
  }, [jobs, missions, standalone]);

  const standaloneTab = standalone?.length ? standaloneTabLabel(standalone) : null;

  React.useEffect(() => {
    if (initialJobExpanded.current || !jobs?.length) return;
    setExpandedJobId(jobs[0]._id);
    initialJobExpanded.current = true;
  }, [jobs]);

  if (!instances) {
    return null;
  }

  return (
    <section className="grid min-w-0 gap-8">
      {!agentTemplateId ? (
        <div className="flex justify-end">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              router.push(
                `/projects/${encodeURIComponent(decodedProjectId)}/settings/workspaces/${encodeURIComponent(decodedWorkspaceKey)}`,
              );
            }}
          >
            Back to Workspace
          </Button>
        </div>
      ) : null}

      {!runtimeInstanceId ? (
        <LogsStatePanel
          title="Logs unavailable"
          description="This project isn't connected yet, so no logs can be shown."
        />
      ) : (
        <div className={`grid min-w-0 gap-6 ${selectedRunId ? "lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]" : "lg:grid-cols-[minmax(0,22rem)]"}`}>
          <div className="min-w-0 self-start overflow-hidden rounded-xl border border-border bg-card">
            <div role="tablist" aria-label="Run history" className="flex min-w-0 gap-x-8 border-b border-border px-4 pt-3">
              {([
                { id: "missions", label: "Missions" },
                { id: "jobs", label: "Jobs" },
                ...(standaloneTab ? [{ id: "standalone", label: standaloneTab }] : []),
              ] as { id: RunListTab; label: string }[]).map(({ id, label }) => (
                <Button
                  key={id}
                  type="button"
                  role="tab"
                  id={`run-history-tab-${id}`}
                  variant="ghost"
                  size="sm"
                  className={`relative -mb-px rounded-none border-b-2 px-0.5 pt-1 pb-3 text-base font-medium transition-colors hover:bg-transparent focus-visible:border-b-primary focus-visible:text-primary focus-visible:ring-0 ${
                    runListTab === id
                      ? "border-b-primary text-primary"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
                  aria-selected={runListTab === id}
                  aria-controls="run-history-list"
                  onClick={() => setRunListTab(id)}
                >
                  {label}
                </Button>
              ))}
            </div>
            <div
              id="run-history-list"
              role="tabpanel"
              aria-labelledby={`run-history-tab-${runListTab}`}
              tabIndex={0}
              className="grid min-w-0 gap-3 p-3"
            >
              {runListTab === "missions" ? (
                <MissionList
                  missions={missions}
                  expandedMissionId={expandedMissionId}
                  selectedRunId={selectedRunId}
                  onToggleMission={(missionId) =>
                    setExpandedMissionId((current) => (current === missionId ? null : missionId))
                  }
                  onSelectRun={(runId) => void loadTranscript(runId)}
                  onStopMissionRun={(missionId) => void stopMissionRun(missionId)}
                  stoppingMissionId={stoppingMissionId}
                />
              ) : runListTab === "standalone" ? (
                <StandaloneList groups={standalone} selectedRunId={selectedRunId} onSelectRun={(runId) => void loadTranscript(runId)} />
              ) : (
                <JobList
                  jobs={jobs}
                  expandedJobId={expandedJobId}
                  selectedRunId={selectedRunId}
                  onToggleJob={(jobId) => setExpandedJobId((current) => (current === jobId ? null : jobId))}
                  onSelectRun={(runId) => void loadTranscript(runId)}
                  onStopJobRun={(jobId) => void stopJobRun(jobId)}
                  stoppingJobId={stoppingJobId}
                />
              )}
            </div>
          </div>
          {selectedRunId ? (
            <TranscriptPanel
              transcript={transcript}
              runStatus={selectedRun?.status}
              title={
                selectedJobId
                  ? selectedJob?.label
                  : selectedStandalone
                    ? selectedStandalone.detail ?? STANDALONE_KIND_LABELS[selectedStandalone.kind]
                  : selectedRun?.missionId
                    ? missions?.find((mission) => mission._id === selectedRun.missionId)?.name ?? "Mission"
                    : undefined
              }
            />
          ) : null}
        </div>
      )}
    </section>
  );
}

type RunListTab = "missions" | "jobs" | "standalone";

/** The tab of the Agent's Standalone Runs, named after what they are: Recipe Generations or Family Suggestions. */
function standaloneTabLabel(groups: StandaloneGroup[]): string {
  if (groups.every((group) => group.kind === "generation")) return "Generations";
  if (groups.every((group) => group.kind === "suggestion")) return "Suggestions";
  return "Other runs";
}
