import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { AgentImage } from "@/src/components/agent-image";
import { AGENT_STATUS, agentShortDescription } from "@/components/opengroow/agent-presentation";
import { StatusBadge } from "@/components/opengroow/status-badge";
import { cn } from "@/lib/utils";
import type { AgentCardState } from "@/src/utils/merge-agent-states";

type AgentCardProps = {
  card: AgentCardState;
  /** The Template's Presentation image (ADR-096), when it has one. */
  image?: string;
  instanceId: string;
  runtimeError: string | undefined;
  onActivate: () => void;
};

/**
 * Agent card (DESIGN.md): a square cover, name, short function and state. Run
 * counts and settings live on the Agent's own page.
 */
export function AgentCard({ card, image, instanceId, runtimeError, onActivate }: AgentCardProps) {
  const { manifest, status, errorMessage, errorLink } = card;
  const displayedError = runtimeError ?? (status === "error" ? errorMessage : undefined);
  // errorLink (Config Completeness, issue #320) only makes sense alongside
  // the persisted errorMessage — a runtime-only error (e.g. a network
  // failure calling the action) has no MCP dashboardUrl to show.
  const displayedErrorLink = status === "error" && !runtimeError ? errorLink : undefined;
  const agentHref = `/projects/${encodeURIComponent(instanceId)}/agents/${encodeURIComponent(card.templateId)}`;
  const indicator = AGENT_STATUS[status];

  const shortDescription = agentShortDescription(card.templateId);

  return (
    <Card
      data-slot="agent-card"
      className={cn(
        "glow-hover group relative gap-0 overflow-hidden py-0",
        // The whole card is the link of an active Agent (see the title).
        status === "active" &&
          "cursor-pointer transition-colors hover:bg-surface-raised has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring"
      )}
    >
      {/* The square cover is the card's main element: the Template's image, or its initials. */}
      <div className="relative aspect-square w-full overflow-hidden">
        <AgentImage
          src={image}
          name={manifest.name}
          category={manifest.category}
          className="size-full rounded-none text-3xl sm:size-full sm:rounded-none sm:text-4xl"
        />
        {/* Active is the normal state and says nothing; a solid backing keeps any other badge readable on an image. */}
        {status !== "active" && (
          <span className="absolute top-2 right-2 rounded-full bg-background/80 backdrop-blur-sm">
            <StatusBadge tone={indicator.tone} label={indicator.label} />
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-1 border-t border-border p-3">
        <h3 className="m-0 truncate text-base leading-6 font-semibold text-foreground">
          {status === "active" ? (
            <Link href={agentHref} className="outline-none after:absolute after:inset-0 after:content-['']">
              {manifest.name}
            </Link>
          ) : (
            manifest.name
          )}
        </h3>
        <p className="m-0 line-clamp-2 text-sm leading-5 text-muted-foreground">
          {shortDescription ?? manifest.description}
        </p>

        {(status === "inactive" || status === "error") && (
          <Button variant="outline" type="button" onClick={onActivate} className="mt-auto w-full" size="sm">
            {status === "error" ? "Retry" : "Activate"}
          </Button>
        )}

        {/* An errored Agent has no card link: a wrong setting (an MCP URL) must stay reachable to be fixed. */}
        {status === "error" && (
          <Link href={`${agentHref}/settings`} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "w-full")}>
            Settings
          </Link>
        )}

        {status === "activating" && (
          <Button variant="outline" type="button" loading size="sm" className="mt-auto w-full">
            Activating…
          </Button>
        )}
      </div>

      {displayedError && (
        <p className="m-0 mx-3 mb-3 rounded-lg bg-destructive/10 px-3 py-2 text-sm leading-5 text-destructive">
          {displayedError}
          {displayedErrorLink && (
            <>
              {" "}
              <a
                href={displayedErrorLink}
                target="_blank"
                rel="noreferrer"
                className="relative font-semibold underline underline-offset-2"
              >
                Open dashboard
              </a>
            </>
          )}
        </p>
      )}
    </Card>
  );
}
