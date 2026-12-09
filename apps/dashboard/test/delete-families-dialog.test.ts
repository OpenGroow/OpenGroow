import { describe, expect, it, vi } from "vitest";
import { runDelete } from "../src/components/delete-families-dialog";

describe("runDelete", () => {
  it("repeats the call until nothing remains and totals the Sources unassigned", async () => {
    const step = vi
      .fn()
      .mockResolvedValueOnce({ unassigned: 100, remaining: 40 })
      .mockResolvedValueOnce({ unassigned: 40, remaining: 0 });
    expect(await runDelete(step)).toBe(140);
    expect(step).toHaveBeenCalledTimes(2);
  });

  it("stops at the first failure so the user can run it again", async () => {
    const step = vi.fn().mockResolvedValueOnce({ unassigned: 100, remaining: 5 }).mockRejectedValueOnce(new Error("boom"));
    await expect(runDelete(step)).rejects.toThrow("boom");
    expect(step).toHaveBeenCalledTimes(2);
  });
});
