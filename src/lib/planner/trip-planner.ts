// Planificateur de voyage à règles (sans IA) : sélection des lieux du
// catalogue par score, regroupement géographique par journée, ordre des
// visites pour limiter les trajets, horaires d'ouverture connus respectés,
// repas aux bonnes heures, budget indicatif et aucun doublon sur le séjour.
//
// La sortie reprend le format Markdown historique d'GlobeLink+ (« ### AAAA-MM-JJ ·
// titre », créneaux « ### Matin »…, tableau « ## Budget ») pour que l'aperçu
// et « Appliquer au carnet » fonctionnent sans changement.

import { openIntervalsOn } from "@/lib/search/opening-hours";

export type PlannerKind = "activity" | "restaurant" | "hotel";
export type PlannerPace = "calme" | "normal" | "intense";
export type PlannerTheme = "culture" | "nature" | "loisirs";

export type PlannerPlace = {
  id: string;
  title: string;
  kind: PlannerKind;
  category: string | null;
  latitude: number | null;
  longitude: number | null;
  openingHours: string | null;
  budgetLevel: 1 | 2 | 3 | null;
  /** Score du moteur de recherche (0 à 1). */
  score: number;
  themes: PlannerTheme[];
  wheelchair: string | null;
  free: boolean;
  adultOnly: boolean;
  sourceLabel: string;
  sourceUrl: string | null;
  license: string;
  /** Photo libre stockée (Wikimedia Commons ou DATAtourisme), avec son crédit. */
  photo?: PlannerPhoto | null;
};

export type PlannerPhoto = {
  url: string;
  source: string;
  author: string | null;
  license: string;
  licenseUrl: string | null;
  sourceUrl: string;
};

export type CostBands = {
  hotel: readonly [number, number];
  meal: readonly [number, number];
  activity: readonly [number, number];
  publicActivity: readonly [number, number];
  localTransport: readonly [number, number];
  rooms: number;
};

export type PlannerRequest = {
  city: string;
  days: string[];
  travelers: number;
  /** Enveloppe disponible pour cette prévision (dépenses réelles déjà déduites). */
  budget: number | null;
  pace: PlannerPace;
  interests: PlannerTheme[];
  keywords: string[];
  wheelchair: boolean;
  children: boolean;
  budgetPreference: "low" | "medium" | "high" | null;
  /** Titres déjà présents dans le carnet : jamais reproposés. */
  avoidTitles: string[];
  /** Hébergement déjà enregistré : pas de nouvelle nuit d'hôtel ni de coût. */
  existingHotel: string | null;
  /** Le séjour commence-t-il par une arrivée et finit-il par un départ ? */
  arrivalDay: string | null;
  departureDay: string | null;
  costs: CostBands;
};

export type ScheduledVisit = {
  place: PlannerPlace;
  start: number; // minutes depuis 00:00
  end: number;
  travelMinutes: number;
  travelMode: "à pied" | "en transport" | null;
  hoursKnown: boolean;
};

export type PlannedMeal = { options: PlannerPlace[]; anchor: string | null };

export type PlannedDay = {
  day: string;
  headline: string;
  arrival: boolean;
  departure: boolean;
  morning: ScheduledVisit[];
  afternoon: ScheduledVisit[];
  lunch: PlannedMeal | null;
  dinner: PlannedMeal | null;
  hotelOptions: PlannerPlace[] | null;
  budget: Array<{ category: string; amount: number; detail: string }>;
};

export type TripPlan = {
  days: PlannedDay[];
  totalForecast: number;
  budgetLevelUsed: "haute" | "moyenne" | "basse" | null;
  budgetExceeded: boolean;
  usedPlaces: PlannerPlace[];
  warnings: string[];
  candidateCount: number;
};

const PER_DAY: Record<PlannerPace, number> = { calme: 2, normal: 3, intense: 4 };
const DAY_START: Record<PlannerPace, number> = {
  calme: 10 * 60,
  normal: 9 * 60 + 30,
  intense: 9 * 60,
};
const AFTERNOON_START: Record<PlannerPace, number> = {
  calme: 14 * 60 + 30,
  normal: 14 * 60,
  intense: 13 * 60 + 45,
};
const DAY_END: Record<PlannerPace, number> = {
  calme: 18 * 60,
  normal: 18 * 60 + 30,
  intense: 19 * 60,
};
const DURATION_FACTOR: Record<PlannerPace, number> = { calme: 1.2, normal: 1, intense: 0.85 };
const LUNCH_AT = 12 * 60 + 30;
/** Rayon d'un secteur de journée, en kilomètres. */
const MAX_SECTOR_KM = 3;
const DINNER_AT = 19 * 60 + 30;

