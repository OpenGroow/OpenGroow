import { describe, expect, it } from "vitest";
import { McpToolError } from "../mcp_errors";
import { decideNativeSubmitFailure, decideValidationIssues, idempotencyPointer, jobIdOf, recipeReferenceProblem, renderNativeProductionSection, resolveGeneratedValues, withIdempotencyKey } from "../mission_dispatcher/native_production";

// The pure parts of the native production pipeline (ADR-094, #283).

describe("the idempotency key", () => {
  it("is injected at a top-level argument or at a JSON Pointer, in a copy", () => {
    const recipe = { scenes: [1] };
    expect(withIdempotencyKey(recipe, "idempotencyKey", "run-1")).toEqual({ scenes: [1], idempotencyKey: "run-1" });
    expect(withIdempotencyKey(recipe, "/options/key", "run-1")).toEqual({ scenes: [1], options: { key: "run-1" } });
    expect(recipe).toEqual({ scenes: [1] });
    expect(idempotencyPointer("a/b")).toBe("/a~1b");
  });

});

describe("resolving generated values", () => {
  const gen = (prompt: string) => ({ type: "generate", prompt });
  const recipe = { title: gen("a title"), list: [{ n: gen("a number") }], fixed: { type: "video", slot: "main" } };

  it("inserts each entry at its marker in a copy, in a single pass: an inserted value that looks like a marker stays data", () => {
    const content = { "/title": gen("never interpreted"), "/list/0/n": { nested: gen("also inert") } };
    const resolved = resolveGeneratedValues(recipe, content);
    expect(resolved).toEqual({ ok: true, arguments: { title: gen("never interpreted"), list: [{ n: { nested: gen("also inert") } }], fixed: { type: "video", slot: "main" } } });
    expect(recipe.title).toEqual(gen("a title"));
    // The result is not rescanned by the engine: resolving it again as a Recipe would need its own markers, not these.
    expect(content["/title"]).toEqual(gen("never interpreted"));
  });

  it("accepts a whole object or array at a marker location", () => {
    expect(resolveGeneratedValues({ a: gen("x") }, { "/a": { b: [1, 2] } })).toEqual({ ok: true, arguments: { a: { b: [1, 2] } } });
    expect(resolveGeneratedValues({ a: gen("x") }, { "/a": [1] })).toEqual({ ok: true, arguments: { a: [1] } });
  });

  it("names every problem: missing, extra, non-marker and fixed-value entries", () => {
    const refused = resolveGeneratedValues(recipe, { "/title": "t", "/fixed/slot": "other", "/missing/place": 1, loose: 2 });
    expect(refused.ok).toBe(false);
    const problems = (refused as { problems: string[] }).problems.join("\n");
    expect(problems).toContain("/list/0/n: missing entry");
    expect(problems).toContain("/fixed/slot: this is a fixed value");
    expect(problems).toContain("/missing/place: this is not a generated value");
    expect(problems).toContain("loose: this is not a generated value");
  });

  it("refuses a Recipe Reference, naming where it is", () => {
    expect(recipeReferenceProblem({ a: { type: "recipeRef", ref: "r" } })).toContain("/a");
    expect(recipeReferenceProblem(recipe)).toBeUndefined();
  });

  it("sends issues at or under a generated value to the Agent, any other issue to recipe_invalid", () => {
    const state = { retryableFailureCount: 0 };
    const under = decideValidationIssues("bad", [{ path: "/title", problem: "too long" }, { path: "/list/0/n/x", problem: "bad" }], state, ["/title", "/list/0/n"]);
    expect(under).toMatchObject({ type: "retryContent", error: expect.stringContaining("/title: too long") });
    const mixed = decideValidationIssues("bad", [{ path: "/title", problem: "too long" }, { path: "/fixed/slot", problem: "bad" }], state, ["/title"]);
    expect(mixed).toMatchObject({ type: "fail", code: "recipe_invalid" });
    expect(decideValidationIssues("bad", [], state, ["/title"])).toMatchObject({ type: "fail", code: "recipe_invalid" });
    expect(decideValidationIssues("bad", [{ path: "/title", problem: "x" }], { retryableFailureCount: 3 }, ["/title"])).toMatchObject({ type: "fail", code: "production_content_invalid" });
  });

  it("takes an issue whose location is no JSON Pointer for an unlocated refusal", () => {
    const refusal = new McpToolError("refused", { kind: "rpc_error", sent: true, rpcCode: -32602, rpcData: { issues: [{ path: ["title"] }, { path: 3 }, { path: "title" }] } });
    const decided = decideNativeSubmitFailure(refusal, { submitAttempts: 1, retryableFailureCount: 0 }, { idempotent: true, generated: ["/title"] });
    expect(decided).toMatchObject({ type: "retryContent" });
  });

  it("renders for the Agent the JSON Pointer, the instruction and the expected schema of each generated value", () => {
    const section = renderNativeProductionSection([{ pointer: "/title", prompt: "a title", expectedSchema: { type: "string" } }]);
    expect(section).toContain('"/title"');
    expect(section).toContain('"a title"');
    expect(section).toContain('"type": "string"');
    expect(renderNativeProductionSection()).toContain('"content": {}');
  });
});

