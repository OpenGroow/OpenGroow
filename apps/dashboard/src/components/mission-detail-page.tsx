"use client";

import { AgentWorking } from "@/src/components/agent-working";
import { useUrlTab } from "@/src/lib/use-url-tab";
import Link from "next/link";
import { use, useState } from "react";
import { useQuery, useMutation, useAction } from "convex/react";
import { useRouter } from "next/navigation";
import { api } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import { useProjectManifests } from "@/src/hooks/use-project-manifests";
import { AutoPublishToggle, supportsAutoPublish, type AutoPublishControl } from "./auto-publish-toggle";
import { extractConvexErrorMessage, refusalMessage } from "@/src/lib/convex-error";
import { useStopRun } from "@/src/hooks/use-stop-run";
import { ProductionManifestView } from "@/src/components/production-manifest-view";
import { missionRunHref } from "@/src/lib/instance-path";
import { blockedExternalResult } from "@/src/lib/mission-result";
import { BlockedNotice } from "@/src/components/blocked-notice";
import { Button } from "@/components/ui/button";
import { badgeVariants } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { missionStatus, runStatus } from "@/components/opengroow/mission-status";
import { Card } from "@/components/ui/card";
import { PublicationList } from "./publication-list";
import { MissionReviewContent } from "./mission-review-page";
import { MissionStrategy } from "./mission-strategy";
import { titleCase } from "@/src/lib/mission-type";
import { Bot, Calendar, Code, Ellipsis, FileText, Layers, ListTree, RefreshCw, RotateCcw, Trash2, type LucideIcon } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

type Props = {
  params: Promise<{ projectId: string; missionId: string }>;
};

export function MissionDetailPage({ params }: Props) {
  const { projectId, missionId } = use(params);
  return (
    <MissionDetailContent
      instanceId={decodeURIComponent(projectId)}
      missionId={decodeURIComponent(missionId)}
    />
  );
}

function resultFailureMessage(result: Doc<"runs">["result"]): string | undefined {
  if (result?.status !== "failed") return undefined;
  return result.summary || result.error.message;
}

function formatLocalTimestamp(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "runs", label: "Run History" },
] as const;

function MissionStatusBadge({ status }: { status: string }) {
  const { label, tone } = missionStatus(status);
  return <StatusBadge tone={tone} label={label} size="default" />;
}

/**
 * A "resumed" Run (ADR-026: Intermediate External Job) carries no RunResult —
 * `run.intermediateResult` is the raw `{ jobType, output }` (job resolved) or
 * `{ jobType, error, details }` (retryable failure) shape instead. Duck-typed
 * on purpose: the payload is Template-specific (`v.any()`), so this only
 * surfaces the common human-readable fields it might carry, generically
 * across every Template rather than assuming one job's shape.
 */
function intermediateResultSummary(intermediateResult: unknown): string | undefined {
  if (!intermediateResult || typeof intermediateResult !== "object") return undefined;
  const record = intermediateResult as Record<string, unknown>;
  if (typeof record.error === "string") return record.error;
  const output = record.output;
  if (output && typeof output === "object" && typeof (output as Record<string, unknown>).explanation === "string") {
    return (output as Record<string, unknown>).explanation as string;
  }
  return undefined;
}

/** One label / value line of the Mission details card, separated from the next by a rule. */
function DetailRow({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 border-b border-border pb-2 last:border-0 last:pb-0">
      <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
      <dt className="flex-1 text-muted-foreground">{label}</dt>
      <dd className="m-0 text-foreground">{children}</dd>
    </div>
  );
}

