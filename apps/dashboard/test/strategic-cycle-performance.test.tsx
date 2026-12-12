/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComparisonView, PerformanceSection, TrendsView } from "../src/components/strategic-cycle-performance";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const useQueryMock = vi.fn();
vi.mock("convex/react", () => ({ useQuery: (...args: unknown[]) => useQueryMock(...args) }));
vi.mock("@convex/_generated/api", () => ({
  api: { strategic_cycle_performance: { forCycle: "performance.forCycle", trends: "performance.trends", compare: "performance.compare" } },
}));

const metricMeta = [
  { key: "views", label: "Views", type: "counter", format: "number" },
  { key: "engagement", label: "Engagement", type: "level", format: "percent" },
];
const adapters = [{ id: "postiz-analytics", name: "Social analytics", metrics: metricMeta }];
const group = (over: Record<string, unknown> = {}) => ({
  adapter: "postiz-analytics", channel: "instagram:example", recipe: { id: "r1", name: "Recipe A" }, published: 3, measured: 2,
  metrics: { views: { measured: 2, total: 300, average: 150 }, engagement: { measured: 1, average: 0.25 } }, ...over,
});
const performance = (over: Record<string, unknown> = {}) => ({
  cycleId: "cycle-1", number: 1, status: "closed", series: { cycleDurationDays: 7, observationDays: 14 }, mature: true,
  coverage: { measured: 2, published: 3 }, targets: [{ contentType: "image", quantity: 4, publishTargets: ["instagram:example"] }],
  execution: { planned: 4, created: 4, published: 3, late: 0, pending: 0, unmet: { total: 1, reasons: {} } }, publications: 3,
  normalised: { publishedPerDay: 3 / 7, completionRate: 0.75 },
  ages: [{ ageDays: 7, label: "provisional", groups: [group()] }, { ageDays: 14, label: "mature", groups: [group()] }],
  adapters, ...over,
});

let container: HTMLDivElement;
let root: Root;
const render = async (node: React.ReactNode) => act(async () => root.render(node));
const mockQueries = (answers: Record<string, unknown>) =>
  useQueryMock.mockImplementation((ref: string) => (ref in answers ? answers[ref] : undefined));

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("the performance of a cycle", () => {
  it("shows each age with its maturity label, by channel, adapter and Recipe, coverage beside the figures", async () => {
    mockQueries({ "performance.forCycle": performance() });
    await render(<PerformanceSection cycleId="cycle-1" />);
    const mature = container.querySelector('[data-age="14"]')!;
    expect(mature.textContent).toContain("Day 14");
    expect(mature.textContent).toContain("Mature");
    expect(container.querySelector('[data-age="7"]')!.textContent).toContain("Provisional");
    const row = mature.querySelector("[data-group]")!;
    expect(row.textContent).toContain("instagram:example");
    expect(row.textContent).toContain("Social analytics");
    expect(row.textContent).toContain("Recipe A");
    expect(row.textContent).toContain("2 of 3 Publications measured");
    expect(row.querySelector('[data-metric="views"]')!.textContent).toContain("Views");
    expect(row.querySelector('[data-metric="views"]')!.textContent).toContain("300");
    expect(row.querySelector('[data-metric="views"]')!.textContent).toContain("150");
    expect(row.querySelector('[data-metric="engagement"]')!.textContent).toContain("25%");
  });

  it("shows the maturity, the measurement coverage and the targets beside the volumes", async () => {
    mockQueries({ "performance.forCycle": performance({ mature: false }) });
    await render(<PerformanceSection cycleId="cycle-1" />);
    expect(container.textContent).toContain("Not mature yet");
    expect(container.textContent).toContain("2 of 3 Publications measured (67%)");
    expect(container.textContent).toContain("3 of 4 planned published");
    expect(container.textContent).toContain("image × 4");
  });

  it("never shows a missing figure as zero", async () => {
    const empty = group({ measured: 0, metrics: {} });
    mockQueries({ "performance.forCycle": performance({ ages: [{ ageDays: 14, label: "mature", groups: [empty] }], coverage: { measured: 0, published: 3 } }) });
    await render(<PerformanceSection cycleId="cycle-1" />);
    const row = container.querySelector("[data-group]")!;
    expect(row.textContent).toContain("0 of 3 Publications measured");
    expect(row.textContent).toContain("No data");
    expect(row.querySelector("[data-metric]")).toBeNull();
  });

  it("says no performance data, never full coverage, for a cycle without Publication", async () => {
    mockQueries({ "performance.forCycle": performance({ coverage: null, publications: 0, ages: [{ ageDays: 14, label: "mature", groups: [] }] }) });
    await render(<PerformanceSection cycleId="cycle-1" />);
    expect(container.textContent).toContain("No performance data");
    expect(container.textContent).not.toContain("100%");
  });
});

