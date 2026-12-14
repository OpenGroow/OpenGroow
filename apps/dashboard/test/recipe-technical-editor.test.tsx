/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProductionRecipeContent } from "../src/components/production-recipe-page";

globalThis.PointerEvent ??= MouseEvent as typeof PointerEvent;
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The Recipe Editor of a production recipe (ADR-092, #238): Technical Recipe as JSON, Creative Instructions as text,
// local validation against the discovered input schema.

const actions: Record<string, ReturnType<typeof vi.fn>> = {
  "validation.save": vi.fn(),
  "validation.revalidate": vi.fn(),
};
let recipe: unknown;
let cached: unknown;
let sources: unknown = [];

vi.mock("next/navigation", async () => (await import("./fixtures/url-navigation")).navigationMock());
vi.mock("convex/react", () => ({
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: () => undefined }),
  useQuery: (key: string) =>
    key === "recipes.get" ? recipe : key === "recipes.listVersions" ? [(recipe as { latest: unknown }).latest] : key === "recipes.listTargets" ? [] : key === "validation.schema" ? cached : key === "recipes.bundledSources" ? sources : undefined,
  useMutation: () => vi.fn(),
  useAction: (key: string) => actions[key],
  useConvex: () => ({ query: vi.fn() }),
}));
vi.mock("@convex/_generated/api", () => ({
  api: {
    template_images: { agentImages: "templateImages.agentImages" },
    production_recipes: {
      saveVersion: "recipes.saveVersion", remove: "recipes.remove", deletionImpact: "recipes.deletionImpact", get: "recipes.get",
      listVersions: "recipes.listVersions", listTargets: "recipes.listTargets", listBundledTechnicalRecipes: "recipes.bundledSources", setTarget: "recipes.setTarget", duplicate: "recipes.duplicate",
    },
    production_recipe_details: { update: "recipes.updateDetails" },
    recipe_validation_node: { saveVersion: "validation.save", revalidate: "validation.revalidate" },
    mcp_tool_schemas: { effectiveInputSchema: "validation.schema" },
    recipe_generation: { generateRecipe: "generation.start" },
    recipe_generation_node: { saveModification: "generation.saveModification" },
    recipe_generation_views: { listGenerations: "generation.list" },
  },
}));

const GOOD = { scenes: [{ layout: "full" }] };
const LATEST = {
  version: 2,
  technicalRecipe: GOOD,
  instructions: "Be calm",
  constraints: ["No dialogue"],
  createdAt: Date.UTC(2026, 0, 2),
  validation: { status: "accepted", fingerprint: "sha256:example", validatedAt: 1 },
  usable: true,
};
const RECIPE = { _id: "rec-1", templateId: "@example/video", missionType: "create_letter_video", name: "Reel", description: "d", origin: "custom", production: true, latest: LATEST };

