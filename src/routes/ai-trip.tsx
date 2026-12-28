import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import ReactMarkdown from "react-markdown";
import { z } from "zod";
import {
  ArrowLeft,
  ArrowRight,
  Compass,
  Crown,
  Lightbulb,
  Loader2,
  MapPin,
  Send,
  Search,
} from "lucide-react";
import { toast } from "sonner";
import { AppHeader } from "@/components/AppHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/lib/auth-context";
import { askGlobeLinkFree } from "@/lib/ai-free.functions";
import { SearchResultCards } from "@/components/search/SearchResultCards";
import { CityGuideCard } from "@/components/search/CityGuideCard";
import { CitySheetLink } from "@/components/city-sheets/CitySheetLink";
import type { CityGuide } from "@/lib/search/city-guide";
import type { GlobeLinkSearchResult } from "@/lib/search/catalog-search";

const search = z.object({
  destination: z.string().max(180).optional(),
  prompt: z.string().max(1_200).optional(),
});
// AI_CONTEXT_LAYER_V1_FREE

export const Route = createFileRoute("/ai-trip")({
  head: () => ({
    meta: [
      { title: "Recherche GlobeLink — gratuite" },
      {
        name: "description",
        content:
          "Cherche restaurants, hébergements, musées et balades dans le catalogue ouvert de GlobeLink, avec la source et la licence de chaque fiche.",
      },
    ],
  }),
  validateSearch: (s) => search.parse(s),
  component: FreeAiPage,
});

type ChatTurn = {
  id: string;
  role: "user" | "assistant";
  content: string;
  upgradeRecommended?: boolean;
  upgradePrompt?: string;
  results?: GlobeLinkSearchResult[];
  understood?: string[];
  cityGuide?: CityGuide | null;
  /** Fiche GlobeLink utilisée pour répondre (slug et ville seulement). */
  citySheet?: { slug: string; city: string } | null;
};

function getFreeAiErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/\b503\b|UNAVAILABLE|overload|rate.?limit/i.test(message)) {
    return "La recherche GlobeLink est temporairement très sollicitée. Réessaie dans quelques instants.";
  }
  return message || "La recherche GlobeLink n'a pas pu répondre.";
}

const SUGGESTIONS = [
  {
    label: "Manger sans se ruiner",
    text: "resto pas cher à Lisbonne",
    icon: MapPin,
  },
  {
    label: "Culture accessible",
    text: "musées accessibles en fauteuil roulant à Paris",
    icon: Lightbulb,
  },
  {
    label: "Nature en ville",
    text: "parcs et jardins à Lyon",
    icon: Compass,
  },
] as const;

