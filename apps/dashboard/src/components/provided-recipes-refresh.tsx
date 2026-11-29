"use client";

import { useState } from "react";
import { useAction } from "convex/react";
import { api } from "@convex/_generated/api";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";
import { refreshSummary } from "@/src/lib/recipe-origin";

type Result = { tone: "ok" | "failed"; text: string };

/**
 * Re-reads the catalogue of a Template's production server now (ADR-093). Shows the last result: what changed, that
 * nothing did, or the failure with its MCP error class (a failure leaves the recipes as they were).
 */
export function ProvidedRecipesRefresh({ instanceId, templateId, templateName }: { instanceId: string; templateId: string; templateName: string }) {
  const refresh = useAction(api.provided_recipes_node.refresh);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  async function handleRefresh() {
    setPending(true);
    try {
      const outcome = await refresh({ instanceId, templateId });
      setResult(
        outcome.ok
          ? { tone: "ok", text: refreshSummary(outcome) }
          : { tone: "failed", text: `Refresh failed (${outcome.errorClass}): ${outcome.reason}. The recipes are unchanged.` },
      );
    } catch (e) {
      setResult({ tone: "failed", text: `Could not refresh the recipes: ${extractConvexErrorMessage(e, "unknown error")}. They are unchanged.` });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" variant="outline" size="sm" loading={pending} onClick={() => void handleRefresh()} aria-label={`Refresh the recipes of ${templateName}`}>
        <RefreshCw className="size-4" />
        Refresh
      </Button>
      <span className="text-sm text-muted-foreground">{`Recipes provided by ${templateName}`}</span>
      {result ? (
        <p data-testid="refresh-result" role={result.tone === "failed" ? "alert" : "status"} className={result.tone === "failed" ? "m-0 text-sm text-destructive" : "m-0 text-sm text-muted-foreground"}>
          {result.text}
        </p>
      ) : null}
    </div>
  );
}
