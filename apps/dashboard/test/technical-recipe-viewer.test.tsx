/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TechnicalRecipeViewer } from "../src/components/technical-recipe-viewer";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

async function render(node: React.ReactNode) {
  await act(async () => root.render(node));
}

const button = (name: string) => Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name) as HTMLButtonElement | undefined;

// A video recipe: a canvas, one scene whose elements carry generated values (anonymised from a real Bundled Recipe).
const videoRecipe = {
  canvas: { aspectRatio: "9:16", fps: 30 },
  scenes: [
    {
      duration: 6,
      layout: { type: "single" },
      elements: [
        { type: "image", slot: "main", source: { type: "generated", prompt: { type: "generate", prompt: "Describe the image to generate." } } },
        { type: "text", content: { type: "generate", prompt: "The hook shown over the image." }, style: { fontSize: 64, color: "#FFFFFF" } },
      ],
    },
  ],
  intro: { type: "recipeRef", ref: "intro-clip" },
};

describe("TechnicalRecipeViewer", () => {
  it("shows generated values and recipe references for what they are, and counts the generated values", async () => {
    await render(<TechnicalRecipeViewer technicalRecipe={videoRecipe} expanded />);
    const generated = Array.from(container.querySelectorAll("[data-marker=generate]"));
    expect(generated.map((m) => m.textContent)).toEqual(["GeneratedDescribe the image to generate.", "GeneratedThe hook shown over the image."]);
    expect(container.querySelector("[data-marker=recipeRef]")?.textContent).toBe("Recipe referenceintro-clip");
    expect(container.textContent).toContain("2 generated values");
  });

  it("shows the recipe as stored in the JSON view, and copies it", async () => {
    const writeText = vi.fn();
    Object.assign(navigator, { clipboard: { writeText } });
    await render(<TechnicalRecipeViewer technicalRecipe={videoRecipe} />);
    expect(button("Structured")?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => button("JSON")!.click());
    expect(container.querySelector("pre")?.textContent).toBe(JSON.stringify(videoRecipe, null, 2));
    await act(async () => button("Copy technical recipe")!.click());
    expect(writeText).toHaveBeenCalledWith(JSON.stringify(videoRecipe, null, 2));
  });

  it("opens and closes every folded block", async () => {
    await render(<TechnicalRecipeViewer technicalRecipe={videoRecipe} />);
    const allOpen = () => Array.from(container.querySelectorAll("details")).every((d) => d.open);
    expect(allOpen()).toBe(false);
    await act(async () => button("Expand all")!.click());
    expect(allOpen()).toBe(true);
    await act(async () => button("Collapse all")!.click());
    expect(Array.from(container.querySelectorAll("details")).some((d) => d.open)).toBe(false);
  });

  it("shows every key of the recipe, declared by the schema or not", async () => {
    const schema = { type: "object", properties: { canvas: { title: "Canvas size", properties: { fps: { title: "Frames per second" } } } } };
    await render(<TechnicalRecipeViewer technicalRecipe={videoRecipe} schema={schema} expanded />);
    const text = container.textContent ?? "";
    for (const label of ["Canvas size", "Frames per second", "Aspect ratio", "Scenes", "Duration", "Layout", "Elements", "Slot", "Source", "Style", "Font size", "Intro"]) {
      expect(text, label).toContain(label);
    }
    expect(container.querySelector("[data-swatch]")).not.toBeNull();
  });

  it("lists the generated values with where they sit and their prompt", async () => {
    await render(<TechnicalRecipeViewer technicalRecipe={videoRecipe} />);
    expect(container.querySelector('[aria-label="Generated values"]')).toBeNull();
    await act(async () => button("2 generated values")!.click());
    const items = Array.from(container.querySelectorAll('[aria-label="Generated values"] li'));
    expect(items.map((li) => li.querySelector("[data-location]")?.textContent)).toEqual([
      "Scenes › Item 1 › Elements › image › Source › Prompt",
      "Scenes › Item 1 › Elements › text › Content",
    ]);
    expect(items.map((li) => li.querySelector("[data-prompt]")?.textContent)).toEqual(["Describe the image to generate.", "The hook shown over the image."]);
  });
});
