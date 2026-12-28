/** @vitest-environment jsdom */

import { ConvexError } from "convex/values";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { manifestFixture, serveProjectManifests, useQueryWithTemplates } from "./fixtures/manifests";
import { InstanceMissionsContent } from "../src/components/instance-missions-page";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no PointerEvent, which the radio cards dispatch on click.
window.PointerEvent ??= window.MouseEvent as typeof PointerEvent;

const useQueryMock = vi.fn();
const useMutationMock = vi.fn();
const usePaginatedQueryMock = vi.fn();
let searchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useSearchParams: () => searchParams,
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryWithTemplates(useQueryMock)(...args),
  useMutation: (...args: unknown[]) => useMutationMock(...args),
  usePaginatedQuery: (...args: unknown[]) => usePaginatedQueryMock(...args),
}));

// A Project with a Provider: the no-provider notice stays out of these tests.
vi.mock("@/src/hooks/use-authenticated-instances", () => ({
  useAuthenticatedInstances: () => [{ openclawId: "instance-1", jobId: "job-1", providers: [{ provider: "openai" }] }],
}));
vi.mock("@convex/_generated/api", () => ({
  api: {
    project_templates: {
      listForProject: "project_templates.listForProject",
      getForProject: "project_templates.getForProject",
    },
    project_agents: {
      listByInstance: "project_agents.listByInstance",
    },
    missions: {
      listActiveByInstance: "missions.listActiveByInstance",
      listDoneByInstance: "missions.listDoneByInstance",
      create: "missions.create",
      deleteMission: "missions.deleteMission",
      skipMission: "missions.skipMission",
    },
    template_images: {
      agentImages: "template_images.agentImages",
    },
    production_recipes: {
      listForMissionType: "production_recipes.listForMissionType",
      get: "production_recipes.get",
    },
  },
}));

