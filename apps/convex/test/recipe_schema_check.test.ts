import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRecipeAgainstSchema } from "../recipe_schema_check_node";

// Ajv validation of a Technical Recipe against an Effective Tool Schema (ADR-094, #282). Pure: the Convex action wiring is
// tested in recipe_save_check.test.ts. The recorded schemas are the real answer of a native video MCP.

type Tool = { name: string; inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown> };
const pages = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/mcp/recordings/native-video.json"), "utf8")) as { tools: Tool[] }[];
const tools = pages.flatMap((page) => page.tools);
const produce = tools.find((tool) => tool.name === "produce_video")!;

const issuesOf = (result: ReturnType<typeof checkRecipeAgainstSchema>) => (!result.ok && result.kind === "rejected" ? result.issues : []);
const pathsOf = (result: ReturnType<typeof checkRecipeAgainstSchema>) => issuesOf(result).map((issue) => issue.path);
const SCENE = { duration: 3, layout: { type: "single" }, elements: [{ type: "video", slot: "main", source: { type: "existing", url: "https://example.com/a.mp4" } }] };
const INJECTED = { injected: ["/idempotencyKey"] };
const marker = (prompt = "write") => ({ type: "generate", prompt });

describe("a Recipe of fixed values, against the recorded produce tool input schema", () => {
  it("refuses a wrong value with the JSON Pointer of that value", () => {
    const result = checkRecipeAgainstSchema(produce.inputSchema, { canvas: { aspectRatio: "5:1" }, scenes: [SCENE] });
    expect(result.ok).toBe(false);
    expect(pathsOf(result)).toContain("/canvas/aspectRatio");
  });

  it("refuses an unknown layout type", () => {
    const result = checkRecipeAgainstSchema(produce.inputSchema, { canvas: { aspectRatio: "9:16" }, scenes: [{ layout: { type: "nope" } }] });
    expect(result.ok).toBe(false);
    expect(pathsOf(result).some((path) => path.startsWith("/scenes/0/layout"))).toBe(true);
  });

  it("refuses an empty scene list", () => {
    expect(pathsOf(checkRecipeAgainstSchema(produce.inputSchema, { canvas: { aspectRatio: "9:16" }, scenes: [] }))).toContain("/scenes");
  });
});

describe("the idempotency key", () => {
  it("is required by the recorded schema, and its absence is no fault of a Recipe when OpenGroow injects it", () => {
    const recipe = { canvas: { aspectRatio: "9:16" }, scenes: [SCENE] };
    expect(pathsOf(checkRecipeAgainstSchema(produce.inputSchema, recipe))).toEqual(["/idempotencyKey"]);
    expect(checkRecipeAgainstSchema(produce.inputSchema, recipe, INJECTED).ok).toBe(true);
  });

  it("checks a discriminated union before the Run supplies its key", () => {
    const branch = (kind: string) => ({
      type: "object",
      properties: { kind: { const: kind }, title: { type: "string" }, idempotencyKey: { type: "string" } },
      required: ["kind", "title", "idempotencyKey"],
      additionalProperties: false,
    });
    const schema = { oneOf: [branch("text"), branch("clip")] };
    const recipe = { kind: "clip", title: marker() };
    expect(checkRecipeAgainstSchema(schema, recipe, INJECTED)).toEqual({ ok: true });
    expect(checkRecipeAgainstSchema(schema, { ...recipe, kind: "other" }, INJECTED).ok).toBe(false);
    expect(recipe).not.toHaveProperty("idempotencyKey");
  });
});

describe("pointers", () => {
  it("names the pointer of a missing required property and of an extra one", () => {
    const schema = { type: "object", properties: { a: { type: "string" }, n: { type: "object", properties: { b: { type: "integer" } }, required: ["b"], additionalProperties: false } }, required: ["a"] };
    expect(pathsOf(checkRecipeAgainstSchema(schema, { n: { c: 1 } })).sort()).toEqual(["/a", "/n/b", "/n/c"]);
  });
});

describe("validation never changes the data", () => {
  it("leaves the Recipe byte-identical: no default applied, no coercion, no property removed", () => {
    const schema = {
      type: "object",
      properties: { fps: { type: "number", default: 30 }, size: { type: "integer" }, tag: { type: "string" } },
      additionalProperties: false,
    };
    const recipe = { size: "12", extra: true };
    const before = JSON.stringify(recipe);
    const result = checkRecipeAgainstSchema(schema, recipe);
    expect(JSON.stringify(recipe)).toBe(before);
    expect(pathsOf(result).sort()).toEqual(["/extra", "/size"]);
  });

  it("leaves a Recipe with generate markers byte-identical too", () => {
    const schema = { type: "object", properties: { title: { type: "string" }, fps: { type: "number", default: 30 } }, required: ["title"] };
    const recipe = { title: marker("A title") };
    const before = JSON.stringify(recipe);
    expect(checkRecipeAgainstSchema(schema, recipe).ok).toBe(true);
    expect(JSON.stringify(recipe)).toBe(before);
  });
});

