/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreativeUnclassifiedContent } from "../src/components/creative-unclassified-page";

// Ticket #390: the Suggest families button and the banner of the Unclassified Sources page.

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no PointerEvent, which the Checkbox primitive dispatches on click.
globalThis.PointerEvent ??= MouseEvent as typeof PointerEvent;

const useQueryMock = vi.fn();
const usePaginatedQueryMock = vi.fn();
const suggestMock = vi.fn();
const noop = vi.fn().mockResolvedValue(undefined);

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  usePaginatedQuery: (...args: unknown[]) => usePaginatedQueryMock(...args),
  useMutation: (ref: string) => (ref === "family_suggestion.suggestFamilies" ? suggestMock : noop),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

vi.mock("@/src/hooks/use-source-filter-options", () => ({ useSourceFilterOptions: () => [] }));

vi.mock("@convex/_generated/api", () => ({
  api: {
    creative_families: { list: "creative_families.list", listUnclassified: "creative_families.listUnclassified" },
    creative_family_sources: { assign: "creative_family_sources.assign", remove: "creative_family_sources.remove" },
    family_suggestion: { suggestFamilies: "family_suggestion.suggestFamilies" },
    family_suggestion_status: { get: "family_suggestion_status.get" },
    source_thumbnails: { request: "source_thumbnails.request" },
    source_platforms: { forInstance: "source_platforms.forInstance" },
    project_agents: { listByInstance: "project_agents.listByInstance" },
  },
}));

const source = (i: number) => ({
  _id: `src-${i}`, templateId: "@opengroow/seo", sourceId: "post", label: "Post", family: "social-video",
  origin: `https://example.com/post-${i}`, createdAt: Date.UTC(2026, 0, 15), marketing: { summary: `Clip ${i}` }, analysis: {},
});

type ReviewItem = { runId: string; sourceCount: number; completedAt: number };
type Status = { running: { runId: string; sourceCount: number } | null; waiting: ReviewItem | null; pendingNoSuggestion: ReviewItem | null };
let status: Status | undefined;

describe("Suggest families", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = async () => act(async () => root.render(<CreativeUnclassifiedContent instanceId="instance-1" />));
  const button = () => Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.startsWith("Suggest families"))!;
  const click = async (element: Element) => act(async () => (element as HTMLElement).click());
  const select = async (title: string) => click(container.querySelector(`[aria-label='Select ${title}']`)!);
  const alert = () => container.querySelector("[role=alert]")?.textContent ?? "";

  beforeEach(() => {
    status = { running: null, waiting: null, pendingNoSuggestion: null };
    useQueryMock.mockReset().mockImplementation((key: string) => (key === "family_suggestion_status.get" ? status : key === "creative_families.list" ? [] : []));
    usePaginatedQueryMock.mockReset().mockReturnValue({ results: [source(1), source(2), source(3)], status: "Exhausted", loadMore: vi.fn() });
    suggestMock.mockReset().mockResolvedValue({ runId: "run-1", sourceCount: 3, leftOut: 0 });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("starts on the default batch when nothing is selected", async () => {
    await render();
    expect(container.textContent).toContain("up to 50 unclassified Sources");
    await click(button());
    expect(suggestMock).toHaveBeenCalledWith({ instanceId: "instance-1" });
    expect(container.textContent).toContain("Family Suggestion started on 3 Sources.");
  });

  it("starts on the selection, then says how many selected Sources were left out", async () => {
    suggestMock.mockResolvedValue({ runId: "run-1", sourceCount: 1, leftOut: 1 });
    await render();
    await select("Clip 1");
    await select("Clip 3");
    expect(button().textContent).toContain("(2 selected)");
    await click(button());
    expect(suggestMock).toHaveBeenCalledWith({ instanceId: "instance-1", sourceIds: ["src-1", "src-3"] });
    expect(container.textContent).toContain("Family Suggestion started on 1 Source.");
    expect(container.textContent).toContain("1 selected Source was left out: still processing, excluded or already classified.");
    expect(button().textContent).not.toContain("selected");
  });

  it("refuses more than 50 selected Sources with their count, before calling the server", async () => {
    usePaginatedQueryMock.mockReturnValue({ results: Array.from({ length: 51 }, (_, i) => source(i)), status: "Exhausted", loadMore: vi.fn() });
    await render();
    for (let i = 0; i < 51; i++) await select(`Clip ${i}`);
    expect(alert()).toContain("51 Sources are selected, a Family Suggestion reads at most 50: unselect some.");
    expect(button().disabled).toBe(true);
  });

  it.each([
    [{ code: "agent_busy", message: "Agent busy: it is working on another Run, try again when it is done." }, "The Source Agent is busy with another Run: try again when it is done."],
    [{ code: "too_many_sources", selected: 60, max: 50, message: "60 Sources are selected" }, "60 Sources are selected, a Family Suggestion reads at most 50: unselect some."],
    [{ code: "nothing_eligible", message: "No unclassified Source is ready" }, "No unclassified Source is ready to classify: wait for the Sources being processed, or select others."],
    [{ code: "no_source_agent", message: "No active Source Agent in this Project" }, "No active Source Agent in this Project can run a Family Suggestion: activate the Source Agent."],
    [{ code: "source_agent_outdated", message: "The Source Agent's Template does not declare" }, "The Source Agent's Template is too old to run a Family Suggestion: update it to source@1.6.0 or later."],
    [{ code: "not_project_source", sourceId: "s1", message: "Source s1 is not a Source of this Project" }, "A selected Source is no longer a Source of this Project: refresh the page and select again."],
  ])("shows the refusal %j as a clear message", async (data, expected) => {
    suggestMock.mockRejectedValue(new ConvexError(data));
    await render();
    await click(button());
    expect(alert()).toBe(expected);
  });

  it("says a suggestion is running and does not start another", async () => {
    status = { running: { runId: "run-1", sourceCount: 12 }, waiting: null, pendingNoSuggestion: null };
    await render();
    expect(container.textContent).toContain("A Family Suggestion is running on 12 Sources.");
    expect(button().disabled).toBe(true);
  });

  it("links a waiting proposal to its review page", async () => {
    status = { running: null, waiting: { runId: "run-0", sourceCount: 8, completedAt: Date.UTC(2026, 0, 16) }, pendingNoSuggestion: null };
    await render();
    expect(container.textContent).toContain("A Classification Proposal for 8 Sources is waiting for your review.");
    const link = Array.from(container.querySelectorAll("a")).find((a) => a.textContent === "Review the proposal")!;
    expect(link.getAttribute("href")).toBe("/projects/instance-1/library/suggestion");
  });

  it("keeps linking the waiting proposal when a newer no-suggestion is pending beside it", async () => {
    status = {
      running: null,
      waiting: { runId: "run-0", sourceCount: 8, completedAt: Date.UTC(2026, 0, 16) },
      pendingNoSuggestion: { runId: "run-2", sourceCount: 3, completedAt: Date.UTC(2026, 0, 17) },
    };
    await render();
    expect(container.textContent).toContain("A Classification Proposal for 8 Sources is waiting for your review.");
    expect(container.textContent).toContain("A newer Family Suggestion on 3 Sources found no family to suggest.");
    const links = Array.from(container.querySelectorAll("a")).filter((a) => a.getAttribute("href") === "/projects/instance-1/library/suggestion");
    expect(links).toHaveLength(1);
  });
});
