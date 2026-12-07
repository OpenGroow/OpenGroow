import { describe, expect, it } from "vitest";
import { clawPackageToTemplate } from "./index.js";
import { validateWithImages as validatePackage } from "./__fixtures__/with-images.js";
import { readClawPackageFixture, withFile, type PackageFile } from "./__fixtures__/claw-package.js";

// Manifest v4 Schema Overrides (ADR-094, #272): PRD Appendix A.3. Every invalid variant differs from the fixture by one change.

const PROFILE = "profiles/opengroow.yml";
const INPUT = "schemas/generate_image.input.json";
const OUTPUT = "schemas/generate_image.output.json";
const asRecord = (files: PackageFile[]) => Object.fromEntries(files.map((f) => [f.path, f.content]));
const read = (files: PackageFile[], path: string) => files.find((f) => f.path === path)!.content;
const fixture = () => readClawPackageFixture("generic-overrides");
const editProfile = (files: PackageFile[], change: (yaml: string) => string) => withFile(files, PROFILE, change(read(files, PROFILE)));
const without = (files: PackageFile[], path: string) => files.filter((f) => f.path !== path);
const INPUT_LINE = `        input: ${INPUT}\n`;
const OUTPUT_LINE = `        output: ${OUTPUT}\n`;

/** The server, the validation command and the hub CLI share `validatePackage`: they must refuse the same way. */
const refusals = (files: PackageFile[]) => {
  const validated = validatePackage(files);
  expect(validated.ok).toBe(false);
  const reader = clawPackageToTemplate(asRecord(files));
  if (reader.ok) throw new Error("expected the package to be refused");
  if (!validated.ok) expect(validated.errors).toEqual([reader.reason]);
  return reader.reason;
};

describe("Schema Overrides of a version 4 Template", () => {
  it("validates and reads the A.3 package", () => {
    expect(validatePackage(fixture())).toEqual({ ok: true, id: "@example/image-generator-overrides", version: "1.0.0" });
    const result = clawPackageToTemplate(asRecord(fixture()));
    if (!result.ok) throw new Error(result.reason);
    expect(result.template.manifest.missionTypes?.[0]?.production?.schemaOverrides).toEqual({ input: INPUT, output: OUTPUT });
  });

  it("validates an input-only override", () => {
    const files = without(editProfile(fixture(), (y) => y.replace(OUTPUT_LINE, "")), OUTPUT);
    expect(validatePackage(files).ok).toBe(true);
  });

  it("validates an output-only override", () => {
    const files = without(editProfile(fixture(), (y) => y.replace(INPUT_LINE, "")), INPUT);
    expect(validatePackage(files).ok).toBe(true);
  });

  it("refuses a missing file, naming the Mission type and the file", () => {
    const reason = refusals(without(fixture(), INPUT));
    expect(reason).toContain('missionTypes["generate_image"].production.schemaOverrides.input');
    expect(reason).toContain(INPUT);
  });

  it("refuses a file that is not JSON", () => {
    const reason = refusals(withFile(fixture(), OUTPUT, "{ not json"));
    expect(reason).toContain('missionTypes["generate_image"]');
    expect(reason).toContain(OUTPUT);
    expect(reason).toContain("JSON");
  });

  it.each([
    ["an array", "[]"],
    ["a string", '"object"'],
    ["an unknown type", '{ "type": "banana" }'],
    ["properties that is not a mapping", '{ "type": "object", "properties": [] }'],
    ["a property that is not a schema", '{ "type": "object", "properties": { "a": 3 } }'],
    ["required that is not a list of names", '{ "type": "object", "required": "prompt" }'],
    ["a nested type that is wrong", '{ "type": "object", "properties": { "a": { "type": "array", "items": { "type": 7 } } } }'],
    ["an empty enum", '{ "type": "string", "enum": [] }'],
    ["a minimum that is not a number", '{ "type": "integer", "minimum": "1" }'],
    ["a $ref that is not a string", '{ "$ref": 3 }'],
    ["an anyOf that is empty", '{ "anyOf": [] }'],
  ])("refuses JSON that is not a valid schema: %s", (_label, content) => {
    const reason = refusals(withFile(fixture(), INPUT, content));
    expect(reason).toContain('missionTypes["generate_image"].production.schemaOverrides.input');
    expect(reason).toContain(INPUT);
    expect(reason).toContain("JSON Schema");
  });

  it("accepts real-world schema constructs ($ref, $defs, oneOf, boolean schemas, type lists)", () => {
    const schema = JSON.stringify({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $defs: { size: { type: "integer", minimum: 1 } },
      type: "object",
      properties: {
        w: { $ref: "#/$defs/size" },
        v: { oneOf: [{ type: "string" }, { type: ["number", "null"] }] },
        any: true,
        list: { type: "array", items: { type: "string" }, minItems: 1 },
      },
      additionalProperties: false,
    });
    expect(validatePackage(withFile(fixture(), INPUT, schema)).ok).toBe(true);
  });

  it.each([
    ["an absolute path", "/etc/schema.json"],
    ["a path with a .. segment", "schemas/../../outside.json"],
    ["a path starting with ..", "../outside.json"],
    ["a Windows style path", "schemas\\generate_image.input.json"],
    ["a path that is not a .json file", "schemas/generate_image.input.yml"],
    ["an empty path", ""],
  ])("refuses %s", (_label, path) => {
    const files = editProfile(fixture(), (y) => y.replace(INPUT, path));
    const reason = refusals(files);
    expect(reason).toContain('missionTypes["generate_image"].production.schemaOverrides.input');
  });

  it("refuses a path outside the package even when a file of that name is given", () => {
    const files = withFile(editProfile(fixture(), (y) => y.replace(INPUT, "../shared/input.json")), "../shared/input.json", "{}");
    expect(refusals(files)).toContain("schemaOverrides.input");
  });

  it("refuses an unknown key, and overrides that are not a mapping", () => {
    expect(refusals(editProfile(fixture(), (y) => y.replace(OUTPUT_LINE, `${OUTPUT_LINE}        merge: true\n`)))).toContain("schemaOverrides");
    expect(refusals(editProfile(fixture(), (y) => y.replace(/ {6}schemaOverrides:\n {8}input.*\n {8}output.*\n/, "      schemaOverrides: [a]\n")))).toContain("schemaOverrides");
  });

  it("refuses overrides under schemaVersion 3", () => {
    const files = editProfile(fixture(), (y) => y.replace("schemaVersion: 4", "schemaVersion: 3").replace(/ {6}artifactOutputs:\n.*\n.*\n/, ""));
    expect(refusals(files)).toContain("production needs schemaVersion 4");
  });
});
