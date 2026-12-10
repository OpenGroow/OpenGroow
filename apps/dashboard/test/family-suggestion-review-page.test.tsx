/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FamilySuggestionReviewContent } from "../src/components/family-suggestion-review-page";

// Ticket #391: the review page of the waiting Classification Proposal.

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no PointerEvent, which the Checkbox primitive dispatches on click.
globalThis.PointerEvent ??= MouseEvent as typeof PointerEvent;

const useQueryMock = vi.fn();
const applyMock = vi.fn();
const noop = vi.fn().mockResolvedValue(undefined);

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: (ref: string) => (ref === "family_suggestion_apply.applyClassification" ? applyMock : noop),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

vi.mock("@convex/_generated/api", () => ({
  api: {
    family_suggestion_apply: { applyClassification: "family_suggestion_apply.applyClassification" },
    family_suggestion_status: { get: "family_suggestion_status.get", proposal: "family_suggestion_status.proposal" },
    source_thumbnails: { request: "source_thumbnails.request" },
  },
}));

const source = (i: number) => ({
  _id: `src-${i}`, templateId: "@opengroow/seo", sourceId: "post", label: "Post", family: "social-video",
  origin: `https://example.com/post-${i}`, createdAt: Date.UTC(2026, 0, 15), marketing: { summary: `Clip ${i}` }, analysis: {},
  thumbnailUrl: `https://example.com/thumb-${i}.jpg`,
});

const PROPOSAL = {
  runId: "run-1",
  completedAt: Date.UTC(2026, 0, 16),
  rationale: "Two mechanics stand out.",
  assignments: [{ sourceId: "src-1", familyId: "fam-1" }, { sourceId: "src-2", familyId: "fam-1" }],
  newFamilies: [
    { name: "Split screen", description: "Two takes side by side", sourceIds: ["src-3", "src-4"] },
    { name: "Before after", description: "A change shown in two shots", sourceIds: ["src-5", "src-6"] },
  ],
  sources: [1, 2, 3, 4, 5, 6].map(source),
  unproposedCount: 1,
  families: [
    { _id: "fam-1", name: "Reaction", description: "A close-up reaction" },
    { _id: "fam-2", name: "Tutorial", description: "Steps shown one by one" },
  ],
  pendingNoSuggestion: null,
};

const FULL_REVIEW = {
  assignments: [{ sourceId: "src-1", familyId: "fam-1" }, { sourceId: "src-2", familyId: "fam-1" }],
  newFamilies: [
    { name: "Split screen", description: "Two takes side by side", sourceIds: ["src-3", "src-4"] },
    { name: "Before after", description: "A change shown in two shots", sourceIds: ["src-5", "src-6"] },
  ],
};

let proposal: unknown;

