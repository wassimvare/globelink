// Connecteur OpenStreetMap (Overpass) : lieux d'une zone et enrichissement
// des fiches existantes (horaires, accessibilité, site web, cuisine,
// gratuité, patrimoine). Rotation par zones conservée : quelques zones par
// passage, une requête à la fois, conformément à la politique d'usage
// d'Overpass. Données ODbL 1.0.

import {
  type Area,
  type CatalogKind,
  type CatalogRow,
  cleanText,
  type Fetcher,
  numberOrNull,
  politeFetch,
  safeHttps,
  slugify,
  validCoordinates,
  websiteUrl,
} from "./shared.ts";

export const OVERPASS_ENDPOINT = "https://overpass-api.de/api/interpreter";
export const OSM_LICENSE = "ODbL";
const MAX_ELEMENTS = 300;

// Tags conservés : utiles à l'interface, au moteur de recherche et au planificateur.
const KEPT_TAGS = [
  "amenity",
  "tourism",
  "leisure",
  "historic",
  "natural",
  "cuisine",
  "diet:vegetarian",
  "diet:vegan",
  "wheelchair",
  "toilets:wheelchair",
  "fee",
  "charge",
  "stars",
  "outdoor_seating",
  "heritage",
  "operator",
] as const;

export function osmKind(
  tags: Record<string, string>,
): { kind: CatalogKind; category: string } | null {
  const amenity = tags.amenity;
  const tourism = tags.tourism;
  const leisure = tags.leisure;
  if (["restaurant", "cafe", "fast_food", "food_court"].includes(amenity))
    return { kind: "restaurant", category: "restaurant" };
  if (["hotel", "hostel", "guest_house", "motel", "resort", "apartment"].includes(tourism))
    return { kind: "hotel", category: "hotel" };
  if (tourism === "museum" || tourism === "gallery") return { kind: "activity", category: "musee" };
  if (["attraction", "theme_park", "zoo", "aquarium", "viewpoint", "information"].includes(tourism))
    return { kind: "activity", category: "activite" };
  if (
    [
      "park",
      "garden",
      "nature_reserve",
      "water_park",
      "sports_centre",
      "bowling_alley",
      "marina",
      "horse_riding",
    ].includes(leisure)
  )
    return { kind: "activity", category: "activite" };
  if (["cinema", "theatre", "arts_centre", "events_venue"].includes(amenity))
    return { kind: "activity", category: amenity === "events_venue" ? "event" : "activite" };
  if (
    [
      "castle",
      "monument",
      "memorial",
      "ruins",
      "archaeological_site",
      "fort",
      "city_gate",
    ].includes(tags.historic)
  )
    return { kind: "activity", category: "patrimoine" };
  if (["beach", "peak", "waterfall"].includes(tags.natural))
    return { kind: "activity", category: "nature" };
  return null;
}

export function osmDescription(tags: Record<string, string>, kind: CatalogKind): string | null {
  const direct = cleanText(tags["description:fr"] || tags.description || tags.note, 700);
  if (direct) return direct;
  const parts: string[] = [];
  if (kind === "restaurant" && tags.cuisine)
    parts.push(`Cuisine : ${tags.cuisine.replace(/;/g, ", ").replace(/_/g, " ")}`);
  if (tags.historic) parts.push(`Patrimoine : ${tags.historic.replace(/_/g, " ")}`);
  if (tags.operator) parts.push(`Exploitant : ${tags.operator}`);
  if (tags.opening_hours) parts.push(`Horaires publiés : ${tags.opening_hours}`);
  if (tags.wheelchair) parts.push(`Accessibilité fauteuil : ${tags.wheelchair}`);
  return parts.length ? parts.join(" · ").slice(0, 700) : null;
}

