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
  "marketing_loop.chooseJob": vi.fn(),
  "jobs.runNow": vi.fn(),
  "jobs.setFrequency": vi.fn(),
  "production_start.start": vi.fn(),
  "strategic_cycles.prepare": vi.fn(),
  "strategic_cycles.retryReview": vi.fn(),
  "strategic_cycles.planWithoutReview": vi.fn(),
};

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: (ref: string) => mutations[ref],
}));

vi.mock("@convex/_generated/api", () => ({
  api: {
    marketing_loop: {
      get: "marketing_loop.get", chooseJob: "marketing_loop.chooseJob",
    },
    loop_phases: { get: "loop_phases.get" },
    loop_outcomes: { get: "loop_outcomes.get" },
    template_images: { agentImages: "template_images.agentImages" },
    project_templates: { listForProject: "project_templates.listForProject" },
    publisher_packages: { list: "publisher_packages.list" },
    jobs: { listByInstance: "jobs.listByInstance", runNow: "jobs.runNow", setFrequency: "jobs.setFrequency", pause: "jobs.pause", resume: "jobs.resume" },
    engine_control: { get: "engine_control.get" },
    strategic_configuration: { get: "strategic_configuration.get", save: "strategic_configuration.save" },
    production_start: { start: "production_start.start" },
    strategic_cycles: {
      current: "strategic_cycles.current", execution: "strategic_cycles.execution", regenerate: "strategic_cycles.regenerate", prepare: "strategic_cycles.prepare",
      retryReview: "strategic_cycles.retryReview", planWithoutReview: "strategic_cycles.planWithoutReview",
    },
  },
}));

const singleTypes = [
  { type: "source_enrichment", phase: "discover", chosenJobId: null, jobs: [] },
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
  trigger: { when: "When a Strategic Cycle is prepared" },
  lastAt: Date.UTC(2030, 2, 4, 6),
  job: { id: "job-a", templateId: "a", state: "active", running: false, error: "The Agent did not answer.", latestRunId: "run-1" },
};
const phases = [
  phase("discover", { required: false, readiness: "not_configured" }),
  phase("plan", { activity: "waiting", waiting: [{ message: "A Content Plan is waiting for your approval.", path: "content-plans" }] }),
  phase("create", { activity: "running" }),
  phase("publish", { readiness: "incomplete", missing: [{ message: "No Publisher is connected.", path: "publishers" }] }),
  phase("measure"),
  phase("learn", { activity: "blocked", blockers: [{ message: "Strategic Review failed.", path: "jobs" }], operations: [reviewOperation] }),
];
const overview = {
  projectName: "Example", readiness: "incomplete", readyCount: 4, requiredCount: 5, phases,
  nextReviewAt: Date.UTC(2030, 2, 11, 6), planningStopped: null, unavailableFormats: [], contents: [],
  closed: false, coverage: [] as unknown[], coveragePartial: false,
};

