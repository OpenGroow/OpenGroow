/** @vitest-environment jsdom */

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CancelCycleButtons } from "../src/components/strategic-cycle-cancel";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const useQueryMock = vi.fn();
const cancelMock = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: (key: string) => (key === "strategic_cycles.cancel" ? cancelMock : vi.fn()),
}));
vi.mock("@convex/_generated/api", () => ({
  api: {
    strategic_cycles: {
      current: "strategic_cycles.current", cancellationPreview: "strategic_cycles.cancellationPreview", cancel: "strategic_cycles.cancel",
    },
  },
}));

const PREVIEW = {
  number: 3,
  status: "active",
  missions: [
    { missionId: "m1", name: "Reaction to article 1", status: "doing" },
    { missionId: "m2", name: "Carousel about article 2", status: "approved" },
  ],
  contentsNotStarted: 4,
  pendingPublications: 1,
  scheduledPosts: [{ missionName: "Carousel about article 2", target: "social:example", scheduledAt: Date.UTC(2030, 2, 6, 9), externalUrl: "https://publisher.example.com/p/1" }],
};

describe("cancelling a Strategic Cycle", () => {
  let container: HTMLDivElement;
  let root: Root;

  function show(cycles: unknown, preview: unknown = PREVIEW) {
    useQueryMock.mockImplementation((ref: string) => (ref === "strategic_cycles.current" ? cycles : preview));
  }
  const text = () => document.body.textContent ?? "";
  const buttons = () => Array.from(document.querySelectorAll("button"));
  const buttonNamed = (name: string) => buttons().find((button) => button.textContent?.trim() === name);
  async function click(el: Element | undefined) {
    await act(async () => {
      el!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  }
  async function render() {
    await act(async () => {
      root.render(<CancelCycleButtons instanceId="instance-1" />);
    });
  }

  beforeEach(() => {
    useQueryMock.mockReset();
    cancelMock.mockReset();
    cancelMock.mockResolvedValue({ alreadyCancelled: false });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = "";
  });

  it("offers a button for the active cycle and one for the scheduled cycle, none for a cycle being prepared", async () => {
    show({ active: { _id: "c3", number: 3, status: "active" }, next: { _id: "c4", number: 4, status: "scheduled", hasDraft: false } });
    await render();
    expect(buttons().map((button) => button.textContent?.trim())).toEqual(["Cancel Cycle #3", "Cancel Cycle #4"]);

    show({ active: { _id: "c3", number: 3, status: "active" }, next: { _id: "c4", number: 4, status: "preparing", hasDraft: true } });
    await render();
    expect(buttons().map((button) => button.textContent?.trim())).toEqual(["Cancel Cycle #3"]);

    show({ active: null, next: null });
    await render();
    expect(buttons()).toEqual([]);
  });

  it("lists the Missions to stop, what is not started and the posts already scheduled that the user must delete", async () => {
    show({ active: { _id: "c3", number: 3, status: "active" }, next: null });
    await render();
    await click(buttonNamed("Cancel Cycle #3"));

    expect(text()).toContain("Cancel Cycle #3?");
    const missions = document.querySelector("[aria-label='Missions to stop']")!;
    expect(missions.textContent).toContain("2 Missions will be stopped");
    expect(missions.textContent).toContain("Reaction to article 1 (In progress)");
    expect(missions.textContent).toContain("Carousel about article 2 (Approved)");
    expect(text()).toContain("4 Planned Contents not started will never be produced.");
    expect(text()).toContain("1 Publication not yet sent will be cancelled.");
    const posts = document.querySelector("[aria-label='Posts already scheduled']")!;
    expect(posts.textContent).toContain("1 post is already scheduled at a Publisher");
    expect(posts.textContent).toContain("delete it yourself at the Publisher");
    expect(posts.textContent).toContain("Carousel about article 2 on social:example");
    expect(posts.textContent).toContain("https://publisher.example.com/p/1");
    expect(text()).toContain("What was produced, published and measured is kept");
  });

  it("shows no warning about scheduled posts when there is none", async () => {
    show({ active: { _id: "c3", number: 3, status: "active" }, next: null }, { ...PREVIEW, missions: [], scheduledPosts: [], pendingPublications: 0 });
    await render();
    await click(buttonNamed("Cancel Cycle #3"));
    expect(document.querySelector("[aria-label='Posts already scheduled']")).toBeNull();
    expect(text()).toContain("No Mission to stop");
  });

  it("cancels with the optional note, and nothing without confirmation", async () => {
    show({ active: { _id: "c3", number: 3, status: "active" }, next: null });
    await render();
    await click(buttonNamed("Cancel Cycle #3"));
    await click(buttonNamed("Keep the cycle"));
    expect(cancelMock).not.toHaveBeenCalled();

    await click(buttonNamed("Cancel Cycle #3"));
    const note = document.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, " Wrong audience ");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(buttons().filter((button) => button.textContent?.trim() === "Cancel Cycle #3").at(-1));
    expect(cancelMock).toHaveBeenCalledWith({ cycleId: "c3", note: "Wrong audience" });
  });

  it("says why when the cancellation is refused", async () => {
    cancelMock.mockRejectedValue(new Error("Cycle #3 is closed."));
    show({ active: { _id: "c3", number: 3, status: "active" }, next: null });
    await render();
    await click(buttonNamed("Cancel Cycle #3"));
    await click(buttons().filter((button) => button.textContent?.trim() === "Cancel Cycle #3").at(-1));
    expect(document.querySelector("[role='alert']")?.textContent).toBeTruthy();
  });
});
