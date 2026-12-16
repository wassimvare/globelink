// « Recherche GlobeLink » : réponse complète (fiches + texte) à partir du
// catalogue PostgreSQL. Aucun modèle d'IA, aucun appel réseau externe.

import { detectPremiumIntent, type PremiumIntentReason } from "@/features/ai/phase7-capabilities";
import { composeSearchAnswer, hitHighlights, PLANNER_HINT } from "./answer-composer";
import {
  runCatalogSearch,
  type GlobeLinkSearchResult,
  type SearchRpcClient,
} from "./catalog-search";
import { parseCityGuide, type CityGuide } from "./city-guide";
import { parseTravelQuery, type ParsedTravelQuery } from "./query-parser";

export type SearchTurn = { role: "user" | "assistant"; content: string };

export type { GlobeLinkSearchResult };

export type GlobeLinkSearchAnswer = {
  answer: string;
  results: GlobeLinkSearchResult[];
  understood: string[];
  city: string | null;
  /** Infos pratiques de la ville (Wikidata, Wikivoyage), si elles sont connues. */
  cityGuide: CityGuide | null;
  upgradeRecommended: boolean;
  premiumReasons: PremiumIntentReason[];
};

/** Reprend la ville de la question précédente : « et des musées ? ». */
export function withConversationContext(parsed: ParsedTravelQuery, history: SearchTurn[]) {
  if (parsed.city) return parsed;
  for (const turn of [...history].reverse()) {
    if (turn.role !== "user") continue;
    const previous = parseTravelQuery(turn.content);
    if (previous.city) {
      return {
        ...parsed,
        city: previous.city,
        country: previous.country,
        latitude: previous.latitude,
        longitude: previous.longitude,
        understood: [
          `ville : ${previous.city} (reprise de la question précédente)`,
          ...parsed.understood,
        ],
      };
    }
  }
  return parsed;
}

export async function answerGlobeLinkSearch(
  client: SearchRpcClient,
  query: string,
  options: { history?: SearchTurn[]; limit?: number; now?: Date; withCityGuide?: boolean } = {},
): Promise<GlobeLinkSearchAnswer> {
  const parsed = withConversationContext(parseTravelQuery(query), options.history ?? []);
  const outcome = await runCatalogSearch(client, parsed, {
    limit: options.limit ?? 8,
    now: options.now,
  });
  const cityGuide =
    options.withCityGuide === false || !parsed.city ? null : await loadCityGuide(client, parsed.city);
  const premiumIntent = detectPremiumIntent(query);
  let answer = composeSearchAnswer(parsed, outcome);
  if (premiumIntent.recommended) answer = `${answer}\n\n${PLANNER_HINT}`;
  return {
    answer,
    results: outcome.hits.map((hit) => ({ ...hit, highlights: hitHighlights(hit) })),
    understood: parsed.understood,
    city: parsed.city,
    cityGuide,
    upgradeRecommended: premiumIntent.recommended,
    premiumReasons: premiumIntent.reasons,
  };
}

/** Facultatif : sans la migration « sources ouvertes », la recherche continue sans guide. */
async function loadCityGuide(client: SearchRpcClient, city: string) {
  try {
    const { data, error } = await client.rpc("get_area_guide", { p_city: city });
    return error ? null : parseCityGuide(data, "fr");
  } catch {
    return null;
  }
}

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

/**
 * Limite de débit en mémoire : protège le PostgreSQL du Raspberry contre les
 * rafales. Ce n'est pas un quota payant.
 */
export function allowSearchRequest(key: string, perMinute = 30, now = Date.now()) {
  if (buckets.size > 5_000) {
    for (const [bucketKey, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(bucketKey);
  }
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= perMinute;
}
