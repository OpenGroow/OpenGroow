import type { LoopMetric } from "@opengroow/protocol/loop-view";

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

/** `N+` when the read stopped at its limit. */
export const metricValue = ({ value, capped }: LoopMetric) => `${compact.format(value)}${capped ? "+" : ""}`;
export const formatDay = (timestamp: number) => day.format(timestamp);

/** The figure a phase is summed up by: the first one there is something in. */
export const headlineMetric = (metrics: LoopMetric[]): LoopMetric | undefined => metrics.find((metric) => metric.value > 0) ?? metrics[0];

const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });
const calendarDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** A `YYYY-MM-DD` day, whatever the browser's timezone. */
export const formatCalendarDay = (date: string) => calendarDay.format(new Date(`${date}T00:00:00Z`));

/** `—` when nothing was read, which is not zero. */
export const providerValue = (value: number | null, format: "number" | "percent" | "duration") => {
  if (value === null) return "—";
  if (format === "percent") return percent.format(value);
  return format === "duration" ? `${compact.format(value)} s` : compact.format(value);
};
