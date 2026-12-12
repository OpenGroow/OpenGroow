"use client";

import { use, useCallback, useEffect, useState, type ReactNode } from "react";
import { Settings } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { LoopOutcomes } from "@opengroow/protocol/loop-view";
import { SINGLE_JOB_TYPE_LABELS, type LoopPhase, type SingleJobType } from "@opengroow/protocol/marketing-loop";
import { STATE_LEGEND } from "@/components/opengroow/loop-phase-presentation";
import { STATUS_DOTS } from "@/components/opengroow/status-badge";
import { PageHeader } from "@/components/opengroow/page-header";
import { TabNav } from "@/components/opengroow/tab-nav";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { useImageOf } from "@/src/components/marketing-loop-agents";
import { CycleHeader, cycleProgress, type EngineCycles } from "@/src/components/marketing-loop-cycle";
import { EngineControls } from "@/src/components/engine-controls";
import { ConfigurationOpener, EngineNextAction } from "@/src/components/engine-next-action";
import { loopIssues, MarketingLoopHeader, type LoopOverview } from "@/src/components/marketing-loop-header";
import type { SingleTypeView } from "@/src/components/marketing-loop-jobs";
import { MarketingLoopMap } from "@/src/components/marketing-loop-map";
import { MarketingLoopPhase } from "@/src/components/marketing-loop-phase";
import { StrategicCyclesTab } from "@/src/components/strategic-cycles-tab";

// The Marketing Loop page (ADR-097): the marketing engine as a map of its phases. Jobs are run, scheduled and
// troubleshot on the Jobs page; this one shows what the engine accomplishes and which Agents power it.

type Props = { params: Promise<{ instanceId: string }> };

type LoopView = {
  singleTypes: SingleTypeView[];
  pausedByMigration: Array<{ jobId: string; type: SingleJobType; agentName: string }>;
};

export function MarketingLoopPage({ params }: Props) {
  const { instanceId } = use(params);
  return <MarketingLoopTabs instanceId={decodeURIComponent(instanceId)} />;
}

/**
 * The Engine's tabs, kept in the URL: the loop itself, and the Strategic Cycles tab (`?tab=cycles`), whose open cycle
 * is `?cycle=<id>` so a Mission can link to it.
 */
