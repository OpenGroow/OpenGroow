// Display rules of Source Performance (ADR-102): the dashboard reads what OpenGroow derived and computes nothing.

export type SourcePerformance = {
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  engagementRate?: number;
  likeRate?: number;
  commentRate?: number;
  shareRate?: number;
  saveRate?: number;
};

const COUNTS = [
  { key: "views", label: "Views" },
  { key: "likes", label: "Likes" },
  { key: "comments", label: "Comments" },
  { key: "shares", label: "Shares" },
  { key: "saves", label: "Saves" },
] as const;

const RATES = [
  { key: "engagementRate", label: "Engagement Rate" },
  { key: "shareRate", label: "Share Rate" },
  { key: "saveRate", label: "Save Rate" },
  { key: "commentRate", label: "Comment Rate" },
  { key: "likeRate", label: "Like Rate" },
] as const;

/** Every count, a missing one `null` (unknown), never 0. */
export function performanceCounts(performance: SourcePerformance | undefined): Array<{ label: string; value: number | null }> {
  return COUNTS.map(({ key, label }) => ({ label, value: performance?.[key] ?? null }));
}

/** The rates OpenGroow could derive, in display order. */
export function performanceRates(performance: SourcePerformance | undefined): Array<{ label: string; value: number }> {
  return RATES.flatMap(({ key, label }) => (performance?.[key] === undefined ? [] : [{ label, value: performance[key] }]));
}

export const formatCount = (value: number): string => new Intl.NumberFormat("en-US").format(value);

/** A stored fraction as a percentage, never capped: 3 is "300%". */
export const formatRate = (value: number): string =>
  new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 }).format(value);
