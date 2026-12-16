import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  isValidAuthProviderId,
  modelCatalogEntryForAuthProvider,
  oneTimeCodeAuthChoice,
  pluginIdForAuthProvider,
  resolveAuthOrderTarget,
} = require("../docker/control-socket-auth.js") as {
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
  oneTimeCodeAuthChoice: (provider: string) => string | null;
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

  describe("oneTimeCodeAuthChoice", () => {
    it("names the one-time-code sign-in of the OpenAI plugin: <plugin>/<choice>", () => {
      expect(oneTimeCodeAuthChoice("openai")).toBe("openai/openai");
    });

    it("has none for a provider without one", () => {
      expect(oneTimeCodeAuthChoice("anthropic")).toBeNull();
      expect(oneTimeCodeAuthChoice("")).toBeNull();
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
});