function MarketingLoopTabs({ instanceId }: { instanceId: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const cycles = search?.get("tab") === "cycles";
  const selected = cycles ? (search?.get("cycle") ?? null) : null;
  const loopHref = pathname;
  const cyclesHref = `${pathname}?tab=cycles`;
  const tabs = (
    <TabNav
      label="The Engine"
      className="justify-end"
      current={cycles ? cyclesHref : loopHref}
      items={[
        { label: "Marketing Loop", href: loopHref },
        { label: "Strategic Cycles", href: cyclesHref },
      ]}
    />
  );
  // One page for both tabs: the header, its cycle, issues and Configuration are the page's, not the loop's.
  return (
    <MarketingLoopContent
      instanceId={instanceId}
      tabs={tabs}
      onShowLoop={() => router.push(loopHref, { scroll: false })}
      cyclesTab={
        cycles ? <StrategicCyclesTab instanceId={instanceId} selectedId={selected} onSelect={(cycleId) => router.push(cycleId ? `${cyclesHref}&cycle=${cycleId}` : cyclesHref, { scroll: false })} /> : undefined
      }
    />
  );
}

/** A press on a phase is the phase's own: it switches the sheet, or closes it on the open phase. Any other press outside closes it. */
const onLoopMap = (event: Event | undefined) =>
  event?.target instanceof Element && event.target.closest('nav[aria-label="Loop phases"] button[aria-pressed]') !== null;

/** `cyclesTab` replaces the loop below the header when the Strategic Cycles tab is open; `onShowLoop` brings the loop back. */
export function MarketingLoopContent({ instanceId, tabs, cyclesTab, onShowLoop }: { instanceId: string; tabs?: ReactNode; cyclesTab?: ReactNode; onShowLoop?: () => void }) {
  const loop = useQuery(api.marketing_loop.get, { instanceId }) as LoopView | null | undefined;
  const overview = useQuery(api.loop_phases.get, { instanceId }) as LoopOverview | null | undefined;
  const outcomes = useQuery(api.loop_outcomes.get, { instanceId }) as LoopOutcomes | null | undefined;
  const cycles = useQuery(api.strategic_cycles.current, { instanceId }) as EngineCycles;
  const imageOf = useImageOf(instanceId, outcomes);
  // The phase's panel opens on demand, in a sheet beside the map, like a content of a Content Plan.
  const [selected, setSelected] = useState<LoopPhase | null>(null);
  const [configurationOpen, setConfigurationOpen] = useState(false);
  const openConfiguration = useCallback(() => setConfigurationOpen(true), []);
  const view = overview?.phases.find((phase) => phase.phase === selected);
  const paused = loop?.pausedByMigration ?? [];
  const notice =
    paused.length > 0
      ? `Paused by the upgrade, as a Project now runs one Job of each type: ${paused.map((job) => `${SINGLE_JOB_TYPE_LABELS[job.type]} of ${job.agentName}`).join(", ")}.`
      : null;

  return (
    <div className="@container grid min-w-0 gap-10">
      <PageHeader
        title="The Engine"
        description="Your marketing engine, from insights to performance."
        action={
          overview ? (
            <MarketingLoopHeader period={<CycleHeader cycles={cycles} />} issues={loopIssues(overview)} notice={notice} onSelect={(phase) => { setSelected(phase); onShowLoop?.(); }} configuration={<ConfigurationMenu instanceId={instanceId} open={configurationOpen} onOpenChange={setConfigurationOpen} />} />
          ) : null
        }
      />
      {tabs}
      {cyclesTab ?? (
      <>
      {loop === undefined || overview === undefined || outcomes === undefined ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      <div className="relative -mt-5 min-w-0">
      {/* An inset on the loop's corner when the page is wide, above it otherwise: it takes no row of its own. */}
      <div className="z-10 mb-4 w-full @5xl:absolute @5xl:top-0 @5xl:left-0 @5xl:mb-0 @5xl:w-[26rem]">
        <ConfigurationOpener.Provider value={openConfiguration}>
          <EngineNextAction instanceId={instanceId} />
        </ConfigurationOpener.Provider>
      </div>
      {loop && overview && outcomes ? (
        <div className="min-w-0">
          <MarketingLoopMap instanceId={instanceId} overview={overview} outcomes={outcomes} selected={selected} progress={cycleProgress(cycles?.active)} onSelect={(phase) => setSelected((open) => (open === phase ? null : phase))} />
          <Sheet open={view !== undefined} onOpenChange={(open, details) => { if (!open && !onLoopMap(details.event)) setSelected(null); }} modal={false}>
            {view ? (
              <SheetContent overlay={false} showClose={false}>
                <MarketingLoopPhase key={view.phase} instanceId={instanceId} view={view} overview={overview} outcomes={outcomes} singleTypes={loop.singleTypes} imageOf={imageOf} />
              </SheetContent>
            ) : null}
          </Sheet>
          <p className="m-0 mx-auto mt-12 flex w-fit flex-wrap justify-center gap-x-5 gap-y-2 rounded-xl bg-card px-4 py-3 text-xs">
            {STATE_LEGEND.map(({ tone, label }) => (
              <span key={tone} className="flex items-center gap-1.5">
                <span aria-hidden="true" className={cn("size-2 rounded-full", STATUS_DOTS[tone])} />
                {label}
              </span>
            ))}
          </p>
        </div>
      ) : null}
      </div>
      </>
      )}
    </div>
  );
}

/**
 * The Configuration menu: the strategic configuration and the automations (ADR-108), kept out of the page so the loop
 * keeps all of it. A link to `#engine-controls`, from the next action or the Overview, opens it.
 */
function ConfigurationMenu({ instanceId, open, onOpenChange }: { instanceId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  // Arriving from another page with the hash (the Overview's link).
  useEffect(() => {
    if (window.location.hash === "#engine-controls") onOpenChange(true);
  }, [onOpenChange]);
  return (
    <>
      <Button type="button" variant="outline" onClick={() => onOpenChange(true)}>
        <Settings aria-hidden="true" />
        Configuration
      </Button>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90dvh] w-[min(94vw,44rem)] overflow-y-auto">
          <DialogTitle>Configuration</DialogTitle>
          <EngineControls instanceId={instanceId} />
        </DialogContent>
      </Dialog>
    </>
  );
}
