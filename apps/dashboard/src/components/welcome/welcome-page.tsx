"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "@convex/_generated/api";
import { LOOP_PHASES, type LoopPhase } from "@opengroow/protocol/marketing-loop";
import { useAuthenticatedInstances } from "@/src/hooks/use-authenticated-instances";
import { findInstanceById } from "@/src/components/instance-workspace.utils";
import { getInstancePathId } from "@/src/lib/instance-path";
import { projectHomePath } from "@/src/lib/project-paths";
import { Button } from "@/components/ui/button";
import { LoopScreen } from "./loop-screen";
import { VisionScreen } from "./vision-screen";

// The Product Onboarding (issue #404, PRD onboarding-and-marketing-loop §1-§4): two static screens, the Vision then the
// Marketing Loop. It starts nothing; its only write is the outcome, once. Replay (an outcome exists) writes nothing.

type Project = { jobId: string; openclawId?: string; updatedAt?: string };
type Outcome = "completed" | "skipped";

/** Where Project creation opens: the Project list with its New Project dialog open. */
export const PROJECT_CREATION_HREF = "/?create=1";

const overviewHref = (project: Project) => projectHomePath(encodeURIComponent(getInstancePathId(project)));

/** The most recently active Project, the one the user last worked on. */
function lastProject(projects: Project[]): Project | undefined {
  return [...projects].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))[0];
}

export function WelcomePage({ from }: { from?: string }) {
  const router = useRouter();
  // The outcome is the caller's own: ask only once Convex holds the session, not on the first client render.
  const { isAuthenticated } = useConvexAuth();
  const outcome = useQuery(api.user_preferences.onboarding, isAuthenticated ? {} : "skip");
  const recordOnboarding = useMutation(api.user_preferences.recordOnboarding);
  const projects = useAuthenticatedInstances<Project>();
  const [phase, setPhase] = useState<LoopPhase | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [failed, setFailed] = useState(false);

  /** First run: the most recent Project's Overview, otherwise Project creation. */
  function goOn() {
    const project = lastProject(projects ?? []);
    router.push(project ? overviewHref(project) : PROJECT_CREATION_HREF);
  }

  async function leave(result: Outcome) {
    setLeaving(true);
    if (outcome) {
      // Replay: back to where it was opened from, the Project if it can still be opened, otherwise the Project list.
      const origin = from ? findInstanceById(projects, from) : undefined;
      router.push(origin ? overviewHref(origin) : "/");
      return;
    }
    setFailed(false);
    try {
      await recordOnboarding({ outcome: result });
    } catch {
      // Unrecorded, /welcome opens again next time: the user may retry, or leave anyway.
      setFailed(true);
      setLeaving(false);
      return;
    }
    goOn();
  }

  // The outcome decides first run or replay: nothing leaves before it is known.
  const exits = { busy: outcome === undefined || leaving, onSkip: () => void leave("skipped") };

  return (
    <main className="relative min-h-screen w-full overflow-x-hidden bg-background">
      <div aria-hidden="true" className="glow-hero pointer-events-none absolute inset-x-0 top-0 h-[70vh] opacity-60" />
      <div className="relative mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-10 px-5 pt-6 pb-10 sm:px-8 lg:pt-8">
        <header className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-3 text-lg font-semibold text-foreground">
            <Image src="/opengroow-logo.png" alt="" width={32} height={32} className="size-8" priority />
            OpenGroow
          </span>
          <span className="text-sm text-muted-foreground tabular-nums">Step {phase ? 2 : 1} of 2</span>
        </header>
        {phase ? (
          <LoopScreen
            phase={phase}
            onSelect={setPhase}
            onBack={() => setPhase(LOOP_PHASES[LOOP_PHASES.indexOf(phase) - 1] ?? null)}
            onFinish={() => void leave("completed")}
            {...exits}
          />
        ) : (
          <VisionScreen onDiscover={() => setPhase(LOOP_PHASES[0])} {...exits} />
        )}
        {failed ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
            <span>Your choice could not be saved, so this introduction will open again next time. Try again, or leave anyway.</span>
            <Button variant="outline" size="sm" type="button" onClick={goOn}>
              Leave anyway
            </Button>
          </div>
        ) : null}
      </div>
    </main>
  );
}
