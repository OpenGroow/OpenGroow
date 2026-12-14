/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorialCalendarContent } from "../src/components/editorial-calendar-page";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const useQueryMock = vi.fn();
const mutationMock = vi.fn();
vi.mock("convex/react", () => ({ useQuery: (...args: unknown[]) => useQueryMock(...args), useMutation: (key: string) => (args: unknown) => mutationMock(key, args) }));
vi.mock("@convex/_generated/api", () => ({ api: { production_start: { start: "production_start.start" }, editorial_calendar: { range: "editorial_calendar.range" }, project_templates: { listForProject: "project_templates.listForProject" }, template_images: { agentImages: "template_images.agentImages" } } }));

vi.mock("../src/components/platform-logo", () => ({ PlatformLogo: ({ service }: { service: string }) => <span data-logo={service} /> }));

const item = (over: Record<string, unknown> = {}) => ({
  _id: "pc-1", planId: "plan-1", contentType: "video", title: "Reaction to article 1", brief: "Film a silent close-up reaction.", plannedAt: "2030-03-06",
  decision: { ref: "C2-d1", kind: "maintain", statement: "Keep the silent reactions" }, rationale: "Reactions led last month.", publishTargets: ["social:example"], targets: [{ target: "social:example", label: "@handle1", service: "social", adapter: "example" }], creativeFamily: { name: "Reaction" }, plan: { periodStart: "2030-03-04", periodEnd: "2030-03-10" }, instanceId: "instance-1", status: "approved", missionDeleted: false, missionStatus: null, ...over,
});

