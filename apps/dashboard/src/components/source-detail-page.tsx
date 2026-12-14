"use client";

import Link from "next/link";
import { use, useCallback, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import { AtSign, Ban, BookOpen, Bookmark, Check, CircleCheck, Clapperboard, Eye, FileText, Heart, Lightbulb, Link2, ListChecks, MessageCircle, Pencil, Share2, Sparkles, Users, X, Zap } from "lucide-react";
import { IconChip, type IconComponent, type IconTone } from "@/src/components/icon-chip";
import { capitalize, cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { refusalMessage } from "@/src/lib/convex-error";
import { FormatBadge, SourceThumbnail, useSourcePlatforms, useThumbnailRequests } from "@/src/components/source-visuals";
import { CreativeFeaturesPanel } from "@/src/components/source-creative-features";
import { SchemaFields, SchemaValue, type JsonSchema } from "@/src/components/schema-value";
import { AddMarketingField, hasMarketingValue, MarketingFields, type MarketingKey } from "@/src/components/source-marketing-fields";
import { formatSourceDate, SourceStatusPill } from "@/src/components/source-status-pill";
import { Card } from "@/components/ui/card";
import { postUrlOf } from "@/src/lib/creative-library";
import { isWebUrl } from "@/src/lib/web-url";
import { formatCount, formatRate, performanceCounts, type SourcePerformance } from "@/src/lib/source-performance";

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
  const transcript = source.raw || stringValue(analysis.transcript) || caption;
  const hashtags = stringArray(analysis.hashtags);
  const messaging = MESSAGING_FIELDS.filter((field) => hasMarketingValue(marketing, field));
  const audienceFields = messaging.filter((field) => field !== "summary");
  const messagingEditableFields = ["summary", ...audienceFields] as MarketingKey[];
  const creativeMarketing = CREATIVE_MARKETING_FIELDS.filter((field) => hasMarketingValue(marketing, field));
  const creativeTopFields = creativeMarketing.filter((field) => field === "performanceHypothesis");
  const playbookGuideFields = creativeMarketing.filter((field) => field === "reproducibleElements" || field === "topicSpecificElements");
  const playbookPatternFields = creativeMarketing.filter((field) => field === "contentPatterns");
  const playbookFields = [...playbookGuideFields, ...playbookPatternFields];
  const creativeMechanic = withData(analysis, ["creativeMechanic"]);
  const creativeMetadata = withData(analysis, ["structureType", "cta", "informationCarrier"]);
  const narrativeAnalysis = withData(analysis, ["narrativeStructure", "pacing", "frameRefs"]);
  const creativeFeatures = recordValue(analysis.creativeFeatures);
  const hook = stringValue(analysis.hook);
  const payoff = stringValue(analysis.payoff);
  const hasCreativeCard = Boolean(creativeMechanic || creativeMetadata || creativeTopFields.length > 0);
  const displayedAnalysisFields = [
    ...ORIGINAL_CONTENT_ANALYSIS_FIELDS,
    ...PERFORMANCE_ANALYSIS_FIELDS,
    ...CREATIVE_ANALYSIS_FIELDS,
    ...NARRATIVE_ANALYSIS_FIELDS,
    "creativeFeatures",
  ];
  const additionalAnalysis = withData(analysis, Object.keys(analysis).filter((key) => !displayedAnalysisFields.includes(key)));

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
    <div className="grid max-w-[1280px] gap-4" data-testid="source-detail">
      <Link
        href={`/projects/${encodeURIComponent(instanceId)}/sources`}
        className="w-fit text-xs font-semibold text-muted-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        ← Sources
      </Link>
      {source.ingestionError ? <p role="alert" className="m-0 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">{source.ingestionError}</p> : null}
      <div className="grid items-start gap-4 md:grid-cols-[290px_minmax(0,1fr)] xl:grid-cols-[320px_minmax(0,1fr)]">
        <aside className="grid min-w-0 gap-4">
          <Card data-section="original" className="grid gap-3 p-3">
            {isWebUrl(origin) ? (
              <a
                href={origin}
                target="_blank"
                rel="noreferrer noopener"
                aria-label="Open original post"
                data-testid="source-thumbnail-link"
                className="block overflow-hidden rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <SourceThumbnail source={visual!} className="aspect-[3/4] w-full transition-opacity hover:opacity-90" />
              </a>
            ) : (
              <SourceThumbnail source={visual!} className="aspect-[3/4] w-full" />
            )}
            <PerformanceSection performance={source.performance} capturedAt={source.capturedAt} />
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              {account ? <span className="inline-flex min-w-0 items-center gap-1"><AtSign aria-hidden="true" className="size-3.5" /><span className="truncate">{account}</span></span> : null}
              <span className="inline-flex min-w-0 items-center gap-1"><Link2 aria-hidden="true" className="size-3.5" />{isWebUrl(origin) ? <a href={origin} target="_blank" rel="noreferrer" title={origin} className="hover:underline">Original post</a> : <span className="truncate">{origin}</span>}</span>
            </div>
            {caption ? <p className="m-0 whitespace-pre-wrap break-words text-sm text-muted-foreground">{caption}</p> : null}
            {hashtags.length > 0 ? <div className="flex flex-wrap gap-1.5">{hashtags.map((tag, index) => <Badge key={`${tag}-${index}`} variant="outline">{tag.startsWith("#") ? tag : `#${tag}`}</Badge>)}</div> : null}
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
              {source.status !== "ready" ? <SourceStatusPill status={source.status} /> : null}
              <FormatBadge source={source} platform={platformFor(source)} />
              <TranscriptDialog transcript={transcript} />
              <AddMarketingField key={source._id} sourceId={source._id} marketing={marketing} />
              {source.status === "failed" ? <Button type="button" variant="outline" size="sm" onClick={() => void handleRetry()}>Retry</Button> : null}
            </div>
            <div className="mt-2 grid gap-2">
              {editingMessaging ? (
                <MarketingFields sourceId={source._id} marketing={marketing} fields={messagingEditableFields.slice(0, 1)} editing onPendingChange={onPendingChange} />
              ) : (
                <h1 className="m-0 text-sm font-normal leading-relaxed break-words text-foreground"><span className="text-muted-foreground">Résumé :</span> {marketing.summary ?? source.origin}</h1>
              )}
              {audienceFields.length === 0 && messaging.length > 0 ? (
                <div className="flex items-center justify-end">
                  <MarketingEditButton label="Source summary" editing={editingMessaging} pending={messagingEditableFields.some((field) => pendingCorrections.has(field))} onClick={() => setEditingMessaging((current) => !current)} />
                </div>
              ) : null}
            </div>
            {source.status === "processing" && source.retryRequested ? <p className="m-0 text-xs text-muted-foreground">Retry requested for the next run of the Agent&apos;s job.</p> : null}
          </Card>
        </aside>

        <div className="grid min-w-0 gap-4">
          {hook || payoff ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {hook ? <HighlightCard icon={Zap} tone="orange" title="Hook" value={hook} /> : null}
              {payoff ? <HighlightCard icon={Sparkles} tone="violet" title="Payoff" value={payoff} /> : null}
            </div>
          ) : null}

          <div className="grid gap-4 md:grid-cols-2">
            {hasCreativeCard ? (
              <Section
                id="creative"
                title="Creative intelligence"
                titleIcon={<IconChip icon={Lightbulb} tone="violet" />}
                action={creativeTopFields.length > 0 ? <MarketingEditButton label="Creative intelligence" editing={editingCreative} pending={creativeTopFields.some((field) => pendingCorrections.has(field))} onClick={() => setEditingCreative((current) => !current)} /> : null}
              >
                {creativeMechanic ? <SchemaFields value={creativeMechanic} schema={analysisSchema as JsonSchema | null} /> : null}
                {creativeMetadata ? <CreativeMetadataRow value={creativeMetadata} schema={analysisSchema as JsonSchema | null} /> : null}
                {creativeTopFields.length > 0 ? <MarketingFields sourceId={source._id} marketing={marketing} fields={creativeTopFields} editing={editingCreative} onPendingChange={onPendingChange} /> : null}
              </Section>
            ) : null}
            {audienceFields.length > 0 ? (
              <Section
                id="audience"
                title="Audience and messaging"
                titleIcon={<IconChip icon={Users} tone="cyan" />}
                action={<MarketingEditButton label="Audience and messaging" editing={editingMessaging} pending={messagingEditableFields.some((field) => pendingCorrections.has(field))} onClick={() => setEditingMessaging((current) => !current)} />}
              >
                <MarketingFields sourceId={source._id} marketing={marketing} fields={audienceFields} editing={editingMessaging} onPendingChange={onPendingChange} />
              </Section>
            ) : null}
          </div>

          {creativeFeatures ? (
            <Section id="creative-features" title="Creative features" titleIcon={<IconChip icon={Clapperboard} tone="orange" />}>
              <CreativeFeaturesPanel value={creativeFeatures} schema={(analysisSchema as JsonSchema | null)?.properties?.creativeFeatures} />
            </Section>
          ) : null}

          {playbookFields.length > 0 ? (
            <Section
              id="playbook"
              title="Playbook and guardrails"
              titleIcon={<IconChip icon={ListChecks} tone="green" />}
              action={playbookFields.length > 0 ? <MarketingEditButton label="Playbook and guardrails" editing={editingCreative} pending={creativeMarketing.some((field) => pendingCorrections.has(field))} onClick={() => setEditingCreative((current) => !current)} /> : null}
            >
              {editingCreative ? (
                <MarketingFields sourceId={source._id} marketing={marketing} fields={playbookFields} editing onPendingChange={onPendingChange} />
              ) : (
                <PlaybookContent marketing={marketing} guideFields={playbookGuideFields} patternFields={playbookPatternFields} />
              )}
            </Section>
          ) : null}

          {narrativeAnalysis ? (
            <Section id="narrative" title="Narrative structure and pacing" titleIcon={<IconChip icon={BookOpen} tone="blue" />}>
              <SchemaFields value={narrativeAnalysis} schema={analysisSchema as JsonSchema | null} />
            </Section>
          ) : null}

          {additionalAnalysis ? (
            <details className="rounded-xl border border-border bg-background p-4">
              <summary className="cursor-pointer text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Additional source analysis</summary>
              <div className="pt-4"><SchemaFields value={additionalAnalysis} schema={analysisSchema as JsonSchema | null} /></div>
            </details>
          ) : null}
        </div>
      </div>
    </div>
  );
}

