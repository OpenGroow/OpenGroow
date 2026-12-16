/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectOverviewPage } from "../src/components/project-overview-page";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const dismissMock = vi.fn();
let checklist: { brandCoreDefined: boolean; agentActive: boolean; dismissed: boolean } | null | undefined;

vi.mock("convex/react", () => ({
  useQuery: (key: string) => (key === "project_setup_checklist.get" ? checklist : undefined),
  useMutation: (key: string) => (key === "project_setup_checklist.dismiss" ? dismissMock : vi.fn()),
}));
vi.mock("@convex/_generated/api", () => ({
  api: {
    project_overview: { projectOverview: "project_overview.projectOverview" },
    project_agents: { listByInstance: "project_agents.listByInstance" },
    loop_phases: { get: "loop_phases.get" },
    loop_outcomes: { get: "loop_outcomes.get" },
    sources: { counts: "sources.counts" },
    source_platforms: { forInstance: "source_platforms.forInstance" },
    jobs: { runNow: "jobs.runNow" },
    engine_control: { get: "engine_control.get" },
    strategic_cycles: { prepare: "strategic_cycles.prepare", retryReview: "strategic_cycles.retryReview", planWithoutReview: "strategic_cycles.planWithoutReview", regenerate: "strategic_cycles.regenerate" },
    project_setup_checklist: {
      get: "project_setup_checklist.get",
      dismiss: "project_setup_checklist.dismiss",
    },
  },
}));
vi.mock("@/src/hooks/use-project-manifests", () => ({
  useProjectManifests: () => ({ manifests: [] }),
}));
vi.mock("@/src/hooks/use-authenticated-instances", () => ({
  useAuthenticatedInstances: () => undefined,
}));

describe("Project setup checklist on the Overview", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    dismissMock.mockReset().mockResolvedValue(null);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function render(state: typeof checklist) {
    checklist = state;
    await act(async () => root.render(<ProjectOverviewPage projectId="project-1" />));
    return container.querySelector<HTMLElement>('[data-slot="project-setup-checklist"]');
  }

  function item(section: HTMLElement, name: string) {
    const link = Array.from(section.querySelectorAll("a")).find((a) => a.textContent?.includes(name));
    if (!link) throw new Error(`Checklist item not found: ${name}`);
    return link;
  }

  it("lists both items to do, with their progress and where they lead", async () => {
    const section = await render({ brandCoreDefined: false, agentActive: false, dismissed: false });

    expect(section).not.toBeNull();
    expect(section!.textContent).toContain("0 of 2 done");
    expect(item(section!, "Define your Brand Core").getAttribute("href")).toBe("/projects/project-1/brand");
    expect(item(section!, "Set up your first Agent").getAttribute("href")).toBe("/projects/project-1/agents");
    expect(item(section!, "Define your Brand Core").getAttribute("data-done")).toBe("false");
  });

  it("sits at the top of the Overview, before its metrics", async () => {
    const section = await render({ brandCoreDefined: false, agentActive: false, dismissed: false });
    const header = container.querySelector("h1");

    expect(header!.compareDocumentPosition(section!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("checks the items that are done", async () => {
    const section = await render({ brandCoreDefined: true, agentActive: false, dismissed: false });

    expect(section!.textContent).toContain("1 of 2 done");
    expect(item(section!, "Define your Brand Core").getAttribute("data-done")).toBe("true");
    expect(item(section!, "Set up your first Agent").getAttribute("data-done")).toBe("false");
  });

  it("is not shown once both items are done, dismissed or not", async () => {
    expect(await render({ brandCoreDefined: true, agentActive: true, dismissed: false })).toBeNull();
    expect(await render({ brandCoreDefined: true, agentActive: true, dismissed: true })).toBeNull();
  });

  it("is not shown once dismissed, nor while loading or for a Project out of reach", async () => {
    expect(await render({ brandCoreDefined: false, agentActive: false, dismissed: true })).toBeNull();
    expect(await render(undefined)).toBeNull();
    expect(await render(null)).toBeNull();
  });

  it("dismisses it for this Project", async () => {
    const section = await render({ brandCoreDefined: false, agentActive: true, dismissed: false });
    const dismiss = section!.querySelector<HTMLButtonElement>('button[aria-label="Dismiss setup checklist"]');

    await act(async () => dismiss!.click());

    expect(dismissMock).toHaveBeenCalledWith({ instanceId: "project-1" });
  });
});
