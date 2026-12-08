import { describe, expect, it } from "vitest";
import { readClawPackageFixture, withFile } from "./__fixtures__/claw-package.js";
import { validateWithImages } from "./__fixtures__/with-images.js";

// ADR-098: any Template may declare the strategy Job types, with what their Runs need.

const files = readClawPackageFixture("strategy");
const profile = files.find((f) => f.path === "profiles/opengroow.yml")!.content;

/** The fixture without some lines of its profile (a tool or a context provider). */
const without = (...names: string[]) =>
  withFile(files, "profiles/opengroow.yml", names.reduce((text, name) => text.replace(new RegExp(`^\\s+- ${name}\\n`, "m"), ""), profile));

const errorsOf = (...names: string[]) => {
  const result = validateWithImages(without(...names));
  return result.ok ? [] : result.errors;
};

describe("a package declaring a strategy Job type", () => {
  it("is accepted when it declares what both Jobs need", () => {
    expect(validateWithImages(files)).toMatchObject({ ok: true, id: "@acme/strategy" });
  });

  it("is refused naming the tool and the context provider the Strategic Review misses", () => {
    expect(errorsOf("get_analytics_summary", "strategic-review-period")).toEqual([
      'Template "@acme/strategy" is refused: the Job type "strategic_review" needs the Internal MCP tool get_analytics_summary and the context provider "strategic-review-period"',
    ]);
  });

  it("is refused naming what each of its Jobs misses", () => {
    expect(errorsOf("get_strategic_memory", "list_sources", "content-planning-targets")).toEqual([
      'Template "@acme/strategy" is refused: the Job type "strategic_review" needs the Internal MCP tool get_strategic_memory; the Job type "content_planning" needs the Internal MCP tools get_strategic_memory, list_sources and the context provider "content-planning-targets"',
    ]);
  });

  it("is refused naming every tool when it declares no Internal MCP", () => {
    const none = profile.replace(/^mcpServers:\n(?: .*\n)+/m, "mcpServers: []\n");
    const result = validateWithImages(withFile(files, "profiles/opengroow.yml", none));
    expect(result).toMatchObject({
      ok: false,
      errors: [expect.stringContaining("get_strategic_memory, get_analytics_summary, list_publications, list_production_recipes")],
    });
  });
});
