import { describe, expect, it } from "vitest";
import { missingRequiredFields } from "./mission-payload.js";
import type { MissionPayloadField } from "./types.js";

// Issue #356: the server check of a payload nobody typed. Only a missing value fails (PRD marketing-loop-v1 §4).

const field = (key: string, extra: Partial<MissionPayloadField> = {}) => ({ key, label: key, type: "text", required: true, ...extra }) as MissionPayloadField;

describe("missingRequiredFields", () => {
  it("names each required field with no value", () => {
    const fields = [field("absent"), field("nothing"), field("blank"), field("given")];
    expect(missingRequiredFields(fields, { nothing: null, blank: "  ", given: "x" })).toEqual(["absent", "nothing", "blank"]);
  });

  it("treats 0 and false as values, whatever the field type", () => {
    const fields = [field("count", { type: "number" }), field("flag"), field("choice", { type: "select", options: [] } as never)];
    expect(missingRequiredFields(fields, { count: 0, flag: false, choice: 0 })).toEqual([]);
  });

  it("ignores optional fields and a Mission type with no fields", () => {
    expect(missingRequiredFields([field("later", { required: false })], {})).toEqual([]);
    expect(missingRequiredFields(undefined, {})).toEqual([]);
  });
});