export function normalizeTitle(value: string) {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLng = (b.lng - a.lng) * toRad;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(s)));
}

function point(place: PlannerPlace) {
  return place.latitude !== null && place.longitude !== null
    ? { lat: place.latitude, lng: place.longitude }
    : null;
}

export function weekdayIndex(day: string) {
  return (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
}

/** Durée de visite indicative selon la catégorie. */
export function visitMinutes(place: PlannerPlace, pace: PlannerPace) {
  const text = normalizeTitle(`${place.category ?? ""} ${place.title}`);
  let base = 90;
  if (/musee|museum|galerie|gallery|exposition/.test(text)) base = 120;
  else if (/parc|jardin|park|garden|plage|beach|zoo|aquarium/.test(text)) base = 90;
  else if (/monument|eglise|cathedrale|chateau|belvedere|viewpoint|tour|statue|memorial/.test(text))
    base = 60;
  return Math.round((base * DURATION_FACTOR[pace]) / 5) * 5;
}

/** Temps de trajet indicatif : marche sous 1,5 km, transport au-delà. */
export function travelBetween(from: PlannerPlace | null, to: PlannerPlace) {
  const a = from ? point(from) : null;
  const b = point(to);
  if (!a || !b) return { minutes: 20, mode: null as ScheduledVisit["travelMode"] };
  const km = haversineKm(a, b);
  if (km <= 1.5)
    return { minutes: Math.max(5, Math.round(((km / 4.5) * 60) / 5) * 5), mode: "à pied" as const };
  return { minutes: Math.round((10 + (km / 18) * 60) / 5) * 5, mode: "en transport" as const };
}

/** Le lieu est-il ouvert sur tout le créneau ? `null` si l'horaire est inconnu. */
export function fitsOpeningHours(place: PlannerPlace, day: string, start: number, end: number) {
  const intervals = openIntervalsOn(place.openingHours, weekdayIndex(day));
  if (intervals === null) return null;
  return intervals.some((interval) => start >= interval.start && end <= interval.end);
}

function isOpenOnDay(place: PlannerPlace, day: string) {
  const intervals = openIntervalsOn(place.openingHours, weekdayIndex(day));
  return intervals === null || intervals.length > 0;
}

function accessibilityOk(place: PlannerPlace, strict: boolean) {
  if (place.wheelchair === "no") return false;
  if (strict) return place.wheelchair === "yes" || place.wheelchair === "designated";
  return true;
}

function budgetOk(place: PlannerPlace, preference: PlannerRequest["budgetPreference"]) {
  if (preference === "low") return place.budgetLevel === null || place.budgetLevel <= 1;
  if (preference === "medium") return place.budgetLevel === null || place.budgetLevel <= 2;
  return true;
}

export function scorePlace(place: PlannerPlace, request: PlannerRequest) {
  let score = place.score;
  if (request.interests.some((theme) => place.themes.includes(theme))) score += 0.25;
  const text = normalizeTitle(`${place.title} ${place.category ?? ""}`);
  for (const keyword of request.keywords)
    if (keyword.length >= 3 && text.includes(keyword)) score += 0.15;
  if (request.budgetPreference === "low" && place.free) score += 0.1;
  if (request.budgetPreference === "low" && place.budgetLevel === 3) score -= 0.3;
  if (request.budgetPreference === "high" && place.budgetLevel === 3) score += 0.1;
  if (request.wheelchair && (place.wheelchair === "yes" || place.wheelchair === "designated"))
    score += 0.1;
  return score;
}

type Point = { lat: number; lng: number };

/** k-moyennes déterministe (initialisation par points les plus éloignés). */
export function kMeans(points: Point[], k: number, iterations = 12): Point[] {
  if (!points.length || k <= 0) return [];
  const centroids: Point[] = [points[0]];
  while (centroids.length < Math.min(k, points.length)) {
    let best = points[0];
    let bestDistance = -1;
    for (const candidate of points) {
      const distance = Math.min(...centroids.map((centroid) => haversineKm(candidate, centroid)));
      if (distance > bestDistance) {
        bestDistance = distance;
        best = candidate;
      }
    }
    if (bestDistance <= 0) break;
    centroids.push(best);
  }
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const sums = centroids.map(() => ({ lat: 0, lng: 0, count: 0 }));
    for (const candidate of points) {
      let nearest = 0;
      for (let index = 1; index < centroids.length; index += 1) {
        if (haversineKm(candidate, centroids[index]) < haversineKm(candidate, centroids[nearest]))
          nearest = index;
      }
      sums[nearest].lat += candidate.lat;
      sums[nearest].lng += candidate.lng;
      sums[nearest].count += 1;
    }
    for (let index = 0; index < centroids.length; index += 1) {
      if (sums[index].count)
        centroids[index] = {
          lat: sums[index].lat / sums[index].count,
          lng: sums[index].lng / sums[index].count,
        };
    }
  }
  return centroids;
}

