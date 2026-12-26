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
import { parseTravelQuery, suggestCity, type ParsedTravelQuery } from "./query-parser";
import {
  detectQuestionIntent,
  INTENT_LABELS,
  leadingPlaceName,
  stripIntentWords,
  type QuestionIntent,
} from "./question-intent";
import {
  loadCitySheet,
  type CitySheet,
  type CitySheetSectionKey,
} from "@/lib/city-sheets/city-sheet";
import {
  composeSheetAnswer,
  mdText,
  OFFICIAL_SAFETY_ANSWER,
  trimSheet,
} from "@/lib/city-sheets/sheet-answer";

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
  /** Question courante reconnue (« que faire à X »…), sinon liste vide. */
  intents: QuestionIntent[];
  /** Rubriques de la Fiche GlobeLink utilisées pour répondre (fiche réduite à ces rubriques). */
  citySheet: CitySheet | null;
  sheetSections: CitySheetSectionKey[];
  /** Vrai quand la question n'a pas de réponse précise : seuls les résultats sont montrés. */
  noPreciseAnswer: boolean;
};

export const NO_PRECISE_ANSWER =
  "Je n'ai pas de réponse précise à cette question. Voici les résultats de recherche du catalogue GlobeLink qui s'en rapprochent le plus : vérifie-les auprès de leurs sources.";

/** Lien interne vers la page « Fiche ville ». */
export function citySheetPath(sheet: Pick<CitySheet, "slug" | "lang">) {
  return `/villes/${sheet.slug}${sheet.lang === "en" ? "?lang=en" : ""}`;
}

/** Une requête réduite au nom d'une ville (« Lisbonne ») : on présente la fiche. */
function onlyCity(parsed: ParsedTravelQuery) {
  return Boolean(
    parsed.city &&
    !parsed.keywords &&
    !parsed.kinds.length &&
    !parsed.themes.length &&
    !parsed.budget &&
    !parsed.wheelchair &&
    !parsed.openNow &&
    !parsed.children,
  );
}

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
  options: {
    history?: SearchTurn[];
    limit?: number;
    now?: Date;
    withCityGuide?: boolean;
    /** Répondre aux questions courantes avec les Fiches GlobeLink (désactivé par défaut). */
    withCitySheet?: boolean;
  } = {},
): Promise<GlobeLinkSearchAnswer> {
  let parsed = withConversationContext(parseTravelQuery(query), options.history ?? []);
  const question = options.withCitySheet
    ? detectQuestionIntent(query)
    : { intents: [] as QuestionIntent[], days: null, question: false, lang: "fr" as const };
  // Une requête réduite au nom d'une ville présente sa fiche, si elle existe.
  const inferredOverview =
    Boolean(options.withCitySheet) && !question.intents.length && onlyCity(parsed);
  const intents: QuestionIntent[] = inferredOverview ? ["overview"] : question.intents;
  if (intents.length) parsed = forQuestion(parsed);
  const outcome = await runCatalogSearch(client, parsed, {
    limit: options.limit ?? 8,
    now: options.now,
  });
  const cityGuide =
    options.withCityGuide === false || !parsed.city
      ? null
      : await loadCityGuide(client, parsed.city);
  const premiumIntent = detectPremiumIntent(query);
  const searchText = composeSearchAnswer(parsed, outcome);
  const parts: string[] = [];
  let citySheet: CitySheet | null = null;
  let sheetSections: CitySheetSectionKey[] = [];
  let noPreciseAnswer = false;

  if (intents.length && !parsed.city) {
    parts.push(
      `Pour répondre (${intents.map((intent) => INTENT_LABELS[intent]).join(", ")}), précise la ville : par exemple « que faire à Lisbonne ? » ou « Lisbonne en 3 jours ».`,
    );
    if (intents.includes("safety")) parts.push(OFFICIAL_SAFETY_ANSWER);
  } else if (intents.length && parsed.city) {
    const sheet = await loadCitySheet(client, parsed.city, question.lang);
    const wantsPlan = intents.includes("trip_days") && question.days !== null;
    if (wantsPlan) {
      const quota = await reserveSearchPlan(client, query);
      const outline =
        quota === "limit"
          ? FREE_PLAN_LIMIT_REACHED
          : await loadPlanOutline(client, query, parsed, question.days ?? 3, options.now);
      if (outline) parts.push(outline);
    }
    if (sheet) {
      const composed = composeSheetAnswer(sheet, intents, { sheetPath: citySheetPath(sheet) });
      if (composed.sectionKeys.length || composed.missing.length) {
        parts.push(composed.text);
        citySheet = composed.sectionKeys.length ? trimSheet(sheet, composed.sectionKeys) : null;
        sheetSections = composed.sectionKeys;
      }
    } else if (!inferredOverview && intents.some((intent) => intent !== "trip_days")) {
      noPreciseAnswer = !wantsPlan;
      parts.push(
        `Je n'ai pas encore de Fiche GlobeLink pour ${mdText(parsed.city)} : je n'ai donc pas de réponse précise à cette question. Voici les résultats de recherche du catalogue.`,
      );
      if (intents.includes("safety")) parts.push(OFFICIAL_SAFETY_ANSWER);
    }
  } else if (
    options.withCitySheet &&
    question.question &&
    !parsed.kinds.length &&
    !parsed.themes.length
  ) {
    noPreciseAnswer = true;
    parts.push(NO_PRECISE_ANSWER);
  }

  parts.push(searchText);
  if (premiumIntent.recommended && !intents.includes("trip_days")) parts.push(PLANNER_HINT);
  const understood = intents.length
    ? [
        `question : ${intents.map((intent) => INTENT_LABELS[intent]).join(", ")}`,
        ...parsed.understood,
      ]
    : parsed.understood;
  return {
    answer: parts.join("\n\n"),
    results: outcome.hits.map((hit) => ({ ...hit, highlights: hitHighlights(hit) })),
    understood,
    city: parsed.city,
    cityGuide,
    upgradeRecommended: premiumIntent.recommended,
    premiumReasons: premiumIntent.reasons,
    intents,
    citySheet,
    sheetSections,
    noPreciseAnswer,
  };
}

