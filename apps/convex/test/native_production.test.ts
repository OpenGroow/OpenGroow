import { describe, expect, it } from "vitest";
import { McpToolError } from "../mcp_errors";
import { buildNativeArguments, decideNativeSubmitFailure, idempotencyPointer, jobIdOf, withIdempotencyKey } from "../mission_dispatcher/native_production";

// The pure parts of the native production pipeline (ADR-094, #283).

describe("the idempotency key", () => {
  it("is injected at a top-level argument or at a JSON Pointer, in a copy", () => {
    const recipe = { scenes: [1] };
    expect(withIdempotencyKey(recipe, "idempotencyKey", "run-1")).toEqual({ scenes: [1], idempotencyKey: "run-1" });
    expect(withIdempotencyKey(recipe, "/options/key", "run-1")).toEqual({ scenes: [1], options: { key: "run-1" } });
    expect(recipe).toEqual({ scenes: [1] });
    expect(idempotencyPointer("a/b")).toBe("/a~1b");
  });

  it("builds the complete arguments of a fixed Recipe, or names the markers still unresolved", () => {
    expect(buildNativeArguments({ a: 1 }, { argument: "key", key: "k" })).toEqual({ ok: true, arguments: { a: 1, key: "k" } });
    expect(buildNativeArguments({ a: 1 }, undefined)).toEqual({ ok: true, arguments: { a: 1 } });
    const refused = buildNativeArguments({ a: { type: "generate", prompt: "p" }, b: [{ type: "generate", prompt: "q" }] }, undefined);
    expect(refused).toMatchObject({ ok: false, problem: expect.stringContaining("/a, /b/0") });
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
  const lost = new TypeError("fetch failed");
  const refusal = new McpToolError("refused", { envelope: { errorCategory: "validation", errorCode: "invalid_arguments", message: "Too small", issues: [{ path: "/scenes/0/duration", problem: "too small" }] } });
  const busy = new McpToolError("busy", { envelope: { errorCategory: "external_api", errorCode: "busy", isRetryable: true } });

  it("is retried with declared idempotency, and ends `submission_unknown` without it", () => {
    expect(decideNativeSubmitFailure(lost, state, { idempotent: true })).toEqual({ type: "retrySubmit" });
    expect(decideNativeSubmitFailure(lost, state, { idempotent: false })).toMatchObject({ type: "fail", code: "submission_unknown" });
    expect(decideNativeSubmitFailure(new McpToolError("down", { status: 503 }), state, { idempotent: false })).toMatchObject({ code: "submission_unknown" });
  });

  it("keeps a certain answer of the server out of `submission_unknown`", () => {
    expect(decideNativeSubmitFailure(busy, state, { idempotent: false })).toEqual({ type: "retrySubmit" });
    expect(decideNativeSubmitFailure(refusal, state, { idempotent: false })).toMatchObject({ type: "fail", code: "recipe_invalid", message: expect.stringContaining("/scenes/0/duration") });
  });
});
