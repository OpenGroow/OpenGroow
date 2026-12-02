import type { QueryCtx } from "./_generated/server.js";

// Read the stored native tool arguments within the Project identified by the authenticated token.

type Scope = { instanceId: string; templateId: string };

/** The manifest stored on one Run of the Project, as submitted; `manifest` is null for a Run not produced from one. */
export async function getProductionManifest(ctx: QueryCtx, scope: Scope, args: Record<string, unknown>) {
  const id = typeof args.runId === "string" ? ctx.db.normalizeId("runs", args.runId) : null;
  const run = id ? await ctx.db.get(id) : null;
  if (!run || run.instanceId !== scope.instanceId) throw new Error("Run not found.");
  return {
    runId: run._id as string,
    missionId: (run.missionId ?? null) as string | null,
    manifest: run.production?.manifest ?? null,
    submitAttempts: run.production?.submitAttempts ?? 0,
  };
}