function centroidOf(places: PlannerPlace[]): Point | null {
  const points = places.map(point).filter((value): value is Point => value !== null);
  if (!points.length) return null;
  return {
    lat: points.reduce((sum, value) => sum + value.lat, 0) / points.length,
    lng: points.reduce((sum, value) => sum + value.lng, 0) / points.length,
  };
}

function distanceToPoint(place: PlannerPlace, target: Point | null) {
  const value = point(place);
  return value && target ? haversineKm(value, target) : Number.POSITIVE_INFINITY;
}

/** Ordre de visite par plus proche voisin, à partir d'un point de départ. */
export function orderByNearestNeighbour(places: PlannerPlace[], start: Point | null) {
  const remaining = [...places];
  const ordered: PlannerPlace[] = [];
  let current = start;
  while (remaining.length) {
    let bestIndex = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    remaining.forEach((place, index) => {
      const distance = distanceToPoint(place, current);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    });
    const [next] = remaining.splice(bestIndex, 1);
    ordered.push(next);
    current = point(next) ?? current;
  }
  return ordered;
}

function dayCapacity(request: PlannerRequest, day: string) {
  const target = PER_DAY[request.pace];
  if (day === request.arrivalDay && day === request.departureDay) return Math.max(1, target - 1);
  if (day === request.arrivalDay) return Math.max(1, Math.ceil(target / 2));
  if (day === request.departureDay) return Math.max(1, Math.floor(target / 2));
  return target;
}

/** Répartit les activités en journées géographiquement cohérentes. */
export function assignActivitiesToDays(candidates: PlannerPlace[], request: PlannerRequest) {
  const capacities = new Map(request.days.map((day) => [day, dayCapacity(request, day)]));
  const located = candidates.filter((place) => point(place));
  const centroids = kMeans(
    located.map((place) => point(place) as Point),
    request.days.length,
  );
  // Les plus grands secteurs vont aux journées les plus longues.
  const clusterWeight = centroids.map((centroid) =>
    located.reduce((sum, place) => {
      let nearest = centroids[0];
      for (const other of centroids)
        if (distanceToPoint(place, other) < distanceToPoint(place, nearest)) nearest = other;
      return nearest === centroid ? sum + place.score : sum;
    }, 0),
  );
  const clusterOrder = centroids
    .map((_, index) => index)
    .sort((a, b) => clusterWeight[b] - clusterWeight[a]);
  const dayOrder = [...request.days].sort(
    (a, b) => (capacities.get(b) ?? 0) - (capacities.get(a) ?? 0),
  );
  const dayCentroid = new Map<string, Point | null>();
  dayOrder.forEach((day, index) => dayCentroid.set(day, centroids[clusterOrder[index]] ?? null));

  const byDay = new Map<string, PlannerPlace[]>(request.days.map((day) => [day, []]));
  const leftovers: PlannerPlace[] = [];
  for (const place of candidates) {
    const eligible = request.days
      .filter(
        (day) =>
          (byDay.get(day)?.length ?? 0) < (capacities.get(day) ?? 0) && isOpenOnDay(place, day),
      )
      .sort(
        (a, b) =>
          distanceToPoint(place, dayCentroid.get(a) ?? null) -
          distanceToPoint(place, dayCentroid.get(b) ?? null),
      );
    const chosen = eligible[0];
    if (!chosen) {
      leftovers.push(place);
      continue;
    }
    // Un lieu loin du secteur de la journée la déséquilibrerait (allers-retours) :
    // on le garde en réserve, sauf s'il n'y a pas assez d'autres candidats.
    const center = dayCentroid.get(chosen) ?? null;
    if (
      center &&
      distanceToPoint(place, center) > MAX_SECTOR_KM &&
      candidates.length > request.days.length * 2
    ) {
      leftovers.push(place);
      continue;
    }
    byDay.get(chosen)?.push(place);
  }
  return { byDay, dayCentroid, leftovers };
}

