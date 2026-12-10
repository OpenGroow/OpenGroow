"use client";

import * as React from "react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";

// Delete Creative Families from the Library (ADR-082). Their Sources are kept
// and become unclassified. The server unassigns at most 100 Sources per call;
// this repeats the call until the family is gone, and running it again after
// an interruption resumes.

type DeleteStep = { unassigned: number; remaining: number };
export type DeletableFamily = { _id: string; name: string };

/** Calls `step` until the server reports nothing left; returns the Sources unassigned. */
export async function runDelete(step: () => Promise<DeleteStep>): Promise<number> {
  let unassigned = 0;
  for (;;) {
    const result = await step();
    unassigned += result.unassigned;
    if (result.remaining === 0) return unassigned;
  }
}

export function DeleteFamiliesDialog({
  instanceId,
  families,
  onClose,
  onDone,
}: {
  instanceId: string;
  families: DeletableFamily[];
  onClose: () => void;
  onDone: () => void;
}) {
  const remove = useMutation(api.creative_family_delete.remove);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const label = `${families.length} ${families.length === 1 ? "family" : "families"}`;

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      for (const family of families) {
        await runDelete(() => remove({ instanceId, familyId: family._id as Id<"creativeFamilies"> }));
      }
      onDone();
      onClose();
    } catch (e) {
      setError(extractConvexErrorMessage(e, "The deletion failed. Run it again to resume."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(next) => (!next && !busy ? onClose() : undefined)} disablePointerDismissal={busy}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {label}</DialogTitle>
          <DialogDescription>
            Deletes {families.map((f) => f.name).join(", ")}. Their Sources are kept and become unclassified. This cannot be undone.
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="m-0 rounded-xl bg-destructive/10 px-4 py-3 text-sm leading-6 text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" variant="destructive" disabled={busy} onClick={confirm}>
            {busy ? "Deleting…" : error ? "Resume deletion" : "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
