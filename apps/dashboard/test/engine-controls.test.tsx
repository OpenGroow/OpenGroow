/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { ConvexError } from "convex/values";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineControls } from "../src/components/engine-controls";

// The controls The Engine owns (ADR-108, issue #430): the strategic configuration, the activation of the Jobs, the
// recurrence and Run Now of the Jobs that keep one.

globalThis.PointerEvent ??= MouseEvent as typeof PointerEvent;
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const useQueryMock = vi.fn();
const mutations: Record<string, ReturnType<typeof vi.fn>> = {
  "jobs.pause": vi.fn(),
  "jobs.resume": vi.fn(),
  "jobs.runNow": vi.fn(),
  "jobs.setFrequency": vi.fn(),
  "strategic_configuration.save": vi.fn(),
};

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: (ref: string) => mutations[ref],
}));

vi.mock("@convex/_generated/api", () => ({
  api: {
    jobs: { listByInstance: "jobs.listByInstance", pause: "jobs.pause", resume: "jobs.resume", runNow: "jobs.runNow", setFrequency: "jobs.setFrequency" },
    content_planning_jobs: { options: "content_planning_jobs.options" },
    strategic_configuration: { get: "strategic_configuration.get", save: "strategic_configuration.save" },
    publishers: { list: "publishers.list" },
    publisher_packages: { list: "publisher_packages.list" },
  },
}));

const job = (overrides: Record<string, unknown> = {}) => ({
  _id: "job-1", type: "source_ingestion", label: "Social source ingestion", templateId: "@example/engagement", agentName: "Social engagement",
  state: "active", unit: "daily", hour: 6, minute: 0, timezone: "UTC", nextRunAt: Date.UTC(2026, 5, 2, 6), createdAt: Date.UTC(2026, 5, 1), running: false,
  ...overrides,
});
const planningOptions = {
  formats: ["image", "video"],
  publishTargets: ["social:example", "blog:example"],
  publishTargetsByFormat: { image: ["social:example", "blog:example"], video: ["social:example", "blog:example"] },
};
const defaultConfiguration = { cycleDurationDays: 7, observationDays: 30, productionTargets: [] };

