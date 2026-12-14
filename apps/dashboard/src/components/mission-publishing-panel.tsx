"use client";

import Link from "next/link";
import { AlertTriangle, Globe, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { AUTO_PUBLISH_HINT } from "@/src/components/auto-publish-toggle";
import { DateTimeFields } from "@/src/components/date-time-picker";
import { ChannelSelect, parsePayload, patchPayload, publishTargetsOf } from "@/src/components/publish-channel-picker";
import { UnschedulableDate } from "@/src/components/unschedulable-date";
import { useInstalledPublishers } from "@/src/hooks/use-installed-publishers";
import { unschedulablePublisherName, useProjectChannels } from "@/src/hooks/use-project-channels";
import { StoreMissingHandles } from "@/src/hooks/use-store-missing-handles";

type AutoPublish = { checked: boolean; onChange: (next: boolean) => void };

const REVIEW_HINT = "You'll review the content before it goes live.";

/** The Auto-publish of a new Mission: title and consequence on the left, the switch on the right. */
function AutoPublishRow({ checked, onChange }: AutoPublish) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4">
      <span className="grid gap-0.5">
        <span className="font-semibold text-foreground">Auto-publish</span>
        <span className="text-sm text-muted-foreground">{checked ? AUTO_PUBLISH_HINT : REVIEW_HINT}</span>
      </span>
      <span className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
        {checked ? "ON" : "OFF"}
        <Switch checked={checked} onCheckedChange={(next) => onChange(next === true)} aria-label="Auto-publish" />
      </span>
    </label>
  );
}

/**
 * The publishing side of Create Mission: the channels, Auto-publish and when to publish. Channels and date are the
 * `publishTargets` / `publishAt` of the payload JSON; `scheduling` is held by the form, which refuses a schedule
 * with no date. A Mission type that declares no `publish` only gets the Auto-publish switch.
 */
export function MissionPublishingPanel({
  instanceId,
  publish,
  payloadText,
  onPayloadChange,
  autoPublish,
  scheduling,
  onSchedulingChange,
  onDateError,
}: {
  instanceId: string;
  publish: { kind?: string; platforms?: readonly string[] } | undefined;
  payloadText: string;
  onPayloadChange: (next: string) => void;
  autoPublish?: AutoPublish;
  scheduling: boolean;
  onSchedulingChange: (scheduling: boolean) => void;
  onDateError: (message: string | null) => void;
}) {
  return (
    <section className="grid content-start gap-4" aria-label="Publishing">
      <h3 className="m-0 flex items-center gap-2 text-lg font-semibold text-foreground">
        <Send aria-hidden="true" className="size-5" />
        Publishing
      </h3>
      {publish ? (
        <ChannelsAndDate
          instanceId={instanceId}
          publish={publish}
          payloadText={payloadText}
          onPayloadChange={onPayloadChange}
          autoPublish={autoPublish}
          scheduling={scheduling}
          onSchedulingChange={onSchedulingChange}
          onDateError={onDateError}
        />
      ) : autoPublish ? (
        <AutoPublishRow {...autoPublish} />
      ) : null}
    </section>
  );
}

function ChannelsAndDate({
  instanceId,
  publish,
  payloadText,
  onPayloadChange,
  autoPublish,
  scheduling,
  onSchedulingChange,
  onDateError,
}: Parameters<typeof MissionPublishingPanel>[0] & { publish: { kind?: string; platforms?: readonly string[] } }) {
  const project = useProjectChannels(instanceId);
  const installed = useInstalledPublishers();
  const payload = parsePayload(payloadText);
  const selected = publishTargetsOf(payload);
  const publishAt = typeof payload?.publishAt === "number" ? payload.publishAt : undefined;
  const scheduled = scheduling || publishAt !== undefined;

  function write(patch: Record<string, unknown>) {
    if (payload) onPayloadChange(patchPayload(payload, patch));
  }

  if (project === undefined) return <p className="m-0 text-sm text-muted-foreground">Loading channels…</p>;
  // A chosen channel on a Publisher that cannot schedule (ADR-074): no date to pick.
  const unschedulable = unschedulablePublisherName(project.channels, installed, selected);
  const scheduleButton = (
    <Button
      type="button"
      variant={scheduled ? "default" : "ghost"}
      aria-pressed={scheduled}
      disabled={!payload || (unschedulable !== undefined && !scheduled)}
      className="w-full"
      onClick={() => onSchedulingChange(true)}
    >
      Schedule
    </Button>
  );

  return (
    <>
      <StoreMissingHandles instanceId={instanceId} publishers={project.publishers} />
      <div className="grid gap-1.5">
        <span className="text-sm font-semibold text-muted-foreground">Channels</span>
        {project.channels.length === 0 ? (
          <p className="m-0 text-sm text-muted-foreground">
            No channel yet.{" "}
            <Link href={`/projects/${encodeURIComponent(instanceId)}/publishers`} className="underline">
              Add one on the Publishers page
            </Link>
          </p>
        ) : (
          <ChannelSelect
            channels={project.channels}
            kind={publish.kind}
            platforms={publish.platforms}
            selected={selected}
            disabled={!payload}
            onChange={(targets) => write({ publishTargets: targets })}
          />
        )}
        {autoPublish?.checked && selected.length === 0 && (
          <p role="alert" data-testid="auto-publish-needs-channel" className="m-0 flex items-start gap-2 text-sm text-status-warning">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            Auto-publish is on but no channel is chosen: nothing will be published automatically.
          </p>
        )}
      </div>
      {autoPublish ? (
        <div className="border-t border-border pt-4">
          <AutoPublishRow {...autoPublish} />
        </div>
      ) : null}
      <div className="grid gap-2">
        <span className="text-sm font-semibold text-muted-foreground">Publish at</span>
        <div className="grid grid-cols-2 gap-1 rounded-xl border border-border p-1" role="group" aria-label="Publish at">
          <Button
            type="button"
            variant={scheduled ? "ghost" : "default"}
            aria-pressed={!scheduled}
            disabled={!payload}
            onClick={() => {
              onSchedulingChange(false);
              onDateError(null);
              write({ publishAt: undefined });
            }}
          >
            {autoPublish?.checked ? "Once ready" : "After approval"}
          </Button>
          {unschedulable && !scheduled ? <UnschedulableDate publisher={unschedulable}>{scheduleButton}</UnschedulableDate> : scheduleButton}
        </div>
        {scheduled ? (
          <>
            <DateTimeFields value={publishAt} disabled={!payload} onError={onDateError} onChange={(at) => write({ publishAt: at })} />
            <p className="m-0 flex items-center gap-2 text-sm text-muted-foreground">
              <Globe aria-hidden="true" className="size-4" />
              {Intl.DateTimeFormat().resolvedOptions().timeZone}
            </p>
          </>
        ) : null}
        {unschedulable && scheduled ? (
          <p data-testid="publish-at-unschedulable" className="m-0 text-sm text-destructive">
            {unschedulable} cannot schedule a post: choose {autoPublish?.checked ? "Once ready" : "After approval"}.
          </p>
        ) : null}
      </div>
    </>
  );
}
