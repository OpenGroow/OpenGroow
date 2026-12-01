import { describe, expect, it } from "vitest";
import { escapeKeys, unescapeKeys } from "./key-codec";

// The key codec (ADR-094): Convex refuses a stored or transported field name that starts with `$` or `_` (and a record
// key that is empty or not printable ASCII). The codec renames such keys, reversibly, so any JSON can cross.

// Convex's rule for a field name of a stored or transported value.
const convexAcceptsKey = (key: string) => key !== "" && !/^[$_]/.test(key) && /^[\x20-\x7e]+$/.test(key);
const keysOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap(keysOf) : value && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)]) : [];

describe("escapeKeys / unescapeKeys", () => {
  it("leaves a value without a problematic key exactly as it is", () => {
    const plain = { width: 1080, scenes: [{ layout: "split", "a b": [1, null, true] }], "x-y.z": "kept" };
    expect(escapeKeys(plain)).toEqual(plain);
  });

  it("renames the markers and the JSON Schema keywords, and gives them back", () => {
    const value = {
      prompt: { $generate: "Write a prompt" },
      image: { $recipeRef: "other", inputs: { _hidden: 1 } },
      schema: { $schema: "https://json-schema.org/draft/2020-12/schema", $id: "x", $anchor: "a", $comment: "c", $vocabulary: {}, $defs: { size: { enum: ["s"] } }, properties: { size: { $ref: "#/$defs/size" } } },
    };
    const escaped = escapeKeys(value);
    expect(keysOf(escaped).every(convexAcceptsKey)).toBe(true);
    expect(unescapeKeys(escaped)).toEqual(value);
  });

  it("does not confuse an escaped key with a key that already starts with the escape character", () => {
    const value = { "~$generate": 1, $generate: 2, "~": 3, "~~": 4, "": 5, "~%": 6 };
    const escaped = escapeKeys(value) as Record<string, unknown>;
    expect(Object.keys(escaped)).toHaveLength(6);
    expect(unescapeKeys(escaped)).toEqual(value);
  });

  it("handles empty, non-ASCII, percent and lone-surrogate keys", () => {
    const value = { "": 1, "prénom": 2, "日本": 3, "100%": 4, "%u0024": 5, "\ud800": 6, "tab\there": 7 };
    const escaped = escapeKeys(value);
    expect(keysOf(escaped).every(convexAcceptsKey)).toBe(true);
    expect(unescapeKeys(escaped)).toEqual(value);
  });

  it("does not touch string values, array order or primitives", () => {
    const value = { list: ["$generate", { $ref: "$x" }, [{ _a: "_b" }]], n: 1.5, z: null, t: false };
    expect(unescapeKeys(escapeKeys(value))).toEqual(value);
    expect(escapeKeys("$generate")).toBe("$generate");
    expect(escapeKeys(null)).toBeNull();
  });

  it("keeps the key order of an object", () => {
    const value = { b: 1, $a: 2, c: 3 };
    expect(Object.keys(unescapeKeys(escapeKeys(value)) as object)).toEqual(["b", "$a", "c"]);
  });

  it("does not mutate its input", () => {
    const value = { $generate: { _x: 1 } };
    escapeKeys(value);
    expect(value).toEqual({ $generate: { _x: 1 } });
  });

  it("round-trips any generated JSON (property test, seeded)", () => {
    let seed = 20260101;
    const random = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    const pick = <T,>(items: T[]) => items[Math.floor(random() * items.length)]!;
    const alphabet = ["$", "_", "~", "%", "u", "0", "a", "Z", " ", "-", ".", "/", "é", "日", "\ud800", "\n", "\\", '"'];
    const key = () => (random() < 0.15 ? pick(["$ref", "$defs", "$schema", "$generate", "$recipeRef", "_id", "__proto__", ""]) : Array.from({ length: Math.floor(random() * 6) }, () => pick(alphabet)).join(""));
    const json = (depth: number): unknown => {
      const kind = depth <= 0 ? Math.floor(random() * 4) : Math.floor(random() * 6);
      if (kind === 0) return null;
      if (kind === 1) return random() < 0.5;
      if (kind === 2) return Math.round(random() * 1000) / 10;
      if (kind === 3) return Array.from({ length: Math.floor(random() * 4) }, () => pick(alphabet)).join("");
      if (kind === 4) return Array.from({ length: Math.floor(random() * 4) }, () => json(depth - 1));
      const out: Record<string, unknown> = {};
      for (let i = 0, n = Math.floor(random() * 5); i < n; i += 1) Object.defineProperty(out, key(), { value: json(depth - 1), enumerable: true, writable: true, configurable: true });
      return out;
    };
    for (let i = 0; i < 2000; i += 1) {
      const value = json(4);
      const escaped = escapeKeys(value);
      expect(keysOf(escaped).every(convexAcceptsKey)).toBe(true);
      expect(unescapeKeys(escaped)).toStrictEqual(value);
      // And through JSON text, as a transport does.
      expect(unescapeKeys(JSON.parse(JSON.stringify(escaped)))).toStrictEqual(JSON.parse(JSON.stringify(value)));
    }
  });
});
