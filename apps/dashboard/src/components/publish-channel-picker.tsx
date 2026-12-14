"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { capabilityFor, matchPlatform, missingOptions, notConfiguredReason, type CapabilitiesData, type Capability } from "@opengroow/publisher-sdk";
import { useInstalledPublishers } from "@/src/hooks/use-installed-publishers";
import { unschedulablePublisherName, useProjectChannels, type ProjectChannel, type ProjectPublisher } from "@/src/hooks/use-project-channels";
import { PlatformLogo, platformName } from "@/src/components/platform-logo";
import { AlertTriangle, ChevronDown } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { StoreMissingHandles } from "@/src/hooks/use-store-missing-handles";
import { DateTimePicker } from "@/src/components/date-time-picker";
import { UnschedulableDate } from "@/src/components/unschedulable-date";
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxItemCheck,
  ComboboxList,
  ComboboxTrigger,
  ComboboxValue,
  useComboboxAnchor,
} from "@/components/ui/combobox";
import { AutoPublishToggle } from "@/src/components/auto-publish-toggle";

/** A channel of one of the Project's Publishers (ADR-075). */
export type PublisherChannel = ProjectPublisher["targets"][number];

/**
 * What the installed Publisher package says about a channel carrying a
 * Publishable `kind`; `supported` when no kind is known, `uncertain` when the
 * package is not installed (`capabilities` undefined).
 */
export function channelCapability(
  capabilities: CapabilitiesData | undefined,
  channel: PublisherChannel,
  kind: string | undefined,
  platforms?: readonly string[],
  madeFor?: readonly string[],
): Capability {
  if (!kind || !channel.mapped) return { level: "supported" };
  return capabilityFor(capabilities, channel.channelService, kind, platforms, madeFor);
}

/** The platforms a Mission type publishes to that no channel of the Project is on (empty when it is not limited). */
export function platformsWithoutChannel(channels: readonly PublisherChannel[], platforms: readonly string[] | undefined): string[] {
  return (platforms ?? []).filter(
    (platform) => !channels.some((channel) => channel.mapped && matchPlatform([platform], channel.channelService)),
  );
}

/**
 * What identifies a channel's account: `@handle` from the stored profile, else
 * the handle of its key (`<platform>:<handle>`, ADR-069). A channel added before
 * handles were kept has a bare key (`instagram`): no handle is invented from it,
 * the Postiz channel name is shown without an `@` until the Publishers page
 * stores the real profile.
 */
export function accountLabel(channel: PublisherChannel): string {
  if (channel.mapped && channel.channelProfile) return `@${channel.channelProfile}`;
  const colon = channel.target.indexOf(":");
  if (colon >= 0) return `@${channel.target.slice(colon + 1)}`;
  return channel.mapped ? (channel.channelName ?? channel.channelId) : channel.target;
}

/**
 * The warning icon of a channel that may not carry the kind: hover (or focus) it
 * to read why. `uncertain` is amber ("Not confirmed: ..."), `unsupported` red.
 */
