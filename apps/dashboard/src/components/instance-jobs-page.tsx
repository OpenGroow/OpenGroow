"use client";

import Image from "next/image";
import Link from "next/link";
import { use, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import type { JobLifecycle } from "@opengroow/agent-templates";
import { Button } from "@/components/ui/button";
import { extractConvexErrorMessage, refusalMessage } from "@/src/lib/convex-error";
import { useStopRun } from "@/src/hooks/use-stop-run";
import { runLogsHref, runTraceHref } from "@/src/lib/instance-path";
import { formatCadence } from "@/src/components/instance-schedules-page";
import { RecurrenceForm } from "@/src/components/recurrence-form";
import { UnavailableFormats } from "./unavailable-formats";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { analysisDaysOf, isValidAnalysisDays, MAX_ANALYSIS_DAYS, MIN_ANALYSIS_DAYS } from "@opengroow/protocol/strategic-review-period";
import {
  MAX_PLANNING_DAYS,
  MIN_PLANNING_DAYS,
  planningDaysOf,
  productionTargetsOf,
  validateContentPlanningConfig,
  type ProductionTarget,
} from "@opengroow/protocol/content-planning-config";
import { NativeSelect } from "@/components/ui/native-select";
import { PageHeader } from "@/components/opengroow/page-header";
import { StatusBadge, type StatusTone } from "@/components/opengroow/status-badge";
import { StatTile } from "@/components/opengroow/stat-tile";
import { FilterChips, SearchField } from "@/components/opengroow/filter-bar";
import { Card } from "@/components/ui/card";
import { PlatformLogo, platformName } from "@/src/components/platform-logo";
import { accountLabel } from "@/src/components/publish-channel-picker";
import { useProjectChannels } from "@/src/hooks/use-project-channels";
import { contentTypeStyle } from "@/src/components/content-type-style";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLinkItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  CalendarDays,
  CircleCheck,
  CircleX,
  Layers,
  Clock,
  Activity,
  Ellipsis,
  Pause,
  Play,
  ScrollText,
  TimerReset,
  Workflow,
  RotateCw,
  Square,
} from "lucide-react";
import { JOB_IMAGES } from "@/src/components/job-images";
import { LOOP_PHASE_LABELS } from "@opengroow/protocol/marketing-loop";
import { runNowRefusal } from "@/src/lib/job-run-now";

type Props = {
  params: Promise<{ instanceId: string }>;
};

export function InstanceJobsPage({ params }: Props) {
  const { instanceId } = use(params);
  return <InstanceJobsContent instanceId={decodeURIComponent(instanceId)} />;
}

// `_id` stays a plain string-compatible id so fixtures stay lightweight.
type JobRow = Pick<
  Doc<"jobs">,
  "type" | "state" | "unit" | "dayOfWeek" | "dayOfMonth" | "hour" | "minute" | "timezone" | "nextRunAt" | "createdAt" | "lastRunAt" | "lastOutcome" | "lastError"
> & {
  _id: string;
  templateId: string;
  lifecycle?: JobLifecycle;
  agentName: string;
  label: string;
  running: boolean;
  workspaceKey?: string;
  latestRunId?: string;
  /** The chosen Content Planning Job of an automated Project: its recurrence is not read (ADR-099). */
  afterStrategicReview?: boolean;
  config?: unknown;
  lastSummary?: string;
};

function formatDateTime(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(timestamp);
}

type JobStatus = "running" | "paused" | "failed" | "active";

// A paused job stays Paused whatever its last outcome; `skipped` is not a
// failure, so it leaves the job Active.
function statusOf(job: JobRow): JobStatus {
  if (job.state === "paused") return "paused";
  if (job.running) return "running";
  return job.lastOutcome === "failed" ? "failed" : "active";
}

const STATUS_BADGES: Record<JobStatus, { tone: StatusTone; label: string }> = {
  running: { tone: "progress", label: "Running" },
  paused: { tone: "neutral", label: "Paused" },
  failed: { tone: "error", label: "Failed" },
  active: { tone: "active", label: "Active" },
};

const STATUS_FILTERS = ["running", "paused", "failed"] as const;

// The marketing cycle, in order: every step is always listed, with or without jobs. Source enrichment
// (`intelligence`) is part of Discover (ADR-106).
const LIFECYCLES: { ids: JobLifecycle[]; label: string; description: string }[] = [
  { ids: ["discovery", "intelligence"], label: LOOP_PHASE_LABELS.discover, description: "Discover, collect and analyse content opportunities" },
  { ids: ["planning"], label: LOOP_PHASE_LABELS.plan, description: "Turn insights into actionable content" },
  { ids: ["strategy"], label: LOOP_PHASE_LABELS.learn, description: "Learn from performance and improve strategy" },
];

