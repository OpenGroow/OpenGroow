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
  it("is the Agent's OpenClaw id behind a fixed marker when it fits OpenClaw's prefix rules", () => {
    expect(internalMcpServerKey("opengroow--source")).toBe("og-opengroow--source");
    expect(internalMcpServerKey("opengroow--strategy")).toBe("og-opengroow--strategy");
  });

  it("stays within 30 characters and distinct for long Agent ids", () => {
    const a = internalMcpServerKey("opengroow--social-engagement");
    const b = internalMcpServerKey("opengroow--social-engagement-2");
    expect(a.length).toBeLessThanOrEqual(30);
    expect(b.length).toBeLessThanOrEqual(30);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^og_[a-z0-9-]+$/);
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
    // A readable key starts with `og-`, a shortened one with `og_`.
    const shortened = internalMcpServerKey("an-agent-id-that-is-far-too-long-for-a-prefix");
    expect(shortened.startsWith("og_")).toBe(true);
    expect(internalMcpServerKey(shortened.slice(3))).not.toBe(shortened);
  });
});

describe("Runtime key of a Template's MCP server", () => {
  it("is the Agent's own key for the Internal MCP and the declared name otherwise", () => {
    expect(runtimeMcpServerKey({ name: "opengroow", internal: { tools: [] } }, "opengroow--source")).toBe("og-opengroow--source");
    expect(runtimeMcpServerKey({ name: "seo-mcp" }, "opengroow--seo")).toBe("seo-mcp");
  });
});

describe("Isolated tool deny", () => {
  it("adds the other Agents' server globs after the existing entries", () => {
    expect(isolatedToolDeny(["sessions_spawn", "sessions_yield"], ["og-opengroow--strategy"])).toEqual([
      "sessions_spawn",
      "sessions_yield",
      "og-opengroow--strategy__*",
    ]);
  });

  it("replaces the isolation entries of an earlier sync and keeps everything else", () => {
    expect(
      isolatedToolDeny(["og-opengroow--gone__*", "browser", "og_abc-12345678__*"], ["og-opengroow--source"]),
    ).toEqual(["browser", "og-opengroow--source__*"]);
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
      "og-opengroow--source": server("ogt_source"),
      "og-opengroow--strategy": server("ogt_strategy"),
    });
    expect(plan.denyAssignments).toEqual([
      { path: "agents.entries.main.tools.deny", value: ["og-opengroow--source__*", "og-opengroow--strategy__*"] },
      { path: "agents.entries.opengroow--source.tools.deny", value: ["og-opengroow--strategy__*"] },
      { path: "agents.entries.opengroow--strategy.tools.deny", value: ["og-opengroow--source__*"] },
      {
        path: "agents.entries.opengroow--social-engagement.tools.deny",
        value: ["sessions_spawn", "sessions_yield", "og-opengroow--source__*", "og-opengroow--strategy__*"],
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
        "og-opengroow--strategy": { url: "http://127.0.0.1:3211/internal-mcp" },
        "og-opengroow--source": { url: "http://127.0.0.1:3211/internal-mcp" },
        "seo-mcp": { url: "http://127.0.0.1:4000/mcp" },
      },
    });
    expect(plan.keysToRemove).toEqual(["opengroow", "og-opengroow--strategy"]);
    expect(plan.denyAssignments).toEqual([]);
  });

  it("writes nothing for an Agent whose deny list is already isolated", () => {
    const plan = planInternalMcpSync({
      internalAgents: [
        { agentId: "a", server: server("ogt_a") },
        { agentId: "b", server: server("ogt_b") },
      ],
      runtimeAgents: { a: { tools: { deny: ["og-b__*"] } }, b: { tools: { deny: ["og-a__*"] } } },
      runtimeServers: {},
    });
    expect(plan.denyAssignments).toEqual([]);
  });

  it("drops the isolation entries of a deactivated Agent from the others", () => {
    const plan = planInternalMcpSync({
      internalAgents: [],
      runtimeAgents: { a: { tools: { deny: ["sessions_spawn", "og-b__*"] } } },
      runtimeServers: { "og-b": { url: URL } },
    });
    expect(plan.keysToRemove).toEqual(["og-b"]);
    expect(plan.denyAssignments).toEqual([{ path: "agents.entries.a.tools.deny", value: ["sessions_spawn"] }]);
  });
});
