import type { Doc } from "@convex/_generated/dataModel";

/**
 * The Production Manifest OpenGroow assembled and stored on a Run (ADR-092), shown as stored and read-only:
 * a Publication can be traced to what was produced. Nothing for a Run that was not produced from a manifest.
 */
export function ProductionManifestView({ production }: { production: Doc<"runs">["production"] }) {
  if (production === undefined) return null;
  return (
    <details className="rounded-xl border border-border bg-muted px-3 py-2" data-testid="production-manifest">
      <summary className="cursor-pointer text-xs font-semibold text-muted-foreground">Production Manifest</summary>
      <pre className="m-0 mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
        {JSON.stringify(production.manifest, null, 2)}
      </pre>
    </details>
  );
}
