import { describe, expect, it } from "vitest";
import { findMarkers, markerKind, markerLiteralAmbiguity } from "./recipe-markers";

describe("markerKind", () => {
  it("recognises exactly the two closed shapes", () => {
    expect(markerKind({ type: "generate", prompt: "A calm hook" })).toBe("generate");
    expect(markerKind({ type: "recipeRef", ref: "hook-1" })).toBe("recipeRef");
  });

  it.each([
    ["an extra key", { type: "generate", prompt: "x", slot: "main" }],
    ["a missing key", { type: "generate" }],
    ["the wrong second key", { type: "generate", ref: "x" }],
    ["the other kind's key", { type: "recipeRef", prompt: "x" }],
    ["a non-string prompt", { type: "generate", prompt: 1 }],
    ["a non-string ref", { type: "recipeRef", ref: { id: 1 } }],
    ["another type", { type: "video", prompt: "x" }],
    ["a native union member", { type: "video", slot: "main", source: { type: "url", url: "https://example.com/a.mp4" } }],
    ["an array", ["generate", "x"]],
    ["null", null],
    ["a string", "generate"],
  ])("does not recognise %s", (_label, value) => {
    expect(markerKind(value)).toBeUndefined();
  });
});

describe("findMarkers", () => {
  it("lists the markers with a JSON Pointer, and never looks inside one", () => {
    const recipe = {
      prompt: { type: "generate", prompt: "x" },
      scenes: [{ elements: [{ type: "video", slot: "a" }, { clip: { type: "recipeRef", ref: "r~1/2" } }] }],
      nested: { type: "generate", prompt: "y", extra: { type: "generate", prompt: "z" } },
    };
    expect(findMarkers(recipe)).toEqual([
      { pointer: "/prompt", kind: "generate", value: { type: "generate", prompt: "x" } },
      { pointer: "/scenes/0/elements/1/clip", kind: "recipeRef", value: { type: "recipeRef", ref: "r~1/2" } },
      { pointer: "/nested/extra", kind: "generate", value: { type: "generate", prompt: "z" } },
    ]);
  });
});

const hook = { type: "generate", prompt: "A calm hook" };