export function overpassQuery(area: Pick<Area, "latitude" | "longitude" | "radius_m">) {
  const around = `around:${Math.round(area.radius_m)},${area.latitude.toFixed(5)},${area.longitude.toFixed(5)}`;
  return `[out:json][timeout:25][maxsize:33554432];
(
  nwr(${around})["amenity"~"^(restaurant|cafe|fast_food|food_court|cinema|theatre|arts_centre|events_venue)$"]["name"];
  nwr(${around})["tourism"~"^(hotel|hostel|guest_house|motel|resort|apartment|attraction|theme_park|zoo|aquarium|viewpoint|museum|gallery|information)$"]["name"];
  nwr(${around})["leisure"~"^(park|garden|nature_reserve|water_park|sports_centre|bowling_alley|marina|horse_riding)$"]["name"];
  nwr(${around})["historic"~"^(castle|monument|memorial|ruins|archaeological_site|fort|city_gate)$"]["name"];
  nwr(${around})["natural"~"^(beach|peak|waterfall)$"]["name"];
);
out center ${MAX_ELEMENTS};`;
}

type OverpassElement = {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string>;
};

export function osmRows(elements: OverpassElement[], area: Area, now = new Date()): CatalogRow[] {
  return elements.flatMap((element) => {
    const tags = element.tags ?? {};
    const mapped = osmKind(tags);
    const title = cleanText(tags.name || tags["name:fr"] || tags["name:en"], 180);
    const latitude = numberOrNull(element.lat ?? element.center?.lat);
    const longitude = numberOrNull(element.lon ?? element.center?.lon);
    if (!mapped || title.length < 2 || !validCoordinates(latitude, longitude)) return [];
    const kept: Record<string, string | null> = {};
    for (const key of KEPT_TAGS) kept[key] = cleanText(tags[key], 120) || null;
    const website = websiteUrl(tags.website || tags["contact:website"] || tags.url);
    const image =
      safeHttps(tags.image) ||
      (tags.wikimedia_commons?.startsWith("https://") ? safeHttps(tags.wikimedia_commons) : null);
    return [
      {
        provider: "openstreetmap",
        external_id: `${element.type}/${element.id}`,
        kind: mapped.kind,
        // Même slug qu'avant : les fiches existantes sont mises à jour, pas dupliquées.
        slug: `${slugify(title)}-osm-${element.type}-${element.id}`.slice(0, 210),
        title,
        description: osmDescription(tags, mapped.kind),
        category: mapped.category,
        city: area.city,
        country: area.country,
        country_code: area.country_code,
        latitude,
        longitude,
        image_url: image,
        source_url: `https://www.openstreetmap.org/${element.type}/${element.id}`,
        booking_url: website,
        price_amount: null,
        currency: null,
        price_text: tags.fee === "no" ? "Gratuit (selon OpenStreetMap, à vérifier)" : null,
        rating: null,
        reviews_count: 0,
        opening_hours: cleanText(tags.opening_hours, 240) || null,
        tags: {
          ...kept,
          phone: cleanText(tags.phone || tags["contact:phone"], 80) || null,
          website,
          image: safeHttps(tags.image),
          wikimedia_commons: cleanText(tags.wikimedia_commons, 240) || null,
          wikidata: cleanText(tags.wikidata, 40).match(/^Q\d+$/)?.[0] ?? null,
          wikipedia: cleanText(tags.wikipedia, 200) || null,
          keywords:
            Array.from(
              new Set(
                [tags["name:fr"], tags["name:en"], tags.alt_name]
                  .map((name) => cleanText(name, 120))
                  .filter((name) => name && name !== title),
              ),
            ).join(" ") || null,
          osm_license: OSM_LICENSE,
          osm_enriched_at: now.toISOString(),
        },
        area_id: area.id,
        fetched_at: now.toISOString(),
        valid_until: null,
        published: true,
        admin_hidden: false,
      } satisfies CatalogRow,
    ];
  });
}

export async function fetchOsmArea(
  fetcher: Fetcher,
  area: Area,
  userAgent: string,
  now = new Date(),
): Promise<CatalogRow[]> {
  const response = await politeFetch(fetcher, OVERPASS_ENDPOINT, {
    userAgent,
    accept: "application/json",
    timeoutMs: 29_000,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: new URLSearchParams({ data: overpassQuery(area) }).toString(),
    },
  });
  const json = (await response.json()) as { elements?: OverpassElement[]; remark?: string };
  if (json.remark && /runtime error|timed out|out of memory/i.test(json.remark))
    throw new Error(`Overpass : ${cleanText(json.remark, 160)}`);
  return osmRows(json.elements ?? [], area, now);
}
