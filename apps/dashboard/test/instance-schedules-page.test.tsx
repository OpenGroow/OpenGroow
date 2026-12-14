/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { manifestFixture, serveProjectManifests, useQueryWithTemplates } from "./fixtures/manifests";
import { InstanceSchedulesContent } from "../src/components/instance-schedules-page";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const useQueryMock = vi.fn();
const useMutationMock = vi.fn();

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
}));

vi.mock("@convex/_generated/api", () => ({
  api: {
    project_templates: {
      listForProject: "project_templates.listForProject",
      getForProject: "project_templates.getForProject",
    },
    project_agents: { listByInstance: "project_agents.listByInstance" },
    production_recipes: { list: "production_recipes.list", listForMissionType: "production_recipes.listForMissionType" },
    schedules: {
      setRecipe: "schedules.setRecipe",
      listByInstance: "schedules.listByInstance",
      create: "schedules.create",
      pause: "schedules.pause",
      resume: "schedules.resume",
      remove: "schedules.remove",
      updatePayload: "schedules.updatePayload",
      updateFrequency: "schedules.updateFrequency",
      setAutoPublish: "schedules.setAutoPublish",
      runNow: "schedules.runNow",
    },
  },
}));

describe("InstanceSchedulesContent", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useQueryMock.mockReset();
    useMutationMock.mockReset();
    useMutationMock.mockReturnValue(vi.fn());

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
  });

  const seoManifest = manifestFixture("seo");
  const socialEngagementManifest = manifestFixture("engagement");
  const allManifests = [seoManifest, socialEngagementManifest];

  async function render(manifests = allManifests) {
    serveProjectManifests(manifests);
    await act(async () => {
      root.render(<InstanceSchedulesContent instanceId="instance-1" />);
    });
    // The Create Schedule form lives in a modal opened from the page header.
    const openButton = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Create Schedule",
    );
    await act(async () => {
      openButton?.click();
    });
  }

  function makeSchedule(overrides: Record<string, unknown> = {}) {
    return {
      _id: "schedule-1",
      ownerId: "owner-1",
      instanceId: "instance-1",
      templateId: "@opengroow/seo",
      type: "create_article",
      payload: {},
      unit: "daily",
      hour: 9,
      minute: 0,
      timezone: "Europe/Paris",
      status: "active",
      nextRunAt: Date.UTC(2026, 5, 5, 7, 0, 0),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      ...overrides,
    };
  }

  it("says Schedules run outside Strategic Cycles", async () => {
    await render([]);
    expect(document.body.textContent).toContain("outside Strategic Cycles");
  });

  it("lists a schedule with its type and readable daily cadence", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [makeSchedule()];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });

    await render();

    // Schedules are grouped in a family titled with the Mission type's label.
    expect(document.querySelector('[data-family="create_article"]')?.textContent).toContain("Create article");
    expect(document.body.textContent).toContain("Daily · 09:00");
  });

  it("renders the create form (with hour/minute) when an active agent exists", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [];
      if (key === "project_agents.listByInstance")
        return [{ templateId: "@opengroow/seo", openclawAgentName: "seo", status: "active" }];
      return undefined;
    });

    await render();

    const hourInput = document.querySelector('input[name="hour"]');
    const minuteInput = document.querySelector('input[name="minute"]');
    expect(hourInput).toBeTruthy();
    expect(minuteInput).toBeTruthy();
  });

  it("does not offer a Mission type the Agent hides in the schedule form (ADR-053)", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [];
      if (key === "project_agents.listByInstance")
        return [
          {
            templateId: "@opengroow/video-demo",
            openclawAgentName: "video-demo",
            status: "active",
            hiddenMissionTypes: ["create_chat_mock_video"],
          },
        ];
      return undefined;
    });

    await render([...allManifests, manifestFixture("video-demo")]);

    const options = Array.from(document.querySelectorAll("option")).map((o) => (o as HTMLOptionElement).value);
    expect(options).toContain("create_letter_video");
    expect(options).not.toContain("create_chat_mock_video");
  });

  it("renders the schedule types of a Template served by the Project as a select", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [];
      if (key === "project_agents.listByInstance")
        return [
          {
            templateId: "@opengroow/engagement",
            openclawAgentName: "engagement",
            status: "active",
          },
        ];
      return undefined;
    });

    await render();

    const selects = Array.from(document.querySelectorAll("select"));
    const typeSelect = selects.find((select) =>
      Array.from(select.options).some((option) => option.value === "engage"),
    );
    expect(typeSelect).toBeTruthy();
    expect(typeSelect?.value).toBe("engage");
    expect(typeSelect?.textContent).toContain("Engage");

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
    // The engage default payload pre-selects "a".
    expect(variantSelect?.value).toBe("a");
  });

  it("shows the autoPublish toggle for a template/type that supports the full review flow", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [];
      if (key === "project_agents.listByInstance")
        return [{ templateId: "@opengroow/seo", openclawAgentName: "seo", status: "active" }];
      return undefined;
    });

    await render();

    expect(document.body.textContent).toContain("Auto-publish");
  });

  it("hides the autoPublish toggle for a template/type with no review contract", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [];
      if (key === "project_agents.listByInstance")
        return [
          {
            templateId: "@opengroow/engagement",
            openclawAgentName: "engagement",
            status: "active",
          },
        ];
      return undefined;
    });

    await render();

    expect(document.body.textContent).not.toContain("Auto-publish");
  });

  it("submits autoPublish:true when the toggle is checked before creating a schedule", async () => {
    const createSchedule = vi.fn();
    useMutationMock.mockReturnValue(createSchedule);
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [];
      if (key === "project_agents.listByInstance")
        return [{ templateId: "@opengroow/seo", openclawAgentName: "seo", status: "active" }];
      return undefined;
    });

    await render();

    const checkbox = document.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox).toBeTruthy();
    await act(async () => {
      checkbox.click();
    });

    const form = document.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(createSchedule).toHaveBeenCalledWith(
      expect.objectContaining({ autoPublish: true }),
    );
  });

  it("offers an optional Brief limited to 4000 characters and sends it with the Schedule", async () => {
    const createSchedule = vi.fn();
    useMutationMock.mockReturnValue(createSchedule);
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [];
      if (key === "project_agents.listByInstance")
        return [{ templateId: "@opengroow/seo", openclawAgentName: "seo", status: "active" }];
      return undefined;
    });
    await render();
    const field = document.querySelector('textarea[aria-label="Brief"]') as HTMLTextAreaElement;
    expect(field.maxLength).toBe(4000);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, "Focus on spring");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const form = document.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(createSchedule).toHaveBeenCalledWith(expect.objectContaining({ brief: "Focus on spring" }));
  });

  it("does not submit autoPublish when the toggle is left unchecked", async () => {
    const createSchedule = vi.fn();
    useMutationMock.mockReturnValue(createSchedule);
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [];
      if (key === "project_agents.listByInstance")
        return [{ templateId: "@opengroow/seo", openclawAgentName: "seo", status: "active" }];
      return undefined;
    });

    await render();

    const form = document.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(createSchedule).toHaveBeenCalledWith(
      expect.not.objectContaining({ autoPublish: expect.anything() }),
    );
  });

  it("shows only the extra options in the raw JSON, and keeps the fields when they are cleared", async () => {
    const createSchedule = vi.fn();
    useMutationMock.mockReturnValue(createSchedule);
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [];
      if (key === "project_agents.listByInstance")
        return [
          {
            templateId: "@opengroow/engagement",
            openclawAgentName: "engagement",
            status: "active",
          },
        ];
      return undefined;
    });

    await render();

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

    expect(createSchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        instanceId: "instance-1",
        templateId: "@opengroow/engagement",
        type: "engage",
        payload: { variant: "a" },
      }),
    );
  });

  it("shows an empty state when there are no schedules", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });

    await render();

    expect(document.body.textContent).toContain("No schedules yet");
  });

  it("renders a readable weekly cadence in the list", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance")
        return [makeSchedule({ unit: "weekly", dayOfWeek: 1 })];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });

    await render();

    expect(document.body.textContent).toContain("Weekly · Monday 09:00");
  });

  it("renders a readable monthly cadence in the list", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance")
        return [makeSchedule({ unit: "monthly", dayOfMonth: 15 })];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });

    await render();

    expect(document.body.textContent).toContain("Monthly · Day 15 09:00");
  });

  function setSelectValue(el: HTMLSelectElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLSelectElement.prototype,
      "value",
    )!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  it("reveals a day-of-week control when the weekly unit is selected", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [];
      if (key === "project_agents.listByInstance")
        return [{ templateId: "@opengroow/seo", openclawAgentName: "seo", status: "active" }];
      return undefined;
    });

    await render();
    expect(document.querySelector('select[name="dayOfWeek"]')).toBeFalsy();

    const unit = document.querySelector('select[name="unit"]') as HTMLSelectElement;
    expect(unit).toBeTruthy();
    await act(async () => {
      setSelectValue(unit, "weekly");
    });

    expect(document.querySelector('select[name="dayOfWeek"]')).toBeTruthy();
    expect(document.querySelector('input[name="dayOfMonth"]')).toBeFalsy();
  });

  it("shows a Pause button (not Resume) for an active schedule", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [makeSchedule({ status: "active" })];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });

    await render();

    expect(document.querySelector('button[data-action="pause"]')).toBeTruthy();
    expect(document.querySelector('button[data-action="resume"]')).toBeFalsy();
    expect(document.querySelector('button[data-action="more"]')).toBeTruthy();
  });

  it("Run now creates a Mission from the Schedule's type and payload, without waiting for its slot", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [makeSchedule({ type: "report", payload: { a: 1 } })];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });
    const runNow = vi.fn().mockResolvedValue(undefined);
    useMutationMock.mockImplementation((ref: string) => (ref === "schedules.runNow" ? runNow : vi.fn()));

    await render();
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[data-action="run-now"]')!.click();
    });

    // Only the Schedule is sent: the server reads its type, payload and recipe.
    expect(runNow).toHaveBeenCalledWith({ scheduleId: "schedule-1" });
  });

  it("Run now shows why the Mission was refused and is enabled again afterwards", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [makeSchedule({ type: "report" })];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });
    const runNow = vi.fn().mockRejectedValue(new Error("projectAgent for @opengroow/seo is not active"));
    useMutationMock.mockImplementation((ref: string) => (ref === "schedules.runNow" ? runNow : vi.fn()));

    await render();
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[data-action="run-now"]')!.click();
    });

    expect(document.querySelector('[data-testid="run-now-error"]')?.textContent).toContain("is not active");
    expect(document.querySelector<HTMLButtonElement>('button[data-action="run-now"]')!.disabled).toBe(false);
  });

  it("shows a Resume button (not Pause) for a paused schedule", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [makeSchedule({ status: "paused" })];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });

    await render();

    expect(document.querySelector('button[data-action="resume"]')).toBeTruthy();
    expect(document.querySelector('button[data-action="pause"]')).toBeFalsy();
    expect(document.querySelector('button[data-action="more"]')).toBeTruthy();
  });

  it("says an outdated Template must be updated to resume, and offers no Run now for its Schedule", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [makeSchedule()];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });

    await render([{ ...seoManifest, schemaVersion: 1 }, socialEngagementManifest]);

    expect(document.body.textContent).toContain("Template outdated, update to resume");
    const runNow = document.querySelector('button[data-action="run-now"]') as HTMLButtonElement;
    expect(runNow.disabled).toBe(true);
    expect(document.querySelector('[data-testid="run-now-blocked"]')?.textContent).toMatch(/outdated.*update/i);
    // Pausing and resuming stay available: the Schedule keeps its own status.
    expect(document.querySelector('button[data-action="pause"]')).toBeTruthy();
  });

  it("shows no outdated label for a Schedule of a current Template", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [makeSchedule()];
      if (key === "project_agents.listByInstance") return [];
      return undefined;
    });

    await render();

    expect(document.body.textContent).not.toContain("Template outdated");
    expect((document.querySelector('button[data-action="run-now"]') as HTMLButtonElement).disabled).toBe(false);
  });

  describe("Production Recipe (ADR-091)", () => {
    const creative = (manifest: typeof seoManifest) => ({
      ...manifest,
      missionTypes: manifest.missionTypes!.map((t) => ({ ...t, kind: "creative" as const })),
    });
    const RECIPES = [
      { _id: "recipe-punchy", name: "Punchy", origin: "bundled", latestVersion: 1 },
      { _id: "recipe-freeform", name: "Freeform", origin: "bundled", latestVersion: 1 },
    ];
    const serve = (schedules: unknown[], offered = RECIPES) =>
      useQueryMock.mockImplementation((key: string, args: unknown) => {
        if (key === "schedules.listByInstance") return schedules;
        if (key === "project_agents.listByInstance") return [{ templateId: "@opengroow/seo", openclawAgentName: "seo", status: "active" }];
        if (key === "production_recipes.list") return RECIPES;
        if (key === "production_recipes.listForMissionType") return args === "skip" ? undefined : offered;
        return undefined;
      });

    it("shows the recipe of a Schedule and runs it now without sending a recipe", async () => {
      serve([makeSchedule({ recipeId: "recipe-punchy" })]);
      const runNow = vi.fn().mockResolvedValue(undefined);
      useMutationMock.mockImplementation((ref: string) => (ref === "schedules.runNow" ? runNow : vi.fn()));
      await render([creative(seoManifest), socialEngagementManifest]);
      expect(document.querySelector('[data-testid="schedule-recipe-name"]')?.textContent).toContain("Punchy");
      await act(async () => {
        document.querySelector<HTMLButtonElement>('button[data-action="run-now"]')!.click();
      });
      expect(runNow).toHaveBeenCalledWith({ scheduleId: "schedule-1" });
    });

    it("preselects nothing, cannot be submitted until one is chosen, then creates the Schedule with it", async () => {
      serve([]);
      const createSchedule = vi.fn().mockResolvedValue({});
      useMutationMock.mockImplementation((ref: string) => (ref === "schedules.create" ? createSchedule : vi.fn()));
      await render([creative(seoManifest), socialEngagementManifest]);

      const select = document.querySelector<HTMLSelectElement>('[data-testid="schedule-recipe"]')!;
      expect(select.value).toBe("");
      expect(select.options[0]!.disabled).toBe(true);
      await act(async () => {
        document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(createSchedule).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("needs a Production Recipe");
      expect(Array.from(select.options).map((o) => o.value)).toEqual(["", "recipe-punchy", "recipe-freeform"]);
      await act(async () => {
        select.value = "recipe-freeform";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await act(async () => {
        document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(createSchedule).toHaveBeenCalledWith(expect.objectContaining({ recipeId: "recipe-freeform" }));
    });

    it("shows the unavailable label for a historical pause reason", async () => {
      serve([makeSchedule({ status: "paused", pausedReason: "recipe_withdrawn" })]);
      await render([creative(seoManifest), socialEngagementManifest]);
      expect(document.body.textContent).toContain("Paused: recipe unavailable");
      expect(document.body.textContent).not.toContain("recipe_withdrawn");
    });

    it("shows the pause reason, blocks Resume and Run now, and sets a recipe from the picker", async () => {
      serve([makeSchedule({ status: "paused", pausedReason: "recipe unavailable" })]);
      const setRecipe = vi.fn().mockResolvedValue(null);
      useMutationMock.mockImplementation((ref: string) => (ref === "schedules.setRecipe" ? setRecipe : vi.fn()));
      await render([creative(seoManifest), socialEngagementManifest]);
      expect(document.body.textContent).toContain("recipe unavailable");
      expect(document.querySelector<HTMLButtonElement>('button[data-action="resume"]')!.disabled).toBe(true);
      expect(document.querySelector<HTMLButtonElement>('button[data-action="run-now"]')!.disabled).toBe(true);
      const picker = document.querySelector<HTMLSelectElement>('[data-testid="schedule-recipe-picker"]')!;
      await act(async () => {
        picker.value = "recipe-freeform";
        picker.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(setRecipe).toHaveBeenCalledWith({ scheduleId: "schedule-1", recipeId: "recipe-freeform" });
    });

    it("shows why a recipe is incompatible and lets the user resume the Schedule", async () => {
      serve([makeSchedule({ status: "paused", pausedReason: "recipe incompatible", pausedDetail: "/duration: is above the maximum" })]);
      const resume = vi.fn().mockResolvedValue(null);
      useMutationMock.mockImplementation((ref: string) => (ref === "schedules.resume" ? resume : vi.fn()));
      await render([creative(seoManifest), socialEngagementManifest]);
      expect(document.body.textContent).toContain("Paused: recipe incompatible");
      expect(document.body.textContent).toContain("/duration: is above the maximum");
      expect(document.querySelector<HTMLButtonElement>('button[data-action="run-now"]')!.disabled).toBe(false);
      await act(async () => document.querySelector<HTMLButtonElement>('button[data-action="resume"]')!.click());
      expect(resume).toHaveBeenCalledWith({ scheduleId: "schedule-1" });
    });
  });

  it("reveals a day-of-month control when the monthly unit is selected", async () => {
    useQueryMock.mockImplementation((key: string) => {
      if (key === "schedules.listByInstance") return [];
      if (key === "project_agents.listByInstance")
        return [{ templateId: "@opengroow/seo", openclawAgentName: "seo", status: "active" }];
      return undefined;
    });

    await render();

    const unit = document.querySelector('select[name="unit"]') as HTMLSelectElement;
    await act(async () => {
      setSelectValue(unit, "monthly");
    });

    expect(document.querySelector('input[name="dayOfMonth"]')).toBeTruthy();
    expect(document.querySelector('select[name="dayOfWeek"]')).toBeFalsy();
  });
});