function FreeAiPage() {
  const { destination, prompt } = Route.useSearch();
  const { user } = useAuth();
  const askFreeFn = useServerFn(askGlobeLinkFree);
  const [query, setQuery] = useState(
    prompt?.trim()
      ? prompt.trim()
      : destination
        ? `que faire à ${destination}`
        : "",
  );
  const [turns, setTurns] = useState<ChatTurn[]>([]);

  const assistant = useMutation({
    mutationFn: async (message: string) =>
      askFreeFn({
        data: {
          query: message,
          history: turns.slice(-6).map(({ role, content }) => ({ role, content })),
        },
      }),
    onSuccess: (data, message) => {
      const stamp = Date.now();
      setTurns((current) =>
        [
          ...current,
          { id: `u-${stamp}`, role: "user", content: message } satisfies ChatTurn,
          {
            id: `a-${stamp}`,
            role: "assistant",
            content: data.answer,
            upgradeRecommended: data.upgradeRecommended,
            upgradePrompt: message,
            results: data.results,
            understood: data.understood,
            cityGuide: data.cityGuide,
            citySheet: data.citySheet
              ? { slug: data.citySheet.slug, city: data.citySheet.city }
              : null,
          } satisfies ChatTurn,
        ].slice(-12),
      );
      setQuery("");
    },
    onError: (error: Error) =>
      toast.error(getFreeAiErrorMessage(error)),
  });

  const send = () => {
    const message = query.trim();
    if (!user) {
      toast.error("Connecte-toi pour utiliser la Recherche GlobeLink.");
      return;
    }
    if (message.length < 2 || assistant.isPending) return;
    assistant.mutate(message);
  };

  return (
    <div className="app-page min-h-screen">
      <AppHeader />
      <main className="page-container pb-24 pt-4 sm:pt-7">
        <div className="mx-auto max-w-4xl">
          <div className="mb-4 flex items-center justify-between gap-3">
            <Button asChild variant="ghost" size="sm" className="rounded-xl">
              <Link to="/intelligence">
                <ArrowLeft className="mr-2 h-4 w-4" /> Retour aux offres
              </Link>
            </Button>
          </div>

          <header className="relative overflow-hidden rounded-[2rem] border border-cyan-400/25 bg-card p-5 shadow-soft sm:p-7">
            <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_18%_0%,rgba(34,211,238,.14),transparent_36%),radial-gradient(circle_at_92%_10%,rgba(139,92,246,.08),transparent_30%)]" />
            <div className="relative">
              <div className="inline-flex items-center gap-2 rounded-full border border-cyan-400/25 bg-cyan-500/10 px-3 py-1.5 text-xs font-bold text-cyan-500">
                <Search className="h-4 w-4" /> Recherche GlobeLink · Gratuit
              </div>
              <h1 className="mt-4 font-display text-3xl font-bold tracking-tight sm:text-4xl">
                Que cherches-tu ?
              </h1>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground sm:text-base">
                Écris ta recherche comme tu la dirais : « resto pas cher à Lisbonne », « musée accessible à Paris ». Le moteur comprend la ville, la catégorie et le budget, puis cherche dans le catalogue GlobeLink.
              </p>

              <div className="mt-5 rounded-2xl border border-border/60 bg-background/55 p-3 text-xs leading-relaxed text-muted-foreground">
                <strong className="text-foreground">Comment ça marche :</strong> ce n’est pas une intelligence artificielle. Les fiches viennent de sources ouvertes (OpenStreetMap, Wikivoyage, Wikidata…), affichées avec leur source et leur licence. Horaires et prix sont indicatifs : vérifie-les avant de te déplacer.
              </div>
            </div>
          </header>

          <section className="mt-4 rounded-[2rem] border border-border/70 bg-card p-4 shadow-soft sm:p-6">
            {turns.length === 0 && (
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Quelques idées pour commencer
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-3">
                  {SUGGESTIONS.map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => setQuery(item.text)}
                        className="group rounded-2xl border border-border/70 bg-background/65 p-4 text-left transition hover:border-cyan-400/35 hover:bg-cyan-500/[0.04]"
                      >
                        <Icon className="h-5 w-5 text-cyan-500" />
                        <div className="mt-3 text-sm font-semibold">{item.label}</div>
                        <div className="mt-1 text-xs leading-relaxed text-muted-foreground">
                          Appuie pour préremplir ta demande
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {turns.length > 0 && (
              <div className="space-y-3">
                {turns.map((turn) =>
                  turn.role === "user" ? (
                    <div
                      key={turn.id}
                      className="ml-auto max-w-[88%] rounded-2xl rounded-br-md bg-primary px-4 py-3 text-sm leading-relaxed text-primary-foreground sm:max-w-[72%]"
                    >
                      {turn.content}
                    </div>
                  ) : (
                    <article
                      key={turn.id}
                      className="max-w-[96%] rounded-2xl rounded-bl-md border border-primary/15 bg-background/55 p-4 text-sm leading-relaxed sm:max-w-[84%]"
                    >
                      <div className="mb-3 flex items-center gap-2 text-xs font-bold text-cyan-500">
                        <Search className="h-3.5 w-3.5" /> Recherche GlobeLink
                      </div>
                      {turn.understood && turn.understood.length > 0 && (
                        <p className="mb-2 text-xs text-muted-foreground">
                          Compris : {turn.understood.join(" · ")}
                        </p>
                      )}
                      <div className="md-body">
                        <ReactMarkdown>{turn.content}</ReactMarkdown>
                      </div>
                      <SearchResultCards results={turn.results ?? []} />
                      {turn.citySheet ? (
                        <div className="mt-3">
                          <CitySheetLink city={turn.citySheet.city} slug={turn.citySheet.slug} />
                        </div>
                      ) : (
                        <CityGuideCard guide={turn.cityGuide} />
                      )}
                      {turn.upgradeRecommended && (
                        <div className="mt-3 flex flex-col gap-2 rounded-xl border border-violet-400/20 bg-violet-500/[0.06] p-3 sm:flex-row sm:items-center sm:justify-between">
                          <p className="text-xs text-muted-foreground">Cette demande va plus loin qu’une recherche : GlobeLink+ peut construire un programme jour par jour et l’appliquer à ton carnet.</p>
                          <Button asChild size="sm" variant="outline" className="shrink-0 rounded-xl border-violet-400/30">
                            <Link
                              to="/ai-pro"
                              search={{
                                prompt: turn.upgradePrompt || undefined,
                                mode: "research",
                              }}
                            >
                              <Crown className="mr-2 h-3.5 w-3.5" /> Continuer avec GlobeLink+
                            </Link>
                          </Button>
                        </div>
                      )}
                    </article>
                  ),
                )}
              </div>
            )}

            <div className="mt-5 flex items-center gap-2 rounded-2xl border border-border/80 bg-background/75 p-2 focus-within:border-cyan-400/40 focus-within:ring-2 focus-within:ring-cyan-400/10">
              <Input
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value.slice(0, 300))}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    send();
                  }
                }}
                placeholder="Ex. : resto pas cher à Lisbonne"
                className="h-11 flex-1 border-0 bg-transparent shadow-none focus-visible:ring-0"
              />
              <Button
                type="button"
                size="icon"
                onClick={send}
                disabled={query.trim().length < 2 || assistant.isPending}
                className="h-11 w-11 shrink-0 rounded-xl"
                aria-label="Lancer la Recherche GlobeLink"
              >
                {assistant.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
              </Button>
            </div>

            {!user && (
              <p className="mt-3 text-center text-xs text-muted-foreground">
                Tu dois être connecté pour envoyer une demande. <Link to="/auth" className="font-semibold text-primary hover:underline">Se connecter</Link>
              </p>
            )}
            <p className="mt-2 text-center text-[11px] text-muted-foreground">
              Résultats issus du catalogue GlobeLink et de sources ouvertes. Horaires, prix et disponibilités ne sont jamais garantis : vérifie-les avant de réserver.
            </p>
          </section>

          <section className="mt-4 flex flex-col gap-3 rounded-2xl border border-violet-400/20 bg-violet-500/[0.06] p-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-2 text-sm font-bold text-violet-400">
                <Crown className="h-4 w-4" /> Besoin d’un programme complet ?
              </div>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                GlobeLink+ organise ton séjour jour par jour à partir du catalogue et l’applique à ton carnet.
              </p>
            </div>
            <Button asChild variant="outline" size="sm" className="shrink-0 rounded-xl border-violet-400/30">
              <Link
                to="/ai-pro"
                search={{
                  prompt: query.trim() || prompt?.trim() || undefined,
                  mode: "research",
                }}
              >
                Découvrir GlobeLink+ <ArrowRight className="ml-2 h-4 w-4" />
              </Link>
            </Button>
          </section>
        </div>
      </main>
    </div>
  );
}
