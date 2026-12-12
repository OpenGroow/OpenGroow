"use client";

import * as React from "react";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/opengroow/status-badge";

// Performance, trends and comparison of Strategic Cycles (ADR-108, PRD strategic-cycles §9, issue #427). Figures are
// per adapter, channel and Recipe, never summed across channels; a figure that was not measured reads "No data", never
// zero, and the coverage (Publications measured over published) stays beside every group.

type Maturity = "mature" | "provisional";
type MetricMeta = { key: string; label: string; type: "counter" | "level"; format: string };
type MetricFigure = { measured: number; total?: number; average: number };
type Group = {
  adapter: string;
  channel: string;
  recipe: { id: string; name: string } | null;
  published: number;
  measured: number;
  metrics: Record<string, MetricFigure>;
};
type Age = { ageDays: number; label: Maturity; groups: Group[] };
type Series = { cycleDurationDays: number; observationDays: number };
type Performance = {
  cycleId: string;
  number: number;
  status: string;
  series: Series;
  mature: boolean;
  coverage: { measured: number; published: number } | null;
  targets: Array<{ contentType: string; quantity: number }>;
  execution: { planned: number; created: number; published: number; late: number };
  publications: number;
  normalised: { publishedPerDay: number; completionRate: number | null };
  ages: Age[];
  adapters: Array<{ id: string; name: string; metrics: MetricMeta[] }>;
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const percent = (ratio: number) => `${Math.round(ratio * 1000) / 10}%`;
const seriesLabel = (series: Series) => `${series.cycleDurationDays}-day cycles, ${series.observationDays}-day observation`;
const MATURITY_LABEL: Record<Maturity, string> = { mature: "Mature", provisional: "Provisional" };

function formatValue(value: number, format: string): string {
  if (format === "percent") return percent(value);
  return value.toLocaleString("en-US", { maximumFractionDigits: 1 });
}

/** "2 of 3 Publications measured (67%)", or that there is no performance data when nothing was published. */
function coverageText(coverage: { measured: number; published: number } | null): string {
  if (coverage === null) return "No performance data";
  return `${coverage.measured} of ${plural(coverage.published, "Publication")} measured (${Math.round((coverage.measured / coverage.published) * 100)}%)`;
}

function MaturityBadge({ label }: { label: Maturity }) {
  return <StatusBadge tone={label === "mature" ? "active" : "info"} label={MATURITY_LABEL[label]} />;
}

function GroupFigures({ group, adapters }: { group: Group; adapters: Performance["adapters"] }) {
  const adapter = adapters.find((a) => a.id === group.adapter);
  const metrics = Object.entries(group.metrics);
  return (
    <li data-group={`${group.adapter}|${group.channel}|${group.recipe?.id ?? ""}`} className="grid min-w-0 gap-1 rounded-lg bg-muted/50 p-3 text-sm">
      <p className="m-0 font-semibold break-words">
        {group.channel} · {adapter?.name ?? group.adapter} · {group.recipe?.name ?? "No Recipe"}
      </p>
      <p className="m-0 text-muted-foreground">{group.measured} of {plural(group.published, "Publication")} measured</p>
      {metrics.length === 0 ? <p className="m-0 text-muted-foreground">No data</p> : null}
      {metrics.map(([key, figure]) => {
        const meta = adapter?.metrics.find((m) => m.key === key);
        const format = meta?.format ?? "number";
        return (
          <p key={key} data-metric={key} className="m-0">
            <span className="font-medium">{meta?.label ?? key}</span>
            {figure.total !== undefined ? <span> · Total {formatValue(figure.total, format)}</span> : null}
            <span> · Average {formatValue(figure.average, format)} per measured Publication</span>
            {figure.measured < group.published ? <span className="text-muted-foreground"> ({figure.measured} of {group.published})</span> : null}
          </p>
        );
      })}
    </li>
  );
}

function AgeFigures({ age, adapters }: { age: Age; adapters: Performance["adapters"] }) {
  return (
    <section data-age={age.ageDays} aria-label={`Day ${age.ageDays}`} className="grid gap-2">
      <h4 className="m-0 flex flex-wrap items-center gap-2 text-sm font-semibold">
        Day {age.ageDays}
        <MaturityBadge label={age.label} />
      </h4>
      {age.groups.length === 0 ? <p className="m-0 text-sm text-muted-foreground">No data</p> : null}
      <ul className="m-0 grid list-none gap-2 p-0">
        {age.groups.map((group) => (
          <GroupFigures key={`${group.adapter}|${group.channel}|${group.recipe?.id ?? ""}`} group={group} adapters={adapters} />
        ))}
      </ul>
    </section>
  );
}

/** What the cycle planned, produced and measured, beside its maturity: the context of every figure. */
function Context({ performance }: { performance: Performance }) {
  const { execution, targets } = performance;
  return (
    <div className="grid gap-1 text-sm text-muted-foreground">
      <p className="m-0 flex flex-wrap items-center gap-2">
        <StatusBadge tone={performance.mature ? "active" : "progress"} label={performance.mature ? "Mature" : "Not mature yet"} />
        <span>{coverageText(performance.coverage)}</span>
      </p>
      <p className="m-0">
        {execution.published} of {execution.planned} planned published
        {targets.length > 0 ? ` · Production targets: ${targets.map((t) => `${t.contentType} × ${t.quantity}`).join(", ")}` : ""}
      </p>
    </div>
  );
}

/** The Performance section of a cycle's detail. */
export function PerformanceSection({ cycleId }: { cycleId: string }) {
  const view = useQuery(api.strategic_cycle_performance.forCycle, { cycleId: cycleId as Id<"strategicCycles"> }) as Performance | null | undefined;
  if (view === undefined) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (view === null) return null;
  return (
    <section aria-label="Performance" className="grid gap-3">
      <h3 className="m-0 text-sm font-semibold">Performance</h3>
      <Context performance={view} />
      {view.ages.map((age) => (
        <AgeFigures key={age.ageDays} age={age} adapters={view.adapters} />
      ))}
    </section>
  );
}

/** One-line figures of a trend point: its averages per group and metric. */
function TrendPoint({ point }: { point: Performance }) {
  return (
    <li data-cycle={point.cycleId} className="grid min-w-0 gap-2 rounded-lg border border-border p-3">
      <p className="m-0 text-sm font-semibold">Cycle #{point.number}</p>
      <Context performance={point} />
      <p className="m-0 text-sm text-muted-foreground">
        {point.publications} published · {Math.round(point.normalised.publishedPerDay * 100) / 100} per day
        {point.normalised.completionRate !== null ? ` · ${percent(point.normalised.completionRate)} of the plan` : ""}
      </p>
      {point.ages.map((age) => (
        <AgeFigures key={age.ageDays} age={age} adapters={point.adapters} />
      ))}
    </li>
  );
}

type Trends = {
  series: Series | null;
  availableSeries: Array<Series & { cycles: number }>;
  cycles: Performance[];
  provisional: Performance[];
  cancelled: number;
  /** Older cycles were left out: the scan or the trend is bounded. */
  truncated: boolean;
};

/** The trends of one Configuration series: mature cycles, provisional ones apart, cancelled ones left out. */
export function TrendsView({ instanceId }: { instanceId: string }) {
  const [chosen, setChosen] = React.useState<Series | null>(null);
  const view = useQuery(api.strategic_cycle_performance.trends, { instanceId, ...(chosen ?? {}) }) as Trends | null | undefined;
  if (view === undefined) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (view === null || view.series === null) {
    return (
      <Card className="grid gap-2 p-6">
        <p className="m-0 text-base font-semibold">No cycle has run yet</p>
        <p className="m-0 text-sm text-muted-foreground">Trends compare the cycles of one configuration once they have run and been observed.</p>
      </Card>
    );
  }
  const current = view.series;
  return (
    <section aria-label="Trends" className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {view.availableSeries.map((series) => {
          const active = series.cycleDurationDays === current.cycleDurationDays && series.observationDays === current.observationDays;
          return (
            <Button key={`${series.cycleDurationDays}:${series.observationDays}`} size="sm" variant={active ? "default" : "outline"} onClick={() => setChosen({ cycleDurationDays: series.cycleDurationDays, observationDays: series.observationDays })}>
              {seriesLabel(series)} ({plural(series.cycles, "cycle")})
            </Button>
          );
        })}
      </div>
      <p className="m-0 text-sm text-muted-foreground">
        Only cycles of the same configuration are compared: {seriesLabel(current)}.
        {view.cancelled > 0 ? ` ${plural(view.cancelled, "cancelled cycle")} ${view.cancelled === 1 ? "is" : "are"} not part of the trends.` : ""}
      </p>
      {view.truncated ? (
        <p data-truncated="trends" className="m-0 text-sm text-muted-foreground">Only the latest cycles are read: older ones are not part of these trends.</p>
      ) : null}
      <div data-trend="mature" className="grid gap-2">
        <h3 className="m-0 text-sm font-semibold">Mature cycles</h3>
        {view.cycles.length === 0 ? <p className="m-0 text-sm text-muted-foreground">No mature cycle yet.</p> : null}
        <ul className="m-0 grid list-none gap-2 p-0">
          {view.cycles.map((point) => (
            <TrendPoint key={point.cycleId} point={point} />
          ))}
        </ul>
      </div>
      {view.provisional.length > 0 ? (
        <div data-trend="provisional" className="grid gap-2">
          <h3 className="m-0 text-sm font-semibold">Provisional: not mature yet</h3>
          <p className="m-0 text-sm text-muted-foreground">Day-7 figures only. They are kept out of the mature trend.</p>
          <ul className="m-0 grid list-none gap-2 p-0">
            {view.provisional.map((point) => (
              <TrendPoint key={point.cycleId} point={point} />
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

type Comparison = {
  comparison: {
    rawVolumes: boolean;
    rawPerformance: boolean;
    age: { ageDays: number; labels: Record<string, Maturity> };
    warnings: Array<{ code: string; message: string }>;
  };
  excluded: Array<{ cycleId: string; reason: string }>;
  /** More cycles were selected than can be compared at once: the extra ones are left out. */
  truncated: boolean;
  cycles: Array<Performance & { volumes: { planned: number; created: number; published: number; publications: number } | null }>;
};

/** Selected cycles side by side, with what cannot be compared withheld and the warnings that explain why. */
export function ComparisonView({ cycleIds }: { cycleIds: string[] }) {
  const enough = cycleIds.length >= 2;
  const view = useQuery(api.strategic_cycle_performance.compare, enough ? { cycleIds: cycleIds as Id<"strategicCycles">[] } : "skip") as Comparison | null | undefined;
  if (!enough) return <p className="text-sm text-muted-foreground">Select at least two cycles to compare them.</p>;
  if (view === undefined) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (view === null) return <p className="text-sm text-muted-foreground">These cycles are not available.</p>;
  const { comparison } = view;
  return (
    <section aria-label="Comparison" className="grid min-w-0 gap-3">
      <p className="m-0 text-sm font-semibold">Compared at day {comparison.age.ageDays}</p>
      {comparison.warnings.map((warning) => (
        <p key={warning.code} data-warning={warning.code} className="m-0 rounded-lg bg-status-warning/10 p-3 text-sm">
          {warning.message}
        </p>
      ))}
      {!comparison.rawVolumes ? <p className="m-0 text-sm text-muted-foreground">Raw volumes are not compared: the cycles last a different number of days.</p> : null}
      {comparison.rawVolumes && !comparison.rawPerformance ? <p className="m-0 text-sm text-muted-foreground">Totals are not compared: only averages per measured Publication.</p> : null}
      {view.truncated ? (
        <p data-truncated="compare" className="m-0 text-sm text-muted-foreground">Only the first 6 selected cycles are compared.</p>
      ) : null}
      {view.excluded.length > 0 ? (
        <p className="m-0 text-sm text-muted-foreground">
          {plural(view.excluded.length, "cancelled cycle")} {view.excluded.length === 1 ? "is" : "are"} left out of the comparison.
        </p>
      ) : null}
      <div className="grid min-w-0 gap-3 md:grid-cols-2">
        {view.cycles.map((cycle) => (
          <Card key={cycle.cycleId} data-compare={cycle.cycleId} className="grid min-w-0 content-start gap-3 p-4">
            <p className="m-0 text-sm font-semibold">Cycle #{cycle.number}</p>
            <p className="m-0 text-sm text-muted-foreground">{seriesLabel(cycle.series)}</p>
            <Context performance={cycle} />
            {cycle.volumes ? (
              <p className="m-0 text-sm">
                Planned {cycle.volumes.planned} · Created {cycle.volumes.created} · Published {cycle.volumes.published}
              </p>
            ) : null}
            <p className="m-0 text-sm text-muted-foreground">
              {Math.round(cycle.normalised.publishedPerDay * 100) / 100} Publications per day
              {cycle.normalised.completionRate !== null ? ` · ${percent(cycle.normalised.completionRate)} of the plan published` : ""}
            </p>
            {cycle.ages.map((age) => (
              <AgeFigures key={age.ageDays} age={age} adapters={cycle.adapters} />
            ))}
          </Card>
        ))}
      </div>
    </section>
  );
}
