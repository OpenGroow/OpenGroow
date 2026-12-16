import type { AuthJobState } from "@/src/components/instance-workspace.types";
import { isRestartRecoveredAuthError } from "@/src/components/instance-workspace.utils";

// The pure derivation layer of the Provider Auth lifecycle: everything the two
// dashboard screens read off an auth job without touching React state. Split
// out of use-provider-auth.ts to keep both files under the ~300-line ceiling in
// docs/CODE_CONVENTIONS.md, and so the derivations can be exercised directly.

export const AUTH_RESTART_RECOVERY_MESSAGE =
  "Gateway restarted during authorization. Start the flow again.";

// A job in one of these statuses is still moving, so polling must continue.
// Anything else — succeeded, failed, cancelled, unknown — is terminal.
const AUTH_ACTIVE_STATUSES = ["queued", "running"];

export function isAuthStatusActive(status: string | undefined): boolean {
  return AUTH_ACTIVE_STATUSES.includes(status ?? "");
}

export type ProviderAuthUiState = {
  authHasStarted: boolean;
  // The device-code sign-in is starting: its page and one-time code are not known yet.
  authIsStarting: boolean;
  // The user has the page and the code, and signs in there: the job ends by itself.
  authAwaitingAuthorization: boolean;
  authSucceeded: boolean;
  authRestartRecovered: boolean;
  authVerificationUrl: string | undefined;
  authDeviceCode: string | undefined;
};

export function deriveProviderAuthUiState(job: AuthJobState): ProviderAuthUiState {
  const active = isAuthStatusActive(job.status);
  const hasCode = Boolean(job.authUrl && job.deviceCode);

  return {
    authHasStarted: Boolean(job.id),
    authIsStarting: active && !hasCode,
    authAwaitingAuthorization: active && hasCode,
    authSucceeded: job.status === "succeeded",
    authRestartRecovered:
      job.awaitingResume === true || isRestartRecoveredAuthError(job.error),
    authVerificationUrl: job.authUrl,
    authDeviceCode: job.deviceCode,
  };
}
