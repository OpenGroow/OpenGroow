"use client";

import { use, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { COLUMNS, columnForMission, MissionKanbanBoard } from "./mission-kanban-board";
import { CreateMissionDialog } from "./create-mission-dialog";
import { useProjectManifests } from "@/src/hooks/use-project-manifests";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { PageHeader } from "@/components/opengroow/page-header";
import { NoProviderNotice } from "@/src/components/no-provider-notice";
import { CountTile } from "@/components/opengroow/count-tile";
import { SearchField } from "@/components/opengroow/filter-bar";
import { ListChecks, Plus, Trash2 } from "lucide-react";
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
  const [deleting, setDeleting] = useState(false);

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

  // One `deleteMission` per Mission: each is checked on the server, so one refused
  // (a Run went live since) does not stop the others. Those that failed stay selected.
  async function handleDeleteSelected() {
    const ids = [...selected];
    if (!window.confirm(`Permanently delete ${ids.length} mission${ids.length === 1 ? "" : "s"} and all their runs?`)) return;
    setDeleting(true);
    const results = await Promise.allSettled(ids.map((id) => deleteMission({ missionId: id as Id<"missions"> })));
    setDeleting(false);
    const failed = ids.filter((_, i) => results[i]?.status === "rejected");
    setSelected(new Set(failed));
    if (failed.length === 0) {
      setSelecting(false);
      return;
    }
    // Each distinct reason the server gave, once: a run in flight, a Mission of a Strategic Cycle...
    const reasons = new Set(
      results.flatMap((result) => (result.status === "rejected" ? [refusalMessage(result.reason, "A run may be in flight.")] : [])),
    );
    window.alert(`${failed.length} of ${ids.length} missions could not be deleted.\n${[...reasons].join("\n")}`);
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
                  variant="destructive"
                  type="button"
                  loading={deleting}
                  disabled={selected.size === 0}
                  onClick={() => { void handleDeleteSelected(); }}
                >
                  <Trash2 />
                  Delete{selected.size > 0 ? ` (${selected.size})` : ""}
                </Button>
                <Button variant="outline" type="button" disabled={deleting} onClick={stopSelecting}>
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