describe("markerLiteralAmbiguity", () => {
  it("accepts a marker where the schema forbids that literal shape (a string location)", () => {
    const schema = { type: "object", properties: { prompt: { type: "string" } }, additionalProperties: false };
    expect(markerLiteralAmbiguity(schema, { prompt: hook })).toBeUndefined();
  });

  it("accepts a marker at an object location whose schema closes the shape", () => {
    const schema = {
      type: "object",
      properties: { clip: { type: "object", properties: { type: { const: "video" }, slot: { type: "string" } }, required: ["type", "slot"], additionalProperties: false } },
    };
    expect(markerLiteralAmbiguity(schema, { clip: { type: "recipeRef", ref: "hook-1" } })).toBeUndefined();
  });

  it("never mistakes a native union member for a marker", () => {
    const schema = {
      type: "object",
      properties: {
        element: {
          oneOf: [
            { type: "object", properties: { type: { const: "video" }, slot: { type: "string" }, source: { type: "object" } }, required: ["type", "slot", "source"], additionalProperties: false },
            { type: "object", properties: { type: { const: "text" }, text: { type: "string" } }, required: ["type", "text"], additionalProperties: false },
          ],
        },
      },
    };
    const recipe = { element: { type: "video", slot: "main", source: { type: "url" } } };
    expect(findMarkers(recipe)).toEqual([]);
    expect(markerLiteralAmbiguity(schema, recipe)).toBeUndefined();
  });

  it("refuses a marker where a oneOf branch accepts exactly that literal", () => {
    const schema = {
      type: "object",
      properties: {
        prompt: {
          oneOf: [
            { type: "string" },
            { type: "object", properties: { type: { enum: ["generate", "other"] }, prompt: { type: "string" } }, required: ["type", "prompt"], additionalProperties: false },
          ],
        },
      },
    };
    const found = markerLiteralAmbiguity(schema, { prompt: hook });
    expect(found).toMatchObject({ pointer: "/prompt", kind: "generate" });
    expect(found?.message).toContain("/prompt");
    expect(found?.message).toMatch(/also accepts a literal object/);
  });

  it("refuses with anyOf and a const type, for both marker kinds", () => {
    const branch = (kind: string, key: string) => ({ type: "object", properties: { type: { const: kind }, [key]: { type: "string" } }, required: ["type", key] });
    expect(markerLiteralAmbiguity({ properties: { a: { anyOf: [{ type: "null" }, branch("generate", "prompt")] } } }, { a: hook })).toMatchObject({ pointer: "/a" });
    expect(markerLiteralAmbiguity({ properties: { a: { anyOf: [branch("recipeRef", "ref")] } } }, { a: { type: "recipeRef", ref: "r" } })).toMatchObject({ pointer: "/a", kind: "recipeRef" });
  });

  it("refuses a free-form object location (additionalProperties open, or any value)", () => {
    expect(markerLiteralAmbiguity({ type: "object", properties: { options: { type: "object" } } }, { options: hook })).toMatchObject({ pointer: "/options" });
    expect(markerLiteralAmbiguity({ type: "object", properties: { options: { type: "object", additionalProperties: true } } }, { options: hook })).toMatchObject({ pointer: "/options" });
    expect(markerLiteralAmbiguity({ type: "object", properties: { options: {} } }, { options: hook })).toMatchObject({ pointer: "/options" });
    expect(markerLiteralAmbiguity({ type: "object", properties: { options: true } }, { options: hook })).toMatchObject({ pointer: "/options" });
    expect(markerLiteralAmbiguity({ type: "object", properties: { options: { type: "object", additionalProperties: { type: "string" } } } }, { options: hook })).toMatchObject({ pointer: "/options" });
  });

  it("refuses an open object schema where the marker sits under an unlisted key", () => {
    expect(markerLiteralAmbiguity({ type: "object", properties: { a: { type: "string" } } }, { extra: hook })).toMatchObject({ pointer: "/extra" });
  });

  it("does not refuse when additionalProperties forbids the unlisted key or types it as something else", () => {
    expect(markerLiteralAmbiguity({ type: "object", properties: { a: { type: "string" } }, additionalProperties: false }, { extra: hook })).toBeUndefined();
    expect(markerLiteralAmbiguity({ type: "object", additionalProperties: { type: "string" } }, { extra: hook })).toBeUndefined();
  });

  it("follows local $ref into $defs and definitions", () => {
    const withDefs = (key: "$defs" | "definitions") => ({
      type: "object",
      properties: { clip: { $ref: `#/${key}/clip` } },
      [key]: { clip: { type: "object", properties: { type: { type: "string", enum: ["generate"] }, prompt: { type: "string" } }, additionalProperties: false } },
    });
    expect(markerLiteralAmbiguity(withDefs("$defs"), { clip: hook })).toMatchObject({ pointer: "/clip" });
    expect(markerLiteralAmbiguity(withDefs("definitions"), { clip: hook })).toMatchObject({ pointer: "/clip" });
    const closed = { type: "object", properties: { clip: { $ref: "#/$defs/clip" } }, $defs: { clip: { type: "string" } } };
    expect(markerLiteralAmbiguity(closed, { clip: hook })).toBeUndefined();
  });

  it("walks items, prefixItems and allOf down to the marker", () => {
    const schema = {
      type: "object",
      properties: { scenes: { type: "array", items: { allOf: [{ type: "object", properties: { clip: { type: "object" } } }] } } },
    };
    expect(markerLiteralAmbiguity(schema, { scenes: [{}, { clip: hook }] })).toMatchObject({ pointer: "/scenes/1/clip" });
    const tuple = { type: "array", prefixItems: [{ type: "string" }, { type: "object" }] };
    expect(markerLiteralAmbiguity(tuple, [hook, hook])).toMatchObject({ pointer: "/1" });
  });

  it("does not refuse when a location cannot be resolved", () => {
    expect(markerLiteralAmbiguity({ properties: { a: { $ref: "#/$defs/missing" } } }, { a: hook })).toBeUndefined();
    expect(markerLiteralAmbiguity({ properties: { a: { $ref: "https://example.com/schema.json" } } }, { a: hook })).toBeUndefined();
    expect(markerLiteralAmbiguity({ properties: { a: { not: { type: "string" } } } }, { a: hook })).toBeUndefined();
    expect(markerLiteralAmbiguity({ properties: { a: { if: { type: "string" }, then: { type: "string" } } } }, { a: hook })).toBeUndefined();
  });

  it("does not loop on a recursive schema", () => {
    const schema = { $ref: "#/$defs/node", $defs: { node: { type: "object", properties: { child: { $ref: "#/$defs/node" } } } } };
    expect(markerLiteralAmbiguity(schema, { child: { child: { child: hook } } })).toMatchObject({ pointer: "/child/child/child" });
    const cyc = { $ref: "#/$defs/a", $defs: { a: { $ref: "#/$defs/b" }, b: { $ref: "#/$defs/a" } } };
    expect(markerLiteralAmbiguity(cyc, hook)).toBeUndefined();
  });

  it("does not refuse when the schema is not an object or the recipe has no marker", () => {
    expect(markerLiteralAmbiguity(undefined, { a: hook })).toBeUndefined();
    expect(markerLiteralAmbiguity("nonsense", { a: hook })).toBeUndefined();
    expect(markerLiteralAmbiguity({ type: "object" }, { a: 1, b: { type: "video" } })).toBeUndefined();
  });

  it("checks the actual marker against const, enum and required of a branch", () => {
    const strict = (prompt: string) => ({ properties: { a: { type: "object", properties: { type: { const: "generate" }, prompt: { const: prompt } }, required: ["type", "prompt"], additionalProperties: false } } });
    expect(markerLiteralAmbiguity(strict("A calm hook"), { a: hook })).toMatchObject({ pointer: "/a" });
    expect(markerLiteralAmbiguity(strict("another"), { a: hook })).toBeUndefined();
    const needsMore = { properties: { a: { type: "object", required: ["type", "prompt", "slot"] } } };
    expect(markerLiteralAmbiguity(needsMore, { a: hook })).toBeUndefined();
    const countBound = { properties: { a: { type: "object", maxProperties: 1 } } };
    expect(markerLiteralAmbiguity(countBound, { a: hook })).toBeUndefined();
  });
});
