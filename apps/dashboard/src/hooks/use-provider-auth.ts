"use client";

import { useEffect, useRef, useState } from "react";
import type { AuthJobState } from "@/src/components/instance-workspace.types";
import {
  isMissingAuthSessionError,
  isRestartRecoveredAuthError,
} from "@/src/components/instance-workspace.utils";
import {
  AUTH_RESTART_RECOVERY_MESSAGE,
  deriveProviderAuthUiState,
  isAuthStatusActive,
  type ProviderAuthUiState,
} from "@/src/hooks/provider-auth-ui-state";

export { AUTH_RESTART_RECOVERY_MESSAGE } from "@/src/hooks/provider-auth-ui-state";

// The single source of truth for the Provider Auth lifecycle
// (start -> device code shown -> success/failed, cancel, resume-after-restart).
// Both providers-page-content.tsx and burst-instance-panel.tsx consume this
// hook instead of duplicating auth state + manual polling — see issue #392.
//
// This intentionally owns only the ephemeral Auth *session* (this job). It
// does not own Provider persistence (activating/removing a stored Provider,
// switching auth.order, editing a linked subscription's model) — those
// mutate the permanent Provider list and stay in providers-page-content.tsx,
// per the issue's "ne pas mélanger persistance d'un Provider et état
// éphémère d'une session Auth".

type AuthActionResult = {
  job?: {
    id?: string;
    status?: string;
    logs?: string[];
    authUrl?: string;
    deviceCode?: string;
    error?: string;
    awaitingResume?: boolean;
  };
  error?: string;
};

// Injected rather than resolved internally via useAction(api.auth_node.*) so
// the hook can be unit tested without a Convex provider.
export type ProviderAuthActions = {
  startAuth: (args: { instanceId: string; provider: string; model: string }) => Promise<AuthActionResult>;
  getAuthJob: (args: { jobId: string; instanceId?: string }) => Promise<AuthActionResult>;
  cancelAuth: (args: { jobId: string; instanceId?: string }) => Promise<AuthActionResult>;
};

export type UseProviderAuthResult = ProviderAuthUiState & {
  job: AuthJobState;
  authCancelling: boolean;
  startAuth: (provider: string, model: string) => Promise<void>;
  cancelAuth: () => Promise<void>;
  resetAuthFlow: (nextError?: string) => void;
};

export function useProviderAuth(
  runtimeInstanceId: string | undefined,
  actions: ProviderAuthActions,
): UseProviderAuthResult {
  const [job, setJob] = useState<AuthJobState>({});
  const [authPolling, setAuthPolling] = useState(false);
  const [authCancelling, setAuthCancelling] = useState(false);

  // Callers build `actions` as a fresh object literal each render (see
  // burst-instance-panel.tsx), so the polling effect below reads through
  // this ref instead of depending on `actions` directly — that keeps its
  // deps honest without tearing down and restarting the interval every
  // render.
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  const uiState = deriveProviderAuthUiState(job);

  // Marks the current job failed without losing what is already known about
  // it (id, logs) — the shape every error branch below needs.
  function failJob(error: string | undefined): void {
    setJob((prev) => ({ ...prev, status: "failed", error }));
  }

  function messageOf(error: unknown, fallback: string): string {
    return error instanceof Error ? error.message : fallback;
  }

  function resetAuthFlow(nextError?: string): void {
    setAuthPolling(false);
    setAuthCancelling(false);
    setJob(
      nextError
        ? {
            status: "failed",
            error: nextError,
            awaitingResume: isRestartRecoveredAuthError(nextError),
          }
        : {},
    );
  }

  async function startAuth(provider: string, model: string): Promise<void> {
    if (!runtimeInstanceId) {
      setJob({
        status: "failed",
        error: "Project not operational yet. Retry once the runtime is available.",
      });
      return;
    }

    setJob({ status: "queued", logs: [], error: undefined });

    try {
      const data = await actions.startAuth({ instanceId: runtimeInstanceId, provider, model });

      if (data.error) {
        setJob({ status: "failed", error: data.error });
        return;
      }

      if (data.job?.id) {
        setJob({
          id: data.job.id,
          status: data.job.status,
          logs: [],
          authUrl: data.job.authUrl,
          deviceCode: data.job.deviceCode,
          awaitingResume: data.job.awaitingResume,
        });
        setAuthPolling(true);
      }
    } catch (error: unknown) {
      setJob({ status: "failed", error: messageOf(error, "Auth failed") });
    }
  }

  useEffect(() => {
    if (!authPolling || !job.id) {
      return;
    }

    let cancelled = false;
    const poll = () => {
      void (async () => {
        try {
          const data = await actionsRef.current.getAuthJob({ jobId: job.id!, instanceId: runtimeInstanceId });

          if (cancelled) {
            return;
          }

          if (data.error) {
            if (isMissingAuthSessionError(data.error)) {
              resetAuthFlow(AUTH_RESTART_RECOVERY_MESSAGE);
              return;
            }
            failJob(data.error);
            setAuthPolling(false);
            return;
          }

          const nextStatus = data.job?.status;
          setJob((prev) => ({
            ...prev,
            status: nextStatus,
            logs: data.job?.logs ?? prev.logs,
            authUrl: data.job?.authUrl,
            deviceCode: data.job?.deviceCode,
            error: data.job?.error,
            awaitingResume: data.job?.awaitingResume,
          }));

          if (!isAuthStatusActive(nextStatus)) {
            setAuthPolling(false);
          }
        } catch (error: unknown) {
          if (error instanceof Error && isMissingAuthSessionError(error.message)) {
            resetAuthFlow(AUTH_RESTART_RECOVERY_MESSAGE);
            return;
          }
          failJob(messageOf(error, "Auth failed"));
          setAuthPolling(false);
        }
      })();
    };

    poll();
    const interval = window.setInterval(poll, 4000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [job.id, authPolling, runtimeInstanceId]);

  async function cancelAuth(): Promise<void> {
    if (!job.id) {
      resetAuthFlow();
      return;
    }

    setAuthCancelling(true);
    try {
      const data = await actions.cancelAuth({ jobId: job.id, instanceId: runtimeInstanceId });

      if (data.error) {
        if (isMissingAuthSessionError(data.error)) {
          resetAuthFlow(AUTH_RESTART_RECOVERY_MESSAGE);
          return;
        }
        failJob(data.error);
        return;
      }

      resetAuthFlow();
    } catch (error: unknown) {
      if (error instanceof Error && isMissingAuthSessionError(error.message)) {
        resetAuthFlow(AUTH_RESTART_RECOVERY_MESSAGE);
        return;
      }
      failJob(messageOf(error, "Failed to cancel auth flow"));
    } finally {
      setAuthCancelling(false);
    }
  }

  return {
    ...uiState,
    job,
    authCancelling,
    startAuth,
    cancelAuth,
    resetAuthFlow,
  };
}
