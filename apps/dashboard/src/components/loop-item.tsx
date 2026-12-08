"use client";

import Link from "next/link";
import type { LoopItem } from "@opengroow/protocol/loop-view";

// A line of the Marketing Loop page, with the link to the page where it is handled.

const PAGE_LABELS: Record<string, string> = {
  agents: "Open Agents",
  analytics: "Open Analytics",
  "content-plans": "Open Content Plans",
  jobs: "Open Jobs",
  "marketing-loop": "Open Marketing Loop",
  missions: "Open Missions",
  publishers: "Open Publishers",
  recipes: "Open Recipes",
  sources: "Open Sources",
};

export function PageLink({ instanceId, path }: { instanceId: string; path: string }) {
  const [page, id] = path.split("/");
  return (
    <Link href={`/projects/${encodeURIComponent(instanceId)}/${path}`} className="text-primary underline underline-offset-4">
      {page === "missions" && id ? "Open Mission" : PAGE_LABELS[page!]}
    </Link>
  );
}

export function LoopItemList({ instanceId, items }: { instanceId: string; items: Array<LoopItem & { prefix?: string }> }) {
  if (items.length === 0) return null;
  return (
    <ul className="m-0 grid list-none gap-1 p-0 text-sm">
      {items.map(({ message, path, prefix }, index) => (
        <li key={`${index}-${message}`} className="break-words">
          {prefix ? `${prefix}: ` : null}
          {message} {path ? <PageLink instanceId={instanceId} path={path} /> : null}
        </li>
      ))}
    </ul>
  );
}

export const formatInstant = (timestamp: number) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(timestamp);
