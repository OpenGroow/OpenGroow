/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrategicCyclesTab } from "../src/components/strategic-cycles-tab";

// The evaluation of a cycle in its detail (ADR-108, issue #429): the findings of the latest Review that evaluated it,
// one assessment per decision, and links to the earlier evaluations.

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const useQueryMock = vi.fn();
vi.mock("convex/react", () => ({ useQuery: (...args: unknown[]) => useQueryMock(...args) }));
vi.mock("@convex/_generated/api", () => ({
  api: {
    strategic_cycle_history: { list: "strategic_cycle_history.list", detail: "strategic_cycle_history.detail" },
    strategic_cycle_performance: { forCycle: "performance.forCycle", trends: "performance.trends", compare: "performance.compare" },
  },
}));

const DAY = 86_400_000;
const START = Date.UTC(2030, 0, 1, 12);
const cycle = { _id: "cycle-1", number: 1, status: "closed", startedAt: START, expectedEndAt: START + 7 * DAY, cycleDurationDays: 7, observationDays: 30, timezone: "UTC" };
const funnel = { planned: 2, created: 2, published: 2, late: 0, pending: 0, unmet: { total: 0, reasons: {} } };
const decision = (id: string, kind: string, assessment: unknown) => ({ id, kind, statement: `Statement of ${id}`, funnel, contents: [], assessment });

const history = [{ ...cycle, plan: { _id: "plan-1", status: "approved", decisions: 2 }, execution: { planned: 2, published: 2, late: 0, pending: 0, unmet: 0 } }];
const detailWith = (evaluation: unknown) => ({
  cycle,
  plan: { _id: "plan-1", status: "approved" },
  totals: funnel,
  evaluation,
  decisions: [
    decision("d1", "maintain", evaluation ? { decisionId: "d1", verdict: "supported", justification: "Views at day 30 were above the cycle's median." } : null),
    decision("d2", "explore", evaluation ? { decisionId: "d2", verdict: "not_executed", justification: "Nothing of it was published." } : null),
  ],
});
const evaluation = {
  latest: { reviewId: "review-2", createdAt: START + 40 * DAY, markdown: "## What it showed\n\nShort videos led.", assessments: [] },
  earlier: [{ reviewId: "review-1", createdAt: START + 20 * DAY }],
};

let container: HTMLDivElement;
let root: Root;
let detail: unknown;

async function render() {
  await act(async () => root.render(<StrategicCyclesTab instanceId="instance-1" selectedId="cycle-1" onSelect={() => {}} />));
}

// jsdom has no PointerEvent, which Base UI controls dispatch.
if (!("PointerEvent" in window)) Object.assign(window, { PointerEvent: MouseEvent });

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  useQueryMock.mockImplementation((ref: string) => (ref === "strategic_cycle_history.list" ? history : ref === "strategic_cycle_history.detail" ? detail : undefined));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("the evaluation panel", () => {
  it("shows the findings of the latest evaluation, with its date", async () => {
    detail = detailWith(evaluation);
    await render();
    const panel = document.body.querySelector('section[aria-label="Strategic evaluation"]')!;
    expect(panel.textContent).toContain("Short videos led.");
    expect(panel.querySelector("h2, h3, h4")).not.toBeNull();
    expect(panel.textContent).toContain(new Date(START + 40 * DAY).toLocaleDateString("en-US", { dateStyle: "medium" }));
  });

  it("shows each decision's verdict and the data it rests on", async () => {
    detail = detailWith(evaluation);
    await render();
    const first = document.body.querySelector('[data-decision="d1"] [data-assessment]')!;
    expect(first.getAttribute("data-assessment")).toBe("supported");
    expect(first.textContent).toContain("Supported");
    expect(first.textContent).toContain("Views at day 30 were above the cycle's median.");
    const second = document.body.querySelector('[data-decision="d2"] [data-assessment]')!;
    expect(second.getAttribute("data-assessment")).toBe("not_executed");
    expect(second.textContent).toContain("Not executed");
  });

  it("links to the earlier evaluations, which are kept", async () => {
    detail = detailWith(evaluation);
    await render();
    const earlier = document.body.querySelector('[data-earlier-evaluations]')!;
    expect(earlier.textContent).toContain(new Date(START + 20 * DAY).toLocaleDateString("en-US", { dateStyle: "medium" }));
    expect(earlier.querySelector("a")!.getAttribute("href")).toBe("/projects/instance-1/memory");
  });

  it("says the cycle is not evaluated yet, and shows no verdict", async () => {
    detail = detailWith(null);
    await render();
    const panel = document.body.querySelector('section[aria-label="Strategic evaluation"]')!;
    expect(panel.textContent).toContain("not been evaluated");
    expect(document.body.querySelector("[data-assessment]")).toBeNull();
  });
});
