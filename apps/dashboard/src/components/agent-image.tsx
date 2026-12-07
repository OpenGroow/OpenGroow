"use client";

import * as React from "react";
import { AgentAvatar } from "@/components/opengroow/agent-avatar";
import { cn } from "@/lib/utils";

/** An Agent Template's Presentation image (ADR-096); its avatar when it has none or the image cannot load. */
export function AgentImage({ src, name, category, className }: { src?: string; name: string; category?: string; className?: string }) {
  const [failed, setFailed] = React.useState<string | null>(null);
  if (!src || failed === src) return <AgentAvatar name={name} category={category} className={className} />;
  return (
    <img
      data-slot="agent-image"
      src={src}
      alt=""
      onError={() => setFailed(src)}
      className={cn("size-14 shrink-0 rounded-xl object-cover sm:size-18 sm:rounded-2xl", className)}
    />
  );
}
