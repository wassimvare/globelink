// Réponses GlobeLink+ construites sans IA : planificateur à règles pour les
// programmes, moteur de recherche pour les recherches et comparaisons, fiche
// de vérification renvoyant vers les sources officielles pour « avant de partir ».

import { buildTripDateRange } from "@/features/travel/trip-journey";
import { travelCostBands } from "@/lib/travel-price-estimates";
import { formatDistance, hitHighlights } from "@/lib/search/answer-composer";
import { rowToHit, type SearchCatalogRow, type SearchRpcClient } from "@/lib/search/catalog-search";
import { answerGlobeLinkSearch } from "@/lib/search/globelink-search.server";
import { parseTravelQuery } from "@/lib/search/query-parser";
import { parsePlannerPreferences, toPlannerPlace } from "./planner-input";
import { renderTripPlan } from "./plan-markdown";
import {
  planTrip,
  type PlannerPhoto,
  type PlannerPlace,
  type PlannerRequest,
  type TripPlan,
} from "./trip-planner";

export type PlannerSource = {
  title: string;
  url: string;
  snippet: string;
  /** Photo libre de la fiche, avec son crédit (affichée dans l'aperçu GlobeLink+). */
  photo?: PlannerPhoto | null;
};

export type PlannerTripContext = {
  city: string | null;
  country: string | null;
  startsOn: string | null;
  endsOn: string | null;
  travelers: number;
  budget: number | null;
  spent: number;
  existingForecasts: Array<{ day: string | null; amount: number }>;
  entryTitles: string[];
  hotelTitle: string | null;
};

export type RuleBasedProAnswer = {
  answer: string;
  sources: PlannerSource[];
  plan: TripPlan | null;
};

const MAX_PLAN_DAYS = 21;

function addDays(day: string, amount: number) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

async function searchRows(client: SearchRpcClient, args: Record<string, unknown>) {
  const { data, error } = await client.rpc("search_catalog", args);
  if (error) throw new Error(`SEARCH_UNAVAILABLE: ${error.message}`);
  return Array.isArray(data) ? (data as SearchCatalogRow[]) : [];
}

export async function loadPlannerPlaces(
  client: SearchRpcClient,
  target: { city: string; latitude: number | null; longitude: number | null },
  options: { wheelchair: boolean; now?: Date },
) {
  const hasPoint = target.latitude !== null && target.longitude !== null;
  const base = {
    p_query: null,
    p_city: target.city,
    p_country: null,
    p_themes: null,
    p_latitude: hasPoint ? target.latitude : null,
    p_longitude: hasPoint ? target.longitude : null,
    p_radius_km: hasPoint ? 15 : null,
    p_budget_max: null,
    p_offset: 0,
  };
  const [activities, restaurants, hotels] = await Promise.all([
    searchRows(client, { ...base, p_kinds: ["activity"], p_wheelchair: false, p_limit: 100 }),
    searchRows(client, { ...base, p_kinds: ["restaurant"], p_wheelchair: false, p_limit: 80 }),
    searchRows(client, {
      ...base,
      p_kinds: ["hotel"],
      p_wheelchair: options.wheelchair,
      p_limit: 30,
    }),
  ]);
  const now = options.now ?? new Date();
  return [...activities, ...restaurants, ...hotels]
    .map((row) => toPlannerPlace(rowToHit(row, now)))
    .filter((place): place is PlannerPlace => place !== null);
}

/** Dates du programme : celles du carnet, sinon N jours à partir de demain. */
export function planDays(
  query: string,
  trip: PlannerTripContext | null,
  requestedDay: string | null,
  now: Date,
) {
  if (requestedDay) return { days: [requestedDay], datesFromTrip: true };
  const tripDays = buildTripDateRange(trip?.startsOn, trip?.endsOn, MAX_PLAN_DAYS);
  if (tripDays.length) return { days: tripDays, datesFromTrip: true };
  const asked = Number(query.match(/\b(\d{1,2})\s*(?:jours?|days?|j)\b/i)?.[1] ?? 3);
  const count = Math.min(MAX_PLAN_DAYS, Math.max(1, asked));
  const first = addDays(now.toISOString().slice(0, 10), 1);
  return {
    days: Array.from({ length: count }, (_, index) => addDays(first, index)),
    datesFromTrip: false,
  };
}

