import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { api } from "@convex/_generated/api";
import { fetchAuthQuery, isAuthenticated } from "@/src/lib/auth-server";

export default async function AppLayout({
  children,
}: {
  children: ReactNode;
}) {
  if (!(await isAuthenticated())) {
    redirect("/sign-in");
  }

  // The first authenticated landing with no onboarding outcome opens /welcome, even with no Project (issue #404).
  // /welcome lives outside this layout, so it never redirects to itself.
  if ((await onboardingOutcome()) === null) {
    redirect("/welcome");
  }

  return <>{children}</>;
}

/** The caller's onboarding outcome; `undefined` when it cannot be read, which never holds the dashboard back. */
async function onboardingOutcome() {
  try {
    return await fetchAuthQuery(api.user_preferences.onboarding, {});
  } catch {
    return undefined;
  }
}
