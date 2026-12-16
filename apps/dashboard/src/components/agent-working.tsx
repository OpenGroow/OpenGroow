"use client";

import { useEffect, useState } from "react";
import { Clock } from "lucide-react";
import { AgentImage } from "@/src/components/agent-image";

/** `01:24`, or `1:02:03` past an hour. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  const clock = `${two(Math.floor(total / 60) % 60)}:${two(total % 60)}`;
  return hours > 0 ? `${hours}:${clock}` : clock;
}

/** The time spent since `since`, counting up. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <p className="m-0 flex items-center gap-2 font-mono text-sm tabular-nums text-muted-foreground">
      <Clock aria-hidden="true" className="size-4" />
      {formatElapsed(now - since)} elapsed
    </p>
  );
}

/** A Mission in progress, set straight on the page: its Agent's image, alive inside an orbiting light. */
export function AgentWorking({ name, category, image, since }: {
  name: string;
  category?: string;
  image?: string;
  /** Start of the live Run (epoch ms); absent while none is recorded. */
  since?: number;
}) {
  return (
    <div className="grid justify-items-center gap-3 px-6 py-10 text-center working-backdrop" data-testid="agent-working">
      <div className="relative mb-3 grid size-72 place-items-center">
        <span aria-hidden="true" className="absolute inset-0 rounded-full border border-primary/30" />
        <span aria-hidden="true" className="absolute inset-4 rounded-full border border-primary/15" />
        <span aria-hidden="true" className="absolute inset-0 animate-orbit">
          <span className="orbit-trail absolute inset-0 rounded-full" />
          <span className="absolute -top-1 left-1/2 size-2.5 -translate-x-1/2 rounded-full bg-foreground glow-primary" />
        </span>
        <span aria-hidden="true" className="absolute inset-0 animate-orbit-slow">
          <span className="absolute top-1/2 -left-1 size-2 rounded-full bg-tone-cyan" />
          <span className="absolute top-1/2 -right-1 size-2 rounded-full bg-tone-violet" />
          <span className="absolute -bottom-1 left-1/2 size-1.5 rounded-full bg-tone-cyan" />
        </span>
        <span aria-hidden="true" className="absolute inset-6 rounded-full bg-primary/30 blur-2xl animate-working-halo" />
        <div className="relative size-56 overflow-hidden rounded-full animate-working-float">
          <AgentImage src={image} name={name} category={category} className="size-full rounded-full text-5xl animate-working-breathe sm:size-full sm:rounded-full sm:text-5xl" />
        </div>
      </div>
      <p role="status" className="m-0 text-2xl font-bold text-foreground">{name} is working…</p>
      {since === undefined ? null : <Elapsed since={since} />}
    </div>
  );
}
