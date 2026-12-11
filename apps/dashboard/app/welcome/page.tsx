import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isAuthenticated } from "@/src/lib/auth-server";
import { WelcomePage } from "@/src/components/welcome/welcome-page";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Welcome to OpenGroow" };

// The Product Onboarding (issue #404): full screen, outside the (app) layout so the first-landing redirect never
// loops and no Project shell or sidebar is drawn. `from` is the Project a replay returns to.
export default async function Welcome({ searchParams }: { searchParams?: Promise<{ from?: string }> }) {
  if (!(await isAuthenticated())) {
    redirect("/sign-in");
  }
  const params = searchParams ? await searchParams : undefined;
  return <WelcomePage from={params?.from} />;
}
