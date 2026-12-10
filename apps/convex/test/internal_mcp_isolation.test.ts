import { describe, expect, it } from "vitest";
import {
  internalMcpServerKey,
  runtimeMcpServerKey,
  isolatedToolDeny,
  planInternalMcpSync,
} from "../internal_mcp/isolation";

// One Internal MCP server per Agent, and every Agent of the Instance denied the
// servers of the others (ADR-080). OpenClaw names an MCP server's tools
// `<prefix>__<tool>`, where the prefix keeps `[A-Za-z0-9_-]`, starts with a
// letter and is at most 30 characters (longer ones are cut, duplicates suffixed).

describe("Internal MCP server key", () => {
  it("is `opengroow-<name>` for an official Template's Agent when it fits OpenClaw's prefix rules", () => {
    expect(internalMcpServerKey("opengroow--source")).toBe("opengroow-source");
    expect(internalMcpServerKey("opengroow--strategy")).toBe("opengroow-strategy");
  });

  it("stays within 30 characters and distinct for long Agent ids", () => {
    expect(internalMcpServerKey("opengroow--social-engagement")).toBe("opengroow-social-engagement");
    const a = internalMcpServerKey("opengroow--a-template-name-far-too-long");
    const b = internalMcpServerKey("opengroow--a-template-name-far-too-long-2");
    expect(a.length).toBeLessThanOrEqual(30);
    expect(b.length).toBeLessThanOrEqual(30);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^opengroow_[a-z0-9-]+$/);
  });

  it("never contains a double underscore, so `<key>__*` matches only that server's tools", () => {
    const key = internalMcpServerKey("my__agent");
    expect(key).not.toContain("__");
    expect(key.length).toBeLessThanOrEqual(30);
  });

  it("is stable", () => {
    expect(internalMcpServerKey("opengroow--social-engagement")).toBe(internalMcpServerKey("opengroow--social-engagement"));
  });

  it("cannot coincide between a readable and a shortened form", () => {
    // A readable key starts with `og-`, a shortened one with `opengroow_`.
    const shortened = internalMcpServerKey("an-agent-id-that-is-far-too-long-for-a-prefix");
    expect(shortened.startsWith("opengroow_")).toBe(true);
    expect(internalMcpServerKey(shortened.slice(3))).not.toBe(shortened);
  });
});

describe("Runtime key of a Template's MCP server", () => {
  it("is the Agent's own key for the Internal MCP and the declared name otherwise", () => {
    expect(runtimeMcpServerKey({ name: "opengroow", internal: { tools: [] } }, "opengroow--source")).toBe("opengroow-source");
    expect(runtimeMcpServerKey({ name: "seo-mcp" }, "opengroow--seo")).toBe("seo-mcp");
  });
});

describe("Isolated tool deny", () => {
  it("adds the other Agents' server globs after the existing entries", () => {
    expect(isolatedToolDeny(["sessions_spawn", "sessions_yield"], ["opengroow-strategy"])).toEqual([
      "sessions_spawn",
      "sessions_yield",
      "opengroow-strategy__*",
    ]);
  });

  it("replaces the isolation entries of an earlier sync and keeps everything else", () => {
    expect(
      isolatedToolDeny(["opengroow-gone__*", "browser", "opengroow_abc-12345678__*"], ["opengroow-source"]),
    ).toEqual(["browser", "opengroow-source__*"]);
  });

  it("is empty when there is nothing to deny", () => {
    expect(isolatedToolDeny(undefined, [])).toEqual([]);
  });
});

const URL = "http://host.docker.internal:3211/internal-mcp";
const server = (token: string) => ({ transport: "streamable-http", url: URL, headers: { Authorization: `Bearer ${token}` } });

describe("Internal MCP sync plan", () => {
  it("gives each Agent its own server and denies it the others, Agents without the Internal MCP included", () => {
    const plan = planInternalMcpSync({
      internalAgents: [
        { agentId: "opengroow--source", server: server("ogt_source") },
        { agentId: "opengroow--strategy", server: server("ogt_strategy") },
      ],
      runtimeAgents: {
        main: {},
        "opengroow--source": {},
        "opengroow--strategy": { tools: { deny: [] } },
        "opengroow--social-engagement": { tools: { deny: ["sessions_spawn", "sessions_yield"], exec: { host: "node" } } },
      },
      runtimeServers: { "seo-mcp": { url: "http://127.0.0.1:4000/mcp" } },
    });

    expect(plan.serversToMerge).toEqual({
      "opengroow-source": server("ogt_source"),
      "opengroow-strategy": server("ogt_strategy"),
    });
    expect(plan.denyAssignments).toEqual([
      { path: "agents.entries.main.tools.deny", value: ["opengroow-source__*", "opengroow-strategy__*"] },
      { path: "agents.entries.opengroow--source.tools.deny", value: ["opengroow-strategy__*"] },
      { path: "agents.entries.opengroow--strategy.tools.deny", value: ["opengroow-source__*"] },
      {
        path: "agents.entries.opengroow--social-engagement.tools.deny",
        value: ["sessions_spawn", "sessions_yield", "opengroow-source__*", "opengroow-strategy__*"],
      },
    ]);
    expect(plan.keysToRemove).toEqual([]);
  });

  it("removes Internal MCP entries no active Agent owns, the former shared entry included, and leaves other servers", () => {
    const plan = planInternalMcpSync({
      internalAgents: [{ agentId: "opengroow--source", server: server("ogt_source") }],
      runtimeAgents: { "opengroow--source": {} },
      runtimeServers: {
        opengroow: { url: "http://127.0.0.1:3211/internal-mcp" },
        "opengroow-strategy": { url: "http://127.0.0.1:3211/internal-mcp" },
        "opengroow-source": { url: "http://127.0.0.1:3211/internal-mcp" },
        "seo-mcp": { url: "http://127.0.0.1:4000/mcp" },
      },
    });
    expect(plan.keysToRemove).toEqual(["opengroow", "opengroow-strategy"]);
    expect(plan.denyAssignments).toEqual([]);
  });

  it("writes nothing for an Agent whose deny list is already isolated", () => {
    const plan = planInternalMcpSync({
      internalAgents: [
        { agentId: "opengroow--a", server: server("ogt_a") },
        { agentId: "opengroow--b", server: server("ogt_b") },
      ],
      runtimeAgents: { "opengroow--a": { tools: { deny: ["opengroow-b__*"] } }, "opengroow--b": { tools: { deny: ["opengroow-a__*"] } } },
      runtimeServers: {},
    });
    expect(plan.denyAssignments).toEqual([]);
  });

  it("drops the isolation entries of a deactivated Agent from the others", () => {
    const plan = planInternalMcpSync({
      internalAgents: [],
      runtimeAgents: { a: { tools: { deny: ["sessions_spawn", "opengroow-b__*"] } } },
      runtimeServers: { "opengroow-b": { url: URL } },
    });
    expect(plan.keysToRemove).toEqual(["opengroow-b"]);
    expect(plan.denyAssignments).toEqual([{ path: "agents.entries.a.tools.deny", value: ["sessions_spawn"] }]);
  });
});
