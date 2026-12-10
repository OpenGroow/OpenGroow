/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { ConvexError } from "convex/values";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InstanceSourcesContent } from "../src/components/instance-sources-page";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no PointerEvent, which the Checkbox primitive dispatches on click.
if (!("PointerEvent" in window)) Object.defineProperty(window, "PointerEvent", { value: MouseEvent, configurable: true });

const useQueryMock = vi.fn();
const usePaginatedQueryMock = vi.fn();
const removeManyMock = vi.fn();
const submitManualSourceMock = vi.fn();

vi.mock("next/navigation", async () => (await import("./fixtures/url-navigation")).navigationMock());
vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  usePaginatedQuery: (...args: unknown[]) => usePaginatedQueryMock(...args),
  useAction: () => submitManualSourceMock,
  useMutation: () => removeManyMock,
}));

vi.mock("@convex/_generated/api", () => ({
  api: {
    manual_source_link_node: { submitLink: "manual_source_link_node.submitLink" },
    sources: { listByInstance: "sources.listByInstance", listFamilies: "sources.listFamilies", removeMany: "sources.removeMany", counts: "sources.counts", submitManualUrl: "manual_source_intake.submitManualUrl" },
    source_thumbnails: { request: "source_thumbnails.request" },
    source_platforms: { forInstance: "source_platforms.forInstance" },
    project_agents: { listByInstance: "project_agents.listByInstance" },
  },
}));

const sourceFilterOptionsMock = vi.hoisted(() => vi.fn((): string[] => []));
vi.mock("@/src/hooks/use-source-filter-options", () => ({ useSourceFilterOptions: sourceFilterOptionsMock }));

const AGENTS = [{ templateId: "@opengroow/seo" }, { templateId: "@opengroow/social" }];

// What the Instagram and TikTok Templates declare (ADR-077).
const INSTAGRAM_ICON = "data:image/svg+xml;base64,PHN2Zy9pZy8+";
const TIKTOK_ICON = "data:image/svg+xml;base64,PHN2Zy90dC8+";
const PLATFORMS = [
  { templateId: "@opengroow/seo", sourceId: "no-logo-post", name: "Reddit" },
  { templateId: "@opengroow/seo", sourceId: "instagram-reel", name: "Instagram", icon: INSTAGRAM_ICON, mediaLabels: { video: "Reel" } },
  { templateId: "@opengroow/seo", sourceId: "tiktok-post", name: "TikTok", icon: TIKTOK_ICON, mediaLabels: { video: "video" } },
  { templateId: "@opengroow/source", sourceId: "shared-post", name: "Instagram", icon: INSTAGRAM_ICON, shared: true },
];

function makeSource(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    _id: "src-1",
    instanceId: "instance-1",
    templateId: "@opengroow/seo",
    sourceId: "keyword",
    label: "Search keyword",
    family: "search",
    status: "processing",
    origin: "https://example.com/serp",
    createdAt: Date.UTC(2026, 0, 15),
    marketing: {},
    analysis: {},
    ...overrides,
  };
}

