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
  useAuthenticatedInstances: () => [
    {
      _id: "i1",
      jobId: "job-1",
      openclawId: "inst-1",
      providers: [
        { kind: "apikey", provider: "openrouter", model: "example/model-a", inUse: false, updatedAt: "2026-01-01T00:00:00Z" },
        { kind: "subscription", provider: "openai", model: "openai/model-b", inUse: true, updatedAt: "2026-01-01T00:00:00Z" },
      ],
    },
  ],
}));
vi.mock("@/src/components/optional-plugins-provider", () => ({ useOptionalPlugin: () => true }));

describe("the active provider is a radio", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    actions.clear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<ProvidersPageContent resolvedInstanceId="inst-1" />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
  });

  const radios = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[type="radio"]'));

  it("shows one visible radio per provider, checked on the one in use, and no Active/Inactive badge", () => {
    expect(radios().map((radio) => radio.checked)).toEqual([false, true]);
    expect(radios().every((radio) => !radio.classList.contains("sr-only"))).toBe(true);
    expect(document.body.textContent).not.toContain("Inactive");
    expect(Array.from(document.querySelectorAll("span")).some((el) => el.textContent === "Active")).toBe(true);
  });

  it("offers a reasoning effort on the OpenAI provider only", () => {
    const triggers = Array.from(document.querySelectorAll('[aria-label^="Reasoning effort"]'));
    expect(triggers.map((el) => el.getAttribute("aria-label"))).toEqual(["Reasoning effort of OpenAI Subscription"]);
    expect(triggers[0]!.textContent).toContain("Default");
  });

  it("activates the provider whose radio is chosen", async () => {
    await act(async () => radios()[0]!.click());
    expect(actionNamed("project_provider_operations.configureAiProvider")).toHaveBeenCalledWith(
      expect.objectContaining({ instanceId: "inst-1", provider: "openrouter", model: "example/model-a" }),
    );
  });
});
