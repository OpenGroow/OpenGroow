"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { CircleCheck, Layers } from "lucide-react";
import {
  CYCLE_DURATIONS,
  OBSERVATION_PERIODS,
  validateStrategicConfiguration,
  type PlanningOptions,
  type ProductionTarget,
  type StrategicConfiguration,
} from "@opengroow/protocol/strategic-configuration";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";
import { PlatformLogo, platformName } from "@/src/components/platform-logo";
import { accountLabel } from "@/src/components/publish-channel-picker";
import { useProjectChannels } from "@/src/hooks/use-project-channels";
import { contentTypeStyle } from "@/src/components/content-type-style";
import { UnavailableFormats } from "./unavailable-formats";

// The strategic configuration of the Project's Marketing Loop (ADR-108, issue #414): cycle duration, Observation
// period and Production targets per cycle. Shown on the Content planning Job until The Engine takes it over. The
// formats come from the Project's active Agents and the validator is the one the server applies on save.

export function StrategicConfigurationSummary({ instanceId }: { instanceId: string }) {
  const configuration = useQuery(api.strategic_configuration.get, { instanceId });
  if (configuration === undefined) return null;
  const { cycleDurationDays, observationDays, productionTargets } = configuration;
  const targets = productionTargets.length === 0 ? null : productionTargets.map((t) => `${t.quantity} ${t.contentType}`).join(", ");
  return (
    <dl className="m-0 grid grid-cols-3 divide-x divide-border text-sm">
      <div className="grid gap-1 pr-4">
        <dt className="text-muted-foreground">Cycle duration</dt>
        <dd className="m-0 text-xl font-semibold tabular-nums">{cycleDurationDays} days</dd>
      </div>
      <div className="grid gap-1 px-4">
        <dt className="text-muted-foreground">Observation</dt>
        <dd className="m-0 text-xl font-semibold tabular-nums">{observationDays} days</dd>
      </div>
      <div className="grid gap-1 pl-4">
        <dt className="text-muted-foreground">Targets</dt>
        <dd className={cn("m-0 text-xl font-semibold", targets === null ? "text-status-warning" : null)}>{targets === null ? "Not set" : `${targets} per cycle`}</dd>
      </div>
    </dl>
  );
}

export function StrategicConfigurationForm({ instanceId, onDone }: { instanceId: string; onDone: () => void }) {
  const configuration = useQuery(api.strategic_configuration.get, { instanceId });
  const options = useQuery(api.content_planning_jobs.options, { instanceId });
  const projectChannels = useProjectChannels(instanceId);
  if (configuration === undefined || options === undefined || projectChannels === undefined) {
    return <p className="m-0 text-sm text-muted-foreground">Loading the strategic configuration…</p>;
  }
  return <ConfigurationEditor instanceId={instanceId} configuration={configuration} options={options} channels={projectChannels?.channels ?? []} onDone={onDone} />;
}

type TargetDraft = { enabled: boolean; quantity: string; publishTargets: string[] };
type Channel = NonNullable<ReturnType<typeof useProjectChannels>>["channels"][number];

