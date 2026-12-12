/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarketingLoopPage } from "../src/components/marketing-loop-page";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routerPush = vi.fn();
let query = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: (url: string, options?: unknown) => routerPush(url, options) }),
  usePathname: () => "/projects/instance-1/marketing-loop",
  useSearchParams: () => new URLSearchParams(query),
}));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("convex/react", () => ({ useQuery: (ref: string) => (ref === "loop_phases.get" ? { phases: [], coverage: [], planningStopped: null } : undefined), useMutation: () => vi.fn() }));
vi.mock("@convex/_generated/api", () => ({ api: new Proxy({}, { get: (_t, module: string) => new Proxy({}, { get: (_u, fn: string) => `${module}.${fn}` }) }) }));
vi.mock("@/src/components/strategic-cycles-tab", () => ({
  StrategicCyclesTab: ({ selectedId, onSelect }: { selectedId: string | null; onSelect: (id: string | null) => void }) => (
    <button onClick={() => onSelect("cycle-9")}>cycles tab {selectedId ?? "none"}</button>
  ),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

const render = () => act(async () => root.render(<MarketingLoopPage params={Promise.resolve({ instanceId: "instance-1" })} />));

beforeEach(() => {
  query = "";
});

describe("The Engine's tabs", () => {
  it("offers the Strategic Cycles tab beside the loop", async () => {
    await render();
    const tabs = [...container.querySelectorAll('nav[aria-label="The Engine"] a')].map((a) => [a.textContent, a.getAttribute("href")]);
    expect(tabs).toEqual([["Marketing Loop", "/projects/instance-1/marketing-loop"], ["Strategic Cycles", "/projects/instance-1/marketing-loop?tab=cycles"]]);
    expect(container.textContent).not.toContain("cycles tab");
  });

  it("shows the cycles tab, with the cycle named in the URL open", async () => {
    query = "tab=cycles&cycle=cycle-3";
    await render();
    expect(container.textContent).toContain("cycles tab cycle-3");
  });

  it("keeps the page header, with the Configuration menu, on the cycles tab", async () => {
    query = "tab=cycles";
    await render();
    expect(Array.from(container.querySelectorAll("button")).some((button) => button.textContent === "Configuration")).toBe(true);
  });

  it("opens a cycle by putting it in the URL", async () => {
    query = "tab=cycles";
    await render();
    const open = Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.startsWith("cycles tab"));
    await act(async () => (open as HTMLButtonElement).click());
    expect(routerPush).toHaveBeenCalledWith("/projects/instance-1/marketing-loop?tab=cycles&cycle=cycle-9", { scroll: false });
  });
});
