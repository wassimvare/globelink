// « Recherche GlobeLink » : réponse complète (fiches + texte) à partir du
// catalogue PostgreSQL. Aucun modèle d'IA, aucun appel réseau externe.

import { detectPremiumIntent, type PremiumIntentReason } from "@/features/ai/phase7-capabilities";
import { composeSearchAnswer, hitHighlights, PLANNER_HINT } from "./answer-composer";
import {
  runCatalogSearch,
  type GlobeLinkSearchResult,
  type SearchRpcClient,
} from "./catalog-search";
import { parseTravelQuery, type ParsedTravelQuery } from "./query-parser";

export type SearchTurn = { role: "user" | "assistant"; content: string };

export type { GlobeLinkSearchResult };

export type GlobeLinkSearchAnswer = {
  answer: string;
  results: GlobeLinkSearchResult[];
  understood: string[];
  city: string | null;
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
  options: { history?: SearchTurn[]; limit?: number; now?: Date } = {},
): Promise<GlobeLinkSearchAnswer> {
  const parsed = withConversationContext(parseTravelQuery(query), options.history ?? []);
  const outcome = await runCatalogSearch(client, parsed, {
    limit: options.limit ?? 8,
    now: options.now,
  });
  const premiumIntent = detectPremiumIntent(query);
  let answer = composeSearchAnswer(parsed, outcome);
  if (premiumIntent.recommended) answer = `${answer}\n\n${PLANNER_HINT}`;
  return {
    answer,
    results: outcome.hits.map((hit) => ({ ...hit, highlights: hitHighlights(hit) })),
    understood: parsed.understood,
    city: parsed.city,
    upgradeRecommended: premiumIntent.recommended,
    premiumReasons: premiumIntent.reasons,
  };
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