describe("InstanceMissionsContent — mission list", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useQueryMock.mockReset();
    useMutationMock.mockReset();
    useMutationMock.mockReturnValue(vi.fn());
    usePaginatedQueryMock.mockReset();
    usePaginatedQueryMock.mockReturnValue({ results: [], status: "Exhausted", loadMore: vi.fn() });

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    document.body.innerHTML = "";
    searchParams = new URLSearchParams();
  });

  it("opens Create Mission at once when the URL asks for it", async () => {
    searchParams = new URLSearchParams("create=1");
    useQueryMock.mockImplementation((key: string) => (key === "project_agents.listByInstance" ? [] : undefined));
    serveProjectManifests(allManifests);
    await act(async () => {
      root.render(<InstanceMissionsContent instanceId="instance-1" />);
    });

    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Create Mission");
  });

  it("keeps Create Mission closed without the URL parameter", async () => {
    useQueryMock.mockImplementation((key: string) => (key === "project_agents.listByInstance" ? [] : undefined));
    serveProjectManifests(allManifests);
    await act(async () => {
      root.render(<InstanceMissionsContent instanceId="instance-1" />);
    });

    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  const seoManifest = manifestFixture("seo");
  const videoManifest = manifestFixture("video-demo");
  const allManifests = [seoManifest, videoManifest];

  async function render(manifests = allManifests) {
    serveProjectManifests(manifests);
    await act(async () => {
      root.render(<InstanceMissionsContent instanceId="instance-1" />);
    });
    // The Create Mission form lives in a modal opened from the page header.
    const openButton = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Create Mission",
    );
    await act(async () => {
      openButton?.click();
    });
  }

  const press = async (selector: string) => {
    await act(async () => document.querySelector<HTMLElement>(selector)?.click());
  };
  /** Step 1 preselects nothing: the Agent is chosen first. */
  const chooseAgent = (templateId: string) => press(`[data-testid="agent-card-${templateId}"]`);
  const continueButton = () => document.querySelector<HTMLButtonElement>('[data-testid="create-mission-continue"]')!;
  const toBrief = () => press('[data-testid="create-mission-continue"]');

  function makeMission(overrides: Partial<{
    status: string;
    /** Pass false to omit external.id (simulates unmigrated legacy shape) */
    withExternalId: boolean;
  }> = {}) {
    const { status = "to_validate", withExternalId = true } = overrides;
    return {
      _id: "mission-1",
      type: "create_article",
      status,
      templateId: "@opengroow/seo",
      updatedAt: Date.now(),
      createdAt: Date.now(),
      lastResult: {
        status: "needs_human_review",
        summary: "Article ready",
        reviewQuestions: [],
        artifact: withExternalId
          ? {
              kind: "markdown",
              external: { service: "article-mcp", id: "art-123" },
              metadata: { keyword: "SEO tips" },
            }
          : { metadata: { keyword: "SEO tips" } },
      },
    };
  }

  it("deletes the selected missions in one go, and keeps selected the ones the server refused", async () => {
    const deleteMission = vi.fn(async ({ missionId }: { missionId: string }) => {
      if (missionId === "m-c") throw new ConvexError("This Mission belongs to Strategic Cycle #4: its history is kept, so it cannot be deleted.");
    });
    useMutationMock.mockReturnValue(deleteMission);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const alert = vi.spyOn(window, "alert").mockImplementation(() => undefined);
    const mission = (id: string) => ({ ...makeMission({ status: "todo" }), _id: id });
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [mission("m-a"), mission("m-b"), mission("m-c")];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });
    await render();
    const press = async (label: string) => {
      const button = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(label));
      await act(async () => button?.click());
    };
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]')?.click();
    });
    await press("Select");
    // In selection mode a click on a card toggles it.
    for (const id of ["m-a", "m-c"]) {
      await act(async () => document.querySelector<HTMLAnchorElement>(`a[href$="/missions/${id}"]`)?.click());
    }
    await press("Delete");
    expect(deleteMission).toHaveBeenCalledTimes(2);
    expect(alert).toHaveBeenCalledWith(expect.stringContaining("1 of 2"));
    expect(alert).toHaveBeenCalledWith(expect.stringContaining("This Mission belongs to Strategic Cycle #4: its history is kept, so it cannot be deleted."));
    expect(document.body.textContent).toContain("1 selected");
  });

  it("skips the selected missions that can be skipped, and keeps the others selected", async () => {
    const skipMission = vi.fn(async () => undefined);
    useMutationMock.mockImplementation((key: string) => (key === "missions.skipMission" ? skipMission : vi.fn()));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const mission = (id: string, status: string) => ({ ...makeMission({ status }), _id: id });
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [mission("m-a", "todo"), mission("m-b", "done"), mission("m-c", "failed")];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });
    await render();
    const press = async (label: string) => {
      const button = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(label));
      await act(async () => button?.click());
    };
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]')?.click();
    });
    await press("Select");
    for (const id of ["m-a", "m-b", "m-c"]) {
      await act(async () => document.querySelector<HTMLAnchorElement>(`a[href$="/missions/${id}"]`)?.click());
    }
    await press("Skip (2)");
    expect(confirm).toHaveBeenCalledWith("Skip 2 missions? 1 other selected mission cannot be skipped.");
    expect(skipMission.mock.calls).toEqual([[{ missionId: "m-a" }], [{ missionId: "m-c" }]]);
    expect(document.body.textContent).toContain("1 selected");
  });

  it("explains why Create Mission is unavailable for an outdated Template and blocks the submit", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "project_agents.listByInstance") return [{ templateId: "@opengroow/seo", openclawAgentName: "seo", status: "active" }];
      return undefined;
    });

    await render([{ ...seoManifest, schemaVersion: 1 }, videoManifest]);

    await chooseAgent("@opengroow/seo");
    expect(document.querySelector('[data-testid="outdated-template-notice"]')?.textContent).toMatch(/outdated.*update/i);
    expect(continueButton().disabled).toBe(true);
  });

  it("shows no outdated notice in Create Mission for a current Template", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "project_agents.listByInstance") return [{ templateId: "@opengroow/seo", openclawAgentName: "seo", status: "active" }];
      return undefined;
    });

    await render();

    expect(continueButton().disabled).toBe(true);
    await chooseAgent("@opengroow/seo");
    expect(document.querySelector('[data-testid="outdated-template-notice"]')).toBeNull();
    expect(continueButton().disabled).toBe(false);
  });

  it("titles the page Missions and never says 'Instance'", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });

    await render();

    expect(document.querySelector("h1")?.textContent).toBe("Missions");
    expect(document.body.textContent).not.toContain("Instance");
  });

  it("shows Kanban board with 5 columns when nothing is blocked", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });

    await render();

    const cols = document.body.querySelectorAll("[data-column]");
    expect(cols.length).toBe(5);
  });

  it("places to_validate mission in 'To validate' column", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [makeMission()];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });

    await render();

    const col = document.body.querySelector("[data-column='to_validate']");
    expect(col?.textContent).toContain("Create Article");
  });

  it("opens the mission page, not a /review page, from a to_validate card (the review is on the page)", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [makeMission()];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });

    await render();

    const links = Array.from(document.querySelectorAll("a"));
    expect(links.some((a) => a.href.includes("/review"))).toBe(false);
    expect(links.find((a) => a.href.endsWith("/missions/mission-1"))).toBeTruthy();
  });

  it("does not show review link for to_validate missions without external.id (unmigrated legacy shape)", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [makeMission({ withExternalId: false })];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });

    await render();

    const links = Array.from(document.querySelectorAll("a"));
    const reviewLink = links.find((a) => a.href.includes("/review"));
    expect(reviewLink).toBeFalsy();
  });

  it("places approved mission in 'To publish' column", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [makeMission({ status: "approved" })];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });

    await render();

    const col = document.body.querySelector("[data-column='approved']");
    expect(col?.textContent).toContain("Create Article");
  });

  it("opens the mission page, not a /review page, from an approved card (publishing is on the page)", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [makeMission({ status: "approved" })];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });

    await render();

    const links = Array.from(document.querySelectorAll("a"));
    expect(links.some((a) => a.href.includes("/review"))).toBe(false);
    expect(links.find((a) => a.href.endsWith("/missions/mission-1"))).toBeTruthy();
  });

  it("does not show review link for done missions even with artifact.external.id", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });
    usePaginatedQueryMock.mockReturnValue({
      results: [makeMission({ status: "done" })],
      status: "Exhausted",
      loadMore: vi.fn(),
    });

    await render();

    const links = Array.from(document.querySelectorAll("a"));
    const reviewLink = links.find((a) => a.href.includes("/review"));
    expect(reviewLink).toBeFalsy();
  });

  it("shows each Agent as a card named after its Template, not the OpenClaw agent id, with none chosen", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [
        { templateId: "@opengroow/seo", status: "active", openclawAgentName: "opengroow--seo" },
      ];
      return undefined;
    });

    await render();

    const card = document.querySelector('[data-testid="agent-card-@opengroow/seo"]')!;
    expect(card.textContent).toContain(seoManifest.name);
    expect(card.textContent).not.toContain("opengroow--seo");
    expect(card.getAttribute("aria-checked")).toBe("false");
  });

  it("offers no Agent whose Template declares no Mission type", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [
        { templateId: "@opengroow/seo", status: "active", openclawAgentName: "seo" },
        { templateId: "@opengroow/recipe", status: "active", openclawAgentName: "recipe" },
      ];
      return undefined;
    });

    await render([seoManifest, { ...seoManifest, id: "@opengroow/recipe", name: "Recipe Agent", missionTypes: undefined }]);

    expect(document.querySelectorAll('[data-testid^="agent-card-"]')).toHaveLength(1);
    expect(document.querySelector('[role="dialog"]')!.textContent).not.toContain("Recipe Agent");
  });

  it("shows only the chosen Agent, and brings the list back when it is clicked", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [
        { templateId: "@opengroow/seo", status: "active", openclawAgentName: "seo" },
        { templateId: "@opengroow/video-demo", status: "active", openclawAgentName: "video-demo" },
      ];
      return undefined;
    });
    const cards = () => document.querySelectorAll('[data-testid^="agent-card-"]');

    await render();
    await chooseAgent("@opengroow/seo");
    expect(cards()).toHaveLength(0);
    expect(document.querySelector('[data-testid="create-mission-chosen-agent"]')!.textContent).toContain(seoManifest.name);

    await press('[data-testid="create-mission-chosen-agent"]');
    expect(cards()).toHaveLength(2);
    expect(continueButton().disabled).toBe(true);
  });

  it("starts over when it is closed and opened again", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [{ templateId: "@opengroow/seo", status: "active", openclawAgentName: "seo" }];
      return undefined;
    });

    await render();
    await chooseAgent("@opengroow/seo");
    await toBrief();
    await press('[role="dialog"] button[aria-label="Close"]');
    await act(async () => {
      [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Create Mission")?.click();
    });

    expect(document.querySelector('[data-testid="agent-card-@opengroow/seo"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="create-mission-chosen-agent"]')).toBeNull();
    expect(continueButton().disabled).toBe(true);
  });

  it("shows an optional Name field in the Create Mission form (auto-derived when blank)", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [
        { templateId: "@opengroow/seo", status: "active", openclawAgentName: "seo" },
      ];
      return undefined;
    });

    await render();
    await chooseAgent("@opengroow/seo");
    await toBrief();

    const nameInput = document.body.querySelector("input[name='name'], input[placeholder*='Name'], input[placeholder*='name']") as HTMLInputElement | null;
    const labels = Array.from(document.querySelectorAll("label, span"));
    const hasNameLabel = labels.some((el) => el.textContent?.toLowerCase().includes("name"));
    expect(hasNameLabel).toBeTruthy();
    // Name is now optional — leaving it blank derives a default from the type + number.
    if (nameInput) {
      expect(nameInput.required).toBe(false);
    }
  });

  it("renders the Mission types of a Template served by the Project as a select", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [
        { templateId: "@opengroow/engagement", status: "active", openclawAgentName: "engagement" },
      ];
      return undefined;
    });

    await render([...allManifests, manifestFixture("engagement")]);
    await chooseAgent("@opengroow/engagement");

    let selects = Array.from(document.querySelectorAll("select"));
    const typeSelect = selects.find((select) =>
      Array.from(select.options).some((option) => option.value === "engage"),
    );
    expect(typeSelect).toBeTruthy();
    expect(typeSelect?.value).toBe("engage");
    expect(typeSelect?.textContent).toContain("Engage");
    await toBrief();
    selects = Array.from(document.querySelectorAll("select"));

    // engage now declares a `fields` schema (issue #352: the variant is chosen
    // per Mission, not frozen on the Agent) — the payload editor renders the
    // generic select-driven form instead of a raw JSON textarea by default.
    expect(document.querySelector("textarea:not([aria-label=\"Brief\"])")).toBeFalsy();
    const variantSelect = selects.find((select) =>
      Array.from(select.options).some((option) => option.value === "b"),
    );
    expect(variantSelect).toBeTruthy();
    expect(
      Array.from(variantSelect!.options).map((o) => o.value).sort(),
    ).toEqual(["", "a", "b"]);
    expect(variantSelect?.value).toBe("a");
  });

  it("seeds the Mission type once the Project's manifests arrive after its Agents", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [
        { templateId: "@opengroow/engagement", status: "active", openclawAgentName: "engagement" },
      ];
      return undefined;
    });
    const engageSelect = () =>
      Array.from(document.querySelectorAll("select")).find((select) =>
        Array.from(select.options).some((option) => option.value === "engage"),
      );

    serveProjectManifests(undefined);
    await act(async () => {
      root.render(<InstanceMissionsContent instanceId="instance-1" />);
    });
    await act(async () => {
      Array.from(document.querySelectorAll("button"))
        .find((button) => button.textContent?.trim() === "Create Mission")
        ?.click();
    });
    expect(engageSelect()).toBeUndefined();
    // No free-text Type input while the manifests load: a submit would skip
    // payload-field validation and could pick a hidden type.
    expect(document.body.textContent).toContain("Loading agents…");
    expect(document.querySelector("form")).toBeNull();

    await render([manifestFixture("engagement")]);
    await chooseAgent("@opengroow/engagement");
    expect(engageSelect()?.value).toBe("engage");
  });

  it("shows only the extra options in the raw JSON, and keeps the fields when they are cleared", async () => {
    const createMission = vi.fn();
    useMutationMock.mockReturnValue(createMission);
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [
        { templateId: "@opengroow/engagement", status: "active", openclawAgentName: "engagement" },
      ];
      return undefined;
    });

    await render([...allManifests, manifestFixture("engagement")]);
    await chooseAgent("@opengroow/engagement");
    await toBrief();

    // engage declares `variant` as a field: the raw JSON holds only the extra
    // options (sessionDurationMs), and clearing it leaves the field intact.
    const rawModeToggle = Array.from(document.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Extra options",
    ) as HTMLButtonElement;
    expect(rawModeToggle).toBeTruthy();
    await act(async () => {
      rawModeToggle.click();
    });

    const textarea = document.querySelector("textarea:not([aria-label=\"Brief\"])") as HTMLTextAreaElement;
    expect(JSON.parse(textarea.value)).toEqual({ sessionDurationMs: 480000 });
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      if (nativeInputValueSetter) {
        nativeInputValueSetter.call(textarea, "");
      } else {
        textarea.value = "";
      }
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const form = document.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(createMission).toHaveBeenCalledWith({
      instanceId: "instance-1",
      templateId: "@opengroow/engagement",
      type: "engage",
      payload: { variant: "a" },
      name: "",
    });
  });

  it("submits create_letter_video with both default platforms and the default format in raw JSON", async () => {
    const createMission = vi.fn();
    useMutationMock.mockReturnValue(createMission);
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [
        { templateId: "@opengroow/video-demo", status: "active", openclawAgentName: "video-demo" },
      ];
      return undefined;
    });

    await render();
    await chooseAgent("@opengroow/video-demo");

    await toBrief();

    const form = document.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(createMission).toHaveBeenCalledWith({
      instanceId: "instance-1",
      templateId: "@opengroow/video-demo",
      type: "create_letter_video",
      payload: { platforms: ["tiktok", "instagram"], format: "hook-plus-letter" },
      name: "",
    });
  });

  it("does not offer a Mission type the Agent hides (ADR-053), and starts on the first visible one", async () => {
    const createMission = vi.fn();
    useMutationMock.mockReturnValue(createMission);
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [
        {
          templateId: "@opengroow/video-demo",
          status: "active",
          openclawAgentName: "video-demo",
          hiddenMissionTypes: ["create_letter_video"],
        },
      ];
      return undefined;
    });

    await render();
    await chooseAgent("@opengroow/video-demo");

    const options = Array.from(document.querySelectorAll("option")).map((o) => (o as HTMLOptionElement).value);
    expect(options).not.toContain("create_letter_video");
    expect(options).toContain("create_marketing_video");

    const typeSelect = Array.from(document.querySelectorAll("select")).find((s) =>
      Array.from(s.options).some((o) => o.value === "create_marketing_video"),
    ) as HTMLSelectElement;
    expect(typeSelect.value).toBe("create_marketing_video");
    expect(createMission).not.toHaveBeenCalled();
  });

  it("shows a no-visible-types state instead of a free-text Type input when the Agent hides every type", async () => {
    useMutationMock.mockReturnValue(vi.fn());
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [
        {
          templateId: "@opengroow/video-demo",
          status: "active",
          openclawAgentName: "video-demo",
          hiddenMissionTypes: ["create_letter_video", "create_marketing_video", "create_chat_mock_video"],
        },
      ];
      return undefined;
    });

    await render();
    await chooseAgent("@opengroow/video-demo");

    expect(document.body.textContent).toContain("Every Mission type of this agent is hidden");
    expect(document.querySelector("input[placeholder='e.g. seo.audit']")).toBeNull();
    expect(continueButton().disabled).toBe(true);
  });

  it("renders labeled inputs (not a raw JSON textarea) when the selected mission type declares fields (issue #300)", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [
        { templateId: "@opengroow/video-demo", status: "active", openclawAgentName: "video-demo" },
      ];
      return undefined;
    });

    await render();
    await chooseAgent("@opengroow/video-demo");

    // Select create_marketing_video, the type that declares a fields schema.
    const selects = Array.from(document.querySelectorAll("select"));
    const missionTypeSelect = selects.find((s) =>
      Array.from(s.options).some((o) => o.value === "create_marketing_video"),
    ) as HTMLSelectElement;
    const nativeSelectValueSetter = Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      nativeSelectValueSetter?.call(missionTypeSelect, "create_marketing_video");
      missionTypeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await toBrief();

    expect(document.querySelector("textarea:not([aria-label=\"Brief\"])")).toBeNull();
    const labels = Array.from(document.querySelectorAll("label")).map((l) => l.textContent);
    expect(labels.some((l) => l?.includes("Category"))).toBe(true);
    expect(labels.some((l) => l?.includes("Occasion"))).toBe(true);
    // Declared fields are Mission settings shown inline, not an optional payload.
    const buttons = Array.from(document.querySelectorAll("button")).map((b) => b.textContent);
    expect(buttons.some((t) => t?.includes("Payload (optional)"))).toBe(false);
  });

  it("blocks submission with an error when a required field is missing for create_marketing_video", async () => {
    const createMission = vi.fn();
    useMutationMock.mockReturnValue(createMission);
    useQueryMock.mockImplementation((key: string) => {
      if (key === "missions.listActiveByInstance") return [];
      if (key === "project_agents.listByInstance") return [
        { templateId: "@opengroow/video-demo", status: "active", openclawAgentName: "video-demo" },
      ];
      return undefined;
    });

    await render();
    await chooseAgent("@opengroow/video-demo");

    const selects = Array.from(document.querySelectorAll("select"));
    const missionTypeSelect = selects.find((s) =>
      Array.from(s.options).some((o) => o.value === "create_marketing_video"),
    ) as HTMLSelectElement;
    const nativeSelectValueSetter = Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      nativeSelectValueSetter?.call(missionTypeSelect, "create_marketing_video");
      missionTypeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await toBrief();

    const form = document.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(createMission).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("category");
  });

  describe("Mission Brief", () => {
    async function renderForm(createMission = vi.fn()) {
      useMutationMock.mockReturnValue(createMission);
      useQueryMock.mockImplementation((key: string) => {
        if (key === "missions.listActiveByInstance") return [];
        if (key === "project_agents.listByInstance") return [
          { templateId: "@opengroow/seo", status: "active", openclawAgentName: "seo" },
        ];
        return undefined;
      });
      await render([seoManifest]);
      await chooseAgent("@opengroow/seo");
      await toBrief();
      return createMission;
    }
    const briefField = () => document.querySelector('textarea[aria-label="Brief"]') as HTMLTextAreaElement | null;
    const setText = (el: HTMLTextAreaElement, value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const submit = async () => {
      const form = document.querySelector("form") as HTMLFormElement;
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
    };

    it("offers an optional Brief text area limited to 4000 characters and sends it", async () => {
      const createMission = await renderForm();
      expect(briefField()).not.toBeNull();
      expect(briefField()!.maxLength).toBe(4000);
      await setText(briefField()!, "Focus on spring");
      await submit();
      expect(createMission).toHaveBeenCalledWith(expect.objectContaining({ brief: "Focus on spring" }));
    });

    it("sends no brief when the field is left empty", async () => {
      const createMission = await renderForm();
      await submit();
      expect(createMission).toHaveBeenCalledWith(expect.not.objectContaining({ brief: expect.anything() }));
    });
  });

  describe("Production Recipe picker (ADR-091)", () => {
    const RECIPES = [
      { _id: "recipe-custom", name: "Calm reaction", description: "", latestVersion: 2, origin: "custom" },
      { _id: "recipe-default", name: "Freeform", description: "", latestVersion: 1, origin: "bundled" },
    ];
    // create_letter_video is creative, create_marketing_video operational.
    const kinded = {
      ...videoManifest,
      missionTypes: videoManifest.missionTypes?.map((t) => ({ ...t, kind: t.type === "create_letter_video" ? "creative" : "operational" })),
    } as typeof videoManifest;

    async function renderVideoForm(recipes: unknown) {
      const createMission = vi.fn();
      useMutationMock.mockReturnValue(createMission);
      useQueryMock.mockImplementation((key: string) => {
        if (key === "missions.listActiveByInstance") return [];
        if (key === "project_agents.listByInstance") return [
          { templateId: "@opengroow/video-demo", status: "active", openclawAgentName: "video-demo" },
        ];
        if (key === "production_recipes.listForMissionType") return recipes;
        return undefined;
      });
      await render([seoManifest, kinded]);
      await chooseAgent("@opengroow/video-demo");
      return createMission;
    }
    const recipeCard = (id: string) => document.querySelector(`[data-testid="recipe-card-${id}"]`);
    const recipeCards = () => [...document.querySelectorAll('[data-testid^="recipe-card-"]')];
    const chosen = () => recipeCards().filter((card) => card.getAttribute("aria-checked") === "true");
    const pick = (id: string) => press(`[data-testid="recipe-card-${id}"]`);
    const typeSelect = () =>
      Array.from(document.querySelectorAll("select")).find((x) =>
        Array.from(x.options).some((o) => o.value === "create_marketing_video"),
      ) as HTMLSelectElement;
    const setValue = (select: HTMLSelectElement, value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, value);
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    const submit = async () => {
      await toBrief();
      const form = document.querySelector("form") as HTMLFormElement;
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
    };

    it("preselects nothing, marks no Default, and goes no further until one is chosen", async () => {
      const createMission = await renderVideoForm(RECIPES);
      expect(recipeCards().map((card) => card.textContent)).toEqual(["Calm reaction", "Freeform"]);
      expect(chosen()).toHaveLength(0);
      expect(continueButton().disabled).toBe(true);
      await pick("recipe-custom");
      await submit();
      expect(createMission).toHaveBeenCalledWith(expect.objectContaining({ recipe: { recipeId: "recipe-custom" } }));
    });

    it("recalls the choice at step 2 and keeps what was typed when going back through Edit", async () => {
      await renderVideoForm(RECIPES);
      await pick("recipe-custom");
      await toBrief();
      const summary = () => document.querySelector('[data-testid="create-mission-summary"]')!;
      expect(summary().textContent).toContain("Calm reaction");
      const nameInput = () => document.querySelector<HTMLInputElement>("input[name='name']")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(nameInput(), "Spring");
        nameInput().dispatchEvent(new Event("input", { bubbles: true }));
      });
      const edit = [...summary().querySelectorAll("button")].find((b) => b.textContent?.trim() === "Edit")!;
      await act(async () => edit.click());
      expect(chosen()).toEqual([recipeCard("recipe-custom")]);
      await toBrief();
      expect(nameInput().value).toBe("Spring");
    });

    it("falls back to no choice when the Mission type changes and comes back", async () => {
      await renderVideoForm(RECIPES);
      await pick("recipe-custom");
      const first = typeSelect().value;
      await setValue(typeSelect(), "create_marketing_video");
      await setValue(typeSelect(), first);
      expect(chosen()).toHaveLength(0);
    });

    it("shows no recipe choice for an operational Mission type", async () => {
      const createMission = await renderVideoForm(RECIPES);
      await setValue(typeSelect(), "create_marketing_video");
      expect(recipeCards()).toHaveLength(0);
      expect(document.body.textContent).not.toContain("Production recipe");
      expect(createMission).not.toHaveBeenCalled();
    });

    it("explains and goes no further when a creative Mission type has no recipe", async () => {
      await renderVideoForm([]);
      expect(document.body.textContent).toContain("needs a Production Recipe");
      expect(continueButton().disabled).toBe(true);
    });
  });
});
