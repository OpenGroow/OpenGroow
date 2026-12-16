import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createAuthWorkflow } = require("../docker/control-socket-auth-workflow.js") as {
  createAuthWorkflow: (options?: Record<string, unknown>) => {
    start(body?: Record<string, unknown>): Promise<any>;
    status(body?: Record<string, unknown>): Promise<any>;
    cancel(body?: Record<string, unknown>): Promise<any>;
    load(): Promise<void>;
  };
};

// The value the workflow wrote at a config path, through `openclaw config set`.
function configSet(runner: ReturnType<typeof vi.fn>, path: string): unknown {
  const call = runner.mock.calls.find(([, args]) => args.includes("set") && args.includes(path));
  return call ? JSON.parse(call[1].at(-1)) : undefined;
}

// Shape of the Gateway's `models.authStatus` answer.
function openAiProfiles(...profiles: Array<{ profileId: string; type: string }>) {
  return { providers: [{ provider: "openai", profiles }] };
}

function makeWorkflow(overrides: Record<string, unknown> = {}) {
  let currentTime = 10_000;
  const timers: Array<{ delay: number; callback: () => void; cleared: boolean }> = [];
  const fs = {
    mkdir: vi.fn().mockResolvedValue(undefined),
    writeFile: vi.fn().mockResolvedValue(undefined),
    rename: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn(),
    unlink: vi.fn().mockResolvedValue(undefined),
  };
  const runCommandCapture = vi.fn(async (_command: string, args: string[]) => {
    if (args.includes("plugins.allow") && args.includes("get")) {
      throw new Error("plugins.allow is not configured");
    }
    if (args.includes("models.providers.openai.models") && args.includes("get")) {
      throw new Error("model catalog is not configured");
    }
    return { stdout: "", stderr: "" };
  });
  const callGateway = vi.fn(async (_method: string, _params: unknown): Promise<unknown> => (
    openAiProfiles({ profileId: "openai:default", type: "oauth" })
  ));
  const workflow = createAuthWorkflow({
    callGateway,
    authSessionsPath: "/tmp/auth-sessions.json",
    fs,
    now: () => currentTime,
    setTimer: (callback: () => void, delay: number) => {
      const timer = { delay, callback, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer: { cleared: boolean }) => {
      timer.cleared = true;
    },
    runCommandCapture,
    ...overrides,
  });
  return {
    fs,
    runCommandCapture,
    timers,
    workflow,
    advance(ms: number) {
      currentTime += ms;
    },
  };
}

describe("createAuthWorkflow", () => {
  // The Gateway side of a sign-in: `models.authLogin` opens the wizard, then every
  // `wizard.next` answers with the next queued step (a promise holds the call open,
  // as the Gateway does while it waits for the user to sign in).
  function makeSignIn(overrides: Record<string, unknown> = {}) {
    const steps: unknown[] = [];
    const callGateway = vi.fn(async (method: string, params: unknown): Promise<unknown> => {
      if (method === "models.authLogin") return { sessionId: (params as { sessionId: string }).sessionId, done: false, status: "running" };
      if (method === "wizard.next") {
        const next = steps.shift();
        if (next === undefined) throw new Error("no step queued");
        return await next;
      }
      if (method === "wizard.cancel") return {};
      return openAiProfiles({ profileId: "openai:default", type: "oauth" });
    });
    const { workflow, runCommandCapture, timers } = makeWorkflow({ callGateway, ...overrides });
    return { callGateway, runCommandCapture, steps, timers, workflow };
  }

  const PROGRESS = { done: false, status: "running", step: { id: "s1", type: "progress", executor: "gateway", message: "Starting device code flow…" } };
  const CODE_STEP = {
    done: false,
    status: "running",
    step: {
      id: "s2",
      type: "progress",
      executor: "gateway",
      title: "OpenAI Codex device code",
      externalUrl: "https://auth.example.test/codex/device",
      deviceCode: { code: "ABCD-12345", expiresInMinutes: 15 },
    },
  };
  const DONE = { done: true, status: "done" };

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setImmediate(resolve));
  }

  async function statusOf(workflow: { status(body: Record<string, unknown>): Promise<any> }, id: string) {
    return (await workflow.status({ sessionId: id })).body.data;
  }

  it("runs start -> device code shown -> signed in -> succeeded through the Gateway wizard", async () => {
    const { callGateway, runCommandCapture, steps, workflow } = makeSignIn();
    steps.push(PROGRESS, CODE_STEP, DONE);
    const started = await workflow.start({ provider: "openai", model: "openai/model-1" });
    const id = started.body.data.sessionId;
    expect(started.body.data.status).toBe("running");

    await vi.waitFor(async () => expect((await statusOf(workflow, id)).status).toBe("succeeded"));
    const done = await statusOf(workflow, id);
    expect(done.authUrl).toBe("https://auth.example.test/codex/device");
    expect(done.deviceCode).toBe("ABCD-12345");
    expect(done.model).toBe("openai/model-1");
    expect(callGateway).toHaveBeenCalledWith("models.authLogin", { sessionId: id, authChoice: "openai/openai", agentId: "main" }, expect.anything());
    expect(configSet(runCommandCapture, "agents.defaults.model")).toEqual({ primary: "openai/model-1" });
    expect(configSet(runCommandCapture, "plugins.allow")).toEqual(["codex"]);
    expect(configSet(runCommandCapture, "models.providers.openai.models")).toEqual([{ id: "model-1", name: "model-1" }]);
  });

  it("shows the code and the link as soon as the Gateway gives them, while the user signs in", async () => {
    const { steps, workflow } = makeSignIn();
    steps.push(PROGRESS, CODE_STEP, new Promise(() => {}));
    const started = await workflow.start({ provider: "openai", model: "openai/model-1" });
    const id = started.body.data.sessionId;

    await vi.waitFor(async () => expect((await statusOf(workflow, id)).deviceCode).toBe("ABCD-12345"));
    const waiting = await statusOf(workflow, id);
    expect(waiting.status).toBe("running");
    expect(waiting.authUrl).toBe("https://auth.example.test/codex/device");
  });

  it("never selects a model on the Gateway: the user names it", async () => {
    const { callGateway, steps, workflow } = makeSignIn();
    steps.push(DONE);
    await workflow.start({ provider: "openai", model: "openai/model-1" });
    await settle();
    const params = callGateway.mock.calls.find(([method]) => method === "models.authLogin")![1] as Record<string, unknown>;
    expect(params).not.toHaveProperty("selectModel");
  });

  it("stops waiting for the code once it is shown: the sign-in then lasts as long as the user takes", async () => {
    const { steps, timers, workflow } = makeSignIn();
    steps.push(CODE_STEP, new Promise(() => {}));
    const started = await workflow.start({ provider: "openai", model: "openai/model-1" });
    await vi.waitFor(async () => expect((await statusOf(workflow, started.body.data.sessionId)).deviceCode).toBe("ABCD-12345"));
    expect(timers.find((timer) => timer.delay === 90_000)?.cleared).toBe(true);
  });

  it.each([
    ["no model", undefined],
    ["a model of another provider", "anthropic/model-1"],
  ])("refuses to start a sign-in with %s", async (_label, model) => {
    const { callGateway, workflow } = makeSignIn();
    const result = await workflow.start({ provider: "openai", model });
    expect(result.status).toBe(400);
    expect(result.body.error).toBe('model must be "openai/<model>"');
    expect(callGateway).not.toHaveBeenCalled();
  });

  it("refuses a provider that has no one-time-code sign-in", async () => {
    const { callGateway, workflow } = makeSignIn();
    const result = await workflow.start({ provider: "anthropic", model: "anthropic/model-1" });
    expect(result.status).toBe(400);
    expect(result.body.error).toMatch(/no one-time-code sign-in/);
    expect(callGateway).not.toHaveBeenCalled();
  });

  it("fails with the reason the Gateway gives, and links nothing", async () => {
    const log = vi.fn();
    const { runCommandCapture, steps, workflow } = makeSignIn({ log });
    steps.push(PROGRESS, { done: true, status: "error", error: "The code expired. Start again." });
    const started = await workflow.start({ provider: "openai", model: "openai/model-1" });
    const id = started.body.data.sessionId;

    await vi.waitFor(async () => expect((await statusOf(workflow, id)).status).toBe("failed"));
    const failed = await statusOf(workflow, id);
    expect(failed.error).toBe("The code expired. Start again.");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("The code expired. Start again."));
    expect(runCommandCapture).not.toHaveBeenCalled();
  });

  it("fails when the Gateway refuses to open the sign-in", async () => {
    const { callGateway, workflow } = makeSignIn();
    callGateway.mockImplementation(async (method: string) => {
      if (method === "models.authLogin") throw new Error("That provider login is no longer available.");
      return {};
    });
    const started = await workflow.start({ provider: "openai", model: "openai/model-1" });
    await vi.waitFor(async () => expect((await statusOf(workflow, started.body.data.sessionId)).status).toBe("failed"));
    expect((await statusOf(workflow, started.body.data.sessionId)).error).toBe("That provider login is no longer available.");
  });

  it("fails and closes the wizard on a step that needs an answer the one-time-code sign-in never asks for", async () => {
    const { callGateway, steps, workflow } = makeSignIn();
    steps.push({ done: false, status: "running", step: { id: "s9", type: "text", message: "Paste the redirect URL" } });
    const started = await workflow.start({ provider: "openai", model: "openai/model-1" });
    const id = started.body.data.sessionId;

    await vi.waitFor(async () => expect((await statusOf(workflow, id)).status).toBe("failed"));
    expect((await statusOf(workflow, id)).error).toMatch(/asked for an answer/);
    expect(callGateway).toHaveBeenCalledWith("wizard.cancel", { sessionId: id, closeInput: true }, expect.anything());
  });

  it("fails the session when the prompt timer expires, and closes the wizard", async () => {
    const { callGateway, steps, timers, workflow } = makeSignIn();
    steps.push(new Promise(() => {}));
    const started = await workflow.start({ provider: "openai", model: "openai/model-1" });
    const id = started.body.data.sessionId;
    timers.find((timer) => timer.delay === 90_000)?.callback();

    const result = await statusOf(workflow, id);
    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/sign-in code timed out/);
    expect(callGateway).toHaveBeenCalledWith("wizard.cancel", { sessionId: id, closeInput: true }, expect.anything());
  });

  it("cancels an active session on the Gateway, and ignores what the wizard answers after", async () => {
    const { callGateway, runCommandCapture, steps, workflow } = makeSignIn();
    let release: (value: unknown) => void = () => {};
    steps.push(new Promise((resolve) => { release = resolve; }));
    const started = await workflow.start({ provider: "openai", model: "openai/model-1" });
    const id = started.body.data.sessionId;

    const cancelled = await workflow.cancel({ sessionId: id });
    expect(cancelled.body.data.status).toBe("cancelled");
    expect(callGateway).toHaveBeenCalledWith("wizard.cancel", { sessionId: id, closeInput: true }, expect.anything());

    release(DONE);
    await settle();
    expect((await statusOf(workflow, id)).status).toBe("cancelled");
    expect(runCommandCapture).not.toHaveBeenCalled();
  });

  it("cancels the previous sign-in when a new one starts", async () => {
    const { callGateway, steps, workflow } = makeSignIn();
    steps.push(new Promise(() => {}), new Promise(() => {}));
    const first = await workflow.start({ provider: "openai", model: "openai/model-1" });
    await workflow.start({ provider: "openai", model: "openai/model-1" });
    expect((await statusOf(workflow, first.body.data.sessionId)).status).toBe("cancelled");
    expect(callGateway).toHaveBeenCalledWith("wizard.cancel", { sessionId: first.body.data.sessionId, closeInput: true }, expect.anything());
  });

  it("rejects an unknown session", async () => {
    const { workflow } = makeWorkflow();
    expect((await workflow.status({ sessionId: "missing" })).status).toBe(404);
  });

  it("hydrates an in-flight session as an explicit restart-recovery failure", async () => {
    const fixture = {
      sessions: [
        {
          sessionId: "recovered-session",
          provider: "openai",
          status: "running",
          logs: ["◇  OpenAI Codex device code ─╮"],
          createdAtMs: 1,
          updatedAtMs: 2,
        },
      ],
    };
    const { fs, workflow } = makeWorkflow();
    fs.readFile.mockResolvedValue(JSON.stringify(fixture));
    await workflow.load();

    const result = await workflow.status({ sessionId: "recovered-session" });
    expect(result.body.data.status).toBe("failed");
    expect(result.body.data.awaitingResume).toBe(true);
    expect(result.body.data.error).toMatch(/Gateway restarted/);
  });

  describe("activate", () => {
    it("reactivates a provider that already has a linked credential", async () => {
      const { workflow } = makeWorkflow();
      const result = await (workflow as any).activate({ provider: "openai", model: "openai/model-1" });
      expect(result.status).toBe(200);
      expect(result.body.data).toEqual({ provider: "openai", model: "openai/model-1" });
    });

    it("adds the chosen model to the catalog, keeping the models already there", async () => {
      const runCommandCapture = vi.fn(async (_command: string, args: string[]) => ({
        stdout: args.includes("get") && args.includes("models.providers.openai.models")
          ? JSON.stringify([{ id: "model-0", name: "model-0" }])
          : "",
        stderr: "",
      }));
      const { workflow } = makeWorkflow({ runCommandCapture });
      await (workflow as any).activate({ provider: "openai", model: "openai/model-1" });
      expect(configSet(runCommandCapture, "models.providers.openai.models")).toEqual([
        { id: "model-0", name: "model-0" },
        { id: "model-1", name: "model-1" },
      ]);
    });

    const CONFLICT = "The config file changed while this command was writing (config changed since last load), so nothing was changed.";

    function conflictingRunner(conflicts: number) {
      let remaining = conflicts;
      return vi.fn(async (_command: string, args: string[]) => {
        if (args.includes("auth") && args.includes("list")) {
          return { stdout: JSON.stringify({ profiles: [{ id: "openai:default", type: "oauth" }] }), stderr: "" };
        }
        if (args.includes("set") && args.includes("agents.defaults.model") && remaining-- > 0) {
          throw new Error(CONFLICT);
        }
        return { stdout: "", stderr: "" };
      });
    }

    it("retries when the Gateway rewrote the config under the write", async () => {
      const sleep = vi.fn().mockResolvedValue(undefined);
      const { workflow } = makeWorkflow({ runCommandCapture: conflictingRunner(2), sleep });
      const result = await (workflow as any).activate({ provider: "openai", model: "openai/model-1" });
      expect(result.status).toBe(200);
      expect(sleep).toHaveBeenCalledTimes(2);
    });

    it("recognises the conflict from the CLI's wrapper sentence alone", async () => {
      const sleep = vi.fn().mockResolvedValue(undefined);
      let first = true;
      const runCommandCapture = vi.fn(async (_command: string, args: string[]) => {
        if (args.includes("auth") && args.includes("list")) {
          return { stdout: JSON.stringify({ profiles: [{ id: "openai:default", type: "oauth" }] }), stderr: "" };
        }
        if (args.includes("set") && first) {
          first = false;
          throw new Error("The config file changed while this command was writing (new wording), so nothing was changed.");
        }
        return { stdout: "", stderr: "" };
      });
      const { workflow } = makeWorkflow({ runCommandCapture, sleep });
      const result = await (workflow as any).activate({ provider: "openai", model: "openai/model-1" });
      expect(result.status).toBe(200);
      expect(sleep).toHaveBeenCalledTimes(1);
    });

    it("gives up after repeated conflicts and surfaces the error", async () => {
      const sleep = vi.fn().mockResolvedValue(undefined);
      const { workflow } = makeWorkflow({ runCommandCapture: conflictingRunner(99), sleep });
      const result = await (workflow as any).activate({ provider: "openai", model: "openai/model-1" });
      expect(result.status).toBe(500);
      expect(result.body.error).toContain("config changed since last load");
    });

    it("does not retry other failures", async () => {
      const sleep = vi.fn().mockResolvedValue(undefined);
      const runCommandCapture = vi.fn(async (_command: string, args: string[]) => {
        if (args.includes("auth") && args.includes("list")) {
          return { stdout: JSON.stringify({ profiles: [{ id: "openai:default", type: "oauth" }] }), stderr: "" };
        }
        throw new Error("boom");
      });
      const { workflow } = makeWorkflow({ runCommandCapture, sleep });
      const result = await (workflow as any).activate({ provider: "openai", model: "openai/model-1" });
      expect(result.status).toBe(500);
      expect(sleep).not.toHaveBeenCalled();
    });

    it("rejects activation that names no model", async () => {
      const { workflow, runCommandCapture } = makeWorkflow();
      const result = await (workflow as any).activate({ provider: "openai" });
      expect(result.status).toBe(400);
      expect(result.body.error).toBe('model must be "openai/<model>"');
      expect(runCommandCapture).not.toHaveBeenCalled();
    });

    it("rejects activation when the provider has no saved credential", async () => {
      const { workflow } = makeWorkflow({ callGateway: vi.fn().mockResolvedValue(openAiProfiles()) });
      const result = await (workflow as any).activate({ provider: "openai", model: "openai/model-1" });
      expect(result.status).toBe(400);
      expect(result.body.error).toMatch(/No linked credential found/);
    });

    it("surfaces a failure to read saved credentials as a 500", async () => {
      const { workflow } = makeWorkflow({
        callGateway: vi.fn().mockRejectedValue(new Error("gateway unreachable")),
      });
      const result = await (workflow as any).activate({ provider: "openai", model: "openai/model-1" });
      expect(result.status).toBe(500);
      expect(result.body.error).toContain("gateway unreachable");
    });
  });

  describe("orderActivate", () => {
    it("switches a provider to its API-key credential and reorders auth.order", async () => {
      // `openclaw models auth list|order set` are offline-only while a Gateway
      // runs (OpenClaw 2026.12.11): the Gateway is asked instead.
      const callGateway = vi.fn(async (method: string) =>
        method === "models.authStatus"
          ? openAiProfiles(
              { profileId: "openai:oauth", type: "oauth" },
              { profileId: "openai:apikey", type: "api_key" },
            )
          : {},
      );
      const { workflow } = makeWorkflow({ callGateway });

      const result = await (workflow as any).orderActivate({
        provider: "openai",
        kind: "apikey",
        model: "openai/gpt-5.5",
      });
      expect(result.status).toBe(200);
      expect(result.body.data).toEqual({
        provider: "openai",
        kind: "apikey",
        model: "openai/gpt-5.5",
        profileId: "openai:apikey",
      });
      expect(callGateway).toHaveBeenCalledWith("models.authOrderSet", {
        provider: "openai",
        profileIds: ["openai:apikey", "openai:oauth"],
        agentId: "main",
      });
    });

    it("rejects an invalid kind before touching the runner", async () => {
      const runCommandCapture = vi.fn();
      const { workflow } = makeWorkflow({ runCommandCapture });
      const result = await (workflow as any).orderActivate({
        provider: "openai",
        kind: "not-a-kind",
        model: "openai/gpt-5.5",
      });
      expect(result.status).toBe(400);
      expect(runCommandCapture).not.toHaveBeenCalled();
    });

    it("rejects switching to a kind with no matching saved credential", async () => {
      const { workflow } = makeWorkflow();
      const result = await (workflow as any).orderActivate({
        provider: "openai",
        kind: "apikey",
        model: "openai/gpt-5.5",
      });
      expect(result.status).toBe(400);
      expect(result.body.error).toMatch(/No saved API-key credential found/);
    });
  });
});
