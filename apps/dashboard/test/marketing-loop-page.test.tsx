/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarketingLoopContent } from "../src/components/marketing-loop-page";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const useQueryMock = vi.fn();
const mutations: Record<string, ReturnType<typeof vi.fn>> = {
  "marketing_loop.configure": vi.fn(),
  "marketing_loop.chooseJob": vi.fn(),
};

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: (ref: string) => mutations[ref],
}));

vi.mock("@convex/_generated/api", () => ({
  api: {
    marketing_loop: { get: "marketing_loop.get", configure: "marketing_loop.configure", chooseJob: "marketing_loop.chooseJob" },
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

describe("MarketingLoopContent", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useQueryMock.mockReset();
    for (const fn of Object.values(mutations)) fn.mockReset().mockResolvedValue(null);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function render(overrides: Record<string, unknown> = {}) {
    useQueryMock.mockReturnValue({ settings, singleTypes, pausedByMigration: [], ...overrides });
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

  it("chooses the Job that performs a type, grouped by Loop phase", async () => {
    await render();

    const headings = Array.from(container.querySelectorAll("h3")).map((h) => h.textContent);
    expect(headings).toEqual(["Understand", "Learn"]);
    expect(container.textContent).toContain("No Agent provides Source enrichment yet");
    const select = field<HTMLSelectElement>("strategic_review");
    expect(select.value).toBe("job-a");
    await change(select, "job-b");

    expect(mutations["marketing_loop.chooseJob"]).toHaveBeenCalledWith({ jobId: "job-b" });
  });

  it("says when the chosen Job is paused", async () => {
    await render({ singleTypes: [{ ...singleTypes[1], chosenJobId: "job-b" }] });

    expect(container.textContent).toContain("This Job is paused");
  });

  it("says which duplicate Jobs the upgrade paused", async () => {
    await render({ pausedByMigration: [{ jobId: "job-b", type: "strategic_review", agentName: "Other Strategy" }] });

    expect(container.textContent).toContain("Paused by the upgrade");
    expect(container.textContent).toContain("Strategic Review of Other Strategy");
  });
});
