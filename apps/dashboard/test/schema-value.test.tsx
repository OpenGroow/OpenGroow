/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SchemaDisplay, SchemaFields, SchemaValue, type JsonSchema } from "../src/components/schema-value";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(node: React.ReactNode) {
  await act(async () => root.render(node));
}

const labels = () => Array.from(container.querySelectorAll("dt, summary [data-title]")).map((el) => el.textContent);

// The Sources pages render analyses through these components (ADR-051): what they show today must not change.
describe("SchemaFields and SchemaValue on Source analyses", () => {
  it("labels fields from the schema title, else the humanized key, in schema order then undeclared keys", async () => {
    const schema: JsonSchema = { properties: { hook: { title: "Opening hook" }, search_volume: {} } };
    await render(<SchemaFields value={{ extra: "kept", search_volume: 1200, hook: "Did you know?" }} schema={schema} />);
    expect(labels()).toEqual(["Opening hook", "Search volume", "Extra"]);
    expect(container.textContent).toContain("Did you know?");
    expect(container.textContent).toContain("1200");
    expect(container.textContent).toContain("kept");
  });

  it("resolves local $ref for labels", async () => {
    const schema: JsonSchema = { properties: { tone: { $ref: "#/$defs/tone" } }, $defs: { tone: { title: "Tone of voice" } } };
    await render(<SchemaFields value={{ tone: "playful" }} schema={schema} />);
    expect(labels()).toEqual(["Tone of voice"]);
  });

  it("renders scalars: booleans as Yes/No, null as a dash, URLs as links", async () => {
    await render(<SchemaFields value={{ viral: true, paid: false, missing: null, link: "https://example.com/article-1" }} />);
    expect(container.textContent).toContain("Yes");
    expect(container.textContent).toContain("No");
    expect(container.textContent).toContain("—");
    expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.com/article-1");
  });

  it("renders a list of scalars as chips and an empty list as None", async () => {
    await render(<SchemaFields value={{ tags: ["one", "two"], none: [] }} />);
    expect(Array.from(container.querySelectorAll("[data-chip]")).map((c) => c.textContent)).toEqual(["one", "two"]);
    expect(container.textContent).toContain("None");
  });

  it("renders a list of flat objects as a table with labelled columns", async () => {
    const schema: JsonSchema = { properties: { beats: { items: { properties: { at: { title: "Time" }, text: {} } } } } };
    await render(<SchemaFields value={{ beats: [{ text: "Intro", at: 0 }, { text: "Outro", at: 9 }] }} schema={schema} />);
    expect(Array.from(container.querySelectorAll("th")).map((th) => th.textContent)).toEqual(["Time", "Text"]);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
  });

  it("folds a nested object under its label", async () => {
    await render(<SchemaFields value={{ audience: { age: "25-34" } }} />);
    const details = container.querySelector("details");
    expect(details?.querySelector("summary [data-title]")?.textContent).toBe("Audience");
    expect(details?.textContent).toContain("25-34");
  });

  it("renders a bare scalar through SchemaValue", async () => {
    await render(<SchemaValue value={42} />);
    expect(container.textContent).toBe("42");
  });
});

