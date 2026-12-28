import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { detectPremiumIntent } from "@/features/ai/phase7-capabilities";
import { allowSearchRequest, answerGlobeLinkSearch } from "./search/globelink-search.server";
import type { SearchRpcClient } from "./search/catalog-search";

type ChatTurn = { role: "user" | "assistant"; content: string };
type FreeAiInput = { query: string; history?: ChatTurn[] };

function cleanText(value: unknown, max: number) {
  return (
    String(value ?? "")
      .normalize("NFKC")
      // eslint-disable-next-line no-control-regex -- non-printable user input is intentionally removed
      .replace(/[\u0000-\u001F\u007F]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max)
  );
}

export const askGlobeLinkFree = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown): FreeAiInput => {
    const raw = input as Partial<FreeAiInput>;
    const query = cleanText(raw.query, 300);
    if (query.length < 2) throw new Error("Décris un peu plus ta recherche.");

    const history = Array.isArray(raw.history)
      ? raw.history.slice(-6).flatMap((turn) => {
          if (!turn || (turn.role !== "user" && turn.role !== "assistant")) return [];
          const content = cleanText(turn.content, turn.role === "assistant" ? 2_000 : 1_000);
          return content ? [{ role: turn.role, content } as ChatTurn] : [];
        })
      : [];

    const totalHistory = history.reduce((total, turn) => total + turn.content.length, 0);
    if (totalHistory > 7_000)
      throw new Error("La conversation est trop longue. Recommence une nouvelle demande.");

    return { query, history };
  })
  .handler(async ({ data, context }) => {
    // Recherche GlobeLink : moteur PostgreSQL à règles, sans modèle d'IA ni clé
    // externe. Le quota IA (reserve_free_ai_usage) n'est plus consommé.
    if (!allowSearchRequest(`free-search:${context.userId}`))
      throw new Error("Trop de recherches en une minute. Réessaie dans un instant.");

    const premiumIntent = detectPremiumIntent(data.query);
    let result;
    try {
      result = await answerGlobeLinkSearch(
        context.supabase as unknown as SearchRpcClient,
        data.query,
        {
          history: data.history ?? [],
          limit: 8,
          withCitySheet: true,
        },
      );
    } catch {
      throw new Error("La recherche GlobeLink est momentanément indisponible.");
    }

    return {
      answer: result.answer,
      results: result.results,
      understood: result.understood,
      cityGuide: result.cityGuide,
      citySheet: result.citySheet,
      sheetSections: result.sheetSections,
      intents: result.intents,
      noPreciseAnswer: result.noPreciseAnswer,
      engine: "globelink-search" as const,
      remaining: null,
      tier: "free" as const,
      upgradeRecommended: premiumIntent.recommended,
      premiumReasons: premiumIntent.reasons,
    };
  });
