import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server.js";

// The persistence of a version 4 production on `runs.production` (ADR-094, #283): the complete native arguments, the
// idempotency key and the fingerprint of the Effective Tool Schema they were validated against, written BEFORE the
// submission. The claim, the lease and the failure counter are the ones of runs.ts.

/** What a submission needs of the Run: the arguments stored by a first attempt, or null when none was stored yet. */
export const nativeProductionState = internalQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, args) => {
    const production = (await ctx.db.get(args.runId))?.production;
    if (!production) return null;
    return {
      arguments: production.manifest as Record<string, unknown>,
      ...(production.idempotencyKey === undefined ? {} : { idempotencyKey: production.idempotencyKey }),
      ...(production.fingerprint === undefined ? {} : { fingerprint: production.fingerprint }),
      jobAttempts: production.jobAttempts ?? 1,
    };
  },
});

/**
 * Stores the exact arguments of the production before any call. Arguments already stored win: a retry after a crash sends
 * what the first attempt stored, with the same key. The fingerprint follows the schema they were last checked against.
 * Returns what is stored.
 */
export const storeNativeProduction = internalMutation({
  args: { runId: v.id("runs"), arguments: v.any(), idempotencyKey: v.optional(v.string()), fingerprint: v.string() },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) throw new Error(`Run not found: ${args.runId}`);
    if (run.production !== undefined) {
      if (run.production.fingerprint !== args.fingerprint) {
        await ctx.db.patch(args.runId, { production: { ...run.production, fingerprint: args.fingerprint }, updatedAt: Date.now() });
      }
      return { arguments: run.production.manifest as Record<string, unknown>, idempotencyKey: run.production.idempotencyKey };
    }
    await ctx.db.patch(args.runId, {
      production: {
        manifest: args.arguments,
        submitAttempts: 0,
        fingerprint: args.fingerprint,
        ...(args.idempotencyKey === undefined ? {} : { idempotencyKey: args.idempotencyKey }),
      },
      updatedAt: Date.now(),
    });
    // Read back, so that the first attempt sends the very bytes every later one will read.
    const stored = (await ctx.db.get(args.runId))!.production!;
    return { arguments: stored.manifest as Record<string, unknown>, idempotencyKey: stored.idempotencyKey };
  },
});

/** A reader that has not finished after this is taken for dead: the schema may be read again. */
const SCHEMA_REREAD_LEASE_MS = 2 * 60_000;

/**
 * A Run reads a tool schema again at most once (ADR-110). `read`: the caller does it. `done`: it was done, the stored
 * schema is this Run's fresh one. `busy`: another tick is reading it, nothing is decided on the stored copy.
 */
export const claimSchemaReread = internalMutation({
  args: { runId: v.id("runs") },
  handler: async (ctx, args): Promise<"read" | "done" | "busy"> => {
    const run = await ctx.db.get(args.runId);
    if (!run) throw new Error(`Run not found: ${args.runId}`);
    if (run.schemaReread?.done) return "done";
    if (run.schemaReread && Date.now() - run.schemaReread.startedAt < SCHEMA_REREAD_LEASE_MS) return "busy";
    await ctx.db.patch(args.runId, { schemaReread: { startedAt: Date.now(), done: false } });
    return "read";
  },
});

export const finishSchemaReread = internalMutation({
  args: { runId: v.id("runs") },
  handler: async (ctx, args): Promise<null> => {
    const run = await ctx.db.get(args.runId);
    if (run?.schemaReread) await ctx.db.patch(args.runId, { schemaReread: { ...run.schemaReread, done: true } });
    return null;
  },
});

/**
 * Marks that the holder of the lease is about to send the production call. Without declared idempotency a second send could
 * start a second paid production, so a Run already marked (a submitter that crashed or lost the answer) is `unknown` and
 * is never sent again. With declared idempotency a repeat is safe. `lost`: the lease is no longer this submitter's.
 */
export const markNativeSubmissionSending = internalMutation({
  args: { runId: v.id("runs"), claimedAt: v.number(), idempotent: v.boolean() },
  handler: async (ctx, args): Promise<"go" | "unknown" | "lost"> => {
    const run = await ctx.db.get(args.runId);
    if (!run?.production || run.status !== "running" || run.production.submitClaimedAt !== args.claimedAt) return "lost";
    if (!args.idempotent && run.production.sendingAt !== undefined) return "unknown";
    await ctx.db.patch(args.runId, { production: { ...run.production, sendingAt: Date.now() }, updatedAt: Date.now() });
    return "go";
  },
});