describe("SchemaValue on a Technical Recipe", () => {
  const node = { oneOf: [{ $ref: "#/definitions/text" }, { $ref: "#/definitions/image" }] };
  const definitions = {
    text: { type: "object", required: ["kind"], properties: { kind: { const: "text" }, content: { title: "Displayed text" } } },
    image: { type: "object", required: ["kind"], properties: { kind: { const: "image" }, fit: { title: "Image fit" } } },
  };

  it("labels the fields of a value from the oneOf branch it matches", async () => {
    const schema: JsonSchema = { properties: { node }, definitions };
    await render(<SchemaFields value={{ node: { kind: "image", fit: "contain" } }} schema={schema} />);
    expect(labels()).toContain("Image fit");
  });

  it("falls back to humanized keys when no branch matches", async () => {
    const schema: JsonSchema = { properties: { node }, definitions };
    await render(<SchemaFields value={{ node: { kind: "video", fit: "contain" } }} schema={schema} />);
    expect(labels()).toContain("Fit");
  });

  it("folds each object of a nested list under a title taken from its kind and id", async () => {
    const children = [
      { kind: "text", id: "heading", content: { slot: "heading" } },
      { kind: "image", media: { ref: "first" } },
      { props: { gap: 32 } },
    ];
    await render(<SchemaFields value={{ children }} />);
    expect(container.querySelector("table")).toBeNull();
    const titles = Array.from(container.querySelectorAll("dd > div > details > summary [data-title]")).map((s) => s.textContent);
    expect(titles).toEqual(["text · heading", "image", "Item 3"]);
  });

  it("says what a folded block holds", async () => {
    await render(<SchemaFields value={{ props: { gap: 32 }, root: { kind: "layout", id: "canvas", children: [1, 2] } }} />);
    const meta = Array.from(container.querySelectorAll("summary [data-meta]")).map((s) => s.textContent);
    expect(meta).toEqual(["1 property", "3 properties"]);
  });

  it("shows a swatch next to a hex colour", async () => {
    await render(<SchemaFields value={{ background: "#F6F1E8", label: "#hashtag" }} />);
    const swatches = container.querySelectorAll("[data-swatch]");
    expect(swatches).toHaveLength(1);
    expect((swatches[0] as HTMLElement).style.backgroundColor).toBe("rgb(246, 241, 232)");
    expect(container.textContent).toContain("#F6F1E8");
  });

  it("gives the schema description as the label's hint, and no badge to an enum value", async () => {
    const schema: JsonSchema = { properties: { fit: { enum: ["contain", "cover"], description: "How the image fills its box." } } };
    await render(<SchemaFields value={{ fit: "contain" }} schema={schema} />);
    expect(container.querySelector("dt")?.getAttribute("title")).toBe("How the image fills its box.");
    expect(container.querySelector("[data-chip], [data-slot=badge]")).toBeNull();
  });

  it("folds a long text to a few lines, and unfolds it on demand", async () => {
    const prompt = "Write an English image prompt illustrating the option. ".repeat(8);
    await render(<SchemaFields value={{ prompt, short: "Option A" }} />);
    const buttons = () => Array.from(container.querySelectorAll("button")).map((b) => b.textContent);
    expect(buttons()).toEqual(["Show more"]);
    await act(async () => (container.querySelector("button") as HTMLButtonElement).click());
    expect(buttons()).toEqual(["Show less"]);
    expect(container.textContent).toContain(prompt.trim());
  });

  it("lets the caller render some values itself, knowing their JSON Pointer", async () => {
    const seen: string[] = [];
    const renderValue = (value: unknown, pointer: string) => {
      seen.push(pointer);
      return typeof value === "object" && value !== null && "prompt" in value ? <em data-custom>{pointer}</em> : undefined;
    };
    await render(
      <SchemaDisplay renderValue={renderValue}>
        <SchemaFields value={{ slots: { heading: { value: { prompt: "Write" } } }, items: [{ a: { prompt: "x" } }] }} />
      </SchemaDisplay>,
    );
    expect(Array.from(container.querySelectorAll("[data-custom]")).map((e) => e.textContent)).toEqual(["/slots/heading/value", "/items/0/a"]);
    expect(seen).toContain("/slots/heading");
  });

  it("opens every folded block when asked to", async () => {
    await render(
      <SchemaDisplay expanded>
        <SchemaFields value={{ root: { child: { leaf: 1 } }, list: [{ a: { b: 1 } }] }} />
      </SchemaDisplay>,
    );
    const details = Array.from(container.querySelectorAll("details"));
    expect(details.length).toBeGreaterThan(2);
    expect(details.every((d) => d.open)).toBe(true);
  });

  it("shows an object of plain values inline when asked to", async () => {
    await render(
      <SchemaDisplay inlineFlatObjects>
        <SchemaFields value={{ canvas: { aspectRatio: "9:16", fps: 30 }, deep: { child: { leaf: 1 } } }} />
      </SchemaDisplay>,
    );
    expect(Array.from(container.querySelectorAll("summary [data-title]")).map((e) => e.textContent)).toEqual(["Deep"]);
    expect(labels()).toEqual(expect.arrayContaining(["Canvas", "Aspect ratio", "Fps"]));
  });

  it("does not take a referenced type name for a field label", async () => {
    const schema: JsonSchema = {
      properties: { body: { $ref: "#/$defs/TaskVideoRequest" } },
      $defs: {
        TaskVideoRequest: { title: "TaskVideoRequest", properties: { video_aspect: { allOf: [{ $ref: "#/$defs/VideoAspect" }] }, video_subject: { title: "Video Subject" } } },
        VideoAspect: { title: "VideoAspect", enum: ["9:16"] },
      },
    };
    await render(<SchemaDisplay inlineFlatObjects><SchemaFields value={{ body: { video_aspect: "9:16", video_subject: "A cat" } }} schema={schema} /></SchemaDisplay>);
    expect(labels()).toEqual(["Body", "Video aspect", "Video Subject"]);
  });
});
