"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Hourglass, Image as ImageIcon, ImageOff, Images, Music2, Video } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

// What the pieces below read from a Source: both the Sources list and the
// Source page satisfy it.
export type VisualSource = {
  _id: string;
  templateId: string;
  sourceId: string;
  label: string;
  family: string;
  analysis?: unknown;
  thumbnailUrl?: string | null;
  thumbnailTriedAt?: number;
};

const TILE = "flex shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground";

// The leading tile of a Source with no image: the kind of content its family names.
export function SourceGlyph({ family, className = "size-14" }: { family: string; className?: string }) {
  const Icon = /tiktok|music|audio/i.test(family) ? Music2 : Video;
  return (
    <span aria-hidden="true" className={cn(TILE, className)}>
      <Icon className="size-6" />
    </span>
  );
}

// The tile of a Source whose image could not be had: a broken image.
function BrokenThumbnail({ className }: { className: string }) {
  return (
    <span role="img" aria-label="No thumbnail available" data-testid="broken-thumbnail" className={cn(TILE, className)}>
      <ImageOff className="size-6" />
    </span>
  );
}

// The page's own image when one was fetched. A Source whose image was asked for
// and never came (a private video, a blocked request), or whose image no longer
// loads, shows a broken image; one still waiting for its image shows the glyph of its family.
export function SourceThumbnail({ source, className = "size-14" }: { source: VisualSource; className?: string }) {
  const [broken, setBroken] = useState(false);
  if (broken || (!source.thumbnailUrl && source.thumbnailTriedAt !== undefined)) return <BrokenThumbnail className={className} />;
  if (!source.thumbnailUrl) return <SourceGlyph family={source.family} className={className} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={source.thumbnailUrl} alt="" className={cn("shrink-0 rounded-xl object-cover", className)} loading="lazy" onError={() => setBroken(true)} />
  );
}

// Asks the server for the thumbnails of the Sources on screen that never had one
// (images are copied server side; a Source without one keeps its glyph).
export function useThumbnailRequests(instanceId: string, rows: VisualSource[]): void {
  const requestThumbnails = useMutation(api.source_thumbnails.request);
  const missingKey = rows
    .filter((source) => !source.thumbnailUrl && source.thumbnailTriedAt === undefined)
    .map((source) => source._id)
    .join(",");
  useEffect(() => {
    if (missingKey === "") return;
    void requestThumbnails({ instanceId, sourceIds: missingKey.split(",") as Id<"sources">[] }).catch(() => undefined);
  }, [missingKey, instanceId, requestThumbnails]);
}

type MediaKind = "video" | "image" | "carousel";

/** What a Source's Template declares about its platform (ADR-077). */
export type SourcePlatform = { templateId: string; sourceId: string; name: string; icon?: string; mediaLabels?: Partial<Record<MediaKind, string>>; shared?: boolean };

// The platforms the Instance's Templates declare, found by the Source they belong
// to: the writer's own declaration first, then the shared type's (ADR-095).
export function useSourcePlatforms(instanceId: string): (source: VisualSource) => SourcePlatform | undefined {
  const platforms = useQuery(api.source_platforms.forInstance, { instanceId });
  return (source) =>
    platforms?.find((p) => p.templateId === source.templateId && p.sourceId === source.sourceId) ??
    platforms?.find((p) => p.shared && p.sourceId === source.sourceId);
}

export type SourceFormat = { platform?: SourcePlatform; media?: MediaKind; label: string };

// The platform the Source came from and the kind of media it is. `label` says
// it in words ("Instagram Reel"); it falls back to the declared label when the
// platform or media is not known.
export function formatOf(source: VisualSource, platform?: SourcePlatform): SourceFormat {
  const features = (source.analysis as { creativeFeatures?: { mediaType?: unknown } } | undefined)?.creativeFeatures;
  const media = features?.mediaType === "video" || features?.mediaType === "image" || features?.mediaType === "carousel" ? features.mediaType : undefined;
  if (!platform || !media) return { ...(platform ? { platform } : {}), ...(media ? { media } : {}), label: source.label };
  return { platform, media, label: `${platform.name} ${platform.mediaLabels?.[media] ?? media}` };
}

const MEDIA_ICONS = { video: Video, image: ImageIcon, carousel: Images } as const;

// The platform's own logo, shipped in its Template; nothing without one.
export function PlatformMark({ platform }: { platform?: SourcePlatform }) {
  // eslint-disable-next-line @next/next/no-img-element
  return platform?.icon ? <img src={platform.icon} alt="" aria-hidden="true" className="size-4 shrink-0 object-contain" /> : null;
}

// The platform logo and a media icon, the words only for a tooltip and screen readers.
export function FormatBadge({ source, platform }: { source: VisualSource; platform?: SourcePlatform }) {
  const { media, label } = formatOf(source, platform);
  if (!platform?.icon && !media) return <Badge variant="outline">{label}</Badge>;
  const MediaIcon = media ? MEDIA_ICONS[media] : undefined;
  // A platform without a logo is named in words, or the badge would hide where the Source comes from.
  const named = platform && !platform.icon;
  return (
    <Badge variant="outline" title={label} className="gap-2">
      <PlatformMark platform={platform} />
      {MediaIcon ? <MediaIcon aria-hidden="true" className="size-4" /> : null}
      <span className={named ? undefined : "sr-only"}>{named ? platform.name : label}</span>
    </Badge>
  );
}

const NOT_SCORED_HINT = "Not scored yet. Run the Source scoring job to score it.";

// Stands where the score will be: hover (or focus) it to read what to do.
export function NotScoredHint() {
  return (
    <Tooltip>
      <TooltipTrigger
        delay={100}
        aria-label={NOT_SCORED_HINT}
        data-testid="not-scored-hint"
        // Above the row's full-size link, or that link takes the hover.
        render={<span tabIndex={0} className="relative z-10 inline-flex text-muted-foreground" />}
      >
        <Hourglass className="size-4" />
      </TooltipTrigger>
      <TooltipContent>{NOT_SCORED_HINT}</TooltipContent>
    </Tooltip>
  );
}
