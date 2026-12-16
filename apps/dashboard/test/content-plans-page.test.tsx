/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContentPlansContent } from "../src/components/content-plans-page";

// jsdom has no PointerEvent, which the Checkbox primitive dispatches on click.
globalThis.PointerEvent ??= MouseEvent as typeof PointerEvent;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const useQueryMock = vi.fn();
const mutations = { update: vi.fn(), remove: vi.fn() };

const approveMock = vi.fn();
const startMock = vi.fn();
const rejectMock = vi.fn();
const regenerateMock = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: (key: string) => {
    if (key === "content_plan_decision.approve") return approveMock;
    if (key === "production_start.start") return startMock;
    if (key === "content_plan_decision.reject") return rejectMock;
    if (key === "strategic_cycles.regenerate") return regenerateMock;
    return key === "content_plan_edit.update" ? mutations.update : mutations.remove;
  },
}));
vi.mock("@convex/_generated/api", () => ({
  api: {
    content_plan_review: { current: "content_plan_review.current", history: "content_plan_review.history", planDetail: "content_plan_review.planDetail" },
    content_plan_edit: { update: "content_plan_edit.update", remove: "content_plan_edit.remove", recipeOptions: "content_plan_edit.recipeOptions" },
    publisher_packages: { list: "publisher_packages.list" },
    production_start: { start: "production_start.start" },
    content_plan_decision: { approve: "content_plan_decision.approve", reject: "content_plan_decision.reject" },
    strategic_cycles: { regenerate: "strategic_cycles.regenerate" },
  },
}));

function makeContent(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    _id: "pc-1", contentType: "video", missionType: "make_video", title: "Reaction to article 1", brief: "Film a silent close-up reaction.",
    cycleDay: 2, plannedTime: "09:00", timezone: "UTC", decisionId: "d1", rationale: "Reactions led last month.", status: "proposed",
    publishTargets: [{ target: "social:example", uncertain: false }],
    recipe: { id: "rec-1", name: "Reel recipe" }, creativeFamily: { id: "fam-1", name: "Reaction" }, source: { id: "src-1", label: "Article 1" },
    ...overrides,
  };
}

const DECISIONS = [
  { id: "d1", ref: "C2-d1", kind: "maintain", statement: "Keep the silent reactions", rationale: "They led the last cycle.", follows: ["C1-d1"] },
  { id: "d2", ref: "C2-d2", kind: "explore", statement: "Test carousels", rationale: "No carousel was ever published.", follows: [] },
  { id: "d3", ref: "C2-d3", kind: "drop", statement: "Stop long videos", rationale: "No Recipe makes them any more.", follows: ["C1-d2"] },
];

function makeDraft(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    _id: "plan-1", cycle: { id: "cycle-2", number: 2, status: "preparing", durationDays: 7 }, rationale: "## Strategy\n\nDouble down on reactions.", status: "draft", createdAt: Date.UTC(2030, 2, 4),
    decisions: DECISIONS,
    contents: [makeContent(), makeContent({ _id: "pc-2", title: "Carousel test", contentType: "carousel", decisionId: "d2", source: null })],
    quantities: [{ contentType: "video", count: 1 }, { contentType: "carousel", count: 1 }],
    stale: null,
    ...overrides,
  };
}

