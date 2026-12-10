import { cn } from "@/lib/utils";

export type IconTone = "violet" | "cyan" | "green" | "orange" | "blue" | "pink";
export type IconComponent = React.ComponentType<{ className?: string }>;

const TONES: Record<IconTone, string> = {
  violet: "bg-brand-violet/15 text-brand-violet",
  cyan: "bg-brand-cyan/15 text-brand-cyan",
  green: "bg-brand-lime/15 text-brand-lime",
  orange: "bg-tone-orange/15 text-tone-orange",
  blue: "bg-tone-blue/15 text-tone-blue",
  pink: "bg-destructive/15 text-destructive",
};

/** A small icon on a soft tinted square, to tell sections and facts apart at a glance. */
export function IconChip({ icon: Icon, tone, size = "md" }: { icon: IconComponent; tone: IconTone; size?: "sm" | "md" }) {
  return (
    <span aria-hidden="true" className={cn("inline-flex shrink-0 items-center justify-center rounded-lg", size === "sm" ? "size-6 [&_svg]:size-3.5" : "size-7 [&_svg]:size-4", TONES[tone])}>
      <Icon />
    </span>
  );
}
