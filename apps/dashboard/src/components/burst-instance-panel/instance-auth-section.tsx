"use client";

import { useState } from "react";
import { useProviderAuth, type ProviderAuthActions } from "@/src/hooks/use-provider-auth";
import { qualifyModelForProvider } from "@/src/components/instance-workspace.utils";
import { preClass } from "./styles";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

// One Provider Auth session per instance row. burst-instance-panel renders a
// variable-length list of instances, and hooks cannot be called a variable
// number of times inside one component's render — so each row mounts its own
// instance of this subcomponent, which calls useProviderAuth exactly once.
// This is what replaced this file's own `authJobs` dict + manual polling
// effect (see issue #392): the shared hook now owns the same lifecycle
// providers-page-content.tsx uses.
export function InstanceAuthSection({
  instance,
  actions,
}: {
  instance: { openclawId?: string; openclawServerId?: number; ipv4?: string };
  actions: ProviderAuthActions;
}) {
  const {
    job,
    authCancelling,
    authHasStarted,
    authAwaitingAuthorization,
    authSucceeded,
    authVerificationUrl,
    authDeviceCode,
    startAuth,
    cancelAuth,
  } = useProviderAuth(instance.openclawId, actions);
  const [model, setModel] = useState("");

  return (
    <>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <Input
          className="w-auto"
          style={{ minWidth: 220 }}
          aria-label="Subscription model"
          placeholder="openai/<model id>"
          value={model}
          onChange={(event) => setModel(event.target.value)}
        />
        <Button
          variant="outline"
          size="sm"
          type="button"
          disabled={!model.trim()}
          onClick={() => void startAuth("openai", qualifyModelForProvider("openai", model))}
        >
          Start OAuth (openai)
        </Button>
      </div>
      {!authHasStarted && job.error ? (
        // A start that never produced a job id (no runtime yet, gateway
        // refused) has no job to render below, so surface its error here —
        // otherwise the click looks like it did nothing.
        <div style={{ color: "var(--status-error)", marginTop: 6, fontSize: 12 }}>{job.error}</div>
      ) : null}
      {authHasStarted ? (
        <div style={{ marginTop: 8 }}>
          <div style={{ fontSize: 12, opacity: 0.8 }}>
            Auth job: {job.id} {job.status ? `(${job.status})` : ""}
          </div>
          {authSucceeded ? (
            <div style={{ marginTop: 6, fontSize: 12, color: "var(--status-success)" }}>
              OpenAI auth linked on this gateway.
            </div>
          ) : null}
          {authAwaitingAuthorization ? (
            <div style={{ marginTop: 6, fontSize: 12, color: "var(--status-warning)" }}>
              Waiting for you to sign in…
            </div>
          ) : null}
          {job.error ? (
            <div style={{ color: "var(--status-error)", marginTop: 6, fontSize: 12 }}>{job.error}</div>
          ) : null}
          {authAwaitingAuthorization ? (
            <div style={{ marginTop: 6 }}>
              <strong>Open URL:</strong> <code>{authVerificationUrl}</code> <strong>Code:</strong> <code>{authDeviceCode}</code>
            </div>
          ) : null}
          <div style={{ marginTop: 8, display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button variant="outline" size="sm"  type="button" disabled={authCancelling} onClick={() => void cancelAuth()}>
              {authCancelling ? "Cancelling…" : "Cancel"}
            </Button>
          </div>
          {job.logs && job.logs.length ? <pre className={preClass}>{job.logs.join("\n")}</pre> : null}
        </div>
      ) : null}
    </>
  );
}
