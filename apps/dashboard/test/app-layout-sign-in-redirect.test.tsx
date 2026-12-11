import { afterEach, describe, expect, it, vi } from "vitest";

const redirectMock = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});
const isAuthenticatedMock = vi.fn();
const fetchAuthQueryMock = vi.fn();

vi.mock("next/navigation", () => ({ redirect: (url: string) => redirectMock(url) }));
vi.mock("@/src/lib/auth-server", () => ({
  isAuthenticated: () => isAuthenticatedMock(),
  fetchAuthQuery: (...args: unknown[]) => fetchAuthQueryMock(...args),
}));
vi.mock("@convex/_generated/api", () => ({ api: { user_preferences: { onboarding: "user_preferences.onboarding" } } }));

import AppLayout from "../app/(app)/layout";

describe("(app) layout", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("sends an unauthenticated visitor to the dashboard's own /sign-in", async () => {
    isAuthenticatedMock.mockResolvedValue(false);
    await expect(AppLayout({ children: null })).rejects.toThrow("NEXT_REDIRECT:/sign-in");
  });

  it("ignores a legacy NEXT_PUBLIC_LANDING_URL", async () => {
    vi.stubEnv("NEXT_PUBLIC_LANDING_URL", "https://landing.example.com");
    isAuthenticatedMock.mockResolvedValue(false);
    await expect(AppLayout({ children: null })).rejects.toThrow("NEXT_REDIRECT:/sign-in");
  });

  it("opens the onboarding on the first authenticated landing, before any Project exists", async () => {
    isAuthenticatedMock.mockResolvedValue(true);
    fetchAuthQueryMock.mockResolvedValue(null);
    await expect(AppLayout({ children: null })).rejects.toThrow("NEXT_REDIRECT:/welcome");
    expect(fetchAuthQueryMock).toHaveBeenCalledWith("user_preferences.onboarding", {});
  });

  it("lets a user who completed or skipped the onboarding through", async () => {
    isAuthenticatedMock.mockResolvedValue(true);
    fetchAuthQueryMock.mockResolvedValue({ outcome: "skipped", at: 1 });
    await expect(AppLayout({ children: "page" })).resolves.toBeTruthy();
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it("does not hold the dashboard back when the outcome cannot be read", async () => {
    isAuthenticatedMock.mockResolvedValue(true);
    fetchAuthQueryMock.mockRejectedValue(new Error("unreachable"));
    await expect(AppLayout({ children: "page" })).resolves.toBeTruthy();
    expect(redirectMock).not.toHaveBeenCalled();
  });
});
