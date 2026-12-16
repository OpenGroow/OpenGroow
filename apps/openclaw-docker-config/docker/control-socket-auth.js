
// "openai" is OpenClaw's canonical provider id for OpenAI — both API-key
// auth and ChatGPT/Codex OAuth subscriptions resolve to it (see
// docs/concepts/oauth.md). Older "openai-codex" ids are legacy state that
// openclaw's own `doctor --fix` repairs to "openai"; do not reintroduce it.
//
// A ChatGPT/Codex OAuth subscription resolves to the "openai" provider id,
// but the runtime routes it through the separate "codex" plugin (native
// Codex app-server runtime). `openclaw onboard`'s old guided flow used to
// allow+enable that plugin as a side effect of its bigger setup; the
// narrower Gateway sign-in (`models.authLogin`, #291)
// only creates the auth.profiles credential and does neither — leaving the
// plugin blocked by plugins.allow, so the linked model resolves fine via
// `openclaw models list` (live plugin discovery) but fails at inference
// with "Unknown model" (verified end-to-end against a live gateway).
const AUTH_PROVIDER_PLUGIN_ID = {
  openai: "codex",
};

function pluginIdForAuthProvider(provider) {
  const normalized = typeof provider === "string" ? provider.trim() : "";
  return AUTH_PROVIDER_PLUGIN_ID[normalized] ?? null;
}

// `openclaw models list` resolves a linked OAuth subscription's model via
// live plugin discovery, but real inference is stricter: it requires an
// explicit models.providers.<id>.models[] config entry, or it fails with
// "Unknown model ... Add { "id": ..., "name": ... } to
// models.providers[...].models[] to register this provider model."
// (confirmed against a live gateway — `openclaw models list` succeeding is
// not sufficient evidence the model actually works). handleAiConfig's
// api-key path always writes this catalog entry; the OAuth path never did.
// Derives the { id, name } pair from the model the user chose, qualified as
// "<provider>/<model>". Null when the model is not one of that provider's.
function modelCatalogEntryForAuthProvider(provider, model) {
  const prefix = `${provider}/`;
  if (!provider || typeof model !== "string" || !model.startsWith(prefix)) {
    return null;
  }
  const modelId = model.slice(prefix.length);
  return modelId ? { id: modelId, name: modelId } : null;
}

// The Gateway's `models.authStatus` reports each saved credential's store type ("api_key" | "oauth" | "token") — a different
// vocabulary from the config-side `auth.profiles.<id>.mode` string
// ("api-key") that handleAiConfig writes. This maps our dashboard's
// (provider, kind) Provider identity (see GLOSSARY.md, #280) to that store
// type so #289's same-provider auth-order switch can find the right saved
// profile id without guessing it ahead of time.
const AUTH_PROFILE_TYPES_BY_KIND = {
  apikey: ["api_key"],
  subscription: ["oauth", "token"],
};

// Given the saved profiles for one provider (from `models.authStatus`)
// and which kind of credential the dashboard wants active, finds that
// profile and returns an `auth.order.<provider>` list with it moved first —
// the rest keep their relative order as a failover chain. Returns null when
// no saved profile matches the requested kind (the caller must link/config
// it first).
function resolveAuthOrderTarget(profiles, kind) {
  const wantedTypes = AUTH_PROFILE_TYPES_BY_KIND[kind];
  if (!wantedTypes || !Array.isArray(profiles)) {
    return null;
  }
  const ids = profiles
    .map((profile) => (typeof profile?.id === "string" ? profile.id.trim() : ""))
    .filter(Boolean);
  const target = profiles.find(
    (profile) =>
      typeof profile?.id === "string" &&
      profile.id.trim() &&
      wantedTypes.includes(profile.type),
  );
  if (!target) {
    return null;
  }
  const targetId = target.id.trim();
  const rest = ids.filter((id) => id !== targetId);
  return { profileId: targetId, order: [targetId, ...rest] };
}

function stripAnsiTerminalCodes(text) {
  return String(text || "")
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b[@-_]/g, "");
}

// Strict whitelist for provider ids: OpenClaw provider ids are lowercase tokens
// (openai, anthropic); this rejects anything a provider id shouldn't be.
const AUTH_PROVIDER_ID_PATTERN = /^[a-z0-9_-]+$/;

function isValidAuthProviderId(provider) {
  return typeof provider === "string" && AUTH_PROVIDER_ID_PATTERN.test(provider);
}

// The agent that owns the linked credentials. OpenClaw refuses a sign-in
// without an explicit owner as soon as several agents are configured, which
// every Instance with Templates installed is ("Multiple agents are configured,
// but the model command has no explicit owner").
const AUTH_AGENT_ID = "main";

// A running Gateway accepts one sign-in per provider here: the one-time code
// ("Codex login": the user types a code on the provider's page). The redirect-URL
// sign-in is refused, and so is `--force`: signing in again replaces the profile
// of the same account. The Gateway names a sign-in "<plugin>/<choice>", both read
// from the plugin's manifest (`providerAuthChoices`, here the OpenAI plugin's
// choice `openai`, declared with `appGuidedAuth: "device-code"`).
const AUTH_ONE_TIME_CODE_CHOICES = {
  openai: "openai/openai",
};

function oneTimeCodeAuthChoice(provider) {
  return AUTH_ONE_TIME_CODE_CHOICES[provider] ?? null;
}

module.exports = {
  AUTH_AGENT_ID,
  isValidAuthProviderId,
  modelCatalogEntryForAuthProvider,
  oneTimeCodeAuthChoice,
  pluginIdForAuthProvider,
  resolveAuthOrderTarget,
  stripAnsiTerminalCodes,
};
