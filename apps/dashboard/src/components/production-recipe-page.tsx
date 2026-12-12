"use client";

import { use, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { ArrowLeft, BadgeCheck, Braces, Check, ChevronDown, CircleAlert, CircleCheck, Copy, Ellipsis, FileText, History, Layers, Pencil, Play, ShieldCheck, Trash2, Type, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { NativeSelect } from "@/components/ui/native-select";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { RecipeCover, RecipeOriginBadge } from "@/src/components/recipe-list";
import { AgentImage } from "@/src/components/agent-image";
import { TechnicalRecipeViewer } from "@/src/components/technical-recipe-viewer";
import type { JsonSchema } from "@/src/components/schema-value";
import { IconChip, type IconTone } from "@/src/components/icon-chip";
import { ProductionRecipeFormDialog } from "@/src/components/production-recipe-form-dialog";
import { RecipeDetailsDialog } from "@/src/components/recipe-details-dialog";
import { IssueList, TechnicalRecipeEditorDialog, type Issue } from "@/src/components/recipe-technical-editor";
import { isReadOnlyRecipe, type RecipeOrigin } from "@/src/lib/recipe-origin";
import { GenerateRecipeButton } from "@/src/components/recipe-generation";
import { extractConvexErrorMessage } from "@/src/lib/convex-error";
import { recipeDeletionMessage, recipeTargetLabel, type RecipeTarget, type RecipeVersionContent } from "@/src/lib/production-recipe-form";

// One Production Recipe (issue #143, ADR-088): its content, version history, edit
// (saves a new version), delete, and the Mission type it is written for.

type Validation = { status: "accepted" | "rejected" | "stale"; fingerprint?: string; validatedAt: number; issues?: Issue[] };
type Version = RecipeVersionContent & {
  version: number;
  createdAt: number;
  /** Native arguments of the production tool. */
  technicalRecipe?: Record<string, unknown>;
  /** The latest local validation, when available. */
  validation?: Validation | null;
  usable?: boolean;
};
type RecipeDetail = {
  _id: string;
  templateId: string;
  missionType: string;
  name: string;
  description: string;
  latest: Version | null;
  /** Its Mission type is produced through an MCP: a version needs an accepted validation to be usable. */
  production?: boolean;
  /** Bundled Recipes are read-only. */
  origin?: RecipeOrigin;
  /** The Bundled Recipe's Presentation image (ADR-096). */
  imageUrl?: string;
};

type Props = { params: Promise<{ projectId: string; recipeId: string }> };

export function ProductionRecipePage({ params }: Props) {
  const { projectId, recipeId } = use(params);
  return <ProductionRecipeContent instanceId={decodeURIComponent(projectId)} recipeId={decodeURIComponent(recipeId)} />;
}

export function ProductionRecipeContent({ instanceId, recipeId }: { instanceId: string; recipeId: string }) {
  const id = recipeId as Id<"productionRecipes">;
  const recipe = useQuery(api.production_recipes.get, { instanceId, recipeId: id }) as RecipeDetail | null | undefined;
  const versions = useQuery(api.production_recipes.listVersions, { instanceId, recipeId: id }) as Version[] | undefined;
  const targets = useQuery(api.production_recipes.listTargets, { instanceId }) as RecipeTarget[] | undefined;
  const agentImages = useQuery(api.template_images.agentImages, { projectId: instanceId }) as Record<string, string> | undefined;
  const toolSchema = useQuery(
    api.mcp_tool_schemas.effectiveInputSchema,
    recipe?.production ? { instanceId, templateId: recipe.templateId, missionType: recipe.missionType } : "skip",
  ) as { schemaJson: string } | null | undefined;
  const saveVersion = useMutation(api.production_recipes.saveVersion);
  const setTarget = useMutation(api.production_recipes.setTarget);
  const removeRecipe = useMutation(api.production_recipes.remove);
  const duplicateRecipe = useMutation(api.production_recipes.duplicate);
  const revalidate = useAction(api.recipe_validation_node.revalidate);
  const convex = useConvex();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [validating, setValidating] = useState(false);
  const [validationNote, setValidationNote] = useState<string | null>(null);

  if (recipe === undefined) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (recipe === null) {
    return (
      <div className="grid gap-4">
        <p className="text-sm text-muted-foreground">Production Recipe not found.</p>
      </div>
    );
  }
  const shown = (selected !== null ? versions?.find((v) => v.version === selected) : undefined) ?? recipe.latest;
  // The recipe's own type stays listed even when no installed Template offers it any more.
  const offered = targets ?? [];
  const compatible = offered.some((t) => t.templateId === recipe.templateId && t.missionType === recipe.missionType);
  const options = compatible
    ? offered
    : [...offered, { templateId: recipe.templateId, templateName: recipe.templateId, missionType: recipe.missionType, label: recipe.missionType }];
  const viewingOld = shown !== null && recipe.latest !== null && shown.version !== recipe.latest.version;

  const bundled = isReadOnlyRecipe(recipe.origin);

  async function handleRevalidate(version: number) {
    setError(null);
    setValidationNote(null);
    setValidating(true);
    try {
      const result = await revalidate({ instanceId, recipeId: id, version });
      if (!result.ok && result.kind === "unavailable") setValidationNote(result.message);
      else if (!result.ok && result.kind === "error") setError(result.message);
    } catch (e) {
      setError(extractConvexErrorMessage(e, "Could not validate the recipe."));
    } finally {
      setValidating(false);
    }
  }

  async function handleDuplicate() {
    setError(null);
    try {
      const copy = await duplicateRecipe({ instanceId, recipeId: id });
      router.push(`/projects/${encodeURIComponent(instanceId)}/recipes/${encodeURIComponent(copy.recipeId)}`);
    } catch (e) {
      setError(extractConvexErrorMessage(e, "Could not duplicate the recipe."));
    }
  }

  async function handleDelete() {
    setError(null);
    try {
      const impact = await convex.query(api.production_recipes.deletionImpact, { instanceId, recipeId: id });
      if (!window.confirm(recipeDeletionMessage(impact ?? { draftContents: 0, unstartedContents: 0 }, { bundled }))) return;
      await removeRecipe({ instanceId, recipeId: id });
      router.replace(`/projects/${encodeURIComponent(instanceId)}/recipes`);
    } catch (e) {
      setError(extractConvexErrorMessage(e, "Could not delete the recipe."));
    }
  }

  const currentTarget = options.find((t) => t.templateId === recipe.templateId && t.missionType === recipe.missionType);

  return (
    <div className="grid gap-8">
      <div className="grid gap-6">
        <Link
          href={`/projects/${encodeURIComponent(instanceId)}/recipes`}
          className="flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
          Recipes
        </Link>
        <header className="flex flex-wrap items-center gap-x-6 gap-y-4">
          <RecipeCover recipeId={recipe._id} imageUrl={recipe.imageUrl} className="size-28 shrink-0 rounded-2xl" />
          <div className="grid min-w-0 gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="m-0 text-3xl font-semibold tracking-tight text-foreground">{recipe.name}</h1>
              <RecipeOriginBadge recipe={recipe} />
              {targets !== undefined && !compatible ? <Badge variant="outline">No compatible Agent</Badge> : null}
            </div>
            {recipe.description ? <p className="m-0 text-base text-muted-foreground">{recipe.description}</p> : null}
            <RecipeMeta recipe={recipe} shown={shown} />
          </div>
          {currentTarget ? <ProductionTarget target={currentTarget} agentImage={agentImages?.[recipe.templateId]} /> : null}
          <div className="ml-auto flex flex-wrap items-center gap-2 self-start">
            {recipe.latest ? (
              // ADR-104: a Bundled or a Custom Recipe is adapted into a new, independent Custom Recipe.
              <GenerateRecipeButton instanceId={instanceId} label="Adapt with AI" variant="outline" startingRecipe={{ id: recipe._id, name: recipe.name }} />
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="outline" size="icon" aria-label="More actions" />}>
                <Ellipsis />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => void handleDuplicate()}>
                  <Copy />
                  Duplicate
                </DropdownMenuItem>
                {!bundled ? (
                  <DropdownMenuItem onClick={() => setRenaming(true)}>
                    <Type />
                    Rename
                  </DropdownMenuItem>
                ) : null}
                {recipe.latest && !bundled ? (
                  <DropdownMenuItem onClick={() => setEditing(true)}>
                    <Pencil />
                    {recipe.production && !recipe.latest.technicalRecipe ? "Complete the technical part" : "Edit"}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem className="text-status-error" onClick={() => void handleDelete()}>
                  <Trash2 />
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
        {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
        {viewingOld && shown ? (
          <p role="note" className="m-0 text-sm text-muted-foreground">
            Viewing version {shown.version}, not the latest.{" "}
            <Button type="button" variant="link" className="h-auto p-0" onClick={() => setSelected(null)}>
              Back to latest
            </Button>
          </p>
        ) : null}
      </div>

      {shown ? (
        <section aria-label="Recipe content" className="grid gap-3">
          <h2 className="m-0 text-lg font-semibold text-foreground">Production guidance</h2>
          <GuidanceCard version={shown} />
        </section>
      ) : null}

      {shown && recipe.production ? (
        <TechnicalRecipeCard version={shown} schema={parseSchema(toolSchema?.schemaJson)} validating={validating} note={validationNote} onValidate={() => handleRevalidate(shown.version)} />
      ) : null}

      <section aria-label="Configuration" className="grid gap-3">
        <h2 className="m-0 text-lg font-semibold text-foreground">Configuration</h2>
        {bundled ? null : (
          <Card className="grid gap-3 px-6 py-5">
            <SubsectionTitle icon={Play} tone="green" title="Mission type" />
            <NativeSelect
              aria-label="Mission type"
              value={String(options.findIndex((t) => t.templateId === recipe.templateId && t.missionType === recipe.missionType))}
              onChange={async (e) => {
                const target = options[Number(e.target.value)];
                if (!target) return;
                setError(null);
                try {
                  await setTarget({ instanceId, recipeId: id, templateId: target.templateId, missionType: target.missionType });
                } catch (err) {
                  setError(extractConvexErrorMessage(err, "Could not change the Mission type."));
                }
              }}
            >
              {options.map((t, i) => (
                <option key={`${t.templateId}:${t.missionType}`} value={String(i)}>
                  {recipeTargetLabel(t)}
                </option>
              ))}
            </NativeSelect>
          </Card>
        )}
        <Disclosure
          ariaLabel="Version history"
          icon={History}
          tone="blue"
          title="Version history"
          subtitle={`${versions?.length ?? 0} ${versions?.length === 1 ? "version" : "versions"}`}
        >
          <ul className="m-0 grid list-none gap-2 p-0">
            {(versions ?? []).map((v) => (
              <li key={v.version}>
                <button
                  type="button"
                  aria-label={`Version ${v.version}`}
                  aria-current={shown?.version === v.version ? "true" : undefined}
                  onClick={() => setSelected(v.version)}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-xl border border-border px-3 py-2 text-left text-sm transition-colors hover:bg-surface-raised",
                    shown?.version === v.version && "bg-surface-raised",
                  )}
                >
                  <span className="rounded-full bg-primary/15 px-2.5 py-0.5 text-xs font-semibold text-primary tabular-nums">{`v${v.version}`}</span>
                  <span className="text-muted-foreground tabular-nums">{new Date(v.createdAt).toISOString().slice(0, 10)}</span>
                </button>
              </li>
            ))}
          </ul>
        </Disclosure>
      </section>

      {bundled ? null : (
        <RecipeDetailsDialog
          instanceId={instanceId}
          recipeId={recipeId}
          initial={{ name: recipe.name, description: recipe.description }}
          open={renaming}
          onOpenChange={setRenaming}
        />
      )}

      {recipe.production ? (
        <TechnicalRecipeEditorDialog
          instanceId={instanceId}
          recipeId={recipeId}
          templateId={recipe.templateId}
          missionType={recipe.missionType}
          initial={recipe.latest ?? undefined}
          open={editing}
          onOpenChange={setEditing}
          onSaved={() => setSelected(null)}
        />
      ) : (
      <ProductionRecipeFormDialog
        mode="edit"
        open={editing}
        onOpenChange={setEditing}
        initial={recipe.latest ?? undefined}
        onSubmit={async ({ prompt, instructions, constraints }) => {
          await saveVersion({ instanceId, recipeId: id, ...(prompt ? { prompt } : {}), instructions, constraints });
          setSelected(null);
        }}
      />
      )}
    </div>
  );
}

function SubsectionTitle({ icon, tone, title }: { icon: LucideIcon; tone: IconTone; title: string }) {
  return (
    <div className="flex items-center gap-3">
      <IconChip icon={icon} tone={tone} />
      <h3 className="m-0 text-base font-semibold text-foreground">{title}</h3>
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={`Copy ${label}`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void navigator.clipboard?.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? <Check /> : <Copy />}
    </Button>
  );
}

const VALIDATION_LABEL = { accepted: "Validated", rejected: "Failed schema validation", stale: "Tool schema changed" } as const;

function validationLabel(validation: Validation | null): string {
  if (!validation) return "Not validated yet";
  if (validation.status === "rejected" && validation.fingerprint === undefined) return "Validation rejected";
  return VALIDATION_LABEL[validation.status];
}

/** Status line under the title: validation and shown version. */
function RecipeMeta({ recipe, shown }: { recipe: RecipeDetail; shown: Version | null }) {
  const validation = shown?.validation ?? null;
  const accepted = validation?.status === "accepted";
  const items: ReactNode[] = [];
  if (recipe.production && shown) {
    items.push(
      <span key="validation" className={cn("inline-flex items-center gap-1.5", accepted ? "text-status-success" : "text-status-warning")}>
        {accepted ? <CircleCheck aria-hidden="true" className="size-4" /> : <CircleAlert aria-hidden="true" className="size-4" />}
        {validationLabel(validation)}
      </span>,
    );
  }
  if (shown) items.push(<span key="version">Version {shown.version}</span>);
  if (items.length === 0) return null;
  return (
    <p className="m-0 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
      {items.map((item, i) => (
        <span key={i} className="inline-flex items-center gap-2">
          {i > 0 ? <span aria-hidden="true">·</span> : null}
          {item}
        </span>
      ))}
    </p>
  );
}

/** Who produces with this recipe: the Agent, then the Mission type it runs. */
function ProductionTarget({ target, agentImage }: { target: RecipeTarget; agentImage?: string }) {
  return (
    <div aria-label="Production target" role="group" className="flex min-w-0 items-center gap-4 self-stretch border-l border-border pl-6">
      <span className="relative size-16 shrink-0">
        <AgentImage src={agentImage} name={target.templateName} className="absolute inset-0 size-full rounded-xl text-sm sm:size-full sm:rounded-xl sm:text-sm" />
      </span>
      <div className="grid min-w-0 gap-0.5">
        <span className="text-sm text-muted-foreground">Production agent</span>
        <span className="truncate text-lg font-semibold text-foreground">{target.templateName}</span>
        <span className="truncate text-sm text-muted-foreground">{target.label}</span>
      </div>
    </div>
  );
}

/** One block of the Production guidance card, with its copy button. */
function GuidanceBlock({ icon, tone, title, copyText, children }: { icon: LucideIcon; tone: IconTone; title: string; copyText: string; children: ReactNode }) {
  return (
    <div aria-label={title} role="group" className="grid gap-3 px-6 py-5">
      <div className="flex items-center justify-between gap-3">
        <SubsectionTitle icon={icon} tone={tone} title={title} />
        <CopyButton text={copyText} label={title.toLowerCase()} />
      </div>
      {children}
    </div>
  );
}

/** Long texts (the prompt) are folded to a few lines and can be unfolded. */
function FoldedText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 480;
  return (
    <div className="grid gap-2">
      <p className={cn("m-0 whitespace-pre-wrap text-sm leading-7 text-muted-foreground", long && !open && "line-clamp-6")}>{text}</p>
      {long ? (
        <Button type="button" variant="link" className="h-auto w-fit p-0" onClick={() => setOpen((v) => !v)}>
          {open ? "Show less" : "Show more"}
        </Button>
      ) : null}
    </div>
  );
}

function GuidanceCard({ version }: { version: Version }) {
  return (
    <Card className="gap-0 divide-y divide-border p-0">
      {version.prompt ? (
        <GuidanceBlock icon={Layers} tone="violet" title="Prompt" copyText={version.prompt}>
          <FoldedText text={version.prompt} />
        </GuidanceBlock>
      ) : null}
      <GuidanceBlock icon={FileText} tone="cyan" title="Instructions" copyText={version.instructions}>
        <FoldedText text={version.instructions} />
      </GuidanceBlock>
      {version.constraints.length > 0 ? (
        <GuidanceBlock icon={ShieldCheck} tone="orange" title="Constraints" copyText={version.constraints.join("\n")}>
          <ul className="m-0 grid list-disc gap-1 pl-5 text-sm leading-7 text-muted-foreground marker:text-primary">
            {version.constraints.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </GuidanceBlock>
      ) : null}
    </Card>
  );
}

/** A folded card of the Configuration section. */
function Disclosure({
  ariaLabel,
  icon,
  tone,
  title,
  subtitle,
  action,
  children,
}: {
  ariaLabel: string;
  icon: LucideIcon;
  tone: IconTone;
  title: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card aria-label={ariaLabel} className="p-0">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center gap-4 px-6 py-5 [&::-webkit-details-marker]:hidden">
          <IconChip icon={icon} tone={tone} />
          <span className="grid min-w-0 flex-1">
            <span className="text-base font-semibold text-foreground">{title}</span>
            {subtitle ? <span className="text-sm text-muted-foreground">{subtitle}</span> : null}
          </span>
          {action}
          <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
        </summary>
        <div className="grid gap-3 border-t border-border px-6 py-5">{children}</div>
      </details>
    </Card>
  );
}

/** The cached Effective Tool Schema, for labels; an unreadable one is ignored. */
function parseSchema(json: string | undefined): JsonSchema | null {
  if (!json) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as JsonSchema) : null;
  } catch {
    return null;
  }
}

/** The schema version a Technical Recipe declares, at its root or in its first nested object. */
function schemaVersionOf(technical: Record<string, unknown>): unknown {
  if (technical.schemaVersion !== undefined) return technical.schemaVersion;
  for (const value of Object.values(technical)) {
    if (value && typeof value === "object" && "schemaVersion" in value) return (value as { schemaVersion: unknown }).schemaVersion;
  }
  return undefined;
}

function TechnicalRecipeCard({
  version,
  schema,
  validating,
  note,
  onValidate,
}: {
  version: Version;
  schema: JsonSchema | null;
  validating: boolean;
  note: string | null;
  onValidate: () => void;
}) {
  const technical = version.technicalRecipe;
  const validation = version.validation ?? null;
  if (!technical) {
    return (
      <Card aria-label="Technical Recipe" className="grid gap-3 px-6 py-5">
        <SubsectionTitle icon={Braces} tone="violet" title="Technical Recipe" />
        <p className="m-0 text-sm text-muted-foreground">This version has no Technical Recipe. Complete the technical part to save a usable version.</p>
      </Card>
    );
  }
  const schemaVersion = schemaVersionOf(technical);
  return (
    <Card aria-label="Technical Recipe" className="grid gap-4 px-6 py-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <IconChip icon={Braces} tone="violet" />
          <div className="grid">
            <h3 className="m-0 text-base font-semibold text-foreground">Technical Recipe</h3>
            <span className="text-sm text-muted-foreground">{schemaVersion !== undefined ? `JSON configuration · Schema v${String(schemaVersion)}` : "JSON configuration"}</span>
          </div>
        </div>
        <div aria-label="Validation" role="group" className="flex flex-wrap items-center gap-3">
          <p className="m-0 text-xs text-muted-foreground">
            {validationLabel(validation)}
            {validation?.fingerprint !== undefined ? ` (tool schema ${validation.fingerprint.slice(0, 15)})` : null}
            {validation?.status === "accepted" ? "" : ": this version cannot be used for a production Mission, Schedule or Planned Content."}
          </p>
          <Button type="button" variant="outline" size="sm" disabled={validating} onClick={onValidate}>
            <BadgeCheck className="size-4" />
            Validate again
          </Button>
        </div>
      </div>
      {validation?.issues ? <IssueList issues={validation.issues} /> : null}
      {note ? <p role="status" className="m-0 text-sm text-muted-foreground">{note}</p> : null}
      <TechnicalRecipeViewer technicalRecipe={technical} schema={schema} />
    </Card>
  );
}
