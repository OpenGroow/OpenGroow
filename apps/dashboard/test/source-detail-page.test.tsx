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
  const technical = () => document.querySelector<HTMLDetailsElement>("[data-testid='source-technical']");

  it("renders the audience and messaging from the marketing layer, topics as chips", async () => {
    await render({ source: makeSource(), analysisSchema: null });
    const audience = section("audience")!;
    expect(audience.textContent).toContain("Audience and messaging");
    expect(audience.textContent).toContain("running shoes trend");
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
        analysis: { postUrl: "https://www.instagram.com/reel/abc/", accountHandle: "example_runner", caption: "Five minutes, every morning.", hook: "A ringing alarm" },
        raw: "transcript",
        runId: "run-1",
      });

    it("renders original content, performance, audience and messaging, creative intelligence, then technical details", async () => {
      await render({ source: fullSource(), analysisSchema: null, workspaceKey: "ws-1" });
      const order = Array.from(document.querySelectorAll("[data-testid='source-detail'] > *"))
        .map((el) => el.getAttribute("data-section"))
        .filter((name) => name !== null);
      expect(order).toEqual(["original", "performance", "audience", "creative", "technical"]);
    });

    it("shows the account and the caption with the original content, not again in the analysis", async () => {
      await render({ source: fullSource(), analysisSchema: null });
      const original = document.querySelector("[data-section='original']")!.textContent ?? "";
      expect(original).toContain("example_runner");
      expect(original).toContain("Five minutes, every morning.");
      const creative = section("creative")!.textContent ?? "";
      expect(creative).not.toContain("example_runner");
      expect(creative).not.toContain("Five minutes");
      expect(creative).toContain("A ringing alarm");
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
      for (const value of ["a morning routine that hooks", "runners", "no time to train", "inspire", "pride", "running"]) expect(audience).toContain(value);
      expect(audience).not.toContain("before and after");
      const creative = section("creative")!.textContent ?? "";
      expect(creative).toContain("before and after");
      expect(creative).not.toContain("no time to train");
    });

    it("labels reproducible elements as reusable creative principles and topic-specific elements as never to reuse", async () => {
      await render({ source: fullSource(), analysisSchema: null });
      const creative = section("creative")!.textContent ?? "";
      expect(creative).toContain("Reusable creative principles");
      expect(creative).toContain("question in the first second");
      expect(creative).not.toContain("Reproducible");
      expect(creative).toMatch(/Topic-specific elements.*not be reused/);
      expect(creative).toContain("the brand's shoe");
    });

    it("shows the Performance Hypothesis in the creative intelligence, labelled as a hypothesis", async () => {
      const hypothesis = "The question in the first second may have kept viewers watching.";
      await render({ source: makeSource({ marketing: { performanceHypothesis: hypothesis }, analysis: {} }), analysisSchema: null });
      const creative = section("creative")!.textContent ?? "";
      expect(creative).toContain("Performance hypothesis");
      expect(creative).toContain(hypothesis);
      expect(section("audience")).toBeNull();
    });

    it("collapses the technical details: pipeline, Run and trace links, raw data", async () => {
      await render({ source: fullSource(), analysisSchema: null, workspaceKey: "ws-1" });
      const details = technical()!;
      expect(details.open).toBe(false);
      expect(details.querySelector("summary")?.textContent).toContain("Technical details");
      expect(details.querySelector("[data-stage]")).not.toBeNull();
      expect(details.querySelector("[data-testid='source-run-link']")).not.toBeNull();
      expect(details.querySelector("[data-testid='source-run-trace-link']")).not.toBeNull();
      expect(details.querySelector("pre")?.textContent).toBe("transcript");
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
    expect(performance).toContain("Like Rate5%");
    expect(performance).toContain("Share Rate1.25%");
    expect(performance).toContain("Comment Rate0%");
    expect(performance).toContain("SavesUnknown");
    expect(performance).not.toContain("Engagement Rate");
    expect(section?.querySelector("time")?.textContent).toBe(new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(Date.UTC(2026, 0, 15)));
    expect(section?.querySelectorAll("svg")).toHaveLength(5);
    expect(performance).toMatch(/observations, not a .*score/i);
  });

  it("keeps rates above 100 %, shows unknown views as unavailable, and hides empty Performance", async () => {
    await render({ source: makeSource({ performance: { views: 10, likes: 30, comments: 0, shares: 0, saves: 0, engagementRate: 3, likeRate: 3 } }), analysisSchema: null });
    const performance = document.querySelector("[aria-labelledby='performance']");
    expect(performance?.textContent).toContain("Engagement Rate300%");
    expect(performance?.textContent).toContain("Total views10");
    await render({ source: makeSource({ performance: {} }), analysisSchema: null });
    expect(document.querySelector("[aria-labelledby='performance']")).toBeNull();
    await render({ source: makeSource({ performance: { likes: 1 } }), analysisSchema: null });
    expect(document.querySelector("[aria-labelledby='performance']")?.textContent).toContain("Total viewsUnknown");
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
  ] as const)("derives and renders the %s pipeline stage", async (status, fields, stage) => {
    await render({ source: makeSource({ status, ...fields }), analysisSchema: null });
    expect(deriveSourcePipelineState({ status, ...fields })).toEqual({ kind: "stage", current: stage });
    expect(document.querySelector(`[data-stage="${stage}"]`)?.getAttribute("aria-current")).toBe("step");
  });

  it.each([
    ["failed", {}, "Failed"],
    ["unavailable", {}, "Unavailable"],
    ["ready", { excluded: true }, "Excluded"],
  ] as const)("renders %s as a terminal pipeline state", async (status, fields, label) => {
    await render({ source: makeSource({ status, ...fields }), analysisSchema: null });
    expect(deriveSourcePipelineState({ status, ...fields })).toEqual({ kind: "terminal", label });
    expect(document.querySelector("[data-testid='source-pipeline-terminal']")?.textContent).toContain(label);
    expect(document.querySelector("[data-stage]")).toBeNull();
  });

  it("shows the raw data in the technical details only when the Source carries a raw capture", async () => {
    await render({ source: makeSource(), analysisSchema: null });
    expect(technical()!.textContent).not.toContain("Raw");
    expect(technical()!.querySelector("pre")).toBeNull();

    await render({ source: makeSource({ raw: '{"html":"<b>hi</b>"}' }), analysisSchema: null });
    expect(technical()!.textContent).toContain("Raw data");
    expect(technical()!.querySelector("pre")?.textContent).toBe('{"html":"<b>hi</b>"}');
  });

  it("links to the producing Run only when provenance exists, and never shows the SourceJob id", async () => {
    await render({ source: makeSource(), analysisSchema: null, workspaceKey: "ws-1" });
    expect(document.querySelector("[data-testid='source-run-link']")).toBeNull();

    await render({ source: makeSource({ runId: "run-1", sourceJobId: "job-1" }), analysisSchema: null, workspaceKey: "ws-1" });
    const link = document.querySelector("[data-testid='source-run-link']");
    expect(link?.getAttribute("href")).toBe("/projects/instance-1/agents/%40opengroow%2Fseo/logs?runId=run-1");
    expect(text()).not.toContain("job-1");
  });

  it("labels analysis fields from schema titles, falling back to humanized keys", async () => {
    await render({
      source: makeSource({ analysis: { search_volume: 900, monthlyTrend: "up" } }),
      analysisSchema: {
        type: "object",
        properties: { search_volume: { type: "integer", title: "Monthly searches" } },
      },
    });
    expect(section("creative")!.textContent).toContain("Source analysis");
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
      ["processing", "Ingestion", false],
      ["ready", "Ready", false],
      ["failed", "Failed", true],
      ["unavailable", "Unavailable", false],
    ] as const) {
      await render({ source: makeSource({ status }), analysisSchema: null });
      expect(text()).toContain(label);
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

  describe("header", () => {
    it("shows the platform and status like the Sources list", async () => {
      await render({
        source: makeSource({ sourceId: "instagram-reel", family: "social-video", analysis: { creativeFeatures: { mediaType: "video" } } }),
        analysisSchema: null,
        thumbnailUrl: "https://storage.example/t.jpg",
      });
      // The same badge as the Sources list: the platform logo and a media icon, the words as a tooltip.
      const badge = document.querySelector("[title='Instagram Reel']")!;
      // It sits right after the status pill, in the same row.
      expect(badge.previousElementSibling?.textContent).toBe("Ready");
      expect(badge.querySelector("img")!.getAttribute("src")).toBe(INSTAGRAM_ICON);
      expect(badge.querySelectorAll("svg")).toHaveLength(1);
      expect(badge.querySelector(".sr-only")!.textContent).toBe("Instagram Reel");
      expect(text()).not.toContain("Social Video"); // the family is not shown
      expect(text()).toContain("Ready");
      expect(document.querySelector("img[src='https://storage.example/t.jpg']")).not.toBeNull();
    });

    it("asks for a missing thumbnail", async () => {
      await render({ source: makeSource(), analysisSchema: null, thumbnailUrl: null });
      expect(requestThumbnailsMock).toHaveBeenCalledWith({ instanceId: "instance-1", sourceIds: ["src-1"] });
    });

    it("links the origin to the original post", async () => {
      await render({ source: makeSource({ origin: "https://www.instagram.com/reel/abc/" }), analysisSchema: null });
      const link = Array.from(document.querySelectorAll("a")).find((a) => a.getAttribute("href") === "https://www.instagram.com/reel/abc/");
      expect(link?.getAttribute("target")).toBe("_blank");
      expect(link?.className).not.toContain("text-primary"); // underline on hover, no blue
      expect(link?.textContent).toBe("Link"); // the URL itself is the tooltip
      expect(link?.querySelector("svg")).toBeNull(); // no external-link icon
      expect(link?.getAttribute("title")).toBe("https://www.instagram.com/reel/abc/");
    });
  });

  describe("correcting the marketing representation", () => {
    const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label='${label}']`);
    const click = async (element: HTMLElement | null) => {
      await act(async () => {
        element!.click();
      });
    };
    async function type(value: string) {
      const textarea = document.querySelector("textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    const save = () => click(Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Save")!);
    const edited = (sectionId: string) =>
      Array.from(section(sectionId)!.querySelectorAll("[data-edited]")).map((el) => el.closest("[data-field]")?.getAttribute("data-field"));

    it("marks the corrected fields as edited, and only them", async () => {
      await render({
        source: makeSource({ marketing: { summary: "mine", topics: ["running"], contentPatterns: ["list"] }, correctedMarketingFields: ["summary", "contentPatterns"] }),
        analysisSchema: null,
      });
      expect(edited("audience")).toEqual(["summary"]);
      expect(edited("creative")).toEqual(["contentPatterns"]);
      expect(section("audience")!.textContent).toContain("Edited");
    });

    it("saves a corrected prose field", async () => {
      correctMock.mockResolvedValue(undefined);
      await render({ source: makeSource(), analysisSchema: null });
      await click(button("Edit Summary"));
      expect(document.querySelector("textarea")!.value).toBe("running shoes trend");
      await type("  What the post really says ");
      await save();
      expect(correctMock).toHaveBeenCalledWith({ sourceId: "src-1", field: "summary", value: "What the post really says" });
      expect(document.querySelector("textarea")).toBeNull();
    });

    it("edits a list one item per line, and an emptied field is removed", async () => {
      correctMock.mockResolvedValue(undefined);
      await render({ source: makeSource(), analysisSchema: null });
      await click(button("Edit Topics"));
      expect(document.querySelector("textarea")!.value).toBe("running\nshoes");
      await type("running\n\n trail  \n");
      await save();
      expect(correctMock).toHaveBeenLastCalledWith({ sourceId: "src-1", field: "topics", value: ["running", "trail"] });

      await click(button("Edit Topics"));
      await type("   ");
      await save();
      expect(correctMock).toHaveBeenLastCalledWith({ sourceId: "src-1", field: "topics", value: undefined });
    });

    it("says why a correction is refused and keeps the edit open", async () => {
      correctMock.mockRejectedValue(new ConvexError("A Source must keep at least one marketing field"));
      await render({ source: makeSource({ marketing: { summary: "only one" } }), analysisSchema: null });
      await click(button("Edit Summary"));
      await type("");
      await save();
      expect(section("audience")!.querySelector("[role='alert']")?.textContent).toBe("A Source must keep at least one marketing field");
      expect(document.querySelector("textarea")).not.toBeNull();
    });

    it("edits the Performance Hypothesis like any other field", async () => {
      correctMock.mockResolvedValue(undefined);
      await render({ source: makeSource({ marketing: { performanceHypothesis: "A strong hook" } }), analysisSchema: null });
      await click(button("Edit Performance hypothesis"));
      await type("A question in the first second");
      await save();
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
      await type("A question in the first second");
      await save();
      expect(correctMock).toHaveBeenCalledWith({ sourceId: "src-1", field: "performanceHypothesis", value: "A question in the first second" });
    });

    it("cancels an edit without saving", async () => {
      await render({ source: makeSource(), analysisSchema: null });
      await click(button("Edit Summary"));
      await click(Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Cancel")!);
      expect(document.querySelector("textarea")).toBeNull();
      expect(correctMock).not.toHaveBeenCalled();
    });

    it("offers no edit of the collected facts or of the Source analysis", async () => {
      await render({
        source: makeSource({ analysis: { accountHandle: "example", caption: "A caption", hook: "An opening" }, performance: { views: 10 } }),
        analysisSchema: null,
      });
      const labels = Array.from(document.querySelectorAll("button[aria-label^='Edit ']")).map((b) => b.getAttribute("aria-label"));
      expect(labels).toEqual(["Edit Summary", "Edit Topics"]);
    });
  });

  it("explains a retried Source waits for the next run of the Agent's job", async () => {
    await render({ source: makeSource({ status: "processing", retryRequested: true }), analysisSchema: null });
    expect(text()).toContain("Ingestion");
    expect(text()).toContain("next run");
    await render({ source: makeSource({ status: "processing" }), analysisSchema: null });
    expect(text()).not.toContain("next run");
  });
});
