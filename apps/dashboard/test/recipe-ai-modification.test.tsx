/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import { ProductionRecipeContent } from "../src/components/production-recipe-page";

globalThis.PointerEvent ??= MouseEvent as typeof PointerEvent;
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// AI modification in the Recipe Editor (ADR-092, ADR-104, #399): a change request, a proposal shown for review, never
// saved automatically; a loaded proposal is saved by one atomic modification save, with its editable name and description.

const actions: Record<string, ReturnType<typeof vi.fn>> = { "validation.save": vi.fn(), "validation.revalidate": vi.fn(), "generation.saveModification": vi.fn() };
const mutations: Record<string, ReturnType<typeof vi.fn>> = { "generation.start": vi.fn() };
let generations: unknown[];

const GOOD = { scenes: [{ layout: "full" }] };
const LATEST = { version: 2, technicalRecipe: GOOD, instructions: "Be calm", constraints: ["No dialogue"], createdAt: 1, validation: { status: "accepted", fingerprint: "sha256:example", validatedAt: 1 }, usable: true };
const RECIPE = { _id: "rec-1", templateId: "@example/video", missionType: "create_letter_video", name: "Reel", description: "d", origin: "custom", production: true, latest: LATEST };

vi.mock("next/navigation", async () => (await import("./fixtures/url-navigation")).navigationMock());
vi.mock("convex/react", () => ({
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: () => undefined }),
  useQuery: (key: string) =>
    key === "recipes.get" ? RECIPE : key === "recipes.listVersions" ? [LATEST] : key === "recipes.listTargets" ? [] : key === "validation.schema" ? { schemaJson: "{}", fingerprint: "sha256:example" } : key === "generation.list" ? { generations } : key === "generation.startingVersion" ? PINNED : undefined,
  useMutation: (key: string) => mutations[key] ?? vi.fn(),
  useAction: (key: string) => actions[key],
  useConvex: () => ({ query: vi.fn() }),
}));
vi.mock("@convex/_generated/api", () => ({
  api: {
    template_images: { agentImages: "templateImages.agentImages" },
    production_recipes: {
      saveVersion: "recipes.saveVersion", remove: "recipes.remove", deletionImpact: "recipes.deletionImpact", get: "recipes.get",
      listVersions: "recipes.listVersions", listTargets: "recipes.listTargets", setTarget: "recipes.setTarget", duplicate: "recipes.duplicate",
    },
    production_recipe_details: { update: "recipes.updateDetails" },
    recipe_validation_node: { saveVersion: "validation.save", revalidate: "validation.revalidate" },
    mcp_tool_schemas: { effectiveInputSchema: "validation.schema" },
    recipe_generation: { generateRecipe: "generation.start" },
    recipe_generation_node: { saveModification: "generation.saveModification" },
    recipe_generation_views: { listGenerations: "generation.list", startingRecipeVersion: "generation.startingVersion" },
  },
}));

// The recipe at the version pinned when the generation started: an older one than LATEST (ADR-104, #400).
const PINNED = { name: "Reel", description: "d", technicalRecipe: { scenes: [{ layout: "split" }] }, instructions: "Be steady", constraints: ["No dialogue"] };

const PROPOSAL = { name: "Short reel", description: "A shorter reel", technicalRecipe: { scenes: [] }, instructions: "Be calm and brief", constraints: ["No dialogue", "Short"], rationale: "Shorter scenes", startingRecipe: { recipeId: "rec-1", use: "modify" } };

