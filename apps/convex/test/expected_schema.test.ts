import { describe, expect, it } from "vitest";
import { expectedSchemaAt } from "../mission_dispatcher/expected_schema";
import { NATIVE_SHAPES } from "./helpers/native_production_mcp.helpers";

// The schema fragment given to the Agent for a generated value (ADR-094, #286): a reading aid, never the authority.

const gen = (prompt = "p") => ({ type: "generate", prompt });

describe("the expected schema of a generated value", () => {
  it("follows properties, items and prefixItems", () => {
    const schema = {
      type: "object",
      properties: {
        title: { type: "string", maxLength: 10 },
        list: { type: "array", items: { type: "object", properties: { n: { type: "integer" } } } },
        pair: { type: "array", prefixItems: [{ type: "string" }, { type: "number" }] },
      },
    };
    const recipe = { title: gen(), list: [{ n: gen() }], pair: ["a", gen()] };
    expect(expectedSchemaAt(schema, recipe, "/title")).toEqual({ type: "string", maxLength: 10 });
    expect(expectedSchemaAt(schema, recipe, "/list/0/n")).toEqual({ type: "integer" });
    expect(expectedSchemaAt(schema, recipe, "/pair/1")).toEqual({ type: "number" });
    expect(expectedSchemaAt(schema, recipe, "/nowhere")).toBeUndefined();
  });

  it("selects the oneOf branch a fixed sibling discriminant clearly selects", () => {
    const schema = {
      type: "object",
      properties: {
        element: {
          oneOf: [
            { type: "object", properties: { type: { const: "text" }, content: { type: "string", maxLength: 80 } } },
            { type: "object", properties: { type: { const: "image" }, url: { type: "string", format: "uri" } } },
          ],
        },
      },
    };
    expect(expectedSchemaAt(schema, { element: { type: "text", content: gen() } }, "/element/content")).toEqual({ type: "string", maxLength: 80 });
    expect(expectedSchemaAt(schema, { element: { type: "image", url: gen() } }, "/element/url")).toEqual({ type: "string", format: "uri" });
  });

  it("gives a wider schema (anyOf of the candidates) when the fixed siblings do not select one branch", () => {
    const schema = {
      properties: {
        element: {
          oneOf: [
            { type: "object", properties: { text: { type: "string" } } },
            { type: "object", properties: { text: { type: "number" } } },
          ],
        },
      },
    };
    expect(expectedSchemaAt(schema, { element: { text: gen() } }, "/element/text")).toEqual({ anyOf: [{ type: "string" }, { type: "number" }] });
  });

  it("carries only the definitions the fragment reaches, through other definitions too", () => {
    const $defs = { A: { $ref: "#/$defs/B" }, B: { type: "string" }, Unused: { type: "number" } };
    const root = { $defs, properties: { a: { $ref: "#/$defs/A" }, b: { type: "boolean" } } };
    expect(expectedSchemaAt(root, { a: gen() }, "/a")).toEqual({ $ref: "#/$defs/A", $defs: { A: $defs.A, B: $defs.B } });
  });

  it("keeps a local $ref into $defs interpretable by carrying the definitions", () => {
    const schema = {
      $defs: { Line: { type: "string", minLength: 1 }, Block: { type: "object", properties: { line: { $ref: "#/$defs/Line" } } } },
      type: "object",
      properties: { block: { $ref: "#/$defs/Block" } },
    };
    const recipe = { block: { line: gen() } };
    expect(expectedSchemaAt(schema, recipe, "/block/line")).toEqual({ $ref: "#/$defs/Line", $defs: { Line: schema.$defs.Line } });
    // A marker at a location the $ref resolves through: the definition is followed.
    const wholeBlock = expectedSchemaAt(schema, { block: gen() }, "/block");
    expect(wholeBlock).toMatchObject({ $ref: "#/$defs/Block", $defs: schema.$defs });
    expect(expectedSchemaAt({ definitions: { S: { type: "string" } }, properties: { a: { $ref: "#/definitions/S" } } }, { a: gen() }, "/a")).toMatchObject({ $ref: "#/definitions/S", definitions: { S: { type: "string" } } });
  });

  it("merges allOf members", () => {
    const schema = { allOf: [{ properties: { a: { type: "string" } } }, { properties: { a: { minLength: 2 } } }] };
    expect(expectedSchemaAt(schema, { a: gen() }, "/a")).toEqual({ allOf: [{ type: "string" }, { minLength: 2 }] });
  });

  describe.each(NATIVE_SHAPES.map((shape) => [shape.label, shape] as const))("over the recorded schema of %s", (_label, shape) => {
    const input = JSON.parse(JSON.stringify(shape.tools.find((tool) => tool.name === shape.production.produceTool)!.inputSchema));

    it("finds a schema for a marker at the location of a fixed value of the valid Recipe", () => {
      // Replace the first leaf string of the valid Recipe by a marker and read its expected schema.
      const recipe = structuredClone(shape.recipe) as Record<string, unknown>;
      const pointers: string[] = [];
      const walk = (node: unknown, pointer: string) => {
        if (Array.isArray(node)) node.forEach((item, index) => walk(item, `${pointer}/${index}`));
        else if (typeof node === "object" && node !== null) Object.entries(node).forEach(([key, value]) => walk(value, `${pointer}/${key}`));
        else if (typeof node === "string") pointers.push(pointer);
      };
      walk(recipe, "");
      expect(pointers.length).toBeGreaterThan(0);
      for (const pointer of pointers) {
        const expected = expectedSchemaAt(input, recipe, pointer);
        expect(expected, pointer).toBeDefined();
      }
    });
  });

  it("narrows to the chat-mock branch of the demo video by its fixed `type`", () => {
    const shape = NATIVE_SHAPES.find((candidate) => candidate.label.startsWith("demo-video"))!;
    const input = shape.tools.find((tool) => tool.name === shape.production.produceTool)!.inputSchema;
    const recipe = { ...shape.recipe, theme: { background: gen() } };
    const expected = expectedSchemaAt(input, recipe, "/theme/background") as Record<string, unknown>;
    expect(expected.type).toBe("string");
    expect(expected).not.toHaveProperty("anyOf");
  });
});