/**
 * Question reconnue : on retire les mots de la formulation des mots-clés, on
 * corrige une ville mal orthographiée (« que faire a lisbone ») et on reconnaît
 * une ville hors dictionnaire en tête de phrase (« Avignon en 3 jours »).
 */
export function forQuestion(parsed: ParsedTravelQuery): ParsedTravelQuery {
  let words = stripIntentWords(parsed.keywords).split(" ").filter(Boolean);
  if (parsed.city) return { ...parsed, keywords: words.join(" ") };
  for (const word of words) {
    const suggestion = suggestCity(word);
    if (!suggestion) continue;
    words = words.filter((entry) => entry !== word);
    return {
      ...parsed,
      keywords: words.join(" "),
      city: suggestion.city,
      country: suggestion.country,
      latitude: suggestion.lat,
      longitude: suggestion.lng,
      understood: [`ville : ${suggestion.city} (orthographe corrigée)`, ...parsed.understood],
    };
  }
  const leading = leadingPlaceName(parsed.raw);
  if (leading) {
    return {
      ...parsed,
      keywords: words.filter((word) => !leading.words.includes(word)).join(" "),
      city: leading.name,
      understood: [`ville : ${leading.name}`, ...parsed.understood],
    };
  }
  return { ...parsed, keywords: words.join(" ") };
}

const FREE_PLAN_LIMIT_REACHED =
  "Tu as utilisé tes 3 programmes gratuits d'aujourd'hui. Reviens demain pour en préparer un nouveau. Les rubriques de la Fiche GlobeLink restent disponibles.";

/**
 * Compte un programme gratuit pour l'utilisateur connecté (3 par jour).
 * « limit » si le quota du jour est atteint. Toute autre erreur (migration pas
 * encore installée, base momentanément indisponible) laisse passer : le quota
 * est une limite d'usage, pas une sécurité.
 */
async function reserveSearchPlan(client: SearchRpcClient, query: string): Promise<"ok" | "limit"> {
  try {
    const { error } = await client.rpc("reserve_free_ai_usage", {
      p_feature: "search_plan",
      p_mode: "plan",
      p_query_chars: Math.min(query.length, 1000),
    });
    if (error && /AI_DAILY_LIMIT/.test(String((error as { message?: unknown }).message ?? error)))
      return "limit";
    return "ok";
  } catch {
    return "ok";
  }
}

/** Programme du planificateur à règles ; null si le catalogue est indisponible. */
async function loadPlanOutline(
  client: SearchRpcClient,
  query: string,
  parsed: ParsedTravelQuery,
  days: number,
  now?: Date,
) {
  if (!parsed.city) return null;
  try {
    // Import différé : le planificateur importe lui-même ce module.
    const { buildSearchPlanOutline } = await import("@/lib/city-sheets/sheet-plan.server");
    const result = await buildSearchPlanOutline(client, {
      query,
      city: parsed.city,
      country: parsed.country,
      latitude: parsed.latitude,
      longitude: parsed.longitude,
      days,
      now,
    });
    return result.text;
  } catch {
    return null;
  }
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
