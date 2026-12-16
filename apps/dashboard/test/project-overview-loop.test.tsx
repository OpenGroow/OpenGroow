/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoopOperation, LoopPhaseView } from "@opengroow/protocol/loop-view";
import type { LoopPhase } from "@opengroow/protocol/marketing-loop";
import { ProjectOverviewPage } from "../src/components/project-overview-page";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const runNowMock = vi.fn();
const prepareMock = vi.fn();
let queries: Record<string, unknown> = {};

vi.mock("convex/react", () => ({
  useQuery: (key: string) => queries[key],
  useMutation: (key: string) => (key === "jobs.runNow" ? runNowMock : key === "strategic_cycles.prepare" ? prepareMock : vi.fn()),
}));
vi.mock("@convex/_generated/api", () => ({
  api: {
    project_overview: { projectOverview: "project_overview.projectOverview" },
    project_agents: { listByInstance: "project_agents.listByInstance" },
    engine_control: { get: "engine_control.get" },
    project_setup_checklist: { get: "project_setup_checklist.get", dismiss: "project_setup_checklist.dismiss" },
    loop_phases: { get: "loop_phases.get" },
    loop_outcomes: { get: "loop_outcomes.get" },
    sources: { counts: "sources.counts" },
    source_platforms: { forInstance: "source_platforms.forInstance" },
    jobs: { runNow: "jobs.runNow" },
    strategic_cycles: { prepare: "strategic_cycles.prepare" },
  },
}));
vi.mock("@/src/hooks/use-project-manifests", () => ({
  useProjectManifests: () => ({ manifests: [] }),
}));
vi.mock("@/src/hooks/use-authenticated-instances", () => ({
  useAuthenticatedInstances: () => undefined,
}));

const ORDER: LoopPhase[] = ["discover", "plan", "create", "publish", "measure", "learn"];

function jobOperation(id: string, name: string, running = false): LoopOperation {
  return {
    id,
    name,
    kind: "job",
    performers: ["Example Agent"],
    trigger: { recurrence: { unit: "weekly", dayOfWeek: 1, hour: 9, minute: 0, timezone: "UTC" } },
    job: { id, templateId: "example/agent", state: "active", running },
  };
}

const automatic = (id: string, extra: Partial<LoopOperation> = {}): LoopOperation => ({
  id,
  name: id,
  kind: "automatic",
  performers: [],
  trigger: { when: "Always" },
  ...extra,
});

/** A Project where every phase is configured and quiet. */
function configured(): Record<LoopPhase, LoopPhaseView> {
  const view = (phase: LoopPhase, operations: LoopOperation[]): LoopPhaseView => ({
    phase,
    required: true,
    readiness: "ready",
    activity: null,
    missing: [],
    blockers: [],
    waiting: [],
    operations,
  });
  return {
    discover: view("discover", [jobOperation("job-ingest", "Source collection")]),
    plan: view("plan", [jobOperation("job-plan", "Content Planning")]),
    create: view("create", [automatic("creative-missions", { kind: "mission", performers: ["Example Agent"], lastAt: Date.now() - 60_000 })]),
    publish: view("publish", [automatic("publishing", { performers: ["Example Publisher"] })]),
    measure: view("measure", [automatic("performance-readings", { performers: ["Example Analytics"] })]),
    learn: view("learn", [jobOperation("job-review", "Strategic Review")]),
  };
}

type Outcomes = {
  plan: { period?: { cycleNumber: number; start?: string; end?: string; status: "draft" | "approved" }; latestCycleNumber?: number };
  learn: { reviewedAt: number } | null;
};

/** A Source type an Agent of the Project declares: Sources can be brought in. */
const PLATFORM = { templateId: "example/source", sourceId: "example-post", name: "Example", shared: true };

function serve(
  phases: Record<LoopPhase, LoopPhaseView>,
  { outcomes, sources = 3, platforms = [] }: { outcomes?: Partial<Outcomes>; sources?: number; platforms?: unknown[] } = {},
) {
  queries = {
    "loop_phases.get": { phases: ORDER.map((phase) => phases[phase]) },
    "loop_outcomes.get": { plan: {}, learn: { reviewedAt: Date.now() - 3_600_000, learnings: [] }, ...outcomes },
    "sources.counts": { total: sources, capped: false },
    "source_platforms.forInstance": platforms,
  };
}

