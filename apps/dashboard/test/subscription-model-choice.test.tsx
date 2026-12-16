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

describe("linking a subscription", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    actions.clear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<ProvidersPageContent resolvedInstanceId="inst-1" />));
    await click("Add provider");
    await click("Subscription");
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
  });

  function button(label: string): HTMLButtonElement {
    const found = Array.from(document.querySelectorAll("button")).find((el) => el.textContent?.trim().startsWith(label));
    if (!found) throw new Error(`no button "${label}"`);
    return found;
  }

  async function click(label: string): Promise<void> {
    await act(async () => button(label).click());
  }

  async function type(selector: string, value: string): Promise<void> {
    const input = document.querySelector<HTMLInputElement>(selector)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("cannot start without a model, and proposes none", () => {
    expect(document.querySelector<HTMLInputElement>("#subscription-link-model")!.value).toBe("");
    expect(button("Link OpenAI Subscription").disabled).toBe(true);
  });

  it("signs in on the model the user typed", async () => {
    await type("#subscription-link-model", "model-1");
    await click("Link OpenAI Subscription");

    expect(actionNamed("auth_node.startAuth")).toHaveBeenCalledWith({
      instanceId: "inst-1",
      provider: "openai",
      model: "openai/model-1",
    });
  });
});