describe("Classification Proposal review", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = async () => act(async () => root.render(<FamilySuggestionReviewContent instanceId="instance-1" />));
  const text = () => container.textContent ?? "";
  const byLabel = <E extends Element = HTMLElement>(label: string) => {
    const element = container.querySelector<E & Element>(`[aria-label='${label}']`);
    if (!element) throw new Error(`No element labelled ${label}`);
    return element;
  };
  const button = (label: string) => {
    const found = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
    if (!found) throw new Error(`No button ${label}`);
    return found;
  };
  const click = async (element: Element) => act(async () => (element as HTMLElement).click());
  const choose = async (label: string, value: string) =>
    act(async () => {
      const select = byLabel(label).closest("[data-slot=native-select-wrapper]")!.querySelector("select")!;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  const type = async (label: string, value: string) =>
    act(async () => {
      const field = byLabel<HTMLInputElement | HTMLTextAreaElement>(label);
      const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const applied = () => applyMock.mock.calls[0]![0] as { runId: string; review: typeof FULL_REVIEW };

  beforeEach(() => {
    proposal = PROPOSAL;
    useQueryMock.mockReset().mockImplementation((key: string) => (key === "family_suggestion_status.proposal" ? proposal : undefined));
    applyMock.mockReset().mockResolvedValue({ created: 2, classified: 6, skipped: { sources: 0, families: 0 } });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("groups the proposal by family, existing families first, with thumbnails and every Source checked", async () => {
    await render();
    const headings = Array.from(container.querySelectorAll("h2")).map((h) => h.textContent);
    expect(headings.indexOf("Reaction")).toBeGreaterThanOrEqual(0);
    expect(headings.indexOf("Reaction")).toBeLessThan(headings.indexOf("New family: Split screen"));
    expect(headings.indexOf("New family: Split screen")).toBeLessThan(headings.indexOf("New family: Before after"));
    expect(container.querySelector("img[src='https://example.com/thumb-3.jpg']")).not.toBeNull();
    for (let i = 1; i <= 6; i++) expect(byLabel(`Keep Clip ${i}`).getAttribute("aria-checked")).toBe("true");
    expect(text()).toContain("Two mechanics stand out.");
    expect(text()).toContain("1 Source of the batch was not proposed");
  });

  it("opens the original post from a Source's thumbnail", async () => {
    await render();
    const link = byLabel("Open original post of Clip 3");
    expect(link.getAttribute("href")).toBe("https://example.com/post-3");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.querySelector("img[src='https://example.com/thumb-3.jpg']")).not.toBeNull();
  });

  it("applies the proposal as it is", async () => {
    await render();
    await click(button("Apply"));
    expect(applyMock).toHaveBeenCalledWith({ runId: "run-1", review: FULL_REVIEW });
  });

  it("leaves an unchecked Source out of the review", async () => {
    await render();
    await click(byLabel("Keep Clip 1"));
    await click(byLabel("Keep Clip 4"));
    expect(byLabel("Keep Clip 1").getAttribute("aria-checked")).toBe("false");
    await click(button("Apply"));
    expect(applied().review).toEqual({
      assignments: [{ sourceId: "src-2", familyId: "fam-1" }],
      newFamilies: [{ ...FULL_REVIEW.newFamilies[0], sourceIds: ["src-3"] }, FULL_REVIEW.newFamilies[1]],
    });
  });

  it("moves a Source to another existing family or to another new family", async () => {
    await render();
    await choose("Family for Clip 3", "family:fam-2");
    await choose("Family for Clip 1", "new:1");
    const headings = Array.from(container.querySelectorAll("h2")).map((h) => h.textContent);
    expect(headings).toContain("Tutorial");
    await click(button("Apply"));
    expect(applied().review).toEqual({
      assignments: [{ sourceId: "src-2", familyId: "fam-1" }, { sourceId: "src-3", familyId: "fam-2" }],
      newFamilies: [
        { ...FULL_REVIEW.newFamilies[0], sourceIds: ["src-4"] },
        { ...FULL_REVIEW.newFamilies[1], sourceIds: ["src-1", "src-5", "src-6"] },
      ],
    });
  });

  it("sends a new family's edited name and description", async () => {
    await render();
    await type("Name of new family 1", "Side by side");
    await type("Description of new family 1", "Two takes shown together");
    expect(text()).toContain("New family: Side by side");
    await click(button("Apply"));
    expect(applied().review.newFamilies[0]).toEqual({ name: "Side by side", description: "Two takes shown together", sourceIds: ["src-3", "src-4"] });
  });

  it("refuses a new family: its Sources stay unclassified", async () => {
    await render();
    await click(button("Refuse new family 2"));
    expect(text()).toContain("Refused: its Sources stay unclassified.");
    await click(button("Apply"));
    expect(applied().review).toEqual({ assignments: FULL_REVIEW.assignments, newFamilies: [FULL_REVIEW.newFamilies[0]] });
  });

  it("merges a new family into an existing one: its Sources are sent as assignments", async () => {
    await render();
    await choose("Merge new family 1 into", "fam-2");
    await click(button("Apply"));
    expect(applied().review).toEqual({
      assignments: [...FULL_REVIEW.assignments, { sourceId: "src-3", familyId: "fam-2" }, { sourceId: "src-4", familyId: "fam-2" }],
      newFamilies: [FULL_REVIEW.newFamilies[1]],
    });
  });

  it("shows what was created, classified and skipped", async () => {
    applyMock.mockResolvedValue({ created: 2, classified: 5, skipped: { sources: 1, families: 1 } });
    await render();
    await click(button("Apply"));
    proposal = null; // the proposal is no longer waiting once applied
    await render();
    expect(text()).toContain("2 new families created, 5 Sources classified.");
    expect(text()).toContain("1 Source skipped");
    expect(text()).toContain("1 family skipped");
    expect(text()).not.toContain("No Classification Proposal is waiting");
  });

  it("shows a name collision on the field of the new family it names", async () => {
    applyMock.mockRejectedValue(
      new ConvexError({ code: "invalid_new_family", index: 0, field: "name", message: 'A Creative Family "Before after" already exists: rename this one, or merge it into that family.' }),
    );
    await render();
    await click(button("Refuse new family 1"));
    await click(button("Apply"));
    const field = byLabel("Name of new family 2").parentElement!;
    expect(field.querySelector("[role=alert]")?.textContent).toBe('A Creative Family "Before after" already exists: rename this one, or merge it into that family.');
    expect(byLabel("Name of new family 1").parentElement!.querySelector("[role=alert]")).toBeNull();
  });

  it("marks the proposal as reviewed with an empty review", async () => {
    await render();
    await click(button("Mark as reviewed"));
    expect(applyMock).toHaveBeenCalledWith({ runId: "run-1", review: { assignments: [], newFamilies: [] } });
    expect(text()).toContain("The proposal is marked as reviewed");
  });

  it("offers only Mark as reviewed when the Agent suggested nothing", async () => {
    proposal = { ...PROPOSAL, assignments: [], newFamilies: [], sources: [], rationale: "Nothing repeats.", unproposedCount: 6 };
    await render();
    expect(text()).toContain("The Agent found no family to suggest for these Sources.");
    expect(text()).toContain("Nothing repeats.");
    expect(Array.from(container.querySelectorAll("button")).some((b) => b.textContent === "Apply")).toBe(false);
    await click(button("Mark as reviewed"));
    expect(applyMock).toHaveBeenCalledWith({ runId: "run-1", review: { assignments: [], newFamilies: [] } });
  });

  it("shows a newer no-suggestion beside the waiting proposal, marked as reviewed on its own run", async () => {
    proposal = { ...PROPOSAL, pendingNoSuggestion: { runId: "run-2", sourceCount: 3, completedAt: Date.UTC(2026, 0, 17), rationale: "Nothing repeats." } };
    await render();
    const notice = container.querySelector("[aria-label='Newer Family Suggestion without a proposal']")!;
    expect(notice.textContent).toContain("A newer Family Suggestion on 3 Sources found no family to suggest.");
    expect(notice.textContent).toContain("Nothing repeats.");
    expect(byLabel("Keep Clip 1").getAttribute("aria-checked")).toBe("true");
    await click(notice.querySelector("button")!);
    expect(applyMock).toHaveBeenCalledWith({ runId: "run-2", review: { assignments: [], newFamilies: [] } });
    expect(notice.textContent).toContain("Marked as reviewed");
    expect(container.querySelector("[aria-label='Newer Family Suggestion without a proposal'] button")).toBeNull();
    await click(button("Apply"));
    expect(applyMock).toHaveBeenLastCalledWith({ runId: "run-1", review: FULL_REVIEW });
  });

  it("says when no proposal is waiting", async () => {
    proposal = null;
    await render();
    expect(text()).toContain("No Classification Proposal is waiting for your review.");
    const link = Array.from(container.querySelectorAll("a")).find((a) => a.textContent === "Unclassified Sources")!;
    expect(link.getAttribute("href")).toBe("/projects/instance-1/library/unclassified");
  });
});