/** Place les visites dans un créneau en respectant les horaires connus. */
export function scheduleBlock(
  places: PlannerPlace[],
  day: string,
  from: number,
  until: number,
  pace: PlannerPace,
  previous: PlannerPlace | null,
) {
  const visits: ScheduledVisit[] = [];
  const skipped: PlannerPlace[] = [];
  let clock = from;
  let last = previous;
  for (const place of places) {
    const travel = last ? travelBetween(last, place) : { minutes: 0, mode: null };
    const start = clock + travel.minutes;
    const end = start + visitMinutes(place, pace);
    if (end > until) {
      skipped.push(place);
      continue;
    }
    const fits = fitsOpeningHours(place, day, start, end);
    if (fits === false) {
      skipped.push(place);
      continue;
    }
    visits.push({
      place,
      start,
      end,
      travelMinutes: travel.minutes,
      travelMode: last ? travel.mode : null,
      hoursKnown: fits === true,
    });
    clock = end;
    last = place;
  }
  return { visits, skipped, clock, last };
}

function pickMeal(
  restaurants: PlannerPlace[],
  used: Set<string>,
  anchor: PlannerPlace | null,
  fallbackPoint: Point | null,
  day: string,
  at: number,
  request: PlannerRequest,
): PlannedMeal {
  const target = (anchor && point(anchor)) || fallbackPoint;
  const options = restaurants
    .filter((place) => !used.has(place.id) && budgetOk(place, request.budgetPreference))
    .filter((place) => !(request.children && place.adultOnly))
    .filter((place) => fitsOpeningHours(place, day, at, at + 75) !== false)
    .map((place) => ({
      place,
      distance: distanceToPoint(place, target),
      score: scorePlace(place, request),
    }))
    // Proximité d'abord, puis score ; on évite d'envoyer à plus de 3 km.
    .sort((a, b) => {
      const near = Number(a.distance > 3) - Number(b.distance > 3);
      return near || b.score - a.score || a.distance - b.distance;
    })
    .slice(0, 2)
    .map((entry) => entry.place);
  for (const option of options) used.add(option.id);
  return { options, anchor: anchor?.title ?? null };
}

function money(value: number) {
  return Math.round(value);
}

export function forecastDay(
  plan: Omit<PlannedDay, "budget">,
  request: PlannerRequest,
  level: "haute" | "moyenne" | "basse",
) {
  const pick = (band: readonly [number, number]) =>
    level === "haute" ? band[1] : level === "basse" ? band[0] : (band[0] + band[1]) / 2;
  const travelers = request.travelers;
  const rows: PlannedDay["budget"] = [];
  if (plan.hotelOptions !== null && !plan.departure) {
    const amount = money(pick(request.costs.hotel) * request.costs.rooms);
    rows.push({
      category: "Hébergement",
      amount,
      detail: `1 nuit · ${request.costs.rooms} chambre${request.costs.rooms > 1 ? "s" : ""} · estimation ${level}`,
    });
  }
  const meals = Number(Boolean(plan.lunch)) + Number(Boolean(plan.dinner));
  if (meals) {
    rows.push({
      category: "Repas",
      amount: money(pick(request.costs.meal) * meals * travelers),
      detail: `${meals} repas × ${travelers} pers. · estimation ${level}`,
    });
  }
  const visits = [...plan.morning, ...plan.afternoon];
  if (visits.length) {
    const amount = visits.reduce(
      (sum, visit) => sum + (visit.place.free ? 0 : pick(request.costs.activity)) * travelers,
      0,
    );
    const free = visits.filter((visit) => visit.place.free).length;
    rows.push({
      category: "Activités",
      amount: money(amount),
      detail: `${visits.length} visite${visits.length > 1 ? "s" : ""}${free ? ` dont ${free} gratuite${free > 1 ? "s" : ""}` : ""} · estimation ${level}`,
    });
  }
  rows.push({
    category: "Transports locaux",
    amount: money(pick(request.costs.localTransport) * travelers),
    detail: `${travelers} pers. · estimation ${level}`,
  });
  return rows;
}

