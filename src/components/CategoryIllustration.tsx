import { BedDouble, Landmark, Ticket, UtensilsCrossed, type LucideIcon } from "lucide-react";

export type IllustrationKind = "activity" | "restaurant" | "hotel" | "deal";

const ILLUSTRATIONS: Record<IllustrationKind, { icon: LucideIcon; label: string }> = {
  activity: { icon: Landmark, label: "Activité" },
  restaurant: { icon: UtensilsCrossed, label: "Restaurant" },
  hotel: { icon: BedDouble, label: "Hébergement" },
  deal: { icon: Ticket, label: "Offre" },
};

export function categoryIllustrationLabel(kind: string) {
  return (ILLUSTRATIONS[kind as IllustrationKind] ?? ILLUSTRATIONS.activity).label;
}

/**
 * Illustration neutre affichée quand aucune photo libre (Wikimedia Commons)
 * n'est disponible. Ce n'est jamais présenté comme une photo du lieu.
 */
export function CategoryIllustration({
  kind,
  title,
  className = "h-full w-full",
}: {
  kind: string;
  title: string;
  className?: string;
}) {
  const entry = ILLUSTRATIONS[kind as IllustrationKind] ?? ILLUSTRATIONS.activity;
  const Icon = entry.icon;
  return (
    <div
      className={`${className} flex flex-col items-center justify-center gap-3 bg-gradient-to-br from-secondary via-background to-secondary px-5 text-center`}
      role="img"
      aria-label={`Illustration de catégorie ${entry.label.toLowerCase()} pour ${title}`}
    >
      <div className="grid h-20 w-20 place-items-center rounded-2xl border border-primary/25 bg-primary/10 shadow-sm">
        <Icon className="h-9 w-9 text-primary" aria-hidden="true" />
      </div>
      <span className="text-xs font-semibold text-foreground/80">{title}</span>
      <span className="text-[10px] text-muted-foreground">
        {entry.label} · illustration, aucune photo libre disponible
      </span>
    </div>
  );
}
