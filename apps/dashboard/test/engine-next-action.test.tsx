/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigurationOpener, EngineNextAction, FirstCycleEntry } from "../src/components/engine-next-action";

// The next action of The Engine (ADR-108, PRD strategic-cycles §9, issue #430): the one action of each situation, with
// the cycle start requirements told apart (required, recommended), and nothing at all when everything runs normally.

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const useQueryMock = vi.fn();
const mutations: Record<string, ReturnType<typeof vi.fn>> = {
  "strategic_cycles.prepare": vi.fn(),
  "strategic_cycles.retryReview": vi.fn(),
  "strategic_cycles.planWithoutReview": vi.fn(),
  "strategic_cycles.regenerate": vi.fn(),
};

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: (ref: string) => mutations[ref],
}));
vi.mock("@convex/_generated/api", () => ({
  api: {
    engine_control: { get: "engine_control.get" },
    strategic_cycles: {
      prepare: "strategic_cycles.prepare", retryReview: "strategic_cycles.retryReview",
      planWithoutReview: "strategic_cycles.planWithoutReview", regenerate: "strategic_cycles.regenerate",
    },
  },
}));

const empty = { blocking: [], recommended: [] };

describe("EngineNextAction", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useQueryMock.mockReset();
    for (const fn of Object.values(mutations)) fn.mockReset().mockResolvedValue({});
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function render(control: unknown, openConfiguration?: () => void) {
    useQueryMock.mockReturnValue(control);
    await act(async () => root.render(<ConfigurationOpener.Provider value={openConfiguration ?? null}><EngineNextAction instanceId="instance-1" /></ConfigurationOpener.Provider>));
  }
  const text = () => container.textContent ?? "";
  const button = (label: string) => Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
  const link = (label: string) => Array.from(document.querySelectorAll("a")).find((a) => a.textContent?.trim() === label);
  async function click(el: Element | undefined) {
    await act(async () => {
      el!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  }

  it("renders nothing while loading, for a Project out of reach, and when everything runs normally", async () => {
    for (const control of [undefined, null, { requirements: empty, nextAction: null }]) {
      await render(control);
      expect(container.innerHTML).toBe("");
    }
  });

  it("shows no recommendation as a warning while nothing is to do", async () => {
    await render({ requirements: { blocking: [], recommended: [{ message: "Strategic Review is paused.", path: "engine" }] }, nextAction: null });
    expect(container.innerHTML).toBe("");
  });

  it("Complete setup: lists what is required apart from what is only recommended, each with where to fix it", async () => {
    await render({
      requirements: {
        blocking: [{ message: "Content Planning is paused.", path: "engine" }, { message: "No Agent provides Content Planning.", path: "agents" }],
        recommended: [{ message: "No Analytics Adapter is connected to a channel you publish to.", path: "publishers" }],
      },
      nextAction: { kind: "complete_setup", label: "Complete setup" },
    });
    const required = container.querySelector('[aria-label="Required to start a cycle"]')!;
    const recommended = container.querySelector('[aria-label="Recommended"]')!;
    expect(required.textContent).toContain("Content Planning is paused.");
    expect(required.textContent).toContain("No Agent provides Content Planning.");
    expect(required.textContent).not.toContain("Analytics");
    expect(recommended.textContent).toContain("No Analytics Adapter is connected");
    expect(recommended.textContent).not.toContain("Content Planning");
    expect(link("Complete setup")?.getAttribute("href")).toBe("#engine-controls");
    expect(Array.from(required.querySelectorAll("a")).map((a) => a.getAttribute("href"))).toEqual(["#engine-controls", "/projects/instance-1/agents"]);
  });

  it("Complete setup opens the page's Configuration in place, since a same-page hash raises no hashchange", async () => {
    const opened = vi.fn();
    await render({
      requirements: { blocking: [{ message: "No production target is set.", path: "engine" }], recommended: [] },
      nextAction: { kind: "complete_setup", label: "Complete setup" },
    }, opened);
    await act(async () => link("Complete setup")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("says the preparation is in progress while nothing is left to do, step by step", async () => {
    await render({ requirements: { blocking: [], recommended: [] }, nextAction: null, preparation: { number: 2, step: "review" } });
    const progress = container.querySelector('[aria-label="Preparation in progress"]');
    expect(progress?.textContent).toContain("Preparing cycle #2");
    expect(progress?.textContent).toContain("Strategic Review");
    await render({ requirements: { blocking: [], recommended: [] }, nextAction: null, preparation: { number: 2, step: "planning" } });
    expect(container.querySelector('[aria-label="Preparation in progress"]')?.textContent).toContain("Content Planning is writing the draft");
    await render({ requirements: { blocking: [], recommended: [] }, nextAction: null, preparation: { number: 2, step: "checking" } });
    expect(container.querySelector('[aria-label="Preparation in progress"]')?.textContent).toContain("Checking that each content can be produced");
  });

  it("Generate your first content plan: prepares the first cycle", async () => {
    await render({ requirements: empty, nextAction: { kind: "first_plan", label: "Generate your first content plan" } });
    await click(button("Generate your first content plan"));
    expect(mutations["strategic_cycles.prepare"]).toHaveBeenCalledWith({ instanceId: "instance-1" });
  });

  it.each([["retry_planning", "Retry planning"], ["prepare_next", "Prepare next cycle"]])("%s: prepares the cycle again", async (kind, label) => {
    await render({ requirements: empty, nextAction: { kind, label } });
    await click(button(label));
    expect(mutations["strategic_cycles.prepare"]).toHaveBeenCalledWith({ instanceId: "instance-1" });
  });

  it("lists why each content was refused when nothing was feasible", async () => {
    await render({ requirements: empty, nextAction: { kind: "retry_planning", label: "Retry planning", droppedContents: [{ title: "Article 1", reason: "No search volume" }] } });
    const refused = container.querySelector('[aria-label="Infeasible contents"]')!;
    expect(refused.textContent).toContain("Article 1");
    expect(refused.textContent).toContain("No search volume");
    expect(text()).toContain("Nothing in the last plan was feasible");
    expect(button("Retry planning")).toBeDefined();
  });

  it("Retry review: retries the review, or plans without it", async () => {
    await render({ requirements: empty, nextAction: { kind: "retry_review", label: "Retry review", cycleId: "cycle-2" } });
    await click(button("Retry review"));
    expect(mutations["strategic_cycles.retryReview"]).toHaveBeenCalledWith({ cycleId: "cycle-2" });
    await click(button("Plan without review"));
    expect(mutations["strategic_cycles.planWithoutReview"]).toHaveBeenCalledWith({ cycleId: "cycle-2" });
  });

  it("Review content plan: opens the draft in Content Plans", async () => {
    await render({ requirements: empty, nextAction: { kind: "review_plan", label: "Review content plan", planId: "plan-1" } });
    expect(link("Review content plan")?.getAttribute("href")).toBe("/projects/instance-1/content-plans");
  });

  it("Regenerate draft: confirms, with an optional note for the next planning", async () => {
    await render({ requirements: empty, nextAction: { kind: "regenerate_draft", label: "Regenerate draft", planId: "plan-1" } });
    await click(button("Regenerate draft"));
    expect(mutations["strategic_cycles.regenerate"]).not.toHaveBeenCalled();
    const field = document.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "More tutorials");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("Regenerate"));
    expect(mutations["strategic_cycles.regenerate"]).toHaveBeenCalledWith({ planId: "plan-1", note: "More tutorials" });
  });

  it("says why an action was refused", async () => {
    mutations["strategic_cycles.prepare"]!.mockRejectedValue(new Error("Set at least one production target."));
    await render({ requirements: empty, nextAction: { kind: "first_plan", label: "Generate your first content plan" } });
    await click(button("Generate your first content plan"));
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
  });

  describe("first-cycle entry on the Overview (user stories 9-12)", () => {
    async function overview(control: unknown) {
      useQueryMock.mockReturnValue(control);
      await act(async () => root.render(<FirstCycleEntry projectId="instance-1" />));
    }

    it("appears only before the Project has a cycle", async () => {
      await overview({ requirements: empty, nextAction: { kind: "first_plan", label: "Generate your first content plan" }, firstCycle: false });
      expect(container.innerHTML).toBe("");
      await overview({ requirements: empty, nextAction: { kind: "first_plan", label: "Generate your first content plan" }, firstCycle: true });
      expect(container.textContent).toContain("Start your first Strategic Cycle");
      await click(button("Generate your first content plan"));
      expect(mutations["strategic_cycles.prepare"]).toHaveBeenCalledWith({ instanceId: "instance-1" });
    });

    it("tells what blocks the first cycle apart from what is only recommended, and sends to The Engine to complete the setup", async () => {
      await overview({
        requirements: { blocking: [{ message: "No production target is set.", path: "engine" }], recommended: [{ message: "Strategic Review is paused.", path: "engine" }] },
        nextAction: { kind: "complete_setup", label: "Complete setup" },
        firstCycle: true,
      });
      expect(container.querySelector('[aria-label="Required to start a cycle"]')?.textContent).toContain("No production target is set.");
      expect(container.querySelector('[aria-label="Recommended"]')?.textContent).toContain("Strategic Review is paused.");
      expect(link("Complete setup")?.getAttribute("href")).toBe("/projects/instance-1/marketing-loop#engine-controls");
    });
  });
});
