import { describe, expect, it } from "vitest";
import { resolveJsonPointer } from "./json-pointer";

// The examples of RFC 6901 section 5, plus the refusals a production answer can meet.
const document = { foo: ["bar", "baz"], "": 0, "a/b": 1, "m~n": 8, nested: { id: "job-1", items: [{ url: "https://example.com/a.mp4" }] } };

describe("resolveJsonPointer", () => {
  it.each([
    ["", document],
    ["/foo", ["bar", "baz"]],
    ["/foo/0", "bar"],
    ["/", 0],
    ["/a~1b", 1],
    ["/m~0n", 8],
    ["/nested/id", "job-1"],
    ["/nested/items/0/url", "https://example.com/a.mp4"],
  ])("reads %j", (pointer, expected) => {
    expect(resolveJsonPointer(document, pointer)).toEqual({ found: true, value: expected });
  });

  it.each(["/missing", "/foo/2", "/foo/-", "/foo/01", "/foo/x", "/nested/id/deeper", "foo", "/nested/items/0/url/0"])("does not find %j", (pointer) => {
    expect(resolveJsonPointer(document, pointer)).toEqual({ found: false });
  });

  it("does not follow the prototype chain", () => {
    expect(resolveJsonPointer({}, "/constructor")).toEqual({ found: false });
    expect(resolveJsonPointer(null, "/a")).toEqual({ found: false });
  });
});