/** One section per lifecycle step, then "Other" for the jobs whose Template declares none. */
function LifecycleSteps({ jobs, visible, instanceId }: { jobs: JobRow[]; visible: JobRow[]; instanceId: string }) {
  const other = visible.filter((job) => !job.lifecycle);
  const steps = [
    ...LIFECYCLES.map((step, index) => ({
      ...step,
      number: String(index + 1).padStart(2, "0"),
      rows: visible.filter((job) => job.lifecycle && step.ids.includes(job.lifecycle)),
      empty: jobs.some((job) => job.lifecycle && step.ids.includes(job.lifecycle)) ? "No jobs match these filters." : "No job for this step yet.",
    })),
    ...(other.length > 0 ? [{ label: "Other", description: undefined, number: undefined, rows: other, empty: "" }] : []),
  ];
  return steps.map((step) => (
    <section key={step.label} aria-label={step.label} className="grid gap-3">
      <div className="grid gap-1">
        <div className="flex items-baseline gap-2">
          {step.number ? (
            <span aria-hidden="true" className="text-xs tabular-nums text-muted-foreground">{step.number}</span>
          ) : null}
          <h2 className="m-0 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{step.label}</h2>
        </div>
        {step.description ? <p className="m-0 text-xs text-muted-foreground/60">{step.description}</p> : null}
      </div>
      {step.rows.length > 0 ? (
        <ul className="grid gap-4">
          {step.rows.map((job) => (
            <JobRowItem key={job._id} job={job} instanceId={instanceId} />
          ))}
        </ul>
      ) : (
        <p className="m-0 rounded-xl border border-dashed border-border px-6 py-4 text-sm text-muted-foreground">{step.empty}</p>
      )}
    </section>
  ));
}

const SORTS = {
  added: "Date added",
  activity: "Latest activity",
  next: "Next run",
  name: "Name",
} as const;
type Sort = keyof typeof SORTS;

function compareJobs(sort: Sort): (a: JobRow, b: JobRow) => number {
  if (sort === "name") return (a, b) => a.label.localeCompare(b.label);
  if (sort === "added") return (a, b) => a.createdAt - b.createdAt;
  if (sort === "next") return (a, b) => a.nextRunAt - b.nextRunAt;
  return (a, b) => (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0);
}

