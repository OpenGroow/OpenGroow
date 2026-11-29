/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProductionManifestView } from "../src/components/production-manifest-view";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MANIFEST = { schemaVersion: "2", recipe: { layout: "split", style: { palette: "warm" } }, content: { title: "Example title", scenes: [1, 2] } };

describe("ProductionManifestView", () => {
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
  const render = (production: unknown) => act(async () => root.render(<ProductionManifestView production={production as never} />));

  it("shows the stored manifest exactly as submitted, read-only", async () => {
    await render({ manifest: MANIFEST, submitAttempts: 1 });
    expect(container.textContent).toContain("Production Manifest");
    const pre = container.querySelector("pre");
    expect(JSON.parse(pre!.textContent!)).toEqual(MANIFEST);
    expect(container.querySelector("input, textarea, button")).toBeNull();
  });

  it("renders nothing for a Run without a Production Manifest", async () => {
    await render(undefined);
    expect(container.innerHTML).toBe("");
  });
});
