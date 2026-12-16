// Rendu « Organiser ma journée » (phase 3) à partir du planificateur à règles.
// Les sections reprennent celles de l'ancienne version IA.

import { activityPrice, mealPrice, PLANNER_CAUTION } from "./plan-markdown";
import type { PlannerPlace, PlannerRequest, ScheduledVisit, TripPlan } from "./trip-planner";

type Weather = {
  label: string;
  temperatureC: number | null;
  precipitationProbability: number | null;
} | null;
type EventItem = {
  name: string;
  date: string | null;
  time: string | null;
  venue: string | null;
  url: string | null;
};
type Match = { name: string; score: number; explanation: string };

function clock(minutes: number) {
  return `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function safe(value: string) {
  return value
    .replace(/[|*_`#[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function visit(visitItem: ScheduledVisit, request: PlannerRequest) {
  const travel = visitItem.travelMode
    ? ` · trajet ~${visitItem.travelMinutes} min ${visitItem.travelMode}`
    : "";
  const hours = visitItem.place.openingHours
    ? `horaires publiés : ${safe(visitItem.place.openingHours)}`
    : "horaires non renseignés";
  return `- ${clock(visitItem.start)}–${clock(visitItem.end)} · ${safe(visitItem.place.title)}${travel} · ${hours} · ${activityPrice(visitItem.place, request.costs, request.travelers)}`;
}

function meal(options: PlannerPlace[] | undefined, label: string, request: PlannerRequest) {
  if (!options?.length)
    return `- ${label} : adresse à choisir sur place · ${mealPrice(request.costs, request.travelers)}`;
  return `- ${label} : ${options.map((option) => safe(option.title)).join(" ou ")} · ${mealPrice(request.costs, request.travelers)}`;
}

const RAINY = /pluie|averse|orage|neige|bruine/i;

export function renderSmartDay(
  plan: TripPlan,
  request: PlannerRequest,
  context: { weather: Weather; events: EventItem[]; matches: Match[] },
) {
  const day = plan.days[0];
  const lines: string[] = [];
  lines.push("## 🌅 Matin");
  lines.push(
    ...(day?.morning.length
      ? day.morning.map((item) => visit(item, request))
      : ["- Matinée libre : pas assez de lieux ouverts ce matin dans le catalogue."]),
  );
  lines.push(meal(day?.lunch?.options, "Déjeuner vers 12:30", request));
  lines.push("", "## ☀️ Après-midi");
  lines.push(
    ...(day?.afternoon.length
      ? day.afternoon.map((item) => visit(item, request))
      : ["- Après-midi libre : explore le quartier ou la carte GlobeLink."]),
  );
  lines.push("", "## 🌙 Soir");
  lines.push(meal(day?.dinner?.options, "Dîner vers 19:30", request));
  for (const event of context.events.slice(0, 2))
    lines.push(
      `- Événement Ticketmaster : ${safe(event.name)}${event.time ? ` à ${event.time}` : ""}${event.venue ? ` — ${safe(event.venue)}` : ""} (horaires et billets à vérifier)`,
    );

  lines.push("", "## 💰 Budget de la journée");
  for (const row of day?.budget ?? [])
    lines.push(`- ${row.category} : env. ${row.amount} € (${row.detail})`);
  lines.push(
    plan.budgetExceeded
      ? `- Attention : même l'estimation basse dépasse ton budget de ${request.budget} €.`
      : `- Total estimé : env. ${plan.totalForecast} €${request.budget !== null ? ` pour un budget de ${request.budget} €` : ""}.`,
  );

  lines.push("", "## 🌦️ Adaptation météo");
  if (context.weather) {
    lines.push(
      `- Prévision : ${context.weather.label}${context.weather.temperatureC !== null ? `, ${context.weather.temperatureC} °C` : ""}${context.weather.precipitationProbability !== null ? `, risque de pluie ${context.weather.precipitationProbability} %` : ""}.`,
    );
    lines.push(
      RAINY.test(context.weather.label) ||
        Number(context.weather.precipitationProbability ?? 0) >= 50
        ? "- Pluie probable : privilégie les musées et lieux couverts du programme, garde les parcs pour une éclaircie."
        : "- Temps plutôt favorable : les visites en plein air peuvent rester au programme.",
    );
  } else lines.push("- Prévision météo indisponible : vérifie-la avant de partir.");

  lines.push("", "## 👥 Option sociale GlobeLink");
  lines.push(
    ...(context.matches.length
      ? context.matches
          .slice(0, 3)
          .map(
            (match) =>
              `- ${safe(match.name)} : compatibilité ${match.score} % (${safe(match.explanation)})`,
          )
      : ["- Aucun voyageur compatible public pour le moment."]),
  );

  lines.push("", "## 🔁 Plan B");
  const indoor = plan.usedPlaces.filter(
    (place) => place.kind === "activity" && place.themes.includes("culture"),
  );
  lines.push(
    indoor.length
      ? `- En cas de pluie ou de fermeture : ${indoor
          .slice(0, 2)
          .map((place) => safe(place.title))
          .join(" ou ")}.`
      : "- Consulte la Recherche GlobeLink pour d'autres lieux proches.",
  );
  for (const warning of plan.warnings) lines.push(`- ${warning}`);
  lines.push(`- ${PLANNER_CAUTION}`);
  return lines.join("\n");
}
