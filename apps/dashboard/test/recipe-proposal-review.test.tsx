/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecipeProposalReview } from "../src/components/recipe-proposal-review";
import type { Generation } from "../src/components/recipe-generation";

globalThis.PointerEvent ??= MouseEvent as typeof PointerEvent;
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const create = vi.fn();
const createFromProposal = vi.fn();
vi.mock("convex/react", () => ({
  useQuery: (key: string) =>
    key === "views.proposalSources" ? [{ sourceId: "src-1", title: "Example source" }] : key === "views.startingRecipeVersion" ? STARTING : key === "schemas.input" ? { schemaJson: SCHEMA_JSON, fingerprint: "sha256:example" } : key === "recipes.listTargets" ? [{ templateId: "@example/video-demo", templateName: "Video Demo", missionType: "make_post", label: "Post" }] : undefined,
  useMutation: () => create,
  useAction: () => createFromProposal,
}));
vi.mock("@convex/_generated/api", () => ({
  api: { production_recipes: { create: "recipes.create", listTargets: "recipes.listTargets" }, recipe_generation_node: { createFromProposal: "node.createFromProposal" }, recipe_generation_views: { proposalSources: "views.proposalSources", startingRecipeVersion: "views.startingRecipeVersion" }, mcp_tool_schemas: { effectiveInputSchema: "schemas.input" } },
}));
vi.mock("next/link", () => ({ default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) => <a href={href} className={className}>{children}</a> }));

// The Starting Recipe at its pinned version, as the review compares with it (ADR-104, #400).
const STARTING = { name: "Reaction", description: "A reaction", technicalRecipe: { scenes: [{ layout: "split" }] }, instructions: "Write a hook", constraints: ["short", "calm"] };
const SCHEMA_JSON = JSON.stringify({ properties: { scenes: { title: "Scenes", items: { properties: { layout: { title: "Scene layout" } } } } } });

const PROPOSAL = {
  name: "Reaction clip", description: "A reaction", templateId: "@example/video-demo", missionType: "make_post",
  instructions: "Write a hook", constraints: ["short"], sourceIds: ["src-1"], rationale: "It works",
};
const GENERATION: Generation = {
  generationId: "run-1", runId: "run-1", createdAt: 0, tryCount: 1, state: "ready_to_review", proposal: PROPOSAL,
  templateId: "@example/recipe", attempts: [{ runId: "run-1", status: "completed" }],
};