describe("the trends", () => {
  const point = (id: string, number: number, avg: number) =>
    performance({ cycleId: id, number, ages: [{ ageDays: 14, label: "mature", groups: [group({ metrics: { views: { measured: 2, total: avg * 2, average: avg } } })] }] });

  it("lists mature cycles apart from provisional ones, and says cancelled cycles are excluded", async () => {
    mockQueries({
      "performance.trends": {
        series: { cycleDurationDays: 7, observationDays: 14 },
        availableSeries: [{ cycleDurationDays: 7, observationDays: 14, cycles: 2 }, { cycleDurationDays: 14, observationDays: 30, cycles: 1 }],
        cycles: [point("c1", 1, 100), point("c2", 2, 300)],
        provisional: [performance({ cycleId: "c3", number: 3, mature: false, ages: [{ ageDays: 7, label: "provisional", groups: [group()] }] })],
        cancelled: 2,
        truncated: true,
      },
    });
    await render(<TrendsView instanceId="instance-1" />);
    expect(container.querySelector('[data-truncated="trends"]')?.textContent).toContain("Only the latest cycles are read");
    const mature = container.querySelector('[data-trend="mature"]')!;
    expect([...mature.querySelectorAll("[data-cycle]")].map((e) => e.getAttribute("data-cycle"))).toEqual(["c1", "c2"]);
    expect(mature.textContent).toContain("100");
    expect(mature.textContent).toContain("300");
    const provisional = container.querySelector('[data-trend="provisional"]')!;
    expect(provisional.textContent).toContain("Provisional");
    expect(provisional.querySelector('[data-cycle="c3"]')).not.toBeNull();
    expect(container.textContent).toContain("2 cancelled cycles are not part of the trends");
    expect(container.textContent).toContain("7-day cycles, 14-day observation");
    expect(container.textContent).toContain("14-day cycles, 30-day observation");
  });

  it("says when there is nothing to compare yet", async () => {
    mockQueries({ "performance.trends": { series: null, availableSeries: [], cycles: [], provisional: [], cancelled: 0, truncated: false } });
    await render(<TrendsView instanceId="instance-1" />);
    expect(container.textContent).toContain("No cycle has run yet");
  });
});

describe("the comparison", () => {
  const warning = (code: string, message: string) => ({ code, message });
  const base = {
    comparison: { rawVolumes: true, rawPerformance: true, age: { ageDays: 14, labels: { a: "mature", b: "mature" } }, warnings: [] },
    excluded: [],
    truncated: false,
    cycles: [
      { ...performance({ cycleId: "a", number: 1 }), ages: [{ ageDays: 14, label: "mature", groups: [group()] }], volumes: { planned: 4, created: 4, published: 3, publications: 3 } },
      { ...performance({ cycleId: "b", number: 2 }), ages: [{ ageDays: 14, label: "mature", groups: [group()] }], volumes: { planned: 5, created: 5, published: 5, publications: 5 } },
    ],
  };

  it("sets raw volumes and totals side by side within one series, at the Observation period", async () => {
    mockQueries({ "performance.compare": base });
    await render(<ComparisonView cycleIds={["a", "b"]} />);
    expect(container.textContent).toContain("Compared at day 14");
    expect(container.querySelector('[data-compare="a"]')!.textContent).toContain("Published 3");
    expect(container.querySelector('[data-compare="b"]')!.textContent).toContain("Published 5");
    expect(container.querySelector('[data-compare="a"] [data-metric="views"]')!.textContent).toContain("300");
    expect(container.querySelector("[data-warning]")).toBeNull();
  });

  it("shows the warnings and withholds raw volumes and totals across different series, at day 7 with its label", async () => {
    const cycles = base.cycles.map((c, i) => ({
      ...c, volumes: null, series: { cycleDurationDays: i === 0 ? 7 : 14, observationDays: 30 },
      ages: [{ ageDays: 7, label: "provisional", groups: [group({ metrics: { views: { measured: 2, average: 150 } } })] }],
    }));
    mockQueries({
      "performance.compare": {
        ...base, cycles,
        comparison: {
          rawVolumes: false, rawPerformance: false, age: { ageDays: 7, labels: { a: "provisional", b: "provisional" } },
          warnings: [warning("different_conditions", "These cycles use different evaluation conditions. Some metrics may not be directly comparable."), warning("different_durations", "Different durations.")],
        },
      },
    });
    await render(<ComparisonView cycleIds={["a", "b"]} />);
    expect(container.querySelector('[data-warning="different_conditions"]')!.textContent).toBe(
      "These cycles use different evaluation conditions. Some metrics may not be directly comparable.",
    );
    expect(container.textContent).toContain("Compared at day 7");
    expect(container.textContent).toContain("Provisional");
    expect(container.textContent).toContain("Raw volumes are not compared");
    const views = container.querySelector('[data-compare="a"] [data-metric="views"]')!.textContent!;
    expect(views).toContain("150");
    expect(views).not.toContain("Total");
  });

  it("lists the cancelled cycles left out", async () => {
    mockQueries({ "performance.compare": { ...base, truncated: true, excluded: [{ cycleId: "x", reason: "cancelled" }] } });
    await render(<ComparisonView cycleIds={["a", "b", "x"]} />);
    expect(container.textContent).toContain("1 cancelled cycle is left out of the comparison");
  });

  it("says when more cycles were selected than compared", async () => {
    mockQueries({ "performance.compare": { ...base, truncated: true } });
    await render(<ComparisonView cycleIds={["a", "b"]} />);
    expect(container.querySelector('[data-truncated="compare"]')?.textContent).toContain("first 6");
  });

  it("asks for at least two cycles", async () => {
    mockQueries({});
    await render(<ComparisonView cycleIds={["a"]} />);
    expect(container.textContent).toContain("Select at least two cycles");
  });
});
