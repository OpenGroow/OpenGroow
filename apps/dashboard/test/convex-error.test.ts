import { describe, expect, it } from "vitest";
import { ConvexError } from "convex/values";
import { extractConvexErrorMessage, refusalMessage } from "../src/lib/convex-error";

describe("extractConvexErrorMessage", () => {
  it("extracts the thrown message from a wrapped Convex server error", () => {
    const raw =
      "[CONVEX M(missions:deleteMission)] [Request ID: abc123] Server Error\n" +
      "Uncaught Error: Cannot delete a mission while its run is in flight on the Project\n" +
      "    at handler (../convex/missions.ts:200:13)";
    expect(extractConvexErrorMessage(new Error(raw), "fallback")).toBe(
      "Cannot delete a mission while its run is in flight on the Project",
    );
  });

  it("handles ConvexError-prefixed messages", () => {
    const raw =
      "[CONVEX M(x:y)] Server Error\nUncaught ConvexError: Forbidden\n    at handler";
    expect(extractConvexErrorMessage(new Error(raw), "fallback")).toBe("Forbidden");
  });

  it("returns a clean single-line message untouched", () => {
    expect(extractConvexErrorMessage(new Error("Plain message"), "fallback")).toBe(
      "Plain message",
    );
  });

  it("falls back when the value is not an Error", () => {
    expect(extractConvexErrorMessage("oops", "fallback")).toBe("fallback");
    expect(extractConvexErrorMessage(undefined, "fallback")).toBe("fallback");
  });
});

describe("refusalMessage", () => {
  it("shows the server's text of a refusal, given as a string or as a coded `{ code, message }`", () => {
    expect(refusalMessage(new ConvexError("Choose this one first."), "fallback")).toBe("Choose this one first.");
    expect(refusalMessage(new ConvexError({ code: "agent_busy", message: "Agent busy: try again when it is done." }), "fallback")).toBe("Agent busy: try again when it is done.");
  });

  it("falls back to the thrown message for any other error", () => {
    expect(refusalMessage(new ConvexError({ code: "x" }), "fallback")).toBe("fallback");
    expect(refusalMessage(new Error("Plain message"), "fallback")).toBe("Plain message");
  });
});
