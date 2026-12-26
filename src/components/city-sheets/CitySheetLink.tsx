// Lien « Fiche GlobeLink » d'une ville : n'apparaît que si une fiche est
// publiée (Explorer, carnet, Recherche GlobeLink).
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { BookOpen } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import {
  CITY_SHEET_LABEL,
  citySheetSlugFor,
  loadCitySheet,
  type CitySheetRpcClient,
} from "@/lib/city-sheets/city-sheet";

export function CitySheetLink({
  city,
  slug,
  className,
}: {
  city: string | null | undefined;
  /** Slug déjà connu (réponse de la Recherche GlobeLink) : pas de requête. */
  slug?: string | null;
  className?: string;
}) {
  const name = String(city ?? "").trim();
  const key = slug || citySheetSlugFor(name);
  const { data: sheet } = useQuery({
    queryKey: ["city-sheet", key, "fr"],
    enabled: !slug && key.length >= 2,
    queryFn: () => loadCitySheet(supabase as unknown as CitySheetRpcClient, key, "fr"),
    staleTime: 10 * 60_000,
  });
  const target = slug || sheet?.slug;
  if (!target) return null;
  return (
    <Link
      to="/villes/$slug"
      params={{ slug: target }}
      className={
        className ??
        "inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-primary/25 bg-primary/5 px-3 text-xs font-semibold text-primary transition hover:bg-primary/10"
      }
    >
      <BookOpen className="h-3.5 w-3.5" /> {CITY_SHEET_LABEL} · {sheet?.city ?? name}
    </Link>
  );
}
