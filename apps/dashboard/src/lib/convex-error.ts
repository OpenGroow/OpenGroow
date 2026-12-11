import { ConvexError } from "convex/values";

// Convex wraps a server-side `throw new Error("msg")` into a multi-line client
// error whose `.message` looks like:
//
//   [CONVEX M(missions:deleteMission)] [Request ID: abc] Server Error
//   Uncaught Error: Cannot delete a mission while its run is in flight
//       at handler (../convex/missions.ts:200:13)
//
// Surfacing that raw string in an alert is noisy. This extracts just the thrown
// message — the line after `Uncaught <...>Error:` — falling back gracefully.
export function extractConvexErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const match = error.message.match(/Uncaught (?:\w*Error|ConvexError): (.+)/);
  if (match) return match[1].trim();
  return error.message.trim() || fallback;
}

/**
 * The text of a refusal: a `ConvexError` reaches the client as is, even where other errors are redacted. Its data is
 * the text itself, or a coded refusal `{ code, message }` whose `message` the server wrote for the user.
 */
export function refusalMessage(error: unknown, fallback: string): string {
  if (error instanceof ConvexError) {
    const data: unknown = error.data;
    if (typeof data === "string") return data;
    const message = typeof data === "object" && data !== null ? (data as { message?: unknown }).message : undefined;
    return typeof message === "string" ? message : fallback;
  }
  return extractConvexErrorMessage(error, fallback);
}
