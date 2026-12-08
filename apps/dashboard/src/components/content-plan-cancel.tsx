"use client";

import { useState } from "react";
import { Ban } from "lucide-react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { refusalMessage } from "@/src/lib/convex-error";

// Cancelling an approved Planned Content whose production has not started (ADR-100).

export function CancelContent({ contentId, title }: { contentId: string; title: string }) {
  const cancel = useMutation(api.planned_content_cancel.cancel);
  const [error, setError] = useState<string | null>(null);

  const confirmAndCancel = async () => {
    if (!window.confirm(`Cancel "${title}"? It will not be produced, and this cannot be undone.`)) return;
    setError(null);
    try {
      await cancel({ contentId: contentId as Id<"plannedContents"> });
    } catch (caught) {
      setError(refusalMessage(caught, "The content could not be cancelled."));
    }
  };

  return (
    <div className="grid gap-2">
      <Button type="button" size="sm" variant="outline" className="w-fit" onClick={() => void confirmAndCancel()}>
        <Ban aria-hidden="true" />
        Cancel content
      </Button>
      {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
