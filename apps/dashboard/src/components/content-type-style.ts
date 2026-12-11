import { FileText, Image as ImageIcon, LayoutGrid, Play, type LucideIcon } from "lucide-react";

// One icon and one colour per Content Type, the same wherever a Content Type is shown. A Content Type without its own
// style reads as a written document, in the neutral tone.

export type ContentTypeStyle = {
  icon: LucideIcon;
  /** User-facing name, capitalised. */
  label: string;
  /** Tinted background and coloured foreground: an icon tile, a calendar entry. */
  tile: string;
  /** The colour alone, for an icon or a label. */
  text: string;
  /** The outline of a selected entry, drawn inside it so no container clips it. */
  selected: string;
};

const STYLES: Record<string, Omit<ContentTypeStyle, "label">> = {
  article: { icon: FileText, tile: "bg-tone-blue/15 text-tone-blue", text: "text-tone-blue", selected: "aria-pressed:ring-tone-blue" },
  carousel: { icon: LayoutGrid, tile: "bg-brand-violet/15 text-brand-violet", text: "text-brand-violet", selected: "aria-pressed:ring-brand-violet" },
  image: { icon: ImageIcon, tile: "bg-brand-cyan/15 text-brand-cyan", text: "text-brand-cyan", selected: "aria-pressed:ring-brand-cyan" },
  video: { icon: Play, tile: "bg-destructive/15 text-destructive", text: "text-destructive", selected: "aria-pressed:ring-destructive" },
};

const OTHER: Omit<ContentTypeStyle, "label"> = { icon: FileText, tile: "bg-muted text-muted-foreground", text: "text-muted-foreground", selected: "aria-pressed:ring-muted-foreground" };

const labelOf = (contentType: string) => contentType.charAt(0).toUpperCase() + contentType.slice(1);

export const contentTypeStyle = (contentType: string): ContentTypeStyle => ({ ...(STYLES[contentType] ?? OTHER), label: labelOf(contentType) });