describe("InstanceSourcesContent", () => {
  let container: HTMLDivElement;
  let root: Root;

  const loadMore = vi.fn();

  beforeEach(() => {
    useQueryMock.mockReset();
    sourceFilterOptionsMock.mockReset().mockReturnValue([]);
    usePaginatedQueryMock.mockReset();
    loadMore.mockReset();
    removeManyMock.mockReset().mockResolvedValue({ removed: 0 });
    submitManualSourceMock.mockReset().mockResolvedValue({ sourceId: "src-new", duplicate: false });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  async function render(
    results: Array<ReturnType<typeof makeSource>>,
    { status = "Exhausted", counts }: { status?: string; counts?: unknown } = {},
  ) {
    useQueryMock.mockImplementation((key: string) =>
      key === "sources.counts" ? counts : key === "source_platforms.forInstance" ? PLATFORMS : key === "project_agents.listByInstance" ? AGENTS : undefined,
    );
    usePaginatedQueryMock.mockReturnValue({ results, status, loadMore });
    await act(async () => {
      root.render(<InstanceSourcesContent instanceId="instance-1" />);
    });
  }

  it("shows loading then empty states", async () => {
    await render([], { status: "LoadingFirstPage" });
    expect(document.body.textContent).toContain("Loading");
    await render([]);
    expect(document.body.textContent).toContain("No Sources yet");
  });

  it("says what to activate when no Enrichment Agent is active, and keeps the URL", async () => {
    submitManualSourceMock.mockRejectedValue(new ConvexError("Activate an Enrichment Agent first: in this Project's Templates."));
    await render([]);
    const addButton = Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Add source")!;
    await act(async () => addButton.click());
    const dialog = document.querySelector("[role='dialog']")!;
    const input = dialog.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "https://www.instagram.com/reel/ExamplePost123/");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submit = Array.from(dialog.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Add source")!;
    await act(async () => submit.click());
    expect(dialog.querySelector("[role='alert']")?.textContent).toBe("Activate an Enrichment Agent first: in this Project's Templates.");
    expect(input.value).toBe("https://www.instagram.com/reel/ExamplePost123/");
  });

  it("opens the Add source modal and submits one publication URL", async () => {
    await render([]);
    const addButton = Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Add source")!;
    expect(addButton).toBeTruthy();
    await act(async () => { addButton.click(); });
    const dialog = document.querySelector('[role="dialog"]')!;
    const input = dialog.querySelector("input[type=url]") as HTMLInputElement;
    expect(input.required).toBe(true);
    expect(dialog.textContent).toContain("Publication URL");
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setValue.call(input, "https://www.instagram.com/reel/ExamplePost123/");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submit = Array.from(dialog.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Add source")!;
    await act(async () => { submit.click(); });
    expect(submitManualSourceMock).toHaveBeenCalledWith({ instanceId: "instance-1", url: "https://www.instagram.com/reel/ExamplePost123/" });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("links to the existing Source when the submitted publication is a duplicate", async () => {
    submitManualSourceMock.mockResolvedValue({ sourceId: "src-existing", duplicate: true });
    await render([]);
    const addButton = Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Add source")!;
    await act(async () => { addButton.click(); });
    const dialog = document.querySelector('[role="dialog"]')!;
    const input = dialog.querySelector("input[type=url]") as HTMLInputElement;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setValue.call(input, "https://www.instagram.com/reel/ExamplePost123/");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submit = Array.from(dialog.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Add source")!;
    await act(async () => { submit.click(); });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("already in your Project");
    expect(document.querySelector('[role="dialog"] a')?.getAttribute("href")).toBe("/projects/instance-1/sources/src-existing");
  });

  it("forgets the duplicate message when the dialog is cancelled", async () => {
    submitManualSourceMock.mockResolvedValue({ sourceId: "src-existing", duplicate: true });
    await render([]);
    const button = (root: ParentNode, label: string) => Array.from(root.querySelectorAll("button")).find((b) => b.textContent?.trim() === label)!;
    const open = button(document, "Add source");
    await act(async () => { open.click(); });
    const dialog = document.querySelector('[role="dialog"]')!;
    const input = dialog.querySelector("input[type=url]") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "https://www.instagram.com/reel/ExamplePost123/");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { button(dialog, "Add source").click(); });
    expect(dialog.textContent).toContain("already in your Project");

    await act(async () => { button(dialog, "Cancel").click(); });
    await act(async () => { open.click(); });
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("already in your Project");
  });

  it("lists title, origin label, family, observed date and status with a detail link", async () => {
    await render([
      makeSource({ marketing: { summary: "running shoes are trending" } }),
      makeSource({ _id: "src-2", origin: "https://other.example", label: "Video post", family: "social-video" }),
    ]);

    const text = document.body.textContent ?? "";
    expect(text).toContain("running shoes are trending");
    expect(text).toContain("https://other.example");
    expect(text).toContain("Search keyword");
    expect(text).not.toContain("social-video"); // the Family column is gone
    expect(text).toContain("2026");
    expect(text).toContain("Ready");

    const link = Array.from(document.querySelectorAll("a")).find((a) =>
      a.getAttribute("href")?.endsWith("/sources/src-1"),
    );
    expect(link?.getAttribute("href")).toBe("/projects/instance-1/sources/src-1");
  });

  // The native `<select>` sits next to the labelled trigger of `NativeSelect`.
  const select = (label: string) =>
    document.querySelector(`[aria-label='${label}']`)!.closest("[data-slot=native-select-wrapper]")!.querySelector("select")!;
  async function choose(label: string, value: string) {
    const element = select(label);
    const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(element, value);
      element.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
  async function type(element: HTMLInputElement, value: string) {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  const lastArgs = () => usePaginatedQueryMock.mock.calls.at(-1)![1];
  const options = (label: string) => Array.from(select(label).querySelectorAll("option")).map((o) => o.textContent);

  it("lists All Sources in one list, whatever their status, without Ready and Other tabs", async () => {
    await render([
      makeSource({ _id: "a", status: "ready", marketing: { summary: "ready one" } }),
      makeSource({ _id: "b", status: "processing", marketing: { summary: "processing one" } }),
      makeSource({ _id: "c", status: "failed", marketing: { summary: "failed one" } }),
    ]);
    expect(document.querySelectorAll("[aria-label='All sources'] ul > li")).toHaveLength(3);
    expect(Array.from(document.querySelectorAll("button[aria-pressed]")).map((b) => b.textContent)).toEqual([]);
    expect(document.body.textContent).not.toContain("Score");
  });

  it("asks the server for the chosen sort and filters", async () => {
    await render([makeSource()]);
    expect(lastArgs()).toEqual({ instanceId: "instance-1" });
    await choose("Sort sources", "engagementRate");
    await choose("Filter by status", "failed");
    await choose("Filter by platform", "tiktok-post");
    await choose("Filter by agent", "@opengroow/social");
    expect(lastArgs()).toEqual({ instanceId: "instance-1", sort: "engagementRate", status: "failed", sourceId: "tiktok-post", templateId: "@opengroow/social" });
    await choose("Filter by status", "all");
    expect(lastArgs()).not.toHaveProperty("status");
  });

  it("searches the summaries with the filters, and disables the sort while a search is active", async () => {
    vi.useFakeTimers();
    try {
      await render([makeSource({ performance: { views: 100, shareRate: 0.05 } })]);
      const field = document.querySelector<HTMLInputElement>("input[type='search']")!;
      expect(field.getAttribute("aria-label")).toBe("Search summaries");
      expect(field.placeholder).toBe("Search summaries");
      await choose("Sort sources", "shareRate");
      await choose("Filter by status", "ready");
      expect(document.body.textContent).toContain("Share Rate 5%");

      await type(field, "pri");
      await act(async () => vi.advanceTimersByTime(200));
      await type(field, "pricing pages");
      await act(async () => vi.advanceTimersByTime(200));
      expect(lastArgs()).not.toHaveProperty("search");
      expect(select("Sort sources").disabled).toBe(true);
      await act(async () => vi.advanceTimersByTime(50));

      expect(lastArgs()).toEqual({ instanceId: "instance-1", sort: "shareRate", status: "ready", search: "pricing pages" });
      expect(document.body.textContent).not.toContain("Share Rate 5%");
      expect(document.body.textContent).toContain("100 views");
      await type(field, "   ");
      expect(lastArgs()).not.toHaveProperty("search");
      expect(select("Sort sources").disabled).toBe(false);
      expect(document.body.textContent).toContain("Share Rate 5%");
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats a blank search as no search, like the server", async () => {
    await render([makeSource()]);
    await type(document.querySelector<HTMLInputElement>("input[type='search']")!, "   ");
    expect(lastArgs()).not.toHaveProperty("search");
    expect(select("Sort sources").disabled).toBe(false);
  });

  it("offers the five sorts, every status, the platforms and the Agents", async () => {
    await render([makeSource()]);
    expect(options("Sort sources")).toEqual(["Recently collected", "Most viewed", "Highest Engagement Rate", "Highest Share Rate", "Highest Save Rate"]);
    expect(options("Filter by status")).toEqual(["All statuses", "Processing", "Ready", "Failed", "Unavailable"]);
    expect(options("Filter by platform")).toEqual(["All platforms", "Reddit", "Instagram (instagram-reel)", "TikTok", "Instagram (shared-post)"]);
    expect(options("Filter by agent")).toEqual(["All agents", "Seo", "Social"]);
  });

  it("offers historical filters even when those Sources are outside the current page", async () => {
    await render([makeSource()]);
    sourceFilterOptionsMock.mockImplementation((...args: unknown[]) =>
      args[1] === "sourceId" ? ["retired-type"] : ["@opengroow/legacy-agent"],
    );
    await act(async () => root.render(<InstanceSourcesContent instanceId="instance-1" />));
    expect(options("Filter by platform")).toContain("retired-type");
    expect(options("Filter by agent")).toContain("Legacy Agent");
    await choose("Filter by agent", "@opengroow/legacy-agent");
    await choose("Filter by platform", "retired-type");
    expect(lastArgs()).toMatchObject({ sourceId: "retired-type", templateId: "@opengroow/legacy-agent" });
  });

  it("shows the views of every row whatever the sort, unknown when not collected", async () => {
    await render([
      makeSource({ _id: "a", marketing: { summary: "seen" }, performance: { views: 12300, shareRate: 0.05 } }),
      makeSource({ _id: "b", marketing: { summary: "unseen" } }),
    ]);
    await choose("Sort sources", "shareRate");
    const rows = Array.from(document.querySelectorAll("ul > li")).map((row) => row.textContent);
    expect(rows[0]).toContain("12,300 views");
    expect(rows[0]).toContain("Share Rate 5%");
    expect(rows[1]).toContain("Views unknown");
  });

  it("keeps loading a short page that is not the end, and never says there are no results", async () => {
    await render([], { status: "CanLoadMore" });
    expect(loadMore).toHaveBeenCalledWith(50);
    expect(document.body.textContent).not.toContain("No Sources");
    expect(document.body.textContent).toContain("Loading");
  });

  it("says no Source matches only once the filtered list is exhausted", async () => {
    await render([makeSource()]);
    usePaginatedQueryMock.mockReturnValue({ results: [], status: "Exhausted", loadMore });
    await choose("Filter by status", "unavailable");
    expect(document.body.textContent).toContain("No Sources match these filters");
  });

  it("shows the server's real counts", async () => {
    await render([makeSource({ _id: "a" })], {
      status: "CanLoadMore",
      counts: { total: 312, processing: 5, ready: 290, failed: 12, unavailable: 5, capped: false },
    });
    const tile = (label: string) =>
      Array.from(document.querySelectorAll("[data-slot=stat-tile]")).find((t) => t.textContent?.includes(label))?.textContent;
    expect(tile("Total sources")).toContain("312");
    expect(tile("Processing")).toContain("5");
    expect(tile("Ready")).toContain("290");
    expect(tile("Failed")).toContain("12");
    expect(tile("Unavailable")).toContain("5");
  });

  it("marks a status the server stopped counting with a plus", async () => {
    await render([makeSource()], { counts: { total: 5300, processing: 0, ready: 5000, failed: 300, unavailable: 0, capped: true } });
    const tile = Array.from(document.querySelectorAll("[data-slot=stat-tile]")).find((t) => t.textContent?.includes("Ready"))?.textContent;
    expect(tile).toContain("5000+");
  });

  it("offers Load more only while another page can be loaded", async () => {
    await render([makeSource()], { status: "Exhausted" });
    expect(Array.from(document.querySelectorAll("button")).some((b) => b.textContent === "Load more")).toBe(false);

    await render(Array.from({ length: 50 }, (_, i) => makeSource({ _id: `s-${i}` })), { status: "CanLoadMore" });
    loadMore.mockClear();
    const button = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Load more");
    await act(async () => {
      button!.click();
    });
    expect(loadMore).toHaveBeenCalledWith(50);
  });

  it("shows the status, Agent and date of every Source", async () => {
    await render([makeSource({ _id: "a", status: "failed" })]);
    const card = document.querySelector("ul li")!;
    expect(card.textContent).toContain("Failed");
    expect(card.textContent).toContain("2026");
  });

  describe("select mode", () => {
    const rows = () => [
      makeSource({ _id: "src-1", marketing: { summary: "first" } }),
      makeSource({ _id: "src-2", marketing: { summary: "second" } }),
      makeSource({ _id: "src-3", marketing: { summary: "third" } }),
    ];
    const buttonByText = (text: string) =>
      Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim().startsWith(text));
    const checkboxes = () => Array.from(document.querySelectorAll('[role="checkbox"]')) as HTMLElement[];
    async function click(el: Element | undefined) {
      await act(async () => (el as HTMLElement).click());
    }

    it("shows no checkbox until Select is pressed, and hides them again on Done", async () => {
      await render(rows());
      expect(checkboxes()).toHaveLength(0);
      await click(buttonByText("Select"));
      expect(checkboxes()).toHaveLength(4); // select all + one per row
      await click(buttonByText("Done"));
      expect(checkboxes()).toHaveLength(0);
    });

    it("deletes only the checked Sources, after a confirmation", async () => {
      await render(rows());
      removeManyMock.mockClear(); // every mutation shares this mock, including the thumbnail request
      await click(buttonByText("Select"));
      expect(buttonByText("Delete")?.hasAttribute("disabled")).toBe(true);

      await click(checkboxes()[1]); // src-1
      await click(checkboxes()[3]); // src-3
      expect(document.body.textContent).toContain("2 selected");

      await click(buttonByText("Delete (2)"));
      expect(removeManyMock).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("Delete 2 Sources?");
      expect(document.body.textContent).toContain("permanent");

      const confirm = Array.from(document.querySelectorAll("button")).filter((b) => b.textContent?.trim() === "Delete").at(-1);
      await click(confirm);
      expect(removeManyMock).toHaveBeenCalledWith({ sourceIds: ["src-1", "src-3"] });
      expect(checkboxes()).toHaveLength(0); // back to the normal list
    });

    it("selects every Source on screen with the first checkbox", async () => {
      await render(rows());
      await click(buttonByText("Select"));
      await click(checkboxes()[0]);
      expect(document.body.textContent).toContain("3 selected");
    });

    it("keeps the dialog open and shows the error when the deletion fails", async () => {
      removeManyMock.mockRejectedValue(new Error("Forbidden"));
      await render(rows());
      await click(buttonByText("Select"));
      await click(checkboxes()[1]);
      await click(buttonByText("Delete (1)"));
      const confirm = Array.from(document.querySelectorAll("button")).filter((b) => b.textContent?.trim() === "Delete").at(-1);
      await click(confirm);
      expect(document.querySelector('[role="alert"]')?.textContent).toContain("Forbidden");
      expect(document.body.textContent).toContain("Delete 1 Source?");
    });
  });

  describe("cards", () => {
    const reel = (overrides: Partial<Record<string, unknown>> = {}) =>
      makeSource({ _id: "s-reel", status: "ready", sourceId: "instagram-reel", family: "social-video", marketing: { summary: "A Christmas reel" }, analysis: { creativeFeatures: { mediaType: "video" } }, ...overrides });

    it("shows each card's format, no score and no production action (ADR-101)", async () => {
      await render([reel({ scoring: { replicationScore: 0.92 } })]);
      const row = document.querySelector("[aria-label='All sources'] li")!;
      expect(row.textContent).toContain("A Christmas reel");
      expect(row.textContent).toContain("Instagram Reel");
      expect(row.textContent).not.toContain("Score");
      expect(row.textContent).not.toContain("Produce");
      expect(row.querySelector("select")).toBeNull();
    });

    it("shows the platform logo and a media icon instead of the words", async () => {
      await render(
        [
          reel(),
          reel({ _id: "s-tt", sourceId: "tiktok-post", marketing: { summary: "tt" }, analysis: { creativeFeatures: { mediaType: "carousel" } } }),
          reel({ _id: "s-img", marketing: { summary: "img" }, analysis: { creativeFeatures: { mediaType: "image" } } }),
          reel({ _id: "s-other", sourceId: "keyword", label: "Search keyword", marketing: { summary: "kw" }, analysis: {} }),
        ],
      );
      const badge = (title: string) => document.querySelector(`[aria-label='All sources'] [title='${title}']`)!;
      // Instagram video: the logo is an image, the media an icon, and the words are for screen readers only.
      expect(badge("Instagram Reel").querySelector("img")!.getAttribute("src")).toBe(INSTAGRAM_ICON);
      expect(badge("Instagram Reel").querySelectorAll("svg")).toHaveLength(1);
      expect(badge("Instagram Reel").querySelector(".sr-only")!.textContent).toBe("Instagram Reel");
      expect(badge("TikTok carousel").querySelector("img")!.getAttribute("src")).toBe(TIKTOK_ICON);
      expect(badge("TikTok carousel").querySelectorAll("svg")).toHaveLength(1);
      expect(badge("Instagram image").querySelectorAll("svg")).toHaveLength(1);
      // Unknown platform and media: the declared label, as text.
      expect(Array.from(document.querySelectorAll("[aria-label='All sources'] li")).some((row) => row.textContent?.includes("Search keyword"))).toBe(true);
    });

    it("shows the Sources as a gallery of cards, a long title clamped by the layout and complete in its tooltip", async () => {
      const long = "A Christmas gift reel for a wife. ".repeat(10).trim();
      await render([reel({ marketing: { summary: long } }), reel({ _id: "s-short", marketing: { summary: "Short title" } })]);
      const gallery = document.querySelector("[aria-label='All sources'] ul")!;
      expect(gallery.className).toContain("grid-cols");
      expect(gallery.querySelectorAll(":scope > li")).toHaveLength(2);
      const link = Array.from(gallery.querySelectorAll("li a")).find((a) => a.getAttribute("title") === long)!;
      expect(link.className).toContain("line-clamp-2");
      expect(link.textContent).toBe(long);
    });

    it("deletes several Sources in Select mode", async () => {
      await render([reel(), reel({ _id: "s-two", marketing: { summary: "Second" } })]);
      removeManyMock.mockClear(); // every mutation shares this mock, including the thumbnail request
      const button = (name: string, scope: ParentNode = document.body) => Array.from(scope.querySelectorAll("button")).find((b) => b.textContent?.trim().startsWith(name))!;
      expect(document.querySelectorAll("[role='checkbox']")).toHaveLength(0);
      await act(async () => { button("Select").click(); });
      const boxes = document.querySelectorAll("[aria-label='All sources'] li [role='checkbox']");
      expect(boxes).toHaveLength(2);
      await act(async () => { (boxes[0] as HTMLElement).click(); });
      await act(async () => { button("Delete (1)").click(); });
      expect(removeManyMock).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("Delete 1 Source?");
      await act(async () => { button("Delete", document.querySelector("[role='dialog']")!).click(); });
      expect(removeManyMock).toHaveBeenCalledWith({ sourceIds: ["s-reel"] });
    });

    it("shows a broken image for a Source whose thumbnail was tried and never came, the glyph while it is still waiting", async () => {
      removeManyMock.mockResolvedValue(undefined);
      await render([reel({ thumbnailTriedAt: 1, thumbnailUrl: null }), reel({ _id: "s-wait", marketing: { summary: "Waiting" } })]);
      expect(document.querySelectorAll("[data-testid='broken-thumbnail']")).toHaveLength(1);
      expect(document.querySelectorAll("[aria-label='All sources'] li")).toHaveLength(2);
    });

    it("shows the stored thumbnail and asks for the ones that are missing", async () => {
      removeManyMock.mockResolvedValue(undefined);
      await render(
        [reel({ thumbnailUrl: "https://storage.example/thumb.jpg", thumbnailTriedAt: 1 }), reel({ _id: "s-none", marketing: { summary: "No image yet" } })],
      );
      expect(document.querySelector("img")?.getAttribute("src")).toBe("https://storage.example/thumb.jpg");
      expect(removeManyMock).toHaveBeenCalledWith({ instanceId: "instance-1", sourceIds: ["s-none"] });
    });

    it("puts Load more on the right", async () => {
      await render([reel()], { status: "CanLoadMore" });
      const button = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Load more")!;
      expect(button.parentElement!.className).toContain("justify-end");
    });

  });
});
