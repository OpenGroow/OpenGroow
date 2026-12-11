"use client";

import type { ReactNode } from "react";
import { CalendarPlus, FileText, Image, Video, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { LoopBreakdown, LoopOutcomes, LoopProvider } from "@opengroow/protocol/loop-view";
import type { LoopPhase } from "@opengroow/protocol/marketing-loop";
import { LOOP_PHASE_LOOK } from "@/components/opengroow/loop-phase-presentation";
import { ApprovedByFormat, PublishedByChannel, SetupLink } from "@/src/components/marketing-loop-panel";
import { MarketingLoopCoverage } from "@/src/components/marketing-loop-coverage";
import type { LoopOverview } from "@/src/components/marketing-loop-header";
import { formatDay, metricValue, providerValue } from "@/src/components/marketing-loop-metrics";
import { RateRing } from "@/src/components/marketing-loop-ring";
import { UnavailableFormats } from "@/src/components/unavailable-formats";

// What is particular to each Loop phase, under its key figures. A block with nothing to say is not shown.

type Props = { instanceId: string; phase: LoopPhase; overview: LoopOverview; outcomes: LoopOutcomes };

export function PhaseResults({ instanceId, phase, overview, outcomes }: Props) {
  if (phase === "discover") {
    return (
      <>
        <DiscoveredByType entries={outcomes.discover.byKind} />
        <Patterns entries={outcomes.discover.patterns} />
      </>
    );
  }
  if (phase === "learn") return <Learnings learn={outcomes.learn} />;
  if (phase === "plan") {
    const { targets } = outcomes.plan;
    return (
      <>
        {targets.length > 0 ? (
          <Block title="Production targets">
            <Rows rows={targets.map(({ format, quantity }) => [format, `${quantity}`])} />
          </Block>
        ) : (
          <SetupLink
            instanceId={instanceId}
            path="jobs"
            icon={CalendarPlus}
            title="Set production targets"
            detail="What to produce, and how often."
            className={LOOP_PHASE_LOOK.plan.action}
          />
        )}
        <UnavailableFormats unavailable={overview.unavailableFormats} />
      </>
    );
  }
  if (phase === "create") return <ApprovedByFormat entries={outcomes.create.byFormat} />;
  if (phase === "publish") {
    const { byChannel, nextAt } = outcomes.publish;
    const scheduled = outcomes.metrics.publish.find((metric) => metric.short === "scheduled");
    return (
      <>
        {scheduled ? (
          <Rows rows={[["Scheduled now", metricValue(scheduled)], ...(nextAt ? [["Next publication", formatDay(nextAt)] as const] : [])]} />
        ) : null}
        <PublishedByChannel entries={byChannel} />
      </>
    );
  }
  return (
    <>
      {outcomes.measure.providers.length > 0 ? (
        <div className="grid gap-3">
          {/* Readings are running totals: they are those of what was published in the window, not of all that was read. */}
          <p className="m-0 text-xs text-muted-foreground">
            Totals to date of what was published {outcomes.window.days === undefined ? "this cycle" : `in the last ${outcomes.window.days} days`}.
          </p>
          {outcomes.measure.providers.map((provider) => (
            <Provider key={provider.name} provider={provider} />
          ))}
        </div>
      ) : null}
      <MarketingLoopCoverage instanceId={instanceId} coverage={overview.coverage} days={overview.coverageDays} partial={overview.coveragePartial} />
    </>
  );
}

/** An Analytics Adapter's figures: its rate as a ring when it declares one, else its figures as lines. */
function Provider({ provider: { name, metrics } }: { provider: LoopProvider }) {
  const rate = metrics.find((metric) => metric.format === "percent");
  const rows = metrics.filter((metric) => metric !== rate).map(({ label, value, format }) => [label, providerValue(value, format)] as const);
  if (!rate) {
    return (
      <Block title={name}>
        <Rows rows={rows} />
      </Block>
    );
  }
  return <RateRing title={name} ratio={rate.value} value={providerValue(rate.value, rate.format)} label={rate.label} rows={rows} />;
}

/** What the loop knows now. The dates of the cycle are the time bar under the diagram. */
function Learnings({ learn }: { learn: LoopOutcomes["learn"] }) {
  if (!learn) return <p className="m-0 text-sm text-muted-foreground">Nothing learned yet: the first Strategic Review will fill the Strategic Memory.</p>;
  if (learn.learnings.length === 0) return null;
  return (
    <div className="grid gap-5">
      <h3 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Key learnings</h3>
      <ul className="m-0 grid list-none gap-5 p-0 text-base leading-relaxed wrap-anywhere">
        {learn.learnings.map((learning) => (
          <li key={learning} className="border-l-[3px] border-status-warning/60 pl-4">
            {learning}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The patterns several Sources share, each as a bar measured against the most frequent one. */
function Patterns({ entries }: { entries: LoopBreakdown }) {
  if (entries.length === 0) return null;
  return (
    <div className="grid gap-4">
      <div className="grid gap-1">
        <h3 className="m-0 text-base font-semibold">Recurring patterns</h3>
        <p className="m-0 text-sm text-muted-foreground">Most frequently identified content patterns</p>
      </div>
      <Bars rows={entries} color="text-tone-blue" />
    </div>
  );
}

/** Each value with a bar measured against the largest. */
function Bars({ rows, color }: { rows: ReadonlyArray<{ label: string; value: number; icon?: LucideIcon }>; color: string }) {
  const most = Math.max(...rows.map((row) => row.value));
  return (
    <dl className="m-0 grid gap-4 text-sm">
      {rows.map(({ label, value, icon: Icon }) => (
        <div key={label} className="grid gap-2">
          <div className="flex items-center justify-between gap-3">
            <dt className="flex min-w-0 items-center gap-2 wrap-anywhere">
              {Icon ? <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /> : null}
              <span className="first-letter:uppercase">{label}</span>
            </dt>
            <dd className="m-0 tabular-nums">{value}</dd>
          </div>
          <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div className={cn("h-full rounded-full bg-current", color)} style={{ width: `${(value / most) * 100}%` }} />
          </div>
        </div>
      ))}
    </dl>
  );
}

const kindIcon = (kind: string) => (kind.includes("video") ? Video : kind.includes("image") ? Image : FileText);

/** A Source family is a free word, such as `social video`: it is shown in the plural. */
function DiscoveredByType({ entries }: { entries: LoopBreakdown }) {
  if (entries.length === 0) return null;
  const rows = entries.map(({ label, value }) => ({ label: label.endsWith("s") ? label : `${label}s`, value, icon: kindIcon(label) }));
  return (
    <div className="grid gap-4">
      <h3 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Discovered by type</h3>
      <Bars rows={rows} color={LOOP_PHASE_LOOK.discover.text} />
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid gap-2">
      <h3 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
    </div>
  );
}

function Rows({ rows }: { rows: ReadonlyArray<readonly [string, string]> }) {
  return (
    <dl className="m-0 grid gap-1 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-baseline justify-between gap-3">
          <dt className="text-muted-foreground wrap-anywhere">{label}</dt>
          <dd className="m-0 shrink-0 font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
