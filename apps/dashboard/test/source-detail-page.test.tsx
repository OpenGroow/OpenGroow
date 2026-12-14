/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { ConvexError } from "convex/values";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveSourcePipelineState, SourceDetailContent } from "../src/components/source-detail-page";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const useQueryMock = vi.fn();
const retryMock = vi.fn();
const requestThumbnailsMock = vi.fn();
const correctMock = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: (ref: string) =>
    ({ "source_thumbnails.request": requestThumbnailsMock, "sources.correctMarketing": correctMock })[ref] ?? retryMock,
}));

vi.mock("@convex/_generated/api", () => ({
  api: {
    sources: { get: "sources.get", retry: "sources.retry", correctMarketing: "sources.correctMarketing" },
    source_thumbnails: { request: "source_thumbnails.request" },
    source_platforms: { forInstance: "source_platforms.forInstance" },
  },
}));

function makeSource(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    _id: "src-1",
    instanceId: "instance-1",
    templateId: "@opengroow/seo",
    sourceId: "keyword",
    label: "Search keyword",
    family: "search",
    status: "ready",
    origin: "https://example.com/serp",
    capturedAt: Date.UTC(2026, 0, 15),
    marketing: { summary: "running shoes trend", topics: ["running", "shoes"] },
    analysis: {},
    ...overrides,
  };
}