describe("EngineControls", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useQueryMock.mockReset();
    for (const fn of Object.values(mutations)) fn.mockReset().mockResolvedValue(undefined);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function render(jobs: unknown, configuration: unknown = defaultConfiguration, options: unknown = planningOptions) {
    useQueryMock.mockImplementation((ref: string) =>
      ref === "jobs.listByInstance" ? jobs : ref === "content_planning_jobs.options" ? options : ref === "strategic_configuration.get" ? configuration : [],
    );
    await act(async () => root.render(<EngineControls instanceId="instance-1" />));
  }
  const text = () => container.textContent ?? "";
  const button = (label: string) => Array.from(document.querySelectorAll("button, [role=\"switch\"]")).find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === label);
  async function click(el: Element | undefined) {
    await act(async () => {
      el!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  }
  async function type(name: string, value: string) {
    const el = document.querySelector(`[name="${name}"]`) as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  async function choose(name: string, value: string) {
    const el = document.querySelector(`select[name="${name}"]`) as HTMLSelectElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
  /** An action of the Job's "more actions" menu: open the menu of its Job, then take the item. */
  async function menuItem(job: string, label: string) {
    const trigger = button(`More actions for ${job}`);
    if (!trigger) return undefined;
    await click(trigger);
    return Array.from(document.querySelectorAll('[role="menuitem"]')).find((item) => item.getAttribute("aria-label") === label);
  }
  const check = (id: string) => click(document.querySelector(`[data-testid="${id}"]`)!);

  describe("Jobs", () => {
    it("pauses an active Job and resumes a paused one", async () => {
      await render([job(), job({ _id: "job-2", label: "Enrichment", type: "source_enrichment", state: "paused" })]);
      await click(button("Pause Social source ingestion"));
      expect(mutations["jobs.pause"]).toHaveBeenCalledWith({ jobId: "job-1" });
      await click(button("Resume Enrichment"));
      expect(mutations["jobs.resume"]).toHaveBeenCalledWith({ jobId: "job-2" });
    });

    it("shows why a Job that is not chosen cannot be resumed", async () => {
      mutations["jobs.resume"]!.mockRejectedValue(new ConvexError("Choose this one on The Engine page first."));
      await render([job({ state: "paused" })]);
      await click(button("Resume Social source ingestion"));
      expect(document.querySelector('[role="alert"]')?.textContent).toContain("Choose this one on The Engine page first.");
    });

    it("runs a Job that keeps a recurrence now", async () => {
      await render([job()]);
      await click(await menuItem("Social source ingestion", "Run Social source ingestion now"));
      expect(mutations["jobs.runNow"]).toHaveBeenCalledWith({ jobId: "job-1" });
    });

    it("saves a new weekly recurrence with the browser timezone", async () => {
      await render([job()]);
      expect(text()).toContain("Daily at 06:00");
      await click(await menuItem("Social source ingestion", "Edit recurrence of Social source ingestion"));
      await choose("unit", "weekly");
      await choose("dayOfWeek", "2");
      await type("hour", "9");
      await type("minute", "30");
      await click(button("Save"));
      expect(mutations["jobs.setFrequency"]).toHaveBeenCalledWith({
        jobId: "job-1",
        frequency: { unit: "weekly", dayOfWeek: 2, hour: 9, minute: 30 },
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
    });

    it.each(["strategic_review", "content_planning"])("shows %s without recurrence, and keeps no recurrence to edit (ADR-108)", async (type) => {
      await render([job({ type, label: "Strategy" })]);
      expect(text()).toContain("On cycle preparation");
      expect(await menuItem("Strategy", "Edit recurrence of Strategy")).toBeUndefined();
    });

    it("runs the Strategic Review standalone, and never Content Planning, whose Run Now is Prepare next cycle or Regenerate draft", async () => {
      await render([job({ _id: "r", type: "strategic_review", label: "Review" }), job({ _id: "p", type: "content_planning", label: "Planning" })]);
      await click(await menuItem("Review", "Run Review now"));
      expect(mutations["jobs.runNow"]).toHaveBeenCalledWith({ jobId: "r" });
      expect(button("More actions for Planning")).toBeUndefined();
    });

    it("disables Run Now while a Job is running", async () => {
      await render([job({ running: true })]);
      expect((await menuItem("Social source ingestion", "Run Social source ingestion now"))?.hasAttribute("data-disabled")).toBe(true);
    });

    it("says there is no Job yet", async () => {
      await render([]);
      expect(text()).toContain("No Job yet");
    });
  });

  describe("Strategic configuration", () => {
    const openForm = () => click(button("Edit strategic configuration"));

    it("shows the defaults: 7-day cycles, 30-day observation, no target", async () => {
      await render([]);
      expect(text()).toContain("7 days");
      expect(text()).toContain("Observation30 days");
      expect(text()).toContain("Not set");
    });

    it("summarizes the saved configuration", async () => {
      await render([], { cycleDurationDays: 14, observationDays: 7, productionTargets: [{ contentType: "video", quantity: 3, publishTargets: ["social:example"] }] });
      expect(text()).toContain("14 days");
      expect(text()).toContain("3 video per cycle");
    });

    it("offers the formats of the Project and saves the duration, the observation and the targets", async () => {
      await render([]);
      await openForm();
      expect(document.querySelector('[data-testid="format-video"]')).not.toBeNull();
      expect(document.querySelector('[data-testid="format-article"]')).toBeNull();
      await choose("cycleDurationDays", "14");
      await choose("observationDays", "7");
      await check("format-video");
      await type("quantity-video", "4");
      await check("target-video-social:example");
      await click(button("Save changes"));
      expect(mutations["strategic_configuration.save"]).toHaveBeenCalledWith({
        instanceId: "instance-1", cycleDurationDays: 14, observationDays: 7,
        productionTargets: [{ contentType: "video", quantity: 4, publishTargets: ["social:example"] }],
      });
    });

    it("shows the warnings returned by the save", async () => {
      mutations["strategic_configuration.save"]!.mockResolvedValue({ warnings: ["Cycles are harder to compare.", "Targets are produced more often."] });
      await render([]);
      await openForm();
      await choose("cycleDurationDays", "30");
      await click(button("Save changes"));
      expect(text()).toContain("Cycles are harder to compare.");
      expect(text()).toContain("Targets are produced more often.");
    });

    it("refuses a total above 100 and a format without Publish target", async () => {
      await render([]);
      await openForm();
      await check("format-video");
      await type("quantity-video", "101");
      await check("target-video-social:example");
      await click(button("Save changes"));
      expect(text()).toContain("it may not exceed 100");
      await type("quantity-video", "2");
      await check("target-video-social:example");
      await click(button("Save changes"));
      expect(text()).toContain("Choose at least one Publish target");
      expect(mutations["strategic_configuration.save"]).not.toHaveBeenCalled();
    });

    it("says why a format is unavailable", async () => {
      const reason = 'Mission type "make_article" cannot be produced: nothing fills the required field "keyword".';
      await render([], defaultConfiguration, { ...planningOptions, unavailable: [{ format: "article", reasons: [reason] }] });
      await openForm();
      expect(text()).toContain("article is unavailable");
      expect(text()).toContain(reason);
    });

    it("shows a server refusal", async () => {
      mutations["strategic_configuration.save"]!.mockRejectedValue(new Error("Forbidden"));
      await render([]);
      await openForm();
      await click(button("Save changes"));
      expect(document.querySelector('[role="alert"]')).not.toBeNull();
    });
  });
});