describe("Marketing Loop phase cards on the Overview", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    runNowMock.mockReset().mockResolvedValue(null);
    prepareMock.mockReset().mockResolvedValue({ cycleId: "cycle-1", number: 1 });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function render() {
    await act(async () => root.render(<ProjectOverviewPage projectId="project-1" />));
  }

  function card(phase: LoopPhase): HTMLElement {
    const found = container.querySelector<HTMLElement>(`[data-slot="loop-phase-card"][data-phase="${phase}"]`);
    if (!found) throw new Error(`No card for ${phase}`);
    return found;
  }

  function action(phase: LoopPhase): HTMLElement {
    const found = card(phase).querySelector<HTMLElement>('[data-slot="loop-phase-action"]');
    if (!found) throw new Error(`No action on ${phase}`);
    return found;
  }

  it("shows the six phases in loop order, after the header", async () => {
    serve(configured());
    await render();

    const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-slot="loop-phase-card"]'));
    expect(cards.map((c) => c.dataset.phase)).toEqual(ORDER);
    expect(cards.map((c) => c.querySelector("h3")?.textContent)).toEqual(["Discover", "Plan", "Create", "Publish", "Measure", "Learn"]);
    expect(container.querySelector("h1")!.compareDocumentPosition(cards[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("opens the replay of How it works from the header", async () => {
    serve(configured());
    await render();

    const link = Array.from(container.querySelectorAll("a")).find((a) => a.textContent?.includes("How it works"));
    expect(link?.getAttribute("href")).toBe("/welcome?from=project-1");
  });

  it("shows nothing of the loop while it loads or for a Project out of reach", async () => {
    queries = { "loop_phases.get": null };
    await render();
    expect(container.querySelector('[data-slot="loop-phase-card"]')).toBeNull();
  });

  it("leads a configured loop to the places where it is used", async () => {
    serve(configured(), { outcomes: { plan: { period: { cycleNumber: 1, start: "2026-12-07", end: "2026-12-13", status: "approved" }, latestCycleNumber: 1 } } });
    await render();

    expect(action("discover").textContent).toBe("View sources");
    expect(action("discover").getAttribute("href")).toBe("/projects/project-1/sources");
    expect(action("plan").textContent).toBe("View plan");
    expect(action("plan").getAttribute("href")).toBe("/projects/project-1/content-plans");
    expect(card("plan").querySelector('a[href="/projects/project-1/editorial-calendar"]')).not.toBeNull();
    expect(action("create").textContent).toBe("View missions");
    expect(action("create").getAttribute("href")).toBe("/projects/project-1/missions");
    expect(action("publish").textContent).toBe("View publications");
    expect(action("publish").getAttribute("href")).toBe("/projects/project-1/analytics");
    expect(action("measure").textContent).toBe("View performance");
    expect(action("measure").getAttribute("href")).toBe("/projects/project-1/analytics");
    expect(action("learn").textContent).toBe("View strategic memory");
    expect(action("learn").getAttribute("href")).toBe("/projects/project-1/memory");
    for (const phase of ORDER) expect(card(phase).dataset.presentation).toBe("configured");
    // No green badge by default.
    expect(container.querySelector('[data-slot="loop-phases"]')!.textContent).not.toContain("Operational");
  });

  it("offers a neutral set-up action for each phase nobody performs yet", async () => {
    const phases = configured();
    const noAgent = (message: string) => [{ message, path: "agents" }];
    phases.discover = { ...phases.discover, readiness: "not_configured", required: false, operations: [{ id: "manual-sources", name: "Manual", kind: "manual", performers: [], trigger: { when: "x" }, path: "sources" }], missing: noAgent("No Agent provides Source collection.") };
    phases.plan = { ...phases.plan, readiness: "incomplete", operations: [], missing: noAgent("No Agent provides Content Planning.") };
    phases.create = { ...phases.create, readiness: "incomplete", operations: [automatic("creative-missions", { kind: "mission" })], missing: noAgent("No active Agent can produce content to publish.") };
    phases.publish = { ...phases.publish, readiness: "incomplete", operations: [automatic("publishing")], missing: [{ message: "No Publisher is connected.", path: "publishers" }] };
    phases.measure = { ...phases.measure, readiness: "incomplete", operations: [automatic("performance-readings")], missing: [{ message: "No Analytics Adapter is connected to a channel you publish to.", path: "publishers" }] };
    phases.learn = { ...phases.learn, readiness: "incomplete", operations: [], missing: noAgent("No Agent provides Strategic Review.") };
    serve(phases, { sources: 0, outcomes: { learn: null } });
    await render();

    const expected: Record<LoopPhase, [string, string]> = {
      discover: ["Explore agents", "/projects/project-1/agents"],
      plan: ["Set up content planning", "/projects/project-1/agents"],
      create: ["Explore agents", "/projects/project-1/agents"],
      publish: ["Connect publisher", "/projects/project-1/publishers"],
      measure: ["Connect analytics", "/projects/project-1/publishers"],
      learn: ["Set up strategic review", "/projects/project-1/agents"],
    };
    for (const phase of ORDER) {
      expect(card(phase).dataset.presentation).toBe("not_set_up");
      expect(action(phase).textContent).toBe(expected[phase][0]);
      expect(action(phase).getAttribute("href")).toBe(expected[phase][1]);
    }
    expect(card("plan").textContent).toContain("No Agent provides Content Planning.");
    // Not set up is not a problem: no warning on the Overview.
    expect(container.querySelector('[data-slot="loop-phases"]')!.textContent).not.toContain("Incomplete configuration");
  });

  it("leads a creative Mission type without Recipe to the Recipes", async () => {
    const phases = configured();
    phases.create = { ...phases.create, readiness: "incomplete", missing: [{ message: "No Production Recipe for video.", path: "recipes" }] };
    serve(phases);
    await render();

    expect(action("create").textContent).toBe("Open recipes");
    expect(action("create").getAttribute("href")).toBe("/projects/project-1/recipes");
  });

  it("keeps a partly configured Create in use: review, missions and running stay reachable", async () => {
    const phases = configured();
    const partly = { readiness: "incomplete" as const, missing: [{ message: "No active Agent can produce video.", path: "agents" }] };
    phases.create = { ...phases.create, ...partly, activity: "waiting", waiting: [{ message: "1 deliverable is waiting for your approval.", path: "missions/mission-1" }] };
    serve(phases);
    await render();
    expect(card("create").dataset.presentation).toBe("configured");
    expect(action("create").textContent).toBe("Review content");

    phases.create = { ...phases.create, ...partly, activity: "running", waiting: [] };
    serve(phases);
    await render();
    expect(card("create").dataset.presentation).toBe("running");
    expect(action("create").textContent).toBe("View missions");
  });

  it("keeps a partly configured Measure in use", async () => {
    const phases = configured();
    phases.measure = { ...phases.measure, readiness: "incomplete", missing: [{ message: "Channel Example is not measured.", path: "publishers" }] };
    serve(phases);
    await render();
    expect(card("measure").dataset.presentation).toBe("configured");
    expect(action("measure").textContent).toBe("View performance");
  });

  it("lets Sources be added by hand when no Source collection runs", async () => {
    const phases = configured();
    const manualOnly = {
      readiness: "not_configured" as const,
      required: false,
      operations: [{ id: "manual-sources", name: "Manual", kind: "manual" as const, performers: [], trigger: { when: "x" }, path: "sources" }],
      missing: [{ message: "No Agent provides Source collection.", path: "agents" }],
    };
    phases.discover = { ...phases.discover, ...manualOnly };
    serve(phases, { sources: 0, platforms: [PLATFORM] });
    await render();
    expect(card("discover").dataset.presentation).toBe("configured");
    expect(action("discover").textContent).toBe("Add source");
    expect(action("discover").getAttribute("href")).toBe("/projects/project-1/sources");

    serve(phases, { sources: 2 });
    await render();
    expect(card("discover").dataset.presentation).toBe("configured");
    expect(action("discover").textContent).toBe("View sources");
  });

  it("asks to add the first Source and to create the first Mission", async () => {
    const phases = configured();
    phases.create = { ...phases.create, operations: [automatic("creative-missions", { kind: "mission", performers: ["Example Agent"] })] };
    serve(phases, { sources: 0 });
    await render();

    expect(action("discover").textContent).toBe("Add source");
    expect(action("discover").getAttribute("href")).toBe("/projects/project-1/sources");
    expect(action("create").textContent).toBe("Create mission");
    expect(action("create").getAttribute("href")).toBe("/projects/project-1/missions?create=1");
  });

  it("opens the draft Content Plan and the deliverables to review", async () => {
    const phases = configured();
    phases.plan = { ...phases.plan, activity: "waiting", waiting: [{ message: "A Content Plan is waiting for your approval.", path: "content-plans" }] };
    phases.create = { ...phases.create, activity: "waiting", waiting: [{ message: "1 deliverable is waiting for your approval.", path: "missions/mission-1" }] };
    serve(phases, { outcomes: { plan: { period: { cycleNumber: 2, status: "draft" }, latestCycleNumber: 2 } } });
    await render();

    expect(action("plan").textContent).toBe("Review plan");
    expect(action("plan").getAttribute("href")).toBe("/projects/project-1/content-plans");
    expect(card("plan").textContent).toContain("A Content Plan is waiting for your approval.");
    expect(action("create").textContent).toBe("Review content");
    expect(action("create").getAttribute("href")).toBe("/projects/project-1/missions/mission-1");
  });

  it("shows what runs and where to follow it", async () => {
    const phases = configured();
    phases.plan = { ...phases.plan, activity: "running", operations: [jobOperation("job-plan", "Content Planning", true)] };
    phases.create = { ...phases.create, activity: "running" };
    serve(phases);
    await render();

    expect(card("plan").dataset.presentation).toBe("running");
    expect(card("plan").querySelector('[data-slot="loop-phase-running"]')).not.toBeNull();
    expect(action("plan").textContent).toBe("View progress");
    expect(action("plan").getAttribute("href")).toBe("/projects/project-1/jobs");
    expect(card("create").dataset.presentation).toBe("running");
    expect(action("create").textContent).toBe("View missions");
    expect(card("learn").querySelector('[data-slot="loop-phase-running"]')).toBeNull();
  });

  it("warns of a real blocker only, with the action that fixes it", async () => {
    const phases = configured();
    phases.publish = { ...phases.publish, activity: "blocked", blockers: [{ message: "Publication to Example failed.", path: "missions/mission-2" }] };
    serve(phases);
    await render();

    expect(card("publish").dataset.presentation).toBe("blocked");
    expect(card("publish").textContent).toContain("Publication to Example failed.");
    expect(action("publish").textContent).toBe("Open Mission");
    expect(action("publish").getAttribute("href")).toBe("/projects/project-1/missions/mission-2");
    expect(container.querySelectorAll('[data-presentation="blocked"]')).toHaveLength(1);
  });

  it("generates the first content plan by preparing the Project's first Strategic Cycle", async () => {
    serve(configured());
    await render();

    expect(action("plan").textContent).toBe("Generate your first content plan");
    await act(async () => action("plan").click());

    expect(prepareMock).toHaveBeenCalledWith({ instanceId: "project-1" });
    expect(runNowMock).not.toHaveBeenCalled();
  });

  it("prepares the next cycle once a cycle has ended, and shows a refusal", async () => {
    prepareMock.mockRejectedValue(new Error("Uncaught ConvexError: Set at least one production target in the strategic configuration before preparing a cycle."));
    serve(configured(), { outcomes: { plan: { latestCycleNumber: 3 } } });
    await render();

    expect(card("plan").textContent).toContain("No cycle is planned.");
    expect(action("plan").textContent).toBe("Prepare next cycle");
    await act(async () => action("plan").click());

    expect(prepareMock).toHaveBeenCalledWith({ instanceId: "project-1" });
    expect(card("plan").querySelector('[role="alert"]')?.textContent).toContain("Set at least one production target");
  });

  it("says until when the approved cycle runs", async () => {
    serve(configured(), { outcomes: { plan: { period: { cycleNumber: 4, start: "2026-12-07", end: "2026-12-13", status: "approved" }, latestCycleNumber: 4 } } });
    await render();
    expect(card("plan").textContent).toContain("Cycle #4 approved, until 2026-12-13.");
  });

  it("disables the preparation with its reason while a Run of the Job is in flight", async () => {
    const phases = configured();
    phases.plan = {
      ...phases.plan,
      activity: "blocked",
      blockers: [{ message: "The last Content Planning failed." }],
      operations: [jobOperation("job-plan", "Content Planning", true)],
    };
    serve(phases);
    await render();

    expect(action("plan").textContent).toBe("Generate your first content plan");
    expect((action("plan") as HTMLButtonElement).disabled).toBe(true);
    expect(card("plan").textContent).toContain("This job is already running.");
    await act(async () => action("plan").click());
    expect(prepareMock).not.toHaveBeenCalled();
  });

  it("runs the first Strategic Review with the chosen Job's Run Now, and shows its refusal", async () => {
    runNowMock.mockRejectedValue(new Error("Uncaught Error: This job is already running."));
    serve(configured(), { outcomes: { learn: null } });
    await render();

    expect(action("learn").textContent).toBe("Run strategic review");
    await act(async () => action("learn").click());

    expect(runNowMock).toHaveBeenCalledWith({ jobId: "job-review" });
    expect(card("learn").querySelector('[role="alert"]')?.textContent).toBe("This job is already running.");
  });
});
