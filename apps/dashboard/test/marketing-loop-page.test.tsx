/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarketingLoopContent } from "../src/components/marketing-loop-page";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no PointerEvent, which the Base UI switch and checkbox dispatch on a click.
globalThis.PointerEvent ??= MouseEvent as typeof PointerEvent;

const useQueryMock = vi.fn();
const mutations: Record<string, ReturnType<typeof vi.fn>> = {
  "marketing_loop.configure": vi.fn(),
  "marketing_loop.chooseJob": vi.fn(),
  "marketing_loop.turnAutomationOn": vi.fn(),
  "marketing_loop.turnAutomationOff": vi.fn(),
  "jobs.runNow": vi.fn(),
  "jobs.setFrequency": vi.fn(),
  "production_start.start": vi.fn(),
  "planned_content_cancel.cancel": vi.fn(),
};

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: (ref: string) => mutations[ref],
}));

vi.mock("@convex/_generated/api", () => ({
  api: {
    marketing_loop: {
      get: "marketing_loop.get", configure: "marketing_loop.configure", chooseJob: "marketing_loop.chooseJob",
      turnAutomationOn: "marketing_loop.turnAutomationOn", turnAutomationOff: "marketing_loop.turnAutomationOff",
    },
    loop_phases: { get: "loop_phases.get" },
    jobs: { runNow: "jobs.runNow", setFrequency: "jobs.setFrequency" },
    production_start: { start: "production_start.start" },
    planned_content_cancel: { cancel: "planned_content_cancel.cancel" },
  },
}));

const settings = { automation: false, timezone: null as string | null, publicationTime: "09:00", leadTimeHours: 48 };
const singleTypes = [
  { type: "source_enrichment", phase: "understand", chosenJobId: null, jobs: [] },
  {
    type: "strategic_review",
    phase: "learn",
    chosenJobId: "job-a",
    jobs: [
      { _id: "job-a", templateId: "a", agentName: "Example Strategy", state: "active" },
      { _id: "job-b", templateId: "b", agentName: "Other Strategy", state: "paused" },
    ],
  },
];

const phase = (name: string, over: Record<string, unknown> = {}) => ({
  phase: name, required: true, readiness: "ready", activity: null, missing: [], blockers: [], waiting: [], operations: [], ...over,
});
const reviewOperation = {
  id: "job-a", name: "Strategic Review", kind: "job", performers: ["Example Strategy"],
  trigger: { recurrence: { unit: "weekly", dayOfWeek: 1, hour: 6, minute: 0, timezone: "UTC" } },
  lastAt: Date.UTC(2030, 2, 4, 6), nextAt: Date.UTC(2030, 2, 11, 6),
  job: { id: "job-a", templateId: "a", state: "active", running: false, error: "The Agent did not answer.", latestRunId: "run-1" },
};
const phases = [
  phase("discover", { required: false, readiness: "not_configured" }),
  phase("understand", { required: false, readiness: "not_configured" }),
  phase("learn", { activity: "blocked", blockers: [{ message: "Strategic Review failed.", path: "jobs" }], operations: [reviewOperation] }),
  phase("plan", { activity: "waiting", waiting: [{ message: "A Content Plan is waiting for your approval.", path: "content-plans" }] }),
  phase("produce", { activity: "running" }),
  phase("distribute", { readiness: "incomplete", missing: [{ message: "No Publisher is connected.", path: "publishers" }] }),
  phase("measure"),
];
const overview = {
  projectName: "Example", readiness: "incomplete", readyCount: 4, requiredCount: 5, phases,
  nextReviewAt: Date.UTC(2030, 2, 11, 6), planningStopped: null, unavailableFormats: [], contents: [],
  closed: false, coverage: [] as unknown[], coverageDays: 30, coveragePartial: false,
};