function dayHeadline(day: PlannedDay | Omit<PlannedDay, "budget">, city: string) {
  const first = [...day.morning, ...day.afternoon][0]?.place.title;
  if (day.departure && !first) return `Départ de ${city}`;
  if (day.arrival && !first) return `Arrivée à ${city}`;
  return first ? `Autour de ${first}` : `Journée libre à ${city}`;
}

export function planTrip(places: PlannerPlace[], request: PlannerRequest): TripPlan {
  const warnings: string[] = [];
  const avoid = new Set(request.avoidTitles.map(normalizeTitle));
  const seenTitles = new Set<string>();
  const unique = places.filter((place) => {
    const key = normalizeTitle(place.title);
    if (!key || avoid.has(key) || seenTitles.has(`${place.kind}:${key}`)) return false;
    seenTitles.add(`${place.kind}:${key}`);
    return true;
  });

  let activities = unique.filter(
    // Bars et boîtes de nuit ne sont jamais des « visites » de journée.
    (place) =>
      place.kind === "activity" && !place.adultOnly && accessibilityOk(place, request.wheelchair),
  );
  if (request.wheelchair && activities.length < request.days.length) {
    activities = unique.filter(
      (place) => place.kind === "activity" && !place.adultOnly && accessibilityOk(place, false),
    );
    warnings.push(
      "Peu de lieux du catalogue indiquent un accès en fauteuil roulant : certaines visites ont une accessibilité non renseignée, à vérifier avant de partir.",
    );
  }
  const restaurants = unique.filter((place) => place.kind === "restaurant");
  const hotels = unique.filter(
    (place) =>
      place.kind === "hotel" &&
      budgetOk(place, request.budgetPreference) &&
      accessibilityOk(place, false),
  );

  const ranked = activities
    .map((place) => ({ place, score: scorePlace(place, request) }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => ({ ...entry.place, score: entry.score }));
  const totalSlots = request.days.reduce((sum, day) => sum + dayCapacity(request, day), 0);
  const pool = ranked.slice(0, Math.ceil(totalSlots * 1.6));
  const { byDay, dayCentroid, leftovers } = assignActivitiesToDays(pool, request);
  const spare = [...leftovers, ...ranked.slice(pool.length)];
  const usedRestaurants = new Set<string>();
  const usedActivities = new Set<string>();
  const cityCentre = centroidOf(pool) ?? centroidOf(unique);

  const hotelOptions = request.existingHotel
    ? []
    : hotels
        .map((place) => ({
          place,
          distance: distanceToPoint(place, cityCentre),
          score: scorePlace(place, request),
        }))
        .sort((a, b) => Number(a.distance > 4) - Number(b.distance > 4) || b.score - a.score)
        .slice(0, 3)
        .map((entry) => entry.place);

  const plannedDays: Array<Omit<PlannedDay, "budget">> = request.days.map((day) => {
    const arrival = day === request.arrivalDay;
    const departure = day === request.departureDay;
    let centre = dayCentroid.get(day) ?? cityCentre;
    const assigned = byDay.get(day) ?? [];
    const start = orderByNearestNeighbour(assigned, centre);

    const morningPlaces = arrival ? [] : start;
    let morning = scheduleBlock(
      morningPlaces,
      day,
      DAY_START[request.pace],
      LUNCH_AT,
      request.pace,
      null,
    );
    const afternoonCandidates = arrival ? start : morning.skipped;
    const afternoonEnd = departure ? AFTERNOON_START[request.pace] : DAY_END[request.pace];
    let afternoon = departure
      ? {
          visits: [] as ScheduledVisit[],
          skipped: afternoonCandidates,
          clock: 0,
          last: morning.last,
        }
      : scheduleBlock(
          afternoonCandidates,
          day,
          AFTERNOON_START[request.pace],
          afternoonEnd,
          request.pace,
          morning.last,
        );

    // Complète la journée avec des lieux proches encore libres, ouverts ce jour-là
    // (le matin pour le jour du départ, l'après-midi sinon).
    const capacity = dayCapacity(request, day);
    let planned = morning.visits.length + afternoon.visits.length;
    if (planned < capacity) {
      const free = spare.filter(
        (place) =>
          !usedActivities.has(place.id) && !assigned.includes(place) && isOpenOnDay(place, day),
      );
      let nearby = free.filter(
        (place) => !centre || distanceToPoint(place, centre) <= MAX_SECTOR_KM,
      );
      // Journée vide (secteur épuisé) : on la recentre sur le meilleur lieu encore libre.
      if (!nearby.length && planned === 0) {
        const anchor = [...free].sort((a, b) => b.score - a.score).find((place) => point(place));
        if (anchor) {
          centre = point(anchor);
          nearby = free.filter((place) => distanceToPoint(place, centre) <= MAX_SECTOR_KM);
        }
      }
      const extras = nearby
        .sort((a, b) => distanceToPoint(a, centre) - distanceToPoint(b, centre))
        .slice(0, (capacity - planned) * 2);
      if (departure) {
        const filler = scheduleBlock(
          extras,
          day,
          morning.clock || DAY_START[request.pace],
          LUNCH_AT,
          request.pace,
          morning.last,
        );
        const added = filler.visits.slice(0, capacity - planned);
        morning = {
          ...morning,
          visits: [...morning.visits, ...added],
          last: added.length ? added[added.length - 1].place : morning.last,
        };
        planned += added.length;
      } else {
        const filler = scheduleBlock(
          extras,
          day,
          afternoon.clock || AFTERNOON_START[request.pace],
          afternoonEnd,
          request.pace,
          afternoon.last,
        );
        const added = filler.visits.slice(0, capacity - planned);
        afternoon = {
          ...afternoon,
          visits: [...afternoon.visits, ...added],
          last: added.length ? added[added.length - 1].place : afternoon.last,
        };
        planned += added.length;
      }
    }
    for (const visit of [...morning.visits, ...afternoon.visits])
      usedActivities.add(visit.place.id);

    const lunch = arrival
      ? null
      : pickMeal(restaurants, usedRestaurants, morning.last, centre, day, LUNCH_AT, request);
    const dinner = departure
      ? null
      : pickMeal(
          restaurants,
          usedRestaurants,
          afternoon.last ?? morning.last,
          centre,
          day,
          DINNER_AT,
          request,
        );

    const partial = {
      day,
      headline: "",
      arrival,
      departure,
      morning: morning.visits,
      afternoon: afternoon.visits,
      lunch,
      dinner,
      hotelOptions: request.existingHotel ? null : departure ? null : hotelOptions,
    };
    return { ...partial, headline: dayHeadline(partial, request.city) };
  });

  // Budget : borne haute d'abord ; si l'enveloppe est dépassée, moyenne puis basse.
  const levels: Array<"haute" | "moyenne" | "basse"> = ["haute", "moyenne", "basse"];
  let chosen: PlannedDay[] = [];
  let budgetLevelUsed: TripPlan["budgetLevelUsed"] = null;
  let total = 0;
  for (const level of levels) {
    chosen = plannedDays.map((day) => ({ ...day, budget: forecastDay(day, request, level) }));
    total = chosen.reduce(
      (sum, day) => sum + day.budget.reduce((acc, row) => acc + row.amount, 0),
      0,
    );
    budgetLevelUsed = level;
    if (request.budget === null || total <= request.budget) break;
  }
  const budgetExceeded = request.budget !== null && total > request.budget;
  if (budgetExceeded)
    warnings.push(
      `Même avec les estimations basses (${Math.round(total)} €), le programme dépasse l'enveloppe disponible (${Math.round(request.budget ?? 0)} €) : réduis le nombre de jours, de voyageurs ou d'activités payantes.`,
    );

  const emptyDays = chosen.filter(
    (day) => !day.morning.length && !day.afternoon.length && !day.departure,
  );
  if (emptyDays.length)
    warnings.push(
      `Le catalogue ne contient pas assez de lieux ouverts pour ${emptyDays.length} journée${emptyDays.length > 1 ? "s" : ""} : elles restent libres. Le catalogue s'enrichit chaque nuit.`,
    );
  if (!request.existingHotel && !hotelOptions.length)
    warnings.push(
      "Aucun hébergement du catalogue ne correspond : l'hôtel reste à choisir (le budget garde une estimation).",
    );

  const usedPlaces = [
    ...chosen.flatMap((day) => [...day.morning, ...day.afternoon].map((visit) => visit.place)),
    ...chosen.flatMap((day) => [...(day.lunch?.options ?? []), ...(day.dinner?.options ?? [])]),
    ...hotelOptions,
  ].filter((place, index, all) => all.findIndex((other) => other.id === place.id) === index);

  return {
    days: chosen,
    totalForecast: Math.round(total),
    budgetLevelUsed,
    budgetExceeded,
    usedPlaces,
    warnings,
    candidateCount: unique.length,
  };
}