function RunRow({
  run,
  instanceId,
  missionLabel,
  missionNumber,
  hasWorkspace,
}: {
  run: Doc<"runs">;
  instanceId: string;
  /** The Mission type as a title (`Create Reel`). */
  missionLabel: string;
  missionNumber?: number;
  hasWorkspace: boolean;
}) {
  const summary = run.result?.summary ?? intermediateResultSummary(run.intermediateResult);
  const additionalDetails =
    run.result && "additionalDetails" in run.result
      ? run.result.additionalDetails
      : undefined;

  return (
    <div className="grid gap-3 rounded-2xl border border-border bg-card p-5" data-testid="run-row">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xl font-semibold text-foreground">
          {missionLabel}
          {missionNumber !== undefined && ` #${missionNumber}`}
        </span>
        <StatusBadge tone={runStatus(run.status).tone} label={runStatus(run.status).label} size="default" />
        {/* Every Run listed here is one of this Mission's, so `missionId` is
            always set; the check only narrows the optional/null field the `runs`
            table stores it in (a Run's other RunParent is a SourceJob). */}
        {hasWorkspace && run.missionId != null && (
          <>
            <Button
              variant="outline"
              size="sm"
              className="rounded-full"
              nativeButton={false}
              render={<Link href={missionRunHref(instanceId, run.missionId, run._id, "prompt")} />}
            >
              <Code />
              View prompt
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="rounded-full"
              nativeButton={false}
              render={<Link href={missionRunHref(instanceId, run.missionId, run._id, "logs")} />}
            >
              <FileText />
              View logs
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="rounded-full"
              nativeButton={false}
              render={<Link href={missionRunHref(instanceId, run.missionId, run._id, "trace")} />}
            >
              <ListTree />
              View trace
            </Button>
          </>
        )}
      </div>
      <div className="flex flex-wrap gap-x-8 gap-y-1 text-sm text-muted-foreground">
        <span className="flex items-center gap-2">
          <Calendar aria-hidden="true" className="size-4" />
          Started {formatLocalTimestamp(run.createdAt)}
        </span>
        {run.completedAt !== undefined && (
          <span className="flex items-center gap-2">
            <Calendar aria-hidden="true" className="size-4" />
            Completed {formatLocalTimestamp(run.completedAt)}
          </span>
        )}
      </div>
      {run.result?.status === "skipped" && (
        <span className="text-sm text-muted-foreground">Skipped by agent · {run.result.skipReason}</span>
      )}
      {summary && (
        <p className="m-0 text-base text-muted-foreground">{summary}</p>
      )}
      {run.errorMessage && !summary && (
        <p className="m-0 text-sm text-destructive">{run.errorMessage}</p>
      )}
      <ProductionManifestView production={run.production} />
      {additionalDetails !== undefined && (
        <details className="rounded-xl border border-border bg-muted px-3 py-2">
          <summary className="cursor-pointer text-xs font-semibold text-muted-foreground">
            Additional details
          </summary>
          <pre className="m-0 mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
            {JSON.stringify(additionalDetails, null, 2)}
          </pre>
        </details>
      )}
    </div>
  );
}