describe("ContentPlansContent", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2030, 2, 8, 12));
    useQueryMock.mockReset();
    mutations.update.mockReset().mockResolvedValue(undefined);
    mutations.remove.mockReset().mockResolvedValue(undefined);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });

  async function render({ draft, history = [], detail }: { draft?: unknown; history?: unknown[]; detail?: unknown }) {
    useQueryMock.mockImplementation((key: string, args: unknown) => (key === "content_plan_review.planDetail" ? (args === "skip" ? undefined : detail) : key === "content_plan_review.current" ? draft : key === "content_plan_review.history" ? history : key === "content_plan_edit.recipeOptions" ? [{ id: "rec-1", name: "Reel recipe" }, { id: "rec-2", name: "Other recipe" }] : undefined));
    await act(async () => {
      root.render(<ContentPlansContent instanceId="instance-1" />);
    });
    await showList();
  }
  /** The calendar is the default view: most assertions read the compact rows of the list. */
  async function showList(): Promise<void> {
    for (const button of Array.from(document.querySelectorAll("button")).filter((b) => b.textContent === "List")) await click(button);
  }
  const text = () => document.body.textContent ?? "";
  async function click(el: Element) {
    await act(async () => {
      el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  }

  it("shows an empty state pointing to The Engine when there is no draft: plans are created by a cycle, never here", async () => {
    await render({ draft: null });
    expect(text()).toContain("No draft Content Plan");
    expect(text()).toContain("A Content Plan is prepared for a Strategic Cycle");
    expect(Array.from(document.querySelectorAll("a")).find((a) => a.textContent?.includes("The Engine"))?.getAttribute("href")).toBe("/projects/instance-1/marketing-loop");
    expect(Array.from(document.querySelectorAll("button")).some((b) => /create|new plan|generate/i.test(b.textContent ?? ""))).toBe(false);
  });

  it("describes the plans as those of Strategic Cycles, not of a period", async () => {
    await render({ draft: null });
    expect(text()).toContain("for its next Strategic Cycle");
    expect(text()).not.toContain("coming period");
  });

  /** The detail panel of a content, once its row is selected. */
  async function openContent(id: string): Promise<Element> {
    await click(document.querySelector(`li[data-content='${id}'] button`)!);
    return document.querySelector(`[data-detail='${id}']`)!;
  }
  /** The actions menu of the content in the detail panel, opened; returns its item named `name`. */
  async function menuItem(detail: Element, name: string): Promise<HTMLElement | undefined> {
    const trigger = detail.querySelector("[aria-label='Content actions']");
    if (!trigger) return undefined;
    await click(trigger);
    return Array.from(document.querySelectorAll<HTMLElement>("[role='menuitem']")).find((item) => item.textContent?.trim() === name);
  }

  it("sums the plan up in one card: period, status, approval, counts and formats", async () => {
    await render({ draft: makeDraft() });
    const header = document.querySelector("[aria-label='Plan summary']")!;
    // A draft is planned on cycle days: they are dated when the plan is approved (ADR-108).
    expect(header.querySelector("h3")?.textContent).toBe("Cycle #2 · 7 days");
    expect(header.querySelector("h3")?.getAttribute("title")).toBe("Cycle #2, 7 days: its days are dated when the plan is approved");
    expect(header.textContent).toContain("Draft");
    expect(header.textContent).toContain("Approve plan");
    expect(header.querySelector("[data-count='contents']")?.textContent).toBe("2Contents");
    expect(header.querySelector("[data-count='decisions']")?.textContent).toBe("3Decisions");
    expect(header.querySelector("[aria-label='Contents by format']")?.textContent).toBe("1 Carousel1 Video");
  });

  it("states the plan's strategy: each decision with its kind, statement, rationale, what it follows and its contents", async () => {
    await render({ draft: makeDraft() });
    const section = document.querySelector("[aria-label='Strategic decisions']")!;
    const rows = Array.from(section.querySelectorAll("li[data-decision]"));
    expect(rows.map((row) => row.getAttribute("data-decision"))).toEqual(["d1", "d2", "d3"]);
    for (const expected of ["Maintain", "Keep the silent reactions", "They led the last cycle.", "Follows 1 earlier decision", "1 content"]) expect(rows[0]!.textContent).toContain(expected);
    expect(rows[1]!.textContent).toContain("Explore");
    expect(rows[1]!.textContent).not.toContain("Follows");
    for (const expected of ["Drop", "Stop long videos", "Follows 1 earlier decision"]) expect(rows[2]!.textContent).toContain(expected);
    expect(rows[2]!.textContent).not.toContain("content");
    // The references (C2-d1) stay in the data, never on the screen.
    expect(section.textContent).not.toMatch(/C\d+-d\d+/);
  });

  it("says a decision left without any content had nothing feasible, but not one whose contents were removed", async () => {
    await render({ draft: makeDraft({ contents: [makeContent({ status: "rejected" })] }) });
    const [removed, refused, drop] = Array.from(document.querySelectorAll("[aria-label='Strategic decisions'] li[data-decision]"));
    expect(removed!.textContent).toContain("0 contents");
    expect(removed!.textContent).not.toContain("No feasible content");
    expect(refused!.textContent).toContain("No feasible content");
    expect(drop!.textContent).not.toContain("No feasible content");
  });

  it("does not count removed proposals, and uses the singular for one content", async () => {
    await render({ draft: makeDraft({ contents: [makeContent(), makeContent({ _id: "pc-2", status: "rejected" })] }) });
    expect(document.querySelector("[data-count='contents']")?.textContent).toBe("1Content");
  });

  it("lists every proposal as a compact row under its day, in publication order", async () => {
    const contents = [
      makeContent({ _id: "late", title: "Late", cycleDay: 3, plannedTime: "08:00" }),
      makeContent({ _id: "evening", title: "Evening", plannedTime: "18:00" }),
      makeContent({ _id: "morning", title: "Morning", plannedTime: "07:30", decisionId: "d2", contentType: "carousel" }),
    ];
    await render({ draft: makeDraft({ contents }) });
    expect(Array.from(document.querySelectorAll("li[data-content]")).map((row) => row.getAttribute("data-content"))).toEqual(["morning", "evening", "late"]);
    expect(Array.from(document.querySelectorAll("section[aria-label^='Day ']")).map((day) => day.getAttribute("aria-label"))).toEqual(["Day 2", "Day 3"]);
    const morning = document.querySelector("li[data-content='morning']")!;
    for (const expected of ["Morning", "Carousel", "Reel recipe", "07:30", "Explore"]) expect(morning.textContent).toContain(expected);
    expect(morning.textContent).not.toContain("Why this content?");
  });

  it("opens a content in a sheet when its row is selected, and another one in its place", async () => {
    await render({ draft: makeDraft() });
    expect(document.querySelector("[data-detail]")).toBeNull();
    const first = await openContent("pc-1");
    for (const expected of ["Reaction to article 1", "Video", "Day 2 · 09:00", "Maintain", "Keep the silent reactions", "Reel recipe", "social:example", "Article 1", "Why this content?", "Reactions led last month."]) {
      expect(first.textContent).toContain(expected);
    }
    expect(first.closest("[data-slot='sheet-content']")).not.toBeNull();
    expect(first.querySelector("[aria-label='Full production brief']")?.textContent).toBe("Film a silent close-up reaction.");
    const second = await openContent("pc-2");
    expect(document.querySelector("[data-detail='pc-1']")).toBeNull();
    expect(second.textContent).toContain("Carousel test");
    expect(second.textContent).not.toContain("Source");
    expect(document.querySelector("li[data-content='pc-2'] button")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("says whether each content passed its Feasibility Check, with the service's summary or why it could not be checked", async () => {
    await render({
      draft: makeDraft({
        contents: [
          makeContent({ feasibility: { status: "feasible", summary: "Plan of 900 words" } }),
          makeContent({ _id: "pc-2", title: "Carousel test", feasibility: { status: "unchecked", reason: "The server could not be reached" } }),
          makeContent({ _id: "pc-3", title: "Not checked" }),
        ],
      }),
    });
    const row = (id: string) => document.querySelector(`li[data-content='${id}']`)!.textContent;
    expect(row("pc-1")).toContain("Feasible");
    expect(row("pc-2")).toContain("Unchecked");
    expect(row("pc-3")).not.toMatch(/Feasible|Unchecked/);
    expect((await openContent("pc-1")).querySelector("[aria-label='Feasibility']")?.textContent).toContain("Plan of 900 words");
    expect((await openContent("pc-2")).querySelector("[aria-label='Feasibility']")?.textContent).toContain("The server could not be reached");
    expect((await openContent("pc-3")).querySelector("[aria-label='Feasibility']")).toBeNull();
  });

  const approveButton = () => Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Approve plan")!;

  it("waits to approve while an edited content is being checked", async () => {
    await render({ draft: makeDraft({ contents: [makeContent({ feasibility: { status: "checking" } }), makeContent({ _id: "pc-2", feasibility: { status: "pending" } })] }) });
    expect(approveButton().disabled).toBe(true);
    expect(document.querySelector("[aria-label='Plan summary']")?.textContent).toContain("being checked");
    for (const id of ["pc-1", "pc-2"]) expect(document.querySelector(`li[data-content='${id}']`)!.textContent).toContain("Checking");
    expect((await openContent("pc-1")).querySelector("[aria-label='Feasibility']")?.textContent).toContain("Checking");
  });

  it("says why an edit was refused and the previous version restored", async () => {
    await render({ draft: makeDraft({ contents: [makeContent({ feasibility: { status: "feasible", summary: "Plan of 900 words" }, editRefusal: "Only shops rank for it" })] }) });
    expect(approveButton().disabled).toBe(false);
    expect(document.querySelector("li[data-content='pc-1']")!.textContent).toContain("Edit refused");
    const detail = await openContent("pc-1");
    expect(detail.textContent).toContain("previous version was restored: Only shops rank for it");
  });

  it("closes the sheet from its menu, which has no corner cross", async () => {
    await render({ draft: makeDraft() });
    await openContent("pc-1");
    expect(document.querySelector("[data-slot='sheet-content'] [aria-label='Close']")).toBeNull();
    await click((await menuItem(document.querySelector("[data-detail='pc-1']")!, "Close"))!);
    expect(document.querySelector("[data-detail='pc-1']")).toBeNull();
    expect(document.querySelector("li[data-content='pc-1'] button")?.getAttribute("aria-pressed")).toBe("false");
  });

  it("filters the contents by format, publish target and decision", async () => {
    const contents = [
      makeContent(),
      makeContent({ _id: "pc-2", contentType: "carousel", decisionId: "d2", publishTargets: [{ target: "blog:example", uncertain: false, label: "Blog" }] }),
    ];
    await render({ draft: makeDraft({ contents }) });
    const select = async (name: string, value: string) => {
      const el = document.querySelector(`[aria-label='${name}']`)!.closest("[data-slot='native-select-wrapper']")!.querySelector("select")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
        el.dispatchEvent(new Event("change", { bubbles: true }));
      });
    };
    const rows = () => Array.from(document.querySelectorAll("li[data-content]")).map((row) => row.getAttribute("data-content"));
    await openContent("pc-1");
    await select("Format", "carousel");
    expect(rows()).toEqual(["pc-2"]);
    expect(document.querySelector("[data-detail='pc-1']")).toBeNull();
    await select("Format", "all");
    await select("Publish target", "social:example");
    expect(rows()).toEqual(["pc-1"]);
    await select("Publish target", "all");
    await select("Decision", "d2");
    expect(rows()).toEqual(["pc-2"]);
    await select("Format", "video");
    expect(rows()).toEqual([]);
    expect(text()).toContain("No content matches these filters.");
  });

  it("shows the calendar by default, its tab first", async () => {
    useQueryMock.mockImplementation((key: string) => (key === "content_plan_review.current" ? makeDraft() : key === "content_plan_review.history" ? [] : undefined));
    await act(async () => { root.render(<ContentPlansContent instanceId="instance-1" />); });
    const tabs = Array.from(document.querySelectorAll("[aria-label='View'] button"));
    expect(tabs.map((tab) => [tab.textContent, tab.getAttribute("aria-pressed")])).toEqual([["Calendar", "true"], ["List", "false"]]);
    expect(document.querySelector("ol[aria-label='Calendar']")).not.toBeNull();
  });

  it("shows the cycle as a calendar, each content on its day, and opens one in the detail panel", async () => {
    await render({ draft: makeDraft({ contents: [makeContent(), makeContent({ _id: "pc-2", title: "Carousel test", contentType: "carousel", cycleDay: 5 })] }) });
    await click(Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Calendar")!);
    const days = Array.from(document.querySelectorAll("ol[aria-label='Calendar'] > li"));
    expect(days).toHaveLength(7);
    expect(days[1]!.querySelector("[data-calendar-content='pc-1']")).not.toBeNull();
    expect(days[4]!.querySelector("[data-calendar-content='pc-2']")).not.toBeNull();
    await click(days[4]!.querySelector("[data-calendar-content='pc-2'] button")!);
    expect(document.querySelector("[data-detail='pc-2']")).not.toBeNull();
  });

  it("folds the plan rationale to one line, opens it and folds it again", async () => {
    await render({ draft: makeDraft() });
    const section = () => document.querySelector("[aria-label='Rationale']")!;
    expect(section().textContent).toContain("Strategic rationale");
    expect(section().querySelector("[data-clamped='true']")?.textContent).toContain("Double down on reactions.");
    const toggle = () => section().querySelector("button")!;
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    await click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(section().querySelector("[data-clamped='true']")).toBeNull();
    expect(section().querySelector("h2")?.textContent).toBe("Strategy");
    await click(toggle());
    expect(section().querySelector("[data-clamped='true']")).not.toBeNull();
  });

  it("flags a publish target whose compatibility is uncertain, and only that one", async () => {
    const contents = [makeContent({ publishTargets: [{ target: "social:example", uncertain: true, reason: "Not confirmed for video" }, { target: "blog:example", uncertain: false }] })];
    await render({ draft: makeDraft({ contents }) });
    await openContent("pc-1");
    expect(document.querySelector("li[data-target='social:example']")?.textContent).toContain("Compatibility uncertain");
    expect(document.querySelector("li[data-target='social:example']")?.textContent).toContain("Not confirmed for video");
    expect(document.querySelector("li[data-target='blog:example']")?.textContent).not.toContain("uncertain");
  });

  it("shows a publish target as its account handle, and falls back to the raw key when unavailable", async () => {
    const contents = [makeContent({ publishTargets: [
      { target: "instagram:account_1", uncertain: false, service: "instagram", adapter: "example", label: "@account_1" },
      { target: "gone:example", uncertain: false, unavailable: true },
    ] })];
    await render({ draft: makeDraft({ contents }) });
    await openContent("pc-1");
    expect(document.querySelector("li[data-target='instagram:account_1']")?.textContent).toContain("@account_1");
    expect(document.querySelector("li[data-target='instagram:account_1']")?.textContent).not.toContain("instagram:");
    expect(document.querySelector("li[data-target='gone:example']")?.textContent).toContain("gone:example");
  });

  it("dates the days of an approved plan from the start of its cycle", async () => {
    const row = {
      _id: "p-1", cycle: { id: "cycle-1", number: 1, status: "active", durationDays: 7 }, periodStart: "2030-03-05", periodEnd: "2030-03-11",
      rationale: "r", decisions: [], status: "approved", createdAt: Date.UTC(2030, 2, 4), counts: { total: 1, approved: 1, rejected: 0 },
    };
    await render({ draft: null, history: [row], detail: [makeContent({ _id: "h-1", status: "approved", plannedAt: "2030-03-06" })] });
    expect(document.querySelector("li[data-plan='p-1']")!.textContent).toContain("Cycle #1, Mar 5, 2030 to Mar 11, 2030");
    await click(document.querySelector("li[data-plan='p-1'] button[aria-expanded]") as HTMLButtonElement);
    await showList();
    expect(document.querySelector("section[aria-label='Day 2 · Wednesday, Mar 6']")).not.toBeNull();
    expect((await openContent("h-1")).textContent).toContain("Mar 6, 2030 · 09:00");
  });

  it("lists previous plans with their statuses, and says so when there are none", async () => {
    await render({
      draft: null,
      history: [
        { _id: "p-3", cycle: { id: "cycle-4", number: 4, status: "preparing", durationDays: 7 }, rationale: "r", decisions: [], status: "superseded", createdAt: Date.UTC(2030, 1, 26), counts: { total: 3, approved: 0, rejected: 3 } },
        { _id: "p-2", cycle: { id: "cycle-3", number: 3, status: "cancelled", durationDays: 7 }, rationale: "r", decisions: [], status: "rejected", createdAt: Date.UTC(2030, 1, 25), counts: { total: 3, approved: 0, rejected: 3 } },
        { _id: "p-1", cycle: { id: "cycle-1", number: 1, status: "closed", durationDays: 7 }, periodStart: "2030-02-19", periodEnd: "2030-02-25", rationale: "r", decisions: [], status: "approved", createdAt: Date.UTC(2030, 1, 18), counts: { total: 4, approved: 3, rejected: 1 } },
      ],
    });
    const entries = Array.from(document.querySelectorAll("li[data-plan]"));
    expect(entries.map((e) => e.getAttribute("data-plan"))).toEqual(["p-3", "p-2", "p-1"]);
    expect(entries[0]!.textContent).toContain("Superseded");
    expect(entries[1]!.textContent).toContain("Rejected");
    expect(entries[2]!.textContent).toContain("Approved");
    expect(entries[2]!.textContent).toContain("Planned Feb 18, 2030 · 4 contents");
    await render({ draft: null, history: [] });
    expect(text()).toContain("No Content Plan decided yet.");
  });
  describe("history rows", () => {
    const row = { _id: "p-1", cycle: { id: "cycle-1", number: 1, status: "closed", durationDays: 7 }, periodStart: "2030-02-19", periodEnd: "2030-02-25", rationale: "## Past strategy\n\nWhy then.", decisions: DECISIONS, status: "approved", createdAt: Date.UTC(2030, 1, 18), counts: { total: 2, approved: 1, rejected: 1 } };
    const toggle = () => document.querySelector("li[data-plan='p-1'] button[aria-expanded]") as HTMLButtonElement;
    const openRow = async () => { await click(toggle()); await showList(); };
    const detail = [makeContent({ _id: "h-1", title: "Kept one", status: "approved" }), makeContent({ _id: "h-2", title: "Dropped one", status: "rejected" })];

    it("stays closed and does not fetch the plan until the row is opened", async () => {
      await render({ draft: null, history: [row], detail });
      expect(toggle().getAttribute("aria-expanded")).toBe("false");
      expect(text()).not.toContain("Kept one");
      expect(useQueryMock.mock.calls.some(([key, args]) => key === "content_plan_review.planDetail" && args !== "skip")).toBe(false);
    });

    it("opens on click, showing the rationale and the contents read-only, with removed ones marked", async () => {
      await render({ draft: null, history: [row], detail });
      await openRow();
      expect(toggle().getAttribute("aria-expanded")).toBe("true");
      expect(useQueryMock).toHaveBeenCalledWith("content_plan_review.planDetail", { planId: "p-1" });
      expect(text()).toContain("Past strategy");
      expect(document.querySelector("[aria-label='Strategic decisions'] li[data-decision='d1']")!.textContent).toContain("Keep the silent reactions");
      expect(text()).toContain("Kept one");
      expect(document.querySelector("li[data-content='h-2']")!.textContent).toContain("Removed");
      expect(document.querySelector("li[data-plan='p-1'] li[data-content='h-1']")!.textContent).toContain("Reel recipe");
      const opened = await openContent("h-1");
      expect(await menuItem(opened, "Close")).toBeDefined();
      const names = Array.from(document.querySelectorAll("[role='menuitem']")).map((item) => item.textContent?.trim());
      expect(names).toEqual(["Close"]);
    });

    describe("an approved plan is immutable (ADR-108, issue #421)", () => {
      const card = (id: string) => document.querySelector(`[data-detail='${id}']`)!;
      const contents = [
        makeContent({ _id: "h-1", title: "Waiting", status: "approved" }),
        makeContent({ _id: "h-2", title: "Stopped one", status: "approved", production: { startedAt: 1, missionId: "m-1", trigger: "manual" }, unmet: { reason: "stopped", message: "Its Mission was stopped." } }),
        makeContent({ _id: "h-3", title: "Cancelled one", status: "cancelled", unmet: { reason: "cancelled", message: "Cancelled with its cycle." } }),
      ];
      const open = async () => {
        await render({ draft: null, history: [row], detail: contents });
        await openRow();
      };

      it("offers no cancellation, edit or removal of a content", async () => {
        await open();
        for (const id of ["h-1", "h-2", "h-3"]) {
          await openContent(id);
          expect(Array.from(card(id).querySelectorAll("button")).map((b) => b.textContent?.trim())).not.toContain("Cancel content");
          await menuItem(card(id), "Close");
          expect(Array.from(document.querySelectorAll("[role='menuitem']")).map((item) => item.textContent?.trim())).toEqual(["Close"]);
        }
      });

      it("lists the Unmet targets with their reason, and marks each one", async () => {
        await open();
        const list = document.querySelector("li[data-plan='p-1'] [aria-label='Unmet targets']")!;
        expect(Array.from(list.querySelectorAll("li")).map((li) => li.textContent)).toEqual([
          "Stopped one: Its Mission was stopped.",
          "Cancelled one: Cancelled with its cycle.",
        ]);
        await openContent("h-2");
        expect(card("h-2").textContent).toContain("Unmet");
        expect(card("h-2").textContent).toContain("Its Mission was stopped.");
        await openContent("h-1");
        expect(card("h-1").textContent).not.toContain("Unmet");
      });

      it("shows no Unmet targets section when every target is met so far", async () => {
        await render({ draft: null, history: [row], detail: [contents[0]] });
        await openRow();
        expect(document.querySelector("[aria-label='Unmet targets']")).toBeNull();
      });
    });

    describe("starting production (ADR-100)", () => {
      const card = (id: string) => document.querySelector(`[data-detail='${id}']`)!;
      const startButton = (id: string) => Array.from(card(id).querySelectorAll("button")).find((b) => b.textContent?.trim() === "Start production");
      const production = { startedAt: 1, missionId: "m-1", trigger: "manual" };
      const approved = (over: Record<string, unknown>) => makeContent({ status: "approved", instanceId: "instance-1", missionDeleted: false, ...over });
      const contents = [
        approved({ _id: "s-1" }),
        approved({ _id: "s-2", production }),
        approved({ _id: "s-3", production, missionDeleted: true }),
        approved({ _id: "s-4", startError: { message: "no active Agent offers it", fix: "agent" } }),
        approved({ _id: "s-5", status: "cancelled" }),
      ];
      beforeEach(() => {
        startMock.mockReset().mockResolvedValue({ ok: true, missionId: "m-2" });
      });
      const open = async () => {
        await render({ draft: null, history: [row], detail: contents });
        await openRow();
      };

      it("is offered on an approved content without a Mission, and links the Mission otherwise", async () => {
        await open();
        const offered: boolean[] = [];
        for (const id of ["s-1", "s-2", "s-3", "s-4", "s-5"]) {
          await openContent(id);
          offered.push(Boolean(startButton(id)));
        }
        expect(offered).toEqual([true, false, true, true, false]);
        await openContent("s-2");
        expect(card("s-2").querySelector("a[href='/projects/instance-1/missions/m-1']")?.textContent).toContain("Open Mission");
        await openContent("s-3");
        expect(card("s-3").textContent).toContain("Mission deleted");
        await openContent("s-1");
        await click(startButton("s-1")!);
        expect(startMock).toHaveBeenCalledWith({ contentId: "s-1" });
      });

      it("shows why the last start was refused, with a link to where it is fixed", async () => {
        await open();
        await openContent("s-4");
        const alert = card("s-4").querySelector("[role='alert']")!;
        expect(alert.textContent).toContain("no active Agent offers it");
        expect(alert.querySelector("a")?.getAttribute("href")).toBe("/projects/instance-1/agents");
      });

      it("says Missed once the publication date passed without a start", async () => {
        const past = Date.now() - 1000;
        const missed = [
          approved({ _id: "s-1", publicationAt: past }),
          approved({ _id: "s-2", publicationAt: past, production }),
          approved({ _id: "s-3", publicationAt: Date.now() + 60_000 }),
          approved({ _id: "s-5", publicationAt: past, status: "cancelled" }),
        ];
        await render({ draft: null, history: [row], detail: missed });
        await openRow();
        const flagged: boolean[] = [];
        for (const id of ["s-1", "s-2", "s-3", "s-5"]) {
          await openContent(id);
          flagged.push(Boolean(card(id).textContent?.includes("Missed")));
        }
        expect(flagged).toEqual([true, false, false, false]);
        await openContent("s-1");
        expect(startButton("s-1")).toBeTruthy();
      });

      it("shows the refusal of a content that cannot be started", async () => {
        startMock.mockRejectedValue(new Error("Production has already started: its Mission still exists."));
        await open();
        await openContent("s-1");
        await click(startButton("s-1")!);
        expect(card("s-1").querySelector("[role='alert']")?.textContent).toContain("already started");
      });
    });

    it("closes again on a second click", async () => {
      await render({ draft: null, history: [row], detail });
      await openRow();
      await openRow();
      expect(toggle().getAttribute("aria-expanded")).toBe("false");
      expect(text()).not.toContain("Kept one");
    });
  });

  describe("editing a draft", () => {
    const card = (id = "pc-1") => document.querySelector(`[data-detail='${id}']`)!;
    const button = (root: Element, name: string) => Array.from(root.querySelectorAll("button")).find((b) => b.textContent?.trim() === name) as HTMLButtonElement;
    async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      await act(async () => {
        Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    const field = <T extends Element>(name: string) => card().querySelector<T>(`[aria-label='${name}']`)!;
    const withTargets = () => makeDraft({ contents: [makeContent({ publishTargets: [{ target: "social:example", uncertain: false }, { target: "blog:example", uncertain: false }] })] });
    const edit = async () => click((await menuItem(await openContent("pc-1"), "Edit"))!);

    it("opens a form from the actions menu, prefilled with the current values, and sends only what changed", async () => {
      await render({ draft: withTargets() });
      await edit();
      expect(field<HTMLInputElement>("Title").value).toBe("Reaction to article 1");
      expect(field<HTMLTextAreaElement>("Brief").value).toBe("Film a silent close-up reaction.");
      expect(field<HTMLInputElement>("Day of the cycle")).toMatchObject({ value: "2", min: "1", max: "7" });
      await type(field<HTMLInputElement>("Title"), "New title");
      await type(field<HTMLInputElement>("Day of the cycle"), "4");
      await click(button(card(), "Save"));
      expect(mutations.update).toHaveBeenCalledWith({ contentId: "pc-1", title: "New title", cycleDay: 4 });
      expect(card().querySelector("[aria-label='Title']")).toBeNull();
    });

    it("changes the Recipe to another of the same Mission type", async () => {
      await render({ draft: withTargets() });
      await edit();
      const select = card().querySelector("select") as HTMLSelectElement;
      expect(Array.from(select.options).map((o) => o.textContent)).toEqual(["Reel recipe", "Other recipe"]);
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "rec-2");
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await click(button(card(), "Save"));
      expect(mutations.update).toHaveBeenCalledWith({ contentId: "pc-1", recipeId: "rec-2" });
    });

    it("lets Publish targets be unchecked but offers no way to add one", async () => {
      await render({ draft: withTargets() });
      await edit();
      const boxes = Array.from(card().querySelectorAll("[role='checkbox']")) as HTMLElement[];
      expect(boxes).toHaveLength(2);
      await click(boxes[0]!);
      await click(button(card(), "Save"));
      expect(mutations.update).toHaveBeenCalledWith({ contentId: "pc-1", publishTargets: ["blog:example"] });
    });

    it("shows the refusal of the server and keeps the form open", async () => {
      mutations.update.mockRejectedValueOnce(new Error("The date is in the past."));
      await render({ draft: withTargets() });
      await edit();
      await type(field<HTMLInputElement>("Title"), "x");
      await click(button(card(), "Save"));
      expect(card().querySelector("[role='alert']")?.textContent).toContain("The date is in the past.");
      expect(card().querySelector("[aria-label='Title']")).not.toBeNull();
    });

    it("removes a proposal from the actions menu, and shows a removed one with only Close in its menu", async () => {
      await render({ draft: withTargets() });
      await click((await menuItem(await openContent("pc-1"), "Remove"))!);
      expect(mutations.remove).toHaveBeenCalledWith({ contentId: "pc-1" });
      await render({ draft: makeDraft({ contents: [makeContent({ status: "rejected" })] }) });
      await openContent("pc-1");
      expect(card().textContent).toContain("Removed");
      expect(await menuItem(card(), "Close")).toBeDefined();
      expect(Array.from(document.querySelectorAll("[role='menuitem']")).map((item) => item.textContent?.trim())).toEqual(["Close"]);
    });
  });

  describe("plan decision", () => {
    const button = (label: string) => Array.from(document.querySelectorAll("button")).find((b) => b.textContent === label) as HTMLButtonElement;
    const click = async (label: string) => {
      await act(async () => {
        button(label).click();
      });
    };

    beforeEach(() => {
      approveMock.mockReset();
      rejectMock.mockReset();
    });

    it("approves the plan by its id", async () => {
      approveMock.mockResolvedValue({ ok: true });
      await render({ draft: makeDraft() });
      await click("Approve plan");
      expect(approveMock).toHaveBeenCalledWith({ planId: "plan-1" });
      expect(document.querySelector("[role='alert']")).toBeNull();
    });

    it("shows the reason an approval is refused", async () => {
      approveMock.mockResolvedValue({ ok: false, reason: "past_date", message: "1 retained content is dated in the past (2030-03-03)." });
      await render({ draft: makeDraft() });
      await click("Approve plan");
      expect(document.querySelector("[role='alert']")?.textContent).toContain("dated in the past");
    });

    it("tells why a stale draft cannot be approved and offers to regenerate it, with confirmation", async () => {
      const reason = "The strategic configuration changed since this draft was planned: cycle duration 7 → 14 days. Regenerate the draft to plan with the current configuration before approving it.";
      regenerateMock.mockReset().mockResolvedValue({ cycleId: "cycle-2", number: 2 });
      await render({ draft: makeDraft({ stale: reason }) });
      expect(document.querySelector("[aria-label='Stale draft']")?.textContent).toContain(reason);
      expect(button("Approve plan").disabled).toBe(true);

      await click("Regenerate draft");
      expect(regenerateMock).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("Regenerate the draft of Cycle #2?");
      await click("Regenerate");
      expect(regenerateMock).toHaveBeenCalledWith({ planId: "plan-1" });
    });

    it("shows no stale message on a draft planned with the current configuration", async () => {
      await render({ draft: makeDraft() });
      expect(document.querySelector("[aria-label='Stale draft']")).toBeNull();
      expect(button("Approve plan").disabled).toBe(false);
    });

    const menuItem = async (label: string) => {
      await act(async () => {
        document.querySelector<HTMLElement>("[aria-label='Plan actions']")!.click();
      });
      await act(async () => {
        Array.from(document.querySelectorAll<HTMLElement>("[role='menuitem']")).find((item) => item.textContent?.trim() === label)!.click();
      });
    };
    const typeNote = async (value: string) => {
      const field = document.querySelector<HTMLTextAreaElement>("textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    it("rejects the plan by its id, from the plan actions menu, after a confirmation", async () => {
      rejectMock.mockResolvedValue({ ok: true });
      await render({ draft: makeDraft() });
      expect(button("Reject plan")).toBeUndefined();
      await menuItem("Reject plan");
      expect(rejectMock).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("Reject the plan of Cycle #2?");
      await click("Reject");
      expect(rejectMock).toHaveBeenCalledWith({ planId: "plan-1" });
    });

    it("passes the optional note given when rejecting, trimmed", async () => {
      rejectMock.mockResolvedValue({ ok: true });
      await render({ draft: makeDraft() });
      await menuItem("Reject plan");
      await typeNote("  Fewer videos.  ");
      await click("Reject");
      expect(rejectMock).toHaveBeenCalledWith({ planId: "plan-1", note: "Fewer videos." });
    });

    it("regenerates a draft that is not stale from the menu, with a note for the next planning", async () => {
      regenerateMock.mockReset().mockResolvedValue({ cycleId: "cycle-2", number: 2 });
      await render({ draft: makeDraft() });
      await menuItem("Regenerate draft");
      expect(regenerateMock).not.toHaveBeenCalled();
      await typeNote("More tutorials");
      await click("Regenerate");
      expect(regenerateMock).toHaveBeenCalledWith({ planId: "plan-1", note: "More tutorials" });
    });
  });
});
