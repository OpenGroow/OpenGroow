import { describe, expect, it } from "vitest";
import { sourcePerformanceOf } from "../source_performance";

// ADR-102: Source Performance is derived from the counts collected in `analysis`; missing is never zero.

describe("sourcePerformanceOf", () => {
  it("keeps the counts and derives every rate over views", () => {
    expect(sourcePerformanceOf({ viewCount: 1000, likeCount: 50, commentCount: 10, shareCount: 20, saveCount: 20, hook: "x" })).toEqual({
      views: 1000, likes: 50, comments: 10, shares: 20, saves: 20,
      engagementRate: 0.1, likeRate: 0.05, commentRate: 0.01, shareRate: 0.02, saveRate: 0.02,
    });
  });

  it("keeps a zero count, distinct from an absent one", () => {
    expect(sourcePerformanceOf({ viewCount: 200, likeCount: 0 })).toEqual({ views: 200, likes: 0, likeRate: 0 });
  });

  it("gives no rate when views are 0 or absent", () => {
    expect(sourcePerformanceOf({ viewCount: 0, likeCount: 5, commentCount: 1, shareCount: 1, saveCount: 1 })).toEqual({
      views: 0, likes: 5, comments: 1, shares: 1, saves: 1,
    });
    expect(sourcePerformanceOf({ likeCount: 5, commentCount: 1, shareCount: 1, saveCount: 1 })).toEqual({ likes: 5, comments: 1, shares: 1, saves: 1 });
  });

  it("gives no Engagement Rate when one interaction is missing, and keeps the other rates", () => {
    expect(sourcePerformanceOf({ viewCount: 100, likeCount: 10, commentCount: 2, shareCount: 4 })).toEqual({
      views: 100, likes: 10, comments: 2, shares: 4, likeRate: 0.1, commentRate: 0.02, shareRate: 0.04,
    });
  });

  it("keeps a rate above 100 %", () => {
    expect(sourcePerformanceOf({ viewCount: 10, likeCount: 30, commentCount: 0, shareCount: 0, saveCount: 0 })).toMatchObject({ engagementRate: 3, likeRate: 3 });
  });

  it("is empty for an analysis without counts", () => {
    expect(sourcePerformanceOf({ hook: "x" })).toEqual({});
    expect(sourcePerformanceOf(undefined)).toEqual({});
  });
});
