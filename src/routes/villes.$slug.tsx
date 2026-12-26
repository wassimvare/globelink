import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Search } from "lucide-react";
import { z } from "zod";
import { AppHeader } from "@/components/AppHeader";
import { CitySheetView } from "@/components/city-sheets/CitySheetView";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { loadCitySheet, type CitySheetRpcClient } from "@/lib/city-sheets/city-sheet";

const search = z.object({ lang: z.enum(["fr", "en"]).optional() });

function cityName(slug: string) {
  return slug
    .replace(/-/g, " ")
    .replace(/(^|\s)(\p{L})/gu, (_, space: string, letter: string) => space + letter.toUpperCase());
}

export const Route = createFileRoute("/villes/$slug")({
  validateSearch: (s) => search.parse(s),
  head: ({ params }) => ({
    meta: [
      { title: `${cityName(params.slug)} — Fiche GlobeLink` },
      {
        name: "description",
        content: `Fiche GlobeLink de ${cityName(params.slug)} : présentation, incontournables, se déplacer, manger, dormir et infos pratiques, à partir de sources ouvertes (Wikivoyage, Wikidata, OpenStreetMap).`,
      },
    ],
  }),
  component: CitySheetPage,
});

function CitySheetPage() {
  const { slug } = Route.useParams();
  const { lang } = Route.useSearch();
  const { data: sheet, isLoading } = useQuery({
    queryKey: ["city-sheet", slug, lang ?? "fr"],
    queryFn: () => loadCitySheet(supabase as unknown as CitySheetRpcClient, slug, lang ?? "fr"),
    staleTime: 10 * 60_000,
  });

  return (
    <div className="min-h-screen bg-background pb-24">
      <AppHeader />
      <main className="mx-auto max-w-3xl px-4 py-6 sm:py-9">
        <Link
          to="/ai-trip"
          className="mb-4 inline-flex min-h-10 items-center gap-2 rounded-xl px-2 text-sm font-semibold text-muted-foreground transition hover:bg-secondary hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" /> Recherche GlobeLink
        </Link>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Chargement de la fiche…</p>
        ) : sheet ? (
          <CitySheetView sheet={sheet} />
        ) : (
          <section className="surface-card rounded-2xl p-6 text-center">
            <h1 className="font-display text-2xl font-bold">{cityName(slug)}</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Il n'y a pas encore de Fiche GlobeLink pour cette ville. Les fiches sont préparées
              chaque nuit à partir des sources ouvertes déjà collectées ; tu peux en attendant
              chercher dans le catalogue.
            </p>
            <Button asChild className="mt-4 rounded-xl">
              <Link to="/ai-trip" search={{ prompt: `que faire à ${cityName(slug)}` }}>
                <Search className="mr-1 h-4 w-4" /> Chercher dans le catalogue
              </Link>
            </Button>
          </section>
        )}
      </main>
    </div>
  );
}
