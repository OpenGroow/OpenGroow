import { describe, expect, it } from "vitest";
import { jsonSchemaProblem } from "./json-schema-structure.js";
import { validateWithImages as validatePackage } from "./__fixtures__/with-images.js";
import { readClawPackageFixture, withFile } from "./__fixtures__/claw-package.js";

// The Schema Override check must accept what real servers and authors write in the two dialects MCP servers emit today,
// JSON Schema Draft-07 and 2020-12 (ADR-094, #272), and refuse a document that is not a schema. It checks structure only:
// it never resolves a reference, and it never changes the document it reads.

const DRAFT_07 = "http://json-schema.org/draft-07/schema#";
const DRAFT_2020 = "https://json-schema.org/draft/2020-12/schema";

const draft07Union = {
  $schema: DRAFT_07,
  type: "object",
  definitions: {
    size: { type: "string", enum: ["s", "m"] },
    point: { type: "array", items: [{ type: "number" }, { type: "number" }], additionalItems: false },
  },
  oneOf: [
    { type: "object", properties: { type: { const: "image" }, size: { $ref: "#/definitions/size" } }, required: ["type"], additionalProperties: false },
    { type: "object", properties: { type: { const: "video" }, at: { $ref: "#/definitions/point" } }, required: ["type"], dependencies: { at: ["type"] } },
  ],
};
const draft2020Union = {
  $schema: DRAFT_2020,
  type: "object",
  $defs: {
    size: { type: "string", enum: ["s", "m"] },
    point: { type: "array", prefixItems: [{ type: "number" }, { type: "number" }], items: false },
  },
  oneOf: [
    { type: "object", properties: { type: { const: "image" }, size: { $ref: "#/$defs/size" } }, required: ["type"], additionalProperties: false },
    { type: "object", properties: { type: { const: "video" }, at: { $ref: "#/$defs/point" } }, required: ["type"], dependentRequired: { at: ["type"] } },
  ],
};

describe.each([
  ["Draft-07", draft07Union],
  ["2020-12", draft2020Union],
])("jsonSchemaProblem on a %s document", (_dialect, union) => {
  it("accepts a root oneOf union whose members are objects, with $ref into definitions / $defs", () => {
    expect(jsonSchemaProblem(union)).toBeUndefined();
  });

  it("accepts nested unions at any depth", () => {
    const nested = { type: "object", properties: { a: { anyOf: [{ oneOf: [{ type: "string" }, { type: "null" }] }, { type: "array", items: { anyOf: [{ type: "integer" }, { allOf: [{ type: "number" }, { minimum: 0 }] }] } }] } } };
    expect(jsonSchemaProblem({ ...(union as object), properties: nested.properties })).toBeUndefined();
  });

  it("accepts an outputSchema that is a success|error union", () => {
    const output = { $schema: (union as { $schema: string }).$schema, type: "object", oneOf: [
      { type: "object", properties: { videoUrl: { type: "string", format: "uri" } }, required: ["videoUrl"] },
      { type: "object", properties: { isError: { const: true }, errorCode: { type: "string" } }, required: ["isError", "errorCode"] },
    ] };
    expect(jsonSchemaProblem(output)).toBeUndefined();
  });

  it("does not resolve a reference: a dangling $ref is accepted, and the document is left untouched", () => {
    const dangling = { type: "object", properties: { a: { $ref: "#/definitions/nowhere" }, b: { $ref: "https://example.com/other.json#/x" } } };
    const before = JSON.stringify(dangling);
    expect(jsonSchemaProblem(dangling)).toBeUndefined();
    expect(JSON.stringify(dangling)).toBe(before);
  });

  it("refuses a bad subschema inside oneOf, naming where", () => {
    const bad = { oneOf: [{ type: "object" }, { type: "object", properties: { x: { type: "nope" } } }] };
    expect(jsonSchemaProblem(bad)).toBe("#/oneOf/1/properties/x/type must be one of string, number, integer, boolean, object, array, null or a list of them");
  });

  it("refuses a bad subschema inside the definitions of its dialect, naming where", () => {
    const key = (union as { $defs?: object }).$defs ? "$defs" : "definitions";
    expect(jsonSchemaProblem({ [key]: { broken: { minLength: -1 } } })).toBe(`#/${key}/broken/minLength must be a non-negative integer`);
  });

  it("refuses an empty or non-list union", () => {
    expect(jsonSchemaProblem({ oneOf: [] })).toContain("#/oneOf must be a non-empty list");
    expect(jsonSchemaProblem({ anyOf: { type: "string" } })).toContain("#/anyOf must be a non-empty list");
  });
});

describe("jsonSchemaProblem on the Draft-07 constructs that differ from 2020-12", () => {
  it("accepts the tuple form of items and its additionalItems", () => {
    expect(jsonSchemaProblem({ type: "array", items: [{ type: "string" }, { type: "number" }], additionalItems: { type: "boolean" } })).toBeUndefined();
  });

  it("checks every subschema of the tuple form, naming the index", () => {
    expect(jsonSchemaProblem({ type: "array", items: [{ type: "string" }, { type: "nope" }] })).toContain("#/items/1/type");
  });

  it("accepts dependencies (schema or property list) and refuses a malformed one", () => {
    expect(jsonSchemaProblem({ dependencies: { a: ["b"], c: { required: ["d"] } } })).toBeUndefined();
    expect(jsonSchemaProblem({ dependencies: { c: { required: "d" } } })).toContain("#/dependencies/c/required");
  });

  it("accepts a pattern that is valid ECMA-262 without the unicode flag, as Draft-07 servers emit", () => {
    expect(jsonSchemaProblem({ type: "string", pattern: "^[a-z]+\\-[0-9]+$" })).toBeUndefined();
  });

  it("refuses a pattern that is no regular expression at all", () => {
    expect(jsonSchemaProblem({ type: "string", pattern: "(" })).toBe("#/pattern is not a valid regular expression");
  });
});

describe("a Schema Override written in each dialect, through the package validation", () => {
  const INPUT = "schemas/generate_image.input.json";
  const withInput = (schema: unknown) => withFile(readClawPackageFixture("generic-overrides"), INPUT, JSON.stringify(schema));

  it.each([
    ["Draft-07 with definitions", draft07Union],
    ["2020-12 with $defs", draft2020Union],
  ])("accepts a %s document", (_label, schema) => {
    expect(validatePackage(withInput(schema)).ok).toBe(true);
  });

  it("refuses a document that is no schema, naming the file", () => {
    const result = validatePackage(withInput({ oneOf: [] }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toContain(INPUT);
  });
});
