import { describe, expect, it } from "vitest";
import { buildProductionPayload } from "../production_payload";

// Issue #356: the one payload that planning checks and Production Start writes (PRD marketing-loop-v1 §4 and §5).

const PUBLISH_AT = Date.UTC(2030, 2, 6, 9, 0, 0);

describe("buildProductionPayload", () => {
  it("is the Mission type's default payload plus the destinations and the publication date", () => {
    expect(buildProductionPayload({ payload: '{"format":"letter","count":0}' }, { publishTargets: ["social:example"], publishAt: PUBLISH_AT })).toEqual({
      format: "letter", count: 0, publishTargets: ["social:example"], publishAt: PUBLISH_AT,
    });
  });

  it("carries no publication date when none is given, not even the default payload's", () => {
    expect(buildProductionPayload({ payload: '{"publishAt":1,"publishTargets":["other"]}' }, { publishTargets: ["social:example"] })).toEqual({
      publishTargets: ["social:example"],
    });
  });

  it.each([undefined, "", "not json", "[1]", "null"])("starts from nothing when the default payload is %j", (payload) => {
    expect(buildProductionPayload({ payload }, { publishTargets: ["social:example"] })).toEqual({ publishTargets: ["social:example"] });
  });
});
