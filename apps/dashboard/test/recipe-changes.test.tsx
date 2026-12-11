/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ComparedRecipe } from "@opengroow/agent-templates/recipe-changes";
import { RecipeChanges } from "../src/components/recipe-changes";
import type { JsonSchema } from "../src/components/schema-value";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ADR-104 (#400): what a Recipe Proposal changes against the pinned Starting Recipe, in plain words above the review form.

const SCHEMA = {
  type: "object",
  properties: {
    scenes: { title: "Scenes", type: "array", items: { $ref: "#/$defs/scene" } },
    voice_style: { type: "string" },
  },
  $defs: { scene: { type: "object", properties: { duration: { title: "Duration (seconds)", type: "number" } } } },
};

const STARTING: ComparedRecipe = {
  name: "Reel",
  description: "A calm reel",
  technicalRecipe: { scenes: [{ duration: 4 }], voice_style: "calm" },
  instructions: "Be calm",
  constraints: ["No dialogue", "Vertical"],
};

describe("RecipeChanges", () => {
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
  const render = (after: ComparedRecipe, schema: JsonSchema | undefined = SCHEMA) =>
    act(async () => root.render(<RecipeChanges before={STARTING} after={after} schema={schema} />));
  const panel = () => container.querySelector('[aria-label="What changes"]') as HTMLElement;
  const advanced = () => panel().querySelector("details") as HTMLDetailsElement;
  const changed = (label: string) => Array.from(panel().querySelectorAll("li")).find((li) => li.querySelector("[data-label]")?.textContent === label);

  it("lists every changed field: technical values labelled from the schema, name, description, instructions, constraints added and removed", async () => {
    await render({
      name: "Short reel",
      description: "A shorter reel",
      technicalRecipe: { scenes: [{ duration: 2 }], voice_style: "warm" },
      instructions: "Be calm and brief",
      constraints: ["No dialogue", "Short"],
    });
    expect(changed("Scenes › Item 1 › Duration (seconds)")?.textContent).toMatch(/4.*2/);
    expect(changed("Voice style")?.textContent).toMatch(/calm.*warm/);
    expect(changed("Name")?.textContent).toMatch(/Reel.*Short reel/);
    expect(changed("Description")?.textContent).toMatch(/A calm reel.*A shorter reel/);
    expect(changed("Creative Instructions")?.textContent).toMatch(/Be calm.*Be calm and brief/);
    expect(changed("Constraint added")?.textContent).toContain("Short");
    expect(changed("Constraint removed")?.textContent).toContain("Vertical");
    expect(changed("Mission type")).toBeUndefined();
  });

  it("falls back to humanized keys without a schema, and names an added or removed value", async () => {
    await render({ ...STARTING, technicalRecipe: { scenes: [{ duration: 4 }], pace: "fast" } }, undefined);
    expect(changed("Pace")?.textContent).toMatch(/Added.*fast/);
    expect(changed("Voice style")?.textContent).toMatch(/calm.*Removed/);
  });

  it("follows the edited values: unchanged fields are not listed and an identical recipe says so", async () => {
    await render({ ...STARTING, name: "  Reel " });
    expect(panel().textContent).toContain("No change from the Starting Recipe");
    expect(panel().querySelectorAll("li")).toHaveLength(0);
    await render({ ...STARTING, instructions: "Be bold" });
    expect(changed("Creative Instructions")?.textContent).toContain("Be bold");
  });

  it("lists the raw JSON Pointers with their values in a collapsed Advanced section", async () => {
    await render({ ...STARTING, technicalRecipe: { scenes: [{ duration: 2 }], voice_style: "calm" } });
    expect(advanced().open).toBe(false);
    expect(advanced().querySelector("summary")?.textContent).toBe("Advanced");
    expect(advanced().textContent).toContain("/scenes/0/duration");
    expect(advanced().textContent).toMatch(/4.*2/);
    expect(advanced().textContent).not.toContain("/voice_style");
  });
});
