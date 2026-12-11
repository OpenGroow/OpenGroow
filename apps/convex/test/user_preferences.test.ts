import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../_generated/api";
import schema from "../schema";

const modules = {
  "../_generated/api.ts": () => import("../_generated/api.js"),
  "../user_preferences.ts": () => import("../user_preferences.js"),
};

const ALICE = { name: "Alice", email: "alice@example.com", tokenIdentifier: "test|alice", subject: "alice" };
const BOB = { name: "Bob", email: "bob@example.com", tokenIdentifier: "test|bob", subject: "bob" };

describe("user_preferences onboarding", () => {
  it("has no outcome before the user finishes or skips the onboarding", async () => {
    const t = convexTest(schema, modules);
    await expect(t.withIdentity(ALICE).query(api.user_preferences.onboarding, {})).resolves.toBeNull();
  });

  it("records the outcome for the caller only", async () => {
    const t = convexTest(schema, modules);
    await t.withIdentity(ALICE).mutation(api.user_preferences.recordOnboarding, { outcome: "skipped" });

    await expect(t.withIdentity(ALICE).query(api.user_preferences.onboarding, {})).resolves.toMatchObject({ outcome: "skipped", at: expect.any(Number) });
    await expect(t.withIdentity(BOB).query(api.user_preferences.onboarding, {})).resolves.toBeNull();
  });

  it("keeps the first outcome: a replay never rewrites it", async () => {
    const t = convexTest(schema, modules);
    await t.withIdentity(ALICE).mutation(api.user_preferences.recordOnboarding, { outcome: "completed" });
    await t.withIdentity(ALICE).mutation(api.user_preferences.recordOnboarding, { outcome: "skipped" });

    await expect(t.withIdentity(ALICE).query(api.user_preferences.onboarding, {})).resolves.toMatchObject({ outcome: "completed" });
  });

  it("refuses an anonymous caller", async () => {
    const t = convexTest(schema, modules);
    await expect(t.query(api.user_preferences.onboarding, {})).rejects.toThrow("Authentication required");
    await expect(t.mutation(api.user_preferences.recordOnboarding, { outcome: "completed" })).rejects.toThrow("Authentication required");
  });
});