describe("a Recipe with generate markers", () => {
  const schema = {
    type: "object",
    properties: {
      title: { type: "string", minLength: 3 },
      count: { type: "integer", minimum: 1 },
      style: { enum: ["calm", "loud"] },
      fixed: { type: "string" },
    },
    required: ["title", "fixed"],
    additionalProperties: false,
  };

  it("validates its fixed structure without the generated values existing", () => {
    expect(checkRecipeAgainstSchema(schema, { title: marker(), count: marker(), style: marker(), fixed: "x" }).ok).toBe(true);
  });

  it("still refuses a wrong fixed value or a missing fixed property next to markers", () => {
    expect(pathsOf(checkRecipeAgainstSchema(schema, { title: marker(), fixed: 4 }))).toEqual(["/fixed"]);
    expect(pathsOf(checkRecipeAgainstSchema(schema, { title: marker() }))).toEqual(["/fixed"]);
  });

  it("accepts a marker inside a oneOf union whose branch a fixed discriminant chooses", () => {
    const union = {
      type: "object",
      properties: {
        layout: {
          oneOf: [
            { type: "object", properties: { type: { const: "a" }, text: { type: "string" } }, required: ["type", "text"], additionalProperties: false },
            { type: "object", properties: { type: { const: "b" }, n: { type: "integer" } }, required: ["type", "n"], additionalProperties: false },
          ],
        },
      },
    };
    expect(checkRecipeAgainstSchema(union, { layout: { type: "b", n: marker() } }).ok).toBe(true);
    expect(checkRecipeAgainstSchema(union, { layout: { type: "c", n: marker() } }).ok).toBe(false);
  });

  it("works against the recorded schema: a marker for the canvas ratio is accepted, a fixed wrong one is not", () => {
    const withMarker = checkRecipeAgainstSchema(produce.inputSchema, { canvas: { aspectRatio: marker() }, scenes: [SCENE] }, INJECTED);
    expect(pathsOf(withMarker)).not.toContain("/canvas/aspectRatio");
    expect(withMarker.ok).toBe(true);
    const wrong = checkRecipeAgainstSchema(produce.inputSchema, { canvas: { aspectRatio: "5:1" }, scenes: [SCENE] }, INJECTED);
    expect(pathsOf(wrong)).toContain("/canvas/aspectRatio");
  });
});

describe("dialects", () => {
  it("validates a Draft-07 schema with its own instance (definitions, $ref)", () => {
    const schema = {
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      definitions: { size: { enum: ["s", "m"] } },
      properties: { size: { $ref: "#/definitions/size" } },
    };
    expect(checkRecipeAgainstSchema(schema, { size: "m" }).ok).toBe(true);
    expect(pathsOf(checkRecipeAgainstSchema(schema, { size: "xl" }))).toEqual(["/size"]);
  });

  it("takes 2020-12 when the schema names no dialect", () => {
    const schema = { type: "object", properties: { list: { type: "array", prefixItems: [{ type: "string" }], items: false } } };
    expect(checkRecipeAgainstSchema(schema, { list: ["a"] }).ok).toBe(true);
    expect(checkRecipeAgainstSchema(schema, { list: ["a", "b"] }).ok).toBe(false);
  });

  it("reports a dialect it does not support as an error, not as a refused Recipe", () => {
    expect(checkRecipeAgainstSchema({ $schema: "http://json-schema.org/draft-04/schema#", type: "object" }, {})).toMatchObject({ ok: false, kind: "error" });
  });

  it("reports a schema that cannot be compiled as an error", () => {
    expect(checkRecipeAgainstSchema({ type: "object", properties: { a: { $ref: "#/$defs/missing" } } }, {})).toMatchObject({ ok: false, kind: "error" });
  });

  it("compiles every recorded input and output schema (2020-12, root oneOf success|error unions) and can run it twice", () => {
    for (const tool of tools) {
      for (const schema of [tool.inputSchema, tool.outputSchema]) {
        if (!schema) continue;
        for (let run = 0; run < 2; run += 1) {
          const result = checkRecipeAgainstSchema(structuredClone(schema), {});
          expect(result.ok || result.kind === "rejected", `${tool.name} run ${run}`).toBe(true);
        }
      }
    }
  });
});

describe("a constraint over several values", () => {
  const list = (extra: object) => ({ type: "object", properties: { tags: { type: "array", items: { type: "string" }, ...extra } } });
  const generated = { generated: ["/tags/0", "/tags/1"], resolved: true };

  it("says nothing of a Recipe when it rests on a value not written yet", () => {
    expect(checkRecipeAgainstSchema(list({ uniqueItems: true }), { tags: [marker(), marker()] })).toEqual({ ok: true });
    expect(checkRecipeAgainstSchema(list({ not: { const: ["x", "x"] } }), { tags: [marker(), marker()] })).toEqual({ ok: true });
    const conditional = {
      type: "object", properties: { kind: { type: "string" }, extra: { type: "string" } },
      if: { properties: { kind: { const: "x" } } }, then: { required: ["extra"] },
    };
    expect(checkRecipeAgainstSchema(conditional, { kind: marker() })).toEqual({ ok: true });
    expect(pathsOf(checkRecipeAgainstSchema(conditional, { kind: "x" }))).toContain("/extra");
  });

  it("still refuses duplicate fixed values", () => {
    expect(pathsOf(checkRecipeAgainstSchema(list({ uniqueItems: true }), { tags: ["a", "a", marker()] }))).toEqual(["/tags"]);
  });

  it("is the Agent's when its values cause it, the Recipe's otherwise", () => {
    const schema = list({ uniqueItems: true });
    expect(checkRecipeAgainstSchema(schema, { tags: ["a", "a"] }, generated)).toMatchObject({ attribution: { fixed: [], generated: [{ path: "/tags" }] } });
    expect(checkRecipeAgainstSchema(schema, { tags: ["b", "c", "a", "a"] }, generated)).toMatchObject({ attribution: { generated: [], fixed: [{ path: "/tags" }] } });
  });
});