describe("MarketingLoopContent", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useQueryMock.mockReset();
    for (const fn of Object.values(mutations)) fn.mockReset().mockResolvedValue({ ok: true });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function render(overrides: Record<string, unknown> = {}, loop: Record<string, unknown> = {}) {
    useQueryMock.mockImplementation((ref: string) =>
      ref === "loop_phases.get" ? { ...overview, ...loop } : { settings, singleTypes, pausedByMigration: [], ...overrides },
    );
    await act(async () => root.render(<MarketingLoopContent instanceId="instance-1" />));
  }

  const field = <T extends HTMLElement = HTMLInputElement>(name: string) => container.querySelector(`[name="${name}"]`) as T;
  const button = (label: string) => Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === label)!;

  async function change(element: HTMLInputElement | HTMLSelectElement, value: string) {
    const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    });
  }

  const click = async (element: HTMLElement) => act(async () => element.click());

  it("proposes the browser's timezone until one is saved, and saves the settings", async () => {
    await render();

    expect(field("timezone").value).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(field("publicationTime").value).toBe("09:00");
    expect(field("leadTimeHours").value).toBe("48");
    expect(container.textContent).toContain("Automation: Off");
    await change(field("leadTimeHours"), "24");
    await click(button("Save settings"));

    expect(mutations["marketing_loop.configure"]).toHaveBeenCalledWith({
      instanceId: "instance-1",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      publicationTime: "09:00",
      leadTimeHours: 24,
    });
  });

  it("shows the saved timezone and the reason a save is refused", async () => {
    mutations["marketing_loop.configure"]!.mockRejectedValue(new ConvexError("Enter an IANA timezone, such as Europe/Paris."));
    await render({ settings: { ...settings, timezone: "Asia/Tokyo" } });

    expect(field("timezone").value).toBe("Asia/Tokyo");
    await click(button("Save settings"));

    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Enter an IANA timezone");
  });

  const section = (name: string) => container.querySelector(`section[aria-label="${name}"]`) as HTMLElement;
  const linkIn = (element: HTMLElement, label: string) =>
    Array.from(element.querySelectorAll("a")).find((a) => a.textContent?.trim() === label)?.getAttribute("href");

  it("shows in the header the readiness, the phases ready, the next Review and what blocks the loop", async () => {
    await render();

    const header = section("Loop status");
    expect(header.textContent).toContain("Example");
    expect(header.textContent).toContain("Incomplete");
    expect(header.textContent).toContain("4 of 5 required phases ready");
    expect(header.textContent).toContain("Automation: Off");
    expect(header.textContent).toContain("Next Strategic Review:");
    expect(header.textContent).toContain("Learn: Strategic Review failed.");
    expect(header.textContent).toContain("Distribute: No Publisher is connected.");
    expect(linkIn(header, "Open Publishers")).toBe("/projects/instance-1/publishers");
  });

  it("says in the header when nothing will be planned", async () => {
    await render({}, { nextReviewAt: null, planningStopped: { message: "Nothing will be planned automatically: the Strategic Review is paused.", path: "jobs" } });

    expect(section("Loop status").textContent).toContain("the Strategic Review is paused.");
    expect(section("Loop status").textContent).toContain("Next Strategic Review: none scheduled");
  });

  it("shows each phase with its readiness, apart from its activity, and what it waits for", async () => {
    await render();

    expect(Array.from(container.querySelectorAll("section h2")).map((h) => h.textContent).slice(0, 7)).toEqual([
      "Discover", "Understand", "Learn", "Plan", "Produce", "Distribute", "Measure",
    ]);
    expect(section("Discover").textContent).toContain("Not configured");
    expect(section("Discover").textContent).toContain("Optional");
    expect(section("Plan").textContent).toContain("Ready");
    expect(section("Plan").textContent).toContain("Waiting");
    expect(linkIn(section("Plan"), "Open Content Plans")).toBe("/projects/instance-1/content-plans");
    expect(section("Distribute").textContent).toContain("Incomplete");
  });

  it("describes an operation and reaches its Run Now, history and errors", async () => {
    await render();

    const learn = section("Learn");
    for (const text of ["Job", "Example Strategy", "Weekly on Monday at 06:00 (UTC)", "Last:", "Next:", "The Agent did not answer."]) {
      expect(learn.textContent).toContain(text);
    }
    expect(linkIn(learn, "View logs")).toBe("/projects/instance-1/agents/a/logs?runId=run-1");
    expect(linkIn(learn, "View trace")).toBe("/projects/instance-1/agents/a/trace?runId=run-1");
    await click(button("Run now"));
    expect(mutations["jobs.runNow"]).toHaveBeenCalledWith({ jobId: "job-a" });

    await click(button("Edit recurrence"));
    await click(button("Save"));
    expect(mutations["jobs.setFrequency"]).toHaveBeenCalledWith(expect.objectContaining({ jobId: "job-a", frequency: { unit: "weekly", dayOfWeek: 1, hour: 6, minute: 0 } }));
  });

  it("chooses the Job that performs a type, in its Loop phase", async () => {
    await render();

    const select = field<HTMLSelectElement>("strategic_review");
    expect(section("Learn").contains(select)).toBe(true);
    expect(select.value).toBe("job-a");
    await change(select, "job-b");

    expect(mutations["marketing_loop.chooseJob"]).toHaveBeenCalledWith({ jobId: "job-b" });
  });

  it("says why a format is unavailable", async () => {
    await render({}, { unavailableFormats: [{ format: "carousel", reasons: ["No active Agent offers it."] }] });

    expect(section("Plan").textContent).toContain("carousel is unavailable");
    expect(section("Plan").textContent).toContain("No active Agent offers it.");
  });

  it("starts or cancels a content still to produce", async () => {
    await render({}, {
      contents: [{ _id: "c1", instanceId: "instance-1", title: "Reaction to article 1", plannedAt: "2020-03-05", publicationAt: Date.UTC(2020, 2, 5, 9), missionDeleted: false }],
    });

    const produce = section("Produce");
    expect(produce.textContent).toContain("Reaction to article 1");
    expect(produce.textContent).toContain("Missed");
    await click(button("Start production"));
    expect(mutations["production_start.start"]).toHaveBeenCalledWith({ contentId: "c1" });
    expect(button("Cancel content")).toBeDefined();
  });

  it("says which duplicate Jobs the upgrade paused", async () => {
    await render({ pausedByMigration: [{ jobId: "job-b", type: "strategic_review", agentName: "Other Strategy" }] });

    expect(container.textContent).toContain("Paused by the upgrade");
    expect(container.textContent).toContain("Strategic Review of Other Strategy");
  });

  describe("automation (ADR-100)", () => {
    const saved = { ...settings, timezone: "Asia/Tokyo" };
    const toggle = () => container.querySelector('[role="switch"]') as HTMLElement;
    const dialog = () => document.querySelector('[role="dialog"]');
    const inDialog = (label: string) => Array.from(dialog()!.querySelectorAll("button")).find((b) => b.textContent?.trim() === label)!;
    const checkboxes = () => Array.from(dialog()!.querySelectorAll<HTMLElement>('[role="checkbox"]'));
    const content = (id: string) => ({ _id: id, title: `Content ${id}`, plannedAt: "2030-03-05", publicationAt: Date.UTC(2030, 2, 5, 9) });

    it("turns on at once when nothing would start, and off", async () => {
      await render({ settings: saved });
      await click(toggle());
      expect(mutations["marketing_loop.turnAutomationOn"]).toHaveBeenCalledWith({ instanceId: "instance-1" });
      expect(dialog()).toBeNull();

      await render({ settings: { ...saved, automation: true } });
      expect(container.textContent).toContain("Automation: On");
      await click(toggle());
      expect(mutations["marketing_loop.turnAutomationOff"]).toHaveBeenCalledWith({ instanceId: "instance-1" });
    });

    it("lists what would start and confirms with what the user left out, again if the list grew", async () => {
      mutations["marketing_loop.turnAutomationOn"]!
        .mockResolvedValueOnce({ ok: false, wouldStart: [content("a"), content("b")] })
        .mockResolvedValueOnce({ ok: false, wouldStart: [content("a"), content("b"), content("c")] });
      await render({ settings: saved });

      await click(toggle());
      expect(dialog()!.textContent).toContain("Content a");
      await click(checkboxes()[1]!);
      await click(inDialog("Confirm"));
      expect(mutations["marketing_loop.turnAutomationOn"]).toHaveBeenLastCalledWith({ instanceId: "instance-1", seen: ["a", "b"], exclude: ["b"] });
      expect(dialog()!.textContent).toContain("Content c");

      await click(inDialog("Confirm"));
      expect(mutations["marketing_loop.turnAutomationOn"]).toHaveBeenLastCalledWith({ instanceId: "instance-1", seen: ["a", "b", "c"], exclude: ["b"] });
      expect(dialog()).toBeNull();
    });

    it("shows the same list for a settings change, and saves nothing when cancelled", async () => {
      mutations["marketing_loop.configure"]!.mockResolvedValueOnce({ ok: false, wouldStart: [content("a")] });
      await render({ settings: { ...saved, automation: true } });

      await click(button("Save settings"));
      expect(dialog()!.textContent).toContain("Content a");
      expect(container.textContent).not.toContain("Settings saved.");
      await click(inDialog("Cancel"));

      expect(dialog()).toBeNull();
      expect(mutations["marketing_loop.configure"]).toHaveBeenCalledTimes(1);
    });

    it("waits for the settings to be saved once", async () => {
      await render();
      await click(toggle());
      expect(mutations["marketing_loop.turnAutomationOn"]).not.toHaveBeenCalled();
      expect(container.textContent).toContain("Save the settings first");
    });
  });

  it("says per format and destination whether results are measured, with the last good date of a failing one", async () => {
    await render({}, {
      coverage: [
        { format: "video", target: "social:example", destination: "Example channel", state: "failing", lastMeasuredAt: Date.UTC(2030, 2, 1, 6) },
        { format: "article", target: "blog:example", destination: "Example blog", state: "not_measurable" },
      ],
    });

    expect(container.textContent).toContain("Loop not closed");
    expect(container.textContent).toContain("video on Example channel");
    expect(container.textContent).toContain("Failing");
    expect(container.textContent).toContain("Last measured Mar 1, 2030");
    expect(container.textContent).toContain("article on Example blog");
    expect(container.textContent).toContain("Not measurable");
  });

  it("calls the loop closed only when the view does, and says when the coverage was read in part", async () => {
    await render({}, { closed: true, coverage: [{ format: "video", target: "social:example", destination: "Example channel", state: "measured" }] });
    expect(container.textContent).toContain("Closed loop");
    expect(container.textContent).not.toContain("Loop not closed");

    await render({}, { coveragePartial: true });
    expect(container.textContent).not.toContain("Closed loop");
    expect(container.textContent).toContain("Add a Production target");
    expect(container.textContent).toContain("Too many publications or readings to check them all");
  });
});
