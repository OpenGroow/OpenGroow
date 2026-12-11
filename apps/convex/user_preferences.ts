import { v } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server.js";

// The onboarding's outcome per user identity (PRD onboarding-and-marketing-loop §4, issue #404).

const onboardingOutcome = v.union(v.literal("completed"), v.literal("skipped"));

async function callerId(ctx: QueryCtx): Promise<string> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new Error("Authentication required");
  return identity.tokenIdentifier;
}

async function preferencesOf(ctx: QueryCtx, userId: string) {
  return await ctx.db
    .query("userPreferences")
    .withIndex("by_user_id", (q) => q.eq("userId", userId))
    .unique();
}

/** How the caller ended the onboarding, or `null` when they have not yet. */
export const onboarding = query({
  args: {},
  handler: async (ctx) => (await preferencesOf(ctx, await callerId(ctx)))?.onboarding ?? null,
});

/** Records how the onboarding ended. The first outcome stays: a replay writes nothing. */
export const recordOnboarding = mutation({
  args: { outcome: onboardingOutcome },
  handler: async (ctx, args) => {
    const userId = await callerId(ctx);
    if (await preferencesOf(ctx, userId)) return null;
    await ctx.db.insert("userPreferences", { userId, onboarding: { outcome: args.outcome, at: Date.now() } });
    return null;
  },
});