const figure = (label: string, short: string, value: number) => ({ label, short, value });
const outcomes = {
  window: { from: Date.UTC(2030, 2, 4, 6), days: 30 },
  metrics: {
    discover: [figure("New sources", "new", 12), figure("Sources analyzed", "ready", 9), figure("Awaiting analysis", "to analyse", 0)],
    plan: [figure("Awaiting approval", "to approve", 3), figure("Planned", "planned", 11), figure("Approved", "approved", 8), figure("Not approved yet", "pending", 3)],
    create: [figure("To validate", "to validate", 2), figure("In production", "in production", 1), figure("Approved", "approved", 3)],
    publish: [figure("Published", "published", 5), figure("Scheduled", "scheduled", 0), figure("Failed", "failed", 1)],
    measure: [figure("Publications measured", "measured", 4)],
    learn: [],
  },
  discover: {
    byKind: [{ label: "social video", value: 12 }],
    patterns: [{ label: "handwritten note", value: 4 }, { label: "original poem", value: 2 }],
  },
  plan: { period: { cycleNumber: 3, start: "2030-03-07", end: "2030-03-14", status: "approved" }, latestCycleNumber: 3, targets: [] as unknown[] },
  create: { byFormat: [{ label: "video", value: 3 }], missed: 1 },
  publish: { byChannel: [{ label: "Example blog", value: 4 }, { label: "@example", value: 1 }] },
  learn: { reviewedAt: Date.UTC(2030, 2, 4, 6), learnings: ["Short videos performed best."] },
  measure: { providers: [{ name: "Example Analytics", metrics: [{ label: "Views", value: 0, format: "number" }, { label: "Engagement rate", value: null, format: "percent" }] }] },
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

  const running = () => ({ _id: "cycle-3", number: 3, status: "active", startedAt: Date.now() - 2 * 86_400_000, expectedEndAt: Date.now() + 5 * 86_400_000 });
  let cycles: unknown = { active: running(), next: null };
  let execution: unknown = { planned: 8, published: 3, late: 0, pending: 5, unmet: 0 };
  let control: unknown = { requirements: { blocking: [], recommended: [] }, nextAction: null };

  async function render(overrides: Record<string, unknown> = {}, loop: Record<string, unknown> = {}) {
    useQueryMock.mockImplementation((ref: string) => {
      if (ref === "strategic_cycles.current") return cycles;
      if (ref === "strategic_cycles.execution") return execution;
      if (ref === "engine_control.get") return control;
      if (ref === "jobs.listByInstance") return [];
      if (ref === "strategic_configuration.get") return { cycleDurationDays: 7, observationDays: 30, productionTargets: [] };
      if (ref === "loop_outcomes.get") return outcomes;
      if (ref === "template_images.agentImages") return { a: "https://example.com/agent.png" };
      if (ref === "project_templates.listForProject") return [{ id: "a", name: "Example Strategy" }];
      if (ref === "publisher_packages.list") return [];
      return ref === "loop_phases.get" ? { ...overview, ...loop } : { singleTypes, pausedByMigration: [], ...overrides };
    });
    await act(async () => root.render(<MarketingLoopContent instanceId="instance-1" />));
  }

  const field = <T extends HTMLElement = HTMLInputElement>(name: string) => document.querySelector(`[name="${name}"]`) as T;
  const button = (label: string) => Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === label)!;

  async function change(element: HTMLInputElement | HTMLSelectElement, value: string) {
    const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    });
  }

  const click = async (element: HTMLElement) => act(async () => element.click());

  const section = (name: string) => document.querySelector(`section[aria-label="${name}"]`) as HTMLElement;
  const tiles = () => Array.from(container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Loop phases"] button'));
  const show = (name: string) => click(tiles().find((tile) => tile.textContent!.startsWith(name))!);

  it("has no settings of its own: the Strategic Review's schedule is under Learn, with a link to its Job", async () => {
    await render();
    expect(Array.from(container.querySelectorAll("button")).map((b) => b.textContent?.trim())).not.toContain("Settings");

    await show("Learn");
    for (const text of ["Strategic Review", "When a Strategic Cycle is prepared", "Next review"]) expect(section("Learn").textContent).toContain(text);
    expect(linkIn(section("Learn"), "View job")).toBe("/projects/instance-1/jobs");
  });
  it("labels the operational indicators of the volume phases with their rolling window, never the cycle phases", async () => {
    await render();
    await show("Publish");
    expect(section("Publish").textContent).toContain("Last 30 days");
    await show("Plan");
    expect(section("Plan").textContent).not.toContain("Last 30 days");
    await show("Learn");
    expect(section("Learn").textContent).not.toContain("Last 30 days");
  });
  const linkIn = (element: HTMLElement, label: string) =>
    Array.from(element.querySelectorAll("a")).find((a) => a.textContent?.trim() === label)?.getAttribute("href");

  it("lays out the six phases in loop order with what each accomplished and its state", async () => {
    await render();

    expect(tiles().map((tile) => tile.textContent)).toEqual([
      "Discover12 newNot configured",
      "Plan3 to approveWaiting for approval",
      "Create2 to validateOperationalIn progress",
      "Publish5 publishedIncomplete configuration",
      "Measure4 measuredOperational",
      "LearnReviewed Mar 4Blocked",
    ]);
    // The cycle runs from the latest Review to the next one, on the Brand Core's border.
    expect(container.querySelector('[role="progressbar"]')!.closest("a")!.textContent).toBe("Brand CoreShared context");
  });

  it("draws the Brand Core at the centre, Discover bringing Sources to Plan and Learn feeding Plan through the Strategic Memory", async () => {
    await render();
    const map = container.querySelector('nav[aria-label="Loop phases"]')!;

    const core = Array.from(map.querySelectorAll("a")).find((link) => link.textContent?.startsWith("Brand Core"));
    expect(core?.getAttribute("href")).toBe("/projects/instance-1/brand");
    expect(tiles().map((tile) => tile.textContent)).not.toContainEqual(expect.stringContaining("Brand Core"));
    expect(Array.from(map.querySelectorAll("svg path[data-arrow]"), (arrow) => arrow.getAttribute("data-arrow"))).toEqual([
      "discover-plan", "plan-create", "create-publish", "publish-measure", "measure-learn", "learn-plan",
    ]);
    // Each arrow says what it carries.
    expect(Array.from(map.querySelectorAll("[data-carries]"), (label) => label.textContent)).toEqual([
      "Sources", "Content Plan", "Approved content", "Publications", "Performance Snapshots", "Strategic Memory",
    ]);
    // One colour per phase.
    const colours = tiles().map((tile) => tile.querySelector("svg")!.getAttribute("class")!.split(" ").find((name) => name.startsWith("text-")));
    expect(new Set(colours).size).toBe(6);
  });

  it("summarises the selected phase: outcomes, what powers it and where to go, without the Job's controls", async () => {
    await render();
    // No panel until a phase is picked: it opens in a sheet beside the map.
    expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull();

    await show("Learn");
    expect(section("Learn").closest('[data-slot="sheet-content"]')).not.toBeNull();
    // No corner cross: picking the open phase again closes it.
    expect(document.querySelector('[data-slot="sheet-content"] button[aria-label="Close"]')).toBeNull();
    await show("Learn");
    expect(section("Learn")).toBeNull();
    // A press anywhere else outside the sheet closes it, even on the map around the phases.
    await show("Learn");
    const map = container.querySelector<HTMLElement>('nav[aria-label="Loop phases"]')!;
    await act(async () => {
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) map.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    });
    expect(section("Learn")).toBeNull();
    await show("Learn");
    const learn = section("Learn");
    for (const text of ["Blocked", "Strategic Review failed.", "Key learnings", "Short videos performed best.", "Powered by", "Example Strategy"]) {
      expect(learn.textContent).toContain(text);
    }
    expect(learn.querySelector("img")?.getAttribute("src")).toBe("https://example.com/agent.png");
    expect(linkIn(learn, "Explore Strategic Memory")).toBe("/projects/instance-1/memory");
    for (const label of ["Run now", "Edit recurrence", "View logs", "View trace"]) expect(document.body.textContent).not.toContain(label);

    await show("Publish");
    expect(section("Publish").textContent).toContain("No Publisher is connected.");
  });

  const prepareButton = () => Array.from(section("Plan").querySelectorAll("button")).find((b) => b.textContent?.trim() === "Prepare next cycle");

  it("prepares the next Strategic Cycle from the Plan panel while none is being prepared", async () => {
    cycles = { active: running(), next: null };
    await render();
    await show("Plan");
    expect(section("Plan").textContent).toContain("Current content plan · Cycle #3");
    await click(prepareButton()!);
    expect(mutations["strategic_cycles.prepare"]).toHaveBeenCalledWith({ instanceId: "instance-1" });
  });

  it("offers no preparation while the contents of the next cycle are being checked", async () => {
    cycles = { active: running(), next: { _id: "cycle-4", number: 4, status: "preparing", hasDraft: false, checking: true } };
    await render();
    await show("Plan");
    expect(prepareButton()).toBeUndefined();
    expect(section("Plan").textContent).toContain("Cycle #4: its contents are being checked");
  });

  it("shows one Prepare next cycle button: the next action's, not the Plan panel's too", async () => {
    cycles = { active: null, next: null };
    control = { requirements: { blocking: [], recommended: [] }, nextAction: { kind: "prepare_next", label: "Prepare next cycle" } };
    await render();
    await show("Plan");
    expect(prepareButton()).toBeUndefined();
    const all = Array.from(container.querySelectorAll("button")).filter((b) => b.textContent?.trim() === "Prepare next cycle");
    expect(all).toHaveLength(1);
    control = { requirements: { blocking: [], recommended: [] }, nextAction: null };
  });

  it("offers no preparation while the next cycle has a draft or is scheduled", async () => {
    for (const next of [{ number: 4, status: "preparing", hasDraft: true }, { number: 4, status: "scheduled", hasDraft: false }]) {
      cycles = { active: running(), next };
      await render();
      await show("Plan");
      expect(prepareButton()).toBeUndefined();
      await show("Plan");
    }
    cycles = { active: running(), next: null };
  });

  it("offers Retry review and Plan without review, and no preparation, when the Review of the preparation failed", async () => {
    cycles = { active: running(), next: { _id: "cycle-4", number: 4, status: "preparing", hasDraft: false, review: { status: "failed", error: "The Agent did not answer." } } };
    await render();
    await show("Plan");
    expect(prepareButton()).toBeUndefined();
    expect(section("Plan").textContent).toContain("The Strategic Review of Cycle #4 failed: The Agent did not answer.");
    const planButton = (label: string) => Array.from(section("Plan").querySelectorAll("button")).find((b) => b.textContent?.trim() === label)!;
    await click(planButton("Retry review"));
    expect(mutations["strategic_cycles.retryReview"]).toHaveBeenCalledWith({ cycleId: "cycle-4" });
    await click(planButton("Plan without review"));
    expect(mutations["strategic_cycles.planWithoutReview"]).toHaveBeenCalledWith({ cycleId: "cycle-4" });
    cycles = { active: running(), next: null };
  });

  it("says the Review of the preparation is running, with nothing to start", async () => {
    cycles = { active: running(), next: { _id: "cycle-4", number: 4, status: "preparing", hasDraft: false, review: { status: "running" } } };
    await render();
    await show("Plan");
    expect(prepareButton()).toBeUndefined();
    expect(section("Plan").textContent).toContain("Cycle #4: the Strategic Review is running.");
    cycles = { active: running(), next: null };
  });

  it("says the state of a phase when its dot is hovered", async () => {
    await render();
    await show("Learn");
    const dot = section("Learn").querySelector('[data-slot="tooltip-trigger"]')!;
    await act(async () => {
      for (const type of ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"]) {
        dot.dispatchEvent(new MouseEvent(type, { bubbles: true }));
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    });

    expect(document.querySelector('[data-slot="tooltip-content"]')?.textContent).toBe("Blocked");
  });

  const MAR_4 = new Date(2030, 2, 4).getTime();
  const MAR_11 = new Date(2030, 2, 11).getTime();
  const active = { _id: "cycle-3", number: 3, status: "active", startedAt: MAR_4, expectedEndAt: MAR_11 };

  it("fills the Brand Core's border as the real current cycle goes", async () => {
    vi.setSystemTime(new Date(2030, 2, 5, 12));
    cycles = { active, next: null };
    await render();

    const ring = container.querySelector('a[href$="/brand"] [role="progressbar"]');
    expect(ring?.getAttribute("aria-label")).toBe("Current strategic cycle");
    expect(Number(ring!.getAttribute("aria-valuenow"))).toBeGreaterThan(0);
    vi.useRealTimers();
  });

  it("says the current cycle in the header with its progress and execution, whatever the next scheduled Review", async () => {
    vi.setSystemTime(new Date(2030, 2, 5, 12));
    cycles = { active, next: null };
    await render({}, { nextReviewAt: null });
    expect(container.textContent).toContain("2/7Current cycle #3Mar 4 – Mar 11");
    expect(container.textContent).toContain("3 of 8 published");
    expect(container.textContent).not.toContain("Last 30 days");
    vi.useRealTimers();
  });

  it("says the next cycle after the current one, with its state", async () => {
    vi.setSystemTime(new Date(2030, 2, 5, 12));
    cycles = { active, next: { _id: "cycle-4", number: 4, status: "preparing", hasDraft: true } };
    await render();
    expect(container.textContent).toContain("Next cycle #4 · draft waiting for approval");
    cycles = { active, next: { _id: "cycle-4", number: 4, status: "scheduled", hasDraft: false, startedAt: MAR_11, expectedEndAt: MAR_11 + 7 * 86_400_000 } };
    await render();
    expect(container.textContent).toContain("Next cycle #4 · starts Mar 11");
    vi.useRealTimers();
  });

  it("says there is no cycle yet, without a ring", async () => {
    cycles = { active: null, next: null };
    await render();
    expect(container.textContent).toContain("No cycle yet");
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
  });

  it("shows the next action, the controls and no operation left to the Jobs page", async () => {
    control = { requirements: { blocking: [], recommended: [] }, nextAction: { kind: "first_plan", label: "Generate your first content plan" } };
    await render();
    expect(container.querySelector('[aria-label="Next action"]')?.textContent).toContain("Generate your first content plan");
    // The controls live in the Configuration menu, not on the page: the loop keeps all of it.
    expect(container.querySelector("#engine-controls")).toBeNull();
    const menu = [...container.querySelectorAll("button")].find((button) => button.textContent === "Configuration");
    expect(menu).toBeDefined();
    await click(menu as HTMLElement);
    expect(document.querySelector("#engine-controls")).not.toBeNull();
    control = { requirements: { blocking: [], recommended: [] }, nextAction: null };
    await render();
    expect(container.querySelector('[aria-label="Next action"]')).toBeNull();
  });

  it("says when earlier analyses have no date, keeping the known count", async () => {
    await render();
    await show("Discover");
    expect(section("Discover").textContent).not.toContain("Partial historical data");

    const discover = outcomes.metrics.discover;
    outcomes.metrics.discover = discover.map((metric) => (metric.short === "ready" ? { ...metric, partial: true } : metric));
    await render();
    for (const text of ["9Sources analyzed", "Partial historical data"]) expect(section("Discover").textContent).toContain(text);
    outcomes.metrics.discover = discover;
  });

  it("shows what Discover found, by type", async () => {
    await render();
    await show("Discover");

    for (const text of ["12New sources discovered", "Discovered by type", "social videos12"]) expect(section("Discover").textContent).toContain(text);
  });

  it("shows in Discover the analysis of the Sources and their recurring patterns as bars against the most frequent one", async () => {
    await render();
    await show("Discover");

    const discover = section("Discover");
    for (const text of ["9Sources analyzed", "Awaiting analysis0", "handwritten note4"]) expect(discover.textContent).toContain(text);
    expect(discover.textContent!.indexOf("Discovered by type")).toBeLessThan(discover.textContent!.indexOf("handwritten note4"));
    expect(Array.from(discover.querySelectorAll<HTMLElement>("dl [style]"), (bar) => bar.style.width)).toEqual(["100%", "100%", "50%"]);
  });

  it("draws what Publish published as a ring, with every value in its legend", async () => {
    await render();
    await show("Publish");

    const publish = section("Publish");
    for (const text of ["5Published", "Published5", "Failed1", "Scheduled now0", "2Channels", "Example blog4", "@example1"]) expect(publish.textContent).toContain(text);
    expect(Array.from(publish.querySelectorAll("circle title"), (title) => title.textContent)).toEqual(["Published: 5", "Failed: 1", "@example: 1", "Example blog: 4"]);
  });

  it("chooses the Agent of a phase where several provide it", async () => {
    await render();
    await show("Learn");
    const select = field<HTMLSelectElement>("strategic_review");
    expect(select.value).toBe("job-a");
    await change(select, "job-b");

    expect(mutations["marketing_loop.chooseJob"]).toHaveBeenCalledWith({ jobId: "job-b" });
  });

  it("counts the issues and opens the phase of one on demand", async () => {
    await render({ pausedByMigration: [{ jobId: "job-b", type: "strategic_review", agentName: "Other Strategy" }] });
    expect(document.body.textContent).not.toContain("Paused by the upgrade");

    await click(button("3 issues"));
    expect(document.body.textContent).toContain("Strategic Review of Other Strategy");
    await click(Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "PublishNo Publisher is connected.")!);

    expect(section("Publish")).not.toBeNull();
  });

  it("says in Learn when nothing will be planned", async () => {
    await render({}, { nextReviewAt: null, planningStopped: { message: "Nothing will be planned automatically: the Strategic Review is paused.", path: "jobs" } });
    await show("Learn");

    expect(section("Learn").textContent).toContain("the Strategic Review is paused.");
  });

  it("says why a format is unavailable", async () => {
    await render({}, { unavailableFormats: [{ format: "carousel", reasons: ["No active Agent offers it."] }] });
    await show("Plan");

    expect(section("Plan").textContent).toContain("carousel is unavailable");
    expect(section("Plan").textContent).toContain("No active Agent offers it.");
  });

  it("sums up production and leaves starting and cancelling to Content Plans", async () => {
    await render();
    await show("Create");

    const create = section("Create");
    for (const text of ["3Approved",  "Videos3", "1 missed production start"]) expect(create.textContent).toContain(text);
    // What needs the user sits under the title, before the results.
    expect(create.textContent!.indexOf("1 missed production start")).toBeLessThan(create.textContent!.indexOf("3Approved"));
    expect(linkIn(create, "1 missed production start")).toBe("/projects/instance-1/content-plans");
    expect(linkIn(create, "Review Missions (2)")).toBe("/projects/instance-1/missions");
    // What is in production is not counted: the phase pulses instead.
    expect(create.textContent).not.toContain("In production");
    expect(create.querySelector('[data-slot="tooltip-trigger"]')?.textContent).toBe("Operational · In progress");
    expect(tiles().find((tile) => tile.textContent?.startsWith("Create"))!.querySelector(".animate-loop-pulse")).not.toBeNull();
    // Counted once, on the action.
    expect(create.textContent).not.toContain("To validate");
    expect(create.textContent).not.toContain("Start production");
  });

  it("tells a figure nothing was read for from a zero, and asks for production targets in Plan", async () => {
    await render();
    await show("Measure");
    expect(section("Measure").textContent).toContain("4Publications measured");
    expect(section("Measure").textContent).toContain("Views0");
    expect(section("Measure").textContent).toContain("—Example AnalyticsEngagement rate");

    await show("Plan");
    for (const text of ["Current content plan · Cycle #3 · Mar 7 – Mar 14", "11Planned", "Approved8", "To approve3"]) expect(section("Plan").textContent).toContain(text);
    expect(linkIn(section("Plan"), "Set production targetsWhat to produce, and how often.")).toBe("/projects/instance-1/jobs");
  });

  it("says per format and destination whether results are measured, with the date of the latest reading tried", async () => {
    await render({}, {
      coverage: [
        { format: "video", target: "social:example", destination: "Example channel", state: "failing", lastAttemptAt: Date.UTC(2030, 2, 1, 6) },
        { format: "video", target: "blog:example", destination: "Example blog", state: "measured", lastAttemptAt: Date.UTC(2029, 10, 4, 6) },
        { format: "short", target: "social:example", destination: "Example channel", state: "awaiting_data" },
        { format: "article", target: "blog:example", destination: "Example blog", state: "not_measurable" },
      ],
    });
    await show("Measure");

    expect(tiles().find((tile) => tile.textContent?.startsWith("Measure"))!.textContent).toContain("1/4 measured");
    const rows = [...section("Measure").querySelectorAll("li")].map((row) => row.textContent);
    expect(rows).toEqual([
      expect.stringMatching(/video on Example channel.*Failing.*Latest reading Mar 1, 2030/),
      expect.stringMatching(/video on Example blog.*Measured.*Latest reading Nov 4, 2029/),
      expect.stringMatching(/short on Example channel.*Never measured/),
      expect.not.stringMatching(/Latest reading|Never measured/),
    ]);
    expect(section("Measure").textContent).toContain("Feedback coverage");
    // Feedback coverage has no window of its own; only the totals above it speak of the last 30 days.
    expect(rows.join(" ")).not.toMatch(/last \d+ days/i);
  });

  it("says when the coverage was read in part", async () => {
    await render({}, { coveragePartial: true });
    await show("Measure");
    expect(section("Measure").textContent).toContain("Too many publications or readings to check them all");
  });

  it("links to the production targets while there is no coverage to list", async () => {
    await render();
    await show("Measure");
    expect(linkIn(section("Measure"), "Feedback coverageAdd a target to see what is measured.")).toBe("/projects/instance-1/jobs");
  });
});