describe("RecipeProposalReview", () => {
  let container: HTMLDivElement;
  let root: Root;
  const onClose = vi.fn();
  beforeEach(() => {
    create.mockReset().mockResolvedValue(null);
    createFromProposal.mockReset();
    onClose.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const render = (generation: Generation | null) => act(async () => root.render(<RecipeProposalReview instanceId="p1" generation={generation} onClose={onClose} />));
  const submit = () => act(async () => (document.body.querySelector("form") as HTMLFormElement).requestSubmit());

  it("prefills the form and shows the rationale and linked Sources read-only", async () => {
    await render(GENERATION);
    expect((document.body.querySelector("#recipe-name") as HTMLInputElement).value).toBe("Reaction clip");
    expect((document.body.querySelector("#recipe-instructions") as HTMLTextAreaElement).value).toBe("Write a hook");
    // ADR-104: the Mission type is the Starting Recipe's, shown, not chosen.
    expect(document.body.querySelector("#recipe-target")).toBeNull();
    expect(document.body.textContent).toContain("Video Demo · Post");
    expect(document.body.textContent).toContain("It works");
    expect(document.body.querySelector('a[href="/projects/p1/sources/src-1"]')?.textContent).toBe("Example source");
  });

  it("creates the Recipe from the proposal's Run on save", async () => {
    await render(GENERATION);
    await submit();
    expect(create).toHaveBeenCalledWith({
      instanceId: "p1", templateId: "@example/video-demo", missionType: "make_post", name: "Reaction clip",
      description: "A reaction", instructions: "Write a hook", constraints: ["short"], proposalRunId: "run-1",
    });
  });

  it("shows the server error in the form and creates nothing on cancel", async () => {
    create.mockRejectedValue(new Error("A Production Recipe was already created"));
    await render(GENERATION);
    await submit();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("already created");
    create.mockClear();
    const cancel = Array.from(document.body.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Cancel")!;
    await act(async () => cancel.click());
    expect(create).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("says a proposal generated from an idea alone cites no Source", async () => {
    await render({ ...GENERATION, proposal: { ...PROPOSAL, sourceIds: [] } });
    expect(document.body.textContent).toContain("Generated from your idea, with no Source");
    expect(document.body.querySelector('a[href^="/projects/p1/sources/"]')).toBeNull();
  });

  it("opens a created proposal read-only with a link to the Recipe", async () => {
    await render({ ...GENERATION, state: "created", recipeId: "rec-1" });
    expect(document.body.querySelector("form")).toBeNull();
    expect(document.body.querySelector('a[href="/projects/p1/recipes/rec-1"]')).not.toBeNull();
    expect(document.body.textContent).toContain("It works");
  });

  describe("what changes against the Starting Recipe (ADR-104)", () => {
    const panel = () => document.body.querySelector('[aria-label="What changes"]') as HTMLElement;
    const fillName = (value: string) =>
      act(async () => {
        const field = document.body.querySelector("#recipe-name") as HTMLInputElement;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });

    it("shows, above the form, what the proposal changes against the pinned version, technical values labelled from the schema", async () => {
      await render({ ...GENERATION, proposal: { ...PROPOSAL, technicalRecipe: { scenes: [{ layout: "full" }] } } });
      expect(panel().compareDocumentPosition(document.body.querySelector("#recipe-name")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(panel().textContent).toContain("Scenes › Item 1 › Scene layout");
      expect(panel().textContent).toMatch(/Reaction.*Reaction clip/);
      expect(panel().textContent).toMatch(/Constraint removed.*calm/);
    });

    it("follows the form as the user edits it", async () => {
      await render(GENERATION);
      await fillName("Reaction");
      expect(panel().textContent).not.toContain("Reaction clip");
      expect(Array.from(panel().querySelectorAll("[data-label]")).map((l) => l.textContent)).not.toContain("Name");
    });
  });

  describe("a proposal with a Technical Recipe (ADR-092)", () => {
    const TECHNICAL = { scenes: [{ layout: "full" }] };
    const WITH_TECHNICAL: Generation = { ...GENERATION, proposal: { ...PROPOSAL, technicalRecipe: TECHNICAL } };

    const technicalField = () => document.body.querySelector("#recipe-technical") as HTMLTextAreaElement;
    const editTechnical = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(technicalField(), value);
        technicalField().dispatchEvent(new Event("input", { bubbles: true }));
      });
    const panel = () => document.body.querySelector('[aria-label="What changes"]') as HTMLElement;

    it("opens the Technical Recipe as editable JSON and saves nothing until the owner saves", async () => {
      await render(WITH_TECHNICAL);
      expect(JSON.parse(technicalField().value)).toEqual(TECHNICAL);
      expect(technicalField().readOnly).toBe(false);
      expect(create).not.toHaveBeenCalled();
      expect(createFromProposal).not.toHaveBeenCalled();
    });

    it("saves the Technical Recipe as the owner edited it, and the changes panel follows the edit", async () => {
      createFromProposal.mockResolvedValue({ ok: true, version: 1, fingerprint: "sha256:example", recipeId: "rec-9" });
      await render(WITH_TECHNICAL);
      expect(panel().textContent).toContain("Scenes › Item 1 › Scene layout");
      await editTechnical(JSON.stringify({ scenes: [{ layout: "split" }] }));
      expect(panel().textContent).not.toContain("Scene layout");
      await editTechnical(JSON.stringify({ scenes: [{ layout: "grid" }] }));
      expect(panel().textContent).toMatch(/Scene layout.*split.*grid/);
      await submit();
      expect(createFromProposal).toHaveBeenCalledWith(expect.objectContaining({ technicalRecipe: { scenes: [{ layout: "grid" }] } }));
    });

    it("refuses a Technical Recipe that is not a JSON object, and saves nothing", async () => {
      await render(WITH_TECHNICAL);
      await editTechnical("{ not json");
      expect(panel().textContent).toContain("not a valid JSON object");
      await submit();
      expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("not valid JSON");
      await editTechnical("[1]");
      await submit();
      expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("must be a JSON object");
      expect(createFromProposal).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    });

    it("creates the recipe through the validating action, tied to the proposal's Run", async () => {
      createFromProposal.mockResolvedValue({ ok: true, version: 1, fingerprint: "sha256:example", recipeId: "rec-9" });
      await render(WITH_TECHNICAL);
      await submit();
      expect(createFromProposal).toHaveBeenCalledWith({
        instanceId: "p1", proposalRunId: "run-1", templateId: "@example/video-demo", missionType: "make_post", name: "Reaction clip",
        description: "A reaction", technicalRecipe: TECHNICAL, instructions: "Write a hook", constraints: ["short"],
      });
      expect(create).not.toHaveBeenCalled();
    });

    it("keeps the form open and shows the schema validation error", async () => {
      createFromProposal.mockResolvedValue({ ok: false, kind: "rejected", message: "The recipe is not valid", issues: [] });
      await render(WITH_TECHNICAL);
      await submit();
      expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("The recipe is not valid");
      expect(document.body.querySelector("form")).not.toBeNull();
    });
  });
});
