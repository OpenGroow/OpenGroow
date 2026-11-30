import { ConvexError } from "convex/values";

/** The message to show for a caught error; a `ConvexError` carries it in its string `data` or in `data.message`. */
export function messageOf(error: unknown): string {
  if (error instanceof ConvexError) {
    if (typeof error.data === "string") return error.data;
    // A structured error (`{ code, retryable, message }`, see template_tool_discovery.ts) carries its text in `message`.
    const message = (error.data as { message?: unknown } | null)?.message;
    if (typeof message === "string") return message;
  }
  return error instanceof Error ? error.message : String(error);
}
