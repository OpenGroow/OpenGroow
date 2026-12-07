/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { RecipeCover } from "../src/components/recipe-list";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("convex/react", () => ({ useQuery: vi.fn() }));
vi.mock("@convex/_generated/api", () => ({ api: {} }));

describe("RecipeCover (ADR-096)", () => {
  it("shows the recipe's image, and the default cover without one or when it fails to load", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const image = () => container.querySelector<HTMLImageElement>("[data-testid=recipe-image]");
    const placeholder = () => container.querySelector("[data-testid=recipe-cover]");

    act(() => root.render(<RecipeCover recipeId="r1" />));
    expect(image()).toBeNull();
    expect(placeholder()).not.toBeNull();

    act(() => root.render(<RecipeCover recipeId="r1" imageUrl="https://files.example.com/quick" />));
    expect(image()?.src).toBe("https://files.example.com/quick");

    act(() => {
      image()!.dispatchEvent(new Event("error"));
    });
    expect(placeholder()).not.toBeNull();
    act(() => root.unmount());
  });
});
