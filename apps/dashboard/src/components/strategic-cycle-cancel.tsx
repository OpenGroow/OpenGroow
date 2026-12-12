"use client";

import { useState } from "react";
import { Ban } from "lucide-react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";

// Cancellation of a Strategic Cycle (ADR-108, issue #422), from The Engine's Plan panel: an active or a scheduled
// cycle is cancelled from a confirmation dialog that lists what will stop and the posts already scheduled at a
// Publisher, which OpenGroow cannot revoke, with an optional note for the next planning.

type CycleView = { _id: string; number: number; status: string };
type Cycles = { active: CycleView | null; next: (CycleView & { hasDraft: boolean }) | null } | null | undefined;
type Preview = {
  number: number;
  status: "active" | "scheduled";
  missions: { missionId: string; name: string; status: string }[];
  contentsNotStarted: number;
  pendingPublications: number;
  scheduledPosts: { missionName: string; target: string; scheduledAt?: number; externalUrl?: string }[];
};

const MISSION_STATUS_LABELS: Record<string, string> = {
  todo: "To do", doing: "In progress", blocked: "Blocked", to_validate: "To validate", approved: "Approved", failed: "Failed",
};
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** What cancelling would stop, as the dialog lists it. */
function Consequences({ preview }: { preview: Preview }) {
  const { missions, contentsNotStarted, pendingPublications, scheduledPosts } = preview;
  return (
    <div className="grid gap-3 text-sm">
      <p className="m-0">
        The cycle and its Content Plan are cancelled. What was produced, published and measured is kept; nothing of this cycle restarts.
      </p>
      <section aria-label="Missions to stop" className="grid gap-1">
        <h3 className="m-0 text-sm font-medium">{missions.length === 0 ? "No Mission to stop" : `${plural(missions.length, "Mission", "Missions")} will be stopped`}</h3>
        {missions.length > 0 ? (
          <ul className="m-0 grid gap-0.5 pl-5">
            {missions.map((mission) => (
              <li key={mission.missionId}>
                {mission.name} <span className="text-muted-foreground">({MISSION_STATUS_LABELS[mission.status] ?? mission.status})</span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
      <p className="m-0">
        {plural(contentsNotStarted, "Planned Content", "Planned Contents")} not started will never be produced.
        {pendingPublications > 0 ? ` ${plural(pendingPublications, "Publication", "Publications")} not yet sent will be cancelled.` : ""}
      </p>
      {scheduledPosts.length > 0 ? (
        <section aria-label="Posts already scheduled" className="grid gap-1 rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2">
          <h3 className="m-0 text-sm font-medium">{plural(scheduledPosts.length, "post is", "posts are")} already scheduled at a Publisher</h3>
          <p className="m-0">OpenGroow cannot remove them: delete {scheduledPosts.length === 1 ? "it" : "them"} yourself at the Publisher, or {scheduledPosts.length === 1 ? "it" : "they"} will go out.</p>
          <ul className="m-0 grid gap-0.5 pl-5">
            {scheduledPosts.map((post, index) => (
              <li key={`${post.target}-${index}`}>
                {post.missionName} on {post.target}
                {post.scheduledAt !== undefined ? `, ${new Date(post.scheduledAt).toLocaleString()}` : ""}
                {post.externalUrl ? ` (${post.externalUrl})` : ""}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function CancelCycleDialog({ cycle, onClose }: { cycle: CycleView; onClose: () => void }) {
  const cycleId = cycle._id as Id<"strategicCycles">;
  const preview = useQuery(api.strategic_cycles.cancellationPreview, { cycleId }) as Preview | null | undefined;
  const cancel = useMutation(api.strategic_cycles.cancel);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function confirm(): Promise<void> {
    setPending(true);
    setRefusal(null);
    try {
      await cancel({ cycleId, ...(note.trim() ? { note: note.trim() } : {}) });
      onClose();
    } catch (error) {
      setRefusal(extractConvexErrorMessage(error, "The cycle could not be cancelled."));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cancel Cycle #{cycle.number}?</DialogTitle>
          <DialogDescription>This cannot be undone: a cancelled cycle is never restarted.</DialogDescription>
        </DialogHeader>
        {preview ? <Consequences preview={preview} /> : <p className="m-0 text-sm text-muted-foreground">{preview === null ? "This cycle can no longer be cancelled." : "Loading what will stop…"}</p>}
        <label className="grid gap-1 text-sm">
          <span>Note for the next planning (optional)</span>
          <Textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={2000} placeholder="Why it was cancelled, what to do differently" disabled={pending} />
        </label>
        {refusal ? (
          <p role="alert" className="m-0 text-sm text-destructive">
            {refusal}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
            Keep the cycle
          </Button>
          <Button type="button" variant="destructive" disabled={pending || !preview} loading={pending} onClick={() => void confirm()}>
            Cancel Cycle #{cycle.number}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A "Cancel" button for each cancellable cycle of the Project: the active one and the scheduled one. */
export function CancelCycleButtons({ instanceId }: { instanceId: string }) {
  const cycles = useQuery(api.strategic_cycles.current, { instanceId }) as Cycles;
  const [cancelling, setCancelling] = useState<CycleView | null>(null);
  if (!cycles) return null;
  const cancellable = [cycles.active, cycles.next?.status === "scheduled" ? cycles.next : null].filter((cycle): cycle is CycleView => cycle !== null);
  if (cancellable.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {cancellable.map((cycle) => (
        <Button key={cycle._id} type="button" variant="outline" size="sm" onClick={() => setCancelling(cycle)}>
          <Ban aria-hidden="true" />
          Cancel Cycle #{cycle.number}
        </Button>
      ))}
      {cancelling ? <CancelCycleDialog cycle={cancelling} onClose={() => setCancelling(null)} /> : null}
    </div>
  );
}
