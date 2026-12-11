"use client";

import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { ArrowRight, Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { projectPagePath } from "@/src/lib/project-paths";

/**
 * The Project setup checklist at the top of the Overview: two optional first steps, never a wizard. Hidden once
 * dismissed for this Project or once both are done. Recipes, Sources, Publishers and Analytics are guided from the
 * phase cards instead.
 */
export function ProjectSetupChecklist({ projectId }: { projectId: string }) {
  const state = useQuery(api.project_setup_checklist.get, { instanceId: projectId });
  const dismiss = useMutation(api.project_setup_checklist.dismiss);

  if (!state || state.dismissed) return null;
  const items = [
    {
      id: "brand-core",
      label: "Define your Brand Core",
      hint: "Who you talk to and how: your Agents write from it.",
      href: projectPagePath(projectId, "brand"),
      done: state.brandCoreDefined,
    },
    {
      id: "agent",
      label: "Set up your first Agent",
      hint: "Install an Agent and activate it.",
      href: projectPagePath(projectId, "agents"),
      done: state.agentActive,
    },
  ];
  const doneCount = items.filter((item) => item.done).length;
  if (doneCount === items.length) return null;

  return (
    <Card data-slot="project-setup-checklist" className="gap-4 py-5">
      <div className="flex items-start justify-between gap-4 px-6">
        <div className="grid gap-1">
          <h2 className="m-0 text-xl font-semibold text-foreground">Set up your Project</h2>
          <p className="m-0 text-sm text-muted-foreground">
            {doneCount} of {items.length} done
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Dismiss setup checklist"
          onClick={() => void dismiss({ instanceId: projectId })}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <ul className="m-0 grid list-none gap-2 p-0 px-6 sm:grid-cols-2">
        {items.map((item) => (
          <li key={item.id}>
            <Link
              href={item.href}
              data-done={item.done}
              className="flex items-center gap-4 rounded-lg border border-border px-4 py-3 transition-colors hover:bg-accent/50"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-full border",
                  item.done ? "border-tone-green bg-tone-green/15 text-tone-green" : "border-border",
                )}
              >
                {item.done ? <Check className="size-4" /> : null}
              </span>
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span
                  className={cn(
                    "text-base font-medium",
                    item.done ? "text-muted-foreground line-through" : "text-foreground",
                  )}
                >
                  {item.label}
                  <span className="sr-only">{item.done ? " (done)" : " (to do)"}</span>
                </span>
                <span className="text-sm text-muted-foreground">{item.hint}</span>
              </span>
              <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
