import { v, type Infer } from "convex/values";
import type { Doc } from "./_generated/dataModel.js";
import { engagementCountsOf } from "./sources_social.js";

// Source Performance (ADR-102): the counts a Source collected and the rates derived from them over views. OpenGroow
// derives it from `analysis` on every write of `analysis`; an Agent never writes it. Missing is never zero.

export const sourcePerformanceV = v.object({
  views: v.optional(v.number()),
  likes: v.optional(v.number()),
  comments: v.optional(v.number()),
  shares: v.optional(v.number()),
  saves: v.optional(v.number()),
  // Fractions, never capped: a rate above 1 is kept.
  engagementRate: v.optional(v.number()),
  likeRate: v.optional(v.number()),
  commentRate: v.optional(v.number()),
  shareRate: v.optional(v.number()),
  saveRate: v.optional(v.number()),
});

export type SourcePerformance = Infer<typeof sourcePerformanceV>;

/** The only computation of Source Performance. A rate exists only when views are positive and its count is known; the
 * Engagement Rate needs all four interactions. */
export function sourcePerformanceOf(analysis: unknown): SourcePerformance {
  const { viewCount: views, likeCount: likes, commentCount: comments, shareCount: shares, saveCount: saves } = engagementCountsOf({ analysis });
  const counts = { views, likes, comments, shares, saves };
  const performance: SourcePerformance = {};
  for (const [key, value] of Object.entries(counts)) if (value !== undefined) performance[key as keyof typeof counts] = value;
  if (views === undefined || views <= 0) return performance;
  const rate = (count: number | undefined) => (count === undefined ? undefined : count / views);
  const rates = {
    engagementRate:
      likes !== undefined && comments !== undefined && shares !== undefined && saves !== undefined ? (likes + comments + shares + saves) / views : undefined,
    likeRate: rate(likes),
    commentRate: rate(comments),
    shareRate: rate(shares),
    saveRate: rate(saves),
  };
  for (const [key, value] of Object.entries(rates)) if (value !== undefined) performance[key as keyof typeof rates] = value;
  return performance;
}

/** The counts already collected on a Source: a later write of `analysis` may fill a missing one, never change these. */
export function storedCountsOf(source: Pick<Doc<"sources">, "analysis">): Record<string, number> {
  return Object.fromEntries(Object.entries(engagementCountsOf(source)).filter(([, value]) => value !== undefined)) as Record<string, number>;
}
