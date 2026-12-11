/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DashboardHome } from "@/src/components/dashboard-home";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("convex/react", () => ({ useQuery: () => [], useAction: () => vi.fn() }));
vi.mock("../../convex/_generated/api.js", () => ({ api: { instances: { list: "instances.list" }, instances_node: { createJob: "c", removeInstance: "r" } } }));
vi.mock("@/src/lib/auth-client", () => ({ useSession: () => ({ data: { user: { id: "u" } } }) }));
vi.mock("@/src/components/dashboard-root-sidebar", () => ({ DashboardRootSidebar: () => null }));
vi.mock("@/src/components/project-name-dialog", () => ({
  ProjectNameDialog: ({ open }: { open: boolean }) => (open ? <div role="dialog">New Project dialog</div> : null),
}));

describe("Project list", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("replays the onboarding from a How it works link", async () => {
    await act(async () => root.render(<DashboardHome />));
    const link = Array.from(container.querySelectorAll("a")).find((a) => a.textContent?.includes("How it works"));
    expect(link?.getAttribute("href")).toBe("/welcome");
    expect(container.querySelector("[role=dialog]")).toBeNull();
  });

  it("opens Project creation when the onboarding sends a user with no Project", async () => {
    await act(async () => root.render(<DashboardHome openCreate />));
    expect(container.querySelector("[role=dialog]")?.textContent).toBe("New Project dialog");
  });
});