describe("EditorialCalendarContent", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2030, 2, 8, 12));
    useQueryMock.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  async function render(items: unknown[] | undefined, truncated = false) {
    useQueryMock.mockImplementation((key: string, args: { from: string; to: string }) => (key === "project_templates.listForProject" ? [{ id: "producer", name: "Producer Agent" }] : key === "template_images.agentImages" ? { producer: "data:image/png;base64,AA==" } : items === undefined ? undefined : { items: items.filter((i) => (i as { plannedAt: string }).plannedAt >= args.from && (i as { plannedAt: string }).plannedAt <= args.to), truncated }));
    await act(async () => root.render(<EditorialCalendarContent instanceId="instance-1" />));
  }
  const text = () => document.body.textContent ?? "";
  const click = async (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
  const button = (label: string) => Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);

  it("queries the visible month and shows contents on their day in month view", async () => {
    await render([item(), item({ _id: "pc-2", planId: "plan-2", title: "From another plan", plannedAt: "2030-03-20" })]);
    expect(useQueryMock).toHaveBeenCalledWith("editorial_calendar.range", { instanceId: "instance-1", from: "2030-03-01", to: "2030-03-31" });
    expect(text()).toContain("March 2030");
    expect(document.querySelector("[data-day='2030-03-06']")?.textContent).toContain("Reaction to article 1");
    expect(document.querySelector("[data-day='2030-03-20']")?.textContent).toContain("From another plan");
  });

  it("says where each production stands, and links the Mission of a started content from its details", async () => {
    await render([item({ production: { startedAt: 1, missionId: "m-1", trigger: "automatic" }, missionStatus: "to_validate" }), item({ _id: "pc-2", plannedAt: "2030-03-20" })]);
    expect(document.querySelector("[data-day='2030-03-06']")?.textContent).toContain("To validate");
    expect(document.querySelector("[data-day='2030-03-20']")?.textContent).toContain("No Mission");
    await click(document.querySelector("[data-day='2030-03-06'] button"));
    expect(document.querySelector("[aria-label='Content details'] a[href='/projects/instance-1/missions/m-1']")).not.toBeNull();
  });

  it("navigates across months", async () => {
    await render([item({ _id: "pc-3", title: "April content", plannedAt: "2030-04-02" })]);
    expect(text()).not.toContain("April content");
    await click(button("Next month"));
    expect(text()).toContain("April 2030");
    expect(text()).toContain("April content");
    await click(button("Previous month"));
    await click(button("Previous month"));
    expect(text()).toContain("February 2030");
  });

  it("lists the month's contents by date in list view", async () => {
    await render([item({ _id: "pc-2", title: "Later", plannedAt: "2030-03-12" }), item()]);
    await click(button("List"));
    expect(Array.from(document.querySelectorAll("li[data-content]")).map((li) => li.getAttribute("data-content"))).toEqual(["pc-1", "pc-2"]);
  });

  it("shows details with a link to the originating plan", async () => {
    await render([item()]);
    await click(document.querySelector("[data-day='2030-03-06'] button"));
    const details = document.querySelector("[aria-label='Content details']")!;
    for (const expected of ["Reaction to article 1", "Film a silent close-up reaction.", "Reactions led last month.", "@handle1", "Maintain", "Keep the silent reactions", "Video", "Production Brief", "Why This Content", "Publish targets", "Reaction"]) expect(details.textContent).toContain(expected);
    expect(details.querySelector("[data-logo='social']")).not.toBeNull();
    expect(details.querySelector("[data-slot='content-thumbnail']")).not.toBeNull();
    expect(details.querySelector("a")?.getAttribute("href")).toBe("/projects/instance-1/content-plans#plan-plan-1");
  });

  it("marks the selected content and shows the format, not the decision, in its chip", async () => {
    await render([item()]);
    const chip = document.querySelector("[data-day='2030-03-06'] button")!;
    expect(chip.textContent).toContain("Video");
    expect(chip.textContent).not.toContain("Maintain");
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    await click(chip);
    expect(chip.getAttribute("aria-pressed")).toBe("true");
  });

  it("shows the image of the producing Agent on its chip, and none when the Agent is unknown", async () => {
    await render([item({ templateId: "producer" }), item({ _id: "pc-2", plannedAt: "2030-03-07", templateId: "gone" })]);
    const agent = document.querySelector("[data-day='2030-03-06'] [data-content-agent]");
    expect(agent?.getAttribute("title")).toBe("Producer Agent");
    expect(agent?.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AA==");
    expect(document.querySelector("[data-day='2030-03-07'] [data-content-agent]")).toBeNull();
  });

  it("shows the image of the producing Agent in list view", async () => {
    await render([item({ templateId: "producer" })]);
    await click(button("List"));
    expect(document.querySelector("li[data-content='pc-1'] [data-content-agent] img")?.getAttribute("src")).toBe("data:image/png;base64,AA==");
  });

  it("falls back to the raw target key when the query carries no resolved targets", async () => {
    await render([item({ targets: undefined })]);
    await click(document.querySelector("[data-day='2030-03-06'] button"));
    expect(document.querySelector("[aria-label='Content details']")?.textContent).toContain("social:example");
  });

  it("edits nothing, only starts a production, and never speaks of scheduled Publication", async () => {
    await render([item()]);
    await click(document.querySelector("[data-day='2030-03-06'] button"));
    expect(document.querySelectorAll("input, textarea, select, [draggable='true']").length).toBe(0);
    const labels = Array.from(document.querySelectorAll("button")).map((b) => b.getAttribute("aria-label") || b.textContent?.trim());
    expect(labels.every((l) => ["List", "Month", "Previous month", "Next month", "Today", "Start production", undefined, null].includes(l) || /Reaction to article/.test(l ?? ""))).toBe(true);
    expect(text()).not.toMatch(/scheduled|publication|publishes on|will be published|\bedit\b|delete|produce/i);
  });

  it("says when the month holds more contents than are shown", async () => {
    await render([item()], true);
    expect(document.querySelector("[role='status']")?.textContent).toContain("more contents than can be shown");
    await render([item()], false);
    expect(document.querySelector("[role='status']")?.textContent).not.toContain("more contents than can be shown");
  });

  it("shows empty and loading states", async () => {
    await render([]);
    expect(text()).toContain("No approved content this month");
    await act(async () => root.unmount());
    root = createRoot(container);
    await render(undefined);
    expect(text()).toContain("Loading");
  });
});
