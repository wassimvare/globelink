// Résumé de fin de voyage construit à partir du carnet, par modèles de
// phrases : seules les données saisies par le voyageur sont reprises.

export type TripSummaryStats = {
  distance_km: number;
  countries_count: number;
  entries_count: number;
  days_count: number;
  photos_count: number;
  expenses_total: number;
  activities_count: number;
  restaurants_count: number;
  hotels_count: number;
};

export type TripSummaryEntry = {
  title: string | null;
  kind: string | null;
  city?: string | null;
  rating?: number | null;
  visited_on?: string | null;
};

function clean(value: unknown, max = 80) {
  return String(value ?? "")
    .replace(/[*_`#[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function plural(count: number, singular: string, pluralForm = `${singular}s`) {
  return `${count} ${count > 1 ? pluralForm : singular}`;
}

function listFr(items: string[]) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} et ${items[items.length - 1]}`;
}

export function composeTripSummary(args: {
  trip: { title?: string | null; city?: string | null; country?: string | null };
  stats: TripSummaryStats;
  entries: TripSummaryEntry[];
  moods?: Array<{ mood?: string | null; headline?: string | null }>;
}) {
  const { trip, stats, entries } = args;
  const destination =
    [clean(trip.city), clean(trip.country)].filter(Boolean).join(", ") ||
    clean(trip.title) ||
    "ce voyage";
  const paragraphs: string[] = [];

  paragraphs.push(
    `**${clean(trip.title, 120) || "Ton voyage"}** se termine : ${plural(stats.days_count, "journée")} à ${destination}${stats.countries_count > 1 ? `, à travers ${plural(stats.countries_count, "pays", "pays")}` : ""}.`,
  );

  const activity: string[] = [];
  if (stats.activities_count) activity.push(plural(stats.activities_count, "activité"));
  if (stats.restaurants_count) activity.push(plural(stats.restaurants_count, "restaurant"));
  if (stats.hotels_count) activity.push(plural(stats.hotels_count, "hébergement"));
  if (activity.length) paragraphs.push(`Ton carnet garde la trace de ${listFr(activity)}.`);

  const favourites = entries
    .filter((entry) => Number(entry.rating ?? 0) >= 4 && clean(entry.title))
    .sort((a, b) => Number(b.rating ?? 0) - Number(a.rating ?? 0))
    .slice(0, 3)
    .map((entry) => clean(entry.title));
  if (favourites.length)
    paragraphs.push(`Tes coups de cœur, d'après tes notes : ${listFr(favourites)}.`);

  const figures: string[] = [];
  if (stats.distance_km > 0)
    figures.push(`environ ${stats.distance_km} km parcourus entre les lieux notés`);
  if (stats.photos_count > 0) figures.push(plural(stats.photos_count, "photo"));
  if (stats.expenses_total > 0)
    figures.push(`${Math.round(stats.expenses_total)} € de dépenses enregistrées`);
  if (figures.length) paragraphs.push(`En chiffres : ${listFr(figures)}.`);

  const headlines = (args.moods ?? [])
    .map((day) => clean(day.headline, 60))
    .filter(Boolean)
    .slice(0, 2);
  if (headlines.length)
    paragraphs.push(
      `Quelques temps forts de tes journées : ${listFr(headlines.map((item) => `« ${item} »`))}.`,
    );

  paragraphs.push("_Résumé généré automatiquement à partir de ton carnet, sans IA._");
  return paragraphs.join("\n\n");
}
