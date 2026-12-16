import type { DockerRunner } from "./default-docker-runner.js";

// OpenClaw 2026.12.11 keeps a lock on its state in the Instance's volume. The
// container that held it is gone after a recreation (`pnpm openclaw:local`), so
// the new Gateway waits for "the previous Gateway to stop" and never starts.
// `openclaw gateway recover-lock` names the holder (the hostname of its
// container, "holder 101 at <host>/pid-ns ...") and wants the caller to verify
// it has stopped before it accepts `--confirm <fingerprint>`.
export type GatewayLockOutcome = "none" | "recovered" | "held";

const HOLDER_HOST = /holder \d+ at ([0-9a-f]{12})\//g;
const FINGERPRINT = /Confirmation fingerprint: ([0-9a-f]{64})/;
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export async function findRunningGatewayId(dockerRunner: DockerRunner, project: string): Promise<string | undefined> {
  const ps = await dockerRunner([
    "ps",
    "-q",
    "--no-trunc",
    "--filter",
    `label=com.docker.compose.project=${project}`,
    "--filter",
    "label=com.docker.compose.service=openclaw-gateway",
  ]);
  return ps.stdout.split("\n").map((line) => line.trim()).find(Boolean);
}

export async function recoverStaleGatewayLock(
  dockerRunner: DockerRunner,
  gatewayId: string,
): Promise<GatewayLockOutcome> {
  const recoverLock = ["exec", gatewayId, "openclaw", "gateway", "recover-lock"];
  // It exits non-zero while a holder is recorded: read what it says, not its code.
  const preview = await dockerRunner(recoverLock);
  const text = `${preview.stdout}\n${preview.stderr}`.replace(ANSI, "");
  const fingerprint = FINGERPRINT.exec(text)?.[1];
  const holders = new Set([...text.matchAll(HOLDER_HOST)].map((match) => match[1]));
  if (!fingerprint || holders.size === 0) {
    return "none";
  }

  // A container's hostname is its short id: the Gateway holding its own lock is healthy.
  holders.delete(gatewayId.slice(0, 12));
  if (holders.size === 0) {
    return "none";
  }
  const running = await dockerRunner(["ps", "-q"]);
  const runningIds = new Set(running.stdout.split("\n").map((line) => line.trim().slice(0, 12)).filter(Boolean));
  if ([...holders].some((host) => runningIds.has(host))) {
    return "held";
  }

  const confirmed = await dockerRunner([...recoverLock, "--confirm", fingerprint]);
  if (confirmed.code !== 0) {
    throw new Error(`openclaw gateway recover-lock failed: ${(confirmed.stderr || confirmed.stdout).trim()}`);
  }
  return "recovered";
}
