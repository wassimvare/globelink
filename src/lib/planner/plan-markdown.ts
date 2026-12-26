// Rendu Markdown d'un programme à règles, au format relu par l'aperçu GlobeLink+ et
// par « Appliquer au carnet » (splitAiPlusProgramByDay, parseAiPlusBudgetForecasts).

import type {
  CostBands,
  PlannedDay,
  PlannerPlace,
  PlannerRequest,
  ScheduledVisit,
  TripPlan,
} from "./trip-planner";

export const PLANNER_CAUTION =
  "Horaires, prix et disponibilités sont indicatifs (catalogue ouvert et estimations) : vérifie-les auprès de chaque lieu avant de réserver ou de te déplacer.";

function clock(minutes: number) {
  const hours = Math.floor(minutes / 60) % 24;
  return `${String(hours).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function safe(value: string) {
  return value
    .replace(/[|*_`#[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function categoryText(place: PlannerPlace) {
  return place.category ? ` (${safe(place.category).toLowerCase()})` : "";
}

function range(band: readonly [number, number]) {
  return `${band[0]}–${band[1]}`;
}

export function activityPrice(place: PlannerPlace, costs: CostBands, travelers: number) {
  if (place.free) return "accès libre ou gratuit selon la fiche (à vérifier)";
  return `estimation GlobeLink+ : env. ${range(costs.activity)} €/pers. · env. ${costs.activity[1] * travelers} € total pour ${travelers} pers.`;
}

export function mealPrice(costs: CostBands, travelers: number) {
  return `estimation GlobeLink+ : env. ${range(costs.meal)} €/pers. · env. ${costs.meal[1] * travelers} € total pour ${travelers} pers.`;
}

export function hotelPrice(costs: CostBands) {
  return `estimation GlobeLink+ : env. ${range(costs.hotel)} €/chambre/nuit · env. ${costs.hotel[1] * costs.rooms} € total/nuit pour ${costs.rooms} chambre${costs.rooms > 1 ? "s" : ""}`;
}

const BUDGET_SYMBOL: Record<number, string> = { 1: "€", 2: "€€", 3: "€€€" };

function visitLine(visit: ScheduledVisit, request: PlannerRequest) {
  const parts = [
    `${clock(visit.start)}–${clock(visit.end)} · ${safe(visit.place.title)}${categoryText(visit.place)}`,
  ];
  if (visit.travelMode) parts.push(`trajet ~${visit.travelMinutes} min ${visit.travelMode}`);
  parts.push(
    visit.place.openingHours
      ? `horaires publiés : ${safe(visit.place.openingHours)}`
      : "horaires non renseignés",
  );
  if (request.wheelchair)
    parts.push(
      visit.place.wheelchair === "yes" || visit.place.wheelchair === "designated"
        ? "accès fauteuil renseigné"
        : "accessibilité à vérifier",
    );
  parts.push(activityPrice(visit.place, request.costs, request.travelers));
  return `- ${parts.join(" · ")}`;
}

