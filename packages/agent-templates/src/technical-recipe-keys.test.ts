import { describe, expect, it } from "vitest";
import { findUnstorableKey, technicalRecipeKeyProblem } from "./technical-recipe-keys";

describe("findUnstorableKey", () => {
  it("accepts a recipe whose keys Convex can store", () => {
    expect(findUnstorableKey({ canvas: { width: 1080 }, scenes: [{ elements: [{ type: "video", "with space": 1, "a-b.c": 2 }] }] })).toBeUndefined();
    expect(findUnstorableKey({})).toBeUndefined();
    expect(findUnstorableKey("text")).toBeUndefined();
    expect(findUnstorableKey([1, { a: 1 }])).toBeUndefined();
  });

  it("allows a `_` or `$` inside a key: only the first character is reserved", () => {
    expect(findUnstorableKey({ a_b: 1, a$: 2, x: { snake_case: true } })).toBeUndefined();
  });

  it.each([
    ["a leading underscore", "_meta"],
    ["a leading dollar", "$ref"],
    ["an empty key", ""],
    ["a non-ASCII character", "café"],
    ["a control character", "a\tb"],
    ["DEL", "a\u007fb"],
    ["an emoji", "😀"],
    ["a key longer than 1024 characters", "k".repeat(1025)],
  ])("refuses %s", (_label, key) => {
    const found = findUnstorableKey({ scenes: [{ meta: { [key]: 1 } }] });
    expect(found?.key).toBe(key);
    expect(found?.pointer.startsWith("/scenes/0/meta/")).toBe(true);
  });

  it("accepts a key of exactly 1024 printable characters and a key holding a space", () => {
    expect(findUnstorableKey({ [`k${"x".repeat(1023)}`]: 1, "a b": 2 })).toBeUndefined();
  });

  it("gives a JSON Pointer to the key, array indexes included, and the first one in document order", () => {
    expect(findUnstorableKey({ scenes: [{}, { elements: [{ meta: { _x: 1 } }] }], z: { $y: 1 } })?.pointer).toBe("/scenes/1/elements/0/meta/_x");
    expect(findUnstorableKey({ _a: 1 })?.pointer).toBe("/_a");
    expect(findUnstorableKey({ a: { "": 1 } })?.pointer).toBe("/a/");
  });

  it("escapes ~ and / in the pointer (RFC 6901)", () => {
    expect(findUnstorableKey({ "a/b": { "c~d": { _x: 1 } } })?.pointer).toBe("/a~1b/c~0d/_x");
    expect(findUnstorableKey({ "~0": { "~1/": { $k: 1 } } })?.pointer).toBe("/~00/~01~1/$k");
    expect(findUnstorableKey({ a: { "_a/b~": 1 } })?.pointer).toBe("/a/_a~1b~0");
  });

  it("finds a key under an array of arrays", () => {
    expect(findUnstorableKey({ a: [[{ $x: 1 }]] })?.pointer).toBe("/a/0/0/$x");
  });
});

describe("technicalRecipeKeyProblem", () => {
  it("names the field, the pointer and the key", () => {
    expect(technicalRecipeKeyProblem({ scenes: [{ elements: [{ meta: { _x: 1 } }] }] })).toBe(
      'technicalRecipe /scenes/0/elements/0/meta/_x: key "_x" cannot be stored by Convex (MVP limitation: a key must not be empty, start with "$" or "_", or hold a character outside printable ASCII)',
    );
  });

  it("is undefined for a storable recipe", () => {
    expect(technicalRecipeKeyProblem({ a: 1 })).toBeUndefined();
  });

  it("uses the given field name", () => {
    expect(technicalRecipeKeyProblem({ $a: 1 }, "recipe")).toMatch(/^recipe \/\$a: key "\$a" cannot be stored/);
  });
});
