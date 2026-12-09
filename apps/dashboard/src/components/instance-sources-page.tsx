"use client";

import { use, useState } from "react";
import Link from "next/link";
import { refusalMessage } from "@/src/lib/convex-error";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import { Ban, CircleCheck, CircleX, ExternalLink, Layers, ListChecks, Plus, Trash2, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatSourceDate, SourcePipelinePill } from "@/src/components/source-status-pill";
import { isWebUrl } from "@/src/lib/web-url";
import { PageHeader } from "@/components/opengroow/page-header";
import { StatTile } from "@/components/opengroow/stat-tile";
import { Card } from "@/components/ui/card";
import { FormatBadge, SourceThumbnail, useSourcePlatforms, useThumbnailRequests, type SourcePlatform } from "@/src/components/source-visuals";
import { agentLabel } from "@/src/lib/mission-type";
import type { SourcePerformance } from "@/src/lib/source-performance";
import { isFiltered, SourceExplorationControls, SourceViews, useExploredSources, type SourceExploration, type SourceSort } from "@/src/components/source-exploration";
import { cn } from "@/lib/utils";

// Matches the server's `COUNT_CAP` (`sources.counts`): a status with that many Sources shows "5000+".
const COUNT_CAP = 5000;

type Props = {
  params: Promise<{ instanceId: string }>;
};

export function InstanceSourcesPage({ params }: Props) {
  const { instanceId } = use(params);
  return <InstanceSourcesContent instanceId={decodeURIComponent(instanceId)} />;
}

// `_id` stays a plain string so fixtures stay lightweight.
type SourceRow = Pick<
  Doc<"sources">,
  | "label"
  | "family"
  | "status"
  | "origin"
  | "templateId"
  | "createdAt"
  | "marketing"
  | "excluded"
  | "sourceId"
  | "analysis"
  | "thumbnailTriedAt"
> & { _id: string; thumbnailUrl?: string | null; performance?: SourcePerformance };

const PAGE_SIZE = 50;

const TOOLBAR_SELECT = "h-11 sm:w-44";

export function InstanceSourcesContent({ instanceId }: { instanceId: string }) {
  const [addSourceOpen, setAddSourceOpen] = useState(false);
  const [exploration, setExploration] = useState<SourceExploration>({});
  const { results: sources, loading, hasMore, loadingMore, loadMore } = useExploredSources<SourceRow>(
    api.sources.listByInstance,
    { instanceId, ...exploration },
    PAGE_SIZE,
  );
  // The real numbers, from the server: the rows loaded so far only count what "Load more" has fetched.
  const totals = useQuery(api.sources.counts, { instanceId });
  const shown = (value: number): number | string => (totals?.capped && value >= COUNT_CAP ? `${value}+` : value);
  const selection = useSourceSelection(sources);
  useThumbnailRequests(instanceId, sources);
  const platformFor = useSourcePlatforms(instanceId);
  const empty = !loading && sources.length === 0;

  return (
    <div className="grid gap-8">
      <PageHeader
        title="Sources"
        description="What your agents spotted out there: social posts, keywords and other signals, with the performance they were observed with."
        action={<Button type="button" onClick={() => setAddSourceOpen(true)}><Plus className="size-4" />Add source</Button>}
      />

      {empty && !isFiltered(exploration) ? (
        <p className="text-sm text-muted-foreground">No Sources yet.</p>
      ) : (
        <>
          {totals ? (
            <section aria-label="Source counts" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
              <StatTile icon={Layers} label="Total sources" value={shown(totals.total)} tone="visual" />
              <StatTile icon={RotateCw} label="Processing" value={shown(totals.processing)} tone="research" />
              <StatTile icon={CircleCheck} label="Ready" value={shown(totals.ready)} tone="engagement" />
              <StatTile icon={CircleX} label="Failed" value={shown(totals.failed)} tone="error" />
              <StatTile icon={Ban} label="Unavailable" value={shown(totals.unavailable)} />
            </section>
          ) : null}

          <section aria-label="All sources" className="grid gap-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap lg:justify-end">
              <SourceExplorationControls instanceId={instanceId} value={exploration} onChange={setExploration} className={TOOLBAR_SELECT} />
              <SelectButton selection={selection} />
            </div>

            <SelectionBar selection={selection} />

            {loading ? (
              <p className="text-sm text-muted-foreground">Loading…</p>
            ) : empty ? (
              <p className="text-sm text-muted-foreground">No Sources match these filters.</p>
            ) : (
              <ul className={GALLERY}>
                {sources.map((source) => (
                  <SourceCard
                    key={source._id}
                    source={source}
                    instanceId={instanceId}
                    platform={platformFor(source)}
                    sort={exploration.sort}
                    selecting={selection.selecting}
                    selected={selection.selected.has(source._id)}
                    onToggle={() => selection.toggleOne(source._id)}
                  />
                ))}
              </ul>
            )}

            {hasMore ? (
              <div className="flex justify-end">
                <Button type="button" variant="outline" disabled={loadingMore} onClick={loadMore}>
                  Load more
                </Button>
              </div>
            ) : null}
          </section>
        </>
      )}

      <DeleteSourcesDialog selection={selection} />
      <AddSourceDialog instanceId={instanceId} open={addSourceOpen} onOpenChange={setAddSourceOpen} />
    </div>
  );
}