function mealLines(options: PlannerPlace[], request: PlannerRequest, label: string) {
  if (!options.length)
    return [
      `- Option A · ${label} à choisir sur place (pas d’autre adresse disponible dans le catalogue) · ${mealPrice(request.costs, request.travelers)}`,
    ];
  return options.map((place, index) => {
    const extras = [
      place.budgetLevel ? `budget indicatif ${BUDGET_SYMBOL[place.budgetLevel]}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return `- Option ${String.fromCharCode(65 + index)} · ${safe(place.title)}${categoryText(place)}${extras ? ` · ${extras}` : ""} · ${mealPrice(request.costs, request.travelers)}`;
  });
}

function hotelLines(day: PlannedDay, request: PlannerRequest) {
  if (day.hotelOptions === null) {
    return request.existingHotel
      ? [`- Hébergement déjà enregistré dans ton carnet : ${safe(request.existingHotel)}.`]
      : [];
  }
  if (!day.hotelOptions.length)
    return [
      `- Option A · Hébergement à choisir (aucune fiche du catalogue) · ${hotelPrice(request.costs)}`,
    ];
  return day.hotelOptions.map(
    (place, index) =>
      `- Option ${String.fromCharCode(65 + index)} · ${safe(place.title)}${categoryText(place)} · ${hotelPrice(request.costs)}`,
  );
}

export function renderDay(day: PlannedDay, request: PlannerRequest) {
  const lines = [`### ${day.day} · ${safe(day.headline)}`];
  if (day.arrival) {
    lines.push("### Arrivée / Installation");
    lines.push(
      "- Arrivée et installation : l'heure dépend de ton transport, adapte le début de journée.",
    );
  }
  if (day.morning.length) {
    lines.push("### Matin");
    for (const visit of day.morning) lines.push(visitLine(visit, request));
  }
  if (day.lunch) {
    lines.push("### Déjeuner");
    lines.push(...mealLines(day.lunch.options, request, "Déjeuner"));
  }
  if (day.afternoon.length) {
    lines.push("### Après-midi");
    for (const visit of day.afternoon) lines.push(visitLine(visit, request));
  }
  if (!day.morning.length && !day.afternoon.length && !day.departure) {
    lines.push("### Après-midi");
    lines.push("- Temps libre : pas assez de lieux ouverts ce jour-là dans le catalogue.");
  }
  if (day.dinner) {
    lines.push("### Dîner");
    lines.push(...mealLines(day.dinner.options, request, "Dîner"));
  }
  const hotel = hotelLines(day, request);
  if (hotel.length) {
    lines.push("### Hôtel / Nuit");
    lines.push(...hotel);
  }
  if (day.departure) {
    lines.push("### Départ / Transfert");
    lines.push("- Check-out et transfert selon l'horaire réel de ton transport.");
  }
  return lines.join("\n");
}

export function renderBudget(plan: TripPlan) {
  const rows = plan.days.flatMap((day) =>
    day.budget.map(
      (row) =>
        `| ${day.day} | ${row.category} | ${row.amount.toFixed(2)} € | ${safe(row.detail)} |`,
    ),
  );
  return [
    "## Budget",
    "| Date | Catégorie | Montant prévu | Détail |",
    "|---|---|---:|---|",
    ...rows,
    "",
    `Prévision totale : ${plan.totalForecast} € (estimation ${plan.budgetLevelUsed ?? "haute"}, groupe entier). C'est une prévision, pas une dépense réelle.`,
  ].join("\n");
}

export function renderSources(plan: TripPlan) {
  if (!plan.usedPlaces.length) return "";
  return [
    "## Sources",
    ...plan.usedPlaces.map(
      (place) =>
        `- ${safe(place.title)} — ${safe(place.sourceLabel)} · ${safe(place.license)}${place.sourceUrl ? ` — ${place.sourceUrl}` : ""}`,
    ),
  ].join("\n");
}

export function renderTripPlan(
  plan: TripPlan,
  request: PlannerRequest,
  options: { intro?: string; includeBudget?: boolean } = {},
) {
  const paceLabel = { calme: "calme", normal: "normal", intense: "soutenu" }[request.pace];
  const intro =
    options.intro ??
    `Programme de ${plan.days.length} jour${plan.days.length > 1 ? "s" : ""} à ${request.city} pour ${request.travelers} voyageur${request.travelers > 1 ? "s" : ""}, rythme ${paceLabel}. Il est construit par le planificateur à règles de GlobeLink (sans IA générative) à partir de ${plan.candidateCount} fiches du catalogue ouvert : lieux regroupés par secteur pour limiter les trajets, horaires publiés respectés quand ils sont connus, repas proches des visites, aucun lieu répété.`;
  const sections = [
    `## Recommandation GlobeLink+\n${intro}`,
    plan.days.map((day) => renderDay(day, request)).join("\n\n"),
  ];
  if (options.includeBudget !== false && !plan.budgetExceeded) sections.push(renderBudget(plan));
  const checks = [...plan.warnings, PLANNER_CAUTION];
  sections.push(`## À vérifier avant d'agir\n${checks.map((line) => `- ${line}`).join("\n")}`);
  const sources = renderSources(plan);
  if (sources) sections.push(sources);
  return sections.join("\n\n");
}
