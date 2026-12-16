// Géocodage local et gratuit des grandes villes déjà connues du moteur de
// recherche (aucun appel réseau). Sert avant Nominatim pour épargner le
// service public d'OpenStreetMap.

import { normalizeQueryText, parseTravelQuery } from "@/lib/search/query-parser";

export type GazetteerPoint = { lat: number; lng: number; label: string };

/** Point d'une ville connue, seulement si le nom correspond exactement. */
export function localCityPoint(city: string, country?: string | null): GazetteerPoint | null {
  const wanted = normalizeQueryText(city.split(",")[0] ?? "");
  if (!wanted) return null;
  const parsed = parseTravelQuery(`à ${city.split(",")[0]}`);
  if (!parsed.city || parsed.latitude === null || parsed.longitude === null) return null;
  if (normalizeQueryText(parsed.city) !== wanted) return null;
  if (
    country &&
    parsed.country &&
    normalizeQueryText(country) !== normalizeQueryText(parsed.country)
  )
    return null;
  return {
    lat: parsed.latitude,
    lng: parsed.longitude,
    label: [parsed.city, parsed.country].filter(Boolean).join(", "),
  };
}
