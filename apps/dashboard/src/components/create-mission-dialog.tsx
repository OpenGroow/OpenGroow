"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { validateMissionPayload, type AgentManifest } from "@convex/template_manifest_contract";
import { ArrowLeft, ArrowRight, Check, ChevronRight, Pencil, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { RadioCard, RadioGroup } from "@/components/ui/radio-group";
import { agentShortDescription } from "@/components/opengroow/agent-presentation";
import { SearchField } from "@/components/opengroow/filter-bar";
import { cn } from "@/lib/utils";
import { AgentImage } from "@/src/components/agent-image";
import { supportsAutoPublish } from "@/src/components/auto-publish-toggle";
import { MissionBriefField } from "@/src/components/mission-brief-field";
import { MissionPayloadEditor } from "@/src/components/mission-payload-editor";
import { MissionPublishingPanel } from "@/src/components/mission-publishing-panel";
import { isTemplateOutdated, OutdatedTemplateNotice } from "@/src/components/outdated-template-notice";
import { RecipeCover } from "@/src/components/recipe-list";
import { RecipeCards, useRecipeChoice } from "@/src/components/production-recipe-select";
import { missionTypesForManifest, visibleMissionTypes } from "@/src/utils/mission-types";

// Payload keys the publishing side edits: never shown in the extra-options JSON.
const PUBLISH_PICKER_KEYS = ["publishTargets", "publishAt"];

// The image of an Agent card fills the whole square, as a recipe card does.
const CARD_IMAGE = "size-full rounded-none text-4xl sm:size-full sm:rounded-none sm:text-4xl";

type ActiveAgent = { templateId: string; hiddenMissionTypes?: string[] };

type Props = {
  instanceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  manifests: AgentManifest[];
  loading: boolean;
  /** The active Agents that run Missions. */
  agents: ActiveAgent[];
  /** Whether the Project has any active Agent, Mission runners or not. */
  hasRunningAgents: boolean;
  agentImages: Record<string, string> | undefined;
};

/**
 * Creating a Mission in two steps: what produces it (Agent, Mission type, Production Recipe), then what it is about and
 * where it is published. The dialog starts over each time it is opened.
 */
export function CreateMissionDialog({ instanceId, open, onOpenChange, manifests, loading, agents, hasRunningAgents, agentImages }: Props) {
  const createMission = useMutation(api.missions.create);
  const [step, setStep] = useState<1 | 2>(1);
  const [templateId, setTemplateId] = useState("");
  const [search, setSearch] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState("");
  const [payloadText, setPayloadText] = useState("");
  const [rawPayloadMode, setRawPayloadMode] = useState(false);
  const [autoPublish, setAutoPublish] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [brief, setBrief] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Nothing is preselected; an Agent that stopped being active is no longer chosen.
  const selectedAgent = agents.find((a) => a.templateId === templateId);
  const agentId = selectedAgent?.templateId ?? "";
  const manifest = manifests.find((m) => m.id === agentId);
  const nameOf = (id: string) => manifests.find((m) => m.id === id)?.name ?? id;
  // An outdated Template starts nothing new (ADR-091): the form says why and goes no further.
  const templateOutdated = isTemplateOutdated(manifest);
  const hiddenMissionTypes = selectedAgent?.hiddenMissionTypes;
  const declaredMissionTypes = manifest ? missionTypesForManifest(manifest) : [];
  const missionTypes = visibleMissionTypes(declaredMissionTypes, hiddenMissionTypes);
  const allTypesHidden = agentId !== "" && missionTypes.length === 0;
  // Re-seed the type/payload when the Agent's deny-list changes while the form is mounted.
  const hiddenKey = (hiddenMissionTypes ?? []).join("\u0000");
  const declaredKey = declaredMissionTypes.map((t) => t.type).join("\u0000");
  const missionType = type.trim();
  const manifestType = manifest?.missionTypes?.find((t) => t.type === missionType);
  // A creative Mission type requires a Production Recipe (ADR-091): nothing preselected, no fallback.
  const isCreative = manifestType?.kind === "creative";
  const { offeredRecipes, unavailableRecipes, chosenRecipeId, setRecipeId, recipeMissing } = useRecipeChoice({
    instanceId,
    templateId: agentId,
    type: missionType,
    isCreative,
    enabled: open,
  });
  const recipe = offeredRecipes?.find((r) => r._id === chosenRecipeId);
  const autoPublishAllowed = supportsAutoPublish(manifests, agentId, missionType);
  const publishDecl = manifestType?.publish;
  const hasPublishing = publishDecl !== undefined || autoPublishAllowed;
  const canContinue = agentId !== "" && missionType !== "" && !allTypesHidden && !templateOutdated && !recipeMissing;
  const shownStep = canContinue ? step : 1;

  function seedType(next: string) {
    setType(next);
    setRecipeId("");
    setRawPayloadMode(false);
    setScheduling(false);
    setAutoPublish(false);
    setError(null);
    setPayloadText(missionTypes.find((t) => t.type === next)?.payload ?? "");
  }

  useEffect(() => {
    // When the Agent changes, default to its first Mission type.
    seedType(missionTypes[0]?.type ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, hiddenKey, declaredKey]);

  // Adjusted while rendering, so a reopened dialog never shows what was left in it. The rest of the form follows the
  // Agent: with none chosen, the effect above empties it.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setStep(1);
      setTemplateId("");
      setSearch("");
      setName("");
      setBrief("");
      setError(null);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    let payload: unknown = {};
    if (payloadText.trim()) {
      try {
        payload = JSON.parse(payloadText) as unknown;
      } catch {
        setError("Payload must be valid JSON.");
        return;
      }
    }

    const payloadError = validateMissionPayload({ missionTypes: declaredMissionTypes, type: missionType, payload });
    if (payloadError) {
      setError(payloadError);
      return;
    }
    if (scheduling && publishDecl && !(payload as { publishAt?: number }).publishAt) {
      setError("Pick a publication date, or publish after approval.");
      return;
    }

    setSubmitting(true);
    try {
      await createMission({
        instanceId,
        templateId: agentId,
        type: missionType,
        payload,
        name: name.trim(),
        // Only sent when opted in: an unchecked switch leaves the field absent.
        ...(autoPublishAllowed && autoPublish ? { autoPublish: true } : {}),
        // The recipe is frozen on the Mission at its latest version (ADR-083).
        ...(chosenRecipeId ? { recipe: { recipeId: chosenRecipeId } } : {}),
        ...(brief.trim() ? { brief: brief.trim() } : {}),
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create mission.");
    } finally {
      setSubmitting(false);
    }
  }

  const typeLabel = missionTypes.find((t) => t.type === missionType)?.label ?? missionType;
  const query = search.trim().toLowerCase();
  const shownAgents = !query ? agents : agents.filter((a) => nameOf(a.templateId).toLowerCase().includes(query));

  const cancel = (
    <Button variant="outline" size="lg" type="button" onClick={() => onOpenChange(false)}>
      Cancel
    </Button>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] w-[min(94vw,56rem)] flex-col gap-0 overflow-hidden p-0">
        <header className="flex items-center gap-3 border-b border-border px-6 py-4">
          <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
            <Sparkles className="size-5" />
          </span>
          <DialogTitle className="flex-1">Create Mission</DialogTitle>
          <DialogClose render={<Button variant="ghost" size="icon" type="button" aria-label="Close" />}>
            <X />
          </DialogClose>
        </header>

        {loading ? (
          <p className="m-0 px-6 py-5 text-sm text-muted-foreground">Loading agents…</p>
        ) : agents.length === 0 ? (
          <p className="m-0 px-6 py-5 text-sm text-muted-foreground">
            {hasRunningAgents ? "No active agent supports Missions." : "No active agents. Activate an agent first."}
          </p>
        ) : (
          <>
            <Steps current={shownStep} />
            {shownStep === 1 ? (
              <>
                <div className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto px-6 py-5">
                  {agentId ? (
                    <div className="grid gap-4 sm:grid-cols-2 sm:items-start sm:gap-2">
                      <div className="grid content-start gap-3">
                        <h3 className="m-0">
                          <StepTitle number={1}>Agent</StepTitle>
                        </h3>
                        <Button
                          variant="card"
                          type="button"
                          data-testid="create-mission-chosen-agent"
                          title="Change agent"
                          onClick={() => setTemplateId("")}
                          className="relative size-44 justify-self-start p-0 sm:ml-9"
                        >
                          <AgentImage src={agentImages?.[agentId]} name={nameOf(agentId)} category={manifest?.category} className={CARD_IMAGE} />
                          <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-background via-background/85 to-transparent px-3 pt-8 pb-2 font-semibold text-foreground">
                              {nameOf(agentId)}
                            </span>
                        </Button>
                      </div>
                      <label className="grid min-w-0 content-start gap-3">
                        <StepTitle number={2}>Mission type</StepTitle>
                        <span className="grid sm:ml-9 sm:w-64">
                          {allTypesHidden ? (
                            <span className="text-sm text-muted-foreground">
                              Every Mission type of this agent is hidden. Unhide one in the agent&apos;s settings.
                            </span>
                          ) : (
                            <NativeSelect value={type} onChange={(e) => seedType(e.target.value)} className="h-11">
                              {missionTypes.map((t) => (
                                <option key={t.type} value={t.type}>
                                  {t.label}
                                </option>
                              ))}
                            </NativeSelect>
                          )}
                        </span>
                      </label>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="grid gap-0.5">
                          <h3 className="m-0">
                            <StepTitle number={1}>Choose an agent</StepTitle>
                          </h3>
                          <p className="m-0 text-sm text-muted-foreground sm:pl-9">Select an agent to see its mission types and recipes.</p>
                        </div>
                        <SearchField value={search} onChange={setSearch} label="Search agents" placeholder="Search agents…" className="sm:w-72" />
                      </div>
                      <RadioGroup
                        aria-label="Agent"
                        value=""
                        onValueChange={(next) => setTemplateId(next as string)}
                        className="grid-cols-2 sm:grid-cols-[repeat(auto-fill,11rem)] sm:pl-9"
                      >
                        {shownAgents.map((a) => {
                          const agent = manifests.find((m) => m.id === a.templateId);
                          return (
                            <RadioCard
                              key={a.templateId}
                              value={a.templateId}
                              data-testid={`agent-card-${a.templateId}`}
                              className="aspect-square overflow-hidden"
                            >
                              <AgentImage
                                src={agentImages?.[a.templateId]}
                                name={nameOf(a.templateId)}
                                category={agent?.category}
                                className={CARD_IMAGE}
                              />
                              <span className="absolute inset-x-0 bottom-0 grid max-h-full overflow-y-auto bg-gradient-to-t from-background via-background/85 to-transparent px-3 pt-8 pb-2 group-hover/radio-card:via-background/95 group-hover/radio-card:to-background/80">
                                <span className="truncate font-semibold text-foreground group-hover/radio-card:whitespace-normal group-focus-visible/radio-card:whitespace-normal">
                                  {nameOf(a.templateId)}
                                </span>
                                <span className="truncate text-xs text-muted-foreground group-hover/radio-card:whitespace-normal group-focus-visible/radio-card:whitespace-normal">
                                  {agentShortDescription(a.templateId) ?? agent?.description}
                                </span>
                              </span>
                            </RadioCard>
                          );
                        })}
                      </RadioGroup>
                      {shownAgents.length === 0 ? <p className="m-0 text-sm text-muted-foreground">No agent matches.</p> : null}
                    </>
                  )}

                  {agentId ? (
                    <>
                      {templateOutdated ? <OutdatedTemplateNotice names={[manifest?.name ?? agentId]} /> : null}
                      {isCreative ? (
                        <RecipeCards
                          instanceId={instanceId}
                          recipes={offeredRecipes}
                          unavailable={unavailableRecipes}
                          value={chosenRecipeId}
                          onChange={setRecipeId}
                          title={<StepTitle number={3}>Production recipe</StepTitle>}
                        />
                      ) : null}
                    </>
                  ) : null}
                </div>
                <footer className="flex justify-between gap-3 border-t border-border px-6 py-4">
                  {cancel}
                  <Button size="lg" type="button" data-testid="create-mission-continue" disabled={!canContinue} onClick={() => setStep(2)}>
                    Continue
                    <ArrowRight />
                  </Button>
                </footer>
              </>
            ) : (
              <form onSubmit={(e) => { void handleSubmit(e); }} className="flex min-h-0 flex-1 flex-col">
                <div className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto px-6 py-5">
                  <div data-testid="create-mission-summary" className="flex flex-wrap items-center gap-3 rounded-xl border border-border p-3">
                    <AgentImage src={agentImages?.[agentId]} name={nameOf(agentId)} category={manifest?.category} className="size-10 rounded-lg text-sm sm:size-10 sm:rounded-lg sm:text-sm" />
                    <span className="font-semibold text-foreground">{nameOf(agentId)}</span>
                    <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
                    <span className="text-foreground">{typeLabel}</span>
                    {recipe ? (
                      <>
                        <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
                        <RecipeCover recipeId={recipe._id} imageUrl={recipe.imageUrl} className="size-10 shrink-0 rounded-lg" />
                        <span className="font-semibold text-foreground">{recipe.name}</span>
                      </>
                    ) : null}
                    <Button variant="outline" type="button" className="ml-auto" onClick={() => setStep(1)}>
                      <Pencil />
                      Edit
                    </Button>
                  </div>

                  <div className={cn("grid gap-6", hasPublishing && "md:grid-cols-2 md:gap-0 md:divide-x md:divide-border")}>
                    <section aria-label="Mission brief" className={cn("grid content-start gap-4", hasPublishing && "md:pr-6")}>
                      <h3 className="m-0 flex items-center gap-2 text-lg font-semibold text-foreground">
                        <Pencil aria-hidden="true" className="size-5" />
                        Mission brief
                      </h3>
                      <label className="grid gap-1.5">
                        <span className="text-sm font-semibold text-muted-foreground">Name (optional)</span>
                        <Input name="name" value={name} placeholder="Mission name" onChange={(e) => setName(e.target.value)} />
                      </label>
                      <MissionPayloadEditor
                        className="gap-4"
                        fields={missionTypes.find((t) => t.type === missionType)?.fields}
                        reservedKeys={publishDecl ? PUBLISH_PICKER_KEYS : undefined}
                        payloadText={payloadText}
                        onChange={setPayloadText}
                        rawMode={rawPayloadMode}
                        onRawModeChange={setRawPayloadMode}
                      >
                        <MissionBriefField value={brief} onChange={setBrief} />
                      </MissionPayloadEditor>
                    </section>
                    {hasPublishing ? (
                      <div className="md:pl-6">
                        <MissionPublishingPanel
                          instanceId={instanceId}
                          publish={publishDecl}
                          payloadText={payloadText}
                          onPayloadChange={setPayloadText}
                          autoPublish={autoPublishAllowed ? { checked: autoPublish, onChange: setAutoPublish } : undefined}
                          scheduling={scheduling}
                          onSchedulingChange={setScheduling}
                          onDateError={setError}
                        />
                      </div>
                    ) : null}
                  </div>

                  {error ? (
                    <p role="alert" className="m-0 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
                      {error}
                    </p>
                  ) : null}
                </div>
                <footer className="flex flex-wrap justify-between gap-3 border-t border-border px-6 py-4">
                  <Button variant="outline" size="lg" type="button" onClick={() => setStep(1)}>
                    <ArrowLeft />
                    Back
                  </Button>
                  <div className="flex gap-3">
                    {cancel}
                    <Button size="lg" type="submit" loading={submitting}>
                      <Sparkles />
                      {submitting ? "Creating…" : "Create Mission"}
                    </Button>
                  </div>
                </footer>
              </form>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The numbered title of one choice of the first step. */
function StepTitle({ number, children }: { number: number; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-2 text-base font-semibold text-foreground">
      <span aria-hidden="true" className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm text-primary">
        {number}
      </span>
      {children}
    </span>
  );
}

/** Where the user is in the two steps. */
function Steps({ current }: { current: 1 | 2 }) {
  return (
    <ol className="m-0 flex list-none items-center justify-center gap-4 border-b border-border px-6 py-3">
      {(["Agent & recipe", "Brief & publishing"] as const).map((label, index) => {
        const number = index + 1;
        const reached = number <= current;
        return (
          <li key={label} aria-current={number === current ? "step" : undefined} className="flex items-center gap-3">
            {index > 0 ? <span aria-hidden="true" className="mr-1 h-px w-12 bg-border" /> : null}
            <span
              aria-hidden="true"
              className={cn(
                "inline-flex size-8 items-center justify-center rounded-full border text-sm font-semibold",
                reached ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground",
              )}
            >
              {number < current ? <Check className="size-4" /> : number}
            </span>
            <span className={cn("text-sm font-semibold", number === current ? "text-foreground" : "text-muted-foreground")}>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}
