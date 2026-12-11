import { describe, expect, it } from "vitest";
import { applyTechnicalRecipeChanges, recipeDifference, isSameContent, isSameRecipe } from "./recipe-changes";

const recipe = { style: { tone: "calm", colors: ["red", "blue"] }, scenes: [{ text: "Hello" }, { text: "Bye" }], duration: 10 };

describe("applyTechnicalRecipeChanges", () => {
  it("replaces existing values and leaves everything else as it was", () => {
    const result = applyTechnicalRecipeChanges(recipe, { "/style/tone": "bold", "/scenes/1/text": "See you", "/duration": 15 });
    expect(result).toEqual({
      ok: true,
      technicalRecipe: { style: { tone: "bold", colors: ["red", "blue"] }, scenes: [{ text: "Hello" }, { text: "See you" }], duration: 15 },
    });
    expect(recipe.style.tone).toBe("calm");
  });

  it("adds a key under an existing object and replaces a whole array", () => {
    const result = applyTechnicalRecipeChanges(recipe, { "/style/font": "Serif", "/style/colors": ["green"] });
    expect(result).toEqual({ ok: true, technicalRecipe: { ...recipe, style: { tone: "calm", colors: ["green"], font: "Serif" } } });
  });

  it("refuses a missing parent, a new key under a non-object, an out-of-range index and overlapping entries, with a reason per pointer", () => {
    const result = applyTechnicalRecipeChanges(recipe, {
      "/music/track": "a.mp3",
      "/duration/unit": "s",
      "/scenes/2": { text: "Again" },
      "/style": { tone: "bold" },
      "/style/tone": "bold",
    });
    expect(result.ok).toBe(false);
    const problems = result.ok ? [] : result.problems;
    expect(problems.find((p) => p.startsWith("/music/track:"))).toMatch(/parent does not exist/);
    expect(problems.find((p) => p.startsWith("/duration/unit:"))).toMatch(/not an object/);
    expect(problems.find((p) => p.startsWith("/scenes/2:"))).toMatch(/2 element/);
    expect(problems.find((p) => p.startsWith("/style:"))).toMatch(/overlaps \/style\/tone/);
    expect(problems.find((p) => p.startsWith("/style/tone:"))).toMatch(/overlaps \/style\b/);
  });

  it("refuses a pointer that is not a JSON Pointer and an array append", () => {
    const result = applyTechnicalRecipeChanges(recipe, { duration: 5, "/scenes/-": { text: "x" } });
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.problems).toHaveLength(2);
  });

  it("does not treat a sibling sharing a prefix as an overlap", () => {
    const result = applyTechnicalRecipeChanges({ a: 1, ab: 2 }, { "/a": 3, "/ab": 4 });
    expect(result).toEqual({ ok: true, technicalRecipe: { a: 3, ab: 4 } });
  });
});

const starting = {
  name: "Letter video",
  description: "A letter read aloud",
  technicalRecipe: recipe,
  instructions: "Keep it warm.",
  constraints: ["No brand names", "Under 30 seconds"],
};

describe("recipeDifference", () => {
  it("is empty for the same recipe, ignoring blank constraints and surrounding whitespace", () => {
    const same = { ...starting, name: " Letter  video ", instructions: "Keep it warm.\n", constraints: ["No brand names ", "", "Under 30 seconds"] };
    expect(recipeDifference(starting, same)).toEqual({ technicalRecipe: [], constraints: { added: [], removed: [] } });
    expect(isSameRecipe(starting, same)).toBe(true);
  });

  it("lists every changed field: technical values by pointer, editorial fields before and after, constraints added and removed", () => {
    const after = {
      name: "Postcard video",
      description: "A postcard read aloud",
      technicalRecipe: { ...recipe, style: { tone: "bold", colors: ["red", "blue"], font: "Serif" }, scenes: [{ text: "Hello" }], duration: 10 },
      instructions: "Keep it short.",
      constraints: ["No brand names", "Under 15 seconds"],
    };
    expect(recipeDifference(starting, after)).toEqual({
      technicalRecipe: [
        { pointer: "/style/tone", before: "calm", after: "bold" },
        { pointer: "/style/font", after: "Serif" },
        { pointer: "/scenes", before: [{ text: "Hello" }, { text: "Bye" }], after: [{ text: "Hello" }] },
      ],
      name: { before: "Letter video", after: "Postcard video" },
      description: { before: "A letter read aloud", after: "A postcard read aloud" },
      instructions: { before: "Keep it warm.", after: "Keep it short." },
      constraints: { added: ["Under 15 seconds"], removed: ["Under 30 seconds"] },
    });
    expect(isSameRecipe(starting, after)).toBe(false);
  });

  it("sees an editorial change alone, and an array element changed in place", () => {
    expect(isSameRecipe(starting, { ...starting, description: "Another angle" })).toBe(false);
    expect(recipeDifference(starting, { ...starting, technicalRecipe: { ...recipe, scenes: [{ text: "Hi" }, { text: "Bye" }] } }).technicalRecipe).toEqual([
      { pointer: "/scenes/0/text", before: "Hello", after: "Hi" },
    ]);
  });

  it("escapes pointer tokens and notices a removed key", () => {
    expect(recipeDifference({ ...starting, technicalRecipe: { "a/b": 1, c: 2 } }, { ...starting, technicalRecipe: { "a/b": 3 } }).technicalRecipe).toEqual([
      { pointer: "/a~1b", before: 1, after: 3 },
      { pointer: "/c", before: 2 },
    ]);
  });
});

describe("isSameContent", () => {
  const { name: _name, description: _description, ...content } = starting;

  it("compares a version's content only: the Technical Recipe, the instructions and the constraints, normalised", () => {
    expect(isSameContent(content, { ...content, instructions: "Keep it warm.\n", constraints: ["No brand names ", "", "Under 30 seconds"] })).toBe(true);
    expect(isSameContent(content, { ...content, constraints: ["No brand names"] })).toBe(false);
    expect(isSameContent(content, { ...content, technicalRecipe: { ...recipe, duration: 15 } })).toBe(false);
  });

  it("takes an absent Technical Recipe as an empty one", () => {
    expect(isSameContent({ instructions: "a", constraints: [] }, { technicalRecipe: {}, instructions: "a", constraints: [] })).toBe(true);
  });
});
