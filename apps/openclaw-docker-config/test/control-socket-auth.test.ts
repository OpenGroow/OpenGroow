import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  buildAuthLoginShellCommand,
  isValidAuthProviderId,
  modelCatalogEntryForAuthProvider,
  pluginIdForAuthProvider,
  resolveAuthOrderTarget,
  shellQuoteArg,
  readDeviceCodeSignIn,
} = require("../docker/control-socket-auth.js") as {
  buildAuthLoginShellCommand: (provider: string) => string;
  isValidAuthProviderId: (provider: string) => boolean;
  modelCatalogEntryForAuthProvider: (
    provider: string,
    model: string,
  ) => { id: string; name: string } | null;
  pluginIdForAuthProvider: (provider: string) => string | null;
  resolveAuthOrderTarget: (
    profiles: Array<{ id?: string; type?: string }>,
    kind: "apikey" | "subscription",
  ) => { profileId: string; order: string[] } | null;
  shellQuoteArg: (value: string) => string;
  readDeviceCodeSignIn: (lines: string[]) => { verificationUrl?: string; deviceCode?: string };
};

describe("control-socket auth automation", () => {
  it("maps openai's OAuth subscription to the codex runtime plugin", () => {
    // A ChatGPT/Codex OAuth subscription resolves to provider id "openai",
    // but the runtime routes it through the separate "codex" plugin —
    // verified end-to-end: without allowing+enabling this plugin, the
    // linked model resolves via `openclaw models list` but fails at
    // inference with "Unknown model".
    expect(pluginIdForAuthProvider("openai")).toBe("codex");
  });

  it("returns null for a provider with no known runtime plugin", () => {
    expect(pluginIdForAuthProvider("xiaomi")).toBeNull();
    expect(pluginIdForAuthProvider("")).toBeNull();
    expect(pluginIdForAuthProvider(undefined as unknown as string)).toBeNull();
  });

  it("derives the model catalog entry a linked OAuth subscription needs from the chosen model", () => {
    // Confirmed against a live gateway: `openclaw models list` resolves a
    // subscription model via live plugin discovery even with no config entry,
    // but real inference fails with FailoverError: Unknown model until
    // models.providers.<id>.models[] contains { id, name }.
    expect(modelCatalogEntryForAuthProvider("openai", "openai/model-1")).toEqual({
      id: "model-1",
      name: "model-1",
    });
  });

  it("has no catalog entry for a model that is not the provider's", () => {
    expect(modelCatalogEntryForAuthProvider("openai", "model-1")).toBeNull();
    expect(modelCatalogEntryForAuthProvider("openai", "anthropic/model-1")).toBeNull();
    expect(modelCatalogEntryForAuthProvider("openai", "openai/")).toBeNull();
    expect(modelCatalogEntryForAuthProvider("openai", "")).toBeNull();
  });

  describe("readDeviceCodeSignIn", () => {
    // The notes OpenClaw 2026.12.11 prints on stderr for the device-code sign-in
    // (clack boxes: the verification URL, then the one-time code under its title).
    const SCREEN = [
      "◇  Open this URL to continue ───────────╮",
      "│                                        │",
      "│  https://auth.example.test/codex/device │",
      "│                                        │",
      "├────────────────────────────────────────╯",
      "◇  OpenAI Codex device code ─╮",
      "│                           │",
      "│  ABCD-12345               │",
      "│                           │",
      "├───────────────────────────╯",
    ];

    it("reads the verification URL and the one-time code off the boxes", () => {
      expect(readDeviceCodeSignIn(SCREEN)).toEqual({
        verificationUrl: "https://auth.example.test/codex/device",
        deviceCode: "ABCD-12345",
      });
    });

    it("reads what is already there while the rest is still to come", () => {
      expect(readDeviceCodeSignIn(SCREEN.slice(0, 5))).toEqual({
        verificationUrl: "https://auth.example.test/codex/device",
        deviceCode: undefined,
      });
    });

    it("reads a URL wrapped in angle brackets", () => {
      expect(readDeviceCodeSignIn(["URL: <https://auth.example.test/codex/device>"]).verificationUrl).toBe(
        "https://auth.example.test/codex/device",
      );
    });

    it("does not take a word of the screen for the code", () => {
      expect(readDeviceCodeSignIn(["◇  OpenAI Codex device code ─╮", "│  Starting OPENAI-CODEX login…  │"]).deviceCode).toBeUndefined();
    });
  });

  describe("resolveAuthOrderTarget", () => {
    // openclaw's `models auth list --provider <id> --json` reports the
    // credential-store `type` ("api_key" / "oauth" / "token"), not the
    // config-side auth.profiles mode string ("api-key") — see #289.
    const profiles = [
      { id: "openai:default", type: "api_key" },
      { id: "openai:ritsuko", type: "oauth" },
    ];

    it("picks the api_key profile first, with the rest appended after it", () => {
      expect(resolveAuthOrderTarget(profiles, "apikey")).toEqual({
        profileId: "openai:default",
        order: ["openai:default", "openai:ritsuko"],
      });
    });

    it("picks the oauth profile first, with the rest appended after it", () => {
      expect(resolveAuthOrderTarget(profiles, "subscription")).toEqual({
        profileId: "openai:ritsuko",
        order: ["openai:ritsuko", "openai:default"],
      });
    });

    it("treats a token-type profile as a subscription credential", () => {
      const tokenProfiles = [
        { id: "anthropic:default", type: "api_key" },
        { id: "anthropic:setup-token", type: "token" },
      ];
      expect(resolveAuthOrderTarget(tokenProfiles, "subscription")).toEqual({
        profileId: "anthropic:setup-token",
        order: ["anthropic:setup-token", "anthropic:default"],
      });
    });

    it("returns null when no profile of the requested kind is saved", () => {
      expect(resolveAuthOrderTarget([{ id: "openai:default", type: "api_key" }], "subscription")).toBeNull();
    });

    it("returns null for an empty or non-array profile list", () => {
      expect(resolveAuthOrderTarget([], "apikey")).toBeNull();
      expect(resolveAuthOrderTarget(undefined as unknown as [], "apikey")).toBeNull();
    });

    it("returns null for an unknown kind", () => {
      expect(
        resolveAuthOrderTarget(profiles, "unknown" as unknown as "apikey"),
      ).toBeNull();
    });

    it("ignores profile entries with no id", () => {
      const withBlank = [{ id: "", type: "api_key" }, { id: "openai:ritsuko", type: "oauth" }];
      expect(resolveAuthOrderTarget(withBlank, "subscription")).toEqual({
        profileId: "openai:ritsuko",
        order: ["openai:ritsuko"],
      });
    });
  });

  describe("isValidAuthProviderId", () => {
    it("accepts lowercase alphanumeric provider ids with dashes and underscores", () => {
      expect(isValidAuthProviderId("openai")).toBe(true);
      expect(isValidAuthProviderId("openai-codex")).toBe(true);
      expect(isValidAuthProviderId("openai_codex_2")).toBe(true);
    });

    it("rejects anything that isn't a strict [a-z0-9_-]+ token", () => {
      expect(isValidAuthProviderId("OpenAI")).toBe(false);
      expect(isValidAuthProviderId("openai; rm -rf /")).toBe(false);
      expect(isValidAuthProviderId("openai'$(whoami)")).toBe(false);
      expect(isValidAuthProviderId("")).toBe(false);
      expect(isValidAuthProviderId(" openai")).toBe(false);
      expect(isValidAuthProviderId(undefined as unknown as string)).toBe(false);
    });
  });

  describe("shellQuoteArg", () => {
    it("wraps a plain value in single quotes", () => {
      expect(shellQuoteArg("openai")).toBe("'openai'");
    });

    it("escapes embedded single quotes so the value can't break out of the quoting", () => {
      expect(shellQuoteArg("a'b")).toBe("'a'\\''b'");
    });

    it("neutralizes shell metacharacters and injection attempts", () => {
      const malicious = "openai'; rm -rf / #";
      const quoted = shellQuoteArg(malicious);
      expect(quoted).toBe("'openai'\\''; rm -rf / #'");
    });
  });

  describe("buildAuthLoginShellCommand", () => {
    it("builds a fully quoted openclaw models auth login command", () => {
      expect(buildAuthLoginShellCommand("openai")).toBe(
        "'openclaw' 'models' 'auth' 'login' '--provider' 'openai' '--device-code' '--agent' 'main'",
      );
    });

    it("never forces: OpenClaw refuses --force while the Gateway runs", () => {
      expect(buildAuthLoginShellCommand("openai")).not.toContain("--force");
    });

    it("names the owning agent: OpenClaw refuses the login once Templates have added agents", () => {
      // Without --agent, `openclaw models auth login` fails with "Multiple agents
      // are configured, but the model command has no explicit owner".
      expect(buildAuthLoginShellCommand("openai")).toContain("'--agent' 'main'");
    });

    it("quotes an injection attempt in the provider id rather than executing it", () => {
      const command = buildAuthLoginShellCommand("openai'; rm -rf / #");
      // The malicious text stays inert *inside* single quotes; what matters
      // is that the embedded `'` was escaped so it can't close the quoting
      // early and let the rest run as a shell command.
      expect(command).toContain("--provider' 'openai'\\''; rm -rf / #'");
    });
  });
});
