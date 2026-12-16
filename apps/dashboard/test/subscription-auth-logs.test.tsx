/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProvidersPageContent } from "../src/components/providers-page-content";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const actions = new Map<string, ReturnType<typeof vi.fn>>();
function actionNamed(name: string): ReturnType<typeof vi.fn> {
  if (!actions.has(name)) actions.set(name, vi.fn().mockResolvedValue({}));
  return actions.get(name)!;
}

vi.mock("convex/react", () => ({
  useAction: (name: string) => actionNamed(name),
  useMutation: () => () => Promise.resolve(null),
}));
vi.mock("@convex/_generated/api", () => ({
  api: new Proxy({}, {
    get: (_api, module: string) => new Proxy({}, { get: (_module, name: string) => `${module}.${name}` }),
  }),
}));
vi.mock("@/src/hooks/use-authenticated-instances", () => ({
  useAuthenticatedInstances: () => [{ _id: "i1", jobId: "job-1", openclawId: "inst-1", providers: [] }],
}));
vi.mock("@/src/components/optional-plugins-provider", () => ({ useOptionalPlugin: () => true }));

describe("the authorization logs of a subscription sign-in", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    vi.useFakeTimers();
    actions.clear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<ProvidersPageContent resolvedInstanceId="inst-1" />));
    await click("Add provider");
    await click("Subscription");
    await act(async () => {
      const input = document.querySelector<HTMLInputElement>("#subscription-link-model")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "model-1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  async function click(label: string): Promise<void> {
    const found = Array.from(document.querySelectorAll("button")).find((el) => el.textContent?.trim().startsWith(label));
    if (!found) throw new Error(`no button "${label}"`);
    await act(async () => found.click());
  }

  // The job the Gateway reports when the sign-in starts and on every poll after it.
  async function linkWhileGatewayReports(job: Record<string, unknown>): Promise<void> {
    actionNamed("auth_node.startAuth").mockResolvedValue({ job: { id: "auth-1", ...job } });
    actionNamed("auth_node.getAuthJob").mockResolvedValue({ job: { id: "auth-1", ...job } });
    await click("Link OpenAI Subscription");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
  }

  it("stay hidden while the sign-in goes on, so the one-time code is not repeated as raw text", async () => {
    await linkWhileGatewayReports({ status: "running", authUrl: "https://auth.example.test/device", deviceCode: "ABCD-12345", logs: ["Device code ABCD-12345"] });

    expect(document.body.textContent).toContain("ABCD-12345");
    expect(document.body.textContent).not.toContain("Authorization logs");
  });

  it("show what the command printed once it failed", async () => {
    await linkWhileGatewayReports({ status: "failed", error: "Auth command failed with exit code 1", logs: ["No Gateway-compatible login"] });

    expect(document.body.textContent).toContain("Auth command failed with exit code 1");
    expect(document.body.textContent).toContain("Authorization logs");
    expect(document.body.textContent).toContain("No Gateway-compatible login");
  });
});
