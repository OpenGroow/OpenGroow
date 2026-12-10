import { describe, expect, it } from "vitest";
import { resolveJsonPointer, setJsonPointer } from "./json-pointer";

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

describe("setJsonPointer", () => {
  it("replaces a value, adds a key under an object and sets an array element, unescaping tokens", () => {
    const root: Record<string, unknown> = { a: { b: 1 }, list: ["x", "y"] };
    setJsonPointer(root, "/a/b", 2);
    setJsonPointer(root, "/a/c~1d", 3);
    setJsonPointer(root, "/list/1", "z");
    expect(root).toEqual({ a: { b: 2, "c/d": 3 }, list: ["x", "z"] });
  });
});
