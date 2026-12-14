/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecipesContent } from "../src/components/recipes-page";
import { ProductionRecipeContent } from "../src/components/production-recipe-page";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mutations: Record<string, ReturnType<typeof vi.fn>> = {
  "recipes.create": vi.fn(),
  "recipes.saveVersion": vi.fn(),
  "recipes.remove": vi.fn(),
  "recipes.setTarget": vi.fn(),
  "recipes.duplicate": vi.fn(),
  "recipes.updateDetails": vi.fn(),
};
const actions: Record<string, ReturnType<typeof vi.fn>> = {};
const convexQuery = vi.fn();
let targets: unknown;
let recipes: unknown;
let recipe: unknown;
let versions: unknown;
let summary: unknown;

vi.mock("next/navigation", async () => (await import("./fixtures/url-navigation")).navigationMock());
vi.mock("convex/react", () => ({
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: () => undefined }),
  useQuery: (key: string) => (key === "recipes.list" ? recipes : key === "recipes.get" ? recipe : key === "recipes.listVersions" ? versions : key === "recipes.listTargets" ? targets : key === "analytics.summary" ? summary : undefined),
  useMutation: (key: string) => mutations[key],
  useAction: (key: string) => actions[key] ?? vi.fn(),
  useConvex: () => ({ query: convexQuery }),
}));
vi.mock("@convex/_generated/api", () => ({
  api: {
    template_images: { agentImages: "templateImages.agentImages" },
    production_recipes: {
      create: "recipes.create",
      saveVersion: "recipes.saveVersion",
      remove: "recipes.remove",
      deletionImpact: "recipes.deletionImpact",
      list: "recipes.list",
      get: "recipes.get",
      listVersions: "recipes.listVersions",
      listTargets: "recipes.listTargets",
      setTarget: "recipes.setTarget",
      duplicate: "recipes.duplicate",
    },
    production_recipe_details: { update: "recipes.updateDetails" },
    recipe_generation: { generateRecipe: "generation.generate" },
    recipe_generation_node: { createFromProposal: "generation.createFromProposal", saveModification: "generation.saveModification" },
    recipe_validation_node: { saveVersion: "validation.save", revalidate: "validation.revalidate" },
    mcp_tool_schemas: { effectiveInputSchema: "validation.schema" },
    recipe_generation_views: { listGenerations: "generation.list" },
    creative_families: { list: "families.list" },
    sources: { listByInstance: "sources.list" },
    analytics_summary: { summaryForProject: "analytics.summary" },
  },
}));

const V2 = {
  version: 2,
  prompt: "Close-up of a woman",
  instructions: "Write a short hook",
  constraints: ["No dialogue", "No text overlay"],
  createdAt: Date.UTC(2026, 0, 2),
};
const V1 = { ...V2, version: 1, prompt: "Close-up", createdAt: Date.UTC(2026, 0, 1) };
const RECIPE = { _id: "rec-1", templateId: "@example/video-demo", missionType: "create_letter_video", name: "Reaction clip", description: "A reaction", latest: V2 };

const TARGETS = [
  {
    templateId: "@example/video-demo",
    templateName: "Video Demo",
    missionType: "create_letter_video",
    label: "Letter video",
  },
];

