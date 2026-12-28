// « Lisbonne en 3 jours » : aperçu du programme du planificateur à règles
// existant (src/lib/planner), sans les estimations de prix. Les dates
// commencent demain à titre d'exemple ; GlobeLink+ cale le programme sur le
// carnet et peut l'y appliquer.

import { travelCostBands } from "@/lib/travel-price-estimates";
import type { SearchRpcClient } from "@/lib/search/catalog-search";
import { loadPlannerPlaces } from "@/lib/planner/planner.server";
import { parsePlannerPreferences } from "@/lib/planner/planner-input";
import {
  planTrip,
  type PlannedDay,
  type PlannerPlace,
  type PlannerRequest,
  type ScheduledVisit,
  type TripPlan,
} from "@/lib/planner/trip-planner";
import { mdText } from "./sheet-answer";

// Programme gratuit de la Recherche GlobeLink : limité en jours et en nombre
// par jour (3 et 3, décision du propriétaire du 26/12/2026). Le compteur
// quotidien est dans la base (reserve_free_ai_usage, fonctionnalité search_plan).
export const SEARCH_PLAN_MAX_DAYS = 3;
export const SEARCH_PLAN_DAILY_LIMIT = 3;

function addDays(day: string, amount: number) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function clock(minutes: number) {
  return `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function weekday(day: string) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("fr-FR", {
    weekday: "long",
    timeZone: "UTC",
  });
}

function visit(item: ScheduledVisit) {
  const hours = item.place.openingHours
    ? `horaires publiés : ${mdText(item.place.openingHours)}`
    : "horaires non renseignés";
  return `${clock(item.start)} ${mdText(item.place.title)} (${hours})`;
}

function meal(options: PlannerPlace[]) {
  return options.length
    ? options
        .slice(0, 2)
        .map((place) => mdText(place.title))
        .join(" ou ")
    : "à choisir sur place";
}

export function renderPlanOutline(plan: TripPlan, request: PlannerRequest, askedDays: number) {
  const visits = plan.days.reduce((sum, day) => sum + day.morning.length + day.afternoon.length, 0);
  if (!visits)
    return `### Programme sur ${askedDays} jour${askedDays > 1 ? "s" : ""}\nLe catalogue GlobeLink ne contient pas encore assez de lieux à ${mdText(request.city)} pour proposer un programme.`;
  const lines = [
    `### Programme indicatif sur ${plan.days.length} jour${plan.days.length > 1 ? "s" : ""}`,
    `Construit par le planificateur à règles de GlobeLink (sans IA) à partir de ${plan.candidateCount} lieux du catalogue : lieux regroupés par secteur, horaires publiés respectés quand ils sont connus, aucun lieu répété. Les jours commencent demain à titre d'exemple.`,
  ];
  if (askedDays > plan.days.length)
    lines.push(
      `Seuls les ${plan.days.length} premiers jours sont montrés ici ; le planificateur GlobeLink+ prépare le séjour complet.`,
    );
  plan.days.forEach((day: PlannedDay, index) => {
    lines.push(`**Jour ${index + 1} · ${weekday(day.day)} · ${mdText(day.headline)}**`);
    if (day.morning.length) lines.push(`- Matin : ${day.morning.map(visit).join(" ; ")}`);
    if (day.lunch) lines.push(`- Déjeuner : ${meal(day.lunch.options)}`);
    if (day.afternoon.length) lines.push(`- Après-midi : ${day.afternoon.map(visit).join(" ; ")}`);
    if (day.dinner) lines.push(`- Dîner : ${meal(day.dinner.options)}`);
  });
  lines.push(
    "Horaires et ouvertures sont indicatifs : vérifie-les auprès de chaque lieu. Pour un programme calé sur les dates de ton carnet, avec prévisions de budget et ajout au carnet, utilise le planificateur GlobeLink+.",
  );
  return lines.join("\n");
}

export async function buildSearchPlanOutline(
  client: SearchRpcClient,
  input: {
    query: string;
    city: string;
    country: string | null;
    latitude: number | null;
    longitude: number | null;
    days: number;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  const count = Math.min(SEARCH_PLAN_MAX_DAYS, Math.max(1, input.days));
  const first = addDays(now.toISOString().slice(0, 10), 1);
  const days = Array.from({ length: count }, (_, index) => addDays(first, index));
  const preferences = parsePlannerPreferences(input.query);
  const places = await loadPlannerPlaces(
    client,
    { city: input.city, latitude: input.latitude, longitude: input.longitude },
    { wheelchair: preferences.wheelchair, now },
  );
  const request: PlannerRequest = {
    city: input.city,
    days,
    travelers: 1,
    budget: null,
    pace: preferences.pace,
    interests: preferences.interests,
    keywords: preferences.keywords.filter((word) => !/^(jours?|days?|nuits?|nights?)$/.test(word)),
    wheelchair: preferences.wheelchair,
    children: preferences.children,
    budgetPreference: preferences.budgetPreference,
    avoidTitles: [],
    existingHotel: null,
    arrivalDay: null,
    departureDay: null,
    // Nécessaire au calcul interne du planificateur ; jamais affiché ici.
    costs: travelCostBands({ city: input.city, country: input.country, travelers: 1 }),
  };
  const plan = planTrip(places, request);
  return { plan, text: renderPlanOutline(plan, request, input.days) };
}