export function MissionDetailContent({
  instanceId,
  missionId,
}: {
  instanceId: string;
  missionId: string;
}) {
  const { manifests } = useProjectManifests(instanceId);
  const router = useRouter();
  const mission = useQuery(api.missions.get, { missionId: missionId as Id<"missions"> });
  const runs = useQuery(api.runs.listByMission, { missionId: missionId as Id<"missions"> });
  // Whether this Mission's own Template has a workspace — only then do the
  // Agent Logs/Prompt pages have something to show for each Run.
  const projectAgent = useQuery(
    api.project_agents.get,
    mission ? { instanceId: mission.instanceId, templateId: mission.templateId } : "skip",
  );
  const deleteMission = useMutation(api.missions.deleteMission);
  const skipMission = useMutation(api.missions.skipMission);
  const retryMission = useMutation(api.missions.retryMission);
  const setAutoPublish = useMutation(api.missions.setAutoPublish);
  const cancelMission = useAction(api.missions_node.cancelMission);
  const agentImages = useQuery(api.template_images.agentImages, { projectId: instanceId });
  const [isRetrying, setIsRetrying] = useState(false);
  const { stopping, stop } = useStopRun((id: Id<"missions">) => cancelMission({ missionId: id }), "Failed to stop mission");
  const [tab, setTab] = useUrlTab<"overview" | "runs">(["overview", "runs"], "overview");

  async function handleDelete(): Promise<void> {
    // A Mission of a Strategic Cycle is always refused: nothing to confirm, the refusal alone is shown.
    if (!mission?.strategicCycleId && !window.confirm("Permanently delete this mission and all its runs?")) return;
    try {
      await deleteMission({ missionId: missionId as Id<"missions"> });
      router.push(`/projects/${encodeURIComponent(instanceId)}/missions`);
    } catch (error: unknown) {
      window.alert(refusalMessage(error, "Failed to delete mission"));
    }
  }

  async function handleStop(): Promise<void> {
    const confirmed = window.confirm("Stop this mission? The running agent process will be killed.");
    if (!confirmed) return;
    await stop(missionId as Id<"missions">);
  }

  async function handleAutoPublishToggle(next: boolean): Promise<void> {
    try {
      await setAutoPublish({ missionId: missionId as Id<"missions">, autoPublish: next });
    } catch (error: unknown) {
      window.alert(extractConvexErrorMessage(error, "Failed to update auto-publish"));
    }
  }

  if (mission === null) {
    return (
      <div className="grid gap-8">
        <p className="text-sm text-muted-foreground">Mission not found.</p>
      </div>
    );
  }

  if (mission === undefined || runs === undefined) {
    return (
      <div className="grid gap-8">
        <p className="text-sm text-muted-foreground">Loading…</p>
      </div>
    );
  }

  const sortedRuns = [...runs].sort((a, b) => b.createdAt - a.createdAt);

  // Older Missions can retain an earlier dispatch error after a completed
  // retry. Prefer the latest attempt, including a failure reported by the Agent.
  const latest = sortedRuns[0];
  const latestFailure = latest?.status === "failed"
    ? latest.errorMessage
    : resultFailureMessage(latest?.result);
  const failureError = mission.status === "failed"
    ? latestFailure ?? mission.errorMessage ?? resultFailureMessage(mission.lastResult) ?? "Failed; no details recorded"
    : undefined;

  const showDelete = mission.status !== "doing";
  const showStop = mission.status === "doing";
  const skipped = mission.status === "skipped";
  const canSkip = !mission.cancelling && ["todo", "failed", "blocked", "to_validate", "approved", "cancelled"].includes(mission.status);
  const agentSkip = mission.lastResult?.status === "skipped" ? mission.lastResult : undefined;
  const stopped = mission.status === "cancelled";
  const redo = mission.status === "to_validate" || mission.status === "approved";
  const showRetry = mission.status === "failed" || mission.status === "blocked" || ((stopped || skipped || redo) && !mission.cycleCancelled);
  const latestRecipeVersion = showRetry ? mission.latestRecipeVersion : null;
  const blocked = blockedExternalResult(mission);
  const mostRecentRun = sortedRuns[0];

  const autoPublishAllowed = supportsAutoPublish(manifests, mission.templateId, mission.type);
  const autoPublishEditable = mission.status === "todo" || mission.status === "doing";

  async function handleRetry(latestRecipe = false): Promise<void> {
    if (!mostRecentRun) return;
    // Stop does not cancel an External Job already handed off (ADR-026).
    if (stopped && !window.confirm("Retry this stopped mission? An external job it had started was not cancelled and may run twice.")) return;
    if (redo && !window.confirm("Retry this mission? Its content is produced again from scratch and will need a new validation.")) return;
    setIsRetrying(true);
    try {
      await retryMission({
        missionId: missionId as Id<"missions">,
        sourceRunId: mostRecentRun._id,
        ...(latestRecipe ? { latestRecipe: true } : {}),
      });
    } catch (error: unknown) {
      window.alert(extractConvexErrorMessage(error, "Failed to retry mission"));
    } finally {
      setIsRetrying(false);
    }
  }

  const manifest = manifests.find((m) => m.id === mission.templateId);
  const missionTypeEntry = manifest?.missionTypes?.find((t) => t.type === mission.type);
  const typeLabel = missionTypeEntry?.label ?? mission.type;
  const agentName = manifest?.name ?? mission.templateId;
  const declaresPublish = Boolean(missionTypeEntry?.publish);
  const title = titleCase(mission.type);

  const autoPublish: AutoPublishControl | undefined = autoPublishAllowed
    ? {
        checked: mission.autoPublish === true,
        editable: autoPublishEditable,
        onChange: (next: boolean) => void handleAutoPublishToggle(next),
        hint: autoPublishEditable
          ? undefined
          : "This Mission's Run has finished — auto-publish can no longer be changed.",
      }
    : undefined;

  const working = mission.status === "doing";
  const notices =
    skipped || working || failureError !== undefined || blocked !== undefined ? (
      <>
        {skipped && (
          <div className="rounded-xl border border-border bg-muted/40 p-4 text-sm">
            <strong>{agentSkip ? "Skipped by agent" : "Skipped by user"}</strong>
            <p>{agentSkip ? agentSkip.summary : mission.manualSkips?.at(-1)?.reason}</p>
            {agentSkip && <small>{missionTypeEntry?.skipReasons?.find(r => r.code === agentSkip.skipReason)?.label ?? agentSkip.skipReason}</small>}
          </div>
        )}
        {working && (
          <AgentWorking
            name={agentName}
            category={manifest?.category}
            image={agentImages?.[mission.templateId]}
            since={mostRecentRun && mostRecentRun.completedAt === undefined ? mostRecentRun.createdAt : undefined}
          />
        )}

        {/* What happened — only for failed missions */}
        {failureError !== undefined && (
          <section className="grid gap-3 rounded-xl border border-destructive/30 bg-destructive/10 p-6">
            <h2 className="m-0 text-sm font-semibold text-destructive">
              What happened
            </h2>
            <p className="m-0 text-sm [overflow-wrap:anywhere] text-destructive">{failureError}</p>
          </section>
        )}

        {/* Blocked — a Template-declared human-action blocker (issue #323). */}
        {blocked !== undefined && (
          <BlockedNotice>
            {blocked.message}{" "}
            {blocked.resolution?.kind === "link" && (
              <a href={blocked.resolution.url} target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-2">
                Open resolution link
              </a>
            )}
            {blocked.resolution?.kind === "execution_device" && (
              <span className="font-semibold">Resolve on the execution device.</span>
            )}
          </BlockedNotice>
        )}
      </>
    ) : undefined;

  const detailsCard = (
    <Card className="grid gap-4 p-6" data-testid="mission-details">
      <h2 className="m-0 flex items-center gap-2 text-lg font-semibold text-foreground">
        <Layers aria-hidden="true" className="size-5 text-muted-foreground" />
        Mission details
      </h2>
      {(mission.name ?? mission.summary) ? (
        <div className="grid gap-1">
          {mission.name && <p className="m-0 text-sm font-semibold text-foreground">{mission.name}</p>}
          {mission.summary && <p className="m-0 text-sm text-muted-foreground">{mission.summary}</p>}
        </div>
      ) : null}
      <dl className="m-0 grid gap-2 text-sm">
        <DetailRow icon={Layers} label="Type">{typeLabel}</DetailRow>
        <DetailRow icon={Bot} label="Agent">{agentName}</DetailRow>
        {mission.sourceObservationId !== undefined && (
          <DetailRow icon={Layers} label="Source">
            <Link
              href={`/projects/${encodeURIComponent(instanceId)}/sources/${encodeURIComponent(mission.sourceObservationId)}`}
              className={cn(badgeVariants({ variant: "default" }), "hover:bg-primary/25")}
              data-testid="from-observation-badge"
            >
              From Source
            </Link>
          </DetailRow>
        )}
        <DetailRow icon={Calendar} label="Created">{formatLocalTimestamp(mission.createdAt)}</DetailRow>
        <DetailRow icon={RefreshCw} label="Updated">{formatLocalTimestamp(mission.updatedAt)}</DetailRow>
      </dl>
      <MissionStrategy instanceId={instanceId} missionId={missionId} inCycle={mission.strategicCycleId !== undefined} />
      {/* Without a Publishing card (no `publish` declared), Auto-publish stays here. */}
      {autoPublish && !declaresPublish && (
        <AutoPublishToggle
          checked={autoPublish.checked}
          disabled={!autoPublish.editable}
          hint={autoPublish.hint}
          onChange={autoPublish.onChange}
        />
      )}
    </Card>
  );

  return (
    <div className="grid min-w-0 gap-6">
      <header className="grid gap-4">
        <Link
          href={`/projects/${encodeURIComponent(instanceId)}/missions`}
          className="text-xs font-semibold text-muted-foreground hover:text-primary"
        >
          ← Missions
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="grid gap-1">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="m-0 text-3xl font-bold tracking-tight break-words text-foreground sm:text-4xl">
                {title}
              </h1>
              <MissionStatusBadge status={mission.status} />
            </div>
            <p className="m-0 text-base text-muted-foreground">
              {agentName}
              {mission.number !== undefined ? ` · #${mission.number}` : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {showRetry && (
              <Button
                variant="outline"
                size="sm"
                type="button"
                aria-label="Retry mission"
                disabled={isRetrying}
                onClick={() => void handleRetry()}
              >
                {isRetrying ? "Retrying…" : "Retry"}
              </Button>
            )}
            {showStop && (
              <Button
                variant="destructive"
                size="sm"
                type="button"
                aria-label="Stop mission"
                data-stop-mission={missionId}
                disabled={stopping !== null}
                onClick={() => void handleStop()}
              >
                {stopping !== null ? "Stopping…" : "Stop"}
              </Button>
            )}
            {/* The "more actions" menu. */}
            {showDelete && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={<Button variant="outline" size="icon-sm" aria-label="More actions" data-action="more" />}
                >
                  <Ellipsis />
                </DropdownMenuTrigger>
                <DropdownMenuContent className="w-auto">
                  {canSkip && (
                    <DropdownMenuItem onClick={async () => {
                      const reason = window.prompt("Skip this mission? Add an optional reason.");
                      if (reason === null) return;
                      try {
                        await skipMission({ missionId: mission._id, reason });
                      } catch (error) {
                        window.alert(extractConvexErrorMessage(error, "Failed to skip mission"));
                      }
                    }}>Skip mission</DropdownMenuItem>
                  )}
                  {latestRecipeVersion ? (
                    <DropdownMenuItem disabled={isRetrying} onClick={() => void handleRetry(true)}>
                      <RotateCcw />
                      Retry with latest Recipe
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem
                    className="text-status-error"
                    data-delete-mission={missionId}
                    onClick={() => void handleDelete()}
                  >
                    <Trash2 />
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
        <div role="tablist" aria-label="Mission" className="flex gap-6 border-b border-border">
          {TABS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              data-testid={`mission-tab-${key}`}
              onClick={() => setTab(key)}
              className={cn(
                "-mb-px border-b-2 px-1 pb-3 text-base font-semibold transition-colors",
                tab === key
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      {/* Both panels stay mounted (the inactive one hidden): switching tabs must not reload the review. */}
      <div hidden={tab !== "overview"} className="grid min-w-0 gap-6">


          {!declaresPublish && <PublicationList missionId={missionId} title="Publications" />}

          <MissionReviewContent
            instanceId={instanceId}
            missionId={missionId}
            aside={detailsCard}
            notices={notices}
            autoPublish={declaresPublish ? autoPublish : undefined}
          />
      </div>
      <section hidden={tab !== "runs"} className="grid gap-4" aria-label="Run History">
        {mission.manualSkips?.slice().reverse().map(({ at, reason }) => (
          <p key={at} className="text-sm text-muted-foreground">Skipped by user · {formatLocalTimestamp(at)} {reason}</p>
        ))}
          {sortedRuns.length === 0 ? (
            <p className="text-sm text-muted-foreground">No runs yet</p>
          ) : (
            <div className="grid gap-3">
              {sortedRuns.map((run) => (
                <RunRow
                  key={run._id}
                  run={run}
                  instanceId={instanceId}
                  missionLabel={titleCase(mission.type)}
                  missionNumber={mission.number}
                  hasWorkspace={projectAgent?.workspaceKey !== undefined}
                />
              ))}
            </div>
          )}
      </section>
    </div>
  );
}
