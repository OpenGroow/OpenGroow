/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WelcomePage } from "@/src/components/welcome/welcome-page";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const push = vi.fn();
const recordOnboarding = vi.fn(async (_args: { outcome: string }): Promise<null> => null);
let outcome: { outcome: "completed" | "skipped"; at: number } | null | undefined;
let instances: Array<{ jobId: string; openclawId?: string; updatedAt?: string }> | undefined;
let convexAuthenticated = true;
const onboardingQueryArgs: unknown[] = [];

vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: push }) }));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isLoading: !convexAuthenticated, isAuthenticated: convexAuthenticated }),
  useQuery: (name: string, args: unknown) => {
    if (name !== "user_preferences.onboarding") return undefined;
    onboardingQueryArgs.push(args);
    return args === "skip" ? undefined : outcome;
  },
  useMutation: (name: string) => (name === "user_preferences.recordOnboarding" ? recordOnboarding : vi.fn()),
}));
vi.mock("@convex/_generated/api", () => ({
  api: { user_preferences: { onboarding: "user_preferences.onboarding", recordOnboarding: "user_preferences.recordOnboarding" } },
}));
vi.mock("@/src/hooks/use-authenticated-instances", () => ({ useAuthenticatedInstances: () => instances }));

const PROJECTS = [
  { jobId: "job-old", openclawId: "project-old", updatedAt: "2026-11-01T10:00:00.000Z" },
  { jobId: "job-recent", openclawId: "project-recent", updatedAt: "2026-12-01T10:00:00.000Z" },
];

describe("Onboarding /welcome", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    push.mockReset();
    recordOnboarding.mockClear();
    outcome = null;
    instances = PROJECTS;
    convexAuthenticated = true;
    onboardingQueryArgs.length = 0;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function render(from?: string) {
    await act(async () => {
      root.render(<WelcomePage from={from} />);
    });
  }
  const text = () => document.body.textContent ?? "";
  const button = (label: string) =>
    Array.from(document.body.querySelectorAll<HTMLElement>("button")).find((b) => b.textContent?.trim() === label);
  const click = async (label: string) => {
    const element = button(label);
    if (!element) throw new Error(`No button "${label}"`);
    await act(async () => element.click());
  };

  it("opens on the Vision: the five pillars, GroowHub in Modular only, and the open-source block in new tabs", async () => {
    await render();
    expect(text()).toContain("Meet your AI marketing team.");
    for (const pillar of ["Modular", "Specialized", "Repeatable", "Adaptive", "Human-led"]) expect(text()).toContain(pillar);
    expect(text()).toContain("Open by design");
    const links = Array.from(document.body.querySelectorAll<HTMLAnchorElement>("a[target=_blank]"));
    expect(links.map((link) => link.href)).toEqual(["https://github.com/OpenGroow/groowhub", "https://github.com/OpenGroow/OpenGroow"]);
    expect(links.every((link) => link.rel.includes("noopener"))).toBe(true);
  });

  it("does not ask for the outcome before Convex holds the session, and lets nothing leave meanwhile", async () => {
    convexAuthenticated = false;
    await render();
    expect(onboardingQueryArgs.length).toBeGreaterThan(0);
    expect(onboardingQueryArgs.every((args) => args === "skip")).toBe(true);
    expect(button("Skip introduction")?.hasAttribute("disabled")).toBe(true);
  });

  it("walks the six phases in loop order and reaches any phase directly", async () => {
    await render();
    await click("Discover how it works");
    expect(text()).toContain("A continuous cycle to grow your brand.");
    expect(text()).toContain("Find what works before creating.");
    const phases = Array.from(document.body.querySelectorAll<HTMLElement>("[data-phase]"));
    expect(phases.map((phase) => phase.dataset.phase)).toEqual(["discover", "plan", "create", "publish", "measure", "learn"]);

    await act(async () => phases[4]!.click());
    expect(text()).toContain("Understand what actually performs.");
    expect(text()).toContain("Example data");
    expect(phases[4]!.getAttribute("aria-current")).toBe("step");

    await click("Continue");
    expect(text()).toContain("Make every cycle smarter.");
    expect(button("Continue")).toBeUndefined();
    await click("Back");
    expect(text()).toContain("Understand what actually performs.");
  });

  it("records completion and opens the most recent Project's Overview", async () => {
    await render();
    await click("Discover how it works");
    for (let step = 0; step < 5; step += 1) await click("Continue");
    await click("Open your project");
    expect(recordOnboarding).toHaveBeenCalledWith({ outcome: "completed" });
    expect(push).toHaveBeenCalledWith("/projects/project-recent/overview");
  });

  it("records a skip and opens Project creation when there is no Project", async () => {
    instances = [];
    await render();
    await click("Skip introduction");
    expect(recordOnboarding).toHaveBeenCalledWith({ outcome: "skipped" });
    expect(push).toHaveBeenCalledWith("/?create=1");
  });

  it("offers to skip the introduction from the Marketing Loop screen too", async () => {
    instances = [];
    await render();
    await click("Discover how it works");
    await click("Skip introduction");
    expect(recordOnboarding).toHaveBeenCalledWith({ outcome: "skipped" });
  });

  it("stays when the outcome cannot be recorded, then lets the user retry", async () => {
    recordOnboarding.mockRejectedValueOnce(new Error("Network down"));
    await render();
    await click("Skip introduction");
    expect(push).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("could not be saved");

    await click("Skip introduction");
    expect(recordOnboarding).toHaveBeenCalledTimes(2);
    expect(push).toHaveBeenCalledWith("/projects/project-recent/overview");
  });

  it("lets the user leave anyway when the outcome cannot be recorded", async () => {
    recordOnboarding.mockRejectedValueOnce(new Error("Network down"));
    await render();
    await click("Skip introduction");
    await click("Leave anyway");
    expect(recordOnboarding).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/projects/project-recent/overview");
  });

  it("on replay writes nothing and returns to the Project it came from", async () => {
    outcome = { outcome: "completed", at: 1 };
    await render("project-old");
    await click("Skip introduction");
    expect(recordOnboarding).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith("/projects/project-old/overview");
  });

  it("on replay returns to the Project list when the Project can no longer be opened", async () => {
    outcome = { outcome: "skipped", at: 1 };
    await render("project-gone");
    await click("Discover how it works");
    for (let step = 0; step < 5; step += 1) await click("Continue");
    await click("Open your project");
    expect(recordOnboarding).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith("/");
  });

  it("on replay from the Project list returns to the list", async () => {
    outcome = { outcome: "skipped", at: 1 };
    await render();
    await click("Skip introduction");
    expect(push).toHaveBeenCalledWith("/");
  });
});