export function InstanceJobsContent({ instanceId }: { instanceId: string }) {
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState<Sort>("added");
  const [search, setSearch] = useState("");
  const jobs = useQuery(api.jobs.listByInstance, { instanceId }) as JobRow[] | undefined;

  const needle = search.trim().toLowerCase();
  const visible = (jobs ?? [])
    .filter(
      (job) =>
        (filter === "all" || statusOf(job) === filter) &&
        (needle === "" || `${job.label} ${job.agentName}`.toLowerCase().includes(needle)),
    )
    .sort(compareJobs(sort));
  const chips = [
    { id: "all", label: "All", count: jobs?.length ?? 0 },
    ...STATUS_FILTERS.map((id) => ({
      id,
      label: STATUS_BADGES[id].label,
      count: (jobs ?? []).filter((job) => statusOf(job) === id).length,
    })),
  ];

  return (
    <div className="grid gap-8">
      <PageHeader title="Jobs" description="Background work your agents run on a recurrence: ingestion, enrichment, review and planning. Track, pause or run now." />

      {jobs === undefined ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : jobs.length === 0 ? (
        <>
          <p className="text-sm text-muted-foreground">
            No jobs yet. Jobs appear here when an Agent with scheduled capabilities is activated.
          </p>
          <LifecycleSteps jobs={jobs} visible={jobs} instanceId={instanceId} />
        </>
      ) : (
        <>
        <section aria-label="Job counts" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <StatTile icon={Layers} label="Total jobs" value={jobs.length} tone="visual" />
          <StatTile
            icon={CircleCheck}
            label="Active"
            value={jobs.filter((job) => statusOf(job) === "active").length}
            tone="engagement"
          />
          <StatTile
            icon={RotateCw}
            label="Running"
            value={jobs.filter((job) => statusOf(job) === "running").length}
            tone="research"
          />
          <StatTile icon={Pause} label="Paused" value={jobs.filter((job) => statusOf(job) === "paused").length} />
          <StatTile
            icon={CircleX}
            label="Failed"
            value={jobs.filter((job) => statusOf(job) === "failed").length}
            tone="error"
          />
        </section>

        <section className="grid gap-5">
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
            <FilterChips options={chips} value={filter} onChange={setFilter} label="Filter by status" />
            <div className="flex flex-col gap-3 sm:flex-row">
              <SearchField value={search} onChange={setSearch} label="Search jobs" placeholder="Search jobs…" />
              <NativeSelect
                aria-label="Sort jobs"
                className="h-11 sm:w-48"
                value={sort}
                onChange={(event) => setSort(event.target.value as Sort)}
              >
                {Object.entries(SORTS).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
            </div>
          </div>
          {visible.length === 0 ? (
            <p className="text-sm text-muted-foreground">No jobs match these filters.</p>
          ) : (
            <LifecycleSteps jobs={jobs} visible={visible} instanceId={instanceId} />
          )}
        </section>
        </>
      )}
    </div>
  );
}

// The leading tile tells the kind of work a job does; unknown types fall back
// to a neutral glyph.
// `skipped` is not an error: the previous execution was still running.
function Outcome({ job }: { job: JobRow }) {
  // The status badge already says "Running": the last outcome is about an earlier execution.
  if (job.running) return null;
  if (job.lastOutcome === undefined) {
    return <p className="m-0 text-sm text-muted-foreground">Last outcome: none yet</p>;
  }
  // Content Planning skips before any Run exists: its summary says why (ADR-086).
  if (job.lastOutcome === "skipped" && job.type === "content_planning" && job.lastSummary) {
    return <p className="m-0 text-sm text-muted-foreground">Last outcome: Skipped — {job.lastSummary}</p>;
  }
  if (job.lastOutcome === "skipped") {
    return (
      <p className="m-0 text-sm text-muted-foreground">
        Last outcome: Skipped — the previous execution was still running.
      </p>
    );
  }
  if (job.lastOutcome === "failed") {
    return (
      <div className="grid gap-1">
        <p className="m-0 text-sm font-medium text-status-error">Last outcome: Failed</p>
        {job.lastError ? (
          <p role="alert" className="m-0 break-words text-sm text-muted-foreground">
            {job.lastError}
          </p>
        ) : null}
      </div>
    );
  }
  // Success needs no label; the agent's summary is written for agents, not shown here.
  return null;
}

function JobRowItem({ job, instanceId }: { job: JobRow; instanceId: string }) {
  const pauseJob = useMutation(api.jobs.pause);
  const resumeJob = useMutation(api.jobs.resume);
  const runNowJob = useMutation(api.jobs.runNow);
  const cancelRun = useAction(api.jobs_node.cancelRun);
  const [editing, setEditing] = useState(false);
  const [editingPeriod, setEditingPeriod] = useState(false);
  const [editingTargets, setEditingTargets] = useState(false);
  const { stopping, stop: stopRun } = useStopRun((jobId: Id<"jobs">) => cancelRun({ jobId }));
  const planning = job.type === "content_planning";
  const analysisDays = job.type === "strategic_review" ? analysisDaysOf(job.config) : undefined;

  async function toggle(): Promise<void> {
    try {
      const jobId = job._id as Id<"jobs">;
      await (job.state === "active" ? pauseJob({ jobId }) : resumeJob({ jobId }));
    } catch (error: unknown) {
      window.alert(refusalMessage(error, "Failed to update the job."));
    }
  }

  async function runNow(): Promise<void> {
    try {
      await runNowJob({ jobId: job._id as Id<"jobs"> });
    } catch (error: unknown) {
      window.alert(
        extractConvexErrorMessage(
          error,
          `Failed to run the ${job.label} job.`,
        ),
      );
    }
  }

  const image = JOB_IMAGES[job.type];
  const badge = STATUS_BADGES[statusOf(job)];
  return (
    <li>
      {/* No Card padding: the Job's image runs to the card's edges. */}
      <Card className="gap-0 py-0">
        <div className="flex items-stretch">
          <span aria-hidden="true" className="relative min-h-28 w-20 shrink-0 sm:w-28">
            {image ? (
              <Image src={image} alt="" fill sizes="(min-width: 640px) 112px, 80px" className="object-cover" />
            ) : (
              <span className="absolute inset-0 flex items-center justify-center bg-tone-slate-soft text-tone-slate">
                <Workflow className="size-8" />
              </span>
            )}
          </span>
          <div className="flex min-w-0 flex-1 flex-col justify-between gap-4 p-5 lg:flex-row lg:items-start">
            <div className="min-w-0">
              <div className="grid min-w-0 gap-2">
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="m-0 text-xl font-semibold text-foreground">{job.agentName}</h3>
                  {/* Active is the normal state and says nothing. */}
                  {statusOf(job) !== "active" && <StatusBadge tone={badge.tone} label={badge.label} />}
                </div>
                <p className="m-0 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <CalendarDays aria-hidden="true" className="size-4" />
                    {formatCadence(job)} ({job.timezone})
                  </span>
                  {job.lastRunAt !== undefined ? (
                    <span className="inline-flex items-center gap-1.5 tabular-nums">
                      <Clock aria-hidden="true" className="size-4" />
                      Last run {formatDateTime(job.lastRunAt)}
                    </span>
                  ) : null}
                  {job.state === "active" ? (
                    <span className="inline-flex items-center gap-1.5 tabular-nums">
                      <TimerReset aria-hidden="true" className="size-4" />
                      {job.afterStrategicReview ? "After the Strategic Review" : `Next run ${formatDateTime(job.nextRunAt)}`}
                    </span>
                  ) : null}
                </p>
                {analysisDays !== undefined ? (
                  <p className="m-0 text-sm text-muted-foreground">
                    Analyzes the last {analysisDays} {analysisDays === 1 ? "day" : "days"}
                  </p>
                ) : null}
                {planning ? <PlanningSummary config={job.config} /> : null}
                <Outcome job={job} />
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button type="button" variant="accent" disabled={runNowRefusal(job) !== null} title={runNowRefusal(job) ?? undefined} onClick={() => void runNow()}>
                <Play />
                Run
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="outline" size="icon" aria-label="More actions" />}>
                  <Ellipsis />
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  {job.running ? (
                    <DropdownMenuItem onClick={() => void stopRun(job._id as Id<"jobs">)}>
                      <Square />
                      {stopping !== null ? "Stopping Run…" : "Stop current Run"}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onClick={() => void toggle()}>
                    {job.state === "active" ? <Pause /> : <Play />}
                    {job.state === "active" ? "Pause" : "Resume"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setEditing((open) => !open)}>
                    <CalendarDays />
                    Edit recurrence
                  </DropdownMenuItem>
                  {analysisDays !== undefined ? (
                    <DropdownMenuItem onClick={() => setEditingPeriod((open) => !open)}>
                      <CalendarDays />
                      Edit analysis period
                    </DropdownMenuItem>
                  ) : null}
                  {planning ? (
                    <DropdownMenuItem onClick={() => setEditingTargets((open) => !open)}>
                      <Layers />
                      Edit planning targets
                    </DropdownMenuItem>
                  ) : null}
                  {job.workspaceKey !== undefined && job.latestRunId !== undefined ? (
                    <DropdownMenuLinkItem render={<Link href={runLogsHref(instanceId, job.templateId, job.latestRunId)} />}>
                      <ScrollText />
                      View logs
                    </DropdownMenuLinkItem>
                  ) : null}
                  {job.workspaceKey !== undefined && job.latestRunId !== undefined ? (
                    <DropdownMenuLinkItem render={<Link href={runTraceHref(instanceId, job.templateId, job.latestRunId)} />}>
                      <Activity />
                      View trace
                    </DropdownMenuLinkItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </div>
        <div className="px-6 py-5 empty:hidden">
          {editing ? <RecurrenceForm job={job} onDone={() => setEditing(false)} /> : null}
          {editingTargets && planning ? (
            <PlanningTargetsForm job={job} instanceId={instanceId} onDone={() => setEditingTargets(false)} />
          ) : null}
          {editingPeriod && analysisDays !== undefined ? (
            <AnalysisPeriodForm jobId={job._id} current={analysisDays} onDone={() => setEditingPeriod(false)} />
          ) : null}
        </div>
      </Card>
    </li>
  );
}

function PlanningSummary({ config }: { config: unknown }) {
  const days = planningDaysOf(config);
  const targets = productionTargetsOf(config);
  return (
    <p className="m-0 text-sm text-muted-foreground">
      Plans the next {days} {days === 1 ? "day" : "days"}
      {targets.length === 0 ? " · No production targets" : ` · ${targets.map((t) => `${t.quantity} ${t.contentType}`).join(", ")}`}
    </p>
  );
}

type TargetDraft = { enabled: boolean; quantity: string; publishTargets: string[] };

// The planning horizon and the production targets per format (ADR-086). The formats come from the
// Project's active Agents and the validator is the one the server applies on save.
function PlanningTargetsForm({ job, instanceId, onDone }: { job: JobRow; instanceId: string; onDone: () => void }) {
  const options = useQuery(api.content_planning_jobs.options, { instanceId });
  const projectChannels = useProjectChannels(instanceId);
  const setConfig = useMutation(api.content_planning_jobs.setConfig);
  const [days, setDays] = useState(String(planningDaysOf(job.config)));
  const [drafts, setDrafts] = useState<Record<string, TargetDraft>>(() =>
    Object.fromEntries(
      productionTargetsOf(job.config).map((t) => [t.contentType, { enabled: true, quantity: String(t.quantity), publishTargets: t.publishTargets }]),
    ),
  );
  const [errors, setErrors] = useState<string[]>([]);

  if (options === undefined || projectChannels === undefined) {
    return <p className="m-0 text-sm text-muted-foreground">Loading planning options…</p>;
  }

  const draftOf = (contentType: string): TargetDraft => drafts[contentType] ?? { enabled: false, quantity: "1", publishTargets: [] };
  const channelByTarget = new Map((projectChannels?.channels ?? []).map((channel) => [channel.target, channel]));
  // The server keeps, per format, only the channels whose Publisher can publish it.
  const targetsFor = (contentType: string): readonly string[] => options.publishTargetsByFormat[contentType] ?? [];
  const descriptions: Record<string, string> = {
    article: "Long-form content, SEO & discovery",
    carousel: "Multi-slide content, education & tips",
    image: "Visuals, quotes & brand awareness",
    video: "Short videos, reels & demos",
  };
  const update = (contentType: string, patch: Partial<TargetDraft>) => setDrafts((all) => ({ ...all, [contentType]: { ...draftOf(contentType), ...patch } }));

  async function save(): Promise<void> {
    if (!options) return;
    const productionTargets: ProductionTarget[] = options.formats
      .filter((contentType) => draftOf(contentType).enabled)
      .map((contentType) => ({
        contentType,
        quantity: draftOf(contentType).quantity.trim() === "" ? NaN : Number(draftOf(contentType).quantity),
        publishTargets: draftOf(contentType).publishTargets.filter((key) => options.publishTargetsByFormat[contentType]?.includes(key)),
      }));
    const planningDays = days.trim() === "" ? NaN : Number(days);
    const checked = validateContentPlanningConfig({ planningDays, productionTargets }, options);
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors([]);
    try {
      await setConfig({ jobId: job._id as Id<"jobs">, ...checked.value });
      onDone();
    } catch (err: unknown) {
      setErrors([extractConvexErrorMessage(err, "Failed to save the planning targets.")]);
    }
  }

  return (
    <div className="grid gap-3 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
          Planning horizon
          <span className="flex items-center gap-2">
            <Input name="planningDays" type="number" min={MIN_PLANNING_DAYS} max={MAX_PLANNING_DAYS} step={1} value={days} onChange={(e) => setDays(e.target.value)} className="w-24" />
            <span className="text-sm font-normal">days</span>
          </span>
        </label>
        <div className="flex items-center gap-3 rounded-xl border border-border bg-background px-4 py-2 text-sm">
          <Layers className="size-4 text-primary" aria-hidden="true" />
          <span className="font-semibold">{options.formats.reduce((sum, format) => sum + (draftOf(format).enabled ? Number(draftOf(format).quantity) || 0 : 0), 0)} contents planned</span>
          <span aria-hidden="true" className="text-border">|</span>
          {options.formats.filter((format) => draftOf(format).enabled).map((format) => {
            const { icon: FormatIcon, text } = contentTypeStyle(format);
            return <span key={format} className={`flex items-center gap-1 ${text}`}><FormatIcon className="size-4" aria-hidden="true" />{draftOf(format).quantity}</span>;
          })}
        </div>
      </div>
      {options.formats.length === 0 ? (
        <p className="m-0 text-sm text-muted-foreground">No active Agent produces content to publish yet.</p>
      ) : (
        <ul className="m-0 grid list-none gap-3 p-0">
          {options.formats.map((contentType) => {
            const draft = draftOf(contentType);
            const style = contentTypeStyle(contentType);
            const targets = targetsFor(contentType);
            return (
              <li key={contentType} className="grid gap-3 rounded-2xl border border-border bg-card p-4 md:grid-cols-[minmax(12rem,1.15fr)_7rem_minmax(0,2.8fr)] md:items-center md:gap-4">
                <div className="flex items-center gap-3">
                  <div className={`flex size-12 shrink-0 items-center justify-center rounded-xl ${style.tile}`}><style.icon className="size-6" aria-hidden="true" /></div>
                  <div className="grid gap-0.5">
                    <label className="flex items-center gap-2 text-base font-semibold">
                      <Checkbox data-testid={`format-${contentType}`} checked={draft.enabled} onCheckedChange={(checked) => update(contentType, { enabled: checked })} />
                      {style.label}
                    </label>
                    <span className="text-xs text-muted-foreground">{descriptions[contentType] ?? "Publishable content"}</span>
                  </div>
                </div>
                {draft.enabled ? (
                  <div className="grid gap-3 md:col-span-2 md:grid-cols-[7rem_minmax(0,1fr)] md:items-center md:gap-4">
                    <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
                      Quantity
                      <Input
                        name={`quantity-${contentType}`}
                        type="number"
                        min={1}
                        step={1}
                        value={draft.quantity}
                        onChange={(e) => update(contentType, { quantity: e.target.value })}
                        className="w-full"
                      />
                    </label>
                    <fieldset className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0 md:pl-1">
                      <legend className="mb-1 w-full text-xs font-semibold text-muted-foreground">Publish targets</legend>
                      {targets.length === 0 ? (
                        <span className="text-sm text-muted-foreground">Add a Publisher channel first.</span>
                      ) : (
                        targets.map((key) => {
                          const channel = channelByTarget.get(key);
                          return (
                            <label key={key} className={`flex min-w-48 cursor-pointer items-center gap-3 rounded-xl border p-2.5 text-left transition-colors ${draft.publishTargets.includes(key) ? "border-primary bg-primary/10" : "border-border bg-transparent hover:bg-muted"}`}>
                              <Checkbox
                                data-testid={`target-${contentType}-${key}`}
                                checked={draft.publishTargets.includes(key)}
                                onCheckedChange={(checked) =>
                                  update(contentType, {
                                    publishTargets: checked ? [...draft.publishTargets, key] : draft.publishTargets.filter((k) => k !== key),
                                  })
                                }
                              />
                              <PlatformLogo service={channel?.mapped ? channel.channelService : undefined} adapter={channel?.adapter} className="size-10" />
                              <span className="grid min-w-0 flex-1 gap-0.5">
                                <span className="truncate text-sm font-medium">{channel?.mapped && channel.channelService ? platformName(channel.channelService) : key}</span>
                                <span className="truncate text-xs text-muted-foreground">{channel?.mapped ? accountLabel(channel) : "Not mapped"}</span>
                              </span>
                            </label>
                          );
                        })
                      )}
                    </fieldset>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <UnavailableFormats unavailable={options.unavailable} />
      <div>
        <Button type="button" onClick={() => void save()}>
          <CircleCheck aria-hidden="true" /> Save changes
        </Button>
      </div>
      {errors.length > 0 ? (
        <div role="alert" className="grid gap-1 text-sm text-destructive">
          {errors.map((message) => (
            <p key={message} className="m-0">
              {message}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const PERIOD_ERROR = `Enter a whole number of days between ${MIN_ANALYSIS_DAYS} and ${MAX_ANALYSIS_DAYS}.`;

// The period is the Job's own setting (ADR-085), independent of its recurrence.
function AnalysisPeriodForm({ jobId, current, onDone }: { jobId: string; current: number; onDone: () => void }) {
  const setAnalysisDays = useMutation(api.strategic_review_jobs.setAnalysisDays);
  const [value, setValue] = useState(String(current));
  const [error, setError] = useState<string | null>(null);

  async function save(): Promise<void> {
    setError(null);
    const days = value.trim() === "" ? NaN : Number(value);
    if (!isValidAnalysisDays(days)) {
      setError(PERIOD_ERROR);
      return;
    }
    try {
      await setAnalysisDays({ jobId: jobId as Id<"jobs">, analysisDays: days });
      onDone();
    } catch (err: unknown) {
      setError(extractConvexErrorMessage(err, "Failed to save the analysis period."));
    }
  }

  return (
    <div className="grid gap-3 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
          Analysis period (days)
          <Input
            name="analysisDays"
            type="number"
            min={MIN_ANALYSIS_DAYS}
            max={MAX_ANALYSIS_DAYS}
            step={1}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="w-28"
          />
        </label>
        <Button type="button" onClick={() => void save()}>
          Save
        </Button>
      </div>
      {error ? (
        <p role="alert" className="m-0 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
