import { useState } from "react";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";

/**
 * Stops a live Run (a Mission's or a Job's) and tells which one is being stopped; a refusal from the server is shown
 * to the operator.
 */
export function useStopRun<Target extends string>(stopRun: (target: Target) => Promise<unknown>, failure = "Failed to stop the current Run.") {
  const [stopping, setStopping] = useState<Target | null>(null);
  async function stop(target: Target): Promise<void> {
    setStopping(target);
    try {
      await stopRun(target);
    } catch (error: unknown) {
      window.alert(extractConvexErrorMessage(error, failure));
    } finally {
      setStopping(null);
    }
  }
  return { stopping, stop };
}
