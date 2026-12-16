import { describe, expect, it } from "vitest";
import { findRunningGatewayId, recoverStaleGatewayLock } from "../src/gateway-lock.js";
import type { DockerRunner } from "../src/default-docker-runner.js";

const GATEWAY = "aaaaaaaaaaaa1111111111111111111111111111111111111111111111111111";
const FINGERPRINT = "f".repeat(64);

function recoverLockOutput(holderHost: string | null): string {
  if (!holderHost) return "No Gateway lock needs recovery.\n";
  return [
    `/home/node/.openclaw/tmp/openclaw-1000/state.c3867134fe5820b9.lock: holder 101 at ${holderHost}/pid-ns 4026532573, last renewed 70 s ago. Stop the holder before retrying.`,
    `SQLite Gateway owner lease: holder 101 at ${holderHost}/pid-ns 4026532573, last renewed 70 s ago. Stop the holder before retrying.`,
    "Independently verify that the recorded holder has stopped.",
    `Confirmation fingerprint: ${FINGERPRINT}`,
    "",
  ].join("\n");
}

// A docker CLI that knows which containers run and what `recover-lock` answers.
function makeDocker(opts: { holderHost: string | null; running: string[]; confirmCode?: number }) {
  const calls: string[][] = [];
  const dockerRunner: DockerRunner = async (args) => {
    calls.push(args);
    if (args[0] === "ps") return { code: 0, stdout: opts.running.join("\n"), stderr: "" };
    if (args[0] === "exec" && args.includes("--confirm")) {
      return { code: opts.confirmCode ?? 0, stdout: "Gateway lock recovery completed.", stderr: "" };
    }
    if (args[0] === "exec") return { code: 1, stdout: "", stderr: recoverLockOutput(opts.holderHost) };
    throw new Error(`Unexpected docker invocation: ${args.join(" ")}`);
  };
  return { calls, dockerRunner };
}

const confirmCalls = (calls: string[][]) => calls.filter((args) => args.includes("--confirm"));

describe("recoverStaleGatewayLock", () => {
  it("confirms the recovery when the holder is a container that no longer exists", async () => {
    const { calls, dockerRunner } = makeDocker({ holderHost: "bbbbbbbbbbbb", running: ["aaaaaaaaaaaa"] });

    expect(await recoverStaleGatewayLock(dockerRunner, GATEWAY)).toBe("recovered");
    expect(confirmCalls(calls)).toEqual([
      ["exec", GATEWAY, "openclaw", "gateway", "recover-lock", "--confirm", FINGERPRINT],
    ]);
  });

  it("leaves the lock alone while another container still holds it", async () => {
    const { calls, dockerRunner } = makeDocker({ holderHost: "bbbbbbbbbbbb", running: ["aaaaaaaaaaaa", "bbbbbbbbbbbb"] });

    expect(await recoverStaleGatewayLock(dockerRunner, GATEWAY)).toBe("held");
    expect(confirmCalls(calls)).toEqual([]);
  });

  it("leaves a lock the Gateway itself holds", async () => {
    const { calls, dockerRunner } = makeDocker({ holderHost: "aaaaaaaaaaaa", running: ["aaaaaaaaaaaa"] });

    expect(await recoverStaleGatewayLock(dockerRunner, GATEWAY)).toBe("none");
    expect(confirmCalls(calls)).toEqual([]);
  });

  it("does nothing when no lock needs recovery", async () => {
    const { calls, dockerRunner } = makeDocker({ holderHost: null, running: ["aaaaaaaaaaaa"] });

    expect(await recoverStaleGatewayLock(dockerRunner, GATEWAY)).toBe("none");
    expect(confirmCalls(calls)).toEqual([]);
  });

  it("reports a recovery the Gateway refused", async () => {
    const { dockerRunner } = makeDocker({ holderHost: "bbbbbbbbbbbb", running: ["aaaaaaaaaaaa"], confirmCode: 1 });

    await expect(recoverStaleGatewayLock(dockerRunner, GATEWAY)).rejects.toThrow(/recover-lock/);
  });
});

describe("findRunningGatewayId", () => {
  it("finds the running gateway of one compose project", async () => {
    const calls: string[][] = [];
    const dockerRunner: DockerRunner = async (args) => {
      calls.push(args);
      return { code: 0, stdout: `${GATEWAY}\n`, stderr: "" };
    };

    expect(await findRunningGatewayId(dockerRunner, "openclaw-abc123")).toBe(GATEWAY);
    expect(calls[0]).toEqual([
      "ps",
      "-q",
      "--no-trunc",
      "--filter",
      "label=com.docker.compose.project=openclaw-abc123",
      "--filter",
      "label=com.docker.compose.service=openclaw-gateway",
    ]);
  });

  it("is undefined when the gateway does not run", async () => {
    const dockerRunner: DockerRunner = async () => ({ code: 0, stdout: "", stderr: "" });
    expect(await findRunningGatewayId(dockerRunner, "openclaw-abc123")).toBeUndefined();
  });
});