// Original content shown in the header, not again in the Source analysis.
const ORIGINAL_CONTENT_ANALYSIS_FIELDS = ["postUrl", "accountHandle", "caption", "hashtags"];
const PERFORMANCE_ANALYSIS_FIELDS = ["viewCount", "likeCount", "commentCount", "shareCount", "saveCount"];
const CREATIVE_ANALYSIS_FIELDS = ["hook", "payoff", "creativeMechanic", "structureType", "informationCarrier"];
const NARRATIVE_ANALYSIS_FIELDS = ["narrativeStructure", "pacing", "cta", "frameRefs"];

const MESSAGING_FIELDS: MarketingKey[] = ["summary", "problem", "intent", "audiences", "emotions", "topics"];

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

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  return Object.keys(record).length > 0 ? record : undefined;
}

/** The collected counts and the rates OpenGroow derived (ADR-102); not shown when nothing was collected. */
function PerformanceSection({ performance, capturedAt }: { performance: SourcePerformance | undefined; capturedAt: number }) {
  const counts = performanceCounts(performance);
  if (counts.every(({ value }) => value === null)) return null;
  const rows = [
    { label: "Likes", icon: Heart, color: "text-destructive", count: performance?.likes, rate: performance?.likeRate },
    { label: "Comments", icon: MessageCircle, color: "text-brand-cyan", count: performance?.comments, rate: performance?.commentRate },
    { label: "Shares", icon: Share2, color: "text-brand-violet", count: performance?.shares, rate: performance?.shareRate },
    { label: "Saves", icon: Bookmark, color: "text-tone-orange", count: performance?.saves, rate: performance?.saveRate },
  ];
  return (
    <section aria-labelledby="performance" data-section="performance" className="grid gap-0 border-y border-border py-1">
      <h2 id="performance" className="sr-only">Performance</h2>
      <dl className="m-0 grid divide-y divide-border">
        <div className="flex min-w-0 items-center justify-between gap-2 py-2 text-sm">
          <dt className="flex min-w-0 items-center gap-2 text-muted-foreground"><Eye aria-hidden="true" className="size-4 shrink-0 text-primary" /><span>Total views</span></dt>
          <dd className="m-0 flex items-center gap-2 text-right tabular-nums"><CountValue value={performance?.views} label="Views" /><time dateTime={new Date(capturedAt).toISOString()} className="text-xs font-normal text-muted-foreground">{formatSourceDate(capturedAt)}</time></dd>
        </div>
        {rows.map(({ label, icon: Icon, color, count, rate }) => (
          <div key={label} className="flex min-w-0 items-center justify-between gap-2 py-2 text-sm">
            <dt className="flex min-w-0 items-center gap-2 text-muted-foreground"><Icon aria-hidden="true" className={`size-4 shrink-0 ${color}`} /><span>{label}</span></dt>
            <dd className="m-0 flex items-center gap-2 text-right tabular-nums">
              <CountValue value={count} label={label} />
              {rate !== undefined ? <span className="text-xs text-muted-foreground">{formatRate(rate)} rate</span> : null}
            </dd>
          </div>
        ))}
        {performance?.engagementRate !== undefined ? (
          <div className="flex items-center justify-between gap-2 py-2 text-sm">
            <dt className="text-muted-foreground">Engagement rate</dt>
            <dd className="m-0 font-semibold tabular-nums">{formatRate(performance.engagementRate)}</dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

function CountValue({ value, label, className = "font-semibold" }: { value: number | undefined; label: string; className?: string }) {
  return value === undefined ? (
    <span aria-label={`${label}: Unknown`} className={className}><span aria-hidden="true">—</span><span className="sr-only">Unknown</span></span>
  ) : (
    <span className={className}>{formatCount(value)}</span>
  );
}

function HighlightCard({ icon, tone, title, value }: { icon: IconComponent; tone: IconTone; title: string; value: string }) {
  return (
    <Card className="grid gap-3 p-4">
      <h2 className="m-0 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><IconChip icon={icon} tone={tone} />{title}</h2>
      <p className="m-0 text-sm leading-relaxed text-foreground">{value}</p>
    </Card>
  );
}

function TranscriptDialog({ transcript }: { transcript: string | undefined }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        <FileText aria-hidden="true" /> Transcript
      </Button>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader className="flex items-start justify-between gap-4">
          <div className="grid gap-2">
            <DialogTitle>Transcript</DialogTitle>
          </div>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Close transcript" onClick={() => setOpen(false)}>
            <X aria-hidden="true" />
          </Button>
        </DialogHeader>
        {transcript ? (
          <div className="max-h-[65vh] overflow-y-auto rounded-lg border border-border p-4 text-sm leading-6 text-foreground">
            <p className="m-0 whitespace-pre-wrap break-words">{transcript}</p>
          </div>
        ) : <p className="m-0 text-sm text-muted-foreground">No transcript is available for this Source.</p>}
      </DialogContent>
    </Dialog>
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

function Section({ id, title, titleIcon, action, children }: { id: string; title: string; titleIcon?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card
      aria-labelledby={id}
      data-section={id}
      className="grid content-start gap-4 p-6"
    >
      <header className="flex items-center justify-between gap-4">
        <h2 id={id} className="m-0 flex items-center gap-2 text-base font-semibold tracking-tight text-foreground">{titleIcon}{title}</h2>
        {action}
      </header>
      {children}
    </Card>
  );
}

function PlaybookContent({
  marketing,
  guideFields,
  patternFields,
}: {
  marketing: Doc<"sources">["marketing"];
  guideFields: readonly MarketingKey[];
  patternFields: readonly MarketingKey[];
}) {
  const reusable = guideFields.includes("reproducibleElements") ? marketingList(marketing.reproducibleElements) : [];
  const topicSpecific = guideFields.includes("topicSpecificElements") ? marketingList(marketing.topicSpecificElements) : [];
  const patterns = patternFields.includes("contentPatterns") ? marketingList(marketing.contentPatterns) : [];
  return (
    <div className="grid gap-5">
      {reusable.length > 0 || topicSpecific.length > 0 ? (
        <div className={cn("grid items-start gap-5", reusable.length > 0 && topicSpecific.length > 0 && "md:grid-cols-2")}>
          <PlaybookGroup icon={CircleCheck} className="text-status-success" title="Reusable creative principles" items={reusable} />
          <PlaybookGroup icon={Ban} className="text-destructive" title="Topic-specific elements — must not be reused" items={topicSpecific} />
        </div>
      ) : null}
      {patterns.length > 0 ? (
        <div className="grid gap-3 border-t border-border pt-4">
          <h3 className="m-0 text-sm font-semibold text-muted-foreground">Content patterns</h3>
          <ul className="m-0 flex flex-wrap gap-1.5 p-0">
            {patterns.map((item, index) => <li key={`${item}-${index}`} className="list-none"><Badge variant="secondary">{capitalize(item)}</Badge></li>)}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function PlaybookGroup({ icon: Icon, className, title, items }: { icon: IconComponent; className: string; title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="grid content-start gap-3">
      <h3 className={cn("m-0 flex items-center gap-2 text-sm font-semibold", className)}><Icon aria-hidden="true" className="size-4" />{title}</h3>
      <ul className="m-0 flex flex-wrap gap-2 p-0">
        {items.map((item, index) => <li key={`${item}-${index}`} className="list-none rounded-full border border-border bg-muted/50 px-3 py-1.5 text-sm text-foreground">{item}</li>)}
      </ul>
    </div>
  );
}

function marketingList(value: string | string[] | undefined): string[] {
  if (Array.isArray(value)) return value.filter((item) => item.trim().length > 0);
  return value?.trim() ? [value] : [];
}

function CreativeMetadataRow({ value, schema }: { value: Record<string, unknown>; schema: JsonSchema | null }) {
  const labels: Record<string, string> = {
    structureType: "Structure type",
    cta: "Call to action",
    informationCarrier: "Information carrier",
  };
  return (
    <dl className="m-0 grid gap-4 border-t border-border pt-4">
      {Object.entries(value).map(([key, fieldValue]) => (
        <div key={key} className="grid content-start gap-2">
          <dt className="text-xs font-semibold text-muted-foreground">{labels[key] ?? key}</dt>
          <dd className="m-0 text-sm leading-relaxed text-foreground">
            <SchemaValue value={fieldValue} schema={schema?.properties?.[key]} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
