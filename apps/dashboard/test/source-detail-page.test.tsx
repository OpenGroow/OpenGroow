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

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: (ref: string) =>
    ({ "source_thumbnails.request": requestThumbnailsMock })[ref] ?? retryMock,
}));

vi.mock("@convex/_generated/api", () => ({
  api: {
    sources: { get: "sources.get", retry: "sources.retry" },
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

  it("renders what this teaches from the marketing layer, topics as chips", async () => {
    await render({ source: makeSource(), analysisSchema: null });
    expect(text()).toContain("What this teaches");
    expect(text()).toContain("running shoes trend");
    const chips = Array.from(document.querySelectorAll("[data-chip]")).map((c) => c.textContent);
    expect(chips).toEqual(["running", "shoes"]);
  });

  it("shows the Source Performance: counts, the available rates as percentages, the Observed date, and that it is no score", async () => {
    await render({
      source: makeSource({ performance: { views: 12000, likes: 600, comments: 0, shareRate: 0.0125, likeRate: 0.05, commentRate: 0, shares: 150 } }),
      analysisSchema: null,
    });
    const section = document.querySelector("[aria-labelledby='performance']");
    expect(section).not.toBeNull();
    const performance = section!.textContent ?? "";
    expect(performance).toContain("Views12,000");
    expect(performance).toContain("Likes600");
    expect(performance).toContain("Comments0");
    expect(performance).toContain("Like Rate5%");
    expect(performance).toContain("Share Rate1.25%");
    expect(performance).toContain("Comment Rate0%");
    expect(performance).not.toContain("Saves");
    expect(performance).not.toContain("Engagement Rate");
    expect(performance).toContain(`Observed on ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(Date.UTC(2026, 0, 15))}`);
    expect(performance).toMatch(/observations, not a .*score/i);
  });

  it("keeps a rate above 100 %, and shows no Performance section without collected counts", async () => {
    await render({ source: makeSource({ performance: { views: 10, likes: 30, comments: 0, shares: 0, saves: 0, engagementRate: 3, likeRate: 3 } }), analysisSchema: null });
    expect(document.querySelector("[aria-labelledby='performance']")?.textContent).toContain("Engagement Rate300%");
    await render({ source: makeSource({ performance: {} }), analysisSchema: null });
    expect(document.querySelector("[aria-labelledby='performance']")).toBeNull();
    await render({ source: makeSource(), analysisSchema: null });
    expect(document.querySelector("[aria-labelledby='performance']")).toBeNull();
  });

  it("shows the Source processing failure reason", async () => {
    await render({ source: makeSource({ status: "failed", ingestionError: "The publication is private or deleted." }), analysisSchema: null });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("The publication is private or deleted.");
  });

  it("renders scoring only when OpenGroow computed some", async () => {
    await render({ source: makeSource(), analysisSchema: null });
    expect(text()).not.toContain("Scoring");
    await render({ source: makeSource({ scoring: { engagementScore: 0.82 } }), analysisSchema: null });
    expect(text()).toContain("Scoring details");
    expect(text()).toContain("Engagement score");
    expect(text()).toContain("0.82");
    expect(document.querySelector("[data-testid='scoring-details']")?.hasAttribute("open")).toBe(false);
  });

  it.each([
    ["processing", {}, "Ingestion"],
    ["ready", {}, "Ready"],
    ["ready", { scoring: { productFit: 0.75 } }, "Scored"],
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

  it("keeps all six numeric scores collapsed below the pipeline", async () => {
    await render({
      source: makeSource({
        scoring: {
          productFit: 0.75,
          replicability: 0.5,
          creativeStrength: 0.25,
          rawEngagementScore: 12,
          engagementScore: 0.8,
          replicationScore: 0.7,
        },
      }),
      analysisSchema: null,
    });
    const details = document.querySelector("[data-testid='scoring-details']") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    for (const label of ["Product fit", "Replicability", "Creative strength", "Raw engagement score", "Engagement score", "Replication score"]) {
      expect(details.textContent).toContain(label);
    }
  });

  it("shows a collapsed Raw section only when the Source carries a raw capture", async () => {
    await render({ source: makeSource(), analysisSchema: null });
    expect(text()).not.toContain("Raw");
    expect(document.querySelector("details")).toBeNull();

    await render({ source: makeSource({ raw: '{"html":"<b>hi</b>"}' }), analysisSchema: null });
    const details = document.querySelector("details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toContain("Raw");
    expect(details?.querySelector("pre")?.textContent).toBe('{"html":"<b>hi</b>"}');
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
    expect(text()).toContain("Source analysis");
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
    it("shows the platform, status and score like the Sources list", async () => {
      await render({
        source: makeSource({ sourceId: "instagram-reel", family: "social-video", analysis: { creativeFeatures: { mediaType: "video" } }, scoring: { replicationScore: 0.92 } }),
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
      expect(document.querySelector("[data-testid='source-score']")?.textContent).toContain("Score 92");
      expect(document.querySelector("img[src='https://storage.example/t.jpg']")).not.toBeNull();
    });

    it("shows nothing where the score would be when the Source is not scored, and asks for a missing thumbnail", async () => {
      await render({ source: makeSource(), analysisSchema: null, thumbnailUrl: null });
      expect(document.querySelector("[data-testid='source-score']")).toBeNull();
      expect(document.querySelector("[data-testid='not-scored-hint']")).toBeNull();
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

  it("explains a retried Source waits for the next run of the Agent's job", async () => {
    await render({ source: makeSource({ status: "processing", retryRequested: true }), analysisSchema: null });
    expect(text()).toContain("Ingestion");
    expect(text()).toContain("next run");
    await render({ source: makeSource({ status: "processing" }), analysisSchema: null });
    expect(text()).not.toContain("next run");
  });
});