describe("Production Recipes UI", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    for (const m of Object.values(mutations)) m.mockReset().mockResolvedValue(null);
    convexQuery.mockReset().mockResolvedValue({ draftContents: 0, unstartedContents: 0, schedules: [] });
    recipes = [];
    summary = { groupBy: "recipe", recipes: [] };
    targets = TARGETS;
    recipe = RECIPE;
    versions = [V2, V1];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const press = async (label: string) => {
    const button = Array.from(document.body.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
    expect(button, `button ${label}`).toBeDefined();
    await act(async () => button!.click());
  };
  const pressMenuItem = async (label: string) => {
    if (!document.body.querySelector('[role="menuitem"]')) {
      await act(async () => (document.body.querySelector('[aria-label="More actions"]') as HTMLElement).click());
    }
    const item = Array.from(document.body.querySelectorAll('[role="menuitem"]')).find((el) => el.textContent?.trim() === label);
    expect(item, `menu item ${label}`).toBeDefined();
    await act(async () => (item as HTMLElement).click());
  };
  const fill = async (selector: string, value: string) => {
    const field = document.body.querySelector(selector) as HTMLInputElement | HTMLTextAreaElement;
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const choose = async (selector: string, value: string) => {
    const select = document.body.querySelector(selector) as HTMLSelectElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  const submit = async () => {
    await act(async () => (document.body.querySelector("form") as HTMLFormElement).requestSubmit());
  };

  it("lists the Project’s Recipes under their Template with a link to each", async () => {
    recipes = [{ _id: "rec-1", templateId: "@example/video-demo", missionType: "create_letter_video", name: "Reaction clip", description: "A reaction", latestVersion: 2 }];
    await act(async () => root.render(<RecipesContent instanceId="p1" />));
    expect(container.textContent).toContain("Reaction clip");
    const family = container.querySelector('[aria-label="Recipes for Video Demo"]');
    expect(family?.querySelector("h3 span")?.textContent).toBe("Video Demo");
    expect(family?.querySelector("a")?.getAttribute("href")).toBe("/projects/p1/recipes/rec-1");
  });

  it("marks the recipes no installed Agent can use", async () => {
    recipes = [
      { _id: "rec-1", templateId: "@example/video-demo", missionType: "create_letter_video", name: "Reaction clip", description: "A reaction", latestVersion: 2 },
      { _id: "rec-2", templateId: "@example/gone", missionType: "create_reel", name: "Orphan", description: "From a deleted Agent", latestVersion: 1 },
    ];
    await act(async () => root.render(<RecipesContent instanceId="p1" />));
    const card = (name: string) => Array.from(container.querySelectorAll("li")).find((li) => li.textContent?.includes(name))!;
    expect(card("Orphan").textContent).toContain("No compatible Agent");
    expect(card("Reaction clip").textContent).not.toContain("No compatible Agent");
  });

  const REC = (over: Record<string, unknown>) => ({ _id: "rec-1", createdAt: 1, templateId: "@example/video-demo", missionType: "create_letter_video", name: "Reaction clip", description: "A reaction", latestVersion: 1, ...over });
  const names = () => Array.from(container.querySelectorAll('[aria-label="Production Recipes"] li a [data-testid="recipe-name"]')).map((a) => a.textContent);
  const change = async (label: string, value: string) => {
    const select = container.querySelector(`[aria-label="${label}"]`)!.closest('[data-slot="native-select-wrapper"]')!.querySelector("select") as HTMLSelectElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };

  it("shows covers and keeps different Mission types together under the same Template", async () => {
    recipes = [REC({}), REC({ _id: "rec-2", name: "Other", missionType: "other_video" })];
    await act(async () => root.render(<RecipesContent instanceId="p1" />));
    expect(container.querySelectorAll('[data-testid="recipe-cover"]')).toHaveLength(2);
    expect(container.querySelector('[aria-label="Recipes for Video Demo"]')?.textContent).toContain("2 recipes");
    expect(container.textContent).toContain("Build a new Recipe");
    expect(container.querySelector('[aria-label="Production Recipes"] h2')?.textContent).toContain("2");
  });

  it("searches, filters by type and sorts the recipes", async () => {
    recipes = [
      REC({ _id: "rec-a", name: "Alpha", createdAt: 1 }),
      REC({ _id: "rec-b", name: "Bravo", createdAt: 3, missionType: "other_video" }),
      REC({ _id: "rec-c", name: "Charlie", createdAt: 2 }),
    ];
    summary = { groupBy: "recipe", recipes: [{ recipeId: "rec-a", publications: 5 }, { recipeId: "rec-c", publications: 9 }] };
    await act(async () => root.render(<RecipesContent instanceId="p1" />));
    expect(names()).toEqual(["Bravo", "Charlie", "Alpha"]);
    await change("Sort recipes", "name");
    expect(names()).toEqual(["Alpha", "Bravo", "Charlie"]);
    await change("Sort recipes", "posts");
    expect(names()).toEqual(["Charlie", "Alpha", "Bravo"]);
    await change("Filter by type", "@example/video-demo::other_video");
    expect(names()).toEqual(["Bravo"]);
    await change("Filter by type", "all");
    const search = container.querySelector('input[aria-label="Search recipes"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "char");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(names()).toEqual(["Charlie"]);
  });

  it("shows six Recipes per Agent, and all of an Agent's Recipes once it is picked", async () => {
    targets = [
      ...TARGETS,
      { templateId: "@example/other", templateName: "Other", missionType: "create_letter_video", label: "Letter video" },
    ];
    recipes = [
      ...Array.from({ length: 7 }, (_, index) => REC({ _id: `rec-${index}`, name: `Video recipe ${index}`, createdAt: index })),
      REC({ _id: "rec-other", templateId: "@example/other", name: "Other recipe" }),
    ];
    await act(async () => root.render(<RecipesContent instanceId="p1" />));
    const video = container.querySelector('[aria-label="Recipes for Video Demo"]');
    const other = container.querySelector('[aria-label="Recipes for Other"]');

    expect(video?.querySelectorAll("li")).toHaveLength(6);
    expect(video?.textContent).toContain("7 recipes");
    expect(other?.querySelectorAll("li")).toHaveLength(1);
    expect(other?.querySelector("button")).toBeNull();

    await press("View all");
    const selected = container.querySelector('[aria-label="Recipes for Video Demo"]');
    expect(selected?.querySelectorAll("li")).toHaveLength(7);
    expect(container.querySelector('[aria-label="Recipes for Other"]')).toBeNull();
    const agents = container.querySelector('nav[aria-label="Agents"]')!;
    expect(agents.querySelector('button[aria-pressed="true"]')?.textContent).toContain("Video Demo");

    await act(async () => Array.from(agents.querySelectorAll("button")).find((b) => b.textContent?.includes("All recipes"))!.click());
    expect(container.querySelector('[aria-label="Recipes for Video Demo"]')?.querySelectorAll("li")).toHaveLength(6);
    expect(container.querySelector('[aria-label="Recipes for Other"]')?.querySelectorAll("li")).toHaveLength(1);
  });

  it("offers no creation by hand: a new Recipe starts from a Bundled or Custom Recipe, duplicated or adapted", async () => {
    await act(async () => root.render(<RecipesContent instanceId="p1" />));
    const labels = Array.from(document.body.querySelectorAll("button")).map((b) => b.textContent);
    expect(labels).not.toContain("Create manually");
    expect(labels).not.toContain("Create Recipe");
    expect(labels).toContain("Generate with AI");
    const panel = document.body.querySelector('section[aria-label="Build a new Recipe"]');
    expect(panel?.textContent).toMatch(/Bundled or Custom Recipe/);
    expect(panel?.textContent).toMatch(/duplicate/i);
    expect(document.body.querySelector("#recipe-name")).toBeNull();
  });

  it("shows the latest version and edits it into a new version", async () => {
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    expect(container.textContent).toContain("Reaction clip");
    expect(container.textContent).toContain("Close-up of a woman");
    expect(container.textContent).toContain("No dialogue");
    await pressMenuItem("Edit");
    expect((document.body.querySelector("#recipe-prompt") as HTMLTextAreaElement).value).toBe("Close-up of a woman");
    expect((document.body.querySelector("#recipe-constraints") as HTMLTextAreaElement).value).toBe("No dialogue\nNo text overlay");
    await fill("#recipe-instructions", "Write a longer hook");
    await submit();
    expect(mutations["recipes.saveVersion"]).toHaveBeenCalledWith({
      instanceId: "p1",
      recipeId: "rec-1",
      prompt: "Close-up of a woman",
      instructions: "Write a longer hook",
      constraints: ["No dialogue", "No text overlay"],
    });
  });

  it("shows a Bundled Recipe read-only: no Edit or Mission type change, but Duplicate, Adapt with AI and Delete", async () => {
    mutations["recipes.duplicate"]!.mockResolvedValue({ recipeId: "rec-copy" });
    recipe = { ...RECIPE, origin: "bundled" };
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    const buttons = Array.from(container.querySelectorAll("button")).map((b) => b.textContent?.trim());
    expect(buttons).toContain("Adapt with AI");
    expect(buttons).not.toContain("Edit");
    expect(buttons).not.toContain("Rename");
    await act(async () => (container.querySelector('[aria-label="More actions"]') as HTMLElement).click());
    expect(Array.from(document.body.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim())).toEqual(["Duplicate", "Delete"]);
    expect(container.querySelector('select[data-slot="native-select"]')).toBeNull();
    expect(container.textContent).toContain("Bundled");
    expect(container.textContent).not.toContain("Default");
    expect(container.textContent).toContain("Close-up of a woman");
    await pressMenuItem("Duplicate");
    expect(mutations["recipes.duplicate"]).toHaveBeenCalledWith({ instanceId: "p1", recipeId: "rec-1" });
  });

  it("keeps Edit, Delete and the Mission type on a Custom Recipe", async () => {
    recipe = { ...RECIPE, origin: "custom" };
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    const buttons = Array.from(container.querySelectorAll("button")).map((b) => b.textContent?.trim());
    expect(buttons).toContain("Adapt with AI");
    expect(buttons).not.toContain("Edit");
    expect(buttons).not.toContain("Rename");
    expect(buttons).not.toContain("Duplicate");
    expect(buttons).not.toContain("Delete");
    await act(async () => (container.querySelector('[aria-label="More actions"]') as HTMLElement).click());
    expect(Array.from(document.body.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim())).toEqual(["Duplicate", "Rename", "Edit", "Delete"]);
    expect(container.querySelector('select[data-slot="native-select"]')).not.toBeNull();
    expect(container.textContent).toContain("Custom");
  });

  it("renames a Custom Recipe and changes its description, without saving a version (issue #395)", async () => {
    recipe = { ...RECIPE, origin: "custom" };
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    await pressMenuItem("Rename");
    expect((document.body.querySelector("#recipe-details-name") as HTMLInputElement).value).toBe("Reaction clip");
    expect((document.body.querySelector("#recipe-details-description") as HTMLTextAreaElement).value).toBe("A reaction");
    await fill("#recipe-details-name", "Calm reaction");
    await fill("#recipe-details-description", "A calm reaction");
    await submit();
    expect(mutations["recipes.updateDetails"]).toHaveBeenCalledWith({ instanceId: "p1", recipeId: "rec-1", name: "Calm reaction", description: "A calm reaction" });
    expect(mutations["recipes.saveVersion"]).not.toHaveBeenCalled();
  });

  it("shows the server error when the rename is refused and keeps the dialog open", async () => {
    recipe = { ...RECIPE, origin: "custom" };
    mutations["recipes.updateDetails"]!.mockRejectedValue(new Error("A Production Recipe needs a name"));
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    await pressMenuItem("Rename");
    await submit();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("A Production Recipe needs a name");
    expect(document.body.querySelector("#recipe-details-name")).not.toBeNull();
  });

  it("browses the version history", async () => {
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    const items = Array.from(container.querySelectorAll('[aria-label="Version history"] li'));
    expect(items.map((li) => li.textContent)).toEqual([expect.stringContaining("v2"), expect.stringContaining("v1")]);
    await act(async () => (container.querySelector('button[aria-label="Version 1"]') as HTMLElement).click());
    expect(container.textContent).toContain("Viewing version 1");
    expect(container.textContent).toContain("Close-up");
  });

  it("shows the Prompt, Instructions and Constraints as cards with a copy button", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    for (const title of ["Prompt", "Instructions", "Constraints"]) {
      expect(container.querySelector(`[aria-label="${title}"]`), title).not.toBeNull();
    }
    await act(async () => (container.querySelector('button[aria-label="Copy prompt"]') as HTMLElement).click());
    expect(writeText).toHaveBeenCalledWith(expect.any(String));
    expect(writeText.mock.calls[0]![0].length).toBeGreaterThan(0);
  });

  it("says a deleted Bundled Recipe will not be recreated automatically (ADR-105)", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    recipe = { ...RECIPE, origin: "bundled" };
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    await pressMenuItem("Delete");
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("It will not be recreated automatically, even if its Agent is updated or added again."));
    confirm.mockRestore();
  });

  it("says when no installed Agent can use the recipe", async () => {
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    expect(container.textContent).not.toContain("No compatible Agent");
    targets = [];
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    expect(container.querySelector("header")?.textContent).toContain("No compatible Agent");
  });

  it("deletes after a confirmation, then returns to the Recipes page", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    await pressMenuItem("Delete");
    expect(confirm).toHaveBeenCalledWith(expect.not.stringContaining("planned"));
    expect(mutations["recipes.remove"]).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await pressMenuItem("Delete");
    expect(mutations["recipes.remove"]).toHaveBeenCalledWith({ instanceId: "p1", recipeId: "rec-1" });
    confirm.mockRestore();
  });

  it("says which draft contents go with the recipe and which approved ones will no longer run, and cancels without deleting", async () => {
    convexQuery.mockResolvedValue({ draftContents: 3, unstartedContents: 1, schedules: [] });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    await pressMenuItem("Delete");
    expect(convexQuery).toHaveBeenCalledWith("recipes.deletionImpact", { instanceId: "p1", recipeId: "rec-1" });
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("3 proposed contents of a draft Content Plan will also be deleted."));
    expect(confirm).toHaveBeenCalledWith(
      expect.stringContaining("1 approved planned content not started yet is kept but can no longer be produced: it will count as an Unmet target of its cycle."),
    );
    expect(mutations["recipes.remove"]).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("shows the Mission type of the recipe and changes it", async () => {
    targets = [...TARGETS, { templateId: "@example/video-demo", templateName: "Video Demo", missionType: "other_video", label: "Other video" }];
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    const select = container.querySelector('select[data-slot="native-select"]') as HTMLSelectElement;
    expect(select.selectedOptions[0]?.textContent).toBe("Video Demo · Letter video");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "1");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(mutations["recipes.setTarget"]).toHaveBeenCalledWith({ instanceId: "p1", recipeId: "rec-1", templateId: "@example/video-demo", missionType: "other_video" });
  });
});
