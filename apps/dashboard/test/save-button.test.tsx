// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SaveButton } from "@/components/opengroow/save-button";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("SaveButton", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  async function afterSave(error?: string) {
    vi.useFakeTimers();
    const container = document.createElement("div");
    const root = createRoot(container);
    const render = (saving: boolean, dirty: boolean, message?: string) =>
      act(async () => root.render(<SaveButton dirty={dirty} saving={saving} error={message} onSave={() => {}} />));
    await render(false, true);
    await render(true, true);
    await render(false, Boolean(error), error);
    return { container, root };
  }

  it("says Saved for a moment, then returns to its first state", async () => {
    const { container, root } = await afterSave();
    expect(container.textContent).toBe("Saved");

    await act(async () => vi.advanceTimersByTime(2000));

    expect(container.textContent).toBe("Save changes");
    await act(async () => root.unmount());
  });

  it("does not say Saved when the save failed", async () => {
    const { container, root } = await afterSave("Saving the URL failed");
    expect(container.textContent).toBe("Save changes");
    await act(async () => root.unmount());
  });
});