describe("SourceDetailContent", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useQueryMock.mockReset();
    retryMock.mockReset();
    correctMock.mockReset();
    requestThumbnailsMock.mockReset().mockResolvedValue(undefined);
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

  // What the Instagram Template declares (ADR-077).
  const INSTAGRAM_ICON = "data:image/svg+xml;base64,PHN2Zy9pZy8+";
  const PLATFORMS = [{ templateId: "@opengroow/seo", sourceId: "instagram-reel", name: "Instagram", icon: INSTAGRAM_ICON, mediaLabels: { video: "Reel" } }];

  async function render(result: unknown) {
    useQueryMock.mockImplementation((key: string) => (key === "source_platforms.forInstance" ? PLATFORMS : result));
    await act(async () => {
      root.render(<SourceDetailContent instanceId="instance-1" sourceId="src-1" />);
    });
  }

  const text = () => document.body.textContent ?? "";

  it("shows loading and not-found states", async () => {
    await render(undefined);
    expect(text()).toContain("Loading");
    await render(null);
    expect(text()).toContain("Source not found");
  });

  const section = (id: string) => document.querySelector(`[aria-labelledby='${id}']`);

  it("renders the audience and messaging from the marketing layer, topics as chips", async () => {
    await render({ source: makeSource(), analysisSchema: null });
    const audience = section("audience")!;
    expect(audience.textContent).toContain("Audience and messaging");
    expect(document.querySelector("h1")?.textContent).toContain("running shoes trend");
    const chips = Array.from(audience.querySelectorAll("[data-chip]")).map((c) => c.textContent);
    expect(chips).toEqual(["running", "shoes"]);
  });

  describe("organized around what the Source teaches", () => {
    const fullSource = () =>
      makeSource({
        sourceId: "instagram-reel",
        origin: "https://www.instagram.com/reel/abc/",
        performance: { views: 1000, likes: 10 },
        marketing: {
          summary: "a morning routine that hooks",
          audiences: ["runners"],
          problem: "no time to train",
          intent: "inspire",
          emotions: ["pride"],
          topics: ["running"],
          contentPatterns: ["before and after"],
          reproducibleElements: ["question in the first second"],
          topicSpecificElements: ["the brand's shoe"],
        },
        analysis: {
          postUrl: "https://www.instagram.com/reel/abc/",
          accountHandle: "example_runner",
          caption: "Five minutes, every morning.",
          hashtags: ["#morningroutine", "running"],
          hook: "A ringing alarm",
          payoff: "A calmer morning",
          creativeMechanic: "Contrast before and after",
          structureType: "narrative",
          informationCarrier: ["text", "visuals"],
          narrativeStructure: "Hook, build, payoff",
          pacing: "One beat per scene",
        },
        raw: "transcript",
        runId: "run-1",
      });

    it("lays out the original post, performance and intelligence sections", async () => {
      await render({ source: fullSource(), analysisSchema: null });
      const order = Array.from(document.querySelectorAll("[data-testid='source-detail'] [data-section]"))
        .map((el) => el.getAttribute("data-section"))
        .filter((name) => name !== null);
      expect(order).toEqual(["original", "performance", "creative", "audience", "playbook", "narrative"]);
    });

    it("shows the account and the caption with the original content, not again in the analysis", async () => {
      await render({ source: fullSource(), analysisSchema: null });
      const original = document.querySelector("[data-section='original']")!.textContent ?? "";
      expect(original).toContain("example_runner");
      expect(original).toContain("Five minutes, every morning.");
      expect(original).toContain("#morningroutine");
      const creative = section("creative")!.textContent ?? "";
      expect(creative).not.toContain("example_runner");
      expect(creative).not.toContain("Five minutes");
      expect(text()).toContain("A ringing alarm");
    });

    it("links to the publication when the Source origin is not a URL", async () => {
      const source = { ...fullSource(), origin: "Example source provider" };
      await render({ source, analysisSchema: null });
      expect(document.querySelector("[data-section='original'] a[target='_blank']")?.getAttribute("href"))
        .toBe("https://www.instagram.com/reel/abc/");
    });

    it("keeps the messaging fields out of the creative intelligence and the creative ones out of the messaging", async () => {
      await render({ source: fullSource(), analysisSchema: null });
      const audience = section("audience")!.textContent ?? "";
      for (const value of ["runners", "no time to train", "inspire", "pride", "running"]) expect(audience).toContain(value);
      expect(document.querySelector("h1")?.textContent).toContain("a morning routine that hooks");
      expect(audience).not.toContain("before and after");
      const creative = section("creative")!.textContent ?? "";
      expect(creative).toContain("Contrast before and after");
      expect(creative).not.toContain("no time to train");
    });

    it("labels reproducible elements as reusable creative principles and topic-specific elements as never to reuse", async () => {
      await render({ source: fullSource(), analysisSchema: null });
      const playbook = section("playbook")!.textContent ?? "";
      expect(playbook).toContain("Reusable creative principles");
      expect(playbook).toContain("question in the first second");
      expect(playbook).not.toContain("Reproducible");
      expect(playbook).toMatch(/Topic-specific elements.*not be reused/);
      expect(playbook).toContain("the brand's shoe");
    });

    it("shows the Performance Hypothesis in the creative intelligence, labelled as a hypothesis", async () => {
      const hypothesis = "The question in the first second may have kept viewers watching.";
      await render({ source: makeSource({ marketing: { performanceHypothesis: hypothesis }, analysis: {} }), analysisSchema: null });
      const creative = section("creative")!.textContent ?? "";
      expect(creative).toContain("Performance hypothesis");
      expect(creative).toContain(hypothesis);
      expect(section("audience")).toBeNull();
    });

    it("omits the technical details and pipeline section", async () => {
      await render({ source: fullSource(), analysisSchema: null });
      expect(text()).not.toContain("Technical details");
      expect(text()).not.toContain("Pipeline");
      expect(text()).not.toContain("Raw data");
    });

    it("hides a section with no data", async () => {
      await render({ source: makeSource({ marketing: {}, analysis: {} }), analysisSchema: null });
      expect(section("audience")).toBeNull();
      expect(section("creative")).toBeNull();
      expect(section("performance")).toBeNull();
      expect(text()).not.toContain("Reusable creative principles");
      expect(text()).not.toContain("Topic-specific");
    });
  });

  it("shows Source Performance with total views, dated counters, available rates, and no score", async () => {
    await render({
      source: makeSource({ performance: { views: 12000, likes: 600, comments: 0, shareRate: 0.0125, likeRate: 0.05, commentRate: 0, shares: 150 } }),
      analysisSchema: null,
    });
    const section = document.querySelector("[aria-labelledby='performance']");
    expect(section).not.toBeNull();
    const performance = section!.textContent ?? "";
    expect(performance).toContain("Total views12,000");
    expect(performance).toContain("Likes600");
    expect(performance).toContain("Comments0");
    expect(performance).toContain("5% rate");
    expect(performance).toContain("1.25% rate");
    expect(performance).toContain("0% rate");
    expect(performance).toContain("Saves—Unknown");
    expect(performance).not.toContain("Engagement rate");
    expect(section?.querySelector("time")?.textContent).toBe(new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(Date.UTC(2026, 0, 15)));
    expect(section?.querySelectorAll("svg")).toHaveLength(5);
  });

  it("keeps rates above 100 %, shows unknown views as unavailable, and hides empty Performance", async () => {
    await render({ source: makeSource({ performance: { views: 10, likes: 30, comments: 0, shares: 0, saves: 0, engagementRate: 3, likeRate: 3 } }), analysisSchema: null });
    const performance = document.querySelector("[aria-labelledby='performance']");
    expect(performance?.textContent).toContain("Engagement rate300%");
    expect(performance?.textContent).toContain("Total views10");
    await render({ source: makeSource({ performance: {} }), analysisSchema: null });
    expect(document.querySelector("[aria-labelledby='performance']")).toBeNull();
    await render({ source: makeSource({ performance: { likes: 1 } }), analysisSchema: null });
    expect(document.querySelector("[aria-labelledby='performance']")?.textContent).toContain("Total views—Unknown");
    await render({ source: makeSource(), analysisSchema: null });
    expect(document.querySelector("[aria-labelledby='performance']")).toBeNull();
  });

  it("shows the Source processing failure reason", async () => {
    await render({ source: makeSource({ status: "failed", ingestionError: "The publication is private or deleted." }), analysisSchema: null });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("The publication is private or deleted.");
  });

  it("shows no score, even on a Source scored before ADR-101", async () => {
    await render({ source: makeSource({ scoring: { productFit: 0.75, engagementScore: 0.8, replicationScore: 0.7 } }), analysisSchema: null });
    expect(text()).not.toContain("Scor");
    expect(text()).not.toContain("Replication");
  });

  it.each([
    ["processing", {}, "Ingestion"],
    ["ready", {}, "Ready"],
  ] as const)("derives the %s pipeline stage", (status, fields, stage) => {
    expect(deriveSourcePipelineState({ status, ...fields })).toEqual({ kind: "stage", current: stage });
  });

  it.each([
    ["failed", {}, "Failed"],
    ["unavailable", {}, "Unavailable"],
    ["ready", { excluded: true }, "Excluded"],
  ] as const)("derives %s as a terminal pipeline state", (status, fields, label) => {
    expect(deriveSourcePipelineState({ status, ...fields })).toEqual({ kind: "terminal", label });
  });

  it("labels analysis fields from schema titles, falling back to humanized keys", async () => {
    await render({
      source: makeSource({ analysis: { search_volume: 900, monthlyTrend: "up" } }),
      analysisSchema: {
        type: "object",
        properties: { search_volume: { type: "integer", title: "Monthly searches" } },
      },
    });
    expect(text()).toContain("Additional source analysis");
    expect(text()).toContain("Monthly searches");
    expect(text()).toContain("900");
    expect(text()).toContain("Monthly trend");
  });

  it("renders links, nested objects (collapsible) and arrays of objects as tables", async () => {
    await render({
      source: makeSource({
        analysis: {
          url: "https://example.com/post",
          tags: ["a", "b"],
          author: { name: "Ann", followers: 12 },
          comments: [
            { user: "bob", text: "nice" },
            { user: "eve", text: "cool" },
          ],
        },
      }),
      analysisSchema: {
        type: "object",
        properties: {
          comments: { type: "array", items: { type: "object", properties: { user: { type: "string", title: "Commenter" } } } },
        },
      },
    });
    const link = Array.from(document.querySelectorAll("a")).find((a) => a.getAttribute("href") === "https://example.com/post");
    expect(link).toBeDefined();
    expect(link?.getAttribute("rel")).toContain("noreferrer");

    expect(document.querySelectorAll("details").length).toBeGreaterThanOrEqual(1);
    expect(text()).toContain("Ann");
    expect(text()).toContain("Followers");

    const headers = Array.from(document.querySelectorAll("table th")).map((th) => th.textContent);
    expect(headers).toEqual(["Commenter", "Text"]);
    expect(document.querySelectorAll("table tbody tr")).toHaveLength(2);
  });

  it("shows an undocumented analysis readably", async () => {
    await render({
      source: makeSource({ analysis: { hook_style: "question", nested: { deep_value: true } } }),
      analysisSchema: null,
    });
    expect(text()).toContain("Hook style");
    expect(text()).toContain("question");
    expect(text()).toContain("Deep value");
    expect(text()).toContain("Yes");
  });

  it("shows the processing status and a retry control only for failed", async () => {
    const retryButton = () => Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Retry");
    for (const [status, label, hasRetry] of [
      ["processing", "Processing", false],
      ["ready", null, false],
      ["failed", "Failed", true],
      ["unavailable", "Unavailable", false],
    ] as const) {
      await render({ source: makeSource({ status }), analysisSchema: null });
      if (label) expect(text()).toContain(label);
      else expect(text()).not.toContain("Ready");
      expect(retryButton() !== undefined).toBe(hasRetry);
    }
  });

  it("retries a failed Source with its id", async () => {
    retryMock.mockResolvedValue(undefined);
    await render({ source: makeSource({ status: "failed" }), analysisSchema: null });
    const button = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Retry");
    await act(async () => {
      button!.click();
    });
    expect(retryMock).toHaveBeenCalledWith({ sourceId: "src-1" });
  });

  it("says why a retry is refused", async () => {
    retryMock.mockRejectedValue(new ConvexError("Activate an Enrichment Agent first."));
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    await render({ source: makeSource({ status: "failed", ingestionError: "Provider unavailable" }), analysisSchema: null });
    expect(document.querySelector("[role='alert']")?.textContent).toBe("Provider unavailable");
    const button = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Retry");
    await act(async () => {
      button!.click();
    });
    expect(alert).toHaveBeenCalledWith("Activate an Enrichment Agent first.");
    alert.mockRestore();
  });

  describe("no production", () => {
    it("offers no Produce button and no producer choice, whatever the Source", async () => {
      for (const overrides of [{ scoring: { productFit: 0.75 } }, {}, { status: "processing" }, { status: "failed" }]) {
        await render({ source: makeSource(overrides), analysisSchema: null });
        expect(Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Produce")).toBeUndefined();
        expect(document.querySelector("select")).toBeNull();
      }
    });
  });

  describe("creative features", () => {
    it("lays the key facts out as tiles, then format, text position and visual style", async () => {
      await render({
        source: makeSource({
          analysis: {
            creativeFeatures: {
              duration: 16.518667,
              mediaStructure: "0 cuts, single continuous shot",
              mediaType: "video",
              facecam: false,
              hasTextOverlay: true,
              textStrategy: { persistence: "changing", position: "top-left" },
              format: "animated split-screen comparison",
              visualStyle: ["illustrated", "candid"],
            },
          },
        }),
        analysisSchema: null,
      });
      const panel = document.querySelector("[data-testid='creative-features']")!;
      const tiles = Array.from(panel.querySelectorAll("dl > div")).map((tile) => tile.textContent);
      expect(tiles).toEqual(expect.arrayContaining(["Duration16.5s", "Cuts0Single continuous shot", "Media typeVideo", "FacecamNo", "Text overlayYes", "Text persistenceChanging"]));
      expect(panel.textContent).toContain("Animated split-screen comparison");
      expect(panel.textContent).toContain("Text positionTop-left");
      expect(Array.from(panel.querySelectorAll("li")).map((item) => item.textContent)).toEqual(["Illustrated", "Candid"]);
    });
  });

  describe("header", () => {
    it("shows the platform and status like the Sources list", async () => {
      await render({
        source: makeSource({ sourceId: "instagram-reel", family: "social-video", analysis: { creativeFeatures: { mediaType: "video" } } }),
        analysisSchema: null,
        thumbnailUrl: "https://storage.example/t.jpg",
      });
      // The same badge as the Sources list: the platform logo and a media icon, the words as a tooltip.
      const badge = document.querySelector("[title='Instagram Reel']")!;
      expect(badge.previousElementSibling).toBeNull();
      expect(badge.querySelector("img")!.getAttribute("src")).toBe(INSTAGRAM_ICON);
      expect(badge.querySelectorAll("svg")).toHaveLength(1);
      expect(badge.querySelector(".sr-only")!.textContent).toBe("Instagram Reel");
      expect(text()).not.toContain("Social Video"); // the family is not shown
      expect(text()).not.toContain("Ready");
      expect(document.querySelector("img[src='https://storage.example/t.jpg']")).not.toBeNull();
    });

    it("asks for a missing thumbnail", async () => {
      await render({ source: makeSource(), analysisSchema: null, thumbnailUrl: null });
      expect(requestThumbnailsMock).toHaveBeenCalledWith({ instanceId: "instance-1", sourceIds: ["src-1"] });
    });

    it("links the origin to the original post", async () => {
      await render({ source: makeSource({ origin: "https://www.instagram.com/reel/abc/" }), analysisSchema: null });
      const imageLink = document.querySelector<HTMLAnchorElement>("[data-testid='source-thumbnail-link']");
      expect(imageLink?.getAttribute("href")).toBe("https://www.instagram.com/reel/abc/");
      expect(imageLink?.getAttribute("target")).toBe("_blank");
      expect(imageLink?.getAttribute("rel")).toContain("noreferrer");
      const originalLink = Array.from(document.querySelectorAll("a")).find((a) => a.textContent === "Original post");
      expect(originalLink?.getAttribute("title")).toBe("https://www.instagram.com/reel/abc/");
    });
  });

  describe("correcting the marketing representation", () => {
    const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label='${label}']`);
    const click = async (element: HTMLElement | null) => {
      await act(async () => {
        element!.click();
      });
    };
    async function type(value: string, label = "Summary") {
      const textarea = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label='${label}']`)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    async function waitForAutosave() {
      await act(async () => new Promise((resolve) => window.setTimeout(resolve, 550)));
    }
    const save = () => click(Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Save")!);

    it("autosaves a corrected prose field when all fields in the section are editable", async () => {
      correctMock.mockResolvedValue(undefined);
      await render({ source: makeSource(), analysisSchema: null });
      await click(button("Edit Audience and messaging"));
      expect(document.querySelector("textarea")!.value).toBe("running shoes trend");
      await type("  What the post really says ");
      await waitForAutosave();
      expect(correctMock).toHaveBeenCalledWith({ sourceId: "src-1", field: "summary", value: "What the post really says" });
      await click(button("Finish editing Audience and messaging"));
      expect(document.querySelector("textarea")).toBeNull();
    });

    it("autosaves list edits one item per line, and removes an emptied field", async () => {
      correctMock.mockResolvedValue(undefined);
      await render({ source: makeSource(), analysisSchema: null });
      await click(button("Edit Audience and messaging"));
      expect(document.querySelector<HTMLTextAreaElement>("textarea[aria-label='Topics']")!.value).toBe("running\nshoes");
      await type("running\n\n trail  \n", "Topics");
      await waitForAutosave();
      expect(correctMock).toHaveBeenLastCalledWith({ sourceId: "src-1", field: "topics", value: ["running", "trail"] });

      await type("   ", "Topics");
      await waitForAutosave();
      expect(correctMock).toHaveBeenLastCalledWith({ sourceId: "src-1", field: "topics", value: undefined });
      await click(button("Finish editing Audience and messaging"));
    });

    it("says why a correction is refused and keeps the edit open", async () => {
      correctMock.mockRejectedValue(new ConvexError("A Source must keep at least one marketing field"));
      await render({ source: makeSource({ marketing: { summary: "only one" } }), analysisSchema: null });
      await click(button("Edit Source summary"));
      await type("");
      await waitForAutosave();
      expect(document.querySelector("[role='alert']")?.textContent).toBe("A Source must keep at least one marketing field");
      expect(document.querySelector("textarea")).not.toBeNull();
    });

    it("edits the Performance Hypothesis like any other field", async () => {
      correctMock.mockResolvedValue(undefined);
      await render({ source: makeSource({ marketing: { performanceHypothesis: "A strong hook" } }), analysisSchema: null });
      await click(button("Edit Creative intelligence"));
      await type("A question in the first second", "Performance hypothesis");
      await waitForAutosave();
      expect(correctMock).toHaveBeenCalledWith({ sourceId: "src-1", field: "performanceHypothesis", value: "A question in the first second" });
    });

    it("adds a missing Performance Hypothesis even when the creative section is empty", async () => {
      correctMock.mockResolvedValue(undefined);
      await render({ source: makeSource({ marketing: { summary: "A useful example" }, analysis: {} }), analysisSchema: null });
      expect(section("creative")).toBeNull();
      await click(Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Add marketing field")!);
      const select = document.querySelector<HTMLSelectElement>("[role='dialog'] select")!;
      expect(Array.from(select.options).some((option) => option.value === "summary")).toBe(false);
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "performanceHypothesis");
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(document.querySelector("textarea")?.value).toBe("");
      await type("A question in the first second", "Performance hypothesis");
      await save();
      expect(correctMock).toHaveBeenCalledWith({ sourceId: "src-1", field: "performanceHypothesis", value: "A question in the first second" });
    });

    it("finishes editing without saving when no field changed", async () => {
      await render({ source: makeSource(), analysisSchema: null });
      await click(button("Edit Audience and messaging"));
      await click(button("Finish editing Audience and messaging"));
      expect(document.querySelector("textarea")).toBeNull();
      expect(correctMock).not.toHaveBeenCalled();
    });

    it("offers no edit of the collected facts or of the Source analysis", async () => {
      await render({
        source: makeSource({ analysis: { accountHandle: "example", caption: "A caption", hook: "An opening" }, performance: { views: 10 } }),
        analysisSchema: null,
      });
      const labels = Array.from(document.querySelectorAll("button[aria-label^='Edit ']")).map((b) => b.getAttribute("aria-label"));
      expect(labels).toEqual(["Edit Audience and messaging"]);
    });
  });

  it("explains that a retried Source waits for the next run of the Agent's job", async () => {
    await render({ source: makeSource({ status: "processing", retryRequested: true }), analysisSchema: null });
    expect(text()).toContain("next run");
    await render({ source: makeSource({ status: "processing" }), analysisSchema: null });
    expect(text()).not.toContain("next run");
  });
});
