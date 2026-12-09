"use client";

import Link from "next/link";
import { use, useCallback, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { AtSign, Bookmark, CalendarDays, Check, Heart, Link2, MessageCircle, Pencil, Share2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { refusalMessage } from "@/src/lib/convex-error";
import { FormatBadge, SourceThumbnail, useSourcePlatforms, useThumbnailRequests } from "@/src/components/source-visuals";
import { SchemaFields, type JsonSchema } from "@/src/components/schema-value";
import { AddMarketingField, hasMarketingValue, MarketingFields, type MarketingKey } from "@/src/components/source-marketing-fields";
import { formatSourceDate, SourceStatusPill } from "@/src/components/source-status-pill";
import { Card } from "@/components/ui/card";
import { postUrlOf } from "@/src/lib/creative-library";
import { isWebUrl } from "@/src/lib/web-url";
import { formatCount, formatRate, performanceCounts, performanceRates, type SourcePerformance } from "@/src/lib/source-performance";

export { deriveSourcePipelineState } from "@/src/lib/source-pipeline";

type Props = {
  params: Promise<{ projectId: string; sourceId: string }>;
};

export function SourceDetailPage({ params }: Props) {
  const { projectId, sourceId } = use(params);
  return (
    <SourceDetailContent instanceId={decodeURIComponent(projectId)} sourceId={decodeURIComponent(sourceId)} />
  );
}

export function SourceDetailContent({ instanceId, sourceId }: { instanceId: string; sourceId: string }) {
  const result = useQuery(api.sources.get, { sourceId: sourceId as Id<"sources"> });
  const retry = useMutation(api.sources.retry);
  const [editingMessaging, setEditingMessaging] = useState(false);
  const [editingCreative, setEditingCreative] = useState(false);
  const [pendingCorrections, setPendingCorrections] = useState<Set<MarketingKey>>(() => new Set());
  const onPendingChange = useCallback((field: MarketingKey, pending: boolean) => {
    setPendingCorrections((current) => {
      if (current.has(field) === pending) return current;
      const next = new Set(current);
      if (pending) next.add(field);
      else next.delete(field);
      return next;
    });
  }, []);
  const visual = result ? { ...result.source, thumbnailUrl: result.thumbnailUrl } : undefined;
  useThumbnailRequests(instanceId, visual ? [visual] : []);
  const platformFor = useSourcePlatforms(instanceId);

  if (result === undefined) return <Message>Loading…</Message>;
  if (result === null) return <Message>Source not found.</Message>;

  const { source, analysisSchema } = result;
  const { marketing } = source;
  const analysis = (source.analysis ?? {}) as Record<string, unknown>;
  const account = typeof analysis.accountHandle === "string" ? analysis.accountHandle : undefined;
  const caption = typeof analysis.caption === "string" ? analysis.caption : undefined;
  const messaging = MESSAGING_FIELDS.filter((field) => hasMarketingValue(marketing, field));
  const creativeMarketing = CREATIVE_MARKETING_FIELDS.filter((field) => hasMarketingValue(marketing, field));
  const corrected = source.correctedMarketingFields ?? [];
  const sourceAnalysis = withData(analysis, Object.keys(analysis).filter((key) => !ORIGINAL_CONTENT_ANALYSIS_FIELDS.includes(key)));

  const original = postUrlOf(source);
  const origin = isWebUrl(original) ? original : source.origin;

  async function handleRetry(): Promise<void> {
    try {
      await retry({ sourceId: sourceId as Id<"sources"> });
    } catch (error: unknown) {
      window.alert(refusalMessage(error, "Failed to retry the Source."));
    }
  }

  return (
    <div className="grid max-w-[920px] gap-8" data-testid="source-detail">
      <header className="grid gap-5" data-section="original">
        <Link
          href={`/projects/${encodeURIComponent(instanceId)}/sources`}
          className="w-fit text-xs font-semibold text-muted-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          ← Sources
        </Link>
        <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
          <SourceThumbnail source={visual!} className="h-36 w-28" />
          <div className="grid min-w-0 flex-1 gap-3">
            <h1 className="m-0 text-xl font-semibold tracking-tight break-words text-foreground sm:text-2xl">
              {source.marketing.summary ?? source.origin}
            </h1>
            <div className="flex flex-wrap items-center gap-2">
              <SourceStatusPill status={source.status} />
              <FormatBadge source={source} platform={platformFor(source)} />
              <AddMarketingField key={source._id} sourceId={source._id} marketing={marketing} />
              {source.status === "failed" ? (
                <Button type="button" variant="outline" size="sm" onClick={() => void handleRetry()}>
                  Retry
                </Button>
              ) : null}
            </div>
            {caption ? <p className="m-0 whitespace-pre-line break-words text-sm text-foreground">{caption}</p> : null}
          </div>
        </div>
        {source.status === "processing" && source.retryRequested ? (
          <p className="m-0 text-sm text-muted-foreground">
            Retry requested. It is picked up at the next run of the Agent&apos;s job.
          </p>
        ) : null}
        <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          {account ? (
            <>
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <AtSign aria-hidden="true" className="size-4 shrink-0" />
                <span className="truncate">{account}</span>
              </span>
              <span aria-hidden="true">·</span>
            </>
          ) : null}
          <span className="inline-flex items-center gap-1.5">
            <CalendarDays aria-hidden="true" className="size-4" />
            Observed {formatSourceDate(source.capturedAt)}
          </span>
          <span aria-hidden="true">·</span>
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Link2 aria-hidden="true" className="size-4 shrink-0" />
            {isWebUrl(origin) ? (
              <a href={origin} target="_blank" rel="noreferrer" title={origin} className="hover:underline">
                Link
              </a>
            ) : (
              <span className="truncate">{origin}</span>
            )}
          </span>
        </p>
      </header>

      {source.ingestionError ? <p role="alert" className="m-0 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">{source.ingestionError}</p> : null}

      <PerformanceSection performance={source.performance} capturedAt={source.capturedAt} />

      {messaging.length > 0 ? (
        <Section
          id="audience"
          title="Audience and messaging"
          action={
            <MarketingEditButton
              label="Audience and messaging"
              editing={editingMessaging}
              pending={messaging.some((field) => pendingCorrections.has(field))}
              onClick={() => setEditingMessaging((current) => !current)}
            />
          }
        >
          <MarketingFields sourceId={source._id} marketing={marketing} fields={messaging} corrected={corrected} editing={editingMessaging} onPendingChange={onPendingChange} />
        </Section>
      ) : null}

      {sourceAnalysis || creativeMarketing.length > 0 ? (
        <Section
          id="creative"
          title="Creative intelligence"
          action={creativeMarketing.length > 0 ? (
            <MarketingEditButton
              label="Creative intelligence"
              editing={editingCreative}
              pending={creativeMarketing.some((field) => pendingCorrections.has(field))}
              onClick={() => setEditingCreative((current) => !current)}
            />
          ) : null}
        >
          {sourceAnalysis ? (
            <div className="grid gap-3">
              <h3 className="m-0 text-sm font-semibold text-foreground">Source analysis</h3>
              <SchemaFields value={sourceAnalysis} schema={analysisSchema as JsonSchema | null} />
            </div>
          ) : null}
          {creativeMarketing.length > 0 ? (
            <MarketingFields sourceId={source._id} marketing={marketing} fields={creativeMarketing} corrected={corrected} editing={editingCreative} onPendingChange={onPendingChange} />
          ) : null}
        </Section>
      ) : null}

    </div>
  );
}

// Original content shown in the header, not again in the Source analysis.
const ORIGINAL_CONTENT_ANALYSIS_FIELDS = ["postUrl", "accountHandle", "caption"];

const MESSAGING_FIELDS: MarketingKey[] = ["summary", "audiences", "problem", "intent", "emotions", "topics"];

const CREATIVE_MARKETING_FIELDS: MarketingKey[] = [
  "performanceHypothesis",
  "contentPatterns",
  "reproducibleElements",
  "topicSpecificElements",
];

/** The given fields that carry a value, or `undefined` when none does (the section is then hidden). */
function withData(record: Record<string, unknown>, keys: string[]): Record<string, unknown> | undefined {
  const entries = keys.flatMap((key) => {
    const value = record[key];
    return value === undefined || (Array.isArray(value) && value.length === 0) ? [] : [[key, value] as const];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** The collected counts and the rates OpenGroow derived (ADR-102); not shown when nothing was collected. */
function PerformanceSection({ performance, capturedAt }: { performance: SourcePerformance | undefined; capturedAt: number }) {
  const counts = performanceCounts(performance);
  if (counts.every(({ value }) => value === null)) return null;
  const rates = performanceRates(performance);
  const views = performance?.views ?? null;
  const otherCounts = [
    { label: "Likes", value: performance?.likes ?? null, Icon: Heart },
    { label: "Comments", value: performance?.comments ?? null, Icon: MessageCircle },
    { label: "Shares", value: performance?.shares ?? null, Icon: Share2 },
    { label: "Saves", value: performance?.saves ?? null, Icon: Bookmark },
  ];
  return (
    <Card aria-labelledby="performance" data-section="performance" className="grid gap-5 p-6">
      <header className="flex items-center justify-between gap-4">
        <h2 id="performance" className="m-0 text-base font-semibold tracking-tight text-foreground">Performance</h2>
        <p className="m-0 inline-flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground">
          <CalendarDays aria-hidden="true" className="size-3.5" />
          <time dateTime={new Date(capturedAt).toISOString()}>{formatSourceDate(capturedAt)}</time>
        </p>
      </header>
      <dl className="m-0 grid gap-1">
        <dt className="text-sm text-muted-foreground">Total views</dt>
        <dd aria-label={views === null ? "Views: Unknown" : undefined} className="m-0 text-3xl font-semibold tracking-tight text-foreground tabular-nums">
          {views === null ? <><span aria-hidden="true">—</span><span className="sr-only">Unknown</span></> : formatCount(views)}
        </dd>
      </dl>
      <div role="separator" aria-orientation="horizontal" className="h-px bg-border" />
      <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
        {otherCounts.map(({ label, value, Icon }) => (
          <div key={label} className="grid gap-2">
            <dt className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <Icon aria-hidden="true" className="size-3.5" />
              {label}
            </dt>
            <dd aria-label={value === null ? `${label}: Unknown` : undefined} className="m-0 text-lg font-semibold text-foreground tabular-nums">
              {value === null ? <><span aria-hidden="true">—</span><span className="sr-only">Unknown</span></> : formatCount(value)}
            </dd>
          </div>
        ))}
      </dl>
      {rates.length > 0 ? (
        <dl className="m-0 flex flex-wrap gap-x-5 gap-y-2 border-t border-border pt-4 text-sm">
          {rates.map(({ label, value }) => (
            <div key={label} className="flex gap-1.5">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="m-0 font-semibold text-foreground tabular-nums">{formatRate(value)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </Card>
  );
}

function Message({ children }: { children: string }) {
  return (
    <div className="grid gap-8">
      <p className="text-sm text-muted-foreground">{children}</p>
    </div>
  );
}

function MarketingEditButton({ label, editing, pending, onClick }: { label: string; editing: boolean; pending: boolean; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={editing ? `Finish editing ${label}` : `Edit ${label}`}
      aria-pressed={editing}
      disabled={editing && pending}
      onClick={onClick}
    >
      {editing ? <Check aria-hidden="true" /> : <Pencil aria-hidden="true" />}
    </Button>
  );
}

function Section({ id, title, action, children }: { id: string; title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card
      aria-labelledby={id}
      data-section={id}
      className="grid gap-4 p-6"
    >
      <header className="flex items-center justify-between gap-4">
        <h2 id={id} className="m-0 text-base font-semibold tracking-tight text-foreground">{title}</h2>
        {action}
      </header>
      {children}
    </Card>
  );
}