describe("Recipe Editor of a production recipe", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    for (const a of Object.values(actions)) a.mockReset();
    recipe = RECIPE;
    cached = { fingerprint: "sha256:example", schemaJson: JSON.stringify({ type: "object", required: ["scenes"] }) };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  // Edit sits in the page's "More actions" menu.
  const chooseAction = async (label: string) => {
    await act(async () => (document.body.querySelector('[aria-label="More actions"]') as HTMLElement).click());
    const item = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((i) => i.textContent?.trim() === label);
    expect(item, `menu item ${label}`).toBeDefined();
    await act(async () => item!.click());
  };
  const press = async (label: string) => {
    const button = Array.from(document.body.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
    expect(button, `button ${label}`).toBeDefined();
    await act(async () => button!.click());
  };
  const fill = async (selector: string, value: string) => {
    const field = document.body.querySelector(selector) as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const submit = async () => act(async () => (document.body.querySelector("form") as HTMLFormElement).requestSubmit());
  const open = async () => {
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    await chooseAction("Edit");
  };
  const saveButton = () => Array.from(document.body.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Validate and save") as HTMLButtonElement;

  it("shows the Technical Recipe structured by default, labelled from the tool schema, and as JSON on demand", async () => {
    cached = { fingerprint: "sha256:example", schemaJson: JSON.stringify({ type: "object", properties: { scenes: { title: "Video scenes" } } }) };
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    expect(container.textContent).toContain("Validated (tool schema sha256:example)");
    const section = container.querySelector('[aria-label="Technical Recipe"]')!;
    expect(section.textContent).toContain("Video scenes");
    expect(section.querySelector("pre")).toBeNull();
    await press("JSON");
    expect(section.querySelector("pre")?.textContent).toContain('"layout": "full"');
  });

  it("keeps the validation status in the page header", async () => {
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    expect(container.querySelector("header")?.textContent).toContain("Validated");
  });

  it("edits the Technical Recipe as JSON and saves through the validating action", async () => {
    actions["validation.save"]!.mockResolvedValue({ ok: true, version: 3, fingerprint: "sha256:example" });
    await open();
    expect((document.body.querySelector("#recipe-technical") as HTMLTextAreaElement).value).toBe(JSON.stringify(GOOD, null, 2));
    await fill("#recipe-technical", '{"scenes":[]}');
    await fill("#recipe-instructions", "Be calmer");
    await submit();
    expect(actions["validation.save"]).toHaveBeenCalledWith({
      instanceId: "p1", recipeId: "rec-1", technicalRecipe: { scenes: [] }, instructions: "Be calmer", constraints: ["No dialogue"],
    });
    expect(document.body.querySelector("form")).toBeNull();
  });

  it("shows the issues of a refusal from schema validation and keeps the editor open", async () => {
    actions["validation.save"]!.mockResolvedValue({
      ok: false, kind: "rejected", message: "The recipe is not valid", issues: [{ path: "/scenes", problem: "is required", expected: "array" }],
    });
    await open();
    await submit();
    const issues = document.body.querySelector('[aria-label="Issues"]')!;
    expect(issues.textContent).toContain("/scenes");
    expect(issues.textContent).toContain("is required");
    expect(issues.textContent).toContain("expected array");
    expect(document.body.querySelector("form")).not.toBeNull();
  });

  it("refuses text that is not a JSON object without calling the server", async () => {
    await open();
    await fill("#recipe-technical", "{ not json");
    await submit();
    expect(document.body.querySelector('[role="alert"]')!.textContent).toContain("not valid JSON");
    await fill("#recipe-technical", "[1]");
    await submit();
    expect(document.body.querySelector('[role="alert"]')!.textContent).toContain("JSON object");
    expect(actions["validation.save"]).not.toHaveBeenCalled();
  });

  it("refuses a key Convex cannot store with a JSON Pointer, without calling the server (MVP limitation)", async () => {
    await open();
    await fill("#recipe-technical", '{"scenes":[{"meta":{"_x":1}}]}');
    await submit();
    expect(document.body.querySelector('[role="alert"]')!.textContent).toContain('technicalRecipe /scenes/0/meta/_x: key "_x" cannot be stored by Convex');
    expect(actions["validation.save"]).not.toHaveBeenCalled();
    expect(document.body.querySelector("form")).not.toBeNull();
  });

  it("shows the discovered tool input schema", async () => {
    await open();
    expect(document.body.querySelector('[aria-label="Tool input schema"]')!.textContent).toContain('"required"');
    expect(saveButton().disabled).toBe(false);
  });

  it("disables saving until the tool input schema is discovered", async () => {
    cached = null;
    await open();
    expect(document.body.textContent).toContain("Refresh the Agent");
    expect(saveButton().disabled).toBe(true);
    await submit();
    expect(actions["validation.save"]).not.toHaveBeenCalled();
  });

  it("validates a version again from the page", async () => {
    actions["validation.revalidate"]!.mockResolvedValue({ ok: true, version: 2, fingerprint: "sha256:example" });
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    await press("Validate again");
    expect(actions["validation.revalidate"]).toHaveBeenCalledWith({ instanceId: "p1", recipeId: "rec-1", version: 2 });
  });

  it("says a version without an accepted record cannot be used, and shows a rejection's issues", async () => {
    recipe = {
      ...RECIPE,
      latest: { ...LATEST, usable: false, validation: { status: "rejected", fingerprint: "sha256:example", validatedAt: 1, issues: [{ path: "/scenes", problem: "is required" }] } },
    };
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    expect(container.textContent).toContain("Failed schema validation");
    expect(container.textContent).toContain("cannot be used");
    expect(container.textContent).toContain("/scenes");
  });

  it("shows a pre-schema rejection and its reason", async () => {
    recipe = {
      ...RECIPE,
      latest: { ...LATEST, usable: false, validation: { status: "rejected", validatedAt: 1, issues: [{ path: "/", problem: "This Artifact Output kind is unsupported" }] } },
    };
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    expect(container.textContent).toContain("Validation rejected");
    expect(container.textContent).toContain("This Artifact Output kind is unsupported");
  });

  it("offers to complete the technical part of a legacy recipe", async () => {
    recipe = { ...RECIPE, latest: { ...LATEST, technicalRecipe: undefined, validation: null, usable: false } };
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    expect(container.textContent).toContain("Not validated yet");
    await chooseAction("Complete the technical part");
    expect((document.body.querySelector("#recipe-technical") as HTMLTextAreaElement).value).toBe("{}");
  });

  it("copies the Technical Recipe of a Bundled Recipe into the editor of a legacy recipe, then saves the edited copy", async () => {
    recipe = { ...RECIPE, latest: { ...LATEST, technicalRecipe: undefined, validation: null, usable: false } };
    sources = [{ recipeId: "b1", name: "Bundled reel", version: 3, technicalRecipe: { scenes: [{ layout: "split" }] } }];
    actions["validation.save"]!.mockResolvedValue({ ok: true, version: 3, fingerprint: "sha256:example" });
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    await chooseAction("Complete the technical part");
    expect((document.body.querySelector("#recipe-technical") as HTMLTextAreaElement).value).toBe("{}");
    const select = document.body.querySelector("#recipe-bundled-source") as HTMLSelectElement;
    expect(select.textContent).toContain("Bundled reel (v3)");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "b1");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await press("Copy its Technical Recipe");
    expect(JSON.parse((document.body.querySelector("#recipe-technical") as HTMLTextAreaElement).value)).toEqual({ scenes: [{ layout: "split" }] });
    await fill("#recipe-technical", '{"scenes":[{"layout":"split","edited":true}]}');
    await submit();
    expect(actions["validation.save"]).toHaveBeenCalledWith(expect.objectContaining({ technicalRecipe: { scenes: [{ layout: "split", edited: true }] } }));
    sources = [];
  });

  it("a recipe that already has a Technical Recipe offers no Bundled source", async () => {
    sources = [{ recipeId: "b1", name: "Bundled reel", version: 3, technicalRecipe: {} }];
    await open();
    expect(document.body.querySelector("#recipe-bundled-source")).toBeNull();
    sources = [];
  });

  it("shows no Technical Recipe section for a recipe without production", async () => {
    recipe = { ...RECIPE, production: false, latest: { ...LATEST, technicalRecipe: undefined } };
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    expect(container.querySelector('[aria-label="Technical Recipe"]')).toBeNull();
  });

  it("a recipe without production keeps the plain editor", async () => {
    recipe = { ...RECIPE, production: false, latest: { ...LATEST, technicalRecipe: undefined } };
    await open();
    expect(document.body.querySelector("#recipe-technical")).toBeNull();
    expect(document.body.querySelector("#recipe-instructions")).not.toBeNull();
  });
});