/** Enveloppe disponible : budget − dépenses réelles − prévisions des autres jours. */
export function availableBudget(trip: PlannerTripContext | null, days: string[]) {
  if (!trip || trip.budget === null) return null;
  const touched = new Set(days);
  const reserved = trip.existingForecasts
    .filter((forecast) => !forecast.day || !touched.has(forecast.day))
    .reduce((sum, forecast) => sum + Math.max(0, forecast.amount), 0);
  return Math.max(0, trip.budget - trip.spent - reserved);
}

function placeSources(places: PlannerPlace[]): PlannerSource[] {
  return places
    .filter((place) => place.sourceUrl)
    .slice(0, 30)
    .map((place) => ({
      title: place.title,
      url: place.sourceUrl as string,
      snippet: `${place.sourceLabel} · ${place.license}`,
      photo: place.photo ?? null,
    }));
}

export async function buildRuleBasedPlan(
  client: SearchRpcClient,
  input: {
    query: string;
    trip: PlannerTripContext | null;
    requestedDay: string | null;
    now?: Date;
  },
): Promise<RuleBasedProAnswer> {
  const now = input.now ?? new Date();
  const fromQuery = parseTravelQuery(input.query);
  const city = input.trip?.city || fromQuery.city;
  if (!city) {
    return {
      answer:
        "## Recommandation GlobeLink+\nIndique une destination (par exemple « 3 jours à Lisbonne ») ou ouvre GlobeLink+ depuis un voyage de ton carnet qui a une ville : le planificateur s'appuie sur les lieux du catalogue de cette ville.",
      sources: [],
      plan: null,
    };
  }
  const located = parseTravelQuery(city);
  const target = {
    city,
    latitude: located.city ? located.latitude : null,
    longitude: located.city ? located.longitude : null,
  };
  const preferences = parsePlannerPreferences(input.query);
  const { days, datesFromTrip } = planDays(input.query, input.trip, input.requestedDay, now);
  const places = await loadPlannerPlaces(client, target, {
    wheelchair: preferences.wheelchair,
    now,
  });
  const travelers = input.trip?.travelers ?? 1;
  const tripStart = input.trip?.startsOn ?? (datesFromTrip ? null : days[0]);
  const tripEnd = input.trip?.endsOn ?? (datesFromTrip ? null : days[days.length - 1]);
  const request: PlannerRequest = {
    city,
    days,
    travelers,
    budget: availableBudget(input.trip, days),
    pace: preferences.pace,
    interests: preferences.interests,
    keywords: preferences.keywords,
    wheelchair: preferences.wheelchair,
    children: preferences.children,
    budgetPreference: preferences.budgetPreference,
    avoidTitles: input.trip?.entryTitles ?? [],
    existingHotel: input.trip?.hotelTitle ?? null,
    arrivalDay: tripStart && days.includes(tripStart) ? tripStart : null,
    departureDay: tripEnd && days.includes(tripEnd) && days.length > 1 ? tripEnd : null,
    costs: travelCostBands({ city, country: input.trip?.country ?? fromQuery.country, travelers }),
  };
  const plan = planTrip(places, request);
  let answer = renderTripPlan(plan, request);
  if (!datesFromTrip)
    answer = answer.replace(
      "## À vérifier avant d'agir",
      "## À vérifier avant d'agir\n- Aucune date n'est enregistrée pour ce voyage : le programme commence demain à titre d'exemple. Renseigne les dates dans ton carnet pour un programme calé sur ton séjour.",
    );
  return { answer, sources: placeSources(plan.usedPlaces), plan };
}

