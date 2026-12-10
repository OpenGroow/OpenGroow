import { Clock, RefreshCw, Scissors, Type, User, Video } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { capitalize } from "@/lib/utils";
import { IconChip, type IconComponent, type IconTone } from "@/src/components/icon-chip";
import { SchemaFields, type JsonSchema } from "@/src/components/schema-value";

/** Keys this panel lays out itself; any other key falls back to the generic schema fields. */
const KNOWN_KEYS = ["duration", "mediaStructure", "mediaType", "facecam", "hasTextOverlay", "textStrategy", "format", "visualStyle"];

/** The Creative features of a Source analysis: key facts as tiles, then format, text position and visual style. */
export function CreativeFeaturesPanel({ value, schema }: { value: Record<string, unknown>; schema?: JsonSchema | null }) {
  const textStrategy = isRecord(value.textStrategy) ? value.textStrategy : {};
  const structure = text(value.mediaStructure);
  const cuts = structure ? parseCuts(structure) : undefined;
  const rawStructure = cuts ? undefined : structure;
  const format = text(value.format);
  const mediaType = text(value.mediaType);
  const persistence = text(textStrategy.persistence);
  const position = text(textStrategy.position);
  const visualStyle = Array.isArray(value.visualStyle) ? value.visualStyle.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
  const rest = Object.fromEntries(Object.entries(value).filter(([key]) => !KNOWN_KEYS.includes(key)));

  const candidates: (Tile | null)[] = [
    typeof value.duration === "number" ? { icon: Clock, tone: "blue", label: "Duration", value: formatDuration(value.duration) } : null,
    cuts ? { icon: Scissors, tone: "orange", label: "Cuts", value: cuts.count, detail: cuts.detail } : null,
    mediaType ? { icon: Video, tone: "violet", label: "Media type", value: capitalize(mediaType) } : null,
    typeof value.facecam === "boolean" ? { icon: User, tone: "cyan", label: "Facecam", value: value.facecam ? "Yes" : "No" } : null,
    typeof value.hasTextOverlay === "boolean" ? { icon: Type, tone: "green", label: "Text overlay", value: value.hasTextOverlay ? "Yes" : "No" } : null,
    persistence ? { icon: RefreshCw, tone: "pink", label: "Text persistence", value: capitalize(persistence) } : null,
  ];
  const tiles = candidates.filter((tile) => tile !== null);

  return (
    <div className="grid gap-4" data-testid="creative-features">
      {tiles.length > 0 ? (
        <dl className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {tiles.map(({ icon, tone, label, value: tileValue, detail }) => (
            <div key={label} className="grid content-start gap-2 rounded-xl border border-border/60 bg-muted/40 p-3 transition-colors hover:bg-muted/60">
              <dt className="flex items-center gap-2 text-xs text-muted-foreground"><IconChip icon={icon} tone={tone} size="sm" />{label}</dt>
              <dd className="m-0 grid gap-0.5">
                <span className="text-base font-semibold text-foreground">{tileValue}</span>
                {detail ? <span className="text-xs text-muted-foreground">{detail}</span> : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      {format || rawStructure ? (
        <dl className="m-0 grid gap-3 border-t border-border pt-4">
          {format ? <Fact label="Format" value={capitalize(format)} /> : null}
          {rawStructure ? <Fact label="Media structure" value={capitalize(rawStructure)} /> : null}
        </dl>
      ) : null}

      {position || visualStyle.length > 0 ? (
        <div className="grid gap-4 border-t border-border pt-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center sm:gap-8">
          {position ? (
            <dl className="m-0"><Fact label="Text position" value={capitalize(position)} /></dl>
          ) : null}
          {visualStyle.length > 0 ? (
            <div className="grid gap-2">
              <h3 className="m-0 text-xs font-normal text-muted-foreground">Visual style</h3>
              <ul className="m-0 flex flex-wrap gap-1.5 p-0">
                {visualStyle.map((style, index) => <li key={`${style}-${index}`} className="list-none"><Badge variant="secondary">{capitalize(style)}</Badge></li>)}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      {Object.keys(rest).length > 0 ? <div className="border-t border-border pt-4"><SchemaFields value={rest} schema={schema} /></div> : null}
    </div>
  );
}

type Tile = { icon: IconComponent; tone: IconTone; label: string; value: string; detail?: string };

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid gap-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="m-0 text-sm font-semibold text-foreground">{value}</dd>
    </div>
  );
}

/** The cut count at the start of a media structure like "0 cuts, single continuous shot", and the words after it. */
function parseCuts(structure: string): { count: string; detail?: string } | undefined {
  const match = /^(\d+)\s*cuts?\b[\s,;:—–-]*(.*)$/i.exec(structure);
  if (!match) return undefined;
  const detail = match[2].trim();
  return { count: match[1], detail: detail ? capitalize(detail) : undefined };
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Number(seconds.toFixed(1))}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