describe("the job id of a produce answer", () => {
  const result = (structuredContent: unknown) => ({ structuredContent, content: [], isError: false });
  it("is read at the declared pointer of the tool result", () => {
    expect(jobIdOf(result({ jobId: "j1" }), "/structuredContent/jobId")).toBe("j1");
    expect(jobIdOf(result({ data: { id: 7 } }), "/structuredContent/data/id")).toBe("7");
    expect(jobIdOf(result({ jobId: "" }), "/structuredContent/jobId")).toBeUndefined();
    expect(jobIdOf(result({ other: "j1" }), "/structuredContent/jobId")).toBeUndefined();
    expect(jobIdOf(result({ jobId: { nested: true } }), "/structuredContent/jobId")).toBeUndefined();
  });
});

describe("a failed submission", () => {
  const state = { submitAttempts: 1, retryableFailureCount: 0 };
  const lost = new McpToolError("fetch failed", { kind: "network", sent: true });
  const refusal = new McpToolError("refused", { envelope: { errorCategory: "validation", errorCode: "invalid_arguments", message: "Too small", issues: [{ path: "/scenes/0/duration", problem: "too small" }] } });
  const busy = new McpToolError("busy", { envelope: { errorCategory: "external_api", errorCode: "busy", isRetryable: true } });

  it("is retried with declared idempotency, and ends `submission_unknown` without it", () => {
    expect(decideNativeSubmitFailure(lost, state, { idempotent: true })).toEqual({ type: "retrySubmit" });
    expect(decideNativeSubmitFailure(lost, state, { idempotent: false })).toMatchObject({ type: "fail", code: "submission_unknown" });
    expect(decideNativeSubmitFailure(new McpToolError("down", { status: 503 }), state, { idempotent: false })).toMatchObject({ code: "submission_unknown" });
  });

  it("is certain when the production tool was never sent, and uncertain after an answer that cannot be read", () => {
    const unsent = new McpToolError("negotiation failed", { kind: "network", sent: false });
    expect(decideNativeSubmitFailure(unsent, state, { idempotent: false })).toEqual({ type: "retrySubmit" });
    const unread = new McpToolError("unreadable", { kind: "invalid_answer", sent: true });
    expect(decideNativeSubmitFailure(unread, state, { idempotent: false })).toMatchObject({ type: "fail", code: "submission_unknown" });
  });

  it("keeps a certain answer of the server out of `submission_unknown`", () => {
    expect(decideNativeSubmitFailure(busy, state, { idempotent: false })).toEqual({ type: "retrySubmit" });
    expect(decideNativeSubmitFailure(refusal, state, { idempotent: false })).toMatchObject({ type: "fail", code: "recipe_invalid", message: expect.stringContaining("/scenes/0/duration") });
  });
});