export async function buildRuleBasedResearch(
  client: SearchRpcClient,
  input: { query: string; trip: PlannerTripContext | null; compare: boolean; now?: Date },
): Promise<RuleBasedProAnswer> {
  const parsed = parseTravelQuery(input.query);
  const contextual =
    parsed.city || !input.trip?.city ? input.query : `${input.query} à ${input.trip.city}`;
  const result = await answerGlobeLinkSearch(client, contextual, {
    limit: input.compare ? 4 : 8,
    now: input.now,
    withCityGuide: false,
  });
  const lines = [`## Recommandation GlobeLink+\n${result.answer}`];
  if (result.results.length) {
    lines.push(input.compare ? "## Comparaison" : "## Alternatives");
    result.results.forEach((hit, index) => {
      const facts = [
        hit.item.category,
        hit.item.city,
        formatDistance(hit.distanceKm),
        ...hitHighlights(hit).slice(2),
      ]
        .filter(Boolean)
        .join(" · ");
      lines.push(
        `### Option ${String.fromCharCode(65 + index)} · ${hit.item.title}\n- ${facts || "Fiche du catalogue"}\n- Source : ${hit.attribution.sourceLabel} · ${hit.attribution.license}${hit.item.opening_hours ? `\n- Horaires publiés (à vérifier) : ${hit.item.opening_hours}` : ""}`,
      );
    });
    if (input.compare)
      lines.push(
        "Le classement combine pertinence, proximité du centre, qualité de la fiche (photo, horaires, description) et fraîcheur. Aucun prix réel n'est comparé : les niveaux de budget sont indicatifs.",
      );
  }
  return {
    answer: lines.join("\n\n"),
    sources: result.results.flatMap((hit) =>
      hit.attribution.sourceUrl
        ? [
            {
              title: hit.item.title,
              url: hit.attribution.sourceUrl,
              snippet: `${hit.attribution.sourceLabel} · ${hit.attribution.license}`,
            },
          ]
        : [],
    ),
    plan: null,
  };
}

const OFFICIAL_SOURCES: PlannerSource[] = [
  {
    title: "Conseils aux voyageurs — France Diplomatie",
    url: "https://www.diplomatie.gouv.fr/fr/conseils-aux-voyageurs/conseils-par-pays-destination/",
    snippet:
      "Sécurité, formalités d'entrée et santé par pays (ministère français des Affaires étrangères).",
  },
  {
    title: "Ariane — inscription des voyageurs",
    url: "https://pastel.diplomatie.gouv.fr/fildariane/",
    snippet: "Service officiel d'inscription des Français à l'étranger pendant un voyage.",
  },
  {
    title: "Voyages internationaux et santé — OMS",
    url: "https://www.who.int/health-topics/travel-and-health",
    snippet: "Recommandations sanitaires générales de l'Organisation mondiale de la santé.",
  },
];

/** Fiche « Avant de partir » : liste de vérifications, sans affirmer de règle. */
export function buildDepartureChecklist(trip: PlannerTripContext | null): RuleBasedProAnswer {
  const destination = [trip?.city, trip?.country].filter(Boolean).join(", ") || "ta destination";
  const dates = trip?.startsOn
    ? ` (${trip.startsOn}${trip.endsOn ? ` → ${trip.endsOn}` : ""})`
    : "";
  const answer = `## Avant de partir
Fiche de vérification pour ${destination}${dates}. Elle ne contient aucune règle affirmée : les exigences dépendent de ta nationalité, de ton passeport, de tes escales et de tes dates. Vérifie chaque point sur les sites officiels ci-dessous.

### Passeport, carte d'identité et visas
- À confirmer selon la nationalité et les escales : document accepté (passeport ou carte d'identité), durée de validité exigée, pages vierges.
- À confirmer : visa ou autorisation électronique de voyage pour ${destination}.
- Consulter la fiche pays de France Diplomatie ou le consulat de ${trip?.country || "la destination"}.

### Transit et formalités
- À confirmer pour chaque escale : visa de transit, formalités de correspondance.
- Vérifier les règles de douane (devises, médicaments, produits alimentaires).

### Santé et assurance
- À confirmer : vaccins recommandés ou exigés, traitements à emporter avec ordonnance.
- Vérifier la couverture de ton assurance voyage et de ta carte bancaire (rapatriement, frais médicaux).

### Sécurité : choses à éviter
- Lire la rubrique sécurité de la fiche pays France Diplomatie avant le départ et la veille du départ.
- Précaution générale : garder une copie numérique de tes documents dans un espace sécurisé.

### Recommandations pratiques
- S'inscrire sur Ariane (France Diplomatie) pour les ressortissants français.
- Noter les numéros d'urgence locaux et l'adresse de l'ambassade ou du consulat.

### À confirmer avant le départ
- Information non vérifiée par GlobeLink : consulter le consulat ou le site officiel pour chaque formalité ci-dessus.

## Sources
${OFFICIAL_SOURCES.map((source) => `- [${source.title}](${source.url})`).join("\n")}`;
  return { answer, sources: OFFICIAL_SOURCES, plan: null };
}