describe("Modify with AI in the Recipe Editor", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    for (const a of [...Object.values(actions), ...Object.values(mutations)]) a.mockReset();
    mutations["generation.start"]!.mockResolvedValue({ runId: "run-1" });
    generations = [];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
    await chooseAction("Edit");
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
  const fillInput = async (selector: string, value: string) => {
    const field = document.body.querySelector(selector) as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const rerender = () => act(async () => root.render(<ProductionRecipeContent instanceId="p1" recipeId="rec-1" />));
  const technical = () => (document.body.querySelector("#recipe-technical") as HTMLTextAreaElement).value;

  it("starts a generation from the change request, based on this recipe", async () => {
    await fill("#recipe-ai-request", "  Make the scenes shorter ");
    await press("Propose a change");
    expect(mutations["generation.start"]).toHaveBeenCalledWith({ instanceId: "p1", idea: "Make the scenes shorter", modifyRecipeId: "rec-1" });
  });

  it("asks for a change request before it can start", async () => {
    const button = Array.from(document.body.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Propose a change") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("shows the proposal without touching the editor or saving anything, then loads it into the fields on request", async () => {
    generations = [{ generationId: "run-1", runId: "run-1", state: "ready_to_review", proposal: PROPOSAL }];
    await rerender();
    expect(document.body.textContent).toContain("A proposal is ready");
    expect(document.body.textContent).toContain("Shorter scenes");
    expect(technical()).toBe(JSON.stringify(GOOD, null, 2));
    expect(actions["validation.save"]).not.toHaveBeenCalled();

    await press("Load the proposal into the editor");
    expect(technical()).toBe(JSON.stringify({ scenes: [] }, null, 2));
    expect((document.body.querySelector("#recipe-instructions") as HTMLTextAreaElement).value).toBe("Be calm and brief");
    expect((document.body.querySelector("#recipe-constraints") as HTMLTextAreaElement).value).toBe("No dialogue\nShort");
    expect(actions["validation.save"]).not.toHaveBeenCalled();
  });

  it("saves a loaded proposal with its edited name and description in one modification save, never the plain save", async () => {
    actions["generation.saveModification"]!.mockResolvedValue({ ok: true, version: 3 });
    expect(document.body.querySelector("#recipe-name")).toBeNull();
    generations = [{ generationId: "run-1", runId: "run-1", state: "ready_to_review", proposal: PROPOSAL }];
    await rerender();
    await press("Load the proposal into the editor");
    expect((document.body.querySelector("#recipe-name") as HTMLInputElement).value).toBe("Short reel");
    expect((document.body.querySelector("#recipe-description") as HTMLTextAreaElement).value).toBe("A shorter reel");
    await fillInput("#recipe-name", "Very short reel");
    await fill("#recipe-description", "The shortest reel");
    await act(async () => (document.body.querySelector("form") as HTMLFormElement).requestSubmit());
    expect(actions["generation.saveModification"]).toHaveBeenCalledWith({
      instanceId: "p1", proposalRunId: "run-1", name: "Very short reel", description: "The shortest reel",
      technicalRecipe: { scenes: [] }, instructions: "Be calm and brief", constraints: ["No dialogue", "Short"],
    });
    expect(actions["validation.save"]).not.toHaveBeenCalled();
    expect(document.body.querySelector("#recipe-technical")).toBeNull();
  });

  it("shows what the loaded proposal changes against the pinned version, and follows the edits", async () => {
    generations = [{ generationId: "run-1", runId: "run-1", state: "ready_to_review", proposal: PROPOSAL }];
    await rerender();
    expect(document.body.querySelector('[aria-label="What changes"]')).toBeNull();
    await press("Load the proposal into the editor");
    const panel = () => document.body.querySelector('[aria-label="What changes"]') as HTMLElement;
    expect(panel().textContent).toMatch(/Be steady.*Be calm and brief/);
    expect(panel().textContent).toMatch(/Reel.*Short reel/);
    expect(panel().textContent).toMatch(/Constraint added.*Short/);
    expect(panel().querySelector("details")?.textContent).toContain("/scenes");
    await fill("#recipe-instructions", "Be steady");
    await fill("#recipe-technical", JSON.stringify({ scenes: [{ layout: "full" }] }));
    expect(panel().textContent).not.toContain("Be calm and brief");
    expect(panel().querySelector("details")?.textContent).toContain("/scenes/0/layout");
    await fill("#recipe-technical", "{ not json");
    expect(panel().textContent).toContain("not a valid JSON object");
  });

  it("shows the refusal when the recipe changed since the generation started", async () => {
    actions["generation.saveModification"]!.mockRejectedValue(new Error("The recipe changed since the generation started: start a new modification"));
    generations = [{ generationId: "run-1", runId: "run-1", state: "ready_to_review", proposal: PROPOSAL }];
    await rerender();
    await press("Load the proposal into the editor");
    await act(async () => (document.body.querySelector("form") as HTMLFormElement).requestSubmit());
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("The recipe changed since the generation started");
  });

  it("ignores a proposal that changes another recipe", async () => {
    generations = [{ generationId: "run-2", runId: "run-2", state: "ready_to_review", proposal: { ...PROPOSAL, startingRecipe: { recipeId: "rec-9", use: "modify" } } }];
    await rerender();
    expect(document.body.textContent).not.toContain("A proposal is ready");
  });

  it("says when the AI is preparing a proposal and why one failed", async () => {
    await fill("#recipe-ai-request", "Shorter");
    await press("Propose a change");
    generations = [{ generationId: "run-1", runId: "run-1", state: "in_progress" }];
    await rerender();
    expect(document.body.textContent).toContain("preparing a proposal");
    generations = [{ generationId: "run-1", runId: "run-1", state: "failed", reason: "technicalRecipe recipe.scenes: is required" }];
    await rerender();
    expect(document.body.textContent).toContain("No proposal: technicalRecipe recipe.scenes: is required");
  });

  it("shows the server's refusal to start", async () => {
    mutations["generation.start"]!.mockRejectedValue(new Error("Agent busy: it is working on another Run"));
    await fill("#recipe-ai-request", "Shorter");
    await press("Propose a change");
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Agent busy");
  });

  it("shows the server's text when the Project has no Recipe Agent", async () => {
    mutations["generation.start"]!.mockRejectedValue(new ConvexError({ code: "no_recipe_agent", message: "No active Recipe Agent in this Project: activate the Recipe Agent." }));
    await fill("#recipe-ai-request", "Shorter");
    await press("Propose a change");
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe("No active Recipe Agent in this Project: activate the Recipe Agent.");
  });
});
