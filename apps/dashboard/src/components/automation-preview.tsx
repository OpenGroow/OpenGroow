"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { refusalMessage } from "@/src/lib/convex-error";

// What a change of automation or of its settings would start at once, to be confirmed (ADR-100).

type WouldStart = { _id: string; title: string; plannedAt: string; publicationAt: number };
export type AutomationChange = { ok: true } | { ok: false; wouldStart: WouldStart[] };
/** What the user saw and left out; empty on the first attempt. */
export type Confirmation = { seen?: string[]; exclude?: string[] };

/**
 * Applies a change through `apply`, showing the dialog for as long as the server answers with a list. `onApplied` and
 * `onRefused` report the outcome.
 */
export function useConfirmedChange(
  apply: (confirmation: Confirmation) => Promise<AutomationChange>,
  { onApplied, onRefused }: { onApplied?: () => void; onRefused: (message: string) => void },
) {
  const [wouldStart, setWouldStart] = useState<WouldStart[] | null>(null);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [pending, setPending] = useState(false);

  const close = () => {
    setWouldStart(null);
    setExcluded([]);
  };

  async function submit(confirmation: Confirmation): Promise<void> {
    setPending(true);
    try {
      const change = await apply(confirmation);
      if (change.ok) {
        close();
        onApplied?.();
      } else {
        setWouldStart(change.wouldStart);
      }
    } catch (error: unknown) {
      close();
      onRefused(refusalMessage(error, "The change could not be saved."));
    } finally {
      setPending(false);
    }
  }

  const dialog = wouldStart ? (
    <Dialog open onOpenChange={(open) => (open ? null : close())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>These contents would start now</DialogTitle>
          <DialogDescription>
            Untick a content to keep it out of automatic starts for good. You can still start it by hand.
          </DialogDescription>
        </DialogHeader>
        <ul className="m-0 grid max-h-[50vh] list-none gap-3 overflow-y-auto p-0">
          {wouldStart.map((content) => (
            <li key={content._id}>
              <label className="flex items-start gap-3 text-sm">
                <Checkbox
                  checked={!excluded.includes(content._id)}
                  onCheckedChange={(checked) =>
                    setExcluded((ids) => (checked ? ids.filter((id) => id !== content._id) : [...ids, content._id]))
                  }
                />
                <span className="grid">
                  <span className="font-medium">{content.title}</span>
                  <span className="text-muted-foreground">
                    Publication {new Date(content.publicationAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={pending}
            onClick={() => void submit({ seen: wouldStart.map((content) => content._id), exclude: excluded })}
          >
            Confirm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  ) : null;

  return { submit: () => submit({}), pending, dialog };
}
