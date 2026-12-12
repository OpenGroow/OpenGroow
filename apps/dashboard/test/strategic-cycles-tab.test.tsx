/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrategicCyclesTab } from "../src/components/strategic-cycles-tab";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const useQueryMock = vi.fn();
vi.mock("convex/react", () => ({ useQuery: (...args: unknown[]) => useQueryMock(...args) }));
vi.mock("@convex/_generated/api", () => ({
  api: { strategic_cycle_history: { list: "strategic_cycle_history.list", detail: "strategic_cycle_history.detail" } },
}));

const DAY = 86_400_000;
const START = Date.UTC(2030, 0, 1, 12);

const cycle = (number: number, status: string, extra: Record<string, unknown> = {}) => ({
  _id: `cycle-${number}`, number, status, createdAt: START, startedAt: START, expectedEndAt: START + 7 * DAY, endedAt: undefined,
  cycleDurationDays: 7, observationDays: 30, timezone: "UTC", productionTargets: [],
  plan: { _id: `plan-${number}`, status: "approved", decisions: 2 },
  execution: { planned: 4, published: 3, late: 1, pending: 0, unmet: 1 },
  ...extra,
});
const history = [
  cycle(3, "preparing", { plan: null, execution: { planned: 0, published: 0, late: 0, pending: 0, unmet: 0 } }),
  cycle(2, "cancelled"),
  cycle(1, "closed"),
];

const funnel = (f: Record<string, unknown>) => ({ planned: 0, created: 0, published: 0, late: 0, pending: 0, unmet: { total: 0, reasons: {} }, ...f });
const detail = {
  cycle: cycle(1, "closed"),
  plan: { _id: "plan-1", status: "approved" },
  totals: funnel({ planned: 3, created: 2, published: 2, late: 1, unmet: { total: 1, reasons: { not_produced: 1 } } }),
  decisions: [
    {
      id: "d1", kind: "maintain", statement: "Keep what works",
      funnel: funnel({ planned: 3, created: 2, published: 2, late: 1, unmet: { total: 1, reasons: { not_produced: 1 } } }),
      contents: [
        { _id: "c1", title: "Spring teaser", state: "published", missionId: "mission-1", publications: [{ _id: "p1", target: "blog:example", status: "published", publishedAt: START, late: false }] },
        { _id: "c2", title: "Recap", state: "late", missionId: "mission-2", publications: [{ _id: "p2", target: "blog:example", status: "published", publishedAt: START + 9 * DAY, late: true }] },
        { _id: "c3", title: "Behind the scenes", state: "unmet", missionId: null, unmet: { reason: "not_produced", message: "It was never produced." }, publications: [] },
      ],
    },
  ],
};

let container: HTMLDivElement;
let root: Root;

function Harness({ initial = null }: { initial?: string | null }) {
  const [selected, setSelected] = React.useState<string | null>(initial);
  return <StrategicCyclesTab instanceId="instance-1" selectedId={selected} onSelect={setSelected} />;
}

async function render(initial: string | null = null) {
  await act(async () => root.render(<Harness initial={initial} />));
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  useQueryMock.mockImplementation((ref: string, args: unknown) => {
    if (args === "skip") return undefined;
    if (ref === "strategic_cycle_history.list") return history;
    if (ref === "strategic_cycle_history.detail") return detail;
    return undefined;
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("the history", () => {
  it("lists every cycle in the order given, with its status, duration, plan and execution", async () => {
    await render();
    const rows = [...container.querySelectorAll("li[data-cycle]")];
    expect(rows.map((row) => row.getAttribute("data-cycle"))).toEqual(["cycle-3", "cycle-2", "cycle-1"]);
    expect(rows[2]!.textContent).toContain("Cycle #1");
    expect(rows[2]!.textContent).toContain("Closed");
    expect(rows[2]!.textContent).toContain("7 days");
    expect(rows[2]!.textContent).toContain("30-day observation");
    expect(rows[2]!.textContent).toContain("3 of 4 published");
    expect(rows[2]!.textContent).toContain("1 late");
    expect(rows[2]!.textContent).toContain("1 unmet");
    expect(rows[0]!.textContent).toContain("Preparing");
    expect(rows[0]!.textContent).toContain("No approved plan");
  });

  it("marks a cancelled cycle", async () => {
    await render();
    expect(container.querySelector('li[data-cycle="cycle-2"]')!.textContent).toContain("Cancelled");
  });

  it("says so when there is no cycle yet", async () => {
    useQueryMock.mockImplementation(() => []);
    await render();
    expect(container.textContent).toContain("No Strategic Cycle yet");
  });

  it("opens a cycle's detail from its row", async () => {
    await render();
    const open = container.querySelector('li[data-cycle="cycle-1"] button') as HTMLButtonElement;
    await act(async () => open.click());
    expect(document.body.textContent).toContain("Keep what works");
  });
});

describe("a cycle's execution by decision", () => {
  it("shows the funnel of each decision", async () => {
    await render("cycle-1");
    const row = document.body.querySelector('[data-decision="d1"]')!;
    expect(row.textContent).toContain("Maintain");
    for (const [label, value] of [["Planned", "3"], ["Created", "2"], ["Published", "2"], ["Late", "1"], ["Unmet", "1"]]) {
      expect(row.querySelector(`[data-step="${label}"]`)!.textContent).toBe(`${label}${value}`);
    }
  });

  it("gives the reason of each Unmet target", async () => {
    await render("cycle-1");
    expect(document.body.querySelector('[data-content="c3"]')!.textContent).toContain("It was never produced.");
  });

  it("links to the plan, the Missions and flags the Late publication", async () => {
    await render("cycle-1");
    const hrefs = [...document.body.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/projects/instance-1/content-plans#plan-plan-1");
    expect(hrefs).toContain("/projects/instance-1/missions/mission-1");
    expect(hrefs).toContain("/projects/instance-1/missions/mission-2");
    expect(document.body.querySelector('[data-content="c2"]')!.textContent).toContain("Late");
    expect(document.body.querySelector('[data-content="c3"] a')).toBeNull();
  });

  it("tells a cycle without plan from a loading one", async () => {
    useQueryMock.mockImplementation((ref: string) => (ref === "strategic_cycle_history.list" ? history : { ...detail, plan: null, decisions: [] }));
    await render("cycle-3");
    expect(document.body.textContent).toContain("no approved Content Plan");
  });
});
