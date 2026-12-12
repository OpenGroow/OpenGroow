"use client";

import { useState, type ReactNode } from "react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";

// Reject and Regenerate on a draft Content Plan (ADR-108, issue #418): each from a confirmation with an optional User
// note that the next planning of the same preparation receives.

type Props = { planId: string; cycleNumber?: number; onClose: () => void; onDone?: () => void };

function NoteDialog({ title, description, confirm, pending, refusal, note, onNote, onSubmit, onClose, children }: {
  title: string; description: string; confirm: string; pending: boolean; refusal: string | null; note: string;
  onNote: (note: string) => void; onSubmit: () => void; onClose: () => void; children?: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
        <label className="grid gap-1 text-sm">
          <span>Note for the next planning (optional)</span>
          <Textarea value={note} onChange={(event) => onNote(event.target.value)} maxLength={2000} placeholder="What to do differently" disabled={pending} />
        </label>
        {refusal ? (
          <p role="alert" className="m-0 text-sm text-destructive">
            {refusal}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={pending} loading={pending} onClick={onSubmit}>
            {confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const noteArg = (note: string) => (note.trim() ? { note: note.trim() } : {});
const cycleLabel = (cycleNumber?: number) => (cycleNumber !== undefined ? ` of Cycle #${cycleNumber}` : "");

/** Regenerate draft: the draft is replaced and Content Planning plans the cycle again with the current configuration. */
export function RegenerateDraftDialog({ planId, cycleNumber, onClose, onDone }: Props) {
  const regenerate = useMutation(api.strategic_cycles.regenerate);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  async function submit(): Promise<void> {
    setPending(true);
    setRefusal(null);
    try {
      await regenerate({ planId: planId as Id<"contentPlans">, ...noteArg(note) });
      onDone?.();
      onClose();
    } catch (error) {
      setRefusal(extractConvexErrorMessage(error, "The draft could not be regenerated."));
    } finally {
      setPending(false);
    }
  }
  return (
    <NoteDialog
      title={`Regenerate the draft${cycleLabel(cycleNumber)}?`}
      description="This draft is replaced: Content Planning plans the cycle again with the current configuration. Your edits to this draft are lost."
      confirm="Regenerate" pending={pending} refusal={refusal} note={note} onNote={setNote} onSubmit={() => void submit()} onClose={onClose}
    />
  );
}

/** Reject plan: the cycle stays in preparation without a draft and nothing is generated until the user plans again. */
export function RejectPlanDialog({ planId, cycleNumber, onClose, onDone }: Props) {
  const reject = useMutation(api.content_plan_decision.reject);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  async function submit(): Promise<void> {
    setPending(true);
    setRefusal(null);
    try {
      const result = await reject({ planId: planId as Id<"contentPlans">, ...noteArg(note) });
      if (!result.ok) {
        setRefusal(result.message);
        return;
      }
      onDone?.();
      onClose();
    } catch (error) {
      setRefusal(extractConvexErrorMessage(error, "The decision could not be saved."));
    } finally {
      setPending(false);
    }
  }
  return (
    <NoteDialog
      title={`Reject the plan${cycleLabel(cycleNumber)}?`}
      description="The cycle stays in preparation without a draft. Nothing is generated until you plan it again."
      confirm="Reject" pending={pending} refusal={refusal} note={note} onNote={setNote} onSubmit={() => void submit()} onClose={onClose}
    />
  );
}