function ConfigurationEditor({ instanceId, configuration, options, channels, onDone }: {
  instanceId: string;
  configuration: StrategicConfiguration;
  options: PlanningOptions;
  channels: readonly Channel[];
  onDone: () => void;
}) {
  const saveConfiguration = useMutation(api.strategic_configuration.save);
  const [cycleDuration, setCycleDuration] = useState(String(configuration.cycleDurationDays));
  const [observation, setObservation] = useState(String(configuration.observationDays));
  const [drafts, setDrafts] = useState<Record<string, TargetDraft>>(() =>
    Object.fromEntries(
      configuration.productionTargets.map((t) => [t.contentType, { enabled: true, quantity: String(t.quantity), publishTargets: t.publishTargets }]),
    ),
  );
  const [errors, setErrors] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);

  const draftOf = (contentType: string): TargetDraft => drafts[contentType] ?? { enabled: false, quantity: "1", publishTargets: [] };
  const channelByTarget = new Map(channels.map((channel) => [channel.target, channel]));
  // The server keeps, per format, only the channels whose Publisher can publish it.
  const targetsFor = (contentType: string): readonly string[] => options.publishTargetsByFormat[contentType] ?? [];
  const descriptions: Record<string, string> = {
    article: "Long-form content, SEO & discovery",
    carousel: "Multi-slide content, education & tips",
    image: "Visuals, quotes & brand awareness",
    video: "Short videos, reels & demos",
  };
  const update = (contentType: string, patch: Partial<TargetDraft>) => setDrafts((all) => ({ ...all, [contentType]: { ...draftOf(contentType), ...patch } }));

  async function save(): Promise<void> {
    if (!options) return;
    const productionTargets: ProductionTarget[] = options.formats
      .filter((contentType) => draftOf(contentType).enabled)
      .map((contentType) => ({
        contentType,
        quantity: draftOf(contentType).quantity.trim() === "" ? NaN : Number(draftOf(contentType).quantity),
        publishTargets: draftOf(contentType).publishTargets.filter((key) => options.publishTargetsByFormat[contentType]?.includes(key)),
      }));
    const checked = validateStrategicConfiguration({ cycleDurationDays: Number(cycleDuration), observationDays: Number(observation), productionTargets }, options);
    setWarnings([]);
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors([]);
    try {
      const { warnings: returned } = await saveConfiguration({ instanceId, ...checked.value });
      if (returned.length > 0) setWarnings(returned);
      else onDone();
    } catch (err: unknown) {
      setErrors([extractConvexErrorMessage(err, "Failed to save the strategic configuration.")]);
    }
  }

  return (
    <div className="grid gap-3 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div className="flex flex-wrap gap-4">
          <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
            Cycle duration
            <NativeSelect name="cycleDurationDays" value={cycleDuration} onChange={(e) => setCycleDuration(e.target.value)} className="w-32">
              {CYCLE_DURATIONS.map((days) => <option key={days} value={String(days)}>{days} days</option>)}
            </NativeSelect>
          </label>
          <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
            Observation period
            <NativeSelect name="observationDays" value={observation} onChange={(e) => setObservation(e.target.value)} className="w-32">
              {OBSERVATION_PERIODS.map((days) => <option key={days} value={String(days)}>{days} days</option>)}
            </NativeSelect>
          </label>
        </div>
        <div className="flex items-center gap-3 rounded-xl border border-border bg-background px-4 py-2 text-sm">
          <Layers className="size-4 text-primary" aria-hidden="true" />
          <span className="font-semibold">{options.formats.reduce((sum, format) => sum + (draftOf(format).enabled ? Number(draftOf(format).quantity) || 0 : 0), 0)} contents per cycle</span>
          <span aria-hidden="true" className="text-border">|</span>
          {options.formats.filter((format) => draftOf(format).enabled).map((format) => {
            const { icon: FormatIcon, text } = contentTypeStyle(format);
            return <span key={format} className={`flex items-center gap-1 ${text}`}><FormatIcon className="size-4" aria-hidden="true" />{draftOf(format).quantity}</span>;
          })}
        </div>
      </div>
      {options.formats.length === 0 ? (
        <p className="m-0 text-sm text-muted-foreground">No active Agent produces content to publish yet.</p>
      ) : (
        <ul className="m-0 grid list-none gap-3 p-0">
          {options.formats.map((contentType) => {
            const draft = draftOf(contentType);
            const style = contentTypeStyle(contentType);
            const targets = targetsFor(contentType);
            return (
              <li key={contentType} className="grid gap-3 rounded-2xl border border-border bg-card p-4 md:grid-cols-[minmax(12rem,1.15fr)_7rem_minmax(0,2.8fr)] md:items-center md:gap-4">
                <div className="flex items-center gap-3">
                  <div className={`flex size-12 shrink-0 items-center justify-center rounded-xl ${style.tile}`}><style.icon className="size-6" aria-hidden="true" /></div>
                  <div className="grid gap-0.5">
                    <label className="flex items-center gap-2 text-base font-semibold">
                      <Checkbox data-testid={`format-${contentType}`} checked={draft.enabled} onCheckedChange={(checked) => update(contentType, { enabled: checked })} />
                      {style.label}
                    </label>
                    <span className="text-xs text-muted-foreground">{descriptions[contentType] ?? "Publishable content"}</span>
                  </div>
                </div>
                {draft.enabled ? (
                  <div className="grid gap-3 md:col-span-2 md:grid-cols-[7rem_minmax(0,1fr)] md:items-center md:gap-4">
                    <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
                      Quantity
                      <Input
                        name={`quantity-${contentType}`}
                        type="number"
                        min={1}
                        step={1}
                        value={draft.quantity}
                        onChange={(e) => update(contentType, { quantity: e.target.value })}
                        className="w-full"
                      />
                    </label>
                    <fieldset className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0 md:pl-1">
                      <legend className="mb-1 w-full text-xs font-semibold text-muted-foreground">Publish targets</legend>
                      {targets.length === 0 ? (
                        <span className="text-sm text-muted-foreground">Add a Publisher channel first.</span>
                      ) : (
                        targets.map((key) => {
                          const channel = channelByTarget.get(key);
                          return (
                            <label key={key} className={`flex min-w-48 cursor-pointer items-center gap-3 rounded-xl border p-2.5 text-left transition-colors ${draft.publishTargets.includes(key) ? "border-primary bg-primary/10" : "border-border bg-transparent hover:bg-muted"}`}>
                              <Checkbox
                                data-testid={`target-${contentType}-${key}`}
                                checked={draft.publishTargets.includes(key)}
                                onCheckedChange={(checked) =>
                                  update(contentType, {
                                    publishTargets: checked ? [...draft.publishTargets, key] : draft.publishTargets.filter((k) => k !== key),
                                  })
                                }
                              />
                              <PlatformLogo service={channel?.mapped ? channel.channelService : undefined} adapter={channel?.adapter} className="size-10" />
                              <span className="grid min-w-0 flex-1 gap-0.5">
                                <span className="truncate text-sm font-medium">{channel?.mapped && channel.channelService ? platformName(channel.channelService) : key}</span>
                                <span className="truncate text-xs text-muted-foreground">{channel?.mapped ? accountLabel(channel) : "Not mapped"}</span>
                              </span>
                            </label>
                          );
                        })
                      )}
                    </fieldset>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <UnavailableFormats unavailable={options.unavailable} />
      <div>
        <Button type="button" onClick={() => void save()}>
          <CircleCheck aria-hidden="true" /> Save changes
        </Button>
      </div>
      {warnings.length > 0 ? (
        <div role="status" className="grid gap-1 text-sm text-muted-foreground">
          {warnings.map((message) => (
            <p key={message} className="m-0">
              {message}
            </p>
          ))}
        </div>
      ) : null}
      {errors.length > 0 ? (
        <div role="alert" className="grid gap-1 text-sm text-destructive">
          {errors.map((message) => (
            <p key={message} className="m-0">
              {message}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