function AddSourceDialog({ instanceId, open, onOpenChange }: { instanceId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const submitLink = useAction(api.manual_source_link_node.submitLink);
  const [url, setUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [existingSourceId, setExistingSourceId] = useState<string | null>(null);

  function changeOpen(next: boolean) {
    onOpenChange(next);
    if (!next) {
      setError(null);
      setExistingSourceId(null);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setExistingSourceId(null);
    setSubmitting(true);
    try {
      const submission = await submitLink({ instanceId, url: url.trim() });
      if (submission.duplicate) {
        setExistingSourceId(submission.sourceId);
        return;
      }
      changeOpen(false);
      setUrl("");
    } catch (reason) {
      setError(refusalMessage(reason, "Could not add this Source."));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent>
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Add source</DialogTitle>
            <DialogDescription>Paste the URL of a publication.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 py-4">
            <Label htmlFor="manual-source-url">Publication URL</Label>
            <Input
              id="manual-source-url"
              type="url"
              required
              autoFocus
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://…"
              aria-invalid={Boolean(error)}
            />
            {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
            {existingSourceId ? <p role="status" className="m-0 text-sm">This publication is already in your Project. <Link className="underline" href={`/projects/${encodeURIComponent(instanceId)}/sources/${encodeURIComponent(existingSourceId)}`}>View existing Source</Link>.</p> : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => changeOpen(false)}>Cancel</Button>
            <Button type="submit" loading={submitting}>Add source</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Select mode: checkboxes on every row, then one permanent deletion; `visible` is the list on screen. */
function useSourceSelection(visible: SourceRow[]) {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const removeMany = useMutation(api.sources.removeMany);
  // Only what is on screen can be deleted: a filter never hides a selected row from the count.
  const selectedVisible = visible.filter((source) => selected.has(source._id));
  const allVisibleSelected = visible.length > 0 && selectedVisible.length === visible.length;

  return {
    selecting,
    selected,
    selectedVisible,
    allVisibleSelected,
    confirming,
    deleting,
    deleteError,
    setConfirming,
    toggleSelecting(): void {
      setSelecting((on) => !on);
      setSelected(new Set());
      setDeleteError(null);
    },
    toggleOne(id: string): void {
      setSelected((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    toggleAllVisible(): void {
      setSelected(allVisibleSelected ? new Set() : new Set(visible.map((source) => source._id)));
    },
    askToDelete(): void {
      setDeleteError(null);
      setConfirming(true);
    },
    async deleteSelected(): Promise<void> {
      setDeleting(true);
      setDeleteError(null);
      try {
        const ids = selectedVisible.map((source) => source._id as Id<"sources">);
        // One call per chunk: the server caps how many Sources a single deletion takes.
        for (let i = 0; i < ids.length; i += DELETE_CHUNK) {
          await removeMany({ sourceIds: ids.slice(i, i + DELETE_CHUNK) });
        }
        setConfirming(false);
        setSelected(new Set());
        setSelecting(false);
      } catch (err) {
        setDeleteError(err instanceof Error ? err.message : "Could not delete the Sources.");
      } finally {
        setDeleting(false);
      }
    },
  };
}

type SourceSelection = ReturnType<typeof useSourceSelection>;

function SelectButton({ selection }: { selection: SourceSelection }) {
  return (
    <Button type="button" variant={selection.selecting ? "secondary" : "outline"} className="h-11" onClick={selection.toggleSelecting}>
      <ListChecks />
      {selection.selecting ? "Done" : "Select"}
    </Button>
  );
}

function SelectionBar({ selection }: { selection: SourceSelection }) {
  const { selectedVisible, allVisibleSelected } = selection;
  if (!selection.selecting) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-5 py-3">
      <label className="flex items-center gap-3 text-sm text-foreground">
        <Checkbox
          checked={allVisibleSelected}
          indeterminate={selectedVisible.length > 0 && !allVisibleSelected}
          onCheckedChange={selection.toggleAllVisible}
          aria-label="Select all shown sources"
        />
        {selectedVisible.length === 0 ? "Select all shown" : `${selectedVisible.length} selected`}
      </label>
      <Button type="button" variant="destructive" disabled={selectedVisible.length === 0} onClick={selection.askToDelete}>
        <Trash2 />
        Delete{selectedVisible.length > 0 ? ` (${selectedVisible.length})` : ""}
      </Button>
    </div>
  );
}

function DeleteSourcesDialog({ selection }: { selection: SourceSelection }) {
  const { selectedVisible, deleting, deleteError } = selection;
  return (
    <Dialog
      open={selection.confirming}
      onOpenChange={(open) => {
        if (!deleting) selection.setConfirming(open);
      }}
      disablePointerDismissal={deleting}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Delete {selectedVisible.length} {selectedVisible.length === 1 ? "Source" : "Sources"}?
          </DialogTitle>
          <DialogDescription>
            This is permanent. Missions already created from these Sources are kept. The same post can show up again as a
            new Source if an Agent captures it again.
          </DialogDescription>
        </DialogHeader>
        {deleteError ? (
          <p role="alert" className="m-0 rounded-xl bg-destructive/10 px-4 py-3 text-sm leading-6 text-destructive">
            {deleteError}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={deleting} onClick={() => selection.setConfirming(false)}>
            Cancel
          </Button>
          <Button type="button" variant="destructive" disabled={deleting} onClick={() => void selection.deleteSelected()}>
            {deleting ? "Deleting…" : "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Matches the server's `MAX_SOURCES_PER_REMOVAL`. */
const DELETE_CHUNK = 100;

const GALLERY = "grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";

/**
 * A Source in the gallery: its image, then its title with the format below (never over the image, which
 * often carries text of its own), then its views (and the rate it is sorted by), status, Agent and date.
 */
function SourceCard({
  source,
  instanceId,
  platform,
  selecting,
  selected,
  onToggle,
  sort,
}: {
  source: SourceRow;
  instanceId: string;
  platform?: SourcePlatform;
  selecting: boolean;
  selected: boolean;
  onToggle: () => void;
  sort?: SourceSort;
}) {
  // What the Source teaches is the most readable title; the origin is the fallback.
  const title = source.marketing.summary ?? source.origin;
  return (
    <li>
      <Card
        className={cn(
          "relative flex h-full cursor-pointer flex-col gap-3 p-2 transition-colors hover:bg-surface-raised has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring",
          selected && "ring-2 ring-primary",
        )}
      >
        <div className="relative aspect-[4/5] overflow-hidden rounded-xl bg-muted">
          <SourceThumbnail source={source} className="size-full rounded-none" />
          {selecting ? (
            <div className="absolute left-2 top-2 z-10 rounded bg-background/90 p-1">
              <Checkbox checked={selected} onCheckedChange={onToggle} aria-label={`Select ${title}`} />
            </div>
          ) : null}
          {isWebUrl(source.origin) ? (
            <Button
              variant="outline"
              size="icon"
              className="absolute right-2 top-2 z-10 size-8 bg-background/90"
              nativeButton={false}
              render={<a href={source.origin} target="_blank" rel="noreferrer" aria-label="Open original" />}
            >
              <ExternalLink />
            </Button>
          ) : null}
        </div>
        <div className="grid min-w-0 gap-1 px-1 pb-1">
          <Link
            href={`/projects/${encodeURIComponent(instanceId)}/sources/${encodeURIComponent(source._id)}`}
            title={title}
            className="m-0 line-clamp-2 text-sm font-semibold text-foreground outline-none after:absolute after:inset-0 after:content-['']"
            onClick={(event) => {
              // In select mode the whole card toggles; it never opens the Source.
              if (!selecting) return;
              event.preventDefault();
              onToggle();
            }}
          >
            {title}
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <FormatBadge source={source} platform={platform} />
          </div>
          <SourceViews performance={source.performance} sort={sort} />
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <SourcePipelinePill source={source} />
            <span className="truncate">{agentLabel(source.templateId)}</span>
            <span className="tabular-nums">{formatSourceDate(source.createdAt)}</span>
          </div>
        </div>
      </Card>
    </li>
  );
}