export function CapabilityWarning({ capability, testId }: { capability: Capability; testId: string }) {
  if (capability.level === "supported") return null;
  const message = capability.level === "uncertain" ? `Not confirmed: ${capability.reason}` : capability.reason;
  return (
    <Tooltip>
      <TooltipTrigger
        delay={100}
        data-testid={testId}
        aria-label={message}
        render={<span tabIndex={0} className={capability.level === "unsupported" ? "text-destructive" : "text-amber-600"} />}
      >
        <AlertTriangle className="size-4" />
      </TooltipTrigger>
      <TooltipContent>{message}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The channels as a multi-select (shadcn Combobox): the chosen ones as chips
 * with their @handle, a searchable list with logo, platform and handle, and a
 * Done button. Same rules as the checkbox rows: unmapped channels and channels
 * that cannot carry the kind are disabled with their reason, uncertain ones warn.
 */
export function ChannelSelect({
  channels,
  kind,
  platforms,
  madeFor,
  selected,
  disabled,
  onChange,
}: {
  /** The channels of all the Project's Publishers (`useProjectChannels`). */
  channels: ProjectChannel[];
  kind: string | undefined;
  /** The platforms the Mission type publishes to: channels on another platform are disabled. */
  platforms?: readonly string[];
  /** The platforms the content was actually made for (per-platform variants only): channels on another one are disabled. */
  madeFor?: readonly string[];
  selected: string[];
  disabled: boolean;
  onChange: (targets: string[]) => void;
}) {
  const anchor = useComboboxAnchor();
  const installed = useInstalledPublishers();
  // Each channel's capabilities are those of its own Publisher's package (ADR-075).
  const capabilityOf = useMemo(() => {
    const byAdapter = new Map((installed ?? []).map((p) => [p.adapter, p]));
    return (channel: ProjectChannel): Capability => {
      const pkg = byAdapter.get(channel.adapter);
      // A channel missing a required option of its package cannot be published to yet (ADR-075).
      const notConfigured = channel.mapped ? notConfiguredReason(missingOptions(pkg?.channelOptions, channel.channelService, channel.settings)) : undefined;
      if (notConfigured) return { level: "unsupported", reason: `Not configured: ${notConfigured}` };
      return channelCapability(pkg?.capabilities, channel, kind, platforms, madeFor);
    };
  }, [installed, kind, platforms, madeFor]);
  const [open, setOpen] = useState(false);
  // Stable between renders: the Combobox filters on the identity of `items`.
  // Channels that cannot be used (not configured, or on a platform or a kind the Mission cannot go to) come last,
  // in the Publishers' order otherwise.
  const { byTarget, items } = useMemo(() => {
    const unusable = (channel: ProjectChannel) => !channel.mapped || capabilityOf(channel).level === "unsupported";
    return {
      byTarget: new Map(channels.map((channel) => [channel.target, channel])),
      items: [...channels]
        .sort((a, b) => Number(unusable(a)) - Number(unusable(b)))
        .map((channel) => channel.target),
    };
  }, [channels, capabilityOf]);
  const labelOf = (target: string) => {
    const channel = byTarget.get(target);
    if (!channel) return target;
    return `${channel.mapped && channel.channelService ? platformName(channel.channelService) : ""} ${accountLabel(channel)}`.trim();
  };

  const missing = platformsWithoutChannel(channels, platforms);

  return (
    <>
    {missing.length > 0 ? (
      <p data-testid="publish-missing-platforms" className="m-0 text-xs text-amber-600">
        This Mission type publishes to {missing.map(platformName).join(" and ")}, but no Publisher of the Project has such a channel.
      </p>
    ) : null}
    <Combobox
      multiple
      items={items}
      value={selected}
      onValueChange={(next) => onChange(next as string[])}
      open={open}
      onOpenChange={setOpen}
      itemToStringLabel={labelOf}
      disabled={disabled}
    >
      <ComboboxChips ref={anchor} data-testid="publish-channel-select">
        <ComboboxValue>
          {(values: string[]) => (
            <>
              {values.map((target) => {
                const channel = byTarget.get(target);
                return (
                  <ComboboxChip key={target} data-testid={`publish-chip-${target}`}>
                    <PlatformLogo
                      adapter={channel?.adapter}
                      service={channel?.mapped ? channel.channelService : undefined}
                      className="size-4"
                    />
                    {channel ? accountLabel(channel) : target}
                  </ComboboxChip>
                );
              })}
              <ComboboxChipsInput placeholder={values.length === 0 ? "Search channels…" : ""} />
            </>
          )}
        </ComboboxValue>
        <ComboboxTrigger aria-label="Show channels" className="ml-auto flex size-7 items-center justify-center text-muted-foreground">
          <ChevronDown />
        </ComboboxTrigger>
      </ComboboxChips>
      <ComboboxContent anchor={anchor}>
        <ComboboxEmpty>No channel found.</ComboboxEmpty>
        <ComboboxList>
          {(target: string) => {
            const channel = byTarget.get(target);
            if (!channel) return null;
            const capability = capabilityOf(channel);
            const unsupported = capability.level === "unsupported";
            const isSelected = selected.includes(target);
            return (
              <ComboboxItem
                key={target}
                value={target}
                disabled={!channel.mapped || (unsupported && !isSelected)}
                data-testid={`publish-target-${target}`}
              >
                <ComboboxItemCheck />
                <PlatformLogo adapter={channel.adapter} service={channel.mapped ? channel.channelService : undefined} className="size-8" />
                <span className="grid flex-1">
                  <span className="font-medium">
                    {channel.mapped && channel.channelService ? platformName(channel.channelService) : channel.target}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {channel.mapped ? accountLabel(channel) : "Not configured"}
                  </span>
                  {unsupported ? (
                    <span data-testid={`publish-target-reason-${target}`} className="text-xs text-destructive">
                      {capability.reason}
                    </span>
                  ) : null}
                </span>
                {capability.level === "uncertain" ? (
                  <CapabilityWarning capability={capability} testId={`publish-target-warning-${target}`} />
                ) : null}
              </ComboboxItem>
            );
          }}
        </ComboboxList>
        <div className="flex justify-end border-t border-border p-2">
          <Button size="sm" type="button" onClick={() => setOpen(false)}>
            Done
          </Button>
        </div>
      </ComboboxContent>
    </Combobox>
    </>
  );
}

/** The payload as an object; null when the text is not a JSON object. */
export function parsePayload(text: string): Record<string, unknown> | null {
  if (!text.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The payload text with `patch` applied; an `undefined` value or an empty channel list removes its key. */
export function patchPayload(payload: Record<string, unknown>, patch: Record<string, unknown>): string {
  const next: Record<string, unknown> = { ...payload, ...patch };
  for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
  if (Array.isArray(next.publishTargets) && next.publishTargets.length === 0) delete next.publishTargets;
  return Object.keys(next).length === 0 ? "" : JSON.stringify(next, null, 2);
}

/** The channels chosen in a payload. */
export function publishTargetsOf(payload: Record<string, unknown> | null): string[] {
  return Array.isArray(payload?.publishTargets)
    ? (payload.publishTargets as unknown[]).filter((t): t is string => typeof t === "string")
    : [];
}

/**
 * Where a Mission type that declares `publish` sends its content (ADR-069):
 * one or several channels of the Project's Publishers and an optional date.
 * Reads and writes `publishTargets` / `publishAt` of the payload JSON, so it
 * works for any form that edits a payload as text.
 */
export function PublishChannelPicker({
  instanceId,
  payloadText,
  kind,
  platforms,
  onChange,
  autoPublish,
}: {
  instanceId: string;
  payloadText: string;
  /** When given, the Auto-publish toggle sits in this card next to the date, so everything about publishing is in one place. */
  autoPublish?: { checked: boolean; onChange: (next: boolean) => void; hint?: string };
  /** The Mission type's declared `publish.kind`: channels that cannot carry it are disabled. */
  kind?: string;
  /** The Mission type's declared `publish.platforms`: channels on another platform are disabled. */
  platforms?: readonly string[];
  onChange: (payloadText: string) => void;
}) {
  const project = useProjectChannels(instanceId);
  const installed = useInstalledPublishers();
  const [dateError, setDateError] = useState<string | null>(null);
  const payload = parsePayload(payloadText);
  const selected = publishTargetsOf(payload);
  const publishAt = typeof payload?.publishAt === "number" ? payload.publishAt : undefined;

  function write(patch: Record<string, unknown>) {
    if (!payload) return;
    onChange(patchPayload(payload, patch));
  }

  if (project === undefined) return null;
  // A chosen channel on a Publisher that cannot schedule (ADR-074): no date to pick.
  const unschedulable = unschedulablePublisherName(project.channels, installed, selected);
  const publishersHref = `/projects/${encodeURIComponent(instanceId)}/publishers`;

  return (
    <fieldset className="grid gap-3 rounded-xl border border-border p-4" data-testid="publish-channel-picker">
      <legend className="px-1 text-sm font-semibold text-muted-foreground">Publish</legend>
      <StoreMissingHandles instanceId={instanceId} publishers={project.publishers} />
      <p className="m-0 text-xs text-muted-foreground">Channels</p>
      {project.channels.length === 0 ? (
        <p className="m-0 text-sm text-muted-foreground">
          No channel yet.{" "}
          <Link href={publishersHref} className="underline">
            Add one on the Publishers page
          </Link>
        </p>
      ) : (
        <ChannelSelect
          channels={project.channels}
          kind={kind}
          platforms={platforms}
          selected={selected}
          disabled={!payload}
          onChange={(targets) => write({ publishTargets: targets })}
        />
      )}
      {autoPublish?.checked && selected.length === 0 && (
        <p
          role="alert"
          data-testid="auto-publish-needs-channel"
          className="m-0 flex items-start gap-2 text-sm text-status-warning"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          Auto-publish is on but no channel is chosen: nothing will be published automatically. Choose at least one channel, or you will have to pick one yourself once the content is ready.
        </p>
      )}
      <div
        className={autoPublish ? "grid gap-4 border-t border-border pt-4 md:grid-cols-2 md:items-start" : "grid"}
        data-testid="publish-options"
      >
        {autoPublish && (
          <AutoPublishToggle checked={autoPublish.checked} onChange={autoPublish.onChange} hint={autoPublish.hint} />
        )}
        <div className="grid gap-1.5">
          <span className="text-sm font-semibold text-muted-foreground">Publish at</span>
          {unschedulable && publishAt === undefined ? (
            <UnschedulableDate publisher={unschedulable}>
              <DateTimePicker value={undefined} disabled onChange={() => {}} onError={setDateError} />
            </UnschedulableDate>
          ) : (
            <>
              <DateTimePicker
                value={publishAt}
                disabled={!payload}
                onError={setDateError}
                onChange={(at) => write({ publishAt: at })}
              />
              {unschedulable ? (
                <p data-testid="publish-at-unschedulable" className="m-0 text-sm text-destructive">
                  {unschedulable} cannot schedule a post: clear the date to publish.
                </p>
              ) : null}
            </>
          )}
        </div>
      </div>
      {dateError && <p data-testid="publish-at-error" className="m-0 text-sm text-destructive">{dateError}</p>}
    </fieldset>
  );
}
