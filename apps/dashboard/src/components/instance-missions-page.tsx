"use client";

import { use, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { COLUMNS, columnForMission, isSkippable, MissionKanbanBoard } from "./mission-kanban-board";
import { CreateMissionDialog } from "./create-mission-dialog";
import { useProjectManifests } from "@/src/hooks/use-project-manifests";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { PageHeader } from "@/components/opengroow/page-header";
import { NoProviderNotice } from "@/src/components/no-provider-notice";
import { CountTile } from "@/components/opengroow/count-tile";
import { SearchField } from "@/components/opengroow/filter-bar";
import { ListChecks, Plus, SkipForward, Trash2 } from "lucide-react";
import { refusalMessage } from "@/src/lib/convex-error";

type Props = {
  params: Promise<{ instanceId: string }>;
};

const DONE_PAGE_SIZE = 5;

export function InstanceMissionsPage({ params }: Props) {
  const { instanceId } = use(params);
  return <InstanceMissionsContent instanceId={decodeURIComponent(instanceId)} />;
}

export function InstanceMissionsContent({ instanceId }: { instanceId: string }) {
  const { manifests, loading: manifestsLoading } = useProjectManifests(instanceId);
  const agents = useQuery(api.project_agents.listByInstance, { instanceId });
  const agentImages = useQuery(api.template_images.agentImages, { projectId: instanceId });
  const missions = useQuery(api.missions.listActiveByInstance, { instanceId });
  const [historyStatus, setHistoryStatus] = useState<"done" | "skipped">("done");
  const {
    results: doneMissions,
    status: doneStatus,
    loadMore: loadMoreDone,
  } = usePaginatedQuery(api.missions.listDoneByInstance, { instanceId, status: historyStatus }, { initialNumItems: DONE_PAGE_SIZE });
  const deleteMission = useMutation(api.missions.deleteMission);
  const skipMission = useMutation(api.missions.skipMission);

  // An Agent whose Template declares no Mission type (the Source agent runs Jobs, the Recipe Agent generates
  // recipes) has nothing to create a Mission for.
  const runningAgents = agents?.filter((a) => a.status === "active") ?? [];
  const activeAgents = runningAgents.filter((a) => manifests.find((m) => m.id === a.templateId)?.missionTypes?.length);

  // `?create=1` opens Create Mission at once, as the Overview's Create mission does.
  const searchParams = useSearchParams();
  const [createOpen, setCreateOpen] = useState(() => searchParams?.get("create") === "1");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"newest" | "oldest">("newest");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<"delete" | "skip" | null>(null);
  const skippable = [...(missions ?? []), ...doneMissions].filter((m) => selected.has(m._id) && isSkippable(m)).map((m) => m._id as string);

  function stopSelecting() {
    setSelecting(false);
    setSelected(new Set());
  }

  function toggleSelected(missionId: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(missionId)) next.add(missionId);
      return next;
    });
  }

  function selectMany(missionIds: string[], checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of missionIds) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  // One mutation per Mission: each is checked on the server, so one refused
  // (a Run went live since) does not stop the others. Those that failed stay selected.
  async function applyToMissions(
    action: "delete" | "skip",
    ids: string[],
    mutate: (missionId: Id<"missions">) => Promise<unknown>,
    refusal: { verb: string; fallback: string },
  ) {
    setBusy(action);
    const results = await Promise.allSettled(ids.map((id) => mutate(id as Id<"missions">)));
    setBusy(null);
    const failed = ids.filter((_, i) => results[i]?.status === "rejected");
    // What the action did not apply to stays selected too.
    const left = [...selected].filter((id) => !ids.includes(id) || failed.includes(id));
    setSelected(new Set(left));
    if (left.length === 0) setSelecting(false);
    if (failed.length === 0) return;
    // Each distinct reason the server gave, once: a run in flight, a Mission of a Strategic Cycle...
    const reasons = new Set(
      results.flatMap((result) => (result.status === "rejected" ? [refusalMessage(result.reason, refusal.fallback)] : [])),
    );
    window.alert(`${failed.length} of ${ids.length} missions could not be ${refusal.verb}.\n${[...reasons].join("\n")}`);
  }

  async function handleDeleteSelected() {
    const ids = [...selected];
    if (!window.confirm(`Permanently delete ${ids.length} mission${ids.length === 1 ? "" : "s"} and all their runs?`)) return;
    await applyToMissions("delete", ids, (missionId) => deleteMission({ missionId }), { verb: "deleted", fallback: "A run may be in flight." });
  }

  async function handleSkipSelected() {
    const others = selected.size - skippable.length;
    const note = others > 0 ? ` ${others} other selected mission${others === 1 ? "" : "s"} cannot be skipped.` : "";
    if (!window.confirm(`Skip ${skippable.length} mission${skippable.length === 1 ? "" : "s"}?${note}`)) return;
    await applyToMissions("skip", skippable, (missionId) => skipMission({ missionId }), { verb: "skipped", fallback: "A run may be in flight." });
  }

  return (
    <div className="grid gap-8">
      <PageHeader
        title="Missions"
        description="Tasks you give your agents, from request to review and publication."
        action={
          <Button variant="glow" size="lg" type="button" onClick={() => setCreateOpen(true)}>
            <Plus />
            Create Mission
          </Button>
        }
      />

      <NoProviderNotice projectId={instanceId} />

      {missions !== undefined && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {COLUMNS.filter((col) => col.id !== "blocked" && col.id !== "done").map((col) => (
            <CountTile
              key={col.id}
              label={col.label}
              dotClassName={col.dot}
              value={missions.filter((m) => columnForMission(m.status) === col.id).length}
            />
          ))}
        </div>
      )}

      <CreateMissionDialog
        instanceId={instanceId}
        open={createOpen}
        onOpenChange={setCreateOpen}
        manifests={manifests}
        loading={agents === undefined || manifestsLoading}
        agents={activeAgents}
        hasRunningAgents={runningAgents.length > 0}
        agentImages={agentImages}
      />

      <section className="grid gap-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-end">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            {selecting ? (
              <>
                <span className="text-sm text-muted-foreground" aria-live="polite">
                  {selected.size} selected
                </span>
                <Button
                  variant="outline"
                  type="button"
                  loading={busy === "skip"}
                  disabled={skippable.length === 0 || busy !== null}
                  onClick={() => { void handleSkipSelected(); }}
                >
                  <SkipForward />
                  Skip{skippable.length > 0 ? ` (${skippable.length})` : ""}
                </Button>
                <Button
                  variant="destructive"
                  type="button"
                  loading={busy === "delete"}
                  disabled={selected.size === 0 || busy !== null}
                  onClick={() => { void handleDeleteSelected(); }}
                >
                  <Trash2 />
                  Delete{selected.size > 0 ? ` (${selected.size})` : ""}
                </Button>
                <Button variant="outline" type="button" disabled={busy !== null} onClick={stopSelecting}>
                  Cancel
                </Button>
              </>
            ) : (
              <Button variant="outline" type="button" onClick={() => setSelecting(true)}>
                <ListChecks />
                Select
              </Button>
            )}
            <SearchField value={query} onChange={setQuery} label="Search missions" placeholder="Search missions…" />
            <NativeSelect aria-label="Mission history" value={historyStatus} className="h-11 sm:w-44"
              onChange={(e) => setHistoryStatus(e.target.value === "skipped" ? "skipped" : "done")}>
              <option value="done">Done</option>
              <option value="skipped">Skipped</option>
            </NativeSelect>
            <NativeSelect
              aria-label="Sort missions"
              value={sort}
              onChange={(e) => setSort(e.target.value === "oldest" ? "oldest" : "newest")}
              className="h-11 sm:w-44"
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
            </NativeSelect>
          </div>
        </div>
        {missions === undefined ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <MissionKanbanBoard
            missions={missions}
            agents={new Map(manifests.map((m) => [m.id, { name: m.name, category: m.category, image: agentImages?.[m.id] }]))}
            projectId={instanceId}
            historyStatus={historyStatus}
            doneMissions={doneMissions}
            doneStatus={doneStatus}
            onLoadMoreDone={() => loadMoreDone(DONE_PAGE_SIZE)}
            query={query}
            sort={sort}
            selection={selecting ? { selected, onToggle: toggleSelected, onSelectMany: selectMany } : undefined}
          />
        )}
      </section>
    </div>
  );
}
